import React from 'react';
import * as jsxRuntime from 'react/jsx-runtime';
import {createRoot} from 'react-dom/client';
import * as ReactDOM from 'react-dom';

const h = React.createElement;
const params = new URLSearchParams(location.search);
const NO_LOCALE = params.has('nolocale');
const NO_CLIP = params.has('noclip');

// Token values mirror the built-in light/dark palettes of
// @deepseek-ai/dsh-client-ui-theme, so the card renders against the same custom
// properties the host defines instead of the CSS fallbacks.
const THEME_CSS = [
	'body{--dsw-alias-bg-base:#fff;--dsw-alias-bg-layer-1:#fff;--dsw-alias-bg-layer-2:#fff;--dsw-alias-bg-overlay:#e9ecf2;--dsw-alias-border-l1:#0000000a;--dsw-alias-border-l2:#0000001a;--dsw-alias-label-primary:#0f1115;--dsw-alias-label-secondary:#61666b;--dsw-alias-label-tertiary:#81858c;--dsw-alias-label-caption:#adb2b8;--dsw-alias-state-error-primary:#ec1313;--dsw-alias-state-warn-primary:#f59e0b;--dsw-alias-state-success-primary:#22c55e;--dsw-alias-state-idle-primary:#d4d4d4;--dsw-alias-link:#4176e6;--dsw-alias-brand-primary:#0f1115;--dsw-alias-markdown-code-block:#f9fafb;--dsw-alias-interactive-bg-hover-solid:#f1f3f5;--dsw-alias-interactive-bg-hover:#2631480f}',
	'body[data-ds-dark-theme]{--dsw-alias-bg-base:#151517;--dsw-alias-bg-layer-1:#232324;--dsw-alias-bg-layer-2:#2c2c2e;--dsw-alias-bg-overlay:#353638;--dsw-alias-border-l1:#ffffff0f;--dsw-alias-border-l2:#ffffff1f;--dsw-alias-label-primary:#f9fafb;--dsw-alias-label-secondary:#cfd3d6;--dsw-alias-label-tertiary:#adb2b8;--dsw-alias-label-caption:#81858c;--dsw-alias-state-error-primary:#f25a5a;--dsw-alias-state-warn-primary:#f59e0b;--dsw-alias-state-success-primary:#22c55e;--dsw-alias-state-idle-primary:#545557;--dsw-alias-link:#7aaaff;--dsw-alias-brand-primary:#f9fafb;--dsw-alias-markdown-code-block:#1b1b1c;--dsw-alias-interactive-bg-hover-solid:#353638;--dsw-alias-interactive-bg-hover:#ffffff14}',
	'body{margin:0;padding:24px;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font:14px/1.5 "Segoe UI","Microsoft YaHei UI",system-ui,sans-serif}',
	'#app{max-width:880px}',
	'.fixture-disclosure-header{display:flex;align-items:center}',
	'.fixture-disclosure-row{display:flex;align-items:center;gap:8px;width:100%;padding:6px 8px;border-radius:8px}',
	'.fixture-disclosure-row[data-expandable]{cursor:pointer}',
	'.fixture-disclosure-row[data-expandable]:hover{background:var(--dsw-alias-interactive-bg-hover)}',
	'.fixture-disclosure-row:focus-visible{outline:2px solid var(--dsw-alias-link);outline-offset:1px}',
	'.fixture-disclosure-content{display:flex;align-items:center;gap:8px;min-width:0}',
	'.fixture-icon{display:inline-block;width:14px;height:14px;border-radius:3px;background:var(--dsw-alias-label-caption);opacity:.5}',
	'.fixture-state{display:inline-block;width:8px;height:8px;border-radius:50%;background:var(--dsw-alias-state-error-primary)}',
	'.fixture-state[data-state=warning]{background:var(--dsw-alias-state-warn-primary)}',
	'.fixture-screenshot .drc-list{max-height:none;overflow:visible}',
].join('\n');

const style = document.createElement('style');
style.textContent = THEME_CSS;
document.head.appendChild(style);

