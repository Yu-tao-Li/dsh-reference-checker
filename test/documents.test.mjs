import assert from 'node:assert/strict';
import { relative } from 'node:path';
import { test } from 'node:test';
import * as host from '../lib/host.mjs';
import { assertSafePathSyntax, decodeTextSmart, extractDocx, extractPdf, extractReferences, findReferencesSection, splitEntries } from '../lib/extract.mjs';
import { makePdf, makeZip, networkStub, noSearchResults, registerTool, testDirectory } from './fixtures.mjs';

function wordPart(paragraphs) {
	return [
		'<?xml version="1.0" encoding="UTF-8"?>',
		'<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>',
		...paragraphs,
		'</w:body></w:document>',
	].join('');
}

const docParts = [
	{
		name: '[Content_Types].xml',
		text: '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
	},
	{
		name: '_rels/.rels',
		text: '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
	},
];

test('PDF reaches the tool, finds numbered bibliography, and reports the number checked', async (t) => {
	const dir = testDirectory(t);
	const file = dir.write('paper.pdf', makePdf([
		'Sample paper',
		'Body text says not to include this line.',
		'8. References',
		'[1] Smith, J. (2020). Bridge deck fatigue under traffic.',
		'[2] Jones, A. (2021). Structural identification using vibration.',
	]));
	networkStub(t, noSearchResults);
	const tool = registerTool(host.apply);
	const result = await tool.execute({ path: file, maxRefs: 1 }, { signal: new AbortController().signal });
	assert.equal(result.source, 'file');
	assert.equal(result.extraction, 'references-section');
	assert.equal(result.total, 2);
	assert.equal(result.truncated, true);
	assert.equal(result.results.length, 1);
	assert.match(result.results[0].ref, /Bridge deck fatigue/);
	const report = tool.output.render({}, result)[0].text;
	assert.match(report, /(?:检查了前\s*1\s*(?:\/\s*2\s*)?条|checked\s+(?:the\s+)?(?:first\s+)?1\b)/i);
});

test('a pre-aborted tool call reads no lookup data from a PDF', async (t) => {
	const dir = testDirectory(t);
	const file = dir.write('paper.pdf', makePdf(['References', '[1] Smith, J. (2020). Bridge deck fatigue under traffic.']));
	const calls = networkStub(t, noSearchResults);
	const controller = new AbortController();
	controller.abort();
	const tool = registerTool(host.apply);
	await assert.rejects(() => tool.execute({ path: file }, { signal: controller.signal }), /abort|取消/i);
	assert.equal(calls.length, 0);
});

test('long back matter does not hide the numbered reference section', () => {
	const result = findReferencesSection([
		'VII. REFERENCES', '[1] Smith, J. (2020). Bridge deck fatigue under traffic.',
		'Appendix A. Supplementary Measurements', ...Array(450).fill('Additional measurements.'),
	].join('\n'));
	assert.deepEqual(result?.lines.map((line) => line.trim()).filter(Boolean), [
		'[1] Smith, J. (2020). Bridge deck fatigue under traffic.',
	]);
});

test('a Chinese appendix heading ends the bibliography', () => {
	const result = findReferencesSection('参考文献\n[1] 文献示例，出版于2020年。\n附录 A\n附录正文若干。');
	assert.deepEqual(result?.lines, ['[1] 文献示例，出版于2020年。']);
});

test('page separator noise is removed without splitting a citation across pages', () => {
	const entries = splitEntries([
		'[1] Smith, J. (2020). Bridge deck',
		'',
		'-- 2 of 5 --',
		'',
		'fatigue under traffic.',
		'[2] Jones, A. (2021). Structural identification using vibration.',
	]);
	assert.equal(entries.length, 2);
	assert.match(entries[0], /Bridge deck fatigue under traffic/);
	assert.doesNotMatch(entries.join(' '), /2 of 5/);
});

test('an unsectioned long document with numbered prose is not sent to remote lookup sources', async (t) => {
	const dir = testDirectory(t);
	const file = dir.write('draft.txt', [
		'Overview',
		'[1] This numbered paragraph describes general conditions for the bridge.',
		'[2] Another numbered paragraph describes a complete testing procedure.',
		...Array(450).fill('This ordinary narrative describes continuous observations across a full experiment.'),
	].join('\n'));
	const calls = networkStub(t, noSearchResults);
	await assert.rejects(() => registerTool(host.apply).execute({ path: file }, { signal: new AbortController().signal }));
	assert.equal(calls.length, 0);
});

test('known text encodings preserve Chinese and a legitimate UTF-8 replacement character', () => {
	const text = '中文参考文献';
	const le = Buffer.from(text, 'utf16le');
	const be = Buffer.from(le).swap16();
	assert.equal(decodeTextSmart(Buffer.concat([Buffer.from([0xff, 0xfe]), le])), text);
	assert.equal(decodeTextSmart(Buffer.concat([Buffer.from([0xfe, 0xff]), be])), text);
	assert.equal(decodeTextSmart(Buffer.from('UTF-8 中�文', 'utf8')), 'UTF-8 中�文');
	assert.equal(decodeTextSmart(Buffer.from([0xd6, 0xd0, 0xce, 0xc4])), '中文');
});

