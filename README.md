# Casual PDF

[![CI](https://github.com/CasualOffice/pdf/actions/workflows/ci.yml/badge.svg)](https://github.com/CasualOffice/pdf/actions/workflows/ci.yml)
[![License: Apache 2.0](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](LICENSE)

**An open-source PDF editor that works on your device.** Read, mark up, fill, sign,
redact, organise, convert and compress PDFs in the browser or the desktop app —
your files are processed locally, not uploaded to a conversion server.

**[Open the editor →](https://pdf.casualoffice.org/app/)** · [Website](https://pdf.casualoffice.org) · [Architecture](docs/ARCHITECTURE.md)

## What it does

| | |
|---|---|
| **Read** | Fast rendering of large documents, search, thumbnails, outline, zoom / fit / rotate / two-page spread, dark theme |
| **Mark up** | Highlight, underline, strike-through, notes, text boxes, freehand, shapes, images; threaded comments with replies and resolve |
| **Forms** | Fill interactive (AcroForm) fields; flatten them when you're done |
| **Sign** | Draw or type a visible signature; **certify** with a real PKCS#7 digital signature (self-signed or your own .p12/.pfx certificate); verify signatures in any PDF; request signatures from others |
| **Redact** | Mark areas, text selections or every search match — the text is **removed from the file**, not covered by a black box |
| **Edit text** | Quick fixes to existing text (typos, short values), keeping the typeface where a matching font is available. Not paragraph reflow |
| **OCR** | Scanned PDFs are detected automatically and made searchable with an invisible text layer (PaddleOCR, runs in your browser) |
| **Pages** | Organise (reorder, rotate, delete, extract), insert another PDF, watermark, header & footer, Bates numbering |
| **Tools** | Split · Compress · PDF → images · Images → PDF · Rotate · Crop · Flatten · Properties & clean-up · Protect with password · Unlock · Compare two PDFs |
| **Collaborate** | Optional real-time co-editing with presence, suggestions an owner accepts or rejects, and role-based access (View / Suggest / Edit) |
| **Ask AI** | Summaries, questions with page citations, PII detection — available in the desktop app or with a collaboration server |

Every tool shows progress, can be cancelled, and explains errors in plain language. The editor is keyboard-accessible and targets WCAG 2.2 AA.

### Honest limits

- **Text editing** changes one line at a time; it does not reflow paragraphs (PDF is not a word-processor format).
- **Restrict permissions** limits what compliant readers allow (print, copy, edit); it doesn't stop someone opening the file. Use **Protect with password** for that.
- **Self-signed** digital signatures are cryptographically valid but show as "self-signed" — use your own certificate for a trusted identity.
- **Word / Excel / PowerPoint ↔ PDF** conversion is not included (it needs a server).

## Where it runs

- **Web** — editor at [pdf.casualoffice.org/app](https://pdf.casualoffice.org/app/), website at [pdf.casualoffice.org](https://pdf.casualoffice.org); deployed on every push to `main`.
- **Desktop** — built into the Casual Office desktop app (Tauri 2) with native file open/save and crash recovery.
- **Your app** — the editor is a React component (`@casualoffice/pdf`) with subpath modules for signing, verification, redaction, OCR and the tools.

```sh
npm install @casualoffice/pdf react react-dom yjs @hocuspocus/provider
```

```tsx
import { CasualPdf } from '@casualoffice/pdf';
import '@casualoffice/pdf/style.css';

<CasualPdf src="/contracts/agreement.pdf" mode="edit" onEdited={() => setDirty(true)} />
```

> Install, props, entry points, bundler/SSR notes and licences: [`packages/pdf-sdk/README.md`](./packages/pdf-sdk/README.md). Inside this monorepo the web app consumes the SDK as source (the `@casualoffice/source` export condition); npm consumers get the built `dist/`. Releases are cut by pushing an `sdk-v<version>` tag ([`release-sdk.yml`](./.github/workflows/release-sdk.yml)).

## Develop

Requirements: Node 22, pnpm 10, and (for the Rust core) a stable Rust toolchain with `wasm32-unknown-unknown`.

```bash
git clone --recurse-submodules https://github.com/CasualOffice/pdf.git
cd pdf
pnpm install
pnpm dev            # editor at http://localhost:5173
pnpm dev:site       # marketing site
```

| Command | What it does |
|---|---|
| `pnpm build:web` / `pnpm build:site` | Production builds of the editor / website |
| `pnpm -C packages/pdf-sdk build` / `pack` | Build / pack the npm package (`dist/`) |
| `node tools/sdk-consumers/run.mjs --tarball <tgz>` | Install the packed SDK into Vite, Next.js and webpack 5 apps and drive them (Playwright) |
| `pnpm typecheck` | TypeScript across the workspace |
| `pnpm test:unit` | Unit tests (`tools/render-parity/*.test.ts`) |
| `node tools/render-parity/verify-<name>.mjs` | One end-to-end test (Playwright) against `apps/web/dist` |
| `tools/build-core-wasm.sh` | Rebuild the Rust core to WASM |

CI runs lint, typecheck, unit tests, the Rust checks, a web-vs-native render-parity check and ~40 end-to-end editor tests on every pull request.

## Repository layout

```text
apps/web/                 the editor app (React 18 + Vite + TS)
apps/web/src/tools/       the Tools hub (one file per tool)
apps/site/                the marketing website (prerendered)
packages/pdf-sdk/         @casualoffice/pdf — viewer/editor component + engines
crates/casual-pdf-core/   Rust core (lopdf): redaction, encryption → WASM + native
tools/render-parity/      end-to-end + unit tests, fixtures
docs/                     architecture, roadmap, research, benchmarks
```

## How it's built

- **One engine everywhere:** PDFium — as WASM in the browser (via [EmbedPDF](https://www.embedpdf.com/)) and natively on desktop — so a page looks the same on every surface.
- **Edits on top of an immutable original:** annotations, comments, form values and signatures live in a [Yjs](https://yjs.dev/) document, so co-editing never merges raw PDF bytes; saving writes them into the PDF.
- **Write side:** [pdf-lib](https://pdf-lib.js.org/) and a small Rust crate ([lopdf](https://github.com/J-F-Liu/lopdf)) for redaction, encryption and structural edits; [@signpdf](https://github.com/vbuch/node-signpdf) + node-forge for PKCS#7.
- **OCR:** PaddleOCR PP-OCRv5 models on onnxruntime-web, in a Web Worker.

Details: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) · [`docs/FEATURES.md`](docs/FEATURES.md) · [`docs/ROADMAP.md`](docs/ROADMAP.md) · [`docs/BENCHMARK.md`](docs/BENCHMARK.md) · [`docs/TEXT-EDITING.md`](docs/TEXT-EDITING.md) · [`docs/AI.md`](docs/AI.md)

## License

[Apache-2.0](LICENSE). Bundled dependencies are MIT, Apache-2.0 or BSD only (fonts under the SIL Open Font License); see [`NOTICE`](NOTICE).
