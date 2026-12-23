# Changelog

本文件记录 `dsh-reference-checker` 的版本变更。中文为主，每版附英文摘要；版本号遵循语义化版本。

This file records the version history of `dsh-reference-checker`. Chinese first, with an English summary per release; versions follow Semantic Versioning.

## 1.3.1 — 2026-12-23

修复 1.3.0 在识别不完整的 IEEE 参考文献时可能长时间阻塞进程的问题。建议使用 1.3.0 的用户升级至 1.3.1。

Fixed a denial of service in IEEE citation detection. Users of 1.3.0 should upgrade to 1.3.1.

## 1.3.0 — 2026-12-10

> 版本号从 1.1.1 直接升至 1.3.0，以避开仓库历史上已删除 Release 但保留远端标签的 `v1.2.0`。

### 新增 / Added

- **五个公开数据源、两阶段核对**：Stage 1 标识符直查（DOI 走 Crossref + OpenAlex，Crossref 404 时追加 Crossref Agency + DataCite；另有 arXiv ID 与 PMID 直查），Stage 2 模糊检索（Crossref / OpenAlex / arXiv，arXiv 仅对英文题名查询）。每条引用 4 并发，各源状态（`ok` / `error` / 候选数）如实上报。
- **假 DOI 与张冠李戴检出**：所查标识返回别的文献、与引文作者年份冲突或实际指向另一篇论文时报 `doi_mismatch` / `arxiv_mismatch` / `pmid_mismatch`；仅 Crossref + DataCite **双 404** 才判 `doi_not_found`（确认不存在），部分源失败只报 `doi_unverified`，绝不把网络故障说成造假。
- **撤稿 / 更正 / 关注声明 / 恢复检测**：区分「该文献已被撤稿」与「命中的记录本身是一条撤稿通知」，识别关注声明、勘误与正式恢复（有恢复记录即清除撤稿标记）。
- **字段级 diff**：年份、第一作者、作者顺序、合著者、刊名、卷、期、页码、DOI / arXiv / PMID 逐字段对比「引文输入 vs 权威记录」；预印本与正式版跨版命中只提示 `preprint_published_match`，不混拼两版卷期页。
- **中英双语匹配**：标题相似度对中文使用重叠双字组分词（差一个字不再归零）；作者身份四态（首作者匹配 / 仅合著者 / 不匹配 / 跨文字体系未知），跨文字体系不伪造硬性不匹配。
- **分层身份裁决**：Tier 4 / 3 / 2.5 / 2 / 1 / 0，杜绝高分错作者记录盖过真论文。
- **`.docx` 零依赖安全提取**：严格 ZIP 中央目录校验 + 命名空间感知 XML 扫描，正文 References 章节优先、尾注兜底。
- **引用样式补全**：新增 Chicago / Harvard / ACS 自动识别（连同原有 APA、GB/T 7714、IEEE、Vancouver、MLA、BibTeX）；更正版按该条输入样式生成并沿用原编号，撤稿 / 撤稿通知 / 标识错配 / 候选歧义时主动抑制更正版。
- **`presentationMeta` 结构化展示元数据**：`plugin: "dsh-reference-checker"`、`version: 1`，受 `META_LIMITS`（单条 240 字符 / 更正版 1200 字符 / 详细条目 120 条 / 总字节 180 KB）约束，超预算时保留所有问题条目详情、压缩其余条目并标注 `partial` / `omitted` / `compacted`。
- **DSH Web / Desktop 前端交互卡片**：`lib/client-core.mjs`（纯展示模型）+ `src/client-src.js`（组件源码）经 `scripts/build-client.mjs` 零依赖打包为 `lib/client.js`，注册 `tool.call.toolview`（`key: "reference_checker"`）。支持状态筛选、全文搜索、200 条列表分页（每页 50 + 「加载更多」）、单条与批量复制更正版（BibTeX 空行分隔、不做合成编号）、深浅色主题、中英双语实时切换、点击文件名打开原文件；无 `meta` 或未知版本时无损回退文本报告。
- **可选环境变量**：`DSH_REFCHECK_MAILTO` / `CROSSREF_MAILTO`（加入 Crossref 礼貌池）、`OPENALEX_API_KEY`（提升 OpenAlex 配额，缓存键自动剥离密钥）。
- **输出 schema 扩展**：顶层新增 `checked`；逐条新增 `mismatches[]` / `warnings[]`；`best` 新增 `retracted` / `pubType`。