test('PDF page budget prevents full text extraction and never masks the primary failure', async () => {
	let readText = false;
	let destroyed = false;
	class FakeParser {
		async getInfo() { return { total: 3 }; }
		async getText() { readText = true; }
		async destroy() {
			destroyed = true;
			throw new Error('destruction failure');
		}
	}
	await assert.rejects(
		extractPdf(Buffer.alloc(0), undefined, { maxPages: 2, pdfModule: { PDFParse: FakeParser } }),
		/pages|页数/i,
	);
	assert.equal(readText, false);
	assert.equal(destroyed, true);
});

test('PDF abort skips text extraction when metadata is still loading', async () => {
	let readText = false;
	let destroyed = false;
	const controller = new AbortController();
	class FakeParser {
		getInfo() {
			controller.abort();
			return new Promise(() => {});
		}
		async getText() { readText = true; }
		async destroy() { destroyed = true; }
	}
	await assert.rejects(
		extractPdf(Buffer.alloc(0), controller.signal, { pdfModule: { PDFParse: FakeParser } }),
		/abort|取消/i,
	);
	assert.equal(readText, false);
	assert.equal(destroyed, true);
});

test('DOCX supports stored and deflated document parts and joins visible runs', async (t) => {
	const dir = testDirectory(t);
	networkStub(t, noSearchResults);
	for (const method of [0, 8]) {
		const file = dir.write(`paper-${method}.docx`, makeZip([...docParts, {
			name: 'word/document.xml',
			method,
			text: wordPart([
				'<w:p><w:r><w:t>References</w:t></w:r></w:p>',
				'<w:p><w:r><w:t>[1] Smith, J. (2020). Bridge</w:t></w:r>' +
					'<w:del w:id="1"><w:r><w:delText>discarded words</w:delText></w:r></w:del>' +
					'<w:r><w:t xml:space="preserve"> deck fatigue &amp; monitoring.</w:t></w:r></w:p>',
			]),
		}]));
		const result = await registerTool(host.apply).execute({ path: file }, { signal: new AbortController().signal });
		assert.equal(result.total, 1);
		assert.match(result.results[0].ref, /Bridge deck fatigue & monitoring/);
		assert.doesNotMatch(result.results[0].ref, /discarded words/);
	}
});

test('DOCX rejects invalid CRC, encrypted entry, duplicate main part, and DTD', async (t) => {
	const original = { name: 'word/document.xml', text: wordPart(['<w:p><w:r><w:t>References</w:t></w:r></w:p>']) };
	const cases = [
		['CRC', [{ ...original, corruptCrc: true }]],
		['encryption', [{ ...original, flags: 0x801 }]],
		['duplicate main part', [original, original]],
		['DTD', [{ ...original, text: original.text.replace('?><', '?><!DOCTYPE w:document><') }]],
	];
	for (const [name, parts] of cases) {
		await t.test(name, async () => {
			await assert.rejects(async () => extractDocx(makeZip([...docParts, ...parts])));
		});
	}
});

test('DOCX respects XML namespaces and ignores commented markup', async () => {
	const visible = wordPart([
		'<!-- <w:p><w:r><w:t>Invisible editorial comment</w:t></w:r></w:p> -->',
		'<w:p><w:r><w:t>Visible reference</w:t></w:r></w:p>',
	]).replaceAll('w:', 'word:').replace('xmlns:w=', 'xmlns:word=');
	const result = await extractDocx(makeZip([...docParts, { name: 'word/document.xml', text: visible }]));
	assert.equal(result.text, 'Visible reference');
});

test('Windows drive-relative and device inputs are rejected before any file lookup', () => {
	for (const path of ['C:relative.txt', '//?/C:/Users/example/paper.txt', '\\\\.\\NUL', 'paper.txt:stream']) {
		assert.throws(() => assertSafePathSyntax(path));
	}
});

test('TeX loads multiple in-root bibliographies, skips comments, and reports duplicate keys', (t) => {
	const dir = testDirectory(t);
	dir.write('ignored.bib', '@book{ignored, title={Not part of the bibliography}}');
	dir.write('first.bib', '@article{a, title={Bridge deck fatigue}}');
	dir.write('second.bib', '@article{a, title={Different duplicate}}\n@article{b, title={Deck monitoring methods}}');
	const source = String.raw`% \bibliography{ignored}
\bibliography{first}
\addbibresource{second.bib}
\addbibresource{missing.bib}`;
	const extracted = extractReferences(source, 'tex', dir.path);
	assert.equal(extracted.extraction, 'bibtex-via-tex');
	assert.deepEqual(extracted.refs.map((ref) => ref.key), ['a', 'b']);
	assert.match(extracted.note ?? '', /重复|duplicate/i);
	assert.match(extracted.note ?? '', /missing\.bib/i);
});

test('TeX implicit bibliography cannot read another directory', async (t) => {
	const root = testDirectory(t);
	const unrelated = testDirectory(t);
	const outside = unrelated.write('unrelated.bib', '@article{x, title={A bibliography from another folder}}');
	const escaped = relative(root.path, outside).replaceAll('\\', '/');
	const file = root.write('paper.tex', `\\addbibresource{${escaped}}\n`);
	const requests = networkStub(t, noSearchResults);
	await assert.rejects(() => registerTool(host.apply).execute({ path: file }, { signal: new AbortController().signal }));
	assert.equal(requests.length, 0);
});
