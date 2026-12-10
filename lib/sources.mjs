/**
 * Public bibliographic API adapters with strict response-shape validation:
 * - Crossref (DOI singleton, agency lookup, bibliographic/title search,
 *   directional update/retraction notice analysis)
 * - DataCite (on-demand DOI singleton lookup)
 * - OpenAlex (DOI singleton & search, fixed `biblio.*`, `is_retracted`)
 * - arXiv (HTTPS-only `id_list` direct lookup & Latin-title search, Atom
 *   `<feed>` validation & error-entry detection)
 * - PubMed NCBI E-utilities (on-demand PMID `esummary` lookup)
 */

import { cleanLatex, normalizeArxivId, normalizeDoi } from './extract.mjs';
import { createTransportError, DEFAULT_LIMITS, defaultTransport, isSafeExternalUrl } from './transport.mjs';

function decodeXml(s) {
	return String(s || '')
		.replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => {
			const cp = parseInt(hex, 16);
			return cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
		})
		.replace(/&#(\d+);/g, (_, dec) => {
			const cp = parseInt(dec, 10);
			return cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
		})
		.replace(/&amp;/g, '&')
		.replace(/&lt;/g, '<')
		.replace(/&gt;/g, '>')
		.replace(/&quot;/g, '"')
		.replace(/&#39;|&apos;/g, "'");
}

const JATS_INLINE_TAG_RE = /<\/?(?:jats:)?(?:italic|bold|i|b|em|strong|sub|sup|scp|sc|monospace|underline|overline|roman|sans-serif|styled-content|named-content|tex-math|mml:[a-z-]+)(?:\s[^>]*)?>/gi;

/**
 * Clean upstream titles/venues from bibliographic APIs:
 * - bounded (max 2-pass) XML entity decoding to handle Crossref double-encoded
 *   JATS entities like `&amp;lt;bold&amp;gt;2.0&amp;lt;/bold&amp;gt;`;
 * - strips only recognized JATS / inline formatting tags while preserving
 *   mathematical inequalities (`a < b`).
 */
export function cleanUpstreamMarkup(raw) {
	let s = String(raw || '');
	for (let pass = 0; pass < 2; pass++) {
		const next = decodeXml(s);
		if (next === s) break;
		s = next;
	}
	s = s.replace(JATS_INLINE_TAG_RE, '');
	return cleanLatex(s);
}

function parseJsonStrict(body, source) {
	let data;
	try {
		data = JSON.parse(body);
	} catch {
		throw createTransportError(`${source} returned non-JSON response`, 'PROTOCOL_ERROR');
	}
	if (!data || typeof data !== 'object' || Array.isArray(data)) {
		throw createTransportError(`${source} returned invalid JSON payload`, 'PROTOCOL_ERROR');
	}
	return data;
}

// ── Crossref ────────────────────────────────────────────────────────────────

function parseCrossrefUpdateNotices(it) {
	const notices = [];
	const seen = new Set();
	const addNotice = (kind, targetDoi, label, url) => {
		const key = `${kind}:${targetDoi || ''}:${label || ''}`;
		if (seen.has(key)) return;
		seen.add(key);
		notices.push({
			kind,
			...(targetDoi ? { targetDoi } : {}),
			...(label ? { label } : {}),
			...(url && isSafeExternalUrl(url) ? { url } : {}),
		});
	};

	// Direction 1: `update-to` on a NOTICE record points back to the original work.
	// This record ITSELF is a retraction/correction/reinstatement notice, NOT the
	// retracted original paper unless its own type/title indicates a notice.
	if (Array.isArray(it['update-to'])) {
		for (const u of it['update-to']) {
			const t = String((u && (u.type || u.label)) || '').toLowerCase();
			const target = u && u.DOI ? normalizeDoi(String(u.DOI)) : undefined;
			if (/retract|withdraw/.test(t)) addNotice('is_retraction_notice', target, u.label || u.type);
			else if (/reinstate/.test(t)) addNotice('is_reinstatement_notice', target, u.label || u.type);
			else if (/concern/.test(t)) addNotice('is_concern_notice', target, u.label || u.type);
			else if (/correct|errat|corrig/.test(t)) addNotice('is_correction_notice', target, u.label || u.type);
		}
	}

	// Direction 2: `relation` / `updated-by` on the ORIGINAL work pointing to notices.
	const rel = it.relation && typeof it.relation === 'object' ? it.relation : {};
	const inspectRelationList = (list, defaultKind) => {
		if (!Array.isArray(list)) return;
		for (const r of list) {
			const id = r && r.id ? String(r.id) : '';
			const idType = r && r['id-type'] ? String(r['id-type']).toLowerCase() : '';
			const doi = idType === 'doi' ? normalizeDoi(id) : undefined;
			const url = doi ? `https://doi.org/${doi}` : undefined;
			addNotice(defaultKind, doi, r && r['asserted-by'] ? String(r['asserted-by']) : undefined, url);
		}
	};
	inspectRelationList(rel['is-retracted-by'], 'retracted');
	inspectRelationList(rel['is-withdrawn-by'], 'retracted');
	inspectRelationList(rel['has-expression-of-concern'], 'expression_of_concern');
	inspectRelationList(rel['is-corrected-by'], 'corrected');
	inspectRelationList(rel['is-reinstated-by'], 'reinstated');

	if (Array.isArray(it['updated-by'])) {
		for (const u of it['updated-by']) {
			const t = String((u && (u.type || u.label)) || '').toLowerCase();
			const doi = u && u.DOI ? normalizeDoi(String(u.DOI)) : undefined;
			const url = doi ? `https://doi.org/${doi}` : undefined;
			if (/reinstate/.test(t)) addNotice('reinstated', doi, u.label || u.type, url);
			else if (/retract|withdraw/.test(t)) addNotice('retracted', doi, u.label || u.type, url);
			else if (/concern/.test(t)) addNotice('expression_of_concern', doi, u.label || u.type, url);
			else if (/correct|errat|corrig/.test(t)) addNotice('corrected', doi, u.label || u.type, url);
		}
	}

	return notices;
}

