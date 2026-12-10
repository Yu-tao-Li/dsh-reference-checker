import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
	isEligibleForArxivTitleSearch,
	lookupDoi,
	parseArxivFeed,
	parseCrossrefList,
	parseCrossrefWork,
	parseDataCiteWork,
	parseOpenAlexWork,
	parsePubMedSummary,
	searchCrossref,
} from '../lib/sources.mjs';
import { createTransport } from '../lib/transport.mjs';
import { crossrefList, networkStub } from './fixtures.mjs';

const originalDoi = '10.9999/original-fixture';
const noticeDoi = '10.9999/notice-fixture';
const originalTitle = 'Fatigue of laminated steel plates in vehicle ramps';
const noticeTitle = 'Retraction: Fatigue of laminated steel plates in vehicle ramps';
const singleton = (message) => JSON.stringify({ status: 'ok', 'message-type': 'work', message });

test('Crossref notice points back to the original without marking the notice itself retracted', () => {
	const [notice] = parseCrossrefWork(singleton({
		DOI: noticeDoi, title: [noticeTitle], 'update-to': [{ DOI: originalDoi, type: 'retraction' }],
	}));
	const [original] = parseCrossrefWork(singleton({
		DOI: originalDoi, title: [originalTitle], 'updated-by': [{ DOI: noticeDoi, type: 'retraction' }],
	}));
	assert.equal(notice.isNotice, true);
	assert.notEqual(notice.retracted, true);
	assert.ok(notice.notices.some((relation) => relation.targetDoi === originalDoi));
	assert.equal(original.retracted, true);
	assert.notEqual(original.isNotice, true);
});

test('Crossref metadata deposit date is not a valid alternative publication year', () => {
	const [record] = parseCrossrefWork(singleton({
		DOI: originalDoi, title: [originalTitle],
		issued: { 'date-parts': [[2019]] },
		'published-online': { 'date-parts': [[2018]] },
		created: { 'date-parts': [[2025]] },
	}));
	assert.equal(record.year, 2019);
	assert.ok(record.altYears?.includes(2018));
	assert.ok(!record.altYears?.includes(2025));
});

test('the Crossref response type must agree with its endpoint', () => {
	assert.throws(() => parseCrossrefList(JSON.stringify({
		status: 'ok', 'message-type': 'member-list', message: { items: [] },
	})), { code: 'PROTOCOL_ERROR' });
	assert.throws(() => parseCrossrefList('<html>Access temporarily unavailable</html>'), { code: 'PROTOCOL_ERROR' });
	assert.deepEqual(parseCrossrefList(JSON.stringify(crossrefList({ 'container-title': ['Not an article title'] }))), []);
});

test('OpenAlex keeps biblio fields and the retraction marker', () => {
	const [record] = parseOpenAlexWork(JSON.stringify({
		id: 'https://openalex.org/W4210110923',
		doi: 'https://doi.org/' + originalDoi,
		title: originalTitle,
		publication_year: 2020,
		biblio: { volume: '12', issue: '2', first_page: 'e100', last_page: null },
		is_retracted: true,
	}));
	assert.equal(record.volume, '12');
	assert.equal(record.issue, '2');
	assert.equal(record.pages, 'e100');
	assert.equal(record.retracted, true);
	assert.equal(record.doi, originalDoi);
});

test('DataCite type and DOI come from the singleton, with no invented venue pages', () => {
	const [record] = parseDataCiteWork(JSON.stringify({
		data: {
			id: '10.48550/arxiv.1706.03762', type: 'dois',
			attributes: {
				titles: [{ title: 'Attention Is All You Need' }],
				publicationYear: 2017, publisher: 'arXiv',
				creators: [{ familyName: 'Vaswani', givenName: 'Ashish' }],
				types: { resourceTypeGeneral: 'Preprint' },
			},
		},
	}));
	assert.equal(record.source, 'DataCite');
	assert.equal(record.pubType, 'preprint');
	assert.equal(record.arxivId, '1706.03762');
	assert.equal(record.pages, undefined);
});

test('arXiv preserves the preprint identity when its record links to a journal DOI', () => {
	const [record] = parseArxivFeed(`<feed xmlns="http://www.w3.org/2005/Atom" xmlns:arxiv="http://arxiv.org/schemas/atom">
		<entry><id>http://arxiv.org/abs/2101.01234v2</id><published>2021-01-01T00:00:00Z</published>
		<title>${originalTitle}</title><author><name>Jane Smith</name></author>
		<arxiv:doi>${originalDoi}</arxiv:doi><arxiv:journal_ref>Journal of Steel, 2023</arxiv:journal_ref>
		</entry></feed>`);
	assert.equal(record.arxivId, '2101.01234v2');
	assert.equal(record.pubType, 'preprint');
	assert.equal(record.doi.toLowerCase(), '10.48550/arxiv.2101.01234');
	assert.doesNotMatch(record.venue, /Journal of Steel/);
});