// Row chrome and host services are fixtures; ReferenceCheckerRow, the panel and
// the CSS all come from the committed lib/client.js running in real Chromium.
const DisclosureRow = (props) => {
	const rowExpands = Boolean(props.expandable && props.expandOnRowClick);
	const onKeyDown = rowExpands
		? (event) => {
			if (event.key !== 'Enter' && event.key !== ' ') return;
			event.preventDefault();
			props.onToggle();
		}
		: undefined;
	const leading = props.open
		? h('span', {className: props.chevronClassName, 'data-fixture-chevron': 'up'}, '▴')
		: h(React.Fragment, null,
			h('span', {className: 'fixture-icon'}, props.icon),
			h('span', {className: props.chevronClassName, 'data-fixture-chevron': 'down'}, '▾'));
	return h('div', {className: 'fixture-disclosure-root', 'data-open': props.open || undefined},
		h('div', {className: 'fixture-disclosure-header', 'data-disclosure-header': true},
			h('div', {
				className: `fixture-disclosure-row ${props.rowClassName || ''}`.trim(),
				'data-disclosure-row': true,
				'data-expandable': rowExpands || undefined,
				role: rowExpands ? 'button' : undefined,
				tabIndex: rowExpands ? 0 : undefined,
				'aria-expanded': rowExpands ? props.open : undefined,
				onClick: rowExpands ? props.onToggle : undefined,
				onKeyDown,
			},
			props.expandable && !rowExpands
				? h('button', {
					type: 'button',
					className: props.leadingClassName,
					'aria-label': props.title,
					'aria-expanded': props.open,
					onClick: (event) => {
						event.stopPropagation();
						props.onToggle();
					},
				}, leading)
				: h('span', {className: props.leadingClassName}, leading),
			h('span', {className: 'fixture-disclosure-content'},
				h('span', {className: props.titleClassName}, props.title),
				(props.keepContentWhenOpen || !props.open) && props.collapsedContent))),
		props.open && props.children);
};

const primitives = {
	DisclosureRow,
	StateDot: (props) => h('span', {className: 'fixture-state', 'data-state': props.state}),
	IconSearchOutline16: () => h('span', {className: 'fixture-icon'}),
	IconBrowseOutline16: () => h('span', {className: 'fixture-icon'}),
	IconInspectOutline12: () => h('span', {className: 'fixture-icon'}),
};

window.clipboard = [];
window.execCopies = [];
window.openFileCalls = [];
window.inspectCalls = 0;
window.registrations = [];
window.effects = [];

if (!NO_CLIP) {
	primitives.writeClipboard = async (text) => {
		window.clipboard.push(text);
		return true;
	};
} else {
	// Force the textarea + execCommand branch of the card's copy helper.
	Object.defineProperty(navigator, 'clipboard', {value: undefined, configurable: true});
	document.execCommand = (command) => {
		window.execCopies.push({command, text: document.querySelector('textarea[readonly]')?.value ?? ''});
		return true;
	};
}

const localeFace = {
	snapshot: {active: 'zh-CN', locales: [{id: 'zh-CN', label: '简体中文'}, {id: 'en-US', label: 'English'}], revision: 0},
	listeners: new Set(),
	getSnapshot() {
		return this.snapshot;
	},
	subscribe(fn) {
		this.listeners.add(fn);
		return () => this.listeners.delete(fn);
	},
};

window.setLocale = (id) => {
	localeFace.snapshot = {active: id, locales: localeFace.snapshot.locales, revision: localeFace.snapshot.revision + 1};
	for (const fn of [...localeFace.listeners]) fn();
};
window.setTheme = (dark) => document.body.toggleAttribute('data-ds-dark-theme', Boolean(dark));
window.setScreenshotMode = (on) => document.body.classList.toggle('fixture-screenshot', Boolean(on));

window.__ModuleLoader__ = {
	load: (entry) => {
		const client = entry.factory((name) => {
			if (name === 'react') return React;
			if (name === 'react/jsx-runtime') return jsxRuntime;
			if (name === 'react-dom') return ReactDOM;
			if (name === '@deepseek-ai/dsh-client-ui-primitives') return primitives;
			throw new Error('Unknown fixture module ' + name);
		});
		const context = {
			locale: NO_LOCALE ? undefined : localeFace,
			inject: NO_LOCALE
				? () => {
					throw new Error('fixture: locale service unavailable');
				}
				: (_services, apply) => apply(context),
			effect: (fn) => {
				const dispose = fn();
				window.effects.push(dispose);
				return dispose;
			},
			slots: {
				inject: (_name, apply) => apply(),
				register: (slotEntry, component) => {
					window.registrations.push({
						name: slotEntry.name,
						key: slotEntry.key,
						locale: slotEntry.locale,
						priority: slotEntry.priority,
					});
					if (slotEntry.key === 'reference_checker') window.ReferenceCheckerRow = component;
					return () => {};
				},
			},
		};
		client.apply(context);
	},
};

