// Live smoke of public lookup sources. The deterministic checks run in npm test.
import assert from 'node:assert/strict';
import * as host from './lib/host.mjs';

const references = `@inproceedings{resnet2016,
  title = {Deep Residual Learning for Image Recognition},
  author = {He, Kaiming and Zhang, Xiangyu and Ren, Shaoqing and Sun, Jian},
  year = {2016},
  doi = {10.1109/CVPR.2016.90}
}
@misc{attention2017,
  title = {Attention Is All You Need},
  author = {Vaswani, Ashish and others},
  year = {2017},
  eprint = {1706.03762},
  archivePrefix = {arXiv},
  doi = {10.48550/arXiv.1706.03762}
}
@inproceedings{resnetWrongDoi,
  title = {Deep Residual Learning for Image Recognition},
  author = {He, Kaiming and Zhang, Xiangyu and Ren, Shaoqing and Sun, Jian},
  year = {2016},
  doi = {10.48550/arXiv.1706.03762}
}
@article{pei2021,
  title = {统计地震学在地震危险性概率预测方法研究中的应用与讨论},
  author = {裴玮来 and others},
  year = {2021}
}
@article{invented,
  title = {Quantum Flux Capacitors for Seventeenth Century Underwater Basket Weaving},
  author = {Fictitious, Alice},
  year = {2022}
}`;

let tool;
host.apply({ tools: { register: (definition) => { tool = definition; } } });
assert.equal(tool?.name, 'reference_checker');
const result = await tool.execute({ references }, { signal: AbortSignal.timeout(90_000) });
for (const entry of result.results) {
	console.log(`#${entry.i} ${entry.status} ${entry.best?.doi ?? entry.best?.title ?? ''}`.trimEnd());
	for (const source of entry.sources ?? []) {
		console.log(`  ${source.source}: ${source.ok ? 'ok' : source.error ?? 'failed'}`);
	}
}
assert.equal(result.total, 5);
assert.equal(result.results.length, 5);
const [resnet, attention, wrongDoi, chinese, invented] = result.results;
for (const [entry, title] of [
	[resnet, /^deep residual learning for image recognition$/i],
	[attention, /^attention is all you need$/i],
]) {
	assert.ok(entry.sources?.some((source) => source.ok), `No public lookup source answered for reference ${entry.i}`);
	assert.match(entry.best?.title ?? '', title);
	assert.ok(['found', 'partial'].includes(entry.status), `Unexpected status for reference ${entry.i}: ${entry.status}`);
}
assert.equal(resnet.best.doi?.toLowerCase(), '10.1109/cvpr.2016.90');
assert.ok(resnet.sources.some(({ source, ok }) => source === 'Crossref(DOI)' && ok));
assert.equal(attention.best.doi?.toLowerCase(), '10.48550/arxiv.1706.03762');
for (const name of ['DataCite(DOI)', 'arXiv(ID)']) {
	assert.ok(attention.sources.some(({ source, ok }) => source === name && ok), `No successful live response from ${name}`);
}
assert.equal(wrongDoi.status, 'partial');
assert.ok(wrongDoi.warnings?.some(({ code }) => code === 'doi_mismatch'), 'Wrong-work DOI must be reported explicitly');
assert.match(wrongDoi.best?.title ?? '', /^deep residual learning for image recognition$/i);
assert.notEqual(wrongDoi.best?.doi?.toLowerCase(), '10.48550/arxiv.1706.03762');
assert.equal(wrongDoi.corrected, undefined);
assert.ok(chinese.sources?.some(({ ok }) => ok), 'No public source answered the Chinese title search');
assert.equal(chinese.best?.doi?.toLowerCase(), '10.1360/sste-2021-0080');
assert.match(chinese.best.title, /统计地震学在地震危险性概率预测方法研究中的应用与讨论/);
assert.ok(['found', 'partial'].includes(chinese.status));
assert.ok(chinese.sources.every(({ source }) => source !== 'arXiv'), 'The Chinese title should use applicable indexes');
assert.ok(invented.sources?.some((source) => source.ok), 'Could not exercise the empty-search path because every source failed');
assert.equal(invented.status, 'not_found');
assert.equal(invented.corrected, undefined);
console.log('Live reference verification checks passed.');
