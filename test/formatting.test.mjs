import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildPresentationMeta, detectLineFormat, formatCitation, renderReport } from '../lib/format.mjs';

const styles = [
	['gb', '何恺明，张祥雨，等. 深度残差学习[J]. 计算机学报，2016，39(4): 771–785.'],
	['apa', 'Vaswani, A., Shazeer, N. (2017). Attention is all you need. NeurIPS, 30.'],
	['ieee', '[1] A. Vaswani, "Attention is all you need," in NeurIPS, 2017.'],
	['vancouver', 'Vaswani A, Shazeer N. Attention is all you need. NeurIPS. 2017;30:5998-6008.'],
	['chicago', 'Vaswani, Ashish, et al. 2017. "Attention Is All You Need." NeurIPS 30.'],
	['harvard', "Vaswani, A. (2017) 'Attention is all you need'. NeurIPS, 30."],
	['mla', 'Vaswani, Ashish, and Noam Shazeer. "Attention Is All You Need." NeurIPS, 2017.'],
	['acs', 'Vaswani, A. A.; Shazeer, N. Attention is all you need. Neural Inf. Process. Syst. 2017, 30, 5998-6008.'],
];

test('public style detection retains all documented families', () => {
	for (const [style, ref] of styles) assert.equal(detectLineFormat(ref), style, ref);
});

test('IEEE detection preserves author lists, final author names and title delimiters', () => {
	for (const ref of [
		'A. Li "Title"',
		'[12] A.B. García, C. O’Neil, and D. van der Meer, “Title”',
		'A. Li, B. Wu, et al., "Title"',
		'A. Li, and M. J. Smith “Title”',
	]) assert.equal(detectLineFormat(ref), 'ieee', ref);
	assert.equal(detectLineFormat('A. Li, and M. Smith, untitled'), 'plain');
	assert.equal(detectLineFormat('A. Li, unknown, "Title"'), 'plain');
});

test('IEEE detection handles long incomplete author lists in a bounded subprocess', async () => {
	const { execFileSync } = await import('node:child_process');
	const moduleUrl = new URL('../lib/format.mjs', import.meta.url).href;
	const check = async (url) => {
		const { detectLineFormat } = await import(url);
		const names = Array.from({ length: 80 }, (_, i) => 'and B. Author' + i);
		const line = 'A. Li, ' + names.join(', ');
		if (detectLineFormat(line) !== 'plain' || detectLineFormat(line + ', “Title”') !== 'ieee') {
			throw new Error('Unexpected IEEE classification');
		}
	};
	// An in-process timer cannot interrupt a synchronous regexp.
	execFileSync(process.execPath, ['--input-type=module', '-e',
		'await (' + check.toString() + ')(' + JSON.stringify(moduleUrl) + ')'], { timeout: 5000 });
});

test('GB and BibTeX use the source publication type and preserve structured author names', () => {
	const proceedings = {
		title: 'Laminate fatigue experiments',
		authorsList: [{ family: '李', given: '明' }, { name: 'Aidan N. Gomez' }],
		pubType: 'proceedings-article',
		venue: 'International Conference on Concrete Mechanics',
		year: 2020,
		volume: '2', issue: '4', pages: '123-143', publisher: 'University Press',
		key: 'li2020',
	};
	const gb = formatCitation(proceedings, 'gb');
	assert.match(gb, /李明, Gomez AN/);
	assert.match(gb, /Laminate fatigue experiments\[C\]/);
	const bib = formatCitation(proceedings, 'bibtex');
	assert.match(bib, /^@inproceedings\{li2020,/);
	assert.match(bib, /author = \{李明 and Gomez, Aidan N\.\}/);
	assert.match(bib, /number = \{4\}/);
	assert.match(bib, /pages = \{123(?:--?|–)143\}/);
	assert.match(bib, /publisher = \{University Press\}/);
});

test('arXiv template writes eprint and the supplied IEEE index survives normalization', () => {
	const preprint = {
		title: 'A long preprint title about wind loading',
		source: 'arXiv', pubType: 'preprint', venue: 'arXiv preprint',
		year: 2020, arxivId: '2002.12345v2',
		authorsList: [{ name: 'Aidan N. Gomez' }],
	};
	assert.match(formatCitation(preprint, 'bibtex'), /eprint = \{2002\.12345v2\}/);
	const ieee = formatCitation(preprint, 'ieee', 34);
	assert.match(ieee, /^\[34\] A\. N\. Gomez/);
	assert.doesNotMatch(ieee, /, ,/);
});

test('report keeps warnings with a matching record and preserves the checked count', () => {
	const value = {
		total: 8, checked: 1, truncated: true, source: 'pasted-text', extraction: 'plain-lines', format: 'apa',
		summary: { found: 0, partial: 1, not_found: 0, error: 0 },
		results: [{
			i: 1, status: 'partial', ref: 'Data | a sample',
			note: 'manual assessment needed',
			best: { source: 'Crossref', title: '<em>Title</em> | detail', url: 'file:///synthetic-local-link' },
			warnings: [{ code: 'retracted', message: 'A source says this record was removed.', url: 'file:///synthetic-local-link' }],
			mismatches: [{ field: 'year', input: '2023', expected: '2020' }],
		}],
	};
	const report = renderReport(value);
	assert.match(report, /检查了前\s*1\b/);
	assert.match(report, /manual assessment needed/);
	assert.match(report, /A source says this record was removed/);
	assert.match(report, /2023\s*→\s*2020/);
	assert.match(report, /\\<em\\>/);
	assert.match(report, /\\\|/);
	assert.doesNotMatch(report, /file:\/\/\//);
	const meta = buildPresentationMeta({}, value);
	assert.equal(meta.checked, 1);
	assert.equal(meta.highlights.retracted, 1);
	assert.equal(meta.highlights.fieldMismatches, 1);
	assert.equal(meta.results[0].best.url, undefined);
	assert.equal(meta.results[0].warnings[0].url, undefined);
});
