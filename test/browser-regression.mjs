/**
 * Real-Chromium regression for the dsh-reference-checker tool card.
 *
 * Serves the committed lib/client.js (never a rebuilt bundle) next to the
 * deterministic host fixture in test/browser-fixture.jsx, then drives the card
 * through the same surface the DSH Web/Desktop frontend uses.
 *
 * Usage:
 *   node test/browser-regression.mjs                      # assertions only
 *   node test/browser-regression.mjs --screenshots assets # also refresh assets/card-*.png
 *
 * Environment:
 *   DRC_BROWSER_OUTPUT      directory for results.json / failure diagnostics
 *   DRC_BROWSER_EXECUTABLE  explicit Chromium/Chrome binary for playwright-core
 */

import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {chromium} from 'playwright-core';
import {PNG} from 'pngjs';
import {createServer} from 'node:http';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdir, mkdtemp, readFile, writeFile} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath} from 'node:url';

const run = promisify(execFile);
const repo = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const out = process.env.DRC_BROWSER_OUTPUT || await mkdtemp(path.join(os.tmpdir(), 'drc-browser-'));
await mkdir(out, {recursive: true});

const screenshotFlag = process.argv.indexOf('--screenshots');
const screenshotDir = screenshotFlag === -1 ? null : path.resolve(process.argv[screenshotFlag + 1] ?? 'assets');

const bundle = await build({
	entryPoints: [path.join(repo, 'test/browser-fixture.jsx')],
	bundle: true,
	write: false,
	format: 'iife',
	platform: 'browser',
	define: {'process.env.NODE_ENV': '"development"'},
});
const shipped = await readFile(path.join(repo, 'lib/client.js'));
const shippedSource = shipped.toString('utf8');

