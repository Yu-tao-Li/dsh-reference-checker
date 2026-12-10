window.__ModuleLoader__.load({
	id: "dsh-reference-checker",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		let react = require("react");
		let primitives = require("@deepseek-ai/dsh-client-ui-primitives");

				/**
		 * Pure presentation model and filtering helpers for the dsh-reference-checker
		 * client tool view. Unit-tested directly in Node and inlined into lib/client.js
		 * by scripts/build-client.mjs (zero runtime dependencies).
		 */

		function isSafeHttpUrl(urlStr) {
			if (typeof urlStr !== 'string') return false;
			const s = urlStr.trim();
			if (!s || s.length > 2048) return false;
			if (/[\u0000-\u0020\u007f<>'"`()\\]/.test(s)) return false;
			return /^https?:\/\/[^/\s@]+(?::\d{1,5})?(?:[/?#].*)?$/i.test(s);
		}

		function parseToolArgs(argsRaw) {
			if (typeof argsRaw !== 'string' || !argsRaw.trim()) return {};
			try {
				const parsed = JSON.parse(argsRaw);
				return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
			} catch {
				return {};
			}
		}

		function relativizeToCwd(filePath, cwd) {
			if (typeof filePath !== 'string' || !filePath) return '';
			if (typeof cwd !== 'string' || !cwd) return filePath;
			const root = cwd.replace(/[/\\]+$/, '');
			if (filePath.startsWith(`${root}/`) || filePath.startsWith(`${root}\\`)) {
				return filePath.slice(root.length + 1);
			}
			return filePath;
		}

		function settledOutputText(block) {
			if (!block || !Array.isArray(block.content)) return null;
			const parts = [];
			for (const part of block.content) {
				if (!part || typeof part !== 'object') continue;
				if (part.type === 'text' && typeof part.text === 'string') parts.push(part.text);
				else if (part.type !== 'image') {
					try {
						parts.push(JSON.stringify(part, null, 2));
					} catch {
						// skip unserializable block
					}
				}
			}
			return parts.length > 0 ? parts.join('\n') : null;
		}

		/**
		 * Validate and normalize persisted `block.meta` emitted by host
		 * `output.presentationMeta`. Returns `null` for legacy/unknown payloads so the
		 * client falls back cleanly to generic text rendering.
		 */
		function parsePresentationMeta(meta) {
			if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return null;
			if (meta.plugin !== 'dsh-reference-checker' || meta.version !== 1) return null;
			if (!Array.isArray(meta.results)) return null;

			const summaryIn = meta.summary && typeof meta.summary === 'object' ? meta.summary : {};
			const summary = {
				found: Number.isInteger(summaryIn.found) ? summaryIn.found : 0,
				partial: Number.isInteger(summaryIn.partial) ? summaryIn.partial : 0,
				not_found: Number.isInteger(summaryIn.not_found) ? summaryIn.not_found : 0,
				error: Number.isInteger(summaryIn.error) ? summaryIn.error : 0,
			};

			const results = meta.results
				.filter((r) => r && typeof r === 'object')
				.map((r, idx) => {
					const status = ['found', 'partial', 'not_found', 'error'].includes(r.status) ? r.status : 'error';
					const bestIn = r.best && typeof r.best === 'object' ? r.best : null;
					const best = bestIn && typeof bestIn.title === 'string'
						? {
							source: typeof bestIn.source === 'string' ? bestIn.source : '',
							title: bestIn.title,
							year: Number.isInteger(bestIn.year) ? bestIn.year : undefined,
							authors: typeof bestIn.authors === 'string' ? bestIn.authors : '',
							venue: typeof bestIn.venue === 'string' ? bestIn.venue : '',
							volume: typeof bestIn.volume === 'string' ? bestIn.volume : '',
							issue: typeof bestIn.issue === 'string' ? bestIn.issue : '',
							pages: typeof bestIn.pages === 'string' ? bestIn.pages : '',
							doi: typeof bestIn.doi === 'string' ? bestIn.doi : '',
							url: isSafeHttpUrl(bestIn.url) ? bestIn.url : (
								typeof bestIn.doi === 'string' && bestIn.doi && isSafeHttpUrl(`https://doi.org/${bestIn.doi}`)
									? `https://doi.org/${bestIn.doi}`
									: ''
							),
							retracted: Boolean(bestIn.retracted),
							pubType: typeof bestIn.pubType === 'string' ? bestIn.pubType : '',
						}
						: null;

					const mismatches = Array.isArray(r.mismatches)
						? r.mismatches.filter((m) => m && typeof m.field === 'string').map((m) => ({
							field: m.field,
							input: String(m.input ?? ''),
							expected: String(m.expected ?? ''),
							source: typeof m.source === 'string' ? m.source : '',
							code: typeof m.code === 'string' ? m.code : '',
						}))
						: [];

					const warnings = Array.isArray(r.warnings)
						? r.warnings.filter((w) => w && typeof w.code === 'string').map((w) => ({
							code: w.code,
							message: String(w.message ?? ''),
							source: typeof w.source === 'string' ? w.source : '',
							url: isSafeHttpUrl(w.url) ? w.url : '',
						}))
						: [];

					const sources = Array.isArray(r.sources)
						? r.sources.filter((s) => s && typeof s.source === 'string').map((s) => ({
							source: s.source,
							ok: Boolean(s.ok),
							candidates: Number.isInteger(s.candidates) ? s.candidates : undefined,
							error: typeof s.error === 'string' ? s.error : '',
						}))
						: [];

					return {
						i: Number.isInteger(r.i) ? r.i : idx + 1,
						ref: typeof r.ref === 'string' ? r.ref : '',
						status,
						score: typeof r.score === 'number' && Number.isFinite(r.score) ? r.score : undefined,
						format: typeof r.format === 'string' ? r.format : '',
						note: typeof r.note === 'string' ? r.note : '',
						corrected: typeof r.corrected === 'string' ? r.corrected : '',
						compacted: Boolean(r.compacted),
						best,
						mismatches,
						warnings,
						sources,
					};
				});

			const hlIn = meta.highlights && typeof meta.highlights === 'object' ? meta.highlights : {};
			const highlights = {
				retracted: Number.isInteger(hlIn.retracted)
					? hlIn.retracted
					: results.filter((r) => (r.best && r.best.retracted) || r.warnings.some((w) => w.code === 'retracted')).length,
				idIssues: Number.isInteger(hlIn.idIssues)
					? hlIn.idIssues
					: results.filter((r) => r.warnings.some((w) => w.code === 'doi_mismatch' || w.code === 'arxiv_mismatch' || w.code === 'pmid_mismatch' || w.code === 'doi_not_found')).length,
				fieldMismatches: Number.isInteger(hlIn.fieldMismatches)
					? hlIn.fieldMismatches
					: results.filter((r) => r.mismatches.length > 0).length,
			};

			return {
				total: Number.isInteger(meta.total) ? meta.total : results.length,
				checked: Number.isInteger(meta.checked) ? meta.checked : results.length,
				truncated: Boolean(meta.truncated),
				partial: Boolean(meta.partial),
				omitted: Number.isInteger(meta.omitted) && meta.omitted > 0 ? meta.omitted : 0,
				source: meta.source === 'file' ? 'file' : 'pasted-text',
				extraction: typeof meta.extraction === 'string' ? meta.extraction : '',
				format: typeof meta.format === 'string' ? meta.format : 'plain',
				path: typeof meta.path === 'string' ? meta.path : '',
				displayPath: typeof meta.displayPath === 'string' ? meta.displayPath : '',
				docTitle: typeof meta.docTitle === 'string' ? meta.docTitle : '',
				note: typeof meta.note === 'string' ? meta.note : '',
				summary,
				highlights,
				results,
			};
		}

		function hasItemIssue(item) {
			if (!item) return false;
			return item.status !== 'found' ||
				(item.best && item.best.retracted) ||
				item.mismatches.length > 0 ||
				item.warnings.some((w) => w.code !== 'partial_source_failure');
		}

		function filterItems(items, { filter = 'all', query = '' } = {}) {
			const q = String(query || '').trim().toLowerCase();
			return (items || []).filter((item) => {
				if (filter === 'issues' && !hasItemIssue(item)) return false;
				if (filter === 'found' && item.status !== 'found') return false;
				if (filter === 'partial' && item.status !== 'partial') return false;
				if (filter === 'not_found' && item.status !== 'not_found') return false;
				if (filter === 'error' && item.status !== 'error') return false;
				if (!q) return true;
				const hay = [
					item.ref,
					item.best && item.best.title,
					item.best && item.best.authors,
					item.best && item.best.venue,
					item.best && item.best.doi,
					item.note,
					item.corrected,
					...item.warnings.map((w) => `${w.code} ${w.message}`),
					...item.mismatches.map((m) => `${m.field} ${m.input} ${m.expected}`),
				].filter(Boolean).join(' ').toLowerCase();
				return hay.includes(q);
			});
		}

		/** Entries rendered before the "show more" control. */
		const PAGE_SIZE = 50;

		/**
		 * Join every available corrected citation verbatim — no synthetic numbering,
		 * so IEEE `[1]` prefixes and BibTeX entries stay paste-ready. BibTeX entries
		 * are separated by a blank line; every other style by a single newline.
		 */
		function buildCorrectedBundle(items, format = '') {
			const list = (items || []).filter((r) => r && r.corrected);
			if (list.length === 0) return '';
			const separator = format === 'bibtex' ? '\n\n' : '\n';
			return list.map((r) => r.corrected).join(separator);
		}

		function formatFieldLabel(field, zh) {
			const mapZh = {
				year: '年份',
				first_author: '第一作者',
				authors: '合著者',
				venue: '期刊/会议',
				volume: '卷号',
				issue: '期号',
				pages: '页码',
				doi: 'DOI',
				arxiv: 'arXiv',
				pmid: 'PMID',
			};
			const mapEn = {
				year: 'Year',
				first_author: 'First author',
				authors: 'Co-authors',
				venue: 'Venue',
				volume: 'Volume',
				issue: 'Issue',
				pages: 'Pages',
				doi: 'DOI',
				arxiv: 'arXiv',
				pmid: 'PMID',
			};
			return (zh ? mapZh : mapEn)[field] || field;
		}

		function formatWarningBadge(code, zh) {
			const mapZh = {
				retracted: '已撤稿',
				retraction_notice: '撤稿通知',
				doi_mismatch: 'DOI 错配',
				doi_not_found: 'DOI 无效',
				doi_unverified: 'DOI 未核实',
				arxiv_mismatch: 'arXiv 错配',
				pmid_mismatch: 'PMID 错配',
				ambiguous_candidates: '候选歧义',
				preprint_published_match: '预印本/正式版',
				expression_of_concern: '关注声明',
				correction_notice: '存在勘误',
				reinstated: '已恢复',
				partial_source_failure: '部分源失败',
				year_mismatch: '年份不符',
				first_author_mismatch: '第一作者不符',
				first_author_order_mismatch: '作者顺序不符',
				coauthor_mismatch: '合著者不符',
				venue_mismatch: '刊名不符',
				volume_mismatch: '卷号不符',
				issue_mismatch: '期号不符',
				pages_mismatch: '页码不符',
			};
			const mapEn = {
				retracted: 'Retracted',
				retraction_notice: 'Retraction notice',
				doi_mismatch: 'DOI mismatch',
				doi_not_found: 'DOI 404',
				doi_unverified: 'DOI unverified',
				arxiv_mismatch: 'arXiv mismatch',
				pmid_mismatch: 'PMID mismatch',
				ambiguous_candidates: 'Ambiguous',
				preprint_published_match: 'Preprint/Published',
				expression_of_concern: 'Concern',
				correction_notice: 'Correction',
				reinstated: 'Reinstated',
				partial_source_failure: 'Partial coverage',
				year_mismatch: 'Year mismatch',
				first_author_mismatch: 'First author mismatch',
				first_author_order_mismatch: 'Author order mismatch',
				coauthor_mismatch: 'Co-author mismatch',
				venue_mismatch: 'Venue mismatch',
				volume_mismatch: 'Volume mismatch',
				issue_mismatch: 'Issue mismatch',
				pages_mismatch: 'Pages mismatch',
			};
			return (zh ? mapZh : mapEn)[code] || code;
		}

		function formatStatusLabel(status, zh) {
			if (status === 'found') return zh ? '已核实' : 'Verified';
			if (status === 'partial') return zh ? '存疑/有差异' : 'Check';
			if (status === 'not_found') return zh ? '未查到' : 'Not found';
			return zh ? '查询失败' : 'Error';
		}

		//#region styles
		const CSS = `.drc-root{flex-direction:column;display:flex;font-family:inherit}
.drc-row{position:relative;overflow:hidden}
.drc-root[data-state=running] .drc-row:after{content:"";background:linear-gradient(90deg,transparent 0%,color-mix(in srgb,var(--dsw-alias-bg-base,#fff) 60%,transparent) 55%,transparent 100%);pointer-events:none;width:300px;animation:2.6s ease-out infinite drc-sweep;position:absolute;top:0;bottom:0;left:0}
@keyframes drc-sweep{0%{left:-300px}90%,to{left:100%}}
.drc-leading{flex-shrink:0}
.drc-chevron{color:var(--dsw-alias-label-secondary,#666)}
.drc-title{font-weight:500}
.drc-sep{background:var(--dsw-alias-label-caption,#999);border-radius:1px;flex:none;width:2px;height:2px;margin:0 8px}
.drc-summary{text-overflow:ellipsis;white-space:nowrap;min-width:0;color:var(--dsw-alias-label-tertiary,#666);flex:auto;font-size:13px;line-height:22px;overflow:hidden;display:inline-flex;align-items:center;gap:6px}
.drc-errorSummary{color:var(--dsw-alias-state-error-primary,#c62828)}
.drc-visuallyHidden{clip:rect(0 0 0 0);white-space:nowrap;width:1px;height:1px;position:absolute;overflow:hidden}
.drc-bodyWrap{display:flex;flex-direction:column;gap:8px;margin:6px 0 6px 4px}
.drc-panel{border:1px solid var(--dsw-alias-border-l1,rgba(128,128,128,.22));background:var(--dsw-alias-bg-layer-1,var(--dsw-alias-bg-base,#fff));border-radius:12px;overflow:hidden;display:flex;flex-direction:column}
.drc-header{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;padding:10px 14px;border-bottom:1px solid var(--dsw-alias-border-l1,rgba(128,128,128,.16));background:var(--dsw-alias-bg-layer-2,rgba(128,128,128,.04))}
.drc-metaLine{display:flex;flex-wrap:wrap;align-items:center;gap:6px;min-width:0;font-size:12px;color:var(--dsw-alias-label-secondary,#555)}
.drc-fileBtn{background:none;border:none;padding:0;margin:0;color:var(--dsw-alias-link,#4176e6);cursor:pointer;font:inherit;font-weight:500;text-decoration:underline;text-underline-offset:2px}
.drc-fileBtn:hover{opacity:.85}
.drc-actions{display:flex;flex-wrap:wrap;align-items:center;gap:6px}
.drc-btn{border:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.28));background:var(--dsw-alias-bg-base,#fff);color:var(--dsw-alias-label-primary,#222);border-radius:8px;padding:4px 10px;font-size:12px;line-height:18px;cursor:pointer;display:inline-flex;align-items:center;gap:4px}
.drc-btn:hover{background:var(--dsw-alias-interactive-bg-hover-solid,rgba(128,128,128,.1))}
.drc-btn:focus-visible,.drc-chip:focus-visible,.drc-itemHead:focus-visible,.drc-search:focus-visible{outline:2px solid var(--dsw-alias-link,#4589ff);outline-offset:1px}
.drc-pill{display:inline-flex;align-items:center;gap:3px;border-radius:999px;padding:1px 8px;font-size:11px;line-height:18px;font-weight:500;white-space:nowrap}
.drc-pill-found{background:color-mix(in srgb,var(--dsw-alias-state-success-primary,#16a34a) 14%,transparent);color:var(--dsw-alias-state-success-primary,#15803d)}
.drc-pill-partial{background:color-mix(in srgb,var(--dsw-alias-state-warn-primary,#d97706) 16%,transparent);color:var(--dsw-alias-state-warn-primary,#b45309)}
.drc-pill-not_found{background:color-mix(in srgb,var(--dsw-alias-state-error-primary,#dc2626) 14%,transparent);color:var(--dsw-alias-state-error-primary,#b91c1c)}
.drc-pill-error{background:color-mix(in srgb,var(--dsw-alias-state-idle-primary,#6b7280) 16%,transparent);color:var(--dsw-alias-state-idle-primary,#4b5563)}
.drc-pill-alert{background:color-mix(in srgb,var(--dsw-alias-state-error-primary,#dc2626) 22%,transparent);color:var(--dsw-alias-state-error-primary,#b91c1c);font-weight:600}
.drc-pill-neutral{background:color-mix(in srgb,var(--dsw-alias-label-secondary,#555) 12%,transparent);color:var(--dsw-alias-label-secondary,#555)}
.drc-toolbar{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;padding:8px 14px;border-bottom:1px solid var(--dsw-alias-border-l1,rgba(128,128,128,.14))}
.drc-filters{display:flex;flex-wrap:wrap;gap:6px}
.drc-chip{border:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.24));background:transparent;color:var(--dsw-alias-label-secondary,#555);border-radius:999px;padding:2px 10px;font-size:12px;line-height:20px;cursor:pointer}
.drc-chip[data-active=true]{background:var(--dsw-alias-label-primary,#1f2937);color:var(--dsw-alias-bg-base,#fff);border-color:transparent}
.drc-search{border:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.28));background:var(--dsw-alias-bg-base,#fff);color:var(--dsw-alias-label-primary,#222);border-radius:8px;padding:4px 10px;font-size:12px;min-width:170px;flex:0 1 220px}
.drc-noteBanner{padding:7px 14px;font-size:12px;color:var(--dsw-alias-label-secondary,#555);background:color-mix(in srgb,var(--dsw-alias-state-warn-primary,#d97706) 8%,transparent);border-bottom:1px solid var(--dsw-alias-border-l1,rgba(128,128,128,.14))}
.drc-list{display:flex;flex-direction:column;max-height:460px;overflow-y:auto}
.drc-item{border-bottom:1px solid var(--dsw-alias-border-l1,rgba(128,128,128,.14))}
.drc-item:last-child{border-bottom:none}
.drc-itemHead{width:100%;text-align:left;background:transparent;border:none;padding:9px 14px;cursor:pointer;display:flex;align-items:flex-start;gap:8px;color:inherit;font:inherit}
.drc-itemHead:hover{background:var(--dsw-alias-interactive-bg-hover-solid,rgba(128,128,128,.06))}
.drc-idx{font-size:12px;color:var(--dsw-alias-label-caption,#888);min-width:22px;padding-top:1px;font-variant-numeric:tabular-nums}
.drc-itemMain{flex:1;min-width:0;display:flex;flex-direction:column;gap:4px}
.drc-itemTop{display:flex;flex-wrap:wrap;align-items:center;gap:6px}
.drc-refText{font-size:13px;line-height:1.45;color:var(--dsw-alias-label-primary,#222);word-break:break-word}
.drc-bestSub{font-size:12px;color:var(--dsw-alias-label-tertiary,#666);word-break:break-word}
.drc-detail{padding:0 14px 12px 44px;display:flex;flex-direction:column;gap:8px;font-size:12px}
.drc-cardBox{border:1px solid var(--dsw-alias-border-l1,rgba(128,128,128,.2));background:var(--dsw-alias-markdown-code-block,rgba(128,128,128,.05));border-radius:8px;padding:8px 10px;display:flex;flex-direction:column;gap:4px}
.drc-boxTitle{font-size:11px;font-weight:600;color:var(--dsw-alias-label-caption,#777);text-transform:uppercase;letter-spacing:.02em;display:flex;align-items:center;justify-content:space-between;gap:8px}
.drc-diffTable{width:100%;border-collapse:collapse;font-size:12px}
.drc-diffTable th,.drc-diffTable td{text-align:left;padding:4px 6px;border-bottom:1px solid var(--dsw-alias-border-l1,rgba(128,128,128,.12));vertical-align:top;word-break:break-word}
.drc-diffIn{color:var(--dsw-alias-state-error-primary,#b91c1c)}
.drc-diffExp{color:var(--dsw-alias-state-success-primary,#15803d)}
.drc-warnList{display:flex;flex-direction:column;gap:4px}
.drc-warnRow{color:var(--dsw-alias-state-warn-primary,#9a3412);display:flex;flex-wrap:wrap;align-items:center;gap:6px}
.drc-warnRow[data-critical=true]{color:var(--dsw-alias-state-error-primary,#b91c1c);font-weight:500}
.drc-link{color:var(--dsw-alias-link,#4176e6);text-decoration:none}
.drc-link:hover{text-decoration:underline}
.drc-correctedText{white-space:pre-wrap;word-break:break-word;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px;color:var(--dsw-alias-label-primary,#222);margin:0}
.drc-sources{display:flex;flex-wrap:wrap;gap:5px}
.drc-footer{padding:8px 14px;font-size:11.5px;color:var(--dsw-alias-label-tertiary,#666);border-top:1px solid var(--dsw-alias-border-l1,rgba(128,128,128,.14));background:var(--dsw-alias-bg-layer-2,rgba(128,128,128,.03))}
.drc-empty{padding:20px 14px;text-align:center;color:var(--dsw-alias-label-tertiary,#666);font-size:12.5px}
.drc-ioCard{border:1px solid var(--dsw-alias-border-l1,rgba(128,128,128,.2));background:var(--dsw-alias-markdown-code-block,rgba(128,128,128,.06));border-radius:10px;padding:10px 12px;max-height:260px;overflow:auto;white-space:pre-wrap;word-break:break-word;font-size:12px;color:var(--dsw-alias-label-secondary,#555)}
.drc-ioCard[data-error=true]{color:var(--dsw-alias-state-error-primary,#c62828)}
.drc-inspectButton{border:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.28));background:var(--dsw-alias-bg-base,#fff);color:var(--dsw-alias-label-secondary,#666);cursor:pointer;border-radius:999px;align-self:flex-start;align-items:center;gap:4px;padding:2px 8px;font-size:11px;line-height:16px;display:inline-flex}
.drc-loadMoreWrap{display:flex;justify-content:center;padding:8px 14px;border-top:1px solid var(--dsw-alias-border-l1,rgba(128,128,128,.14))}
.drc-compacted{font-size:11.5px;color:var(--dsw-alias-label-tertiary,#666)}
.drc-countLine{padding:6px 14px;font-size:11.5px;color:var(--dsw-alias-label-tertiary,#666);border-bottom:1px solid var(--dsw-alias-border-l1,rgba(128,128,128,.12))}`;

		const cssTagId = "dsh-reference-checker/refcheck-row.css";
		if (typeof document !== "undefined" && document.querySelector(`style[data-plugin-css="${cssTagId}"]`) === null) {
			const tag = document.createElement("style");
			tag.dataset.plugin = "dsh-reference-checker";
			tag.dataset.pluginCss = cssTagId;
			tag.textContent = CSS;
			document.head.appendChild(tag);
		}
		//#endregion

		async function copyText(text) {
			if (!text) return false;
			if (primitives && typeof primitives.writeClipboard === "function") {
				try {
					if (await primitives.writeClipboard(text)) return true;
				} catch {
					// fall through to the local paths below
				}
			}
			try {
				if (typeof navigator !== "undefined" && navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
					await navigator.clipboard.writeText(text);
					return true;
				}
			} catch {
				// fallback below
			}
			try {
				if (typeof document !== "undefined") {
					const ta = document.createElement("textarea");
					ta.value = text;
					ta.setAttribute("readonly", "");
					ta.style.position = "fixed";
					ta.style.opacity = "0";
					document.body.appendChild(ta);
					ta.select();
					const ok = document.execCommand("copy");
					document.body.removeChild(ta);
					return ok;
				}
			} catch {
				// ignore
			}
			return false;
		}

		/**
		 * Host locale face, published by `ctx.inject(["locale"])`. The store keeps
		 * a stable snapshot reference so `useSyncExternalStore` stays safe even
		 * before the service appears or when the host has no locale plugin.
		 */
		const localeStore = (() => {
			let face = null;
			let snapshot = null;
			let unsubscribe = null;
			const listeners = new Set();
			const publish = () => {
				const next = face && typeof face.getSnapshot === "function" ? face.getSnapshot() : null;
				if (next === snapshot) return;
				snapshot = next;
				for (const listener of [...listeners]) listener();
			};
			return {
				get face() {
					return face;
				},
				adopt(nextFace) {
					if (unsubscribe) {
						unsubscribe();
						unsubscribe = null;
					}
					face = nextFace || null;
					if (face && typeof face.subscribe === "function") unsubscribe = face.subscribe(() => publish());
					publish();
				},
				// Passed straight to useSyncExternalStore, so no `this` here.
				subscribe(listener) {
					listeners.add(listener);
					return () => listeners.delete(listener);
				},
				getSnapshot() {
					return snapshot;
				},
			};
		})();

		function useZh(fallbackZh) {
			const snapshot = react.useSyncExternalStore(
				localeStore.subscribe,
				localeStore.getSnapshot,
				localeStore.getSnapshot,
			);
			if (snapshot && typeof snapshot.active === "string" && snapshot.active) {
				return /^zh/i.test(snapshot.active);
			}
			return fallbackZh;
		}

		function useCopyFeedback() {
			const [copiedKey, setCopiedKey] = react.useState(null);
			const timerRef = react.useRef(null);
			react.useEffect(() => () => {
				if (timerRef.current) clearTimeout(timerRef.current);
			}, []);
			const trigger = react.useCallback(async (key, text) => {
				const ok = await copyText(text);
				if (!ok) return;
				setCopiedKey(key);
				if (timerRef.current) clearTimeout(timerRef.current);
				timerRef.current = setTimeout(() => setCopiedKey(null), 1600);
			}, []);
			return { copiedKey, trigger };
		}

		function ReferenceItem({ item, zh, copiedKey, onCopy }) {
			const h = react.createElement;
			const defaultOpen = hasItemIssue(item) && (
				item.warnings.some((w) => w.code === "retracted" || w.code === "doi_mismatch" || w.code === "doi_not_found") ||
				item.mismatches.length > 0
			);
			const [open, setOpen] = react.useState(defaultOpen);
			const statusLabel = formatStatusLabel(item.status, zh);
			const criticalCodes = new Set(["retracted", "retraction_notice", "doi_mismatch", "doi_not_found", "arxiv_mismatch", "pmid_mismatch"]);

			return h("div", { className: "drc-item", "data-ref-index": item.i, "data-ref-status": item.status },
				h("button", {
					type: "button",
					className: "drc-itemHead",
					"aria-expanded": open,
					onClick: () => setOpen((v) => !v),
				},
				h("span", { className: "drc-idx" }, `${item.i}.`),
				h("div", { className: "drc-itemMain" },
					h("div", { className: "drc-itemTop" },
						h("span", { className: `drc-pill drc-pill-${item.status}` }, statusLabel),
						typeof item.score === "number" && h("span", { className: "drc-pill drc-pill-neutral" }, `${Math.round(item.score * 100)}%`),
						item.warnings.map((w, idx) =>
							h("span", {
								key: `${w.code}-${idx}`,
								className: `drc-pill ${criticalCodes.has(w.code) ? "drc-pill-alert" : "drc-pill-partial"}`,
							}, formatWarningBadge(w.code, zh))
						),
						item.mismatches.length > 0 && h("span", { className: "drc-pill drc-pill-partial" },
							zh ? `${item.mismatches.length} 处字段差异` : `${item.mismatches.length} field diff${item.mismatches.length > 1 ? "s" : ""}`
						)
					),
					h("div", { className: "drc-refText" }, item.ref),
					item.best && h("div", { className: "drc-bestSub" },
						[
							item.best.title,
							item.best.year ? String(item.best.year) : "",
							item.best.venue || "",
						].filter(Boolean).join(" · ")
					)
				)),
				open && h("div", { className: "drc-detail" },
					item.best && h("div", { className: "drc-cardBox" },
						h("div", { className: "drc-boxTitle" },
							h("span", null, zh ? `权威记录 (${item.best.source})` : `Verified record (${item.best.source})`),
							item.best.url && h("a", {
								className: "drc-link",
								href: item.best.url,
								target: "_blank",
								rel: "noopener noreferrer",
							}, item.best.doi ? `DOI: ${item.best.doi}` : (zh ? "打开链接" : "Open link"))
						),
						h("div", { className: "drc-refText" }, item.best.title),
						item.best.authors && h("div", { className: "drc-bestSub" }, item.best.authors),
						(item.best.venue || item.best.year || item.best.volume || item.best.pages) && h("div", { className: "drc-bestSub" },
							[
								item.best.venue,
								item.best.year ? String(item.best.year) : "",
								item.best.volume ? (item.best.issue ? `${item.best.volume}(${item.best.issue})` : item.best.volume) : "",
								item.best.pages ? `pp. ${item.best.pages}` : "",
							].filter(Boolean).join(" · ")
						)
					),
					item.mismatches.length > 0 && h("div", { className: "drc-cardBox" },
						h("div", { className: "drc-boxTitle" }, zh ? "字段差异对比" : "Field discrepancies"),
						h("table", { className: "drc-diffTable" },
							h("thead", null, h("tr", null,
								h("th", null, zh ? "字段" : "Field"),
								h("th", null, zh ? "引文输入" : "Cited"),
								h("th", null, zh ? "权威记录" : "Verified")
							)),
							h("tbody", null, item.mismatches.map((m, idx) =>
								h("tr", { key: `${m.field}-${idx}` },
									h("td", null, formatFieldLabel(m.field, zh)),
									h("td", { className: "drc-diffIn" }, m.input),
									h("td", { className: "drc-diffExp" }, m.expected)
								)
							))
						)
					),
					(item.warnings.length > 0 || item.note) && h("div", { className: "drc-warnList" },
						item.warnings.map((w, idx) =>
							h("div", { key: `${w.code}-${idx}`, className: "drc-warnRow", "data-critical": criticalCodes.has(w.code) || void 0 },
								h("span", null, `• ${w.message}`),
								w.url && h("a", {
									className: "drc-link",
									href: w.url,
									target: "_blank",
									rel: "noopener noreferrer",
								}, zh ? "查看记录" : "View notice")
							)
						),
						item.note && h("div", { className: "drc-warnRow" }, `• ${item.note}`)
					),
					item.corrected && h("div", { className: "drc-cardBox" },
						h("div", { className: "drc-boxTitle" },
							h("span", null, zh ? `建议更正版 (${item.format || "apa"})` : `Corrected citation (${item.format || "apa"})`),
							h("button", {
								type: "button",
								className: "drc-btn",
								onClick: () => onCopy(`item-${item.i}`, item.corrected),
							}, copiedKey === `item-${item.i}` ? (zh ? "已复制" : "Copied") : (zh ? "复制" : "Copy"))
						),
						h("pre", { className: "drc-correctedText" }, item.corrected)
					),
					item.sources.length > 0 && h("div", { className: "drc-sources" },
						item.sources.map((s, idx) =>
							h("span", {
								key: `${s.source}-${idx}`,
								className: `drc-pill ${s.ok ? "drc-pill-neutral" : "drc-pill-error"}`,
								title: s.ok ? `${s.source}: ${s.candidates ?? 0}` : `${s.source}: ${s.error}`,
							}, s.ok ? `${s.source} (${s.candidates ?? 0})` : `${s.source}: ${zh ? "失败" : "err"}`)
						)
					),
					item.compacted && h("div", { className: "drc-compacted", "data-drc-compacted": "" },
						zh
							? "该条详情已压缩（保留状态、题名、差异与警示）。"
							: "Details compacted (status, title, diffs and warnings kept)."
					)
				)
			);
		}

		function ReferenceCheckerPanel({ meta, cwd, openFile, zh }) {
			const h = react.createElement;
			const [filter, setFilter] = react.useState("all");
			const [query, setQuery] = react.useState("");
			const [visible, setVisible] = react.useState(PAGE_SIZE);
			const { copiedKey, trigger } = useCopyFeedback();

			const filtered = react.useMemo(() => filterItems(meta.results, { filter, query }), [meta.results, filter, query]);
			const correctedBundle = react.useMemo(() => buildCorrectedBundle(meta.results, meta.format), [meta.results, meta.format]);
			const issueCount = react.useMemo(() => meta.results.filter(hasItemIssue).length, [meta.results]);
			const displayPath = meta.path ? relativizeToCwd(meta.path, cwd) : (meta.displayPath || "");

			react.useEffect(() => {
				setVisible(PAGE_SIZE);
			}, [filter, query]);

			const shown = filtered.slice(0, visible);
			const remaining = filtered.length - shown.length;

			const filterTabs = [
				{ id: "all", label: zh ? `全部 (${meta.results.length})` : `All (${meta.results.length})` },
				{ id: "issues", label: zh ? `仅问题 (${issueCount})` : `Issues (${issueCount})` },
				{ id: "found", label: zh ? `已核实 (${meta.summary.found})` : `Verified (${meta.summary.found})` },
				{ id: "partial", label: zh ? `存疑 (${meta.summary.partial})` : `Check (${meta.summary.partial})` },
				{ id: "not_found", label: zh ? `未查到 (${meta.summary.not_found})` : `Not found (${meta.summary.not_found})` },
			];
			if (meta.summary.error > 0) {
				filterTabs.push({ id: "error", label: zh ? `失败 (${meta.summary.error})` : `Error (${meta.summary.error})` });
			}

			return h("div", { className: "drc-panel", "data-drc-panel": "" },
				h("div", { className: "drc-header" },
					h("div", { className: "drc-metaLine" },
						meta.source === "file" && (meta.path || meta.displayPath)
							? (meta.path && typeof openFile === "function"
								? h("button", { type: "button", className: "drc-fileBtn", onClick: () => openFile(meta.path) }, displayPath || meta.path)
								: h("span", null, displayPath || meta.path))
							: h("span", null, zh ? "粘贴文献" : "Pasted text"),
						meta.docTitle && h("span", null, `· 《${meta.docTitle}》`),
						h("span", { className: "drc-pill drc-pill-neutral" }, meta.format || "plain"),
						meta.truncated && h("span", { className: "drc-pill drc-pill-partial" },
							zh ? `前 ${meta.checked}/${meta.total} 条` : `First ${meta.checked}/${meta.total}`
						),
						meta.highlights.retracted > 0 && h("span", { className: "drc-pill drc-pill-alert" },
							zh ? `撤稿 ${meta.highlights.retracted}` : `Retracted ${meta.highlights.retracted}`
						),
						meta.highlights.idIssues > 0 && h("span", { className: "drc-pill drc-pill-alert" },
							zh ? `标识异常 ${meta.highlights.idIssues}` : `ID issues ${meta.highlights.idIssues}`
						)
					),
					h("div", { className: "drc-actions" },
						correctedBundle && h("button", {
							type: "button",
							className: "drc-btn",
							onClick: () => trigger("all-corrected", correctedBundle),
						}, copiedKey === "all-corrected"
							? (zh ? "已复制全部更正版" : "Copied all corrected")
							: (zh ? "复制全部更正版" : "Copy all corrected"))
					)
				),
				meta.note && h("div", { className: "drc-noteBanner" }, meta.note),
				meta.partial && h("div", { className: "drc-noteBanner", "data-drc-partial": "" },
					zh
						? `为控制传输体积，${meta.omitted} 条已核实条目的详情已压缩（状态、题名、差异与警示仍保留）。`
						: `To keep the payload small, details for ${meta.omitted} verified entries were compacted (status, title, diffs and warnings kept).`
				),
				h("div", { className: "drc-toolbar" },
					h("div", { className: "drc-filters", role: "tablist" },
						filterTabs.map((tab) =>
							h("button", {
								key: tab.id,
								type: "button",
								role: "tab",
								"aria-selected": filter === tab.id,
								"data-active": filter === tab.id ? "true" : "false",
								className: "drc-chip",
								onClick: () => setFilter(tab.id),
							}, tab.label)
						)
					),
					h("input", {
						type: "search",
						className: "drc-search",
						value: query,
						placeholder: zh ? "筛选题名 / 作者 / DOI…" : "Filter title / author / DOI…",
						"aria-label": zh ? "筛选参考文献" : "Filter references",
						onChange: (e) => setQuery(e.target.value),
					})
				),
				h("div", { className: "drc-countLine", role: "status", "aria-live": "polite", "data-drc-count": "" },
					zh
						? `显示 ${shown.length} / ${filtered.length} 条`
						: `Showing ${shown.length} of ${filtered.length}`
				),
				h("div", { className: "drc-list" },
					filtered.length > 0
						? shown.map((item) => h(ReferenceItem, {
							key: item.i,
							item,
							zh,
							copiedKey,
							onCopy: trigger,
						}))
						: h("div", { className: "drc-empty", "data-drc-empty": "" }, zh ? "没有匹配的参考文献条目" : "No matching references")
				),
				remaining > 0 && h("div", { className: "drc-loadMoreWrap" },
					h("button", {
						type: "button",
						className: "drc-btn",
						"data-drc-loadmore": "",
						onClick: () => setVisible((v) => v + PAGE_SIZE),
					}, zh ? `加载更多（剩余 ${remaining} 条）` : `Show more (${remaining} left)`)
				),
				(meta.summary.partial > 0 || meta.summary.not_found > 0) && h("div", { className: "drc-footer" },
					zh
						? "提示：未查到不等于确定造假（老期刊、学位论文、内部报告、部分中文期刊可能未被公开索引收录），请点开 DOI 或链接人工核对。"
						: "Note: not_found does not prove fabrication (older journals, theses, reports, or non-indexed venues can be missed). Verify via DOI/URL."
				)
			);
		}

		function ReferenceCheckerRow({ phase, toolName, block, cwd, openFile, inspect, t }) {
			const h = react.createElement;
			// Real @deepseek-ai/dsh-client-ui-tool does not pass `phase`; it distinguishes
			// a settled ToolResultNode (`kind: "tool-result"`) from a RunningToolCall (no `kind`).
			const done = phase !== void 0
				? phase === "result"
				: Boolean(block && typeof block === "object" && "kind" in block && block.kind !== "tool-call");
			const meta = react.useMemo(() => (done && !block.isError ? parsePresentationMeta(block.meta) : null), [done, block]);
			const [expanded, setExpanded] = react.useState(() => Boolean(meta));

			react.useEffect(() => {
				if (meta) setExpanded(true);
			}, [meta]);

			const argsRaw = (done ? block.call?.argsRaw : void 0) ?? block.argsRaw ?? "";
			const args = parseToolArgs(argsRaw);
			const state = !done
				? "running"
				: block.error?.code === "interrupted" ? "stopped" : block.isError ? "error" : "ok";

			const sampleT = typeof t === "function" ? String(t("row.running") || "").trim() : "";
			const hasRealTranslation = sampleT !== "" && sampleT !== "row.running";
			const fallbackZh = hasRealTranslation
				? /[\u4e00-\u9fff]/.test(sampleT)
				: (typeof navigator !== "undefined" && /^zh/i.test(navigator.language || ""));
			const zh = useZh(fallbackZh);
			const title = zh ? "参考文献核对" : "Reference checker";

			const outputText = done ? settledOutputText(block) : null;
			const argTarget = typeof args.path === "string" && args.path
				? relativizeToCwd(args.path, cwd)
				: (zh ? "粘贴文献列表" : "Pasted references");

			const summaryNode = state === "error" && outputText
				? h("span", { className: "drc-summary drc-errorSummary" }, outputText.split("\n")[0])
				: meta
					? h("span", { className: "drc-summary" },
						h("span", null, `${meta.checked}/${meta.total}`),
						h("span", { className: "drc-pill drc-pill-found" }, `${zh ? "核实" : "OK"} ${meta.summary.found}`),
						meta.summary.partial > 0 && h("span", { className: "drc-pill drc-pill-partial" }, `${zh ? "存疑" : "Check"} ${meta.summary.partial}`),
						meta.summary.not_found > 0 && h("span", { className: "drc-pill drc-pill-not_found" }, `${zh ? "未查到" : "Miss"} ${meta.summary.not_found}`),
						meta.highlights.retracted > 0 && h("span", { className: "drc-pill drc-pill-alert" }, `${zh ? "撤稿" : "Retracted"} ${meta.highlights.retracted}`),
						meta.highlights.idIssues > 0 && h("span", { className: "drc-pill drc-pill-alert" }, `${zh ? "标识异常" : "ID"} ${meta.highlights.idIssues}`)
					)
					: h("span", { className: "drc-summary" }, argTarget);

			const expandable = Boolean(meta) || outputText !== null;
			const SearchIcon = primitives.IconSearchOutline16 || primitives.IconBrowseOutline16 || primitives.IconSearchOutlineRegular || primitives.IconBrowseOutlineRegular;
			const InspectIcon = primitives.IconInspectOutline12 || primitives.IconInspectOutlineRegular;
			const icon = state === "error"
				? h(primitives.StateDot, { state: "error" })
				: state === "stopped"
					? h(primitives.StateDot, { state: "warning" })
					: SearchIcon
						? h(SearchIcon, { size: 14 })
						: null;

			return h("div", { className: "drc-root", "data-tool": toolName, "data-state": state },
				h(primitives.DisclosureRow, {
					rowClassName: "drc-row",
					leadingClassName: "drc-leading",
					titleClassName: "drc-title",
					chevronClassName: "drc-chevron",
					icon,
					title,
					open: expanded && expandable,
					expandable,
					expandOnRowClick: true,
					keepContentWhenOpen: true,
					onToggle: () => setExpanded((v) => !v),
					collapsedContent: h(react.Fragment, null,
						h("span", { className: "drc-sep", "aria-hidden": true }),
						summaryNode
					),
				},
				h("div", { className: "drc-bodyWrap" },
					meta && h(ReferenceCheckerPanel, { meta, cwd, openFile, zh }),
					!meta && outputText !== null && h("div", { className: "drc-ioCard", "data-error": state === "error" ? "true" : void 0 }, outputText),
					inspect !== void 0 && h("button", { type: "button", className: "drc-inspectButton", onClick: inspect },
						InspectIcon ? h(InspectIcon, {}) : null,
						"Inspect"
					)
				))
			);
		}

		//#region apply
		const inject = ["slots"];
		function apply(ctx) {
			ctx.slots.inject("tool.call.toolview", () => ctx.slots.register({
				name: "tool.call.toolview",
				key: "reference_checker",
				locale: "conversation",
				priority: -1,
			}, ReferenceCheckerRow));

			try {
				ctx.inject(["locale"], (scope) => {
					const face = scope && scope.locale;
					localeStore.adopt(face);
					const host = scope && typeof scope.effect === "function" ? scope : ctx;
					if (typeof host.effect === "function") {
						host.effect(() => () => {
							if (localeStore.face === face) localeStore.adopt(null);
						}, "reference-checker: locale face");
					}
				});
			} catch {
				// No locale service on this host: the t()/navigator fallback stays in charge.
			}
		}
		//#endregion

		exports.apply = apply;
		exports.inject = inject;
		exports.ReferenceCheckerRow = ReferenceCheckerRow;
		return module.exports;
	},
});
