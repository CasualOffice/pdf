# @casualoffice/pdf

The Casual PDF viewer/editor as an embeddable React component, plus the engines behind
it as lazy subpath modules. Apache-2.0.

> **Status:** consumed from source inside this monorepo (`main`/`types` point at
> `src/`). A built, published npm package is in progress and not released yet.

## Use

```tsx
import { CasualPdf, type CasualPdfApi } from '@casualoffice/pdf';

const api = useRef<CasualPdfApi | null>(null);

<CasualPdf
  src="/contracts/agreement.pdf"   // URL or blob: URL
  mode="edit"                      // 'view' | 'suggest' | 'edit'
  apiRef={api}                     // imperative API: download, getBytes, undo, …
  onEdited={() => setDirty(true)}
/>
```

Peer dependencies: `react` / `react-dom` (18 or 19), `yjs` (required — the overlay is a
Y.Doc even when solo) and `@hocuspocus/provider` (optional — only for co-editing).

## Props (main ones)

All props are typed in [`src/modes.ts`](src/modes.ts) (`CasualPdfProps`).

| Prop | Purpose |
|---|---|
| `src` | The PDF to open |
| `mode`, `onModeChange` | View / Suggest / Edit |
| `role` | Host-provided role; clamps the allowed modes |
| `collab`, `identity` | Co-editing room (`{ url, room, token }`) and the local user's name/colour; omit `collab` for solo |
| `apiRef` | Receives the imperative `CasualPdfApi` |
| `onEdited`, `onDocumentReplaced`, `onDocumentUpdated` | Dirty flag and byte-level changes (for undo stacks / autosave) |
| `onUndo`, `onRedo`, `hostHistory`, `onHistoryChange` | Host-owned version history |
| `actions` | Extra host commands (appear in All tools and ⌘K) |
| `headerStart`, `headerTitle`, `headerEnd` | Slots in the top bar |
| `initialTask`, `initialViewState` | Start in a task / restore zoom, page and layout |
| `aiPanel` | Content of the Ask AI panel (e.g. `AiPanel` from `/ai`) |
| `onRequestOpen`, `onPasswordAccepted` | Open-file and unlock hooks |

## Subpath modules

Each is loaded only when imported. Most work on raw bytes (`Uint8Array` in, out) and
need no UI.

| Import | What it does |
|---|---|
| `@casualoffice/pdf/sign`, `/verify`, `/signing-certificate` | PKCS#7 signing (self-signed or .p12), signature verification, signing-certificate page |
| `/restrict` | AES-256 permission restriction (Rust core, WASM) |
| `/merge`, `/page-furniture`, `/extract` | Merge PDFs; watermark / header & footer / Bates; text with coordinates |
| `/ocr` | PaddleOCR → invisible text layer |
| `/ai` | Ask AI panel, tool bridge, transports, PII detection |
| `/tools/*` | `split`, `split-more`, `pdf-to-images`, `images-to-pdf`, `scan`, `crop`, `rotate`, `flatten`, `sanitize`, `render`, `pageedit-util`, `compress`, `security`, `password-strength`, `compare`, `layout`, `print`, `pages-mix`, `attachments`, `bundled-fonts` |

The full list is the `exports` map in [`package.json`](package.json).

## MCP server

`pnpm --filter @casualoffice/pdf build:mcp` builds `dist/mcp/server.mjs` (bin
`casual-pdf-mcp`): a stdio MCP server with 9 pure-bytes tools (merge, watermark,
header/footer, Bates, sign, verify, detect PII, list / fill form fields). See
[`docs/AI.md`](../../docs/AI.md).
