/**
 * Citation style detection, normalized corrected-citation formatting,
 * safe Markdown report rendering, and structured presentationMeta builder.
 */

import { isSafeExternalUrl } from './transport.mjs';

export const STATUS_FOUND = 'found';
export const STATUS_PARTIAL = 'partial';
export const STATUS_NOT_FOUND = 'not_found';
export const STATUS_ERROR = 'error';

/**
 * Leading Vancouver-style author token: "Vaswani A," / "García AB," / "O’Neil CDE."
 * Exported so extract.mjs and format.mjs stay strictly synchronized.
 */
export const VANCOUVER_AUTHOR_LEAD_RE = /^\p{Lu}[\p{L}'’.-]+\s+\p{Lu}{1,3}(?:\s+\p{Lu}{1,3})*\s*([,.])\s*/u;

export const FORMAT_LABELS = {
	apa: 'APA',
	gb: 'GB/T 7714',
	ieee: 'IEEE',
	mla: 'MLA',
	vancouver: 'Vancouver/AMA',
	chicago: 'Chicago',
	harvard: 'Harvard',
	acs: 'ACS',
	bibtex: 'BibTeX',
	plain: '通用',
	mixed: '混合',
};

export const EXTRACTION_LABELS = {
	bibtex: 'BibTeX 条目',
	'bibtex-via-tex': '\\bibliography 关联的 .bib 文件',
	'tex-bibliography': 'thebibliography 块',
	'docx-references-section': 'DOCX 自动定位的 References 章节',
	'docx-plain-lines': 'DOCX 按行解析',
	'docx-endnotes': 'DOCX 尾注/脚注提取',
	'references-section': '自动定位的 References 章节',
	'plain-lines': '按行解析',
};

const CJK_RE = /[\u3400-\u9fff\uf900-\ufaff]/;

/**
 * Detect the citation style of one reference line.
 * Accepts either the raw line (with original `[1]` numbering preserved) or a
 * stripped line. Ordered from least ambiguous to most ambiguous.
 */
export function detectLineFormat(line) {
	const l = String(line || '').trim();
	if (!l) return 'plain';
	if (/\[(?:J|M|D|C|R|N|P|S|Z|CP|DB|EB|OL)(?:\/[A-Z]+)?\]\s*[.,]?/i.test(l) || /(^|\s)\/(J|M|D|C)\b/.test(l)) return 'gb';
	// Only the final author introduced by "and" may consume free text up to
	// the title. Keep that suffix outside the repeated list of author names.
	if (/^(?:\[\d{1,4}\]\s*)?[A-Z]\.(?:\s*[A-Z]\.)*\s+[\p{L}'’-]+(?:\s*,\s*(?:[A-Z]\.(?:\s*[A-Z]\.)*\s+[\p{L}'’-]+|et al\.?))*\s*(?:,\s*(?:and\s+[A-Z]\.[^"“]*)?)?["“]/u.test(l)) return 'ieee';
	if (/["“][^"”]{5,}["”]\s*,?\s*(?:in|in:)\s+[A-Z]/i.test(l)) return 'ieee';
	const noNum = l.replace(/^(?:\[\d{1,4}\]|\(\d{1,4}\)|\d{1,4}[.)])\s+/, '');
	if (/^\p{Lu}[\p{L}'’.-]+,\s+\p{Lu}\.?\s*[,;]?[\s\S]*?\((?:19|20)\d{2}[a-z]?\)\s*\.?\s*[\p{Lu}\u3400-\u9fff]/u.test(noNum)) return 'apa';
	if (/^\p{Lu}[\p{L}'’-]+,?\s+\p{Lu}\.?\s*\((?:19|20)\d{2}[a-z]?\)\s*['‘“"]/u.test(noNum)) return 'harvard';
	if (/^\p{Lu}[\p{L}'’-]+,\s+\p{Lu}[\p{L}'’-]*[\s\S]*?\.{0,2}\s*(?:19|20)\d{2}[a-z]?\.\s*["“]/u.test(noNum)) return 'chicago';
	if (VANCOUVER_AUTHOR_LEAD_RE.test(noNum) && /\b(?:19|20)\d{2}\s*[;,]\s*\d/.test(noNum)) return 'vancouver';
	if (/^\p{Lu}[\p{L}'’-]+,\s+\p{Lu}[\p{L}'’-]*(?:\s*,?\s+and\s+\p{Lu}[\p{L}'’-]*\s+\p{Lu}[\p{L}'’-]*)?\.\s*["“]/u.test(noNum)) return 'mla';
	if (/^\p{Lu}[\p{L}'’.-]+,?\s+\p{Lu}\.+(?:\s+\p{Lu}\.)*(;\s+\p{Lu}[\p{L}'’.-]+,?\s+\p{Lu}\.+(?:\s+\p{Lu}\.+)*)+\s+[\s\S]*\.\s*(?:19|20)\d{2},\s*\d+/u.test(noNum)) return 'acs';
	return 'plain';
}

const SURNAME_PARTICLES = new Set([
	'van', 'von', 'der', 'den', 'de', 'del', 'della', 'di', 'du', 'la', 'le',
	'da', 'dos', 'das', 'do', 'st', 'st.', 'san', 'santa', 'al', 'el', 'bin', 'ibn',
]);

/**
 * Split structured `{given, family}` or unstructured `{name}` into `[family, given]`.
 * Preserves CJK full names (never splits or abbreviates CJK names) and keeps
 * common multi-word surname particles together.
 */
export function splitName(a) {
	if (!a) return ['', ''];
	if (typeof a === 'string') return splitName({ name: a });
	if (a.family) return [String(a.family).trim(), String(a.given || '').trim()];
	const raw = String(a.name || '').trim();
	if (!raw) return ['', ''];
	if (CJK_RE.test(raw) && !/\s/.test(raw)) return [raw, ''];
	if (raw.includes(',')) {
		const idx = raw.indexOf(',');
		return [raw.slice(0, idx).trim(), raw.slice(idx + 1).trim()];
	}
	const parts = raw.split(/\s+/).filter(Boolean);
	if (parts.length === 1) return [parts[0], ''];
	let famStart = parts.length - 1;
	while (famStart > 1 && SURNAME_PARTICLES.has(parts[famStart - 1].toLowerCase())) {
		famStart -= 1;
	}
	return [parts.slice(famStart).join(' '), parts.slice(0, famStart).join(' ')];
}

function isCjkName(family, given) {
	return CJK_RE.test(family) && (!given || CJK_RE.test(given));
}

function initials(given) {
	return String(given || '')
		.split(/[\s-]+/)
		.filter(Boolean)
		.map((w) => {
			const clean = w.replace(/^[^\p{L}]+/u, '');
			return clean ? clean[0].toUpperCase() : '';
		})
		.filter(Boolean)
		.join('');
}

function dottedInitials(given) {
	return String(given || '')
		.split(/\s+/)
		.filter(Boolean)
		.map((w) => {
			const clean = w.replace(/\.+$/, '');
			return clean ? `${clean[0].toUpperCase()}.` : '';
		})
		.filter(Boolean)
		.join(' ');
}

function apaAuthor(a) {
	const [f, g] = splitName(a);
	if (!f) return g;
	if (isCjkName(f, g)) return g ? `${f}${g}` : f;
	const inits = dottedInitials(g);
	return inits ? `${f}, ${inits}` : f;
}

function apaAuthors(list) {
	if (!list.length) return '';
	const arr = list.map(apaAuthor);
	if (arr.length === 1) return arr[0];
	return arr.slice(0, -1).join(', ') + ', & ' + arr[arr.length - 1];
}

function ieeeAuthor(a) {
	const [f, g] = splitName(a);
	if (!f) return g;
	if (isCjkName(f, g)) return g ? `${f}${g}` : f;
	const inits = dottedInitials(g);
	return inits ? `${inits} ${f}` : f;
}

function vanAuthor(a) {
	const [f, g] = splitName(a);
	if (!f) return g;
	if (isCjkName(f, g)) return g ? `${f}${g}` : f;
	const inits = initials(g);
	return inits ? `${f} ${inits}` : f;
}

function gbAuthor(a) {
	const [f, g] = splitName(a);
	if (!f) return g;
	if (isCjkName(f, g)) return g ? `${f}${g}` : f;
	const inits = initials(g);
	return inits ? `${f} ${inits}` : f;
}

function mlaAuthors(list) {
	if (!list.length) return '';
	const full = list.map((a) => {
		const [f, g] = splitName(a);
		if (isCjkName(f, g)) return g ? `${f}${g}` : f;
		return g ? `${f}, ${g}` : f;
	});
	if (full.length >= 3) return `${full[0]}, et al.`;
	return full.length === 2 ? `${full[0]} and ${full[1]}` : full[0];
}

function chicagoAuthors(list) {
	if (!list.length) return '';
	const full = list.map((a) => {
		const [f, g] = splitName(a);
		if (isCjkName(f, g)) return g ? `${f}${g}` : f;
		return g ? `${f}, ${g}` : f;
	});
	if (full.length >= 3) return `${full[0]}, et al`;
	if (full.length === 2) return `${full[0]}, and ${full[1]}`;
	return full[0];
}

function acsAuthor(a) {
	return apaAuthor(a);
}

function harvardAuthors(list) {
	if (!list.length) return '';
	const arr = list.map(apaAuthor);
	if (arr.length === 1) return arr[0];
	return arr.slice(0, -1).join(', ') + ', and ' + arr[arr.length - 1];
}

function gbDocTypeCode(rec) {
	const t = String(rec.pubType || '').toLowerCase();
	const venue = String(rec.venue || '').toLowerCase();
	if (t === 'preprint' || t === 'posted-content' || rec.source === 'arXiv' || /\barxiv\b/.test(venue)) return 'EB/OL';
	if (t === 'proceedings-article' || t === 'conference' || /proceedings|conference|workshop|symposium/.test(venue)) return 'C';
	if (t === 'book' || t === 'monograph' || t === 'book-chapter' || t === 'edited-book') return 'M';
	if (t === 'dissertation' || t === 'thesis') return 'D';
	if (t === 'report' || t === 'standard') return t === 'standard' ? 'S' : 'R';
	if (t === 'dataset') return 'DS/OL';
	return 'J';
}

function bibEntryType(rec) {
	const t = String(rec.pubType || '').toLowerCase();
	const venue = String(rec.venue || '').toLowerCase();
	if (t === 'proceedings-article' || t === 'conference' || /proceedings|conference|workshop|symposium/.test(venue)) return 'inproceedings';
	if (t === 'book' || t === 'monograph' || t === 'edited-book') return 'book';
	if (t === 'book-chapter') return 'incollection';
	if (t === 'dissertation' || t === 'thesis') return 'phdthesis';
	if (t === 'preprint' || t === 'posted-content' || rec.source === 'arXiv' || /\barxiv\b/.test(venue)) return 'misc';
	return 'article';
}

function sanitizeBibValue(v) {
	return String(v == null ? '' : v).replace(/[\r\n]+/g, ' ').replace(/[{}]/g, '').trim();
}

/**
 * Build a corrected/normalized citation from a verified real record in the
 * reference's detected style.
 */
export function formatCitation(rec, format, index = 1) {
	const title = String(rec.title || '').trim();
	const year = typeof rec.year === 'number' ? String(rec.year) : '';
	const venue = String(rec.venue || '').trim();
	const doi = String(rec.doi || '').trim();
	const vol = String(rec.volume || '').trim();
	const iss = String(rec.issue || '').trim();
	const pages = String(rec.pages || '').trim();
	const publisher = String(rec.publisher || '').trim();
	const arxivId = String(rec.arxivId || '').trim();
	const safeUrl = isSafeExternalUrl(rec.url) ? rec.url.trim() : '';
	const doiPart = doi ? `https://doi.org/${doi}` : safeUrl;

	let list = rec.authorsList;
	if ((!list || !list.length) && rec.authors) {
		list = String(rec.authors).split(',').map((s) => ({ name: s.trim() })).filter((a) => a.name);
	}
	list = (list || []).slice(0, 12);

	if (format === 'gb') {
		const code = gbDocTypeCode(rec);
		const authorStr = list.map(gbAuthor).join(', ');
		let s = authorStr ? `${authorStr}. ${title}[${code}]. ` : `${title}[${code}]. `;
		if (venue) s += `${venue}, `;
		if (year) s += year;
		if (vol) s += `, ${vol}`;
		if (iss) s += `(${iss})`;
		if (pages) s += `: ${pages}`;
		s = s.replace(/,\s*$/, '') + '.';
		if (doiPart) s += ` ${doiPart}.`;
		return s.trim();
	}

	if (format === 'ieee') {
		const parts = [];
		if (venue) parts.push(venue);
		if (vol) parts.push(`vol. ${vol}`);
		if (iss) parts.push(`no. ${iss}`);
		if (pages) parts.push(`pp. ${pages}`);
		const authorStr = list.map(ieeeAuthor).join(', ');
		let s = `[${index}] ${authorStr ? `${authorStr}, ` : ''}"${title}," `;
		if (parts.length) s += parts.join(', ');
		s += year ? `${parts.length ? ',' : ''} ${year}.` : '.';
		if (doi) s += ` doi: ${doi}.`;
		return s.trim();
	}

	if (format === 'vancouver') {
		const authorStr = list.map(vanAuthor).join(', ');
		let s = authorStr ? `${authorStr}. ${title}. ` : `${title}. `;
		if (venue) s += `${venue}. `;
		s += year;
		if (vol) s += `;${vol}`;
		if (iss) s += `(${iss})`;
		if (pages) s += `:${pages}`;
		s += '.';
		if (doi) s += ` doi: ${doi}.`;
		return s.trim();
	}

	if (format === 'mla') {
		const authorStr = mlaAuthors(list);
		let s = authorStr ? `${authorStr}. "${title}." ` : `"${title}." `;
		if (venue) s += `${venue}, `;
		if (year) s += year;
		s = s.replace(/,\s*$/, '') + '.';
		if (doiPart) s += ` ${doiPart}`;
		return s.trim();
	}

	if (format === 'chicago') {
		const authorStr = chicagoAuthors(list);
		let s = authorStr ? `${authorStr}. ${year}. "${title}." ` : `${year}. "${title}." `;
		if (venue) s += venue;
		if (vol) s += ` ${vol}`;
		if (iss) s += `, no. ${iss}`;
		if (pages) s += `: ${pages}`;
		s += '.';
		if (doiPart) s += ` ${doiPart}`;
		return s.trim();
	}

	if (format === 'harvard') {
		const authorStr = harvardAuthors(list);
		let s = authorStr ? `${authorStr} (${year}) '${title}'. ` : `(${year}) '${title}'. `;
		if (venue) s += venue;
		if (vol) s += `, ${vol}`;
		if (iss) s += `(${iss})`;
		if (pages) s += `, pp. ${pages}`;
		s += '.';
		if (doi) s += ` doi:${doi}`;
		return s.trim();
	}

	if (format === 'acs') {
		const authorStr = list.map(acsAuthor).join('; ');
		let s = authorStr ? `${authorStr} ${title}. ` : `${title}. `;
		if (venue) s += `${venue} `;
		s += year;
		if (vol) s += `, ${vol}`;
		if (iss) s += ` (${iss})`;
		if (pages) s += `, ${pages}`;
		s += '.';
		if (doi) s += ` DOI: ${doi}.`;
		return s.trim();
	}

	if (format === 'bibtex') {
		const type = bibEntryType(rec);
		const bibAuthors = list.map((a) => {
			const [f, g] = splitName(a);
			if (isCjkName(f, g)) return sanitizeBibValue(g ? `${f}${g}` : f);
			return g ? `${sanitizeBibValue(f)}, ${sanitizeBibValue(g)}` : sanitizeBibValue(f);
		}).filter(Boolean).join(' and ');
		const key = String(rec.key || 'ref').replace(/[^A-Za-z0-9_.:-]/g, '') || 'ref';
		const fields = [
			`  title = {${sanitizeBibValue(title)}}`,
			`  author = {${bibAuthors}}`,
		];
		if (year) fields.push(`  year = {${year}}`);
		if (venue) {
			const fieldName = type === 'inproceedings' || type === 'incollection'
				? 'booktitle'
				: type === 'misc'
					? 'howpublished'
					: 'journal';
			fields.push(`  ${fieldName} = {${sanitizeBibValue(venue)}}`);
		}
		if (vol) fields.push(`  volume = {${sanitizeBibValue(vol)}}`);
		if (iss) fields.push(`  number = {${sanitizeBibValue(iss)}}`);
		if (pages) fields.push(`  pages = {${sanitizeBibValue(pages)}}`);
		if (publisher && (type === 'book' || type === 'incollection' || type === 'inproceedings')) {
			fields.push(`  publisher = {${sanitizeBibValue(publisher)}}`);
		}
		if (arxivId && type === 'misc') {
			fields.push(`  eprint = {${sanitizeBibValue(arxivId)}}`);
			fields.push('  archivePrefix = {arXiv}');
		}
		if (doi) fields.push(`  doi = {${sanitizeBibValue(doi)}}`);
		return `@${type}{${key},\n${fields.join(',\n')}\n}`;
	}

	// apa (also fallback for 'plain')
	const authorStr = apaAuthors(list);
	let s = authorStr ? `${authorStr} (${year}). ${title}. ` : `(${year}). ${title}. `;
	if (venue) {
		s += venue;
		if (vol) s += `, ${vol}`;
		if (iss) s += `(${iss})`;
		if (pages) s += `, ${pages}`;
		s += '.';
	}
	if (doiPart) s += ` ${doiPart}`;
	return s.trim();
}

/**
 * Dominant citation style across extracted references.
 */
export function dominantFormat(extracted, results) {
	if (extracted.extraction === 'bibtex' || extracted.extraction === 'bibtex-via-tex') return 'bibtex';
	if (!results || results.length === 0) return 'plain';
	const counts = {};
	for (const r of results) {
		const f = r.format || 'plain';
		counts[f] = (counts[f] || 0) + 1;
	}
	let top = 0;
	let topFmt = 'plain';
	for (const [f, c] of Object.entries(counts)) {
		if (c > top) {
			top = c;
			topFmt = f;
		}
	}
	if (topFmt !== 'plain' && top * 2 >= results.length) return topFmt;
	if (topFmt === 'plain' && top === results.length) return 'plain';
	return 'mixed';
}

/**
 * Escape untrusted upstream text before embedding inside Markdown table cells
 * or inline Markdown prose.
 */
export function escapeMarkdown(s) {
	return String(s == null ? '' : s)
		.replace(/[\r\n]+/g, ' ')
		.replace(/([\\|`*_{}[\]()#<>~])/g, '\\$1')
		.replace(/\s+/g, ' ')
		.trim();
}

function safeMarkdownLink(label, url) {
	if (!isSafeExternalUrl(url)) return escapeMarkdown(url || '');
	return `[${escapeMarkdown(label)}](${url.trim()})`;
}

function formatMismatchBrief(m) {
	const fieldLabels = {
		year: '年份',
		first_author: '一作',
		authors: '作者',
		venue: '出处',
		volume: '卷',
		issue: '期',
		pages: '页码',
		doi: 'DOI',
		arxiv: 'arXiv',
		pmid: 'PMID',
	};
	const label = fieldLabels[m.field] || m.field;
	return `${label}:${escapeMarkdown(m.input)}→${escapeMarkdown(m.expected)}`;
}

/**
 * Render a concise, model-friendly Markdown report from a canonical tool output.
 */
export function renderReport(value) {
	const s = value.summary;
	const checked = Number.isInteger(value.checked) ? value.checked : value.results.length;
	const lines = [];
	const via = value.source === 'file'
		? `文件 ${escapeMarkdown(value.path)}${value.docTitle ? ` · 文档《${escapeMarkdown(value.docTitle)}》` : ''}`
		: '粘贴文本';
	const how = EXTRACTION_LABELS[value.extraction] || escapeMarkdown(value.extraction);
	lines.push(
		`参考文献检查完成:共解析 ${value.total} 条` +
		(checked !== value.total ? `(实查前 ${checked} 条)` : '') +
		`(${via},识别方式:${how})— ✅ found ${s.found} · ⚠️ partial ${s.partial} · ❌ not_found ${s.not_found}` +
		(s.error > 0 ? ` · ⛔ error ${s.error}` : '')
	);
	if (value.truncated) {
		lines.push(`(超过上限,仅检查了前 ${checked} / ${value.total} 条)`);
	}
	if (value.note) lines.push(escapeMarkdown(value.note));
	lines.push('');
	lines.push('| # | 状态 | 参考文献 | 最接近的真实记录与核对提示 |');
	lines.push('|---|------|----------|----------------------------|');

	for (const r of value.results) {
		const icon = r.status === STATUS_FOUND ? '✅' : r.status === STATUS_PARTIAL ? '⚠️' : r.status === STATUS_NOT_FOUND ? '❌' : '⛔';
		const refCell = escapeMarkdown(r.ref).slice(0, 110);
		const detailParts = [];
		if (r.best) {
			const bestParts = [escapeMarkdown(r.best.title)];
			if (typeof r.best.year === 'number') bestParts.push(String(r.best.year));
			if (r.best.venue) bestParts.push(escapeMarkdown(r.best.venue));
			if (r.best.doi) {
				const doiUrl = `https://doi.org/${encodeURI(r.best.doi)}`;
				bestParts.push(isSafeExternalUrl(doiUrl) ? safeMarkdownLink('DOI', doiUrl) : `DOI:${escapeMarkdown(r.best.doi)}`);
			} else if (r.best.url && isSafeExternalUrl(r.best.url)) {
				bestParts.push(safeMarkdownLink('链接', r.best.url));
			}
			if (r.best.retracted) bestParts.push('🚨已撤稿');
			detailParts.push(bestParts.join(' — '));
		}
		if (Array.isArray(r.mismatches) && r.mismatches.length > 0) {
			detailParts.push('差异: ' + r.mismatches.map(formatMismatchBrief).join('; '));
		}
		if (Array.isArray(r.warnings) && r.warnings.length > 0) {
			detailParts.push('警示: ' + r.warnings.map((w) => escapeMarkdown(w.message)).join('; '));
		}
		if (r.note) {
			detailParts.push(escapeMarkdown(r.note));
		}
		const bestCell = detailParts.length > 0 ? detailParts.join(' ｜ ') : '—';
		lines.push(`| ${r.i} | ${icon} ${r.status} | ${refCell} | ${bestCell} |`);
	}

	lines.push('');
	const corrected = value.results.filter((r) => r.corrected);
	if (corrected.length > 0) {
		lines.push(`建议更正版(检出格式:${FORMAT_LABELS[value.format] || escapeMarkdown(value.format)};编号对应上表,可直接替换回论文):`);
		for (const r of corrected) lines.push(`${r.i}. ${r.corrected}`);
		lines.push('');
	}
	if (s.partial > 0 || s.not_found > 0) {
		lines.push('注意:partial/not_found 不等于"确定造假"——未被公开索引收录的出版物(老期刊、内部报告、学位论文、部分中文期刊等)同样查不到。请人工点开 DOI/链接核对后再下结论。');
	}
	return lines.join('\n');
}

/**
 * Build compact, JSON-safe persisted presentation metadata for the DSH Web /
 * Desktop client tool view (`block.meta`). Enforces per-field length caps and
 * total payload budget so 200-entry sessions stay fast on replay.
 */
export const META_LIMITS = Object.freeze({
	MAX_REF_CHARS: 240,
	MAX_CORRECTED_CHARS: 1200,
	MAX_DETAILED_ITEMS: 120,
	MAX_META_BYTES: 180_000,
});

function utf8Bytes(obj) {
	return Buffer.byteLength(JSON.stringify(obj), 'utf8');
}

export function buildPresentationMeta(_args, value) {
	if (!value || typeof value !== 'object') return undefined;
	const results = Array.isArray(value.results) ? value.results : [];
	let retractedCount = 0;
	let idMismatchCount = 0;
	let fieldMismatchCount = 0;
	let omittedDetailsCount = 0;

	const fullItems = results.map((r) => {
		const warnings = Array.isArray(r.warnings) ? r.warnings.map((w) => ({
			code: String(w.code || ''),
			message: String(w.message || '').slice(0, 200),
			...(w.source ? { source: String(w.source).slice(0, 48) } : {}),
			...(w.url && isSafeExternalUrl(w.url) ? { url: w.url } : {}),
		})) : [];
		const mismatches = Array.isArray(r.mismatches) ? r.mismatches.map((m) => ({
			field: String(m.field || ''),
			input: String(m.input || '').slice(0, 120),
			expected: String(m.expected || '').slice(0, 120),
			...(m.source ? { source: String(m.source).slice(0, 48) } : {}),
			...(m.code ? { code: String(m.code) } : {}),
		})) : [];

		if ((r.best && r.best.retracted) || warnings.some((w) => w.code === 'retracted')) retractedCount += 1;
		if (warnings.some((w) => w.code === 'doi_mismatch' || w.code === 'arxiv_mismatch' || w.code === 'pmid_mismatch' || w.code === 'doi_not_found')) {
			idMismatchCount += 1;
		}
		if (mismatches.length > 0) fieldMismatchCount += 1;

		let best = null;
		if (r.best) {
			best = {
				source: String(r.best.source || ''),
				title: String(r.best.title || '').slice(0, 220),
				...(typeof r.best.year === 'number' ? { year: r.best.year } : {}),
				...(r.best.authors ? { authors: String(r.best.authors).slice(0, 180) } : {}),
				...(r.best.venue ? { venue: String(r.best.venue).slice(0, 140) } : {}),
				...(r.best.volume ? { volume: String(r.best.volume).slice(0, 32) } : {}),
				...(r.best.issue ? { issue: String(r.best.issue).slice(0, 32) } : {}),
				...(r.best.pages ? { pages: String(r.best.pages).slice(0, 48) } : {}),
				...(r.best.doi ? { doi: String(r.best.doi).slice(0, 140) } : {}),
				...(r.best.url && isSafeExternalUrl(r.best.url) ? { url: r.best.url } : {}),
				...(r.best.retracted ? { retracted: true } : {}),
				...(r.best.pubType ? { pubType: String(r.best.pubType) } : {}),
			};
		}

		// Never truncate `corrected` mid-string (which would break BibTeX closing braces).
		// If it exceeds the per-item cap, omit it from copyable meta; full text remains in the report.
		const rawCorrected = typeof r.corrected === 'string' ? r.corrected : '';
		const correctedFits = rawCorrected.length > 0 && rawCorrected.length <= META_LIMITS.MAX_CORRECTED_CHARS;
		const correctedOmitted = rawCorrected.length > META_LIMITS.MAX_CORRECTED_CHARS;
		if (correctedOmitted) omittedDetailsCount += 1;

		return {
			i: r.i,
			ref: String(r.ref || '').slice(0, META_LIMITS.MAX_REF_CHARS),
			status: String(r.status || STATUS_ERROR),
			...(typeof r.score === 'number' ? { score: r.score } : {}),
			...(r.format ? { format: String(r.format) } : {}),
			...(r.note ? { note: String(r.note).slice(0, 200) } : {}),
			...(correctedFits ? { corrected: rawCorrected } : {}),
			...(correctedOmitted ? { compacted: true } : {}),
			best,
			mismatches,
			warnings,
			sources: Array.isArray(r.sources) ? r.sources.map((s) => ({
				source: String(s.source || ''),
				ok: Boolean(s.ok),
				...(typeof s.candidates === 'number' ? { candidates: s.candidates } : {}),
				...(s.error ? { error: String(s.error).slice(0, 120) } : {}),
			})) : [],
		};
	});

	const compactClean = (item) => ({
		i: item.i,
		ref: item.ref.slice(0, 100),
		status: item.status,
		...(typeof item.score === 'number' ? { score: item.score } : {}),
		best: item.best
			? {
				source: item.best.source,
				title: item.best.title.slice(0, 120),
				...(typeof item.best.year === 'number' ? { year: item.best.year } : {}),
				...(item.best.doi ? { doi: item.best.doi } : {}),
				...(item.best.url ? { url: item.best.url } : {}),
				...(item.best.retracted ? { retracted: true } : {}),
			}
			: null,
		mismatches: [],
		warnings: item.warnings.map((w) => ({ code: w.code, message: '' })),
		sources: [],
		compacted: true,
	});

	// Ultra-compact skeleton preserving index, status, short title, and warning/mismatch codes.
	const compactSkeleton = (item, refMax = 64, titleMax = 64) => ({
		i: item.i,
		ref: item.ref.slice(0, refMax),
		status: item.status,
		...(typeof item.score === 'number' ? { score: item.score } : {}),
		best: item.best
			? {
				source: item.best.source,
				title: item.best.title.slice(0, titleMax),
				...(typeof item.best.year === 'number' ? { year: item.best.year } : {}),
				...(item.best.retracted ? { retracted: true } : {}),
			}
			: null,
		mismatches: item.mismatches.slice(0, 4).map((m) => ({
			field: m.field,
			input: '',
			expected: '',
			...(m.code ? { code: m.code } : {}),
		})),
		warnings: item.warnings.slice(0, 4).map((w) => ({ code: w.code, message: '' })),
		sources: [],
		compacted: true,
	});

	const isIssueItem = (item) =>
		item.status !== STATUS_FOUND ||
		(item.best && item.best.retracted) ||
		item.mismatches.length > 0 ||
		item.warnings.some((w) => w.code !== 'partial_source_failure');

	const makeEnvelope = (list) => {
		const compactedCount = list.filter((it) => it.compacted).length;
		const isPartial = compactedCount > 0 || omittedDetailsCount > 0;
		const rawPath = typeof value.path === 'string' ? value.path : '';
		const safeClickablePath = rawPath && rawPath.length <= 1024 ? rawPath : '';
		const previewOnlyPath = rawPath && rawPath.length > 1024 ? `${rawPath.slice(0, 297)}...` : '';
		return {
			plugin: 'dsh-reference-checker',
			version: 1,
			total: value.total,
			checked: Number.isInteger(value.checked) ? value.checked : list.length,
			truncated: Boolean(value.truncated),
			source: value.source,
			extraction: value.extraction,
			format: value.format,
			...(safeClickablePath ? { path: safeClickablePath } : {}),
			...(previewOnlyPath ? { displayPath: previewOnlyPath } : {}),
			...(value.docTitle ? { docTitle: String(value.docTitle).slice(0, 200) } : {}),
			...(value.note ? { note: String(value.note).slice(0, 300) } : {}),
			...(isPartial ? { partial: true, omitted: compactedCount } : {}),
			summary: { ...value.summary },
			highlights: {
				retracted: retractedCount,
				idIssues: idMismatchCount,
				fieldMismatches: fieldMismatchCount,
			},
			results: list,
		};
	};

	// Pass 1: cap detailed item count (<= 120), keeping issue items detailed first.
	let items = fullItems;
	if (items.length > META_LIMITS.MAX_DETAILED_ITEMS) {
		const issueCount = items.filter(isIssueItem).length;
		const cleanBudget = Math.max(0, META_LIMITS.MAX_DETAILED_ITEMS - issueCount);
		let keptClean = 0;
		items = items.map((item) => {
			if (isIssueItem(item)) return item;
			if (keptClean < cleanBudget) {
				keptClean += 1;
				return item;
			}
			return compactClean(item);
		});
	}

	let envelope = makeEnvelope(items);
	if (utf8Bytes(envelope) <= META_LIMITS.MAX_META_BYTES) return envelope;

	// Pass 2: compact all non-issue items first.
	items = fullItems.map((item) => (isIssueItem(item) ? item : compactClean(item)));
	envelope = makeEnvelope(items);
	if (utf8Bytes(envelope) <= META_LIMITS.MAX_META_BYTES) return envelope;

	// Pass 3: hard byte-budget greedy allocation — start from guaranteed-small
	// skeletons for EVERY item, then upgrade issue items to full detail while
	// remaining UTF-8 byte headroom allows.
	const skeletons = fullItems.map((item) => compactSkeleton(item, 48, 48));
	let baseEnvelope = makeEnvelope(skeletons);
	let currentBytes = utf8Bytes(baseEnvelope);

	// Even under worst-case 200 multibyte CJK items, shrink skeleton strings if needed.
	if (currentBytes > META_LIMITS.MAX_META_BYTES) {
		const micro = fullItems.map((item) => ({
			i: item.i,
			ref: item.ref.slice(0, 20),
			status: item.status,
			best: item.best ? { source: item.best.source, title: item.best.title.slice(0, 20), ...(item.best.retracted ? { retracted: true } : {}) } : null,
			mismatches: [],
			warnings: item.warnings.slice(0, 2).map((w) => ({ code: w.code, message: '' })),
			sources: [],
			compacted: true,
		}));
		return makeEnvelope(micro);
	}

	const allocated = [...skeletons];
	const safetyMargin = 64; // room for `omitted` digits changing
	const orderedIndices = [
		...fullItems.map((it, idx) => (isIssueItem(it) ? idx : -1)).filter((idx) => idx >= 0),
		...fullItems.map((it, idx) => (!isIssueItem(it) ? idx : -1)).filter((idx) => idx >= 0),
	];

	for (const idx of orderedIndices) {
		const full = fullItems[idx];
		const skel = allocated[idx];
		const delta = utf8Bytes(full) - utf8Bytes(skel);
		if (currentBytes + delta + safetyMargin <= META_LIMITS.MAX_META_BYTES) {
			allocated[idx] = full;
			currentBytes += delta;
		}
	}

	return makeEnvelope(allocated);
}
