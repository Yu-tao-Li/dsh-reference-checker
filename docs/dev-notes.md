# 设计原理与工程备忘（dev notes）

本文档记录 `dsh-reference-checker`（v1.3.0）的模块架构、安全边界、验证规则、前端视图契约与踩坑记录。修改检索、判定、解析或客户端卡片逻辑前请先阅读。

## 1. 模块架构（无环 DAG）

包入口仍为 `lib/host.mjs`（重导出全部 v1.1.1 公开 helpers），内部按职责拆分为无环依赖图：

```
lib/transport.mjs (leaf: HTTPS 白名单、同源重定向、并发/限流、LRU 缓存、in-flight 去重)
   ▲              ▲
lib/sources.mjs  lib/format.mjs (样式识别、更正版模板、安全 Markdown、presentationMeta 预算)
   ▲              ▲
   │          lib/extract.mjs (单句柄有界读、PDF/DOCX/BibTeX/TeX 提取、章节定位、标识符解析)
   │              ▲
   └────► lib/verify.mjs (双阶段核对、中英双语匹配、分层身份裁决、撤稿与字段级 diff)
                  ▲
              lib/host.mjs (Cordis 插件入口、RESULT_SCHEMA、output.render + presentationMeta)

前端（渐进增强，零生产依赖）：
lib/client-core.mjs + src/client-src.js ─(scripts/build-client.mjs)─► lib/client.js
```

## 2. 输入提取与安全边界（`lib/extract.mjs`）

| 输入 | 路径 | 安全与边界控制 |
|---|---|---|
| `.pdf` | 懒加载 `pdf-parse` → 先 `getInfo()` 查页数 → `getText()` | 页数上限 `MAX_PDF_PAGES = 300`；`aborted` 提升到 `try` 外并覆盖 `getInfo`/`getText`，`finally` 清理不掩盖原错误；跨页分页符 `-- N of M --` 及两侧伪空行在合并行前清除 |
| `.docx` | 零依赖 `node:zlib` 严格 ZIP 中央目录解析 → 命名空间感知 XML 扫描 | 校验 EOCD/CD/LH 标志、方法（仅 0/8）、名称一致性与 CRC32；拒绝 ZIP64、分卷、加密、重复条目、目录遍历、压缩比 >100 或解压超限；拒绝 XML `<!DOCTYPE`/`<!ENTITY`；跳过注释、`<w:del>` 修订删除和 `<w:instrText>` 域代码；正文优先，尾注仅作独立备选不混并 |
| `.bib` | 有界深度括号扫描（`MAX_BIB_DEPTH = 32`） | 支持 `@string` 宏与 `#` 拼接、连字符字段名、LaTeX 重音转义（先外层 `{...}` 分组防拆散花括号）；`firstAuthorFrom` 正确区分 `Family, Given` 与 `Given Family` 并保留姓氏粒子 |
| `.tex` | 剥离未转义 `%` 注释 → `thebibliography` 或多 `\bibliography` / `\addbibresource` 合并 | 所有派生 `.bib` 路径经 `realpathSync` 约束在 `.tex` canonical 目录根内，拒绝绝对路径、盘符、UNC、ADS 与符号链接逃逸；报告缺失与重复 key |
| 纯文本 | 单句柄 `openSync` + `fstatSync` 有界读取（≤30 MB / ≤500k 字符） | BOM 优先（UTF-8 / UTF-16LE / UTF-16BE），无 BOM 先 `TextDecoder('utf-8', { fatal: true })`，仅失败时回退 GBK；拒绝长正文无 References 章节时把正文送给第三方 API |

**章节定位**：`findReferencesSection` 从末尾向前扫全文档（支持超 400 行附录），支持带编号/罗马数字/Markdown `#` 的英文与中文标题；中英文下一节终止正则分列定界（避免 JS `\b` 对中文失效）。

