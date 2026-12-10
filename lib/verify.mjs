/**
 * Two-stage bibliographic verification, bilingual (Latin + CJK bigram) title
 * matching, author identity verification, tiered candidate selection,
 * retraction/notice classification, and field-level mismatch auditing.
 */

import { guessTitleFromLine, normalizeArxivId, normalizeDoi } from './extract.mjs';
import {
	detectLineFormat,
	formatCitation,
	splitName,
	STATUS_ERROR,
	STATUS_FOUND,
	STATUS_NOT_FOUND,
	STATUS_PARTIAL,
} from './format.mjs';
import {
	isEligibleForArxivTitleSearch,
	lookupArxivId,
	lookupDoi,
	lookupPmid,
	searchArxiv,
	searchCrossref,
	searchOpenAlex,
} from './sources.mjs';
import { defaultTransport } from './transport.mjs';

const CJK_RE = /[\u3400-\u9fff\uf900-\ufaff]/;

const TITLE_STOPWORDS = new Set([
	'a', 'an', 'the', 'is', 'are', 'was', 'were', 'be', 'been', 'being', 'of', 'in', 'on',
	'for', 'to', 'and', 'or', 'by', 'with', 'at', 'from', 'as', 'it', 'its', 'this', 'that',
	'these', 'those', 'we', 'you', 'he', 'she', 'they', 'i', 'all', 'any', 'but', 'not', 'no',
	'do', 'does', 'did', 'have', 'has', 'had', 'than', 'then', 'so', 'such', 'via', 'over',
	'under', 'about', 'into', 'out', 'up', 'down', 'off', 'our', 'their', 'your', 'my',
]);

/**
 * Strip Unicode combining accents after NFKD normalization and lowercase.
 * Preserves CJK characters and ASCII/Latin letters/digits.
 */
function normalizeText(s) {
	return String(s || '')
		.normalize('NFKC')
		.normalize('NFD')
		.replace(/[\u0300-\u036f]/g, '')
		.replace(/ł/g, 'l')
		.replace(/Ł/g, 'l')
		.replace(/ø/g, 'o')
		.replace(/Ø/g, 'o')
		.replace(/ß/g, 'ss')
		.toLowerCase();
}

/**
 * Bilingual tokenizer:
 * - Latin / digit words (`[a-z0-9]+`): keeps meaningful numbers inside titles
 *   (e.g. "COVID-19", "2020 Survey", "GPT-4").
 * - CJK runs (`[\u3400-\u9fff]+`): emits overlapping character bigrams (single
 *   character fallback for 1-char runs) so a 1-character typo in a Chinese
 *   title degrades gracefully instead of dropping similarity to 0.
 */
export function normTokens(s) {
	const norm = normalizeText(s);
	const raw = [];
	const re = /[a-z0-9]+|[\u3400-\u9fff]+/g;
	let m;
	while ((m = re.exec(norm)) !== null) {
		const chunk = m[0];
		if (CJK_RE.test(chunk)) {
			if (chunk.length === 1) {
				raw.push(chunk);
			} else {
				for (let i = 0; i < chunk.length - 1; i++) {
					raw.push(chunk.slice(i, i + 2));
				}
			}
		} else {
			raw.push(chunk);
		}
	}
	const filtered = raw.filter((t) => CJK_RE.test(t) || !TITLE_STOPWORDS.has(t));
	return filtered.length > 0 ? filtered : raw;
}

/**
 * Bilingual title similarity in `[0, 1]`:
 * - When `refTitleKnown` is true: balanced symmetric metric combining Jaccard
 *   and Dice (never asymmetric `min(db, ref)` containment that inflates 2-word
 *   vs 4-word titles to 0.75).
 * - When `refTitleKnown` is false (raw citation line): containment strictly
 *   divided by `dbSet.size` (the candidate title's tokens appearing in the
 *   citation line), with a penalty on ultra-short (<= 2 token) DB titles.
 */
export function titleSimilarity(dbTitle, refText, refTitleKnown) {
	const dbTokens = normTokens(dbTitle);
	const refTokens = normTokens(refText);
	const dbSet = new Set(dbTokens);
	const refSet = new Set(refTokens);
	if (dbSet.size === 0 || refSet.size === 0) return 0;

	let inter = 0;
	for (const t of dbSet) if (refSet.has(t)) inter += 1;
	if (inter === 0) return 0;

	if (refTitleKnown) {
		const jaccard = inter / (dbSet.size + refSet.size - inter);
		const dice = (2 * inter) / (dbSet.size + refSet.size);
		return 0.5 * jaccard + 0.5 * dice;
	}

	// Unsegmented citation line: denominator MUST be the candidate title length,
	// never `min(dbSet, refSet)`, and ultra-short DB titles are penalized.
	const dbContainment = inter / dbSet.size;
	const shortPenalty = dbSet.size <= 2 ? dbSet.size / 4 : 1;
	return dbContainment * shortPenalty;
}

// ── Author identity comparison ──────────────────────────────────────────────