function extractCrossrefPreprintRelations(it) {
	const rel = it.relation && typeof it.relation === 'object' ? it.relation : {};
	const relatedDois = [];
	for (const key of ['is-preprint-of', 'has-preprint', 'is-version-of', 'has-version']) {
		if (!Array.isArray(rel[key])) continue;
		for (const r of rel[key]) {
			if (r && String(r['id-type'] || '').toLowerCase() === 'doi' && r.id) {
				const d = normalizeDoi(String(r.id));
				if (d) relatedDois.push({ relation: key, doi: d });
			}
		}
	}
	return relatedDois;
}

function extractCrossrefYear(it) {
	const years = [];
	// Exclude `created` (metadata deposit timestamp, not publication year).
	for (const field of ['issued', 'published-print', 'published-online']) {
		const y = it[field] && it[field]['date-parts'] && it[field]['date-parts'][0] && it[field]['date-parts'][0][0];
		if (Number.isInteger(Number(y)) && Number(y) >= 1800 && Number(y) <= 2100) {
			years.push(Number(y));
		}
	}
	return {
		year: years[0],
		altYears: [...new Set(years)],
	};
}

export function normalizeCrossrefItem(it, sourceLabel = 'Crossref') {
	if (!it || typeof it !== 'object') return null;
	// Never fall back to `container-title` as the work's title (that manufactures fake matches).
	const rawTitle = Array.isArray(it.title) && it.title.length > 0 ? String(it.title[0] || '') : '';
	const title = cleanUpstreamMarkup(rawTitle);
	if (!title) return null;

	const authorObjs = Array.isArray(it.author)
		? it.author.map((a) => ({
			given: a && a.given ? String(a.given).trim() : '',
			family: a && a.family ? String(a.family).trim() : '',
			...(a && a.name && !a.family ? { name: String(a.name).trim() } : {}),
		})).filter((a) => a.family || a.given || a.name)
		: [];
	const authors = authorObjs
		.map((a) => (a.family || a.given ? [a.family, a.given].filter(Boolean).join(' ') : a.name))
		.filter(Boolean)
		.slice(0, 6)
		.join(', ');

	const venue = Array.isArray(it['container-title']) && it['container-title'][0]
		? cleanUpstreamMarkup(String(it['container-title'][0]))
		: '';
	const shortVenue = Array.isArray(it['short-container-title']) && it['short-container-title'][0]
		? cleanUpstreamMarkup(String(it['short-container-title'][0]))
		: '';

	const { year, altYears } = extractCrossrefYear(it);
	const notices = parseCrossrefUpdateNotices(it);
	const hasReinstated = notices.some((n) => n.kind === 'reinstated');
	const isRetracted = !hasReinstated && notices.some((n) => n.kind === 'retracted');
	const isRetractionNotice = notices.some((n) => n.kind === 'is_retraction_notice');

	const c = {
		title,
		authors,
		venue,
		source: sourceLabel,
		pubType: it.type ? String(it.type) : undefined,
		authorsComplete: authorObjs.length > 0 && authorObjs.length <= 20,
	};
	if (shortVenue) c.shortVenue = shortVenue;
	if (authorObjs.length > 0) c.authorsList = authorObjs.slice(0, 20);
	if (typeof year === 'number') c.year = year;
	if (altYears.length > 1) c.altYears = altYears;
	if (it.volume) c.volume = String(it.volume);
	if (it.issue) c.issue = String(it.issue);
	if (it.page) c.pages = String(it.page);
	else if (it['article-number']) c.pages = String(it['article-number']);
	if (it.publisher) c.publisher = String(it.publisher);
	if (it.DOI) {
		const d = normalizeDoi(String(it.DOI)) || String(it.DOI);
		c.doi = d;
		c.url = `https://doi.org/${d}`;
	}
	if (notices.length > 0) c.notices = notices;
	if (isRetracted) c.retracted = true;
	if (isRetractionNotice) c.isNotice = true;
	const rels = extractCrossrefPreprintRelations(it);
	if (rels.length > 0) c.relations = rels;
	return c;
}

