/**
 * Pure presentation model and filtering helpers for the dsh-reference-checker
 * client tool view. Unit-tested directly in Node and inlined into lib/client.js
 * by scripts/build-client.mjs (zero runtime dependencies).
 */

export function isSafeHttpUrl(urlStr) {
	if (typeof urlStr !== 'string') return false;
	const s = urlStr.trim();
	if (!s || s.length > 2048) return false;
	if (/[\u0000-\u0020\u007f<>'"`()\\]/.test(s)) return false;
	return /^https?:\/\/[^/\s@]+(?::\d{1,5})?(?:[/?#].*)?$/i.test(s);
}

export function parseToolArgs(argsRaw) {
	if (typeof argsRaw !== 'string' || !argsRaw.trim()) return {};
	try {
		const parsed = JSON.parse(argsRaw);
		return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
	} catch {
		return {};
	}
}

export function relativizeToCwd(filePath, cwd) {
	if (typeof filePath !== 'string' || !filePath) return '';
	if (typeof cwd !== 'string' || !cwd) return filePath;
	const root = cwd.replace(/[/\\]+$/, '');
	if (filePath.startsWith(`${root}/`) || filePath.startsWith(`${root}\\`)) {
		return filePath.slice(root.length + 1);
	}
	return filePath;
}

export function settledOutputText(block) {
	if (!block || !Array.isArray(block.content)) return null;
	const parts = [];
	for (const part of block.content) {
		if (!part || typeof part !== 'object') continue;
		if (part.type === 'text' && typeof part.text === 'string') parts.push(part.text);
		else if (part.type !== 'image') {
			try {
				parts.push(JSON.stringify(part, null, 2));
			} catch {
				// skip unserializable block
			}
		}
	}
	return parts.length > 0 ? parts.join('\n') : null;
}

/**
 * Validate and normalize persisted `block.meta` emitted by host
 * `output.presentationMeta`. Returns `null` for legacy/unknown payloads so the
 * client falls back cleanly to generic text rendering.
 */
export function parsePresentationMeta(meta) {
	if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return null;
	if (meta.plugin !== 'dsh-reference-checker' || meta.version !== 1) return null;
	if (!Array.isArray(meta.results)) return null;

	const summaryIn = meta.summary && typeof meta.summary === 'object' ? meta.summary : {};
	const summary = {
		found: Number.isInteger(summaryIn.found) ? summaryIn.found : 0,
		partial: Number.isInteger(summaryIn.partial) ? summaryIn.partial : 0,
		not_found: Number.isInteger(summaryIn.not_found) ? summaryIn.not_found : 0,
		error: Number.isInteger(summaryIn.error) ? summaryIn.error : 0,
	};

	const results = meta.results
		.filter((r) => r && typeof r === 'object')
		.map((r, idx) => {
			const status = ['found', 'partial', 'not_found', 'error'].includes(r.status) ? r.status : 'error';
			const bestIn = r.best && typeof r.best === 'object' ? r.best : null;
			const best = bestIn && typeof bestIn.title === 'string'
				? {
					source: typeof bestIn.source === 'string' ? bestIn.source : '',
					title: bestIn.title,
					year: Number.isInteger(bestIn.year) ? bestIn.year : undefined,
					authors: typeof bestIn.authors === 'string' ? bestIn.authors : '',
					venue: typeof bestIn.venue === 'string' ? bestIn.venue : '',
					volume: typeof bestIn.volume === 'string' ? bestIn.volume : '',
					issue: typeof bestIn.issue === 'string' ? bestIn.issue : '',
					pages: typeof bestIn.pages === 'string' ? bestIn.pages : '',
					doi: typeof bestIn.doi === 'string' ? bestIn.doi : '',
					url: isSafeHttpUrl(bestIn.url) ? bestIn.url : (
						typeof bestIn.doi === 'string' && bestIn.doi && isSafeHttpUrl(`https://doi.org/${bestIn.doi}`)
							? `https://doi.org/${bestIn.doi}`
							: ''
					),
					retracted: Boolean(bestIn.retracted),
					pubType: typeof bestIn.pubType === 'string' ? bestIn.pubType : '',
				}
				: null;

			const mismatches = Array.isArray(r.mismatches)
				? r.mismatches.filter((m) => m && typeof m.field === 'string').map((m) => ({
					field: m.field,
					input: String(m.input ?? ''),
					expected: String(m.expected ?? ''),
					source: typeof m.source === 'string' ? m.source : '',
					code: typeof m.code === 'string' ? m.code : '',
				}))
				: [];

			const warnings = Array.isArray(r.warnings)
				? r.warnings.filter((w) => w && typeof w.code === 'string').map((w) => ({
					code: w.code,
					message: String(w.message ?? ''),
					source: typeof w.source === 'string' ? w.source : '',
					url: isSafeHttpUrl(w.url) ? w.url : '',
				}))
				: [];

			const sources = Array.isArray(r.sources)
				? r.sources.filter((s) => s && typeof s.source === 'string').map((s) => ({
					source: s.source,
					ok: Boolean(s.ok),
					candidates: Number.isInteger(s.candidates) ? s.candidates : undefined,
					error: typeof s.error === 'string' ? s.error : '',
				}))
				: [];

			return {
				i: Number.isInteger(r.i) ? r.i : idx + 1,
				ref: typeof r.ref === 'string' ? r.ref : '',
				status,
				score: typeof r.score === 'number' && Number.isFinite(r.score) ? r.score : undefined,
				format: typeof r.format === 'string' ? r.format : '',
				note: typeof r.note === 'string' ? r.note : '',
				corrected: typeof r.corrected === 'string' ? r.corrected : '',
				compacted: Boolean(r.compacted),
				best,
				mismatches,
				warnings,
				sources,
			};
		});

	const hlIn = meta.highlights && typeof meta.highlights === 'object' ? meta.highlights : {};
	const highlights = {
		retracted: Number.isInteger(hlIn.retracted)
			? hlIn.retracted
			: results.filter((r) => (r.best && r.best.retracted) || r.warnings.some((w) => w.code === 'retracted')).length,
		idIssues: Number.isInteger(hlIn.idIssues)
			? hlIn.idIssues
			: results.filter((r) => r.warnings.some((w) => w.code === 'doi_mismatch' || w.code === 'arxiv_mismatch' || w.code === 'pmid_mismatch' || w.code === 'doi_not_found')).length,
		fieldMismatches: Number.isInteger(hlIn.fieldMismatches)
			? hlIn.fieldMismatches
			: results.filter((r) => r.mismatches.length > 0).length,
	};

	return {
		total: Number.isInteger(meta.total) ? meta.total : results.length,
		checked: Number.isInteger(meta.checked) ? meta.checked : results.length,
		truncated: Boolean(meta.truncated),
		partial: Boolean(meta.partial),
		omitted: Number.isInteger(meta.omitted) && meta.omitted > 0 ? meta.omitted : 0,
		source: meta.source === 'file' ? 'file' : 'pasted-text',
		extraction: typeof meta.extraction === 'string' ? meta.extraction : '',
		format: typeof meta.format === 'string' ? meta.format : 'plain',
		path: typeof meta.path === 'string' ? meta.path : '',
		displayPath: typeof meta.displayPath === 'string' ? meta.displayPath : '',
		docTitle: typeof meta.docTitle === 'string' ? meta.docTitle : '',
		note: typeof meta.note === 'string' ? meta.note : '',
		summary,
		highlights,
		results,
	};
}

export function hasItemIssue(item) {
	if (!item) return false;
	return item.status !== 'found' ||
		(item.best && item.best.retracted) ||
		item.mismatches.length > 0 ||
		item.warnings.some((w) => w.code !== 'partial_source_failure');
}

export function filterItems(items, { filter = 'all', query = '' } = {}) {
	const q = String(query || '').trim().toLowerCase();
	return (items || []).filter((item) => {
		if (filter === 'issues' && !hasItemIssue(item)) return false;
		if (filter === 'found' && item.status !== 'found') return false;
		if (filter === 'partial' && item.status !== 'partial') return false;
		if (filter === 'not_found' && item.status !== 'not_found') return false;
		if (filter === 'error' && item.status !== 'error') return false;
		if (!q) return true;
		const hay = [
			item.ref,
			item.best && item.best.title,
			item.best && item.best.authors,
			item.best && item.best.venue,
			item.best && item.best.doi,
			item.note,
			item.corrected,
			...item.warnings.map((w) => `${w.code} ${w.message}`),
			...item.mismatches.map((m) => `${m.field} ${m.input} ${m.expected}`),
		].filter(Boolean).join(' ').toLowerCase();
		return hay.includes(q);
	});
}

/** Entries rendered before the "show more" control. */
export const PAGE_SIZE = 50;

/**
 * Join every available corrected citation verbatim — no synthetic numbering,
 * so IEEE `[1]` prefixes and BibTeX entries stay paste-ready. BibTeX entries
 * are separated by a blank line; every other style by a single newline.
 */
export function buildCorrectedBundle(items, format = '') {
	const list = (items || []).filter((r) => r && r.corrected);
	if (list.length === 0) return '';
	const separator = format === 'bibtex' ? '\n\n' : '\n';
	return list.map((r) => r.corrected).join(separator);
}

export function formatFieldLabel(field, zh) {
	const mapZh = {
		year: '年份',
		first_author: '第一作者',
		authors: '合著者',
		venue: '期刊/会议',
		volume: '卷号',
		issue: '期号',
		pages: '页码',
		doi: 'DOI',
		arxiv: 'arXiv',
		pmid: 'PMID',
	};
	const mapEn = {
		year: 'Year',
		first_author: 'First author',
		authors: 'Co-authors',
		venue: 'Venue',
		volume: 'Volume',
		issue: 'Issue',
		pages: 'Pages',
		doi: 'DOI',
		arxiv: 'arXiv',
		pmid: 'PMID',
	};
	return (zh ? mapZh : mapEn)[field] || field;
}

export function formatWarningBadge(code, zh) {
	const mapZh = {
		retracted: '已撤稿',
		retraction_notice: '撤稿通知',
		doi_mismatch: 'DOI 错配',
		doi_not_found: 'DOI 无效',
		doi_unverified: 'DOI 未核实',
		arxiv_mismatch: 'arXiv 错配',
		pmid_mismatch: 'PMID 错配',
		ambiguous_candidates: '候选歧义',
		preprint_published_match: '预印本/正式版',
		expression_of_concern: '关注声明',
		correction_notice: '存在勘误',
		reinstated: '已恢复',
		partial_source_failure: '部分源失败',
		year_mismatch: '年份不符',
		first_author_mismatch: '第一作者不符',
		first_author_order_mismatch: '作者顺序不符',
		coauthor_mismatch: '合著者不符',
		venue_mismatch: '刊名不符',
		volume_mismatch: '卷号不符',
		issue_mismatch: '期号不符',
		pages_mismatch: '页码不符',
	};
	const mapEn = {
		retracted: 'Retracted',
		retraction_notice: 'Retraction notice',
		doi_mismatch: 'DOI mismatch',
		doi_not_found: 'DOI 404',
		doi_unverified: 'DOI unverified',
		arxiv_mismatch: 'arXiv mismatch',
		pmid_mismatch: 'PMID mismatch',
		ambiguous_candidates: 'Ambiguous',
		preprint_published_match: 'Preprint/Published',
		expression_of_concern: 'Concern',
		correction_notice: 'Correction',
		reinstated: 'Reinstated',
		partial_source_failure: 'Partial coverage',
		year_mismatch: 'Year mismatch',
		first_author_mismatch: 'First author mismatch',
		first_author_order_mismatch: 'Author order mismatch',
		coauthor_mismatch: 'Co-author mismatch',
		venue_mismatch: 'Venue mismatch',
		volume_mismatch: 'Volume mismatch',
		issue_mismatch: 'Issue mismatch',
		pages_mismatch: 'Pages mismatch',
	};
	return (zh ? mapZh : mapEn)[code] || code;
}

export function formatStatusLabel(status, zh) {
	if (status === 'found') return zh ? '已核实' : 'Verified';
	if (status === 'partial') return zh ? '存疑/有差异' : 'Check';
	if (status === 'not_found') return zh ? '未查到' : 'Not found';
	return zh ? '查询失败' : 'Error';
}