const TEXT = {
	zh: {'row.running': '运行中', 'row.failed': '失败', 'row.stopped': '已停止'},
	en: {'row.running': 'Running', 'row.failed': 'Failed', 'row.stopped': 'Stopped'},
};
window.fixtureLang = 'zh';
window.fixtureT = (key) => (TEXT[window.fixtureLang] || {})[key] ?? key;

const ID_CODES = new Set(['doi_mismatch', 'arxiv_mismatch', 'pmid_mismatch', 'doi_not_found']);

function summarize(results) {
	const summary = {found: 0, partial: 0, not_found: 0, error: 0};
	const highlights = {retracted: 0, idIssues: 0, fieldMismatches: 0};
	for (const item of results) {
		summary[item.status] = (summary[item.status] || 0) + 1;
		if ((item.best && item.best.retracted) || item.warnings.some((w) => w.code === 'retracted')) highlights.retracted++;
		if (item.warnings.some((w) => ID_CODES.has(w.code))) highlights.idIssues++;
		if (item.mismatches.length > 0) highlights.fieldMismatches++;
	}
	return {summary, highlights};
}

window.makeItem = (i, overrides = {}) => ({
	i,
	ref: `Reference ${i}`,
	status: 'found',
	best: null,
	mismatches: [],
	warnings: [],
	sources: [],
	...overrides,
});

window.buildMeta = ({results, format = 'apa', source = 'file', path: filePath = '/fixture/paper.pdf', ...rest}) => {
	const {summary, highlights} = summarize(results);
	return {
		plugin: 'dsh-reference-checker',
		version: 1,
		total: results.length,
		checked: results.length,
		truncated: false,
		source,
		extraction: 'references-section',
		format,
		summary,
		highlights,
		results,
		...(source === 'file' ? {path: filePath} : {}),
		...rest,
	};
};