export function parseCrossrefList(body) {
	const data = parseJsonStrict(body, 'Crossref');
	const mt = data['message-type'];
	if (data.status !== 'ok' || (mt && mt !== 'work-list') || !data.message || !Array.isArray(data.message.items)) {
		throw createTransportError('Crossref returned unexpected list payload', 'PROTOCOL_ERROR');
	}
	return data.message.items.map((it) => normalizeCrossrefItem(it, 'Crossref')).filter(Boolean);
}

export function parseCrossrefWork(body) {
	const data = parseJsonStrict(body, 'Crossref');
	const mt = data['message-type'];
	if (data.status !== 'ok' || (mt && mt !== 'work') || !data.message || typeof data.message !== 'object' || Array.isArray(data.message)) {
		throw createTransportError('Crossref returned unexpected work payload', 'PROTOCOL_ERROR');
	}
	const work = normalizeCrossrefItem(data.message, 'Crossref');
	return work ? [work] : [];
}

export function parseCrossrefAgency(body) {
	const data = parseJsonStrict(body, 'Crossref');
	const mt = data['message-type'];
	if (data.status !== 'ok' || (mt && mt !== 'work-agency') || !data.message || !data.message.agency || !data.message.agency.id) {
		throw createTransportError('Crossref agency returned unexpected payload', 'PROTOCOL_ERROR');
	}
	return {
		id: String(data.message.agency.id).toLowerCase(),
		label: String(data.message.agency.label || data.message.agency.id),
	};
}

// ── DataCite ────────────────────────────────────────────────────────────────

export function parseDataCiteWork(body) {
	const data = parseJsonStrict(body, 'DataCite');
	if (!data.data || !data.data.attributes || typeof data.data.attributes !== 'object') {
		throw createTransportError('DataCite returned unexpected work payload', 'PROTOCOL_ERROR');
	}
	const attr = data.data.attributes;
	const titles = Array.isArray(attr.titles) ? attr.titles : [];
	const rawTitle = titles[0] && titles[0].title ? String(titles[0].title) : '';
	const title = cleanUpstreamMarkup(rawTitle);
	if (!title) return [];

	const creators = Array.isArray(attr.creators) ? attr.creators : [];
	const authorObjs = creators.map((cr) => {
		if (cr.familyName || cr.givenName) {
			return { family: String(cr.familyName || '').trim(), given: String(cr.givenName || '').trim() };
		}
		return cr.name ? { name: String(cr.name).trim() } : null;
	}).filter(Boolean);
	const authors = authorObjs
		.map((a) => (a.family || a.given ? [a.family, a.given].filter(Boolean).join(' ') : a.name))
		.filter(Boolean)
		.slice(0, 6)
		.join(', ');

	const venue = (attr.container && attr.container.title) || attr.publisher || '';
	const c = {
		title,
		authors,
		venue: cleanLatex(String(venue)),
		source: 'DataCite',
		authorsComplete: authorObjs.length > 0 && authorObjs.length <= 20,
	};
	if (authorObjs.length > 0) c.authorsList = authorObjs.slice(0, 20);
	if (Number.isInteger(Number(attr.publicationYear))) c.year = Number(attr.publicationYear);
	if (attr.container) {
		if (attr.container.volume) c.volume = String(attr.container.volume);
		if (attr.container.issue) c.issue = String(attr.container.issue);
		if (attr.container.firstPage) {
			c.pages = attr.container.lastPage
				? `${attr.container.firstPage}-${attr.container.lastPage}`
				: String(attr.container.firstPage);
		}
	}
	if (attr.publisher) c.publisher = String(attr.publisher);
	if (attr.types && attr.types.resourceTypeGeneral) {
		const rt = String(attr.types.resourceTypeGeneral).toLowerCase();
		if (rt === 'preprint') c.pubType = 'preprint';
		else if (rt === 'dataset') c.pubType = 'dataset';
		else if (rt === 'book') c.pubType = 'book';
		else if (rt === 'conferencepaper' || rt === 'conferenceproceeding') c.pubType = 'proceedings-article';
		else c.pubType = rt;
	}
	const doi = normalizeDoi(String(attr.doi || data.data.id || ''));
	if (doi) {
		c.doi = doi;
		c.url = `https://doi.org/${doi}`;
		const arx = normalizeArxivId(doi.replace(/^10\.48550\/arXiv\./i, ''));
		if (arx) c.arxivId = arx.full;
	} else if (attr.url && isSafeExternalUrl(attr.url)) {
		c.url = String(attr.url);
	}
	return [c];
}

