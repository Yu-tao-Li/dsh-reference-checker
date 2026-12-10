/**
 * dsh-reference-checker — 参考文献真实性检查器 (v1.3.0, Cordis host entry).
 *
 * Registers the `reference_checker` model tool. Checks references from a paper
 * (.pdf / .docx / .bib / .tex / .txt / .md / other text) or pasted text against
 * Crossref, OpenAlex, DataCite (on-demand DOI), arXiv (HTTPS), and PubMed
 * (on-demand PMID), performing identifier cross-checks, bilingual title
 * matching, retraction detection, field-level diff auditing, and style-matched
 * corrected citation generation.
 *
 * Backward-compatibility guarantees:
 * - Exports `name`, `inject`, `apply` and all v1.1.1 public helpers.
 * - Preserves `reference_checker` tool name, input schema (`references`,
 *   `path`, `maxRefs`), four verdict states (`found`, `partial`, `not_found`,
 *   `error`), and `summary` counters.
 * - Emits persisted `output.presentationMeta` for the progressive Web/Desktop
 *   client tool view (`./client`), with zero extra model tokens and safe
 *   fallback on older hosts or CLI/TUI environments.
 */

import {
	cleanLatex,
	decodeTextSmart,
	extractDocx,
	extractIdentifiers,
	extractPdf,
	extractPublicationYear,
	extractReferences,
	findReferencesSection,
	firstAuthorFrom,
	guessTitleFromLine,
	leadingAuthor,
	LIMITS,
	loadDocument,
	parseBibtex,
	readTextSmart,
	resolveInputPath,
	splitEntries,
	splitEntriesDetailed,
} from './extract.mjs';
import {
	buildPresentationMeta,
	detectLineFormat,
	dominantFormat,
	escapeMarkdown,
	FORMAT_LABELS,
	formatCitation,
	renderReport,
	STATUS_ERROR,
	STATUS_FOUND,
	STATUS_NOT_FOUND,
	STATUS_PARTIAL,
} from './format.mjs';
import { defaultTransport, resetTransportState } from './transport.mjs';
import {
	compareFields,
	matchAuthor,
	normTokens,
	scoreCandidate,
	titleSimilarity,
	verifyOne,
	verifyReferences,
} from './verify.mjs';

export const name = 'reference-checker';
export const inject = ['tools'];

const DEFAULT_MAX_REFS = 50;
const HARD_MAX_REFS = 200;
const REF_CONCURRENCY = 4;

// ── result schema (strictly within DSH enforced JSON Schema subset) ─────────

export const RESULT_SCHEMA = {
	type: 'object',
	additionalProperties: false,
	properties: {
		total: { type: 'integer', description: 'Total number of references parsed from the input.' },
		checked: { type: 'integer', description: 'Number of references actually checked (<= maxRefs).' },
		truncated: { type: 'boolean', description: 'True when the input exceeded maxRefs and only the first maxRefs were checked.' },
		source: { type: 'string', enum: ['pasted-text', 'file'], description: 'Where the references came from.' },
		extraction: {
			type: 'string',
			description: 'How references were extracted: bibtex | bibtex-via-tex | tex-bibliography | docx-references-section | docx-plain-lines | docx-endnotes | references-section | plain-lines.',
		},
		path: { type: 'string', description: 'The file path read (when source is "file").' },
		docTitle: { type: 'string', description: 'Document title from PDF/DOCX metadata, when present.' },
		note: { type: 'string', description: 'Extraction note (e.g. which .bib files a .tex file loaded).' },
		format: {
			type: 'string',
			description: 'Dominant detected citation style: apa | gb | ieee | vancouver | mla | chicago | harvard | acs | bibtex | plain | mixed.',
		},
		summary: {
			type: 'object',
			additionalProperties: false,
			properties: {
				found: { type: 'integer' },
				partial: { type: 'integer' },
				not_found: { type: 'integer' },
				error: { type: 'integer' },
			},
			required: ['found', 'partial', 'not_found', 'error'],
		},
		results: {
			type: 'array',
			items: {
				type: 'object',
				additionalProperties: false,
				properties: {
					i: { type: 'integer', description: '1-based reference number.' },
					ref: { type: 'string', description: 'The checked reference text (truncated).' },
					status: { type: 'string', enum: [STATUS_FOUND, STATUS_PARTIAL, STATUS_NOT_FOUND, STATUS_ERROR] },
					score: { type: 'number', description: 'Best-match confidence, 0..1.' },
					best: {
						oneOf: [
							{
								type: 'object',
								additionalProperties: false,
								properties: {
									source: { type: 'string' },
									title: { type: 'string' },
									year: { type: 'integer' },
									authors: { type: 'string' },
									venue: { type: 'string' },
									volume: { type: 'string' },
									issue: { type: 'string' },
									pages: { type: 'string' },
									doi: { type: 'string' },
									url: { type: 'string' },
									retracted: { type: 'boolean' },
									pubType: { type: 'string' },
								},
								required: ['source', 'title'],
							},
							{ type: 'null' },
						],
					},
					note: { type: 'string' },
					format: { type: 'string', description: 'Citation style detected for this reference.' },
					corrected: {
						type: 'string',
						description: 'Corrected/normalized citation built from the verified real record in this reference\u2019s style (suppressed when identity is ambiguous or conflicting).',
					},
					mismatches: {
						type: 'array',
						items: {
							type: 'object',
							additionalProperties: false,
							properties: {
								field: { type: 'string' },
								input: { type: 'string' },
								expected: { type: 'string' },
								source: { type: 'string' },
								code: { type: 'string' },
							},
							required: ['field', 'input', 'expected'],
						},
					},
					warnings: {
						type: 'array',
						items: {
							type: 'object',
							additionalProperties: false,
							properties: {
								code: { type: 'string' },
								message: { type: 'string' },
								source: { type: 'string' },
								url: { type: 'string' },
							},
							required: ['code', 'message'],
						},
					},
					sources: {
						type: 'array',
						items: {
							type: 'object',
							additionalProperties: false,
							properties: {
								source: { type: 'string' },
								ok: { type: 'boolean' },
								candidates: { type: 'integer' },
								error: { type: 'string' },
							},
							required: ['source', 'ok'],
						},
					},
				},
				required: ['i', 'ref', 'status'],
			},
		},
	},
	required: ['total', 'checked', 'truncated', 'source', 'extraction', 'format', 'summary', 'results'],
};

