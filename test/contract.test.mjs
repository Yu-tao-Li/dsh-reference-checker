import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parsePresentationMeta } from '../lib/client-core.mjs';
import { META_LIMITS } from '../lib/format.mjs';
import { apply } from '../lib/host.mjs';
import { registerTool } from './fixtures.mjs';

const { presentationMeta, render } = registerTool(apply).output;

function output(results) {
	const summary = { found: 0, partial: 0, not_found: 0, error: 0 };
	for (const result of results) summary[result.status] += 1;
	return {
		total: results.length, checked: results.length, truncated: false,
		source: 'pasted-text', extraction: 'bibtex', format: 'bibtex', summary, results,
	};
}

function bytes(value) {
	return Buffer.byteLength(JSON.stringify(value), 'utf8');
}

function verified(i, override = {}) {
	return {
		i,
		ref: `第 ${i} 项参考文献`,
		status: 'found',
		format: 'bibtex',
		best: { source: 'Crossref', title: `公开记录 ${i}` },
		corrected: `@article{a${i}, title={Public Record ${i}}}`,
		sources: [{ source: 'Crossref', ok: true, candidates: 1 }],
		...override,
	};
}

test('presentation meta caps reference excerpts and preserves a complete replacement citation', () => {
	assert.equal(META_LIMITS.MAX_REF_CHARS, 240);
	const opening = '@article{boundary, title={';
	const corrected = opening + '中'.repeat(META_LIMITS.MAX_CORRECTED_CHARS - opening.length - 2) + '}}';
	const sample = verified(1, { ref: '地震工程参考文献'.repeat(100), corrected });
	const stored = presentationMeta({}, output([sample]));
	assert.equal(stored.results[0].ref, sample.ref.slice(0, META_LIMITS.MAX_REF_CHARS));
	assert.equal(stored.results[0].corrected, sample.corrected);
	assert.equal(stored.partial ?? false, false);
	assert.ok(bytes(stored) <= META_LIMITS.MAX_META_BYTES);
});

test('long corrected BibTeX remains complete in the textual report and is never offered as truncated copy', () => {
	const corrected = '@article{long, title={' + '中'.repeat(META_LIMITS.MAX_CORRECTED_CHARS) + '}}';
	assert.ok(corrected.length > META_LIMITS.MAX_CORRECTED_CHARS);
	const canonical = output([verified(1, { corrected })]);
	const stored = presentationMeta({}, canonical);
	const client = parsePresentationMeta(JSON.parse(JSON.stringify(stored)));
	assert.equal(canonical.results[0].corrected, corrected);
	assert.ok(render({}, canonical)[0].text.includes(corrected));
	assert.equal(client.results[0].corrected, '');
	assert.equal(client.partial, true);
	assert.equal(client.omitted, 1);
});

test('count-based compaction keeps issue details and marks limited verified rows for the client', () => {
	const issue = {
		status: 'partial',
		mismatches: [{ field: 'year', input: '2024', expected: '2023' }],
		warnings: [{ code: 'retracted', message: '撤稿通知摘要' }],
		best: { source: 'Crossref', title: '公开索引收录的条目', retracted: true },
		corrected: undefined,
	};
	const results = Array.from({ length: META_LIMITS.MAX_DETAILED_ITEMS + 2 }, (_, i) => verified(i + 1));
	results[results.length - 1] = verified(results.length, issue);
	const canonical = output(results);
	const stored = presentationMeta({}, canonical);
	const client = parsePresentationMeta(JSON.parse(JSON.stringify(stored)));
	assert.equal(stored.partial, true);
	assert.equal(client.partial, true);
	assert.equal(client.omitted, 2);
	assert.equal(client.results.length, canonical.results.length);
	assert.equal(client.results.filter(({ compacted }) => compacted).length, client.omitted);
	const retained = client.results.at(-1);
	assert.equal(retained.status, 'partial');
	assert.equal(retained.compacted ?? false, false);
	assert.deepEqual(retained.mismatches.map(({ field, input, expected }) => ({ field, input, expected })), issue.mismatches);
	assert.equal(retained.warnings[0].code, 'retracted');
	assert.equal(retained.sources[0].source, 'Crossref');
	assert.ok(bytes(stored) <= META_LIMITS.MAX_META_BYTES);
});

test('a 200-reference report with large UTF-8 issue details honors the total byte budget', () => {
	assert.equal(META_LIMITS.MAX_META_BYTES, 180_000);
	const fieldText = '参考文献书目信息'.repeat(28);
	const canonical = output(Array.from({ length: 200 }, (_, i) => verified(i + 1, {
		status: 'partial',
		ref: fieldText,
		best: { source: 'Crossref', title: fieldText, retracted: true },
		mismatches: ['authors', 'venue', 'pages'].map((field) => ({ field, input: fieldText, expected: fieldText })),
		warnings: [{ code: 'retracted', message: fieldText }],
		corrected: undefined,
	})));
	const stored = presentationMeta({}, canonical);
	assert.ok(bytes(stored) <= META_LIMITS.MAX_META_BYTES, `Projected ${bytes(stored)} bytes for 200 references`);
	assert.equal(stored.partial, true);
	assert.ok(stored.omitted > 0);
	assert.equal(stored.checked, 200);
	assert.equal(stored.highlights.retracted, 200);
	assert.equal(stored.highlights.fieldMismatches, 200);
	assert.ok(stored.results.every(({ warnings }) => warnings.some(({ code }) => code === 'retracted')));
	assert.deepEqual(stored.results.map(({ i, status }) => ({ i, status })), canonical.results.map(({ i, status }) => ({ i, status })));
});

test('presentationMeta preserves long clickable paths up to 1024 chars and uses displayPath beyond that', () => {
	const longPath = 'E:/projects/' + 'deep_nested_dir/'.repeat(20) + 'paper.pdf'; // > 330 chars
	const storedLong = presentationMeta({}, { ...output([verified(1)]), source: 'file', path: longPath });
	assert.equal(storedLong.path, longPath);
	assert.equal(storedLong.displayPath, undefined);

	const hugePath = 'E:/projects/' + 'x/'.repeat(600) + 'paper.pdf'; // > 1024 chars
	const storedHuge = presentationMeta({}, { ...output([verified(1)]), source: 'file', path: hugePath });
	assert.equal(storedHuge.path, undefined);
	assert.ok(typeof storedHuge.displayPath === 'string' && storedHuge.displayPath.endsWith('...'));
});
