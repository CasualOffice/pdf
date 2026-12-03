# Casual PDF

[![CI](https://github.com/CasualOffice/pdf/actions/workflows/ci.yml/badge.svg)](https://github.com/CasualOffice/pdf/actions/workflows/ci.yml)
[![License: Apache 2.0](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](LICENSE)

**An open-source PDF editor that works on your device.** Read, mark up, edit, fill, sign,
redact, organize and compress PDFs in the browser or the desktop app. Your files are
processed on your device, not uploaded. (Office and PDF/A conversion is the one exception:
it uses LibreOffice in the desktop app or a conversion server you host.)

**[Open the editor →](https://pdf.casualoffice.org/app/)** · [Website](https://pdf.casualoffice.org) · [Architecture](docs/ARCHITECTURE.md) · [Roadmap](docs/ROADMAP.md)

![The Casual PDF editor: All tools panel, quick tools beside the page, right rail](apps/site/public/shots/editor.webp)

## What it does

The editor uses an Acrobat-style workspace: one top bar (All tools · Edit · Comment · Sign
tabs, document name, **Search tools ⌘K**, View / Suggest / Edit mode, Download, and Share
when a collaboration server is configured), a left **All tools** panel that turns into the
picked tool's options, a floating **quick-tool** bar beside the page, and a **right rail**
for pages, bookmarks, comments and properties (plus Ask AI when an AI backend is
configured) with page navigation and zoom. Right-click (or Shift+F10 / long-press) opens a
context menu for the page, the selected text, an annotation or a thumbnail. The ☰ menu
is grouped into File / Edit / View / Pages / Protect / Help. On a phone it switches to a
bottom toolbar with bottom sheets.

| | |
|---|---|
| **Read** | Fast rendering of large documents, streaming search, thumbnails, bookmarks, zoom / fit / rotate / two-page spread, light and dark themes, **read aloud** (on-device voices, sentence highlighting) |
| **Mark up** | Highlight, underline, strike-through, squiggly, notes, text boxes, freehand with an **eraser**, shapes (rectangle, ellipse, line, arrow, polyline, polygon, cloud, callout), **stamps** (standard, dynamic name + date, your own image), **measure** distance / perimeter / area; threaded comments with replies, @-mentions and resolve |
| **Edit text** | Click a line and type: a WYSIWYG editor that keeps mixed styles (bold, italic, color, size per span) and the document's own font when it is embedded and has the glyphs; otherwise a matching typeface (bundled metric-compatible fonts, Google Fonts, the installed font on desktop, Noto for other scripts), and the editor says which. ⌘B / ⌘I. Also edits lines on **scanned pages** after OCR |
| **Edit images** | Move, resize, crop, rotate, flip, replace, delete or extract images already in the PDF; insert new ones |
| **Links & bookmarks** | Add or edit links (web, page, email); add, rename, reorder and nest bookmarks |
| **Forms** | Fill AcroForm fields; **Prepare a form** — place text, checkbox, radio, dropdown, list, date and signature fields, or auto-detect them on a flat form; flatten when done |
| **Sign** | Draw or type a visible signature; **certify** with a real PKCS#7 digital signature (self-signed or your own .p12/.pfx); verify the signatures in any PDF; **request signatures** from the people in a co-editing session (needs a collaboration server), with signing order and an audit certificate; nothing is emailed |
| **Redact** | Mark areas, text selections or every search match. By default only the marked glyphs are removed from the file and the rest of the page stays real text; a flatten mode turns the page into an image for content under images or vectors |
| **OCR & scan** | Scanned PDFs are detected and can be made **searchable** with an invisible text layer (PaddleOCR, runs in your browser). **Convert scan to editable** rebuilds a scan as a born-digital PDF (upright, re-flowed text, tables, headings) or keeps its look with editable words. **Scan to PDF** turns camera photos into pages with edge detection, deskew, enhancement and OCR |
| **Tables & convert** | **Extract tables** (with or without ruling lines) to CSV or Markdown; **PDF → Excel** on your device. Word / Excel / PowerPoint / HTML / Markdown → PDF, PDF → Word / PowerPoint and **PDF/A** conversion through LibreOffice in the desktop app or your own conversion server ([`services/convert`](services/convert/README.md)); **PDF/A and PDF/UA validation** (veraPDF) on that server |
| **Batch** | Run one tool, or an Action of up to five steps (e.g. OCR → Compress → Page numbers → Protect), on many files; one ZIP out. Actions can be saved |
| **Pages** | Organize (reorder, rotate, delete, extract), insert another PDF, watermark, header & footer, Bates numbering |
| **All tools (26)** | Batch · Split (by pages, bookmarks, size or in half) · Remove blank pages · Alternate & mix · N-up · Booklet · Resize pages · PDF → images · Images → PDF · Scan to PDF · Convert scan to editable · Extract tables · Office → PDF · PDF → Word / Excel / PowerPoint · PDF → PDF/A · Validate PDF/A / UA · Rotate · Crop · Page numbers · Attachments · Flatten · Properties & clean-up · Compress · Compare · Protect with password · Unlock (plus Restrict permissions in the Protect menu) |
| **Print** | Print all, the current page or a range, 1 / 2 / 4 pages per sheet, fit to A4 / Letter or actual size, with or without comments; or save a print-ready PDF |
| **Collaborate** | With a collaboration server you run (the Casual Office Yjs/Hocuspocus `collab` service; the public editor has none): real-time co-editing with presence and live cursors, suggestions an owner accepts or rejects, comments, form values and signing requests shared over one Yjs document, and role-based modes (View / Suggest / Edit) |
| **Ask AI** | Summaries, questions answered with page citations, highlight the source, PII detection and redaction marks, form filling — in the desktop app (local model) or with a collaboration server. Also a headless MCP server (`casual-pdf-mcp`) |

Every tool shows progress, can be cancelled, and explains errors in plain language. The
editor is keyboard-accessible and targets WCAG 2.2 AA.

| | | |
|---|---|---|
| ![Signing and verifying](apps/site/public/shots/sign.webp) | ![Redaction](apps/site/public/shots/redact.webp) | ![OCR on a scanned page](apps/site/public/shots/ocr.webp) |
| ![The Tools hub](apps/site/public/shots/tools.webp) | ![Dark theme](apps/site/public/shots/dark.webp) | |

### Honest limits

- **Text editing** changes one line at a time; it does not reflow paragraphs (PDF is not a
  word-processor format). Edits on scanned pages place new text over an erased patch — the
  original scan image stays underneath (use Redaction to remove it).
- **Restrict permissions** limits what compliant readers allow (print, copy, edit); it
  doesn't stop someone opening the file. Use **Protect with password** for that.
- **Self-signed** digital signatures are cryptographically valid but show as "self-signed"
  — use your own certificate for a trusted identity. Request-to-sign is a simple
  electronic signature (ESIGN / eIDAS SES level), not AES / QES.
- **Measurements** are visible to other readers as a shape + label, not a live measurement.
  Signature requests reach signers only through a shared co-editing room (collaboration
  server); there is no email or invite delivery.
- **Co-editing, Share and Ask AI** need a server (collaboration server / AI backend) or,
  for AI, the desktop app; the public web editor has neither, so it works solo.
- **Office ↔ PDF and PDF/A** conversion need the desktop app (LibreOffice on your computer)
  or a conversion server you host; validation needs that server. PDF → Excel runs on your
  device. The public web editor never sends files to a third-party converter.

### Coming soon

- `@casualoffice/pdf` on npm. The package is built and tested in CI but not published
  yet; until then, build it from this repo or install a packed tarball (below).
- Desktop app downloads. [`apps/desktop`](apps/desktop/README.md) builds a standalone app
  for Windows, macOS and Linux, but no release has been published yet.
- Further rendering and text-edit fidelity work (paragraph reflow is not planned for v1).

## Where it runs

- **Web** — website at [pdf.casualoffice.org](https://pdf.casualoffice.org), the editor at
  [pdf.casualoffice.org/app/](https://pdf.casualoffice.org/app/); both deployed to GitHub
  Pages on every push to `main`.
- **Desktop** — a standalone Tauri 2 app ([`apps/desktop`](apps/desktop/README.md),
  releases coming soon) and built into the Casual Office desktop app: native file
  open/save, crash recovery, native print, the installed system fonts for text edits, and
  Office / PDF/A conversion with the local LibreOffice.
- **Your app** — the editor is a React component (`@casualoffice/pdf`) with subpath modules
  for signing, verification, redaction, OCR, AI and every tool. See
  [`packages/pdf-sdk/README.md`](packages/pdf-sdk/README.md).

Not on npm yet. Until the first release, pack it from this repository and install the
tarball:

```sh
pnpm -C packages/pdf-sdk build && pnpm -C packages/pdf-sdk pack   # writes casualoffice-pdf-<version>.tgz
npm install ./casualoffice-pdf-<version>.tgz react react-dom yjs @hocuspocus/provider
```

```tsx
import { CasualPdf } from '@casualoffice/pdf';
import '@casualoffice/pdf/style.css';

<CasualPdf src="/contracts/agreement.pdf" mode="edit" onEdited={() => setDirty(true)} />
```

> Install, props, entry points, bundler/SSR notes and licences: [`packages/pdf-sdk/README.md`](./packages/pdf-sdk/README.md). Inside this monorepo the web app consumes the SDK as source (the `@casualoffice/source` export condition); tarball (and, later, npm) consumers get the built `dist/`. Releases will be cut by pushing an `sdk-v<version>` tag ([`release-sdk.yml`](./.github/workflows/release-sdk.yml)).

## Develop

Requirements: Node 22, pnpm 10, and (for the Rust core) a stable Rust toolchain with
`wasm32-unknown-unknown`.

```bash
git clone --recurse-submodules https://github.com/CasualOffice/pdf.git
cd pdf
pnpm install
pnpm dev            # editor at http://localhost:5273
pnpm dev:site       # website at http://127.0.0.1:5373
```

`pnpm install` may print "Ignored build scripts: esbuild, protobufjs" (harmless; the
builds work without them) and, before the first SDK build, "Failed to create bin …
casual-pdf-mcp" (the bin points into `packages/pdf-sdk/dist/`; it goes away after
`pnpm -C packages/pdf-sdk build`).

| Command | What it does |
|---|---|
| `pnpm build:web` / `pnpm build:site` | Production builds of the editor / website |
| `pnpm -C packages/pdf-sdk build` / `pack` | Build / pack the npm package (`dist/`) |
| `node tools/sdk-consumers/run.mjs --tarball <tgz>` | Install the packed SDK into Vite, Next.js and webpack 5 apps and drive them (Playwright) |
| `pnpm typecheck` | TypeScript across the workspace |
| `pnpm test:unit` | Unit tests (`tools/render-parity/*.test.ts`) |
| `node tools/render-parity/verify-<name>.mjs` | One end-to-end test (Playwright) against `apps/web/dist` |
| `pnpm mcp` | Run the MCP server from source (stdio) |
| `tools/build-core-wasm.sh` | Rebuild the Rust core to WASM |

CI runs markdown lint + link check, typecheck, unit tests, the Rust checks, a web-vs-native
render-parity check and ~50 end-to-end editor tests (including a perf budget) on every pull
request. The gate-to-test map is in [`docs/BENCHMARK.md`](docs/BENCHMARK.md).

## Repository layout

```text
apps/web/                 the editor app (React 18 + Vite + TS), served at /app/
apps/web/src/tools/       the All tools hub (one file per tool)
apps/desktop/             standalone desktop app (Tauri 2)
apps/site/                the website (prerendered), served at /
packages/pdf-sdk/         @casualoffice/pdf — viewer/editor component + engines
  src/ui/                   the Acrobat-style workspace (chrome.tsx) and panels
  src/tools/                pure-bytes tool engines (split, compress, scan, print, …)
  src/ocr/                  PaddleOCR pipeline (Web Worker)
  src/ai/  src/mcp/         Ask AI panel + tool bridge, MCP server
crates/casual-pdf-core/   Rust core (lopdf): char-level redaction, encryption → WASM + native
services/convert/         optional self-hosted conversion server (LibreOffice, veraPDF)
tools/render-parity/      end-to-end + unit tests, fixtures
docs/                     architecture, roadmap, research, benchmarks
```

## How it's built

- **One engine everywhere:** PDFium — as WASM in the browser (via
  [EmbedPDF](https://www.embedpdf.com/)) and natively on desktop — so a page looks the
  same on every surface.
- **Edits on top of an immutable original:** annotations, comments, form values and
  signing state live in a [Yjs](https://yjs.dev/) document, so co-editing never merges raw
  PDF bytes; saving writes them into the PDF.
- **Write side:** [pdf-lib](https://pdf-lib.js.org/), PDFium's page-object API (text and
  image edits) and a small Rust crate ([lopdf](https://github.com/J-F-Liu/lopdf)) for
  redaction and encryption; [@signpdf](https://github.com/vbuch/node-signpdf) +
  node-forge for PKCS#7.
- **OCR:** PaddleOCR PP-OCRv5 models on onnxruntime-web, in a Web Worker.

Details: [`docs/OVERVIEW.md`](docs/OVERVIEW.md) · [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) · [`docs/FEATURES.md`](docs/FEATURES.md) · [`docs/ROADMAP.md`](docs/ROADMAP.md) · [`docs/BENCHMARK.md`](docs/BENCHMARK.md) · [`docs/TEXT-EDITING.md`](docs/TEXT-EDITING.md) · [`docs/AI.md`](docs/AI.md)

## License

[Apache-2.0](LICENSE). Bundled dependencies are MIT, Apache-2.0 or BSD only (fonts under
the SIL Open Font License); see [`NOTICE`](NOTICE).