const html = '<!doctype html><meta charset="utf-8"><title>dsh-reference-checker fixture</title><div id="app"></div><script src="/fixture.js"></script><script src="/client.js"></script>';
const server = createServer((req, res) => {
	const url = req.url.split('?')[0];
	res.setHeader('Content-Type', url === '/fixture.js' || url === '/client.js' ? 'text/javascript' : 'text/html');
	res.end(url === '/fixture.js' ? bundle.outputFiles[0].contents : url === '/client.js' ? shipped : html);
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

const browser = await chromium.launch({
	headless: true,
	...(process.env.DRC_BROWSER_EXECUTABLE ? {executablePath: process.env.DRC_BROWSER_EXECUTABLE} : {}),
});
const base = `http://127.0.0.1:${server.address().port}`;
const context = await browser.newContext({viewport: {width: 1000, height: 900}});
const page = await context.newPage();
const errors = [];
page.on('pageerror', (error) => errors.push(String(error)));

const checks = [];
const record = (label) => checks.push(label);
const ensureOpen = async (target = page) => {
	if (await target.locator('.drc-bodyWrap').count() === 0) await target.locator('[data-disclosure-row]').first().click();
};
const luminance = async (file) => {
	const png = PNG.sync.read(await readFile(file));
	let total = 0;
	let samples = 0;
	for (let p = 0; p < png.data.length; p += 4 * 37) {
		total += 0.2126 * png.data[p] + 0.7152 * png.data[p + 1] + 0.0722 * png.data[p + 2];
		samples++;
	}
	return total / samples;
};

const report = {at: new Date(), actualClientBundle: true, hostServices: 'Deterministic loader, row chrome and locale face fixtures'};

try {
	//#region 1. full presentation meta
	await page.goto(base);
	await page.waitForFunction(() => Boolean(window.ReferenceCheckerRow));
	assert.deepEqual(await page.evaluate(() => window.registrations), [
		{name: 'tool.call.toolview', key: 'reference_checker', locale: 'conversation', priority: -1},
	]);
	assert.ok(!shippedSource.includes('dangerouslySetInnerHTML'), 'shipped bundle must never use dangerouslySetInnerHTML');

	await page.evaluate(() => window.mountRow({block: window.makeBlock({meta: window.sampleMeta()})}));
	await page.locator('[data-drc-panel]').waitFor();
	assert.equal(await page.locator('.drc-item').count(), 6);
	assert.equal(await page.locator('[data-drc-count]').innerText(), '显示 6 / 6 条');
	assert.equal(await page.locator('.drc-fileBtn').innerText(), 'paper.pdf');
	assert.match(await page.locator('.drc-header').innerText(), /撤稿 1/);
	assert.match(await page.locator('.drc-header').innerText(), /标识异常 2/);
	assert.match(await page.locator('.drc-summary').innerText(), /6\/6/);
	assert.match(await page.locator('.drc-summary').innerText(), /撤稿 1/);
	assert.deepEqual(await page.locator('[role=tab]').allInnerTexts(), [
		'全部 (6)', '仅问题 (5)', '已核实 (1)', '存疑 (3)', '未查到 (1)', '失败 (1)',
	]);
	for (const i of [2, 3, 4, 6]) {
		assert.equal(await page.locator(`.drc-item[data-ref-index="${i}"] .drc-detail`).count(), 1, `entry ${i} must auto-expand`);
	}
	for (const i of [1, 5]) {
		assert.equal(await page.locator(`.drc-item[data-ref-index="${i}"] .drc-detail`).count(), 0, `entry ${i} must start collapsed`);
	}
	assert.equal(await page.locator('.drc-item[data-ref-index="2"] .drc-diffTable tbody tr').count(), 2);
	const diffText = await page.locator('.drc-item[data-ref-index="2"] .drc-diffTable').innerText();
	assert.match(diffText, /年份/);
	assert.match(diffText, /期刊\/会议/);
	assert.equal(await page.locator('.drc-item[data-ref-index="3"] .drc-warnRow[data-critical=true]').count(), 1);

	await page.locator('.drc-item[data-ref-index="1"] .drc-itemHead').click();
	await page.locator('.drc-item[data-ref-index="1"] .drc-correctedText').waitFor();
	assert.match(await page.locator('.drc-item[data-ref-index="1"] .drc-correctedText').innerText(), /Attention Is All You Need/);
	assert.equal(await page.locator('.drc-item[data-ref-index="1"] .drc-sources .drc-pill').count(), 3);

	const links = await page.locator('.drc-link').evaluateAll((els) => els.map((a) => ({href: a.getAttribute('href'), target: a.target, rel: a.rel})));
	assert.ok(links.length >= 4);
	for (const link of links) {
		assert.match(link.href, /^https:\/\//);
		assert.equal(link.target, '_blank');
		assert.match(link.rel, /noopener/);
		assert.match(link.rel, /noreferrer/);
	}
	await page.locator('.drc-fileBtn').click();
	assert.deepEqual(await page.evaluate(() => window.openFileCalls), ['/fixture/paper.pdf']);
	record('full meta: slot contract, summary pills, auto-expanded issues, field diffs, safe external links, openFile');
	//#endregion

	//#region 2. no meta -> text fallback
	await page.evaluate(() => window.mountRow({
		key: 'nometa',
		block: window.makeBlock({content: [{type: 'text', text: '参考文献检查完成:共解析 3 条 — ✅ found 2 · ❌ not_found 1'}]}),
	}));
	assert.equal(await page.locator('[data-drc-panel]').count(), 0);
	assert.equal(await page.locator('.drc-summary').innerText(), 'paper.pdf');
	assert.equal(await page.locator('.drc-bodyWrap').count(), 0);
	await ensureOpen();
	await page.locator('.drc-ioCard').waitFor();
	assert.match(await page.locator('.drc-ioCard').innerText(), /共解析 3 条/);
	assert.equal(await page.locator('.drc-ioCard').getAttribute('data-error'), null);
	await page.locator('[data-disclosure-row]').first().focus();
	await page.keyboard.press('Enter');
	assert.equal(await page.locator('.drc-bodyWrap').count(), 0);
	await page.keyboard.press(' ');
	assert.equal(await page.locator('.drc-ioCard').count(), 1);

	for (const meta of [{plugin: 'other-plugin', version: 1, results: []}, {plugin: 'dsh-reference-checker', version: 2, results: []}]) {
		await page.evaluate((value) => window.mountRow({key: 'legacy', block: window.makeBlock({meta: value})}), meta);
		assert.equal(await page.locator('[data-drc-panel]').count(), 0, `unknown meta ${meta.plugin}@${meta.version} must fall back to text`);
	}
	record('no meta and unknown meta versions fall back to text; row toggles by click, Enter and Space');
	//#endregion

	//#region 3. running / error / interrupted
	// Real @deepseek-ai/dsh-client-ui-tool omits `phase` and passes a RunningToolCall (no `kind` property).
	await page.evaluate(() => window.mountRow({
		key: 'running',
		block: {callId: 'fixture-call', name: 'reference_checker', argsRaw: JSON.stringify({path: '/fixture/paper.pdf'}), subCalls: []},
	}));
	assert.equal(await page.locator('.drc-root').getAttribute('data-state'), 'running');
	assert.equal(await page.locator('.drc-bodyWrap').count(), 0);
	assert.equal(await page.locator('.drc-summary').innerText(), 'paper.pdf');

	// Also verify explicit legacy `phase: 'start'` still renders running.
	await page.evaluate(() => window.mountRow({
		key: 'running-phase',
		phase: 'start',
		block: {kind: 'tool-call', callId: 'fixture-call', argsRaw: JSON.stringify({path: '/fixture/paper.pdf'})},
	}));
	assert.equal(await page.locator('.drc-root').getAttribute('data-state'), 'running');

	await page.evaluate(() => window.mountRow({
		key: 'error',
		block: window.makeBlock({isError: true, content: [{type: 'text', text: '所有数据源均失败: Crossref(HTTP 429)\n请稍后重试'}]}),
	}));
	assert.equal(await page.locator('.drc-root').getAttribute('data-state'), 'error');
	assert.equal(await page.locator('.drc-errorSummary').innerText(), '所有数据源均失败: Crossref(HTTP 429)');
	await ensureOpen();
	assert.equal(await page.locator('.drc-ioCard[data-error=true]').count(), 1);

	await page.evaluate(() => window.mountRow({
		key: 'stopped',
		block: window.makeBlock({isError: true, error: {code: 'interrupted'}, content: [{type: 'text', text: '已中断'}]}),
	}));
	assert.equal(await page.locator('.drc-root').getAttribute('data-state'), 'stopped');
	record('running, error and interrupted phases render their own row state');
	//#endregion

	//#region 4. filters, search and empty state
	await page.evaluate(() => window.mountRow({key: 'filter', block: window.makeBlock({meta: window.sampleMeta()})}));
	await page.locator('[data-drc-panel]').waitFor();
	await page.getByRole('tab', {name: '仅问题 (5)'}).click();
	assert.equal(await page.locator('.drc-item').count(), 5);
	assert.equal(await page.locator('[data-drc-count]').innerText(), '显示 5 / 5 条');
	assert.equal(await page.getByRole('tab', {name: '仅问题 (5)'}).getAttribute('aria-selected'), 'true');
	await page.getByRole('tab', {name: '已核实 (1)'}).click();
	assert.equal(await page.locator('.drc-item').count(), 1);
	await page.getByRole('tab', {name: '全部 (6)'}).click();
	await page.locator('.drc-search').fill('10.1126/science.159.3810.56');
	assert.equal(await page.locator('.drc-item').count(), 1);
	await page.locator('.drc-search').fill('no-such-reference');
	await page.locator('[data-drc-empty]').waitFor();
	assert.equal(await page.locator('.drc-item').count(), 0);
	assert.equal(await page.locator('[data-drc-count]').innerText(), '显示 0 / 0 条');
	await page.locator('.drc-search').fill('');
	assert.equal(await page.locator('.drc-item').count(), 6);
	record('status filters, full-text search and the empty state');
	//#endregion

	//#region 5. single and batch copy
	const apaCorrected = await page.evaluate(() => window.ITEMS.apaFound(1).corrected);
	const apaMeta = await page.evaluate(() => window.buildMeta({format: 'apa', results: [window.ITEMS.apaFound(1), window.ITEMS.gbFieldDiffs(2)]}));
	await page.evaluate((meta) => window.mountRow({key: 'copy-apa', block: window.makeBlock({meta})}), apaMeta);
	await page.locator('.drc-item[data-ref-index="1"] .drc-itemHead').click();
	const itemCopy = page.locator('.drc-item[data-ref-index="1"]').getByRole('button', {name: '复制', exact: true});
	await itemCopy.click();
	await page.locator('.drc-item[data-ref-index="1"]').getByRole('button', {name: '已复制'}).waitFor();
	assert.equal(await page.evaluate(() => window.clipboard.at(-1)), apaCorrected);

	const bibtex = [
		'@article{a1,\n  title = {First entry},\n  author = {Doe, J.}\n}',
		'@article{a2,\n  title = {Second entry},\n  author = {Roe, R.}\n}',
	];
	const bibtexMeta = await page.evaluate((corrected) => window.buildMeta({
		format: 'bibtex',
		results: [
			window.makeItem(1, {ref: '@article{a1, title={First entry}}', format: 'bibtex', corrected: corrected[0]}),
			window.makeItem(2, {ref: '@article{a2, title={Second entry}}', format: 'bibtex', corrected: corrected[1]}),
		],
	}), bibtex);
	await page.evaluate((meta) => window.mountRow({key: 'copy-bibtex', block: window.makeBlock({meta})}), bibtexMeta);
	await page.locator('.drc-actions .drc-btn').click();
	await page.locator('.drc-actions .drc-btn').filter({hasText: '已复制全部更正版'}).waitFor();
	const bibtexBundle = await page.evaluate(() => window.clipboard.at(-1));
	assert.equal(bibtexBundle, `${bibtex[0]}\n\n${bibtex[1]}`);
	assert.ok(bibtexBundle.startsWith('@article{a1,'));
	assert.ok(!/^\d+\.\s/m.test(bibtexBundle), 'batch copy must not synthesize numbering');

	const ieee = [
		'[1] A. Vaswani et al., "Attention is all you need," in NeurIPS, 2017.',
		'[2] K. He et al., "Deep residual learning," in CVPR, 2016.',
	];
	const ieeeMeta = await page.evaluate((corrected) => window.buildMeta({
		format: 'ieee',
		results: [
			window.makeItem(1, {ref: '[1] A. Vaswani et al., "Attention," 2017.', format: 'ieee', corrected: corrected[0]}),
			window.makeItem(2, {ref: '[2] K. He et al., "Deep residual," 2016.', format: 'ieee', corrected: corrected[1]}),
		],
	}), ieee);
	await page.evaluate((meta) => window.mountRow({key: 'copy-ieee', block: window.makeBlock({meta})}), ieeeMeta);
	await page.locator('.drc-actions .drc-btn').click();
	const ieeeBundle = await page.evaluate(() => window.clipboard.at(-1));
	assert.equal(ieeeBundle, `${ieee[0]}\n${ieee[1]}`);
	assert.ok(!ieeeBundle.includes('[1] [1]'));
	assert.ok(!/^\d+\.\s\[/m.test(ieeeBundle), 'IEEE entries must not be renumbered');
	record('single copy, batch copy, BibTeX blank-line joining and IEEE without duplicate numbering');
	//#endregion

	//#region 6. dangerous URLs and injected markup
	await page.evaluate(() => window.mountRow({key: 'hostile', block: window.makeBlock({meta: window.hostileMeta()})}));
	await page.locator('[data-drc-panel]').waitFor();
	assert.equal(await page.evaluate(() => window.__xss), undefined);
	assert.equal(await page.locator('[data-drc-panel] img, [data-drc-panel] script, [data-drc-panel] iframe, [data-drc-panel] svg, [data-drc-panel] b, [data-drc-panel] i').count(), 0);
	assert.match(await page.locator('.drc-item[data-ref-index="1"] .drc-refText').first().innerText(), /<img src=x onerror=/);
	assert.match(await page.locator('.drc-item[data-ref-index="1"] .drc-correctedText').innerText(), /<script>window\.__xss=7<\/script>/);
	const hostileHrefs = await page.locator('.drc-link').evaluateAll((els) => els.map((a) => a.getAttribute('href')));
	assert.ok(hostileHrefs.includes('https://doi.org/10.1000/xyz'), 'unsafe best.url must fall back to the DOI link');
	for (const href of hostileHrefs) assert.match(href, /^https:\/\//);
	record('javascript:/data: URLs dropped, hostile strings rendered as plain text');
	//#endregion

	//#region 7. 200 entries paginate
	const bigMeta = await page.evaluate(() => window.makeMetaWithCount(200));
	await page.evaluate((meta) => window.mountRow({key: 'big', block: window.makeBlock({meta})}), bigMeta);
	await page.locator('[data-drc-panel]').waitFor();
	assert.equal(await page.locator('.drc-item').count(), 50);
	assert.equal(await page.locator('[data-drc-count]').innerText(), '显示 50 / 200 条');
	assert.equal(await page.locator('[data-drc-loadmore]').innerText(), '加载更多（剩余 150 条）');
	await page.locator('[data-drc-loadmore]').click();
	await page.waitForFunction(() => document.querySelectorAll('.drc-item').length === 100);
	assert.equal(await page.locator('[data-drc-count]').innerText(), '显示 100 / 200 条');
	await page.locator('[data-drc-loadmore]').click();
	await page.waitForFunction(() => document.querySelectorAll('.drc-item').length === 150);
	await page.locator('[data-drc-loadmore]').click();
	await page.waitForFunction(() => document.querySelectorAll('.drc-item').length === 200);
	assert.equal(await page.locator('[data-drc-loadmore]').count(), 0);
	await page.locator('.drc-search').fill('reference hygiene');
	await page.waitForFunction(() => document.querySelector('[data-drc-count]')?.textContent === '显示 50 / 200 条');
	record('200 entries render 50 per page, load more three times, and reset on a new query');
	//#endregion

	//#region 8. theme and locale switching
	await page.evaluate(() => window.mountRow({key: 'theme', block: window.makeBlock({meta: window.sampleMeta()})}));
	await page.locator('[data-drc-panel]').waitFor();
	const readColors = () => page.evaluate(() => ({
		body: getComputedStyle(document.body).backgroundColor,
		panel: getComputedStyle(document.querySelector('.drc-panel')).backgroundColor,
		alert: getComputedStyle(document.querySelector('.drc-pill-alert')).color,
		label: getComputedStyle(document.querySelector('.drc-refText')).color,
	}));
	const lightColors = await readColors();
	await page.evaluate(() => window.setTheme(true));
	const darkColors = await readColors();
	for (const key of Object.keys(lightColors)) assert.notEqual(lightColors[key], darkColors[key], `${key} must follow the theme tokens`);
	await page.evaluate(() => window.setTheme(false));

	assert.equal(await page.locator('.drc-title').innerText(), '参考文献核对');
	assert.equal(await page.locator('[data-drc-count]').innerText(), '显示 6 / 6 条');
	await page.evaluate(() => window.setLocale('en-US'));
	await page.waitForFunction(() => document.querySelector('.drc-title')?.textContent === 'Reference checker');
	assert.equal(await page.locator('[data-drc-count]').innerText(), 'Showing 6 of 6');
	assert.equal(await page.getByRole('tab', {name: 'All (6)'}).count(), 1);
	await page.evaluate(() => window.setLocale('zh-CN'));
	await page.waitForFunction(() => document.querySelector('.drc-title')?.textContent === '参考文献核对');
	assert.equal(await page.locator('.drc-item').count(), 6);
	record('light/dark tokens and live zh/en switching without remount');
	//#endregion

	//#region 9. host without locale service or writeClipboard
	const page2 = await context.newPage();
	page2.on('pageerror', (error) => errors.push(String(error)));
	await page2.goto(`${base}?nolocale&noclip`);
	await page2.waitForFunction(() => Boolean(window.ReferenceCheckerRow));
	await page2.evaluate(() => {
		window.fixtureLang = 'zh';
		window.mountRow({block: window.makeBlock({meta: window.sampleMeta()})});
	});
	assert.equal(await page2.locator('.drc-title').innerText(), '参考文献核对');
	assert.equal(await page2.locator('[data-drc-count]').innerText(), '显示 6 / 6 条');
	await page2.evaluate(() => {
		window.fixtureLang = 'en';
		window.mountRow({key: 'en', block: window.makeBlock({meta: window.sampleMeta()})});
	});
	assert.equal(await page2.locator('.drc-title').innerText(), 'Reference checker');

	// A real host translation outranks navigator.language: on a Chinese system an
	// explicit English t() must not be overridden back to Chinese.
	await page2.evaluate(() => {
		Object.defineProperty(navigator, 'language', {configurable: true, get: () => 'zh-CN'});
		window.fixtureLang = 'en';
		window.mountRow({key: 'en-zh-nav', block: window.makeBlock({meta: window.sampleMeta()})});
	});
	assert.equal(await page2.locator('.drc-title').innerText(), 'Reference checker');

	const fallbackMeta = await page2.evaluate(() => window.buildMeta({format: 'apa', results: [window.ITEMS.apaFound(1)]}));
	await page2.evaluate((meta) => {
	window.fixtureLang = 'zh';
	window.mountRow({key: 'clip', block: window.makeBlock({meta})});
}, fallbackMeta);
	await page2.locator('.drc-actions .drc-btn').click();
	await page2.waitForFunction(() => window.execCopies.length > 0);
	const execCopy = await page2.evaluate(() => window.execCopies.at(-1));
	assert.equal(execCopy.command, 'copy');
	assert.equal(execCopy.text, apaCorrected);
	assert.deepEqual(await page2.evaluate(() => window.clipboard), []);
	await page2.locator('.drc-actions .drc-btn').filter({hasText: '已复制全部更正版'}).waitFor();

	// t() echoing the key means the host has no translation, so the browser language decides.
	await page2.evaluate(() => {
		window.fixtureT = (key) => key;
		window.mountRow({key: 'no-translation', block: window.makeBlock({meta: window.sampleMeta()})});
	});
	assert.equal(await page2.locator('.drc-title').innerText(), '参考文献核对');
	await page2.close();
	record('t()/navigator language fallback, host-translation precedence and textarea + execCommand copy fallback');
	//#endregion

	//#region 10. bundle hygiene and build sync
	const check = await run(process.execPath, [path.join(repo, 'scripts/build-client.mjs'), '--check'], {cwd: repo});
	assert.match(check.stdout, /in sync/);
	record('lib/client.js matches src/client-src.js + lib/client-core.mjs');
	//#endregion

	//#region 11. published screenshots
	if (screenshotDir) {
		await mkdir(screenshotDir, {recursive: true});
		await page.evaluate(() => {
			window.setTheme(false);
			window.setLocale('zh-CN');
			window.setScreenshotMode(true);
			window.mountRow({key: 'shot', block: window.makeBlock({meta: window.showcaseMeta()})});
		});
		await page.locator('[data-drc-panel]').waitFor();
		const panel = page.locator('[data-drc-panel]');
		const lightShot = path.join(screenshotDir, 'card-light.png');
		await panel.screenshot({path: lightShot});
		await page.evaluate(() => window.setTheme(true));
		const darkShot = path.join(screenshotDir, 'card-dark.png');
		await panel.screenshot({path: darkShot});
		const lightLuminance = await luminance(lightShot);
		const darkLuminance = await luminance(darkShot);
		assert.ok(lightLuminance > 200, `light card should be bright, got ${lightLuminance}`);
		assert.ok(darkLuminance < 90, `dark card should be dark, got ${darkLuminance}`);
		await page.evaluate(() => {
			window.setScreenshotMode(false);
			window.setTheme(false);
		});
		report.screenshots = {lightShot, darkShot, lightLuminance, darkLuminance};
		record('card-light.png / card-dark.png rendered from the shipped bundle');
	}
	//#endregion

	assert.deepEqual(errors, []);
	report.checks = checks;
	await writeFile(path.join(out, 'results.json'), JSON.stringify(report, null, 2) + '\n');
	console.log(JSON.stringify({...report, output: out}));
} catch (error) {
	await writeFile(path.join(out, 'failure.json'), JSON.stringify({at: new Date(), error: String(error), errors, output: out}, null, 2) + '\n');
	await page.screenshot({path: path.join(out, 'failure.png')}).catch(() => {});
	console.error('Browser diagnostics: ' + out);
	throw error;
} finally {
	await browser.close();
	await new Promise((resolve) => server.close(resolve));
}