// ── OpenAlex ────────────────────────────────────────────────────────────────

export function normalizeOpenAlexWork(w) {
	if (!w || typeof w !== 'object') return null;
	const title = cleanUpstreamMarkup(String(w.title || w.display_name || ''));
	if (!title) return null;

	const names = Array.isArray(w.authorships)
		? w.authorships.map((a) => (a && a.author && a.author.display_name ? String(a.author.display_name).trim() : '')).filter(Boolean)
		: [];
	const authors = names.slice(0, 6).join(', ');
	const src = w.primary_location && w.primary_location.source;
	const venue = src && src.display_name ? String(src.display_name) : '';

	const c = {
		title,
		authors,
		venue,
		source: 'OpenAlex',
		authorsComplete: names.length > 0 && names.length <= 20,
	};
	if (names.length > 0) c.authorsList = names.slice(0, 20).map((n) => ({ name: n }));
	if (Number.isInteger(Number(w.publication_year))) c.year = Number(w.publication_year);

	// Fix v1.1.1 bug: OpenAlex stores volume/issue/first_page/last_page under `w.biblio`.
	const bib = (w.biblio && typeof w.biblio === 'object') ? w.biblio : {};
	const volume = bib.volume || w.volume;
	const issue = bib.issue || w.issue;
	const firstPage = bib.first_page || w.first_page;
	const lastPage = bib.last_page || w.last_page;
	if (volume) c.volume = String(volume);
	if (issue) c.issue = String(issue);
	if (firstPage) c.pages = lastPage && lastPage !== firstPage ? `${firstPage}-${lastPage}` : String(firstPage);

	if (w.type) {
		const t = String(w.type).toLowerCase();
		c.pubType = t === 'preprint' ? 'preprint'
			: t === 'book' ? 'book'
				: t === 'book-chapter' ? 'book-chapter'
					: t === 'dissertation' ? 'dissertation'
						: t;
	}
	if (w.is_retracted === true) {
		c.retracted = true;
		c.notices = [{ kind: 'retracted', label: 'OpenAlex is_retracted' }];
	}
	if (w.doi) {
		const rawDoi = String(w.doi);
		const d = normalizeDoi(rawDoi) || rawDoi.replace(/^https?:\/\/doi\.org\//i, '');
		c.doi = d;
		c.url = `https://doi.org/${d}`;
	} else if (w.id && isSafeExternalUrl(String(w.id))) {
		c.url = String(w.id);
	}
	return c;
}

export function parseOpenAlexList(body) {
	const data = parseJsonStrict(body, 'OpenAlex');
	if (!Array.isArray(data.results)) {
		throw createTransportError('OpenAlex returned unexpected list payload', 'PROTOCOL_ERROR');
	}
	return data.results.map(normalizeOpenAlexWork).filter(Boolean);
}

export function parseOpenAlexWork(body) {
	const data = parseJsonStrict(body, 'OpenAlex');
	if (!data.id && !data.title && !data.display_name) {
		throw createTransportError('OpenAlex returned unexpected work payload', 'PROTOCOL_ERROR');
	}
	const work = normalizeOpenAlexWork(data);
	return work ? [work] : [];
}

// ── arXiv (HTTPS Atom XML) ──────────────────────────────────────────────────

export function isEligibleForArxivTitleSearch(title) {
	const s = String(title || '').trim();
	if (!s) return false;
	const latinWords = s.match(/[A-Za-z]{2,}/g) || [];
	const cjkChars = s.match(/[\u3400-\u9fff]/g) || [];
	// Skip predominantly CJK / non-Latin titles where arXiv search is noise.
	return latinWords.length >= 2 && cjkChars.length <= 2;
}

export function parseArxivFeed(xml) {
	const raw = String(xml || '');
	if (/<html\b/i.test(raw) || !/<feed\b/i.test(raw) || !/<\/feed>/i.test(raw)) {
		throw createTransportError('arXiv returned non-Atom or truncated XML response', 'PROTOCOL_ERROR');
	}
	const out = [];
	const entryRe = /<entry>([\s\S]*?)<\/entry>/g;
	let m;
	while ((m = entryRe.exec(raw)) !== null) {
		const b = m[1];
		const tag = (t) => {
			const r = b.match(new RegExp(`<${t}(?:\\s[^>]*)?>([\\s\\S]*?)</${t}>`));
			return r ? r[1].replace(/\s+/g, ' ').trim() : '';
		};
		const id = tag('id');
		const rawTitle = decodeXml(tag('title'));
		// Detect arXiv Atom API error entries (e.g. `<id>http://arxiv.org/api/errors#...</id>`).
		if (/\/api\/errors#/i.test(id) || /^error$/i.test(rawTitle.trim())) {
			const summary = decodeXml(tag('summary'));
			throw createTransportError(`arXiv API error: ${summary || rawTitle || id}`, 'PROTOCOL_ERROR');
		}
		const title = cleanUpstreamMarkup(rawTitle);
		if (!title) continue;

		const published = (b.match(/<published>(\d{4})/) || [])[1];
		const authorNames = (b.match(/<name>([\s\S]*?)<\/name>/g) || [])
			.map((s) => decodeXml(s.replace(/<\/?name>/g, '').trim()))
			.filter(Boolean);
		const arxDoi = normalizeDoi(tag('arxiv:doi'));
		const arxJournal = cleanLatex(decodeXml(tag('arxiv:journal_ref')));
		const normId = normalizeArxivId(id);

		// Keep arXiv preprint identity strictly separated from journal publication metadata
		// (store journal DOI / journal_ref in `relations` instead of mixing editions).
		const c = {
			title,
			authors: authorNames.slice(0, 6).join(', '),
			authorsList: authorNames.slice(0, 20).map((n) => ({ name: n })),
			authorsComplete: authorNames.length > 0 && authorNames.length <= 20,
			venue: 'arXiv preprint',
			source: 'arXiv',
			pubType: 'preprint',
			url: id ? id.replace(/^http:/i, 'https:') : undefined,
		};
		if (normId) {
			c.arxivId = normId.full;
			c.arxivBaseId = normId.base;
			c.doi = `10.48550/arXiv.${normId.base}`;
		}
		const relations = [];
		if (arxDoi) relations.push({ relation: 'is-preprint-of', doi: arxDoi });
		if (arxJournal) relations.push({ relation: 'journal-ref', ref: arxJournal });
		if (relations.length > 0) c.relations = relations;
		if (published) c.year = Number(published);
		out.push(c);
	}
	return out;
}

/**
 * Parse a PubMed ESummary author entry. Individual authors use "Family Initials"
 * (e.g., "Smith JA", "van der Berg AB"); collective authors keep `{ name }`.
 */
function parsePubMedAuthor(a) {
	if (!a || !a.name) return null;
	const raw = String(a.name).trim();
	if (!raw) return null;
	if (a.authtype && String(a.authtype).toLowerCase() === 'collective') {
		return { name: raw, isCollective: true };
	}
	const m = raw.match(/^([\p{L}'’.-]+(?:\s+[\p{L}'’.-]+)*?)\s+([A-Z]{1,4})$/u);
	if (m) {
		return { family: m[1].trim(), given: m[2].trim() };
	}
	return { name: raw };
}