const ITEMS = {
	apaFound: (i) => window.makeItem(i, {
		ref: 'Vaswani, A., Shazeer, N., Parmar, N., Uszkoreit, J., Jones, L., Gomez, A. N., Kaiser, Ł., & Polosukhin, I. (2017). Attention is all you need. Advances in Neural Information Processing Systems, 30.',
		status: 'found',
		score: 0.97,
		format: 'apa',
		best: {
			source: 'Crossref',
			title: 'Attention Is All You Need',
			year: 2017,
			authors: 'Ashish Vaswani, Noam Shazeer, Niki Parmar, Jakob Uszkoreit',
			venue: 'Advances in Neural Information Processing Systems',
			volume: '30',
			pages: '5998-6008',
			doi: '10.5555/3295222.3295349',
			url: 'https://doi.org/10.5555/3295222.3295349',
			retracted: false,
		},
		corrected: 'Vaswani, A., Shazeer, N., Parmar, N., Uszkoreit, J., Jones, L., Gomez, A. N., Kaiser, Ł., & Polosukhin, I. (2017). Attention Is All You Need. Advances in Neural Information Processing Systems, 30, 5998–6008. https://doi.org/10.5555/3295222.3295349',
		sources: [{source: 'Crossref', ok: true, candidates: 8}, {source: 'OpenAlex', ok: true, candidates: 6}, {source: 'arXiv', ok: true, candidates: 3}],
	}),
	gbFieldDiffs: (i) => window.makeItem(i, {
		ref: '王晓东, 李明哲, 张伟. 深度学习在医学影像分割中的研究进展[J]. 计算机学报, 2019, 42(3): 512-530.',
		status: 'partial',
		score: 0.86,
		format: 'gb',
		best: {
			source: 'Crossref',
			title: '深度学习在医学影像分割中的研究进展',
			year: 2021,
			authors: '王晓东, 李明哲, 张伟',
			venue: 'Chinese Journal of Computers',
			volume: '44',
			issue: '3',
			pages: '512-530',
			doi: '10.11897/SP.J.1016.2021.00512',
			url: 'https://doi.org/10.11897/SP.J.1016.2021.00512',
			retracted: false,
		},
		mismatches: [
			{field: 'year', input: '2019', expected: '2021', source: 'Crossref', code: 'year_mismatch'},
			{field: 'venue', input: '计算机学报', expected: 'Chinese Journal of Computers', source: 'Crossref', code: 'venue_mismatch'},
		],
		corrected: '王晓东, 李明哲, 张伟. 深度学习在医学影像分割中的研究进展[J]. Chinese Journal of Computers, 2021, 44(3): 512-530. https://doi.org/10.11897/SP.J.1016.2021.00512',
		sources: [{source: 'Crossref', ok: true, candidates: 5}, {source: 'OpenAlex', ok: true, candidates: 4}],
	}),
	retracted: (i) => window.makeItem(i, {
		ref: 'Smith, A. B., & Doe, C. (2018). Quantum coherence in biological systems. Journal of Molecular Physics, 112(4), 233-245.',
		status: 'partial',
		score: 0.91,
		format: 'apa',
		best: {
			source: 'Crossref',
			title: 'Quantum coherence in biological systems',
			year: 2018,
			authors: 'Andrew B. Smith, Carol Doe',
			venue: 'Journal of Molecular Physics',
			volume: '112',
			issue: '4',
			pages: '233-245',
			doi: '10.1000/jmp.2018.1124',
			url: 'https://doi.org/10.1000/jmp.2018.1124',
			retracted: true,
		},
		warnings: [{
			code: 'retracted',
			message: '该文献已被撤稿：Retraction notice for "Quantum coherence in biological systems"',
			source: 'Crossref',
			url: 'https://doi.org/10.1000/jmp.2018.1124.retraction',
		}],
		sources: [{source: 'Crossref', ok: true, candidates: 2}, {source: 'OpenAlex', ok: true, candidates: 2}],
	}),
	notFoundFakeDoi: (i) => window.makeItem(i, {
		ref: '张三, 李四. 量子引力与意识的关系[J]. 未来科学, 2099, 42(1): 1-99. DOI: 10.9999/fake.2099',
		status: 'not_found',
		score: 0,
		format: 'gb',
		mismatches: [{field: 'doi', input: '10.9999/fake.2099', expected: '未找到对应记录', source: 'Crossref/DataCite', code: 'doi_not_found'}],
		warnings: [{
			code: 'doi_not_found',
			message: 'DOI 10.9999/fake.2099 在 Crossref 与 DataCite 均返回 404，疑似无效或拼写错误',
			source: 'Crossref/DataCite',
		}],
		sources: [{source: 'Crossref(DOI)', ok: true, candidates: 0}, {source: 'DataCite(DOI)', ok: true, candidates: 0}],
	}),
	allSourcesFailed: (i) => window.makeItem(i, {
		ref: 'Okafor, N. (2021). Distributed consensus under Byzantine faults. In Proceedings of SYSTOR.',
		status: 'error',
		format: 'apa',
		note: '所有数据源均失败: Crossref(HTTP 429), OpenAlex(timeout)',
		sources: [{source: 'Crossref', ok: false, error: 'HTTP 429'}, {source: 'OpenAlex', ok: false, error: 'timeout'}],
	}),
	ieeeDoiMismatch: (i) => window.makeItem(i, {
		ref: '[7] R. K. Merton, "The Matthew effect in science," Science, vol. 159, no. 3810, pp. 56-63, 1968. doi: 10.1000/wrong.1968',
		status: 'partial',
		score: 0.88,
		format: 'ieee',
		best: {
			source: 'Crossref(DOI)',
			title: 'The Matthew Effect in Science',
			year: 1968,
			authors: 'Robert K. Merton',
			venue: 'Science',
			volume: '159',
			issue: '3810',
			pages: '56-63',
			doi: '10.1126/science.159.3810.56',
			url: 'https://doi.org/10.1126/science.159.3810.56',
			retracted: false,
		},
		mismatches: [{field: 'doi', input: '10.1000/wrong.1968', expected: '10.1126/science.159.3810.56', source: 'Crossref(DOI)', code: 'doi_mismatch'}],
		warnings: [{
			code: 'doi_mismatch',
			message: '所查 DOI 10.1000/wrong.1968 实际指向另一篇文献《Optical Properties of Thin Films (1968)》',
			source: 'Crossref(DOI)',
		}],
		sources: [{source: 'Crossref(DOI)', ok: true, candidates: 1}],
	}),
};

window.ITEMS = ITEMS;

