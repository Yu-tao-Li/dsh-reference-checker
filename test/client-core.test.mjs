import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
	buildCorrectedBundle, filterItems, hasItemIssue, isSafeHttpUrl, parsePresentationMeta,
	parseToolArgs, relativizeToCwd, settledOutputText,
} from '../lib/client-core.mjs';
import { buildPresentationMeta } from '../lib/format.mjs';

const found = {
	i: 1, status: 'found', ref: 'Vibration monitoring of long bridge spans',
	best: {
		title: 'Vibration monitoring of long bridge spans', authors: 'Jane Smith',
		doi: '10.9999/bridge-spans', source: 'Crossref',
	},
	corrected: '@article{span, title = {Vibration monitoring of long bridge spans}}',
	warnings: [{ code: 'partial_source_failure', message: 'A fallback was unavailable.' }],
};
const retracted = {
	i: 2, status: 'partial', ref: 'Calibration of earthquake sensors', best: { title: 'Calibration', retracted: true },
	mismatches: [{ field: 'year', input: '2005', expected: '2006' }],
	warnings: [{ code: 'retracted', message: 'The publication was retracted.', url: 'https://doi.org/10.9999/notice' }],
};
const missing = { i: 3, status: 'not_found', ref: '试验不存在的材料' };

test('the real host projection survives serialization and powers client filters', () => {
	const output = {
		total: 4, checked: 3, truncated: true, source: 'file', extraction: 'docx-references-section',
		format: 'bibtex', path: 'C:\\paper\\draft.docx',
		summary: { found: 1, partial: 1, not_found: 1, error: 0 },
		results: [found, retracted, missing],
	};
	const meta = parsePresentationMeta(JSON.parse(JSON.stringify(buildPresentationMeta({}, output))));
	assert.equal(meta.path, output.path);
	assert.equal(meta.checked, 3);
	assert.equal(meta.total, 4);
	assert.equal(meta.highlights.retracted, 1);
	assert.equal(meta.highlights.fieldMismatches, 1);
	assert.equal(meta.results[0].best.url, 'https://doi.org/10.9999/bridge-spans');
	assert.equal(hasItemIssue(meta.results[0]), false);
	assert.deepEqual(filterItems(meta.results, { filter: 'issues' }).map(({ i }) => i), [2, 3]);
	assert.deepEqual(filterItems(meta.results, { query: 'JANE smith' }).map(({ i }) => i), [1]);
	assert.deepEqual(filterItems(meta.results, { filter: 'partial', query: '2006' }).map(({ i }) => i), [2]);
	assert.deepEqual(filterItems(meta.results, { filter: 'not_found', query: '试验' }).map(({ i }) => i), [3]);
});

test('corrected bibliography bundle preserves literal BibTeX and existing IEEE numbering', () => {
	const ieee = { i: 3, corrected: '[17] J. Smith, "Bridge measurements," 2020.' };
	const bibtex = buildCorrectedBundle([found, retracted, missing]);
	assert.equal(bibtex.trim(), found.corrected);
	assert.equal(buildCorrectedBundle([ieee]).trim(), ieee.corrected);
	assert.equal(buildCorrectedBundle([retracted, missing]), '');
});

test('the client falls back for legacy results and rejects unsafe rendered links', () => {
	for (const unknown of [null, 'text', {}, { plugin: 'dsh-reference-checker', version: 2, results: [] }]) {
		assert.equal(parsePresentationMeta(unknown), null);
	}
	assert.equal(isSafeHttpUrl('https://doi.org/10.9999/notice'), true);
	for (const url of ['file:///temporary/sample', 'https://user:placeholder@example.invalid/', 'not a URL']) {
		assert.equal(isSafeHttpUrl(url), false);
	}
	const projected = parsePresentationMeta({
		plugin: 'dsh-reference-checker', version: 1,
		results: [{
			...retracted,
			best: { title: 'Visible fixture title', url: 'file:///temporary/sample' },
			warnings: [{ code: 'retracted', message: 'Retracted fixture', url: 'file:///temporary/sample' }],
		}],
	});
	assert.equal(projected.results[0].best.url, '');
	assert.equal(projected.results[0].warnings[0].url, '');
	assert.equal(settledOutputText({ content: [{ type: 'text', text: 'Old textual result' }] }), 'Old textual result');
	assert.deepEqual(parseToolArgs('[1,2]'), {});
	assert.deepEqual(parseToolArgs('{"maxRefs":4}'), { maxRefs: 4 });
	assert.equal(relativizeToCwd('C:\\docs\\paper\\draft.docx', 'C:\\docs\\paper'), 'draft.docx');
	assert.equal(relativizeToCwd('C:\\docs\\papers\\draft.docx', 'C:\\docs\\paper'), 'C:\\docs\\papers\\draft.docx');
});