export function parsePubMedSummary(body, pmid) {
	const data = parseJsonStrict(body, 'PubMed');
	if (!data.result || typeof data.result !== 'object') {
		throw createTransportError('PubMed returned unexpected esummary payload', 'PROTOCOL_ERROR');
	}
	const rec = data.result[String(pmid)];
	if (!rec || typeof rec !== 'object' || rec.error) return [];

	const title = cleanUpstreamMarkup(String(rec.title || '').replace(/\.$/, ''));
	if (!title) return [];

	const rawAuthors = Array.isArray(rec.authors) ? rec.authors : [];
	const authorObjs = rawAuthors.map(parsePubMedAuthor).filter(Boolean);
	const authors = authorObjs
		.map((a) => (a.family ? [a.family, a.given].filter(Boolean).join(' ') : a.name))
		.filter(Boolean)
		.slice(0, 6)
		.join(', ');
	const yearMatch = String(rec.pubdate || rec.epubdate || '').match(/(18|19|20)\d{2}/);
	const doiObj = Array.isArray(rec.articleids)
		? rec.articleids.find((x) => x && x.idtype === 'doi' && x.value)
		: null;
	const doi = doiObj ? normalizeDoi(String(doiObj.value)) : undefined;
	const pubTypes = Array.isArray(rec.pubtype) ? rec.pubtype.map((x) => String(x).toLowerCase()) : [];
	const isRetracted = pubTypes.some((t) => t.includes('retracted publication'));
	const isNotice = pubTypes.some((t) => t.includes('retraction of publication'));

	const c = {
		title,
		authors,
		authorsList: authorObjs.slice(0, 20),
		authorsComplete: authorObjs.length > 0 && authorObjs.length <= 20,
		venue: cleanLatex(String(rec.fulljournalname || rec.source || '')),
		shortVenue: cleanLatex(String(rec.source || '')),
		source: 'PubMed',
		pmid: String(pmid),
		url: `https://pubmed.ncbi.nlm.nih.gov/${pmid}/`,
		pubType: 'journal-article',
	};
	if (yearMatch) c.year = Number(yearMatch[0]);
	if (rec.volume) c.volume = String(rec.volume);
	if (rec.issue) c.issue = String(rec.issue);
	if (rec.pages) c.pages = String(rec.pages);
	if (doi) c.doi = doi;
	if (isRetracted) {
		c.retracted = true;
		c.notices = [{ kind: 'retracted', label: 'PubMed Retracted Publication' }];
	}
	if (isNotice) c.isNotice = true;
	return [c];
}