### 变更 / Changed

- **模块化拆分**：单文件 `lib/host.mjs` 拆成无环依赖图 `lib/transport.mjs`（叶）→ `lib/sources.mjs` / `lib/format.mjs` → `lib/extract.mjs` → `lib/verify.mjs` → `lib/host.mjs`；`lib/host.mjs` 仍重导出 v1.1.1 的全部公开 helpers。
- **打分与相似度**：权重由 `0.72 / 0.18 / 0.10` 调整为 `0.72 × 标题 token 重合 + 0.16 × 年份 + 0.12 × 第一作者`；标题相似度改用对称的 `0.5 × jaccard + 0.5 × dice`；Crossref 取消硬 `±1` 年过滤窗（年份错 2–5 年也能召回）。
- **`found` 判定收紧**：需 tier ≥ 3、标题重合 ≥ 0.75、总分 ≥ 0.80、年份差 < 3，且无任何字段级差异与阻断警示。
- **规模与超时**：工具超时 10 分钟（`timeoutMs: 600000`），默认检查前 50 条、硬上限 200 条，超限截断并标记 `truncated`。
- **传输层加固**：5 主机 HTTPS 白名单、仅同源重定向（≤ 3 跳）、响应体 ≤ 4 MB、单次尝试 15 s / 总截止 30 s、按源最小发起间隔与并发上限（Crossref 1000 ms/1、Crossref-DOI 200 ms/1、arXiv 3100 ms/1、OpenAlex 250 ms/2、DataCite 与 PubMed 350 ms/2）、429 `Retry-After` 共享冷却、内存 LRU（1000 条，命中 15 分钟 / 空结果 2 分钟 / 撤稿 5 分钟）、in-flight 去重。
- **提取层边界**：文件 ≤ 30 MB、文本 ≤ 50 万字符、单条 ≤ 2000 字符、PDF ≤ 300 页、DOCX ≤ 2000 条目 / XML ≤ 20 MB / 总解压 ≤ 40 MB / 压缩比 ≤ 100、BibTeX 括号深度 ≤ 32、`.tex` 派生 `.bib` ≤ 16 个且路径约束在 `.tex` 目录内。

### 修复 / Fixed

- PDF `aborted` 作用域崩溃（`aborted` 提升到 `try` 外并覆盖 `getInfo` / `getText`）。
- BibTeX `Family, Given` 姓氏提取（区分 `Given Family`，保留姓氏粒子）。
- OpenAlex `w.biblio.{volume,issue,first_page,last_page}` 路径与 `is_retracted` 读取。
- 中文题名差一字相似度归零。
- 跨页分页符 `-- N of M --` 及两侧伪空行污染分条。
- LaTeX 重音转义被拆散花括号（先按外层 `{...}` 分组）。
- 截断报告计数不准。
- Crossref 二次 XML 编码 JATS 内联标签（如 `&amp;lt;bold&amp;gt;2.0&amp;lt;/bold&amp;gt;`）污染题名与更正版（有界解码并仅剥离已识别 JATS 标签，保留数学不等号）。
- `presentationMeta` 过长文件路径不再在 300 字符处截断破坏点击打开（≤ 1024 字符完整保留 `path`，超长提供不可点击 `displayPath`）。
- 中文浏览器环境下宿主无 locale service 且显式给出英文翻译时，卡片不再被 `navigator.language` 覆盖回中文。

### 安全 / Security

- 网络仅限 `api.crossref.org`、`api.openalex.org`、`api.datacite.org`、`export.arxiv.org`、`eutils.ncbi.nlm.nih.gov`，仅 HTTPS，重定向必须停留在同一精确 origin（防止 `OPENALEX_API_KEY` 随跳泄漏）。
- DOCX 解析拒绝 ZIP64、分卷、加密、重复条目、目录遍历与压缩炸弹；拒绝 XML `<!DOCTYPE` / `<!ENTITY`。
- `.tex` 派生路径拒绝绝对路径、盘符、UNC、ADS 与符号链接逃逸。
- 卡片对外部字符串一律纯文本渲染（从不使用 `dangerouslySetInnerHTML`）；外链仅允许 `http:` / `https:` 且固定 `rel="noopener noreferrer" target="_blank"`，`javascript:` / `data:` 链接直接丢弃。
- 插件只读取用户给的文件，不写任何文件。