// Six entries covering every status plus retracted / DOI-mismatch / field diffs,
// in mixed Chinese and English, exactly as buildPresentationMeta would emit.
window.sampleMeta = () => window.buildMeta({
	format: 'mixed',
	docTitle: 'Reference hygiene in machine learning surveys',
	note: '从 refs.bib 读取 2 条 BibTeX 条目',
	results: [
		ITEMS.apaFound(1),
		ITEMS.gbFieldDiffs(2),
		ITEMS.retracted(3),
		ITEMS.notFoundFakeDoi(4),
		ITEMS.allSourcesFailed(5),
		ITEMS.ieeeDoiMismatch(6),
	],
});

// Compact showcase for the published screenshots: field diffs, retraction and
// DOI mismatch expanded, one clean verified entry collapsed.
window.showcaseMeta = () => window.buildMeta({
	format: 'mixed',
	docTitle: 'Reference hygiene in machine learning surveys',
	results: [
		ITEMS.gbFieldDiffs(1),
		ITEMS.retracted(2),
		ITEMS.ieeeDoiMismatch(3),
		ITEMS.apaFound(4),
	],
});

window.makeMetaWithCount = (count, format = 'apa') => {
	const results = [];
	for (let i = 1; i <= count; i++) {
		const year = 2000 + (i % 25);
		results.push(window.makeItem(i, {
			ref: `Author${i}, A. (${year}). Study number ${i} on reference hygiene. Journal of Tests, ${i}(2), 1-20.`,
			status: 'found',
			score: 0.9,
			format,
			best: {
				source: 'Crossref',
				title: `Study number ${i} on reference hygiene`,
				year,
				venue: 'Journal of Tests',
				doi: `10.1000/test.${i}`,
				url: `https://doi.org/10.1000/test.${i}`,
			},
			corrected: `Author${i}, A. (${year}). Study number ${i} on reference hygiene. Journal of Tests, ${i}(2), 1-20.`,
			sources: [{source: 'Crossref', ok: true, candidates: 3}],
		}));
	}
	return window.buildMeta({results, format, note: 'pagination fixture'});
};

window.hostileMeta = () => window.buildMeta({
	format: 'apa',
	source: 'pasted-text',
	results: [window.makeItem(1, {
		ref: '<img src=x onerror="window.__xss=1">Doe, J. (2020). <script>window.__xss=2</script> Hostile entry.',
		status: 'partial',
		format: 'apa',
		note: '<iframe src="https://evil.example/frame"></iframe>',
		best: {
			source: 'Crossref',
			title: '<b>bold</b> & <i>italic</i> title',
			year: 2020,
			venue: 'Journal of <script>window.__xss=3</script>',
			doi: '10.1000/xyz',
			url: 'javascript:alert(1)',
		},
		mismatches: [{field: 'venue', input: '<img src=x onerror="window.__xss=4">', expected: 'Journal of Tests'}],
		warnings: [{
			code: 'doi_mismatch',
			message: '<svg onload="window.__xss=5"></svg> mismatched identifier',
			url: 'data:text/html,<script>window.__xss=6</script>',
		}],
		corrected: '<script>window.__xss=7</script>Doe, J. (2020). Hostile entry. Journal of Tests.',
		sources: [{source: 'Crossref', ok: true, candidates: 1}],
	})],
});

window.makeBlock = ({meta, content, isError = false, error, args, argsRaw, callId = 'fixture-call'} = {}) => ({
	kind: 'tool-result',
	callId,
	call: {name: 'reference_checker', argsRaw: argsRaw ?? JSON.stringify(args ?? {path: '/fixture/paper.pdf'})},
	content: content ?? [{type: 'text', text: '参考文献检查完成:共解析 6 条'}],
	...(meta ? {meta} : {}),
	isError,
	...(error ? {error} : {}),
});

const root = createRoot(document.getElementById('app'));
window.mountRow = (options = {}) => {
	const {phase, block = window.makeBlock(), key = 'row', cwd = '/fixture', toolName = 'reference_checker', inspect = true} = options;
	const props = {
		...(phase !== undefined ? {phase} : {}),
		toolName,
		block,
		callId: 'fixture-call',
		cwd,
		t: window.fixtureT,
		openFile: (target) => window.openFileCalls.push(target),
	};
	if (inspect) props.inspect = () => {
		window.inspectCalls++;
	};
	// Scene changes must commit before Playwright queries the next scene; React
	// otherwise schedules the render after evaluate returns.
	ReactDOM.flushSync(() => root.render(h(window.ReferenceCheckerRow, {key, ...props})));
};
window.unmountRow = () => ReactDOM.flushSync(() => root.render(null));
