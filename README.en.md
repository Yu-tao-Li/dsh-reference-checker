[中文](README.md)

# dsh-reference-checker (Reference Verification · 参考文献真实性检查器)

[![CI](https://github.com/Yu-tao-Li/dsh-reference-checker/actions/workflows/ci.yml/badge.svg)](https://github.com/Yu-tao-Li/dsh-reference-checker/actions/workflows/ci.yml)
[![license](https://img.shields.io/badge/license-MIT-green)](LICENSE)
[![version](https://img.shields.io/github/v/release/Yu-tao-Li/dsh-reference-checker?label=version)](https://github.com/Yu-tao-Li/dsh-reference-checker/releases)
![runtime](https://img.shields.io/badge/runtime-Node%20%3E%3D22-6EA632)
[![stars](https://img.shields.io/github/stars/Yu-tao-Li/dsh-reference-checker?style=social)](https://github.com/Yu-tao-Li/dsh-reference-checker)

[![Awesome DSH Plugin](https://awesome-dsh-plugin.com/badge.svg)](https://awesome-dsh-plugin.com)

Your [**Star ⭐ ↗**](https://github.com/Yu-tao-Li/dsh-reference-checker) keeps me motivated to update this project. Found a problem or have a feature request? [**Open an Issue ↗**](https://github.com/Yu-tao-Li/dsh-reference-checker/issues/new) — **you make the wish, I'll build it!**

**Reference verification for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)** — one model tool, `reference_checker`, that takes a paper (`.pdf` / `.docx` / `.bib` / `.tex` / `.txt` / `.md`) or a pasted reference list and verifies every entry against **Crossref / OpenAlex / DataCite / arXiv / PubMed**. Each reference gets a verdict (`found` / `partial` / `not_found` / `error`), **field-level discrepancies** (year / authors / venue / volume / issue / pages / DOI), **retraction and identifier-mismatch warnings**, and a **corrected citation in the input's own style** (APA, GB/T 7714, IEEE, Vancouver, MLA, Chicago, Harvard, ACS, or BibTeX) — ready to paste back into the paper.

As of v1.3.0 it also ships an **interactive DSH Web / Desktop tool card** (status filters, full-text search, paginated list, single and batch copy, light/dark themes, live zh/en switching); old sessions and card-less CLI environments **fall back losslessly** to the text report. The single runtime dependency is still `pdf-parse` (PDF text-layer extraction).

| ① Tool card · light (rendered in real Chromium: field diffs, retraction and DOI-mismatch warnings, corrected-citation copy) |
|---|
| ![Light tool card](assets/card-light.png) |

| ② Tool card · dark |
|---|
| ![Dark tool card](assets/card-dark.png) |

| ③ Text report (the CLI / card-less fallback) |
|---|
| ![Sample report](assets/screenshot-1.png) |

## Features

- **Five public sources, two stages** — Stage 1 identifier lookups (DOI via Crossref + OpenAlex, adding Agency + DataCite when Crossref 404s; plus arXiv ID and PMID lookups), Stage 2 fuzzy search (Crossref / OpenAlex / arXiv, arXiv only for English titles). 4-way concurrency per reference, and per-source status (`ok` / `error` / candidate count) reported honestly for every entry.
- **Fake DOIs and misattributed identifiers** — when the queried identifier returns a different record, conflicts with the cited authors/year, or actually points at another paper, the entry is flagged `doi_mismatch` / `arxiv_mismatch` / `pmid_mismatch`. Only a **Crossref + DataCite double 404** yields `doi_not_found` (confirmed absent); a partial source failure yields `doi_unverified` — a network fault is never reported as fabrication.
- **Retraction / correction / expression of concern / reinstatement** — distinguishes "this paper was retracted" from "the matched record is itself a retraction notice", and recognises concerns, errata and formal reinstatements (a reinstatement clears the retracted flag).
- **Field-level diff** — year, first author, author order, co-authors, venue, volume, issue, pages and DOI / arXiv / PMID compared as "cited vs verified"; a preprint/published cross-version hit only warns `preprint_published_match` and never mixes the two versions' volume/issue/pages.
- **Bilingual matching** — title similarity tokenises Chinese into overlapping bigrams (a one-character difference no longer zeroes the score), author identity has four states (first-author match / co-author only / miss / cross-script unknown), and cross-script pairs never produce a fabricated hard mismatch.
- **8 citation styles + BibTeX, auto-detected** — per-line heuristics for GB/T 7714 (`[J]`/`[M]`/`[D]`), IEEE (`[n]` + quoted title), APA, Harvard, Chicago, Vancouver, MLA and ACS; the **corrected citation is emitted in that entry's detected style**, keeping the citation's original number. Corrected text is **deliberately suppressed** for retractions, retraction notices, identifier mismatches and ambiguous candidates, so you never get an unreliable replacement.
- **Whole paper files** — `.pdf` gets its text layer extracted and the References section located automatically; `.docx` is parsed with a zero-dependency hardened ZIP/XML reader (body References section first, endnotes as fallback); `.bib` by bounded brace depth (`@string` macros and `#` concatenation supported); `.tex` takes the `thebibliography` block or the `.bib` files named by `\bibliography{...}` / `\addbibresource{...}` (up to 16, with out-of-tree paths and symlink escapes rejected); other text is BOM-first, fatal UTF-8, GBK fallback.
- **Bounded by design** — the first 50 references by default (hard cap 200) with `truncated` flagged; files ≤ 30 MB, pasted text ≤ 500 000 chars, PDFs ≤ 300 pages; when the card payload exceeds its budget, every issue entry keeps full detail while the rest is compacted and marked `partial` / `omitted`.
- **Interactive tool card** — expands in the tool row with status filters (all / issues / verified / check / not found / error), full-text search (title / authors / venue / DOI / diffs / warnings), 50 entries per page with "show more" for 200-entry lists, per-entry copy and "copy all corrected" (BibTeX joined by blank lines, **no synthetic numbering**), and a clickable file path; no `meta` or an unknown version falls back to text.

## Install & verify

npm package: [dsh-reference-checker](https://www.npmjs.com/package/dsh-reference-checker).
Prebuilt packages: [GitHub Releases](https://github.com/Yu-tao-Li/dsh-reference-checker/releases).

```sh
# from GitHub (--profile selects the target profile)
dsh plugin --profile web add github:Yu-tao-Li/dsh-reference-checker
```

Restart `dsh web` (or the dsh process); `reference_checker` is then available in every session.

> The bundle resolves by package name (`cordis.patch.yml` is a single mount line), so it installs into any profile / `$DSH_HOME` — no hardcoded paths.

Verify:

1. In any session, ask "check whether the references in this paper are real" and hand it a `.pdf` / `.docx` / `.bib` / `.tex` file, or paste a reference list.
2. In DSH Web / Desktop the tool row renders the **Reference checker** card (filter, search, copy corrected citations); the CLI and older sessions show the same data as a text report.
3. To confirm the card loaded, check for `style[data-plugin-css="dsh-reference-checker/refcheck-row.css"]` in the browser console.

## Usage

Tool parameters:

| Parameter | Description |
|---|---|
| `path` | File path: `.pdf` / `.docx` / `.bib` / `.tex` / `.txt` / `.md` / other text; relative paths resolve against the session workspace |
| `references` | Pasted text: one citation per line (any common style), or a full BibTeX document |
| `maxRefs` | Upper bound (default 50, hard cap 200) |

Verdict legend:

| Status | Meaning |
|---|---|
| ✅ `found` | A trustworthy real record matched: tier ≥ 3, title overlap ≥ 0.75, total score ≥ 0.80, year gap < 3, and **no field-level discrepancy and no blocking warning** |
| ⚠️ `partial` | A plausible real record exists but details differ (field diffs / retraction / identifier mismatch / ambiguous candidates) — verify by hand |
| ❌ `not_found` | No close record in any of the five sources, or the queried DOI was confirmed absent by a Crossref + DataCite double 404 — **not a fabrication verdict** (unindexed publications also miss) |
| ⛔ `error` | Every source failed for this entry, or the BibTeX entry lacks verifiable fields (with the reason) |

Every result carries `best` (the closest real record: title / year / authors / venue / volume / issue / pages / DOI or URL), `mismatches[]` (field-level diffs), `warnings[]` (retraction, identifier mismatch, ambiguity, …), `sources[]` (per-source status) and `corrected` (the citation in the input's style, subject to the suppression rules).

## How it works

```
reference_checker (model tool, in the DSH host process, 10-minute timeout)
   │
   ├─ extract   .pdf  → pdf-parse text layer + References-section location (≤300 pages)
   │            .docx → zero-dependency hardened ZIP/XML reader (body section → endnotes fallback)
   │            .bib  → bounded brace-depth parser      .tex → thebibliography / \bibliography (≤16 .bib files)
   │            text  → References / Bibliography / 参考文献 section, else line-by-line
   │
   ├─ Stage 1   identifier lookups: DOI (Crossref + OpenAlex; Agency + DataCite when Crossref 404s)
   │                                   arXiv ID, PMID
   ├─ Stage 2   fuzzy search: Crossref / OpenAlex / arXiv (English titles)
   │
   ├─ score     0.72 × title-token overlap + 0.16 × year + 0.12 × first author
   │            tiered adjudication 4 / 3 / 2.5 / 2 / 1 / 0 → found / partial / not_found
   │            field diffs + retraction / correction / concern / reinstatement
   │            + identifier mismatch + ambiguous candidates
   │
   └─ emit      verdict + closest real record + diffs + warnings + corrected citation
                (structured JSON + text report + presentationMeta → tool card)
```

Design details (title-guessing heuristics, scoring math, pitfalls) are in [docs/dev-notes.md](docs/dev-notes.md).

## Safety & limitations

- **`not_found` ≠ fabricated** — publications not indexed by these five public sources (old journals, internal reports, theses, many Chinese journals) are equally unfindable. The report always attaches the closest real record (with DOI/URL); open it and verify before concluding anything.
- **Scanned PDFs** (no extractable text layer) are refused explicitly — provide a text-based PDF or paste the references instead.
- **Public-API etiquette** — per-source rate limiting (minimum start interval + concurrency cap + shared cooldown), 15 s per attempt with a 30 s total deadline, 50 references per call by default. Use it in moderation, not in loops. `DSH_REFCHECK_MAILTO` / `CROSSREF_MAILTO` join Crossref's polite pool; `OPENALEX_API_KEY` raises the OpenAlex quota.
- **Read-only + host allowlist** — the plugin only reads the file you hand it and writes nothing; network access is limited to `api.crossref.org`, `api.openalex.org`, `api.datacite.org`, `export.arxiv.org` and `eutils.ncbi.nlm.nih.gov`, HTTPS only, at most 3 same-origin redirects, response bodies ≤ 4 MB.
- **Card safety** — external strings are rendered as plain text (`dangerouslySetInnerHTML` is never used); links are restricted to `http:` / `https:` with `rel="noopener noreferrer" target="_blank"`, and `javascript:` / `data:` URLs are dropped.
- Node ≥ 22, cross-platform, no native dependencies.

## Development

```
lib/host.mjs                     tool registration and orchestration
lib/extract.mjs                  PDF / DOCX / BibTeX / TeX / text extraction and section location
lib/transport.mjs                HTTPS allowlist, rate limiting, retries, cache, in-flight dedupe
lib/sources.mjs                  the five public source adapters with strict response-shape checks
lib/verify.mjs                   scoring, tiered adjudication, field diffs, retractions, identifier mismatches
lib/format.mjs                   citation templates, text report, presentationMeta budget
lib/client-core.mjs              pure presentation model for the card (unit-testable in Node)
src/client-src.js                card component source
lib/client.js                    prebuilt browser bundle (generated by scripts/build-client.mjs)
scripts/build-client.mjs         zero-dependency bundler + --check drift guard
test/browser-fixture.jsx         deterministic host-service and row-chrome fixture
test/browser-regression.mjs      real-Chromium regression against the committed lib/client.js
test/*.test.mjs                  unit tests
test-regression.mjs              offline: schema, entry splitting / titles, mocked lookups
test-smoke.mjs                   offline: minimal PDF generation → text extraction → source parses
test-e2e.mjs                     online: mixed-style references against the real APIs + assertions
docs/dev-notes.md                design rationale, scoring math, pitfalls, version history
```

```sh
npm install               # fetch pdf-parse and the test-only devDependencies
npm run build             # regenerate lib/client.js
npm run check             # verify lib/client.js matches the sources (CI gate)
npm test                  # offline unit tests + regressions + smoke test
npm run test:browser      # real-Chromium regression; add -- --screenshots assets to refresh the card screenshots
node test-e2e.mjs         # online (needs access to the five sources)
```

CI (`.github/workflows/ci.yml`) runs `npm run check` + `npm test` + `npm pack --dry-run` on Linux / Windows with Node 22 / 24 for every push/PR, plus a dedicated job that runs `npm run test:browser` in headless Chromium; the online e2e is local-only.

## v1.3.0 changes

Five public sources, identifier lookups with fake-DOI mismatch detection, retraction detection, field-level diffs, bilingual matching, `.docx` support, the interactive DSH tool card with lossless CLI fallback, and a hardened transport layer (allowlist, rate limiting, cache, strict response validation). See [CHANGELOG.md](CHANGELOG.md) for the full list.

## License

MIT — see [LICENSE](LICENSE). The single runtime dependency `pdf-parse` (MIT) is documented in [THIRD_PARTY.md](THIRD_PARTY.md).