### 文档与测试 / Docs & tests

- `README.md` / `README.en.md` 重写：五源两阶段、字段级 diff、撤稿与标识错配、更正版引用、前端卡片与 CLI 无损回退；附真实 Chromium 渲染的 `assets/card-light.png`、`assets/card-dark.png` 与文本报告截图。
- `docs/dev-notes.md` 更新为 v1.3.0 模块架构、验证规则、前端契约与踩坑记录。
- 新增单元测试 `test/*.test.mjs`、真实 Chromium 浏览器回归 `test/browser-regression.mjs`（含 `test/browser-fixture.jsx` 确定性夹具）与 `scripts/build-client.mjs --check` 漂移守卫；CI 增加 Linux / Windows × Node 22 / 24 矩阵与 headless Chromium job。

**English summary** — v1.3.0 grows from three to five public sources (adds DataCite and PubMed) with two-stage verification (identifier lookup then fuzzy search), detects fake / misattributed DOIs, arXiv IDs and PMIDs, detects retractions, corrections, expressions of concern and reinstatements, reports field-level diffs, matches Chinese and English titles bilingually, reads `.docx` with a zero-dependency hardened parser, splits the single-file implementation into an acyclic module graph, hardens transport (host allowlist, same-origin redirects, per-source rate limits, LRU cache, in-flight dedupe), emits `presentationMeta`, and ships an interactive DSH Web / Desktop tool card with a lossless text fallback.

## 1.1.1 — 2026-10-31

- 修复 [issue #1](https://github.com/Yu-tao-Li/dsh-reference-checker/issues/1)：工具入参 JSON Schema 由字符串改为 object；Vancouver 逗号式分条与题名剥作者块。
- 补离线 / 在线断言；CI 改为四矩阵（Linux / Windows × Node 22 / 24）。
- 已发布 [npm 1.1.1](https://www.npmjs.com/package/dsh-reference-checker/v/1.1.1) 与 [GitHub Release v1.1.1](https://github.com/Yu-tao-Li/dsh-reference-checker/releases/tag/v1.1.1)，两者使用同一个 26,396 字节 tarball。

**English summary** — Fixed issue #1 (object JSON Schema for tool arguments, Vancouver entry splitting and title/author separation), added offline and online assertions, and moved CI to a four-way matrix.

## 1.1.0 — 2026-08-18

- 包 / 仓库 / 模型工具全名统一：`dsh-refcheck` → `dsh-reference-checker`，`refcheck_check` → `reference_checker`；标题、描述与 About 加中文。
- 发布 GitHub Release v1.1.0；awesome-dsh-plugin 收录 PR [#1918](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/pull/1918) CI 全绿。

**English summary** — Renamed the package, repository and model tool to their full names (`dsh-reference-checker` / `reference_checker`) and published the v1.1.0 release.

## 1.0.2 — 2026-08-18

- `splitName` 多词名修正（例如 `Aidan N. Gomez`）、IEEE 模板逗号修正。
- 补 package metadata（repository / scripts / engines）、MIT `LICENSE` 与 `THIRD_PARTY.md`、离线冒烟 CI、商城截图脚本与收录条目。

**English summary** — Fixed multi-word given-name splitting and the IEEE template comma; added package metadata, MIT license, third-party provenance, offline smoke CI and marketplace assets.

## 1.0.1 — 2026-08-18（未打标签、未发布）

- 首个实现：PDF / BibTeX / TeX / 文本提取，Crossref / OpenAlex / arXiv 核对，8 种样式更正版，离线冒烟与在线 e2e 套件。

**English summary** — Initial implementation: PDF / BibTeX / TeX / text extraction, Crossref / OpenAlex / arXiv verification, corrected citations in eight styles, plus offline smoke and online e2e suites.

> `docs/dev-notes.md` 把首版记为 1.0.0；仓库首个提交 `fe824bc` 的 `package.json` 已是 1.0.1，且从未存在 `v1.0.0` / `v1.0.1` 标签或 npm 发布。
