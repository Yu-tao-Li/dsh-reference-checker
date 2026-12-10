# 第三方依赖与来源（THIRD_PARTY / Provenance）

本项目为**原创实现**，不是任何上游仓库的衍生作品——不存在需要保留的上游代码版权。

## 生产运行时依赖

运行时仅有一个第三方依赖（浏览器客户端卡片零生产依赖，直接复用宿主运行时模块）：

| 包 | 版本 | 许可 | 用途 |
|---|---|---|---|
| [pdf-parse](https://www.npmjs.com/package/pdf-parse) | `^2.4.5`（`package.json` 声明，`package-lock.json` 锁定） | MIT | 提取 PDF 文本层与文档元数据（`.pdf` 输入路径）；懒加载 ESM `PDFParse` API |

`pdf-parse` 以标准 npm 依赖方式分发（`npm install` / `pnpm add` 时自动拉取），其 MIT 许可随包内置（`node_modules/pdf-parse/LICENSE`），此处仅登记版本与用途，不复制其代码。

`.docx` 解析直接基于 Node.js 内置 `node:zlib`，不引入任何额外运行时依赖。

## 开发与测试依赖（仅 devDependencies，不随运行时安装）

以下包仅用于本地与 CI 的客户端浏览器回归测试和截图生成，不包含在生产依赖或发布包运行链路中：

- `esbuild`（MIT）— 仅用于打包测试夹具 `test/browser-fixture.jsx`
- `playwright-core`（Apache-2.0）— 无头 Chromium 浏览器回归测试
- `react` / `react-dom`（MIT）— 仅用于浏览器测试夹具模拟宿主 React 环境
- `pngjs`（MIT）— 截图亮度和视觉回归断言

## 数据源（公开网络服务，非代码依赖）

核对结果来自五个公开学术书目 API，均为只读 HTTPS GET 请求（仅在进程内使用有界 LRU 短期内存缓存，默认不落盘，不缓存文档全文或凭据）：

- **Crossref** — `https://api.crossref.org`（DOI 直查、注册机构查询、书目检索与更新/撤稿通知）
- **OpenAlex** — `https://api.openalex.org`（DOI 直查、开放学术搜索、`biblio` 卷期页与撤稿标记）
- **DataCite** — `https://api.datacite.org`（按需 DOI 直查，覆盖 arXiv `10.48550`、Zenodo、数据集/软件 DOI）
- **arXiv** — `https://export.arxiv.org`（HTTPS `id_list` 直查与拉丁文标题预印本搜索，单连接 ≥3.1s 间隔限流）
- **PubMed (NCBI E-utilities)** — `https://eutils.ncbi.nlm.nih.gov`（仅在引文含 `PMID` 时按需直查 `esummary`）

查询均附带标识性 `User-Agent`（`dsh-reference-checker/<ver>`，可选通过 `DSH_REFCHECK_MAILTO` / `CROSSREF_MAILTO` 加入 Crossref Polite Pool），严格限制同一 HTTPS origin 重定向并遵守各源限流与 `Retry-After` 退避。

## 许可

本仓库版权声明见 [LICENSE](LICENSE)（MIT 许可）。