// ── URL builders & high-level query functions ───────────────────────────────

function openAlexApiKey(env = process.env) {
	const k = env && env.OPENALEX_API_KEY;
	return typeof k === 'string' && k.trim() ? k.trim() : '';
}

export function crossrefSearchUrl(queryTitle, firstAuthor, bibliographicFallback) {
	const q = new URLSearchParams();
	q.set('rows', '8');
	if (queryTitle) {
		q.set('query.title', String(queryTitle).slice(0, 300));
		if (firstAuthor) q.set('query.author', String(firstAuthor).slice(0, 100));
	} else {
		q.set('query.bibliographic', String(bibliographicFallback || '').slice(0, 500));
	}
	// Deliberately NO hard ±1 year filter here: typos in cited years (off by 2–5
	// years) must still recall the true work so field-level audit can report them.
	return `https://api.crossref.org/works?${q.toString()}`;
}

export function openalexSearchUrl(queryText, env = process.env) {
	const q = new URLSearchParams();
	q.set('search', String(queryText || '').slice(0, 200));
	q.set('per-page', '8');
	q.set('select', 'id,doi,title,display_name,publication_year,biblio,is_retracted,authorships,primary_location,type');
	const key = openAlexApiKey(env);
	if (key) q.set('api_key', key);
	return `https://api.openalex.org/works?${q.toString()}`;
}