**出版年与标识符提取**：
- `extractPublicationYear` 优先取括号出版年 `(Year)`、卷期前年份和行尾出版年，避免标题中的年份覆盖出版年；
- `extractIdentifiers` 提取并规范化 `doi`、`arxivId`（新旧格式含版本后缀）、`pmid`；
- 保留 `rawLine` 与原编号 `origNumber`，确保 IEEE 样式检测和编号输出不丢失原信息。

## 3. 安全传输、限流与缓存（`lib/transport.mjs`）

- **严格 HTTPS 与同源重定向**：仅允许白名单主机（`api.crossref.org`、`api.openalex.org`、`api.datacite.org`、`export.arxiv.org`、`eutils.ncbi.nlm.nih.gov`）；重定向必须停留在**同一精确 HTTPS origin**（拒绝凭据、非 443 端口、跨源、协议降级），防止 `OPENALEX_API_KEY` 随跳泄漏；每跳旧流立即 `destroy()`，单次响应体硬上限 4 MB。
- **取消与超时**：timeout 或 `AbortSignal` 立即 `destroy()` 活动请求与响应；预取消绝不发起下一跳。
- **按源并发槽与冷却**：每个源拥有独立的可释放并发槽（`maxConcurrency`）与最小发起间隔（`Crossref` 1000ms/并发 1、`Crossref-DOI` 200ms/并发 1、`arXiv` 3100ms/并发 1 严守 TOU、`OpenAlex` 250ms/并发 2、`DataCite`/`PubMed` 350ms/并发 2）；`penalize` 记录完整 `Retry-After` 冷却，等待醒来后循环重查冷却，避免并发击穿。
- **内存 LRU 与共享 in-flight 去重**：最多缓存 1000 条（不落盘、不含凭据或文档原文）；并发同键请求合并为同一 in-flight 请求，单个等待者取消仅退出自己，最后一个等待者退出才中止底层 I/O；429/超时/协议错不缓存。

## 4. 数据源适配与严格校验（`lib/sources.mjs`）

- 所有适配器均严格校验返回形状（Crossref 校验 `status === 'ok'` 与 `message-type`，绝不把 `container-title` 回退为 `title`；OpenAlex 校验 `results`/`id` 并修复 `w.biblio.{volume,issue,first_page,last_page}` 与 `is_retracted`；DataCite 校验 `data.attributes`；arXiv 校验完整 `<feed>...</feed>`、排除 HTML 及 Atom 错误 entry；PubMed 将 `"Smith JA"` 解析为结构化 `{ family, given }`）。
- **版本分离**：arXiv 记录始终保留预印本身份与 `10.48550/arXiv.<base>` DOI，将 `arxiv:doi` / `arxiv:journal_ref` 记入独立 `relations`，绝不与正式版卷期页混拼。
- **方向校验的撤稿与更新通知**：Crossref 中 `update-to` 位于通知记录上（指向原论文，标 `isNotice`），而原论文上的 `relation['is-retracted-by']` / `updated-by` 指向撤稿/关注/更正/恢复记录；`reinstated` 与 `retracted` 显式区分。
- **可选环境变量**：`DSH_REFCHECK_MAILTO` / `CROSSREF_MAILTO`（加入 Crossref Polite Pool User-Agent）、`OPENALEX_API_KEY`（提升 OpenAlex 每日免费配额，缓存键自动剥离密钥）。
- **未默认启用的源（实测依据）**：DBLP 实测返回 202 反机器人挑战页（不绕过、不启用）；Semantic Scholar 匿名共享配额实测直接 429；Europe PMC 实测超时。

## 5. 双阶段核对、双语匹配与分层裁决（`lib/verify.mjs`）

1. **Stage 1（标识符直查）**：若引文带 DOI / arXiv ID / PMID，优先直查；必须先校验返回记录的标识符与所查标识一致，再与引文标题/作者/年份交叉比对。
   - 一致且可靠（含无题名仅 DOI 的 `@misc{x, doi={...}}` 条目）→ 强确认（Tier 4）；
   - DOI 指向另一篇论文 → 发出 `doi_mismatch` 警告并继续 Stage 2 按标题找真实论文；
   - Crossref 404 时自动查 Crossref Agency + DataCite，仅双源确认 404 才标 `doi_not_found`，部分源超时/限流则标 `doi_unverified`。