test('arXiv rejects API error entries and malformed Atom, and skips Chinese title lookup', () => {
	assert.throws(() => parseArxivFeed(
		'<feed xmlns="http://www.w3.org/2005/Atom"><entry><id>https://arxiv.org/api/errors#incorrect_id_format</id><title>Error</title></entry></feed>',
	), { code: 'PROTOCOL_ERROR' });
	assert.throws(() => parseArxivFeed('<html><feed>not an Atom response</html>'), { code: 'PROTOCOL_ERROR' });
	assert.equal(isEligibleForArxivTitleSearch('钢框架结构动力响应的监测'), false);
	assert.equal(isEligibleForArxivTitleSearch('Dynamic response monitoring of steel frames'), true);
});

test('PubMed long surnames from ESummary are not interpreted as given initials', () => {
	const pmid = '12345678';
	const [record] = parsePubMedSummary(JSON.stringify({
		header: { type: 'esummary' },
		result: {
			uids: [pmid],
			[pmid]: {
				uid: pmid, title: 'A synthetic source contract record.',
				authors: [{ name: 'van der Meer JT', authtype: 'Author' }],
				pubdate: '2020 Jun', pubtype: ['Journal Article'],
			},
		},
	}), pmid);
	assert.equal(record.pmid, pmid);
	assert.equal(record.year, 2020);
	assert.match(record.authorsList[0].family ?? '', /^van der Meer$/i);
});

test('a DataCite DOI is still verified when Crossref has no work record', async (t) => {
	const doi = '10.9999/datacite-fixture';
	const calls = networkStub(t, (address) => {
		if (address.hostname === 'api.crossref.org' && address.pathname.endsWith('/agency')) return {
			body: { status: 'ok', 'message-type': 'work-agency', message: { DOI: doi, agency: { id: 'datacite' } } },
		};
		if (address.hostname === 'api.datacite.org') return {
			body: { data: { id: doi, type: 'dois', attributes: { titles: [{ title: originalTitle }] } } },
		};
		return { status: 404 };
	});
	const result = await lookupDoi(doi, {
		transport: createTransport({ sourcePolicies: { 'Crossref-DOI': { minIntervalMs: 0, maxConcurrency: 1 } } }),
		env: {},
	});
	assert.ok(calls.some(({ address }) => address.hostname === 'api.datacite.org'));
	assert.equal(result.notFoundConfirmed, false);
	assert.equal(result.candidates[0].doi, doi);
	assert.equal(result.candidates[0].source, 'DataCite');
});

test('a registry failure must not become a confirmed DOI miss', async (t) => {
	networkStub(t, (address) => {
		if (address.hostname === 'api.datacite.org') return { status: 503 };
		return { status: 404 };
	});
	let now = 0;
	const result = await lookupDoi('10.9999/unverified-fixture', {
		transport: createTransport({ now: () => now, sleep: async (ms) => { now += ms; } }),
		env: {},
	});
	assert.equal(result.notFoundConfirmed, false);
	assert.equal(result.unverified, true);
	assert.ok(result.sources.some(({ source, ok }) => /DataCite/.test(source) && !ok));
});

test('long Crossref title queries with identical prefixes retain distinct cache keys', async (t) => {
	const prefix = 'An investigation of vibration in long continuous steel bridge decks '.repeat(3);
	const calls = networkStub(t, (address) => ({
		body: crossrefList({ title: [address.searchParams.get('query.title')] }),
	}));
	const transport = createTransport({ sourcePolicies: { Crossref: { minIntervalMs: 0, maxConcurrency: 1 } } });
	const first = await searchCrossref(prefix + 'under moving loads', '', '', { transport });
	const next = await searchCrossref(prefix + 'under stationary loads', '', '', { transport });
	assert.match(first.candidates[0].title, /moving loads$/);
	assert.match(next.candidates[0].title, /stationary loads$/);
	assert.equal(calls.length, 2);
});

test('Crossref double-encoded JATS inline markup is cleaned while preserving math comparisons', () => {
	const [work] = parseCrossrefWork(JSON.stringify({
		status: 'ok',
		'message-type': 'work',
		message: {
			title: ['中国大陆地震动模型&amp;lt;bold&amp;gt;2.0&amp;lt;/bold&amp;gt;与 &lt;italic&gt;a &lt; b&lt;/italic&gt;'],
			'container-title': ['中国科学: &lt;scp&gt;地球科学&lt;/scp&gt;'],
			DOI: '10.1360/SSTe-2022-0394',
			issued: { 'date-parts': [[2023]] },
		},
	}));
	assert.equal(work.title, '中国大陆地震动模型2.0与 a < b');
	assert.equal(work.venue, '中国科学: 地球科学');
});