export function arxivTitleSearchUrl(title) {
	const clean = String(title || '')
		.replace(/["():]/g, ' ')
		.replace(/\s+/g, ' ')
		.replace(/\.$/, '')
		.trim()
		.slice(0, 180);
	const words = clean.split(/\s+/).filter((w) => w.length >= 2).slice(0, 12);
	const expr = words.length > 0 ? words.map((w) => `ti:${w}`).join(' AND ') : `ti:"${clean}"`;
	return `https://export.arxiv.org/api/query?search_query=${encodeURIComponent(expr)}&max_results=6`;
}

export function arxivIdUrl(arxivId) {
	return `https://export.arxiv.org/api/query?id_list=${encodeURIComponent(String(arxivId))}`;
}

/**
 * Direct DOI lookup across Crossref (+ agency/DataCite fallback on 404) and
 * OpenAlex. Distinguishes verified 404 from transient source failures.
 */
export async function lookupDoi(doi, { signal, transport = defaultTransport, env = process.env } = {}) {
	const norm = normalizeDoi(doi);
	if (!norm) {
		return {
			doi,
			candidates: [],
			sources: [],
			notFoundConfirmed: false,
			invalidFormat: true,
		};
	}

	const doiLower = norm.toLowerCase();
	const encodedDoi = encodeURIComponent(norm);
	const oaUrl = new URL(`https://api.openalex.org/works/https://doi.org/${encodedDoi}`);
	oaUrl.searchParams.set('select', 'id,doi,title,display_name,publication_year,biblio,is_retracted,authorships,primary_location,type');
	const oaKey = openAlexApiKey(env);
	if (oaKey) oaUrl.searchParams.set('api_key', oaKey);

	const [crRes, oaRes] = await Promise.allSettled([
		transport.fetchParsed({
			bucket: 'Crossref-DOI',
			url: `https://api.crossref.org/works/${encodedDoi}`,
			cacheKey: `cr:doi:${doiLower}`,
			allow404: true,
			ttlMs: DEFAULT_LIMITS.cacheRetractionTtlMs,
			isEmptyResult: (v) => v.status === 404,
			parse: (res) => (res.status === 404
				? { status: 404, candidates: [] }
				: { status: 200, candidates: parseCrossrefWork(res.body) }),
			signal,
		}),
		transport.fetchParsed({
			bucket: 'OpenAlex',
			url: oaUrl.toString(),
			cacheKey: `oa:doi:${doiLower}`,
			allow404: true,
			ttlMs: DEFAULT_LIMITS.cacheRetractionTtlMs,
			isEmptyResult: (v) => v.status === 404,
			parse: (res) => (res.status === 404
				? { status: 404, candidates: [] }
				: { status: 200, candidates: parseOpenAlexWork(res.body) }),
			signal,
		}),
	]);

	const candidates = [];
	const sources = [];
	let crossref404 = false;
	let openalex404 = false;
	let datacite404 = false;
	let dataciteAttempted = false;
	let agencyId = null;

	if (crRes.status === 'fulfilled') {
		if (crRes.value.status === 404) {
			crossref404 = true;
			sources.push({ source: 'Crossref(DOI)', ok: true, candidates: 0 });
		} else {
			candidates.push(...crRes.value.candidates);
			sources.push({ source: 'Crossref(DOI)', ok: true, candidates: crRes.value.candidates.length });
		}
	} else {
		sources.push({ source: 'Crossref(DOI)', ok: false, error: errMsg(crRes.reason) });
	}

	if (oaRes.status === 'fulfilled') {
		if (oaRes.value.status === 404) {
			openalex404 = true;
			sources.push({ source: 'OpenAlex(DOI)', ok: true, candidates: 0 });
		} else {
			candidates.push(...oaRes.value.candidates);
			sources.push({ source: 'OpenAlex(DOI)', ok: true, candidates: oaRes.value.candidates.length });
		}
	} else {
		sources.push({ source: 'OpenAlex(DOI)', ok: false, error: errMsg(oaRes.reason) });
	}

	// If Crossref returned 404 (e.g., arXiv 10.48550, Zenodo, DataCite DOIs, or fake DOIs),
	// check Crossref agency + DataCite to distinguish valid DataCite DOIs from truly nonexistent DOIs.
	if (crossref404 && !candidates.some((c) => c.source === 'Crossref')) {
		dataciteAttempted = true;
		const [agencyRes, dcRes] = await Promise.allSettled([
			transport.fetchParsed({
				bucket: 'Crossref-DOI',
				url: `https://api.crossref.org/works/${encodedDoi}/agency`,
				cacheKey: `cr:agency:${doiLower}`,
				allow404: true,
				isEmptyResult: (v) => v.status === 404,
				parse: (res) => (res.status === 404 ? { status: 404, agency: null } : { status: 200, agency: parseCrossrefAgency(res.body) }),
				signal,
			}),
			transport.fetchParsed({
				bucket: 'DataCite',
				url: `https://api.datacite.org/dois/${encodedDoi}`,
				cacheKey: `dc:doi:${doiLower}`,
				allow404: true,
				isEmptyResult: (v) => v.status === 404,
				parse: (res) => (res.status === 404
					? { status: 404, candidates: [] }
					: { status: 200, candidates: parseDataCiteWork(res.body) }),
				signal,
			}),
		]);

		if (agencyRes.status === 'fulfilled' && agencyRes.value.agency) {
			agencyId = agencyRes.value.agency.id;
		}
		if (dcRes.status === 'fulfilled') {
			if (dcRes.value.status === 404) {
				datacite404 = true;
				sources.push({ source: 'DataCite(DOI)', ok: true, candidates: 0 });
			} else {
				candidates.push(...dcRes.value.candidates);
				sources.push({ source: 'DataCite(DOI)', ok: true, candidates: dcRes.value.candidates.length });
			}
		} else {
			sources.push({ source: 'DataCite(DOI)', ok: false, error: errMsg(dcRes.reason) });
		}
	}

	// Confirmed nonexistent ONLY when we got definitive 404s from both primary
	// registries (Crossref + DataCite) with no hits and no conflicting agency.
	const notFoundConfirmed = candidates.length === 0 &&
		crossref404 &&
		dataciteAttempted &&
		datacite404 &&
		(!agencyId || agencyId === 'crossref' || agencyId === 'datacite') &&
		(openalex404 || sources.some((s) => s.source === 'OpenAlex(DOI)' && !s.ok) === false);

	const unverified = candidates.length === 0 && !notFoundConfirmed && sources.some((s) => !s.ok);

	return {
		doi: norm,
		candidates,
		sources,
		agencyId,
		notFoundConfirmed,
		unverified,
	};
}

export async function lookupArxivId(arxivId, { signal, transport = defaultTransport } = {}) {
	const norm = normalizeArxivId(arxivId);
	if (!norm) return { arxivId, candidates: [], sources: [] };
	try {
		const candidates = await transport.fetchParsed({
			bucket: 'arXiv',
			url: arxivIdUrl(norm.full),
			cacheKey: `arxiv:id:${norm.full.toLowerCase()}`,
			parse: (res) => parseArxivFeed(res.body),
			isEmptyResult: (list) => list.length === 0,
			signal,
		});
		return {
			arxivId: norm.full,
			candidates,
			sources: [{ source: 'arXiv(ID)', ok: true, candidates: candidates.length }],
		};
	} catch (err) {
		return {
			arxivId: norm.full,
			candidates: [],
			sources: [{ source: 'arXiv(ID)', ok: false, error: errMsg(err) }],
		};
	}
}

export async function lookupPmid(pmid, { signal, transport = defaultTransport } = {}) {
	const clean = String(pmid || '').trim();
	if (!/^\d{5,9}$/.test(clean)) return { pmid: clean, candidates: [], sources: [] };
	try {
		const candidates = await transport.fetchParsed({
			bucket: 'PubMed',
			url: `https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esummary.fcgi?db=pubmed&id=${encodeURIComponent(clean)}&retmode=json`,
			cacheKey: `pubmed:id:${clean}`,
			parse: (res) => parsePubMedSummary(res.body, clean),
			isEmptyResult: (list) => list.length === 0,
			signal,
		});
		return {
			pmid: clean,
			candidates,
			sources: [{ source: 'PubMed(PMID)', ok: true, candidates: candidates.length }],
		};
	} catch (err) {
		return {
			pmid: clean,
			candidates: [],
			sources: [{ source: 'PubMed(PMID)', ok: false, error: errMsg(err) }],
		};
	}
}

function cacheKeyFromUrl(prefix, urlStr) {
	const u = new URL(urlStr);
	u.searchParams.delete('api_key');
	u.searchParams.sort();
	return `${prefix}:${u.pathname}?${u.searchParams.toString().toLowerCase()}`;
}

export async function searchCrossref(queryTitle, firstAuthor, fallbackLine, { signal, transport = defaultTransport } = {}) {
	const url = crossrefSearchUrl(queryTitle, firstAuthor, fallbackLine);
	const cacheKey = cacheKeyFromUrl('cr:s', url);
	const candidates = await transport.fetchParsed({
		bucket: 'Crossref',
		url,
		cacheKey,
		parse: (res) => parseCrossrefList(res.body),
		isEmptyResult: (list) => list.length === 0,
		signal,
	});
	return { source: 'Crossref', candidates };
}

export async function searchOpenAlex(queryText, { signal, transport = defaultTransport, env = process.env } = {}) {
	const url = openalexSearchUrl(queryText, env);
	const cacheKey = cacheKeyFromUrl('oa:s', url);
	const candidates = await transport.fetchParsed({
		bucket: 'OpenAlex',
		url,
		cacheKey,
		parse: (res) => parseOpenAlexList(res.body),
		isEmptyResult: (list) => list.length === 0,
		signal,
	});
	return { source: 'OpenAlex', candidates };
}

export async function searchArxiv(title, { signal, transport = defaultTransport } = {}) {
	const url = arxivTitleSearchUrl(title);
	const cacheKey = cacheKeyFromUrl('arxiv:s', url);
	const candidates = await transport.fetchParsed({
		bucket: 'arXiv',
		url,
		cacheKey,
		parse: (res) => parseArxivFeed(res.body),
		isEmptyResult: (list) => list.length === 0,
		signal,
	});
	return { source: 'arXiv', candidates };
}

function errMsg(err) {
	return err && err.message ? err.message : String(err);
}