2. **Stage 2（多源模糊检索）**：Crossref 取消硬 `±1` 年过滤窗（确保年份错 2–5 年也能召回）；OpenAlex 与（仅含足够拉丁词标题的）arXiv 并发补全。
3. **双语分词与标题相似度**：`NFKC` + 去音调 + 拉丁/数字词（保留题名内年份/编号）+ **CJK 重叠双字组**（解决中文无空格差一字归零问题）；有干净题名时采用 `0.5 * jaccard + 0.5 * dice` 对称度量；无干净题名时以候选题名为分母并对 ≤2 token 极短题名惩罚。
4. **分层身份裁决与字段级审计**：
   - 区分第一作者与合著者（不再把前 6 人拼串乱匹配）；跨文字体系（中文 vs 纯拉丁）无法核实时记 `unknown`；
   - 按身份与硬冲突分 Tier 4 → 3 → 2.5 → 2 → 1 → 0 排序，杜绝高分错作者盖过真论文；
   - `compareFields` 审计 `year`、`first_author`、`authors`（合著者篡改）、`venue`（别名/缩写表 + 严控短名重合防 Structural Engineering/Dynamics 混淆）、`volume`、`issue`、`pages`（支持跨十/百/千位缩写进位，如 `5998-08` → `5998-6008`）；预印本与正式版跨版匹配单标 `preprint_published_match`；
   - 撤稿、撤稿通知、标识错指、字段实质差异或强候选歧义均降为 `partial`；撤稿/撤稿通知/标识错指/强候选歧义/作者冲突**一律抑制 `corrected`**。

## 6. 客户端工具卡片与 `presentationMeta` 契约

- `lib/host.mjs` 通过 DSH 原生 `output.presentationMeta(args, value)` 输出轻量结构化展示元数据（`plugin: "dsh-reference-checker"`, `version: 1`，字段长度与总字节受 `META_LIMITS` 约束，超 120 条或 180 KB 时保留问题条目详情并压缩其余条目，附 `partial: true, omitted: K`）。
- 浏览器侧 `lib/client.js` 通过 `dsh.client` 注册 `tool.call.toolview`（`key: "reference_checker"`），纯文本渲染所有外部数据、双校验外链协议，旧会话或无 `meta` 环境自动无损回退文本报告。

## 7. 版本历史

| 版本 | 变更 |
|---|---|
| 1.3.0 | 模块化拆分（extract/transport/sources/verify/format/host）；修复 PDF `aborted` 作用域崩溃、BibTeX `Family, Given` 姓氏提取、OpenAlex `biblio.*` 路径、Crossref JATS 二次编码标签清洗、中文双字组匹配、跨页分页符、LaTeX 重音分组与截断报告计数；新增 `.docx` 零依赖安全提取、DOI/arXiv/PMID 直查与错配/404 区分、DataCite & PubMed 适配、撤稿/更正/关注/恢复检测、字段级 diff 与分层身份裁决、安全同源重定向/按源限流/LRU 缓存；新增渐进增强 DSH Web/Desktop 前端可视化核对卡片与浏览器回归测试（版本号跳过历史已删除的 `v1.2.0` 远程标签，直接使用干净的 `v1.3.0`） |
| 1.1.1 | 修复 issue #1：object JSON Schema、Vancouver 逗号式分条与题名剥作者块、离线/在线断言与四矩阵 CI |
| 1.1.0 | 包/仓库/工具全名统一为 `dsh-reference-checker` / `reference_checker` |
| 1.0.2 | `splitName` 多词名修正、IEEE 模板逗号修正 |
| 1.0.0 | 首版：PDF/bib/tex/text 提取 + Crossref/OpenAlex/arXiv 核对 + 8 样式更正版 |
