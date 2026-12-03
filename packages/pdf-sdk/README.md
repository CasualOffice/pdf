# @casualoffice/pdf

A high-fidelity **PDF viewer + editor for React**, on the same PDFium engine Chrome
uses (compiled to WebAssembly). Annotate, fill forms, sign with a real certified
PKCS#7 signature and verify signatures, redact (the content is removed from the
file, not just covered), OCR scanned pages, run page tools, and optionally co-edit
in real time over Yjs.

This is the component behind [Casual PDF](https://pdf.casualoffice.org).
Apache-2.0.

## Install

**Not on npm yet.** The package is built and tested in CI, but the first npm release
hasn't been published. Until it is, pack it from the repository and install the tarball:

```sh
git clone --recurse-submodules https://github.com/CasualOffice/pdf.git && cd pdf
pnpm install
pnpm -C packages/pdf-sdk build && pnpm -C packages/pdf-sdk pack   # casualoffice-pdf-<version>.tgz
# in your app:
npm install /path/to/casualoffice-pdf-<version>.tgz react react-dom yjs @hocuspocus/provider
```

Once it is published, that becomes `npm install @casualoffice/pdf react react-dom yjs @hocuspocus/provider`.

Peer dependencies: `react` and `react-dom` 18 or 19, `yjs` 13 (the editing overlay
uses a Yjs document even without collaboration), and `@hocuspocus/provider` 2 (it
only loads when you pass `collab`, but must be installed so every bundler can
resolve it). npm 7+ and pnpm install peers for you.

Everything else (EmbedPDF, PDFium, pdf-lib, node-forge, onnxruntime-web, …) is
bundled into the package, so there's nothing else to configure and no Node
polyfills to add.

## Quick start

```tsx
import { useState } from 'react';
import { CasualPdf, type Mode } from '@casualoffice/pdf';
import '@casualoffice/pdf/style.css';

export function Editor() {
  const [mode, setMode] = useState<Mode>('edit');
  return (
    <div style={{ height: '100vh' }}>
      <CasualPdf src="/my.pdf" mode={mode} onModeChange={setMode} />
    </div>
  );
}
```

The component fills its parent, so give the parent a height. `src` is any URL
the browser can fetch (including a `blob:` URL from a file picker).

Don't want to import CSS yourself? `import { CasualPdf } from '@casualoffice/pdf/styled'`
is the same API with the stylesheet imported for you (your bundler must handle
CSS imports, which Vite, Next.js and webpack with `css-loader` all do).

## Bundler notes

The package is ESM-only. WebAssembly, fonts and Web Workers are separate files that
the code loads with `new URL('./file', import.meta.url)`, the standard pattern your
bundler copies into its output. Each packed build is tested in CI (`tools/sdk-consumers`) with:

| Toolchain | Extra config |
|---|---|
| **Vite** 5–8 | `optimizeDeps: { exclude: ['@casualoffice/pdf'] }` (dev server only: pre-bundling moves the JS away from its WASM/worker files). Builds need nothing. |
| **Next.js** 15/16 (app router, Turbopack or webpack) | None. Render the editor from a client component; see SSR below. |
| **webpack 5** | None beyond your usual JS + CSS loaders. |
| **Native ESM / CDN** | Serve `dist/` as-is with an import map for `react`, `react-dom`, `yjs` and `react/jsx-runtime`. |

Weight, measured in the three test apps (production builds, every lazy chunk and
worker included): about 4.2 MB of JS, **1.35 MB gzipped**, of which the initial
load is roughly a quarter; signing, OCR, AI and the page tools are separate lazy
chunks. The PDFium WASM (4.5 MB) loads on first render; the bundled fonts (8 MB),
Rust core (1 MB) and ONNX runtime (12 MB) load only when a feature needs them.

## SSR

Every entry can be imported on the server (nothing touches `window` at module
scope), but the editor itself runs PDFium in WebAssembly and Web Workers, so it
renders in the browser only. In Next.js:

```tsx
'use client';
import dynamic from 'next/dynamic';
import '@casualoffice/pdf/style.css';

const CasualPdf = dynamic(() => import('@casualoffice/pdf').then((m) => m.CasualPdf), { ssr: false });
```

Pure byte-in/byte-out helpers (`/merge`, `/page-furniture`, `/verify`, …) also run
in Node.

## `<CasualPdf>` props

| Prop | Type | |
|---|---|---|
| `src` | `string` | **Required.** URL of the PDF. |
| `mode` | `'view' \| 'edit' \| 'suggest'` | Interaction mode. Default `view`. |
| `onModeChange` | `(mode) => void` | Lets the user switch modes from the editor's toolbar. |
| `role` | `'viewer' \| 'commenter' \| 'editor' \| 'signer'` | Clamps the modes offered (a UI reflection of server-enforced rights). |
| `collab` | `{ url, room, token? }` | Join a Hocuspocus/Yjs room for real-time co-editing. Omit for solo. |
| `identity` | `{ name, color? }` | The local user, for authorship and presence. |
| `apiRef` | `MutableRefObject<CasualPdfApi \| null>` | Receives the imperative API (below) once the document loads. |
| `onEdited` | `() => void` | First edit happened (use it for "unsaved changes" warnings). |
| `onDocumentReplaced` | `(bytes, previous?) => void` | An operation produced new bytes (redaction, organize…): reload with them. |
| `onDocumentUpdated` | `(bytes, previous?) => void` | New bytes already loaded in place: record them (history, autosave). |
| `onUndo` / `onRedo` / `hostHistory` / `onHistoryChange` | | Plug the editor's undo/redo into your own version history. |
| `actions` | `TaskAction[]` | Your own commands, placed in the tool panel and the ⌘K palette. |
| `headerStart` / `headerTitle` / `headerEnd` | `ReactNode` | Merge your app bar into the editor's single top bar. |
| `initialTask` | `TaskId` | Open on a task (e.g. `'sign'`). |
| `aiPanel` | `ReactNode` | Your "Ask AI" panel, shown as a right-panel tab. |
| `initialViewState` | `Partial<ViewState>` | Restore zoom/page/scroll when remounting with new bytes. |
| `onRequestOpen` | `() => void` | Lets the open-failure screen offer "Open another file". |
| `onPasswordAccepted` | `(password) => void` | A password-protected PDF was unlocked. |
| `className` / `style` | | On the root element. |

### `CasualPdfApi` (via `apiRef`)

`download(fileName?)`, `getBytes()`, `undo()`, `redo()`, `canUndo()`, `canRedo()`,
`deleteSelection()`, `setTool(id)`, `openSearch()`, `getCommands()`,
`runCommand(id)`, `openSignature()`, `hasVisibleSignature()`, `getViewState()`,
`pageCount()`, `currentPageIndex()`, `gotoPage(i)`, `getOutline()`,
`extractText(i)`, `extractAllText()`, `highlightRegion(i, rects)`,
`addRedactionMarks(i, rects)` and more. See `dist/types/modes.d.ts` for the full
typed list.

## Entry points

| Import | What |
|---|---|
| `@casualoffice/pdf` | `CasualPdf`, `attachCollab`, the Yjs document model, mode/role helpers, `Icon`, `ConfirmDialog`, `notify`/`Toaster`, types. |
| `@casualoffice/pdf/styled` | The same, with the stylesheet auto-imported. |
| `@casualoffice/pdf/style.css` | All styles: theme tokens + viewer + AI panel. |
| `@casualoffice/pdf/theme.css` | Theme tokens only. |
| `/sign` | `signPdf`, `signPdfWithP12`, `buildSelfSignedP12`: certified PKCS#7 signatures as an incremental update. |
| `/verify` | `verifyPdfSignatures`: digest + RSA verification, signer, issuer, validity, coverage. |
| `/signing-certificate` | Certificate helpers. |
| `/restrict` | `restrictPdf`: AES-256 permission restriction (print / copy / modify / annotate). |
| `/merge` | `mergePdfs`, `countPages`. |
| `/page-furniture` | Watermark, header/footer, Bates numbers, page numbers. |
| `/extract` | Text extraction helpers. |
| `/ocr` | On-device OCR (PaddleOCR PP-OCRv5 on onnxruntime-web, in a worker) + invisible text layer. Models (~21 MB, Apache-2.0) download on first use from Hugging Face and are cached. |
| `/ocr/convert` | Scan → editable PDF: analyze pages (straighten, orient, recognize, layout) and rebuild them as a born-digital PDF, keep the scan's look with editable words, or add a searchable layer. |
| `/convert` | Office / PDF/A conversion client: `probeDesktop`, `probeService`, `desktopBackend` (LibreOffice through the desktop bridge), `serviceBackend` (a self-hosted `services/convert`), `pdfToExcel` (on device), validation-report helpers. |
| `/ai` | "Ask this PDF" panel, tool bridge, retrieval, PII detection. Bring your own transport. |
| `/tools/*` | Pure-bytes tool engines: `split`, `split-more`, `pages-mix`, `rotate`, `crop`, `flatten`, `sanitize`, `compress`, `security`, `password-strength`, `compare`, `layout`, `print`, `render`, `pdf-to-images`, `images-to-pdf`, `scan`, `attachments`, `bundled-fonts`, `pageedit-util`, `extract-tables` (tables → CSV / Markdown), `batch` (run tools / Actions over many files, worker pool), `batch-steps` (`runBatchStep`, one step by tool id), `zip-store` (dependency-free STORE ZIP writer). |

Every subpath is its own chunk, so import them lazily (`await import('@casualoffice/pdf/sign')`)
to keep them off your initial load.

## Theming

`style.css` defines CSS custom properties on `:root` (`--color-accent`,
`--color-surface`, `--font-sans`, `--space-*`, …). Override any of them after the
stylesheet to re-skin. Dark mode: set `data-theme="dark"` on `<html>` (or any
ancestor of the editor). The UI typeface is Source Sans 3 when the page provides
it, otherwise the system UI font.

## Collaboration

Pass `collab={{ url: 'wss://your-server/yjs', room: 'doc-123', token }}` to co-edit
over any Hocuspocus server. Annotations, comments, form values, suggestions and
presence sync through Yjs; the PDF bytes themselves are never merged. Rights are
enforced by the server (read-only connections for viewers/commenters); `role`
only adjusts the UI.

## MCP server

The package also ships a headless [Model Context Protocol](https://modelcontextprotocol.io)
server (`npx casual-pdf-mcp`, stdio) with merge, watermark, header/footer, Bates,
sign, verify, PII detection and form tools over PDF bytes.

## Licences

`@casualoffice/pdf` is Apache-2.0 (`LICENSE`, `NOTICE`). The bundled third-party
code is all MIT / BSD / Apache-2.0 (node-forge is used under BSD-3-Clause); the
complete list with licence texts is in `THIRD_PARTY_LICENSES.md`, generated from
the build. Bundled fonts (Arimo, Carlito, Tinos, Cousine, Caladea) are SIL Open
Font License 1.1, with licence texts in `dist/assets/OFL*.txt`. UI icons are Adobe
Spectrum 2 workflow icons (Apache-2.0).