function normalizeSurname(raw) {
	const s = normalizeText(raw).replace(/[^a-z\u3400-\u9fff\s'-]/g, ' ').replace(/\s+/g, ' ').trim();
	return s;
}

function surnameVariants(raw) {
	const norm = normalizeSurname(raw);
	if (!norm) return [];
	const out = new Set([norm]);
	// Compact apostrophes/hyphens: "o'neil" ↔ "oneil", "jean-luc" ↔ "jeanluc"
	const compact = norm.replace(/['\-\s]+/g, '');
	if (compact.length >= 2) out.add(compact);
	// Last token of multi-word particle surname ("van der waals" → also check "waals")
	const parts = norm.split(/[\s-]+/).filter(Boolean);
	if (parts.length > 1 && parts[parts.length - 1].length >= 2) {
		out.add(parts[parts.length - 1]);
	}
	return [...out];
}

function candidateAuthorSurnames(cand) {
	const list = Array.isArray(cand.authorsList) && cand.authorsList.length > 0
		? cand.authorsList
		: cand.authors
			? String(cand.authors).split(',').map((s) => ({ name: s.trim() })).filter((a) => a.name)
			: [];
	return list.map((a) => {
		const [family, given] = splitName(a);
		const full = CJK_RE.test(family) && given ? `${family}${given}` : family;
		return {
			raw: full || family || given,
			variants: surnameVariants(full || family || given),
			isCjk: CJK_RE.test(full || family || ''),
		};
	}).filter((x) => x.variants.length > 0);
}

function surnamesMatch(inputVariants, candAuthor) {
	for (const iv of inputVariants) {
		if (iv.length < 2 && !CJK_RE.test(iv)) continue;
		for (const cv of candAuthor.variants) {
			if (iv === cv) return true;
			// Chinese surname + full name match (e.g., "何恺明" vs "何恺明")
			if (CJK_RE.test(iv) && CJK_RE.test(cv) && (iv === cv || (iv.length >= 2 && cv.startsWith(iv)))) {
				return true;
			}
		}
	}
	return false;
}

/**
 * Compare reference first author against candidate authors while distinguishing
 * first-author match, co-author-only match, definite miss, and unknown (missing
 * metadata or cross-script transliteration such as CJK vs Latin).
 */
export function matchAuthor(cand, ref) {
	if (!ref.firstAuthor) return { status: 'unknown' };
	const inputVariants = surnameVariants(ref.firstAuthor);
	if (inputVariants.length === 0) return { status: 'unknown' };
	const inputIsCjk = CJK_RE.test(ref.firstAuthor);

	const candAuthors = candidateAuthorSurnames(cand);
	if (candAuthors.length === 0) return { status: 'unknown' };

	// Cross-script (e.g. CJK author vs Latin-only API metadata or vice versa):
	// do not fabricate a hard mismatch without transliteration evidence.
	const allCandOppositeScript = candAuthors.every((a) => a.isCjk !== inputIsCjk);
	if (allCandOppositeScript) {
		return { status: 'unknown', inputFirst: ref.firstAuthor, candFirst: candAuthors[0].raw };
	}

	if (surnamesMatch(inputVariants, candAuthors[0])) {
		return { status: 'first_match', inputFirst: ref.firstAuthor, candFirst: candAuthors[0].raw };
	}
	for (let i = 1; i < candAuthors.length; i++) {
		if (surnamesMatch(inputVariants, candAuthors[i])) {
			return { status: 'coauthor_only', inputFirst: ref.firstAuthor, candFirst: candAuthors[0].raw, matchedIndex: i };
		}
	}
	return { status: 'miss', inputFirst: ref.firstAuthor, candFirst: candAuthors[0].raw };
}

// ── Candidate scoring ───────────────────────────────────────────────────────

function bestYearGap(refYear, cand) {
	if (typeof refYear !== 'number') return null;
	const years = [];
	if (typeof cand.year === 'number') years.push(cand.year);
	if (Array.isArray(cand.altYears)) {
		for (const y of cand.altYears) if (typeof y === 'number') years.push(y);
	}
	if (years.length === 0) return null;
	let minGap = Infinity;
	for (const y of years) {
		const g = Math.abs(refYear - y);
		if (g < minGap) minGap = g;
	}
	return minGap;
}

export function scoreCandidate(cand, ref) {
	const queryTitle = ref.title || (!ref.isBib ? guessTitleFromLine(ref.line) : undefined);
	const titleKnown = Boolean(queryTitle);
	const hasComparableTitleText = Boolean(queryTitle || (!ref.isBib && ref.line));
	const t = hasComparableTitleText ? titleSimilarity(cand.title, queryTitle || ref.line, titleKnown) : 0;
	const effectiveTokens = normTokens(queryTitle || cand.title).length;
	const isShortTitle = effectiveTokens <= 3;

	const yearGap = bestYearGap(ref.year, cand);
	let yearFactor = 1;
	if (yearGap !== null) {
		yearFactor = yearGap === 0 ? 1 : yearGap === 1 ? 0.9 : yearGap === 2 ? 0.4 : 0;
	}

	const authorMatch = matchAuthor(cand, ref);
	let authorFactor = 0.85;
	let authorMiss = false;
	let firstAuthorMismatch = false;
	if (authorMatch.status === 'first_match') {
		authorFactor = 1;
	} else if (authorMatch.status === 'coauthor_only') {
		authorFactor = 0.35;
		firstAuthorMismatch = true;
	} else if (authorMatch.status === 'miss') {
		authorFactor = 0;
		authorMiss = true;
	}

	// Metadata completeness tie-breaker (small weight, never overrides identity).
	let richness = 0;
	if (cand.doi) richness += 0.012;
	if (cand.venue && cand.venue.toLowerCase() !== 'arxiv preprint') richness += 0.01;
	if (cand.volume) richness += 0.005;
	if (cand.pages) richness += 0.005;
	if (Array.isArray(cand.authorsList) && cand.authorsList.length > 0) richness += 0.005;

	const rawScore = 0.72 * t + 0.16 * yearFactor + 0.12 * authorFactor;
	const score = Math.min(1, rawScore);
	return {
		t,
		hasComparableTitleText,
		yearGap,
		yearFactor,
		authorMatch,
		authorFactor,
		authorMiss,
		firstAuthorMismatch,
		isShortTitle,
		richness,
		score,
	};
}

// ── Field-level audit (venue, pages, volume, coauthors, preprint relation) ──

function isPreprintRecord(cand) {
	const t = String(cand.pubType || '').toLowerCase();
	const v = String(cand.venue || '').toLowerCase();
	return t === 'preprint' || t === 'posted-content' || cand.source === 'arXiv' || /\barxiv\b|\bbiorxiv\b|\bmedrxiv\b|\bssrn\b/.test(v);
}

function isRefPreprint(ref) {
	const v = String(ref.venue || '').toLowerCase();
	if (/\barxiv\b|\bbiorxiv\b|\bmedrxiv\b|\bssrn\b|preprint/.test(v)) return true;
	if (ref.arxivId && !ref.venue) return true;
	if (ref.doi && /^10\.48550\/arxiv\./i.test(ref.doi)) return true;
	return false;
}

const VENUE_ALIASES = [
	['neurips', 'advances in neural information processing systems', 'nips'],
	['cvpr', 'ieee/cvf conference on computer vision and pattern recognition', 'conference on computer vision and pattern recognition'],
	['iccv', 'ieee/cvf international conference on computer vision', 'international conference on computer vision'],
	['eccv', 'european conference on computer vision'],
	['icml', 'international conference on machine learning'],
	['iclr', 'international conference on learning representations'],
	['aaai', 'aaai conference on artificial intelligence'],
	['acl', 'annual meeting of the association for computational linguistics'],
	['emnlp', 'conference on empirical methods in natural language processing'],
	['pnas', 'proceedings of the national academy of sciences'],
	['jmlr', 'journal of machine learning research'],
	['tpami', 'ieee transactions on pattern analysis and machine intelligence'],
	['eesd', 'earthquake engineering & structural dynamics', 'earthquake engineering and structural dynamics'],
	['ress', 'reliability engineering & system safety', 'reliability engineering and system safety'],
];

const VENUE_STOPWORDS = new Set([
	'the', 'of', 'in', 'on', 'for', 'and', 'to', 'a', 'an', 'proceedings', 'proc',
	'international', 'conference', 'journal', 'transactions', 'trans', 'annual',
	'meeting', 'symposium', 'workshop', 'ieee', 'acm', 'vol', 'no', 'pp',
]);

function venueTokens(s) {
	const norm = normalizeText(s);
	return [...new Set((norm.match(/[a-z0-9]+|[\u3400-\u9fff]+/g) || []).filter((w) => !VENUE_STOPWORDS.has(w)))];
}

function venuesCompatible(refVenue, cand) {
	const candNames = [cand.venue, cand.shortVenue].filter(Boolean);
	if (!refVenue || candNames.length === 0) return true;
	const refNorm = normalizeText(refVenue).replace(/[^a-z0-9\u3400-\u9fff]+/g, ' ').trim();
	if (!refNorm) return true;

	for (const cn of candNames) {
		const cNorm = normalizeText(cn).replace(/[^a-z0-9\u3400-\u9fff]+/g, ' ').trim();
		if (!cNorm) continue;
		if (refNorm === cNorm || refNorm.includes(cNorm) || cNorm.includes(refNorm)) return true;

		// Alias group check (e.g. "CVPR" ↔ "IEEE Conference on Computer Vision and Pattern Recognition")
		for (const group of VENUE_ALIASES) {
			const rHit = group.some((g) => refNorm.includes(g));
			const cHit = group.some((g) => cNorm.includes(g));
			if (rHit && cHit) return true;
		}

		// Acronym check: e.g. "JSV" vs "Journal of Sound and Vibration"
		const cWords = cNorm.split(/\s+/).filter((w) => w.length > 0 && !['of', 'and', 'the', 'in', 'on', 'for'].includes(w));
		const cAcronym = cWords.map((w) => w[0]).join('');
		const refCompact = refNorm.replace(/\s+/g, '');
		if (cAcronym.length >= 2 && (refCompact === cAcronym || refNorm.split(/\s+/).includes(cAcronym))) return true;

		// Significant token overlap / abbreviation prefix match ("Comput." ↔ "Computer").
		// Use max(len) denominator and require full coverage for <= 2 distinctive words
		// so "Journal of Structural Engineering" != "Journal of Structural Dynamics".
		const rt = venueTokens(refVenue);
		const ct = venueTokens(cn);
		if (rt.length === 0 || ct.length === 0) return true;
		let overlap = 0;
		for (const a of rt) {
			if (ct.some((b) => a === b || (a.length >= 3 && b.startsWith(a)) || (b.length >= 3 && a.startsWith(b)))) {
				overlap += 1;
			}
		}
		const maxLen = Math.max(rt.length, ct.length);
		if (maxLen <= 2) {
			if (overlap === maxLen) return true;
		} else if (overlap / maxLen >= 0.65) {
			return true;
		}
	}
	return false;
}

function normalizePageRange(p) {
	const clean = String(p || '').trim().replace(/\s*[–—]+\s*/g, '-').replace(/\s+/g, '');
	const m = clean.match(/^([A-Za-z]?\d+)-([A-Za-z]?\d+)$/);
	if (!m) return { start: clean.toLowerCase(), end: clean.toLowerCase(), raw: clean };
	let end = m[2];
	// Expand shorthand page ranges with carry across tens/hundreds/thousands
	// (e.g., "5998-08" -> "5998-6008", "771-85" -> "771-785", "998-002" -> "998-1002").
	if (/^\d+$/.test(m[1]) && /^\d+$/.test(end) && end.length < m[1].length) {
		const startNum = Number(m[1]);
		let expanded = Number(m[1].slice(0, m[1].length - end.length) + end);
		if (expanded < startNum) {
			expanded += 10 ** end.length;
		}
		end = String(expanded);
	}
	return { start: m[1].toLowerCase(), end: end.toLowerCase(), raw: clean };
}

function pagesCompatible(refPages, candPages) {
	if (!refPages || !candPages) return true;
	const a = normalizePageRange(refPages);
	const b = normalizePageRange(candPages);
	if (a.start === b.start && a.end === b.end) return true;
	// Single start page vs full range ("770" vs "770-778")
	if (a.start === b.start && (a.start === a.end || b.start === b.end)) return true;
	return false;
}

/**
 * Audit field-level consistency between an input reference and a selected
 * candidate record. Never fabricates mismatches from missing metadata.
 */
export function compareFields(cand, ref, scored) {
	const mismatches = [];
	const warnings = [];

	const refPre = isRefPreprint(ref);
	const candPre = isPreprintRecord(cand);
	const versionSplit = refPre !== candPre;
	if (versionSplit) {
		warnings.push({
			code: 'preprint_published_match',
			message: refPre
				? `引文为预印本，命中记录为正式发表版（${cand.venue || cand.source}）；未混拼两版卷期页`
				: `引文指向正式出版物，但仅命中预印本记录（${cand.venue || cand.source}）；请核对正式发表元数据`,
			source: cand.source,
		});
	}

	// Year audit
	if (scored.yearGap !== null && scored.yearGap >= 2) {
		mismatches.push({
			field: 'year',
			input: String(ref.year),
			expected: String(cand.year),
			source: cand.source,
			code: 'year_mismatch',
		});
	}

	// First author audit
	if (scored.authorMatch.status === 'miss') {
		mismatches.push({
			field: 'first_author',
			input: String(ref.firstAuthor),
			expected: String(scored.authorMatch.candFirst || cand.authors || ''),
			source: cand.source,
			code: 'first_author_mismatch',
		});
	} else if (scored.authorMatch.status === 'coauthor_only') {
		mismatches.push({
			field: 'first_author',
			input: String(ref.firstAuthor),
			expected: String(scored.authorMatch.candFirst || cand.authors || ''),
			source: cand.source,
			code: 'first_author_order_mismatch',
		});
	}

	// Guard against truncated candidate author list (`authorsComplete === false`)
	if (Array.isArray(ref.authorsListed) && ref.authorsListed.length > 1 && cand.authorsComplete !== false) {
		const candAuthors = candidateAuthorSurnames(cand);
		if (candAuthors.length >= 2) {
			const missingCoauthors = [];
			for (let i = 1; i < ref.authorsListed.length; i++) {
				const co = ref.authorsListed[i];
				const coIsCjk = CJK_RE.test(co);
				if (candAuthors.every((a) => a.isCjk !== coIsCjk)) continue;
				const vars = surnameVariants(co);
				if (vars.length === 0) continue;
				if (!candAuthors.some((a) => surnamesMatch(vars, a))) {
					missingCoauthors.push(co);
				}
			}
			if (missingCoauthors.length > 0) {
				mismatches.push({
					field: 'authors',
					input: missingCoauthors.join(', '),
					expected: cand.authors || candAuthors.slice(0, 6).map((a) => a.raw).join(', '),
					source: cand.source,
					code: 'coauthor_mismatch',
				});
			}
		}
	}

	// Venue, volume, issue, pages: skip strict cross-comparison when one side is
	// a preprint and the other is the published version (different edition metadata).
	if (!versionSplit) {
		if (ref.venue && cand.venue && !venuesCompatible(ref.venue, cand)) {
			mismatches.push({
				field: 'venue',
				input: String(ref.venue),
				expected: String(cand.venue),
				source: cand.source,
				code: 'venue_mismatch',
			});
		}
		if (ref.volume && cand.volume && String(ref.volume).trim().toLowerCase() !== String(cand.volume).trim().toLowerCase()) {
			mismatches.push({
				field: 'volume',
				input: String(ref.volume),
				expected: String(cand.volume),
				source: cand.source,
				code: 'volume_mismatch',
			});
		}
		if (ref.issue && cand.issue && String(ref.issue).trim().toLowerCase() !== String(cand.issue).trim().toLowerCase()) {
			mismatches.push({
				field: 'issue',
				input: String(ref.issue),
				expected: String(cand.issue),
				source: cand.source,
				code: 'issue_mismatch',
			});
		}
		if (ref.pages && cand.pages && !pagesCompatible(ref.pages, cand.pages)) {
			mismatches.push({
				field: 'pages',
				input: String(ref.pages),
				expected: String(cand.pages),
				source: cand.source,
				code: 'pages_mismatch',
			});
		}
	}

	// Retraction / notice warnings
	if (cand.isNotice) {
		warnings.push({
			code: 'retraction_notice',
			message: '命中记录本身是一条撤稿/撤回通知，并非原论文',
			source: cand.source,
			...(cand.url ? { url: cand.url } : {}),
		});
	}
	if (cand.retracted) {
		const notice = Array.isArray(cand.notices) ? cand.notices.find((n) => n.kind === 'retracted') : null;
		warnings.push({
			code: 'retracted',
			message: '该文献已被标记为撤稿/撤回，请务必核实',
			source: cand.source,
			...(notice && notice.url ? { url: notice.url } : cand.url ? { url: cand.url } : {}),
		});
	}
	if (Array.isArray(cand.notices)) {
		const hasReinstated = cand.notices.some((n) => n.kind === 'reinstated');
		if (hasReinstated) {
			const n = cand.notices.find((x) => x.kind === 'reinstated');
			warnings.push({
				code: 'reinstated',
				message: '该文献存在正式恢复（reinstated）记录，请核对最新状态',
				source: cand.source,
				...(n && n.url ? { url: n.url } : {}),
			});
		}
		const concern = cand.notices.find((x) => x.kind === 'expression_of_concern');
		if (concern) {
			warnings.push({
				code: 'expression_of_concern',
				message: '该文献存在学术关注声明（Expression of Concern）',
				source: cand.source,
				...(concern.url ? { url: concern.url } : {}),
			});
		}
		const corr = cand.notices.find((x) => x.kind === 'corrected');
		if (corr) {
			warnings.push({
				code: 'correction_notice',
				message: '该文献存在勘误/更正记录（Erratum / Corrigendum）',
				source: cand.source,
				...(corr.url ? { url: corr.url } : {}),
			});
		}
	}

	return { mismatches, warnings, versionSplit };
}

// ── Entity deduplication & tiered selection ─────────────────────────────────

function entityKey(cand) {
	if (cand.doi) return `doi:${cand.doi.toLowerCase()}`;
	if (cand.arxivBaseId) return `arxiv:${cand.arxivBaseId.toLowerCase()}`;
	if (cand.pmid) return `pmid:${cand.pmid}`;
	const tKey = normTokens(cand.title).slice(0, 8).join('_');
	const firstFam = candidateAuthorSurnames(cand)[0]?.variants[0] || '';
	return `title:${tKey}|${firstFam}|${cand.year || ''}`;
}

/**
 * Merge records for the SAME edition/entity (same DOI or same arXiv ID) to
 * combine completeness + retraction notices without ever mixing preprint and
 * published journal volume/pages.
 */
function mergeSameEntity(existing, incoming) {
	const samePreprintClass = isPreprintRecord(existing) === isPreprintRecord(incoming);
	const out = { ...existing };
	// Prefer Crossref/DataCite/PubMed over OpenAlex for structured bibliographic fields when same edition.
	const sourceRank = { Crossref: 4, PubMed: 4, DataCite: 3, OpenAlex: 2, arXiv: 1 };
	const preferIncoming = (sourceRank[incoming.source] || 0) > (sourceRank[existing.source] || 0);

	if (samePreprintClass) {
		if (!out.venue || (preferIncoming && incoming.venue)) out.venue = incoming.venue;
		if (!out.shortVenue && incoming.shortVenue) out.shortVenue = incoming.shortVenue;
		if (!out.volume || (preferIncoming && incoming.volume)) out.volume = incoming.volume;
		if (!out.issue || (preferIncoming && incoming.issue)) out.issue = incoming.issue;
		if (!out.pages || (preferIncoming && incoming.pages)) out.pages = incoming.pages;
		if (!out.publisher && incoming.publisher) out.publisher = incoming.publisher;
		if ((!out.authorsList || out.authorsList.length === 0) && incoming.authorsList) {
			out.authorsList = incoming.authorsList;
			out.authors = incoming.authors;
		}
		if (typeof out.year !== 'number' && typeof incoming.year === 'number') out.year = incoming.year;
		if (Array.isArray(incoming.altYears) || typeof incoming.year === 'number') {
			const mergedYears = new Set([
				...(typeof out.year === 'number' ? [out.year] : []),
				...(Array.isArray(out.altYears) ? out.altYears : []),
				...(typeof incoming.year === 'number' ? [incoming.year] : []),
				...(Array.isArray(incoming.altYears) ? incoming.altYears : []),
			]);
			if (mergedYears.size > 1) out.altYears = [...mergedYears];
		}
		if (preferIncoming && incoming.source) out.source = incoming.source;
	}

	// Combine notices/retraction evidence while deduplicating so OpenAlex +
	// Crossref/Retraction Watch do not falsely count as two independent votes.
	if (incoming.retracted) out.retracted = true;
	if (incoming.isNotice) out.isNotice = true;
	if (Array.isArray(incoming.notices) && incoming.notices.length > 0) {
		const combined = [...(Array.isArray(out.notices) ? out.notices : []), ...incoming.notices];
		const seen = new Set();
		out.notices = combined.filter((n) => {
			const k = `${n.kind}:${n.targetDoi || ''}`;
			if (seen.has(k)) return false;
			seen.add(k);
			return true;
		});
		if (out.notices.some((n) => n.kind === 'reinstated')) out.retracted = false;
	}
	return out;
}

function deduplicateCandidates(rawCandidates) {
	const byKey = new Map();
	for (const c of rawCandidates) {
		if (!c || !c.title) continue;
		const key = entityKey(c);
		const prev = byKey.get(key);
		byKey.set(key, prev ? mergeSameEntity(prev, c) : { ...c });
	}
	return [...byKey.values()];
}

function classifyTier(entry, ref, confirmedIdKeys, idOnlyKeys) {
	const { cand, scored, audit } = entry;
	const key = entityKey(cand);
	const isIdConfirmed = confirmedIdKeys.has(key);
	const isIdOnly = idOnlyKeys.has(key);
	const hasHardConflict = scored.authorMiss || scored.firstAuthorMismatch ||
		(scored.yearGap !== null && scored.yearGap >= 3) ||
		Boolean(cand.isNotice);
	const shortOk = !scored.isShortTitle || scored.authorMatch.status === 'first_match' || isIdConfirmed;

	if (isIdOnly && !cand.isNotice && !scored.authorMiss && !scored.firstAuthorMismatch) {
		return 4;
	}
	if (isIdConfirmed && !cand.isNotice && !scored.authorMiss && scored.t >= 0.65) {
		return 4;
	}
	if (scored.t >= 0.75 && !hasHardConflict && shortOk && !cand.retracted && audit.mismatches.length === 0) {
		return 3;
	}
	if (scored.t >= 0.75 && !scored.authorMiss && !scored.firstAuthorMismatch && !cand.isNotice && shortOk) {
		return 2.5;
	}
	if (scored.t >= 0.55 && !scored.authorMiss && !cand.isNotice) {
		return 2;
	}
	if (scored.t >= 0.55) {
		return 1;
	}
	return 0;
}

function candidateMatchesQueriedIdentifier(kind, queried, cand) {
	if (!cand) return false;
	if (kind === 'doi') {
		if (!cand.doi) return false;
		return cand.doi.toLowerCase() === String(queried || '').toLowerCase();
	}
	if (kind === 'arxiv') {
		const qNorm = normalizeArxivId(String(queried || ''));
		const cBase = cand.arxivBaseId || (cand.arxivId ? normalizeArxivId(cand.arxivId)?.base : undefined);
		if (!qNorm || !cBase) return false;
		return cBase.toLowerCase() === qNorm.base.toLowerCase();
	}
	if (kind === 'pmid') {
		return String(cand.pmid || '') === String(queried || '');
	}
	return false;
}

// ── Single-reference two-stage verification ─────────────────────────────────

export async function verifyOne(ref, signal, index, fmtOverride, opts = {}) {
	const transport = opts.transport || defaultTransport;
	const env = opts.env || process.env;
	const base = { ref: String(ref.line || '').slice(0, 240) };

	if (ref.isBib && !ref.title && !ref.doi && !ref.arxivId && !ref.pmid) {
		return { ...base, status: STATUS_ERROR, note: 'BibTeX 条目缺少 title/DOI/arXiv 等可核对字段，无法核对' };
	}

	const sources = [];
	const rawCandidates = [];
	const extraWarnings = [];
	const extraMismatches = [];
	const confirmedIdKeys = new Set();
	const idOnlyKeys = new Set();

	const hasTitle = Boolean(ref.title || (!ref.isBib && guessTitleFromLine(ref.line)));
	const hasComparableTitleText = Boolean(ref.title || (!ref.isBib && ref.line && guessTitleFromLine(ref.line)));
	let idConfirmedStrong = false;

	// ── Stage 1: Direct identifier lookups (DOI / arXiv ID / PMID) ──────────
	const idJobs = [];
	if (ref.doi) idJobs.push({ kind: 'doi', queried: ref.doi, run: () => lookupDoi(ref.doi, { signal, transport, env }) });
	if (ref.arxivId) idJobs.push({ kind: 'arxiv', queried: ref.arxivId, run: () => lookupArxivId(ref.arxivId, { signal, transport }) });
	if (ref.pmid) idJobs.push({ kind: 'pmid', queried: ref.pmid, run: () => lookupPmid(ref.pmid, { signal, transport }) });

	const evaluateIdentifierHit = (kind, queriedVal, hitCandidates) => {
		const idMatchedCands = hitCandidates.filter((c) => candidateMatchesQueriedIdentifier(kind, queriedVal, c));
		const mergedIdCands = deduplicateCandidates(idMatchedCands.length > 0 ? idMatchedCands : hitCandidates);
		const idCand = mergedIdCands[0];
		if (!idCand) return;

		const returnedSameId = candidateMatchesQueriedIdentifier(kind, queriedVal, idCand);
		if (!returnedSameId) {
			extraWarnings.push({
				code: `${kind}_mismatch`,
				message: `所查 ${kind.toUpperCase()} (${queriedVal}) 返回了不同标识的记录《${idCand.title}》`,
				source: idCand.source,
				...(idCand.url ? { url: idCand.url } : {}),
			});
			extraMismatches.push({
				field: kind,
				input: String(queriedVal),
				expected: String(idCand.doi || idCand.arxivId || idCand.pmid || idCand.title),
				source: idCand.source,
				code: `${kind}_mismatch`,
			});
			return;
		}

		const sc = scoreCandidate(idCand, ref);
		if (!hasComparableTitleText) {
			// Identifier-only entry (e.g. `@misc{x, doi={...}}` or author+DOI without title):
			// verify against any supplied author/year instead of requiring title overlap.
			const fieldConflict = sc.authorMiss || sc.firstAuthorMismatch || (sc.yearGap !== null && sc.yearGap >= 3);
			if (!fieldConflict) {
				const k = entityKey(idCand);
				confirmedIdKeys.add(k);
				idOnlyKeys.add(k);
				rawCandidates.push(...(idMatchedCands.length > 0 ? idMatchedCands : hitCandidates));
				if (!idCand.isNotice) idConfirmedStrong = true;
			} else {
				extraWarnings.push({
					code: `${kind}_mismatch`,
					message: `引文 ${kind.toUpperCase()} (${queriedVal}) 返回的记录《${idCand.title}》与引文作者/年份不符`,
					source: idCand.source,
					...(idCand.url ? { url: idCand.url } : {}),
				});
				extraMismatches.push({
					field: kind,
					input: String(queriedVal),
					expected: `指向《${idCand.title}》`,
					source: idCand.source,
					code: `${kind}_mismatch`,
				});
				rawCandidates.push(...(idMatchedCands.length > 0 ? idMatchedCands : hitCandidates));
			}
			return;
		}

		const matchesCitation = sc.t >= 0.55 && !sc.authorMiss;
		if (matchesCitation) {
			confirmedIdKeys.add(entityKey(idCand));
			rawCandidates.push(...(idMatchedCands.length > 0 ? idMatchedCands : hitCandidates));
			if (!idCand.isNotice && sc.t >= 0.70 && !sc.authorMiss) idConfirmedStrong = true;
		} else {
			extraWarnings.push({
				code: `${kind}_mismatch`,
				message: `引文 ${kind.toUpperCase()} (${queriedVal}) 实际指向另一篇文献《${idCand.title}》`,
				source: idCand.source,
				...(idCand.url ? { url: idCand.url } : {}),
			});
			extraMismatches.push({
				field: kind,
				input: String(queriedVal),
				expected: `指向《${idCand.title}》`,
				source: idCand.source,
				code: `${kind}_mismatch`,
			});
		}
	};

	if (idJobs.length > 0) {
		const idSettled = await Promise.allSettled(idJobs.map((j) => j.run()));
		for (let i = 0; i < idSettled.length; i++) {
			const job = idJobs[i];
			const res = idSettled[i];
			if (res.status !== 'fulfilled') {
				sources.push({ source: job.kind.toUpperCase(), ok: false, error: res.reason?.message || String(res.reason) });
				continue;
			}
			const val = res.value;
			sources.push(...(val.sources || []));

			if (job.kind === 'doi' && val.candidates.length === 0) {
				if (val.notFoundConfirmed) {
					extraWarnings.push({
						code: 'doi_not_found',
						message: `引文所给 DOI (${val.doi}) 在 Crossref 与 DataCite 均返回 404，疑似无效或拼写错误`,
						source: 'Crossref/DataCite',
					});
					extraMismatches.push({
						field: 'doi',
						input: val.doi,
						expected: 'not registered (404)',
						source: 'Crossref/DataCite',
						code: 'doi_not_found',
					});
				} else if (val.unverified) {
					extraWarnings.push({
						code: 'doi_unverified',
						message: `引文所给 DOI (${val.doi}) 因部分索引请求失败暂未完成核实`,
						source: 'DOI',
					});
				}
			} else if (val.candidates.length > 0) {
				evaluateIdentifierHit(job.kind, val.doi || val.arxivId || val.pmid || job.queried, val.candidates);
			}
		}
	}

	// ── Stage 2: Multi-source title/bibliographic search when needed ────────
	// Skip title search when identifier-only BibTeX entry had no title to search for.
	const canRunTitleSearch = hasTitle || (!ref.isBib && Boolean(ref.line));
	if (!idConfirmedStrong && canRunTitleSearch) {
		const queryTitle = ref.title || (!ref.isBib ? guessTitleFromLine(ref.line) : '') || '';
		const searchJobs = [
			{
				source: 'Crossref',
				run: () => searchCrossref(queryTitle, ref.firstAuthor, ref.line, { signal, transport }),
			},
			{
				source: 'OpenAlex',
				run: () => searchOpenAlex(queryTitle || ref.line, { signal, transport, env }),
			},
		];
		if (isEligibleForArxivTitleSearch(queryTitle)) {
			searchJobs.push({
				source: 'arXiv',
				run: () => searchArxiv(queryTitle, { signal, transport }),
			});
		}

		const settled = await Promise.allSettled(searchJobs.map((j) => j.run()));
		settled.forEach((s, idx) => {
			if (s.status === 'fulfilled') {
				rawCandidates.push(...s.value.candidates);
				sources.push({ source: s.value.source, ok: true, candidates: s.value.candidates.length });
			} else {
				sources.push({
					source: searchJobs[idx].source,
					ok: false,
					error: s.reason && s.reason.message ? s.reason.message : String(s.reason),
				});
			}
		});
	}

	// Detect partial source failure for transparent coverage reporting
	const failedSources = sources.filter((s) => !s.ok);
	const succeededSources = sources.filter((s) => s.ok);
	if (failedSources.length > 0 && succeededSources.length > 0) {
		extraWarnings.push({
			code: 'partial_source_failure',
			message: `部分数据源失败（${failedSources.map((s) => `${s.source}: ${s.error}`).join('; ')}），覆盖不完整`,
		});
	}

	const candidates = deduplicateCandidates(rawCandidates);

	if (candidates.length === 0) {
		if (succeededSources.length === 0) {
			return {
				...base,
				status: STATUS_ERROR,
				sources,
				note: '所有数据源均失败: ' + failedSources.map((s) => `${s.source}(${s.error})`).join('; '),
				...(extraWarnings.length > 0 ? { warnings: extraWarnings } : {}),
			};
		}
		return {
			...base,
			status: STATUS_NOT_FOUND,
			score: 0,
			sources,
			...(extraMismatches.length > 0 ? { mismatches: extraMismatches } : {}),
			...(extraWarnings.length > 0 ? { warnings: extraWarnings } : {}),
		};
	}

	// Score, audit, and tier every deduplicated candidate BEFORE picking a winner.
	const evaluated = candidates.map((cand) => {
		const scored = scoreCandidate(cand, ref);
		const audit = compareFields(cand, ref, scored);
		const entry = { cand, scored, audit, tier: 0 };
		entry.tier = classifyTier(entry, ref, confirmedIdKeys, idOnlyKeys);
		return entry;
	});

	evaluated.sort((a, b) => {
		if (b.tier !== a.tier) return b.tier - a.tier;
		const bRank = b.scored.score + b.scored.richness;
		const aRank = a.scored.score + a.scored.richness;
		if (Math.abs(bRank - aRank) > 1e-6) return bRank - aRank;
		return b.scored.t - a.scored.t;
	});

	const winner = evaluated[0];
	const runnerUp = evaluated[1];
	const winnerKey = entityKey(winner.cand);
	const isIdOnlyConfirmed = idOnlyKeys.has(winnerKey);

	// Ambiguity detection: two distinct entities in the same viable tier with
	// nearly indistinguishable scores.
	const isAmbiguous = Boolean(
		runnerUp &&
		winner.tier >= 2 &&
		runnerUp.tier === winner.tier &&
		Math.abs(winner.scored.score - runnerUp.scored.score) < 0.05 &&
		winnerKey !== entityKey(runnerUp.cand)
	);

	const allWarnings = [...extraWarnings, ...winner.audit.warnings];
	const allMismatches = [...extraMismatches, ...winner.audit.mismatches];

	// If DOI mismatch happened AND we found the real work whose DOI differs from
	// the erroneous input DOI, enrich the DOI mismatch expected value cleanly.
	if (winner.cand.doi && ref.doi && winner.cand.doi.toLowerCase() !== ref.doi.toLowerCase()) {
		const existingDoiMis = allMismatches.find((m) => m.field === 'doi');
		if (existingDoiMis) {
			existingDoiMis.expected = winner.cand.doi;
		} else {
			allMismatches.push({
				field: 'doi',
				input: ref.doi,
				expected: winner.cand.doi,
				source: winner.cand.source,
				code: 'doi_mismatch',
			});
		}
	}

	if (isAmbiguous) {
		allWarnings.push({
			code: 'ambiguous_candidates',
			message: `存在多个高分候选（如《${runnerUp.cand.title}》），无法唯一确定，已抑制自动更正版`,
			source: runnerUp.cand.source,
		});
	}

	const hasBlockingWarning = allWarnings.some((w) =>
		w.code === 'retracted' ||
		w.code === 'retraction_notice' ||
		w.code === 'doi_mismatch' ||
		w.code === 'doi_not_found' ||
		w.code === 'arxiv_mismatch' ||
		w.code === 'pmid_mismatch' ||
		w.code === 'ambiguous_candidates'
	);

	const hasBlockingMismatch = allMismatches.length > 0;
	const yearDisqualified = winner.scored.yearGap !== null && winner.scored.yearGap >= 3;
	const shortTitleReady = !winner.scored.isShortTitle ||
		winner.scored.authorMatch.status === 'first_match' ||
		confirmedIdKeys.has(winnerKey);

	const effectiveScore = isIdOnlyConfirmed ? 1 : winner.scored.score;
	const isFound =
		winner.tier >= 3 &&
		(isIdOnlyConfirmed || (winner.scored.score >= 0.80 && winner.scored.t >= 0.75)) &&
		!yearDisqualified &&
		!winner.scored.authorMiss &&
		!winner.scored.firstAuthorMismatch &&
		shortTitleReady &&
		!hasBlockingWarning &&
		!hasBlockingMismatch;

	const status = isFound
		? STATUS_FOUND
		: (winner.tier >= 1 || winner.scored.t >= 0.55 || isIdOnlyConfirmed)
			? STATUS_PARTIAL
			: STATUS_NOT_FOUND;

	const bestOut = { source: winner.cand.source, title: winner.cand.title };
	if (typeof winner.cand.year === 'number') bestOut.year = winner.cand.year;
	if (winner.cand.authors) bestOut.authors = winner.cand.authors;
	if (winner.cand.venue) bestOut.venue = winner.cand.venue;
	if (winner.cand.volume) bestOut.volume = winner.cand.volume;
	if (winner.cand.issue) bestOut.issue = winner.cand.issue;
	if (winner.cand.pages) bestOut.pages = winner.cand.pages;
	if (winner.cand.doi) bestOut.doi = winner.cand.doi;
	if (winner.cand.url) bestOut.url = winner.cand.url;
	if (winner.cand.retracted) bestOut.retracted = true;
	if (winner.cand.pubType) bestOut.pubType = winner.cand.pubType;

	const fmt = fmtOverride || detectLineFormat(ref.rawLine || ref.line);

	const out = {
		...base,
		status,
		score: Math.round(effectiveScore * 100) / 100,
		best: bestOut,
		format: fmt,
		sources,
	};

	if (allMismatches.length > 0) out.mismatches = allMismatches;
	if (allWarnings.length > 0) out.warnings = allWarnings;

	if (status !== STATUS_FOUND && yearDisqualified) {
		out.note = `年份差异 ${winner.scored.yearGap} 年，请人工核对`;
	} else if (status === STATUS_PARTIAL && winner.scored.authorMiss) {
		out.note = '第一作者与候选题名记录不匹配，请人工核对';
	} else if (status === STATUS_PARTIAL && winner.scored.firstAuthorMismatch) {
		out.note = '引文第一作者在真实记录中并非第一作者，请人工核对';
	}

	// Emit `corrected` ONLY when entity identity is genuinely trustworthy and
	// there is NO blocking warning (retracted, retraction_notice, identifier
	// mismatch, or ambiguous candidates).
	const suppressCorrectedForWarning = allWarnings.some((w) =>
		w.code === 'retracted' ||
		w.code === 'retraction_notice' ||
		w.code === 'doi_mismatch' ||
		w.code === 'arxiv_mismatch' ||
		w.code === 'pmid_mismatch' ||
		w.code === 'ambiguous_candidates'
	);

	const identityReliableForCorrection =
		(status === STATUS_FOUND || status === STATUS_PARTIAL) &&
		winner.tier >= 2 &&
		(isIdOnlyConfirmed || winner.scored.t >= 0.65) &&
		!winner.scored.authorMiss &&
		!winner.scored.firstAuthorMismatch &&
		!winner.cand.isNotice &&
		!suppressCorrectedForWarning &&
		shortTitleReady;

	if (identityReliableForCorrection) {
		const citationIndex = ref.origNumber || index;
		out.corrected = formatCitation(
			{ ...winner.cand, key: ref.key },
			fmt === 'plain' ? 'apa' : fmt,
			citationIndex
		);
	}

	return out;
}

export async function mapPool(items, limit, fn) {
	const out = new Array(items.length);
	let next = 0;
	const workerCount = Math.max(1, Math.min(limit, items.length));
	const workers = Array.from({ length: workerCount }, async () => {
		while (next < items.length) {
			const i = next;
			next += 1;
			out[i] = await fn(items[i], i);
		}
	});
	await Promise.all(workers);
	return out;
}

export async function verifyReferences(refs, { signal, concurrency = 4, fmtOverride, transport, env } = {}) {
	return mapPool(refs, concurrency, (ref, i) => verifyOne(ref, signal, i + 1, fmtOverride, { transport, env }));
}
