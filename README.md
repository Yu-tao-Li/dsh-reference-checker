[English](README.en.md)

# dsh-reference-checker（参考文献真实性检查器）

[![CI](https://github.com/Yu-tao-Li/dsh-reference-checker/actions/workflows/ci.yml/badge.svg)](https://github.com/Yu-tao-Li/dsh-reference-checker/actions/workflows/ci.yml)
[![license](https://img.shields.io/badge/license-MIT-green)](LICENSE)
[![version](https://img.shields.io/github/v/release/Yu-tao-Li/dsh-reference-checker?label=version)](https://github.com/Yu-tao-Li/dsh-reference-checker/releases)
![runtime](https://img.shields.io/badge/runtime-Node%20%3E%3D22-6EA632)
[![stars](https://img.shields.io/github/stars/Yu-tao-Li/dsh-reference-checker?style=social)](https://github.com/Yu-tao-Li/dsh-reference-checker)

[![Awesome DSH Plugin](https://awesome-dsh-plugin.com/badge.svg)](https://awesome-dsh-plugin.com)

您的 [**Star ⭐ ↗**](https://github.com/Yu-tao-Li/dsh-reference-checker) 是我更新的动力，如有需求和问题，欢迎去 [**提 Issue ↗**](https://github.com/Yu-tao-Li/dsh-reference-checker/issues/new)，**您来许愿，我来实现！**

**给 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 装上参考文献真实性检查能力**——一个模型工具 `reference_checker`，把一篇论文（`.pdf` / `.docx` / `.bib` / `.tex` / `.txt` / `.md`）或一段粘贴的文献列表逐条对照 **Crossref / OpenAlex / DataCite / arXiv / PubMed** 五个公开书目索引核对：逐条判定 `found` / `partial` / `not_found` / `error`，给出**字段级差异**（年份 / 作者 / 刊名 / 卷期页 / DOI）、**撤稿与标识符错配警示**，并**按输入样式**（APA、GB/T 7714、IEEE、Vancouver、MLA、Chicago、Harvard、ACS + BibTeX）生成可直接替换回论文的**更正版引用**。

v1.3.0 起附带 **DSH Web / Desktop 前端交互卡片**（状态筛选、全文搜索、分页加载更多、单条与批量复制、深浅色主题、中英双语实时切换）；老会话或没有卡片的环境**无损回退**为文本报告。唯一运行时依赖仍是 `pdf-parse`（提取 PDF 文本层）。

| ① 工具卡片 · 浅色（真实 Chromium 渲染，含字段级 diff、撤稿与 DOI 错配警示、更正版复制） |
|---|
| ![浅色工具卡片](assets/card-light.png) |

| ② 工具卡片 · 深色 |
|---|
| ![深色工具卡片](assets/card-dark.png) |

| ③ 文本报告（CLI / 无卡片环境的回退样式） |
|---|
| ![示例报告](assets/screenshot-1.png) |

## 特性

- **五个公开数据源，两阶段核对**——Stage 1 标识符直查（DOI 走 Crossref + OpenAlex，Crossref 404 时追加 Agency + DataCite 判定注册机构；另有 arXiv ID 与 PMID 直查），Stage 2 模糊检索（Crossref / OpenAlex / arXiv，arXiv 仅对英文题名查询）。每条引用 4 并发，各数据源状态（`ok` / `error` / 候选数）全部如实上报。
- **假 DOI 与张冠李戴检出**——所查标识返回了别的文献、引文作者年份与真实记录冲突、或实际指向另一篇论文时，报 `doi_mismatch` / `arxiv_mismatch` / `pmid_mismatch`；Crossref 与 DataCite **双 404** 才判 `doi_not_found`（确认不存在），部分源失败则只报 `doi_unverified`（未核实），绝不把网络故障说成造假。
- **撤稿 / 更正 / 关注声明 / 恢复**——区分「该文献已被撤稿」与「命中的记录本身是一条撤稿通知」，并识别关注声明、勘误与正式恢复（有恢复记录就不标撤稿）。
- **字段级 diff**——年份、第一作者、作者顺序、合著者、刊名、卷、期、页码、DOI / arXiv / PMID 逐字段对比「引文输入 vs 权威记录」；预印本与正式版跨版命中只提示 `preprint_published_match`，不混拼两版卷期页。
- **中英双语匹配**——标题相似度对中文使用重叠双字组分词（差一个字不再归零），作者身份四态（首作者匹配 / 仅合著者 / 不匹配 / 跨文字体系未知），跨文字体系不伪造硬性不匹配。
- **8 种引用样式 + BibTeX 自动识别**——逐行启发式识别 GB/T 7714（`[J]`/`[M]`/`[D]`）、IEEE（`[n]` + 引号题名）、APA、Harvard、Chicago、Vancouver、MLA、ACS；**更正版引用按该条输入样式生成**，编号沿用引文原编号。撤稿、撤稿通知、标识符错配或候选歧义时**主动抑制更正版**，不给不可靠的替换文本。
- **直接查论文文件**——`.pdf` 提取文本层并自动定位 References 章节；`.docx` 零依赖安全提取（严格 ZIP 中央目录校验 + 命名空间感知 XML 扫描，正文 References 章节优先、尾注兜底）；`.bib` 有界括号深度解析（支持 `@string` 宏与 `#` 拼接）；`.tex` 取 `thebibliography` 块或 `\bibliography{...}` / `\addbibresource{...}` 指向的 `.bib`（上限 16 个，越界路径与符号链接逃逸一律拒绝）；其他文本 BOM 优先、fatal UTF-8、GBK 兜底。
- **规模与体积可控**——默认检查前 50 条（硬上限 200），超限截断并标记 `truncated`；文件 ≤ 30 MB、粘贴文本 ≤ 50 万字符、PDF ≤ 300 页；卡片元数据超预算时保留所有问题条目详情、压缩其余条目并标注 `partial` / `omitted`。
- **前端交互卡片**——工具行内展开：状态筛选（全部 / 仅问题 / 已核实 / 存疑 / 未查到 / 失败）、全文搜索（题名 / 作者 / 刊名 / DOI / 差异 / 警示）、200 条列表首屏 50 条 + 「加载更多」、单条复制与「复制全部更正版」（BibTeX 空行分隔、**不做合成编号**）、点击文件名打开原文件；无 `meta` 或未知版本时自动回退文本展示。

## 安装与验证

npm 包：[dsh-reference-checker](https://www.npmjs.com/package/dsh-reference-checker)。
预构建包见 [GitHub Releases](https://github.com/Yu-tao-Li/dsh-reference-checker/releases)。

```sh
# 从 GitHub（--profile 指定装进哪个 profile）
dsh plugin --profile web add github:Yu-tao-Li/dsh-reference-checker
```

重启 `dsh web`（或重启 dsh 进程），`reference_checker` 在所有会话可用。

> bundle 按包名自解析（`cordis.patch.yml` 只有一行挂载），任何 profile / `$DSH_HOME` 都能装，无硬编码路径。

验证：

1. 在任意会话里说「检查这份论文的参考文献是否真实」并给出 `.pdf` / `.docx` / `.bib` / `.tex` 文件，或直接粘贴文献列表。
2. DSH Web / Desktop 中工具行会渲染为**参考文献核对**卡片（可筛选、搜索、复制更正版）；CLI 或旧会话看到的是同一份数据的文本报告。
3. 想确认卡片已加载，可在浏览器控制台检查是否存在 `style[data-plugin-css="dsh-reference-checker/refcheck-row.css"]`。

## 用法

工具参数：

| 参数 | 说明 |
|---|---|
| `path` | 文件路径：`.pdf` / `.docx` / `.bib` / `.tex` / `.txt` / `.md` / 其他文本；相对路径相对会话工作区解析 |
| `references` | 粘贴文本：一行一条引用（任意常见样式），或整段 BibTeX |
| `maxRefs` | 检查上限（默认 50，硬上限 200） |

判定图例：

| 状态 | 含义 |
|---|---|
| ✅ `found` | 命中可信真实记录：分层裁决 tier ≥ 3、标题重合 ≥ 0.75、总分 ≥ 0.80、年份差 < 3，且**无任何字段级差异、无阻断警示** |
| ⚠️ `partial` | 存在可信真实记录但细节有出入（字段差异 / 撤稿 / 标识符错配 / 候选歧义），需人工核对 |
| ❌ `not_found` | 五个源都没有接近记录，或所查 DOI 经 Crossref + DataCite 双 404 确认不存在——**不等于造假**（未收录的出版物同样查不到） |
| ⛔ `error` | 该条全部数据源失败，或 BibTeX 条目缺少可核对字段（附错误原因） |

每条结果附 `best`（最接近的真实记录：标题 / 年份 / 作者 / 出处 / 卷期页 / DOI 或链接）、`mismatches[]`（字段级差异）、`warnings[]`（撤稿、标识符错配、候选歧义等）、`sources[]`（各数据源状态），以及 `corrected`（按输入样式的更正版引用，受抑制规则约束）。

## 工作原理

```
reference_checker（模型工具，宿主进程内，10 分钟超时）
   │
   ├─ 提取  .pdf  → pdf-parse 文本层 + References 章节定位（≤300 页）
   │        .docx → 零依赖 ZIP/XML 安全提取（正文 References 章节 → 尾注兜底）
   │        .bib  → 有界括号深度解析      .tex → thebibliography / \bibliography（≤16 个 .bib）
   │        文本  → References / Bibliography / 参考文献 章节，否则整段按行
   │
   ├─ Stage 1  标识符直查：DOI（Crossref + OpenAlex；Crossref 404 时追加 Agency + DataCite）
   │                          arXiv ID、PMID
   ├─ Stage 2  模糊检索：Crossref / OpenAlex / arXiv（英文题名）
   │
   ├─ 打分   0.72 × 标题 token 重合 + 0.16 × 年份 + 0.12 × 第一作者
   │         分层裁决 tier 4 / 3 / 2.5 / 2 / 1 / 0 → found / partial / not_found
   │         字段级 diff + 撤稿 / 更正 / 关注声明 / 恢复 + 标识符错配 + 候选歧义
   │
   └─ 输出   状态 + 最近真实记录 + 差异 + 警示 + 按输入样式的更正版引用
             （JSON + 文本报告 + presentationMeta → 前端卡片）
```

设计细节（标题抽取启发式、打分公式、踩坑记录）见 [docs/dev-notes.md](docs/dev-notes.md)。

## 安全与限制

- **`not_found` ≠ 造假**——未被这五个公开索引收录的出版物（老期刊、内部报告、学位论文、部分中文期刊）同样查不到。报告对每条都附最接近的真实记录（含 DOI / 链接），请人工点开核对后再下结论。
- **扫描件 PDF**（无可提取文本层）会被明确拒绝，提示提供文本版 PDF 或直接粘贴参考文献。
- **公共 API 礼仪**——按源限流（最小起跑间隔 + 并发上限 + 共享冷却），单次尝试 15s、总截止 30s，默认单次 50 条；请节制批量使用，不要循环反复跑。可用 `DSH_REFCHECK_MAILTO` / `CROSSREF_MAILTO` 进入 Crossref 礼貌池，`OPENALEX_API_KEY` 提升 OpenAlex 配额。
- **只读 + 网络白名单**——插件只读取你给的文件，不写任何文件；网络访问仅限 `api.crossref.org`、`api.openalex.org`、`api.datacite.org`、`export.arxiv.org`、`eutils.ncbi.nlm.nih.gov`，仅 HTTPS、最多 3 跳同源重定向、响应体 ≤ 4 MB。
- **卡片安全**——外部字符串一律纯文本渲染（绝不使用 `dangerouslySetInnerHTML`）；外链仅允许 `http:` / `https:` 且固定 `rel="noopener noreferrer" target="_blank"`，`javascript:` / `data:` 链接直接丢弃。
- Node ≥ 22，跨平台，无原生依赖。

## 开发

```
lib/host.mjs                     工具注册与编排（参数校验、并发、输出装配）
lib/extract.mjs                  PDF / DOCX / BibTeX / TeX / 文本提取与章节定位
lib/transport.mjs                HTTPS 白名单、限流、重试、缓存、in-flight 去重
lib/sources.mjs                  五大公开源适配与严格响应形状校验
lib/verify.mjs                   打分、分层裁决、字段级 diff、撤稿与标识符错配
lib/format.mjs                   引用样式模板、文本报告、presentationMeta 预算
lib/client-core.mjs              卡片纯展示模型（Node 可直接单测）
src/client-src.js                卡片组件源码
lib/client.js                    预构建浏览器包（由 scripts/build-client.mjs 生成）
scripts/build-client.mjs         零依赖打包 + --check 同步校验
test/browser-fixture.jsx         宿主服务 / 行 chrome 确定性夹具
test/browser-regression.mjs      真实 Chromium 回归（加载已提交的 lib/client.js）
test/*.test.mjs                  单元测试
test-regression.mjs              离线：schema、分条 / 题名、模拟检索回归断言
test-smoke.mjs                   离线：最小 PDF 生成 → 文本提取 → 各来源解析
test-e2e.mjs                     在线：混合格式真实核对 + 样式 / 更正版回归断言
docs/dev-notes.md                设计原理、打分公式、踩坑记录、版本历史
```

```sh
npm install               # 拉 pdf-parse 与测试用 devDependencies
npm run build             # 重新生成 lib/client.js
npm run check             # 校验 lib/client.js 与源码同步（CI 必跑）
npm test                  # 离线单测 + 回归 + 冒烟
npm run test:browser      # 真实 Chromium 回归；加 -- --screenshots assets 顺便刷新卡片截图
node test-e2e.mjs         # 在线（需要能访问五个数据源）
```

CI（`.github/workflows/ci.yml`）在每次 push / PR 时于 Linux / Windows、Node 22 / 24 跑 `npm run check` + `npm test` + `npm pack --dry-run`，并有独立 job 在真实 headless Chromium 上跑 `npm run test:browser`；在线 e2e 仅本地运行。

## v1.3.0 变更

五大公开源、标识符直查与假 DOI 错配、撤稿检测、字段级 diff、中英双语匹配、`.docx` 支持、DSH 前端交互卡片与 CLI 无损回退，以及传输层加固（白名单、限流、缓存、严格响应校验）。完整清单见 [CHANGELOG.md](CHANGELOG.md)。

## 许可

MIT，见 [LICENSE](LICENSE)。唯一运行时依赖 `pdf-parse`（MIT）的来源与版本声明见 [THIRD_PARTY.md](THIRD_PARTY.md)。
