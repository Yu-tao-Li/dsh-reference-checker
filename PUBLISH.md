# 发布流程：GitHub + 插件商城（dshmarket）

流程沿用 [dsh-computer-use-win](../dsh-computer-use-win)（同作者）的发布路径，
调研自 [awesome-dsh-plugin](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin)
（插件商城 [dshmarket](https://github.com/dsh-market/dsh-market) 的数据源）及其
`contributing.md`。

## 上架要求（列表仓库 CI 自动检查）

1. `package.json` 声明 `dsh.bundle` manifest（✅ 本仓库已声明）；
2. 仓库**创建满 1 天**且**提交数 ≥ 10**（本仓库初始推送即 11 个提交）；
3. 仓库带 [`dsh-plugin`](https://github.com/topics/dsh-plugin) topic（✅ 已加）；
4. 真实可用代码，非占位仓库（✅ 有 CI + 测试套件）。

上架 = 往 `awesome-dsh-plugin` 仓库的 `data/plugins/<owner>__<repo>.yml`
加一个文件（一插件一文件，永不冲突）+ 重新生成其 README，一起提 PR；
合并后网站/商城自动重建。

## 本仓库的文件齐备度

| 文件 | 作用 |
|---|---|
| `package.json` | `dsh.bundle` + `dsh.client` manifest、`exports["./client"]`、`files` 白名单与元数据 |
| `cordis.patch.yml` | 单行挂载补丁（按包名解析，任何 profile / `$DSH_HOME` 可装） |
| `lib/host.mjs` | 主机侧 Cordis 入口：注册 `reference_checker`、声明严格 JSON Schema 子集、`output.render` 与 `output.presentationMeta` |
| `lib/transport.mjs` / `extract.mjs` / `sources.mjs` / `verify.mjs` / `format.mjs` | 分层后端模块：白名单安全传输与共享冷却、多格式有界提取（含零依赖严格 DOCX）、五源适配、双阶段分层核对与字段级差异审计、9 样式模板与预算化呈现元信息 |
| `src/client-src.js` / `lib/client-core.mjs` / `scripts/build-client.mjs` → `lib/client.js` | DSH Web/Desktop `tool.call.toolview` 交互式核对卡片源码、纯逻辑模块、确定性构建/一致性校验脚本与编译产物 |
| `test/*.test.mjs` / `test-smoke.mjs` / `test-regression.mjs` / `test/browser-regression.mjs` / `test-e2e.mjs` | 分层离线单测、回归套件、真实 Chromium 前端交互回归与在线实网抽检 E2E |
| `LICENSE` / `THIRD_PARTY.md` / `CHANGELOG.md` | MIT 许可、生产/开发依赖来源声明与版本变更记录 |
| `.github/workflows/ci.yml` / `.github/workflows/publish-npm.yml` | Linux/Windows × Node 22/24 四矩阵离线测试 + 无头 Chromium 前端回归，以及 npm OIDC Trusted Publisher 发布工作流 |
| `assets/card-light.png` / `assets/card-dark.png` / `assets/screenshot-1.png` / `screenshots.json` | 浅色/深色真实渲染截图与插件商城清单 |
| `docs/dev-notes.md` | 架构拆分、五源路由、分层打分、前端呈现契约与踩坑记录 |
| `publish/awesome-list-entry.yml` | 收录条目（PR 里直接用，指向固定版本 tarball） |
| `publish/screenshots.json` | 截图清单片段（PR 里合并进列表仓库） |

## 步骤留档

### 1.3.1 版本（2026-12-23）

修复 1.3.0 识别 IEEE 参考文献时可能阻塞进程的问题。影响范围和升级建议见 [GHSA-278g-hmg7-852f](https://github.com/Yu-tao-Li/dsh-reference-checker/security/advisories/GHSA-278g-hmg7-852f)。后续安全报告请使用 [私密报告入口](https://github.com/Yu-tao-Li/dsh-reference-checker/security/advisories/new)。

- [GitHub Release v1.3.1](https://github.com/Yu-tao-Li/dsh-reference-checker/releases/tag/v1.3.1) 对应提交 `4c11ee5567c0f953344af964258b22c9a1952f8d`。[npm 1.3.1](https://www.npmjs.com/package/dsh-reference-checker/v/1.3.1) 由 [OIDC 工作流](https://github.com/Yu-tao-Li/dsh-reference-checker/actions/runs/51412029924) 发布。
- 本地 Node.js 24.15.0 的 95 项离线测试全部通过。[五组 CI](https://github.com/Yu-tao-Li/dsh-reference-checker/actions/runs/51411743746) 覆盖 Linux 和 Windows 的 Node.js 22、24 以及 Chromium 交互回归。
- 从 GitHub Release 与 npm 官方源下载的 `dsh-reference-checker-1.3.1.tgz` 均与本地验证包逐字节一致。包内共 15 个文件，压缩包大小为 90,188 字节，SHA-256 为 `5dc21272aae9a0beacb8fa9604f9401578ce67739fe790bf14d8e72bda8735ec`。

### 1.3.0 版本（2026-12-10）

- **按模块拆分 PR 合入**：[#2](https://github.com/Yu-tao-Li/dsh-reference-checker/pull/2)（传输/提取/格式化/五源适配器）→ [#3](https://github.com/Yu-tao-Li/dsh-reference-checker/pull/3)（双阶段核对与模块化主机入口）→ [#4](https://github.com/Yu-tao-Li/dsh-reference-checker/pull/4)（DSH Web/Desktop 交互工具卡片、真实 Chromium 浏览器回归与五作业 CI）→ [#5](https://github.com/Yu-tao-Li/dsh-reference-checker/pull/5)（双语 README、CHANGELOG、设计文档、npm OIDC 发布工作流与 `1.3.0` 版本配置），每个 PR 均通过全部远程 CI 后正式合并进 `main`。
- **已发布**：[npm 1.3.0](https://www.npmjs.com/package/dsh-reference-checker/v/1.3.0)（`latest`，附 SLSA v1 OIDC Provenance，Sigstore 日志 [4373357890](https://search.sigstore.dev/?logIndex=4373357890)，由 [OIDC 发布工作流 run 49087907496](https://github.com/Yu-tao-Li/dsh-reference-checker/actions/runs/49087907496) 发布）与 [GitHub Release v1.3.0](https://github.com/Yu-tao-Li/dsh-reference-checker/releases/tag/v1.3.0)（正式稳定版，跳过历史已删 Release 但远端残留 git tag 的 `v1.2.0`）。Release 标签 `v1.3.0` 指向 `ebca100fc5a413948456c45a46ce51a754a92e59`；[五组 CI（Linux/Windows × Node 22/24 + 无头 Chromium 浏览器回归）](https://github.com/Yu-tao-Li/dsh-reference-checker/actions/runs/48630813965) 全部通过。
- **双源发布包逐字节校验**：`dsh-reference-checker-1.3.0.tgz` 共 15 个生产文件，大小 `89,980` 字节，SHA-256 `43f61395fe03f8251ed6610da65e2af60e5fe2bffb75a2cd43db8f91220a1d61`；已分别从 GitHub Release 与 npm 官方源回下并与本地打包产物逐字节比对完全一致。
- **本地与真机验证**：
  - `npm run check`（`lib/client.js` 与源码同步，跨平台 LF 归一化）；
  - `npm test`：93/93 离线单测、回归与冒烟全通（Node 24 与 Node 22 均已验证）；
  - `npm run test:browser`：真实 Chromium 11 组交互回归与浅/深色截图全部通过；
  - `npm run test:e2e`：5/5 在线实网抽检全通；
  - 隔离 `DSH_HOME` 真实 `dsh --profile web` 端到端实装验证：安装 `.tgz` 包、逐字节核对 `/plugins/dsh-reference-checker/client.js`（HTTP 200）、运行工具持久化真实 zstd JSONL 会话，并在真实 DSH Web 聊天流中验收 `block.meta` 渲染 `[data-drc-panel]`，零 `pageerror`/`console.error`。
- **npm OIDC Trusted Publisher 已完成绑定**：在 npmjs.com 配置 `Yu-tao-Li/dsh-reference-checker` 的 `.github/workflows/publish-npm.yml`（勾选 `Allow npm publish`），无需长期 `NPM_TOKEN`；后续新版本只需创建 GitHub Release 后手动运行该工作流即可自动校验并发布至 npm。

### 1.1.1 补丁版本（2026-10-31）

- **已发布**：[npm 1.1.1](https://www.npmjs.com/package/dsh-reference-checker/v/1.1.1)（latest）与 [GitHub Release v1.1.1](https://github.com/Yu-tao-Li/dsh-reference-checker/releases/tag/v1.1.1)。Release 标签指向 `e7393554d2581b79c0dad07c1adb07614bda4ba0`；[四组 CI](https://github.com/Yu-tao-Li/dsh-reference-checker/actions/runs/41205089055) 全部通过。两处下载均已逐字节比较，与本地通过安装测试的 26,396 字节 tarball 相同；issue #1 已关闭。
- 修复 [issue #1](https://github.com/Yu-tao-Li/dsh-reference-checker/issues/1) 的工具 schema、Vancouver 分条及题名提取问题。
- 发布前运行 `npm ci`、`npm test`、`npm run test:e2e`，并在独立临时目录安装打包产物，检查 exports、bundle patch、版本与工具 schema。
- 同一个 `dsh-reference-checker-1.1.1.tgz` 用于 npm 发布和 GitHub Release v1.1.1；Release 指向包含修复及测试的提交。
- npm 发布账号使用 `npm whoami` 核实，包名已属于作者；不在文档中记录凭据。
- 本地验证：21 项离线测试通过；在线 9 条引用得到 7 条 found、2 条 not_found，Crossref 有一次 429，其他源成功。DeepSeek v4 Flash 的真实请求接受修复后的 schema；该提供方也接受旧 schema，400 回归由结构断言覆盖。
- `publish/awesome-list-entry.yml` 改用固定版本下载 URL，后续提交商城更新时使用。

### 第 1 步：推 GitHub（✅ 已完成 2026-08-17）

- 仓库：<https://github.com/Yu-tao-Li/dsh-reference-checker>（public，创建时刻
  `2026-08-17T18:04:35Z`；原仓库名 `dsh-refcheck`，2026-08-18 改为全称
  `dsh-reference-checker`，旧 URL 自动重定向）
- topic `dsh-plugin` 已添加
- 创建/推送命令（留档）：

```powershell
gh repo create dsh-refcheck --public --source . --push
gh repo edit Yu-tao-Li/dsh-refcheck --add-topic dsh-plugin
```

### 第 2 步：GitHub Release（✅ 已完成 2026-08-17）

- Release **v1.0.2** 已发布，挂 `dsh-refcheck-1.0.2.tgz`（25227 字节）
- 改名后（2026-08-18）发布 **v1.1.0**，挂 `dsh-reference-checker-1.1.0.tgz`
  （同一改名变更合并发布：包/仓库 `dsh-refcheck` → `dsh-reference-checker`，
  模型工具 `refcheck_check` → `reference_checker`，标题/描述/About 加中文；
  中间曾误发的 v1.2.0 已删除，版本线保持 1.0.2 → 1.1.0）
- 收录条目已加 `tarball:` 字段（见 `publish/awesome-list-entry.yml`），
  商城将优先展示预构建包，安装免 `allowBuilds` 构建授权

```powershell
# 留档命令
cd dsh-refcheck
npm pack   # → dsh-refcheck-1.0.2.tgz
gh release create v1.0.2 ..\dist\dsh-refcheck-1.0.2.tgz --title "dsh-refcheck v1.0.2"
```

### 第 3 步：等够"仓库年龄"

CI 要求仓库**创建满 1 天**。仓库创建于 `2026-08-17T18:07:36Z`，
`2026-08-18T18:07:36Z`（UTC+8 即 2026-08-19 02:07:36）后达标；
提交数 ≥ 10 ✅。

### 第 4 步：提收录 PR（✅ 已完成 2026-08-18）

- PR：<https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/pull/1918>
- CI 全绿（Submission gate + check/lint/站点构建）
- 待维护者评审合并；合并后网站与 dshmarket 自动重建

<details><summary>操作步骤（留档）</summary>


```bash
git clone https://github.com/awesome-dsh-plugin/awesome-dsh-plugin
cd awesome-dsh-plugin
# 1) 收录条目（内容见本仓库 publish/awesome-list-entry.yml）
mkdir -p data/plugins
cp <本仓库>/publish/awesome-list-entry.yml data/plugins/Yu-tao-Li__dsh-reference-checker.yml
# 2)（可选）截图：把 publish/screenshots.json 的内容合并进 data/screenshots.json
# 3) 重新生成 README（必须，CI 会校验）
npm ci
node scripts/generate-readme.mjs
# 4) 提交 + 推送 + 开 PR
git add data/plugins/Yu-tao-Li__dsh-reference-checker.yml data/screenshots.json README.md README.zh.md
git commit -m "Add Yu-tao-Li/dsh-reference-checker"
git push origin HEAD
gh pr create --repo awesome-dsh-plugin/awesome-dsh-plugin \
  --title "Add Yu-tao-Li/dsh-reference-checker" \
  --body "Reference verification for DSH: per-entry Crossref/OpenAlex/arXiv checks with corrected citations in the input's style."
```

（实际执行：fork 推分支 `add-yu-tao-li-dsh-reference-checker` 后
`--head Yu-tao-li:add-yu-tao-li-dsh-reference-checker` 开 PR。）

</details>

### 第 5 步：CI 会检查什么（失败就在同一分支推修复）

1. `dsh.bundle` —— 从本仓库 `package.json` 拉取校验 ✅（已声明）；
2. 仓库年龄 / 提交数 —— 1 天 / 10 次（第 3 步等够即可）；
3. `awesome-lint` + 站点构建 —— 双语描述一致、分隔符、截图 URL 合法性。

### 第 6 步（合并后，自动）

网站与 dshmarket 自动重建，插件即上架。用户侧：

```powershell
dsh plugin --profile web add github:Yu-tao-Li/dsh-reference-checker
# 或在 DSH 设置里的插件市场（dshmarket）搜索 "dsh-reference-checker" 一键安装
```

### 可选加分项

- **npm 发布**：`npm publish`（包名 `dsh-reference-checker` 发布前需
  `npm whoami` 确认账号与名字占用情况；发布后条目 `npm:` 字段自动生效，
  安装免构建授权）。
- **徽章**：README 双语版已提前加上
  `[![Awesome DSH Plugin](https://awesome-dsh-plugin.com/badge.svg)](https://awesome-dsh-plugin.com)`
  （与 computer-use 仓库版式一致；上架后自然生效）。

## 安全提醒

- 上架 ≠ 安全审查（列表官方免责声明）。插件只读用户指定文件（强制有界大小/页数与路径安全校验），
  网络访问仅限 Crossref、OpenAlex、DataCite、arXiv（HTTPS）、PubMed（NCBI E-utilities）五个公开 HTTPS API，
  内存 LRU 缓存不落盘、不存凭据；前端交互卡片全部纯文本渲染并过滤危险协议链接，零 `dangerouslySetInnerHTML`。
- GitHub token 只存 `E:\PythonFiles\.secrets\` 与 git/gh 凭据管理器，
  **不在仓库内**（`.gitignore` 已排除 `.secrets/`）。
