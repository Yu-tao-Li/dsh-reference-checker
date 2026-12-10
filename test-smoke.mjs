// Offline smoke test. Run with: node test-smoke.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as host from './lib/host.mjs';
import { makePdf, registerTool, testDirectory } from './test/fixtures.mjs';

test('registers the tool and reads a minimal PDF bibliography without network access', async () => {
	const tool = registerTool(host.apply);
	assert.equal(tool.name, 'reference_checker');
	assert.equal(tool.parameters.type, 'object');
	assert.equal(tool.parameters.properties.references.type, 'string');
	assert.equal(tool.parameters.properties.path.type, 'string');
	assert.equal(tool.parameters.properties.maxRefs.type, 'integer');

	const pdf = await host.extractPdf(makePdf([
		'A minimal test paper',
		'Text outside the bibliography',
		'References',
		'[1] Vaswani, A. et al. (2017). Attention is all you need.',
		'[2] He, K. et al. (2016). Deep residual learning for image recognition.',
	]));
	const extracted = host.extractReferences(pdf.text, 'pdf');
	assert.equal(pdf.pages, 1);
	assert.equal(extracted.extraction, 'references-section');
	assert.equal(extracted.refs.length, 2);
});

test('extracts simple BibTeX and an inline LaTeX bibliography', () => {
	const bib = `@article{vaswani2017,
  title={Attention is all you need},
  author={Vaswani, Ashish and Shazeer, Noam},
  year={2017}
}`;
	const parsed = host.extractReferences(bib, 'bibtex');
	assert.equal(parsed.extraction, 'bibtex');
	assert.equal(parsed.refs[0].title, 'Attention is all you need');
	assert.equal(parsed.refs[0].firstAuthor, 'Vaswani');

	const tex = String.raw`\section{Body}
\begin{thebibliography}{9}
\bibitem{one} Vaswani, A. et al. (2017). Attention is all you need.
\bibitem{two} He, K. et al. (2016). Deep residual learning.
\end{thebibliography}`;
	const inline = host.extractReferences(tex, 'tex');
	assert.equal(inline.extraction, 'tex-bibliography');
	assert.equal(inline.refs.length, 2);
});

test('reads valid UTF-8 Chinese bibliographies and actual GBK bytes', (t) => {
	const dir = testDirectory(t);
	const refs = dir.write('refs.txt', '参考文献\n[1] 李明. 结构振动的试验研究[J]. 实验力学, 2020.\n');
	const parsed = host.extractReferences(host.readTextSmart(refs), 'text');
	assert.equal(parsed.extraction, 'references-section');
	assert.equal(parsed.refs.length, 1);
	assert.match(parsed.refs[0].line, /结构振动的试验研究/);
	const gbk = dir.write('gbk.txt', Buffer.from([0xd6, 0xd0, 0xce, 0xc4]));
	assert.equal(host.readTextSmart(gbk), '中文');
});