function countRefLines(text) {
	if (typeof text !== 'string') return 0;
	if (/@[A-Za-z]+\s*[{(]/.test(text)) return (text.match(/@[A-Za-z]+\s*[{(]/g) || []).length;
	return text.split(/\r?\n/).filter((l) => l.trim().length > 10).length;
}

function withIndex(r, i) {
	const out = { i };
	for (const [k, v] of Object.entries(r)) if (v !== undefined) out[k] = v;
	return out;
}

// ── plugin entry ─────────────────────────────────────────────────────────────

export function apply(ctx, _config) {
	ctx.tools.register({
		name: 'reference_checker',
		description:
			'Verify that a paper\u2019s references are real publications, detect field-level discrepancies/retractions/mismatched DOIs, and provide corrected citations. Checks every reference against Crossref, OpenAlex, DataCite (for DOIs), arXiv (HTTPS), and PubMed (for PMIDs), reporting per-reference status (found / partial / not_found / error), closest verified record, field mismatches, warnings (e.g. doi_mismatch, doi_not_found, retracted, ambiguous_candidates), and style-matched `corrected` citations (APA, GB/T 7714, IEEE, Vancouver, MLA, Chicago, Harvard, ACS, or BibTeX). ' +
			'Two ways to feed it: `references` = pasted text (one citation per line or BibTeX); `path` = a file to read — .pdf, .docx, .bib, .tex (thebibliography or linked .bib files), or .txt/.md/other text. For a whole paper document the references section is located automatically. ' +
			'Use when the user asks to check/verify/validate/fix references, bibliography, or citations, including "检查这份论文的参考文献是否真实" or "把错误的参考文献改成正确的". ' +
			'A not_found verdict means "no close match in these public indexes" — report it as such; do not claim the reference is definitely fake (old, internal, or non-indexed works are also missed).',
		parameters: {
			type: 'object',
			additionalProperties: false,
			properties: {
				references: {
					type: 'string',
					description: 'Pasted reference text or full document text: one citation per line, or a BibTeX document with @article/@inproceedings/... entries.',
				},
				path: {
					type: 'string',
					description:
						'Path to a file to check: .pdf, .docx, .bib, .tex, .txt, .md, or other text. For a paper file the references section is located automatically. Relative paths are resolved against the session workspace when possible, otherwise the process working directory.',
				},
				maxRefs: {
					type: 'integer',
					description: 'Optional upper bound on how many references to check (default 50, hard cap 200).',
				},
			},
		},
		output: {
			schema: RESULT_SCHEMA,
			render: (_args, value) => [{ type: 'text', text: renderReport(value) }],
			presentationMeta: (args, value) => buildPresentationMeta(args, value),
		},
		timeoutMs: 600000,
		isConcurrencySafe: () => true,
		presentCall: (args) => {
			const p = args && typeof args.path === 'string' ? args.path : '';
			const n = countRefLines(args && args.references);
			let title = '参考文献检查';
			if (p) title = `参考文献检查 · ${p}`;
			else if (n > 0) title = `参考文献检查 (${n} 条)`;
			return {
				card: 'generic',
				title,
				kind: 'search',
				rawInput: p || String((args && args.references) || '').slice(0, 200),
			};
		},
		async execute(args, exec) {
			const textArg = typeof (args && args.references) === 'string' ? args.references.trim() : '';
			const pathArg = typeof (args && args.path) === 'string' ? args.path.trim() : '';
			if (!textArg && !pathArg) {
				throw new Error('Provide `references` (pasted text) and/or `path` (a file: .pdf/.docx/.bib/.tex/.txt/.md/...).');
			}
			const maxRefs = Number.isInteger(args && args.maxRefs) && args.maxRefs > 0
				? Math.min(args.maxRefs, HARD_MAX_REFS)
				: DEFAULT_MAX_REFS;

			const signal = exec && exec.signal;
			if (signal && signal.aborted) throw new Error('aborted');

			let source = 'pasted-text';
			let sourcePath;
			let docTitle;
			let extractionNote;
			let extracted;

			if (pathArg) {
				source = 'file';
				sourcePath = resolveInputPath(pathArg, exec);
				const doc = loadDocument(sourcePath);
				if (doc.kind === 'pdf') {
					const pdf = await extractPdf(doc.buf, signal);
					docTitle = pdf.docTitle;
					if (!pdf.text || !pdf.text.trim()) {
						throw new Error('PDF 没有可提取的文本层(可能是扫描件)。请提供文本版 PDF,或直接粘贴参考文献。');
					}
					extracted = extractReferences(pdf.text, 'pdf', doc.dir);
				} else if (doc.kind === 'docx') {
					const docx = extractDocx(doc.buf);
					docTitle = docx.docTitle;
					if (!docx.text || !docx.text.trim()) {
						throw new Error('DOCX 文档未提取到可读文本内容。');
					}
					extracted = extractReferences(docx.text, 'docx', doc.dir, { endnotesText: docx.endnotesText });
				} else {
					extracted = extractReferences(doc.text, doc.kind, doc.dir);
				}
				extractionNote = extracted.note;
			} else {
				if (textArg.length > LIMITS.MAX_TEXT_CHARS) {
					throw new Error(`Pasted input exceeds character limit (${textArg.length} > ${LIMITS.MAX_TEXT_CHARS}).`);
				}
				extracted = extractReferences(textArg, null, undefined);
				extractionNote = extracted.note;
			}

			if (extracted.refs.length === 0) {
				throw new Error(extractionNote || 'No references found in the input. For a paper document, make sure a References/Bibliography section (or BibTeX/tex bibliography) is present.');
			}

			const checkedRefs = extracted.refs.slice(0, maxRefs);
			const fmtOverride = extracted.extraction === 'bibtex' || extracted.extraction === 'bibtex-via-tex'
				? 'bibtex'
				: undefined;
			const rawResults = await verifyReferences(checkedRefs, {
				signal,
				concurrency: REF_CONCURRENCY,
				fmtOverride,
				transport: defaultTransport,
			});
			const results = rawResults.map((r, idx) => withIndex(r, idx + 1));
			const summary = { found: 0, partial: 0, not_found: 0, error: 0 };
			for (const r of results) summary[r.status] += 1;

			const out = {
				total: extracted.refs.length,
				checked: checkedRefs.length,
				truncated: extracted.refs.length > maxRefs,
				source,
				extraction: extracted.extraction,
				format: dominantFormat(extracted, results),
				summary,
				results,
			};
			if (sourcePath) out.path = sourcePath;
			if (docTitle) out.docTitle = docTitle;
			if (extractionNote) out.note = extractionNote;
			return out;
		},
	});
}

// Re-export all v1.1.1 helpers + new modular APIs for tests and downstream use
export {
	buildPresentationMeta,
	cleanLatex,
	compareFields,
	decodeTextSmart,
	detectLineFormat,
	dominantFormat,
	escapeMarkdown,
	extractDocx,
	extractIdentifiers,
	extractPdf,
	extractPublicationYear,
	extractReferences,
	findReferencesSection,
	firstAuthorFrom,
	FORMAT_LABELS,
	formatCitation,
	guessTitleFromLine,
	leadingAuthor,
	LIMITS,
	matchAuthor,
	normTokens,
	parseBibtex,
	readTextSmart,
	renderReport,
	resetTransportState,
	resolveInputPath,
	scoreCandidate,
	splitEntries,
	splitEntriesDetailed,
	titleSimilarity,
	verifyOne,
	verifyReferences,
};
