# Architecture

High-fidelity PDF viewer/editor across **web, desktop, and embed**, reusing internal infra (`collab`, `desktop`, `design-system`) and MIT/Apache OSS. This doc is the system design; feature-to-block mapping is in `FEATURES.md`, the bar is in `BENCHMARK.md`.

---

## 1. Guiding principles

1. **One engine: PDFium, everywhere.** Web = PDFium-WASM (via EmbedPDF). Desktop = PDFium native (via `pdfium-render`). Heavy worker = a Rust crate that targets both. → identical fidelity (gate UX-F1), one set of bugs.
2. **CRDT overlay, immutable base.** The PDF page content for a given version is immutable, content-addressed bytes. Everything *editable collaboratively* (annotations, comments, form values, signing state) lives in a **Yjs document**. We never try to CRDT-merge raw PDF bytes.
3. **Reuse before build.** `collab` (Yjs/Hocuspocus), `desktop` (Tauri), `design-system` (UI) are taken as-is. We add a PDF app + a Rust crate, nothing more at the platform layer.
4. **Headless core, swappable UI.** EmbedPDF headless gives us the engine + interaction primitives; our UI is ours (design-system), so we own the "polished" UX bar.
5. **Incremental update on write — where it matters.** Signing appends an incremental update (originals preserved, signatures stay valid). Most other byte-level operations currently rewrite the file (see §3b); a certified document warns before that happens.

---

## 2. The two tiers of "editing" (scope honesty)

| Tier | What it means | Difficulty | Plan |
|---|---|---|---|
| **Tier 1 — Overlay/structure editing** | Annotate, comment, fill forms, sign, redact, page ops (reorder/rotate/insert/delete/merge/split), header/footer/watermark, flatten | Tractable with EmbedPDF + pdf-lib + pdfium-render | **This is v1 "full-featured editor."** |
| **Tier 2 — Body-text editing w/ reflow** | Edit existing paragraph text and reflow layout like a word processor | Adobe's moat; PDF isn't a reflowable format | **Stretch.** Approach later via a `document`-style hidden-model + repaint, scoped to simple cases. Not v1. |

We will **not** market Tier 1 as Tier 2. v1 is a best-in-class annotate/forms/sign/page editor.

---

## 2b. Modes & surfaces (one core, configured)

The product ships across **3 surfaces**, runs in **3 modes**, **with or without** a collab server — but it is **one codebase**. Surface, mode, and collab are independent configuration of the same `@casualoffice/pdf` core, never separate builds or forks.

**Surfaces** (where the core runs):
- **Desktop** — Tauri 2 shell, offline-first, heavy ops via the *native* Rust core.
- **Web app** — browser SPA, heavy ops via the *WASM* Rust core in a worker.
- **Embeddable SDK** — `@casualoffice/pdf` dropped into `drive`, `site`, or third-party hosts.

**Modes** (a runtime capability flag — what the user may do):
- **View** — read-only: render, scroll, search, print, follow links. No mutation of the overlay.
- **Edit** — direct manipulation: annotations, forms, page ops, sign — changes apply to the overlay immediately.
- **Suggest** — *proposals*: every edit is recorded as a **pending suggestion** (author-tagged), surfaced for an owner/editor to **accept** (apply → bake on export) or **reject** (discard). Google-Docs-style "suggesting" / tracked changes, for PDF markup.

**Collab** (orthogonal to mode — single-user vs multiplayer):
- **Off (solo):** one user, no server. A local Y.Doc still carries comments, suggestions and signing state. Persistence today is the **bytes**: the web app snapshots the exported PDF to IndexedDB for crash recovery (`apps/web/src/recovery.ts`), desktop uses the shell's recovery sidecar. (Per-document `y-indexeddb` persistence of the overlay is deferred.) All three modes still function.
- **On (co-editing):** attach `HocuspocusProvider` → `services/collab`. Adds presence, live cursors, and shared suggestions over the **same** Y.Doc. Nothing else changes.

```text
         View      Edit      Suggest
Desktop   ✓         ✓         ✓        ← same web build in the Tauri webview, local or collab
Web app   ✓         ✓         ✓        ← WASM Rust core, local or collab
SDK       ✓         ✓         ✓        ← host-embedded, local or collab
                                         × collab {off | on} for every cell
```

**SDK surface (the single API for all of the above):**
```ts
<CasualPdf
  src={bytes}
  mode="view" | "edit" | "suggest"
  collab={{ url, room, token }}   // omit → solo
  identity={{ name, color }}      // for presence + suggestion authorship
  role="viewer" | …               // clamps the allowed modes (UI); the server enforces
/>
```

**How "suggest" is modeled (unifies comments + suggestions + tracked changes):** every editable entry in the Yjs overlay carries `state: 'applied' | 'suggested'`, plus `author` and `reviewedBy`. Edit mode writes `applied`; **Suggest mode writes `suggested`**; Accept flips `suggested → applied` (bakes at export); Reject removes it. View mode renders the layer read-only. One mechanism, three behaviors — no separate "track changes" subsystem.

**Rights → mode (server-enforced when collab on, gate UX-S4):** `viewer → View`, `commenter/suggester → Suggest`, `editor → Edit`, `signer → sign`. A view/suggest link gets a **read-only or suggest-scoped** Yjs connection from `services/collab`, so the mode can't be escalated client-side.

---

## 3. System layers

```text
┌───────────────────────────────────────────────────────────────────────┐
│  Host app  apps/web (editor, /app/)  ·  apps/site (website, /)          │
│  App shell: ☰ menu, Open/Download, Tools hub, dialogs, recovery, Share  │
├───────────────────────────────────────────────────────────────────────┤
│  UI — Acrobat-style workspace  (packages/pdf-sdk/src/ui/chrome.tsx)     │
│  top bar · All tools panel · quick tools · right rail · context menus   │
│  · object bar · ⌘K palette · phone layout   (@schnsrw/design-system)    │
├───────────────────────────────────────────────────────────────────────┤
│  @casualoffice/pdf core                                                  │
│  • Viewer: EmbedPDF (PDFium-WASM) — render/scroll/zoom/tiling/thumbs     │
│  • Interaction: annotation/selection/form/history/export plugins         │
│  • Search controller · text-edit engine · image-edit engine              │
│  • Yjs overlay + bindings (annotations, forms, comments, signing)        │
│  • Write side: pdf-lib + @signpdf (PKCS#7) + PDFium page objects         │
│  • Workers: OCR (onnxruntime-web), compress, scan, PDFium engine         │
├──────────────────┬────────────────────────────────────────────────────┤
│ casual-pdf-core  │  Rust (lopdf) → WASM (lazy) + native                │
│                  │  char-level redaction · AES-256 restrict/protect ·   │
│                  │  unlock · security status                            │
├──────────────────┴────────────────────────────────────────────────────┤
│  Collab backend (services/collab, reused as-is): Yjs/Hocuspocus over WS, │
│  rooms, share tokens, read-only enforcement, /api/ai                     │
├───────────────────────────────────────────────────────────────────────┤
│  Runtimes:  Web (browser)  ·  Desktop (Tauri 2 shell, desk bridge)       │
└───────────────────────────────────────────────────────────────────────┘
```

### 3a. The UI layer — Acrobat-style workspace

The SDK renders the whole editor UI (`Viewer` in `packages/pdf-sdk/src/ui/chrome.tsx`); the host passes slots and actions in.

- **Top bar** — tool-set tabs (**All tools · Edit · Comment · Sign**), host start slot (logo, file name, dirty / signature badge), document title, **Search tools ⌘K** (`CommandPalette`, one command list shared with menus), presence, the View / Suggest / Edit `ModeSwitch` (+ a tinted canvas edge), host end slot (Share, Download, theme).
- **Left panel** — `AllToolsPanel`: the categorised list of every tool; picking one swaps the panel to that tool's contextual options (‹ back · title · ×). Host `actions` appear in their category.
- **Quick tools** — a floating vertical bar beside the page (Select, Comment, Highlight ▸, Draw ▸, Text, Sign ▸, ⋯) with flyouts (`PopMenu`); split tools remember the last sub-tool.
- **Right rail** — `RightRail`: panel icons (Find, Ask AI, comments & annotations, page thumbnails, bookmarks, properties, signatures) with page navigation and zoom docked at its bottom; one dock open at a time, docked beside the rail.
- **Context menus** — `ContextMenu` for the page, selected text, an annotation or a thumbnail (right-click, Shift+F10, long-press).
- **Object bar** — `AnnotationObjectBar` at the selected annotation (named colour swatches, properties, delete); placement via one floating mechanism (`ui/floating.ts`).
- **App menu** — `apps/web/src/Menu.tsx`: ☰ grouped into File / Edit / View / Pages / Protect / Help submenus (drill-in on phones), capped to the screen height.
- **Phone (≤ 40rem)** — bottom toolbar, bottom sheets, page pill, fit-width.
- **Tools hub** — `apps/web/src/tools/` (`registry.ts` → `ToolsHub.tsx`): each tool is one file with its own UI over a pure-bytes engine from `@casualoffice/pdf/tools/*`, with progress + cancel.

Read-only roles see edit tools disabled with a reason; picking a write tool in View switches to the granted write mode.

### 3b. Engines inside the SDK

| Engine | Where | What it does |
|---|---|---|
| **Search controller** | `search-controller.ts` | Streaming full-text search on PDFium's `searchAllPages` (engine worker): hits per page, listeners notified at most once per frame, cancel on new query, LRU cache, incremental narrowing, lazy per-document text index to skip pages that can't match. Replaces driving EmbedPDF's search plugin (O(n²) on large hit counts). |
| **Text edit** | `textedit-*.ts`, `RunEditor` in `chrome.tsx` | Runs grouped by baseline (`textedit-grouping.ts`), split into styled spans (`textedit-spans.ts`); one commit engine (`textedit-commit.ts`): direct (remove changed glyphs via PDFium + draw new spans with pdf-lib in matched faces, or rewrite in place) or overlay; font matching (`textedit-fonts.ts`: system font on desktop → bundled metric-compatible → Google Fonts → Noto); WYSIWYG contenteditable editor (`textedit-fontface.ts`); scanned-line edits via `scan-erase.ts` + `textedit-analyze.ts`. Detail: [`TEXT-EDITING.md`](./TEXT-EDITING.md). |
| **Image edit** | `imageedit-geometry.ts`, `imageedit-core.ts`, `imageedit-pdfium.ts`, `ui/image-edit.tsx` | PDFium page-object API: move / resize / rotate / flip / crop / replace / delete / extract existing images; Form-XObject images listed as locked. |
| **Redaction** | `redact.ts`, `redact-core.ts` → Rust `redact.rs` | Default char-level removal (content-stream walker, Type0/CID aware, descends into single-use Form XObjects; reports low-confidence pages, which are flattened); flatten mode rasterises the page inheriting MediaBox/CropBox/Rotate. |
| **Signing** | `sign.ts`, `verify.ts`, `signing.ts`, `signing-certificate.ts` | `@signpdf` + node-forge PKCS#7 as an incremental update (self-signed WebCrypto identity or user .p12); verifier checks digest + RSA signature; request-to-sign envelope over the Yjs `signing` map + certificate-of-completion page. |
| **OCR** | `ocr/` | PaddleOCR PP-OCRv5 mobile ONNX (det + multilingual rec) on onnxruntime-web in a Web Worker; own DB post-process + CTC decode; result written as an invisible text layer (render mode 3) with pdf-lib. Models cached in Cache Storage. |
| **Scan to PDF** | `tools/scan.ts`, `scan-raster.ts`, `scan.worker.ts` | Page-quad detection, homography warp with true aspect, enhancement modes, then optional OCR. |
| **Tools** | `tools/*.ts` | Pure bytes-in/bytes-out (pdf-lib, PDFium render, Rust core): split, compress (worker), crop, rotate, flatten, sanitize, layout (N-up, booklet, resize), page numbers, pages-mix, attachments, compare, security, print, PDF↔images, forms authoring/detection, links, outline. |
| **Read aloud** | `read-aloud-core.ts`, `ui/read-aloud.tsx` | Web Speech API, sentence by sentence, highlight from `extract.ts` run rects. |
| **Print** | `tools/print.ts`, `apps/web/src/PrintDialog.tsx` | Builds a print-ready PDF (range, N-up, paper fit, comments on/off) then prints via a hidden frame or the desktop shell's `print_pdf`. |
| **AI** | `ai/`, `mcp/` | Ask AI panel, tool bridge over `CasualPdfApi`, BM25 / hybrid retrieval, citations, PII detection; MCP stdio server. Detail: [`AI.md`](./AI.md). |

**Writes and incremental update.** Signing is a true incremental update (original bytes preserved). Most other byte-level operations (pdf-lib `save()`, PDFium `FPDF_SaveAsCopy`, redaction, OCR, tools) rewrite the file and therefore invalidate an existing signature; a certified document therefore opens with a "further edits will invalidate the signature" banner and drops to View after signing.

---

## 4. Document model (the editable overlay)

A PDF session = **immutable base bytes** + a **Yjs doc** describing edits.

```
Y.Doc
 ├─ meta            Y.Map     { title, baseVersionId, pageOrder: Y.Array }
 ├─ annotations     Y.Array<Y.Map>   each: {id, type, page, rect, props, author, createdAt}
 ├─ formValues      Y.Map     fieldName -> value
 ├─ comments        Y.Array<Y.Map>   threads anchored to {page, rect}; replies; resolved
 ├─ signing         Y.Map     { fields: Y.Array, status, order, audit: Y.Array }
 └─ awareness (transient)     cursors, selection, viewport, user identity/color
```

- **Render** = PDFium rasterizes base page; UI paints the annotation/comment/form layers from the Yjs stores on top.
- **Commit / export** = EmbedPDF's export plugin bakes annotations into the bytes (Download); signatures are an incremental update via `@signpdf`.
- **Byte-level edits** (text / image edits, redaction, page ops, OCR, tools) produce new bytes that are swapped in place (`openDocumentBuffer`, viewer kept mounted) and handed to the host via `onDocumentReplaced` / `onDocumentUpdated` for version undo and autosave. They are not yet CRDT operations — `meta.pageOrder` is defined but page ops act on the bytes.
- **Bindings** (implemented): `collab-binding.ts` (annotations ⇄ EmbedPDF plugin, reconcile-diff, echo guards, seed on first sync), `form-binding.ts` (form values), `comments.ts` / `use-comments.ts`, `signing.ts` / `use-signing.ts`; awareness carries name, colour, current page and cursor (`presence.ts`).

This split is what makes co-editing tractable: merging two `Y.Array` annotation inserts is conflict-free; merging two raw PDF byte streams is not.

---

## 5. The Rust core (`casual-pdf-core`)

One crate, two targets: `wasm32-unknown-unknown` (built by `tools/build-core-wasm.sh` into `packages/pdf-sdk/src/wasm/`, loaded lazily) and native (`rlib`).

What it actually does today (`crates/casual-pdf-core/src/`):

- **`redact.rs`** — char-level redaction over `lopdf`: walks content streams, drops only the glyphs whose box intersects a mark and rebuilds the show op as a `TJ` (survivors keep their positions, removed runs collapse to one advance); handles simple and Type0/Identity-CID fonts; descends into Form XObjects used exactly once; returns `low_confidence_pages` (undecodable fonts, shared/deep XObjects) which the app flattens instead.
- **`restrict.rs`** — AES-256 (V5/R6) encryption: permission restriction (empty open password + owner password + flags), password protection, unlock, security status.
- **`lib.rs` (native)** — `pdfium-render` page render + page count, used by the UX-F1 render-parity harness (`--example render_page`).
- `sign.rs` / `textedit.rs` — earlier experiments, not used by the app (signing is `@signpdf` in JS; text editing is PDFium-WASM via EmbedPDF).

Rendering, text extraction, search, text/image editing run on EmbedPDF's own PDFium-WASM (engine worker), not on this crate — so the web ships one PDFium. Native Tauri commands that call the crate from the desktop shell are not wired yet; the desktop runs the same WASM build in its webview.

---

## 6. Collaboration (reuse `services/collab`)

`services/collab` is a product-agnostic Yjs/Hocuspocus relay; the client owns the PDF binding.

- **Transport:** `attachCollab` (`collab.ts`) connects a `HocuspocusProvider` to `ws://host/yjs?room=…` (share token also passed as `?share=`). Enabled in the app when `VITE_COLLAB_WS_URL` (or a `?collab=` override) is set; the **Share** button (`ShareDialog.tsx`) mints a room and connects in place.
- **What syncs:** annotations, suggestions (accept / reject), form values, threaded comments, signing requests; presence avatars with page, and live cursors (`CursorLayer`).
- **Rights:** the server's `onAuthenticate` grants a role and a binary `readOnly`; the client receives the role from the host (`role` prop / `?role=`) and clamps modes (`modes.ts`) as defence-in-depth. A distinct server-side `signer` role was investigated and is not needed (signer = edit at the server).
- **Base bytes:** loaded from `src`; existing annotations are seeded into a fresh room on first sync. Server-side storage of base PDF versions (`CASUAL_FILE_EXT=.pdf`) is not used.
- **AI:** collab's `/api/ai` WebSocket holds the LLM tool loop for Ask AI ([`AI.md`](./AI.md)).

---

## 7. Desktop integration (reuse `services/desktop`)

Done and verified in the shell (`services/desktop`):

1. `scripts/build-pdf.sh` builds `apps/web` with `PAGES_BASE=./`; `copy-editors.sh` copies `dist/` to `apps/shell/public/pdf/`; mounted at `/pdf/index.html`.
2. `DocKind::Pdf` (`.pdf` association, title "PDF"), open-only launcher card, recents filter, drag-drop.
3. `apps/web/src/desk-bridge-bootstrap.ts` (`?desk=1` → `window.__deskApp__`) uses the same native commands as the Docs/Sheets bridges: chunked load, atomic chunked save, recovery, recents, `resolve_system_font` (genuine installed fonts for text edits), `print_pdf`, and the local-model `docops_llm_call` for Ask AI.

Not done: native Rust-core Tauri commands (the WASM core runs in the webview instead); a standalone desktop app with its own releases is in progress.

---

## 8. Repo layout (actual)

```text
pdf/
├── apps/
│   ├── web/                       # the editor (served at /app/; mounted at /pdf/ in desktop)
│   │   └── src/                   # App.tsx, Menu.tsx, dialogs, recovery, desk bridge, tools/
│   └── site/                      # the website (served at /), prerendered
├── packages/
│   └── pdf-sdk/                   # @casualoffice/pdf
│       └── src/                   # CasualPdf.tsx, modes.ts, ui/, tools/, ocr/, ai/, mcp/,
│                                  # textedit-*, imageedit-*, redact*, sign/verify/signing*,
│                                  # search-controller, collab*, comments, model, wasm/
├── crates/casual-pdf-core/        # Rust: redact.rs, restrict.rs (+ pdfium-render for parity)
├── tools/render-parity/           # UX-F1 harness, verify-*.mjs E2Es, *.test.ts, fixtures
├── vendor/design-system/          # @schnsrw/design-system submodule
└── docs/
```

- **Frontend stack:** React 18 + Vite + TS, `@schnsrw/design-system` tokens; app theme tokens in `apps/web/src/theme.css`.
- **Deploy:** GitHub Pages — `apps/site` at `/`, `apps/web` at `/app/` (`.github/workflows/deploy-pages.yml`).
- **SDK:** subpath exports per engine (`/sign`, `/verify`, `/ocr`, `/ai`, `/tools/*`, …); see [`packages/pdf-sdk/README.md`](../packages/pdf-sdk/README.md). npm publishing is in progress.

---

## 9. Data & control flow (open → edit → sign → export)

```text
Open:   src bytes ──▶ EmbedPDF PDFium-WASM (engine worker) ──▶ virtualized viewport
        Y.Doc (local, or collab WS) ──▶ comments / suggestions / signing / presence layers
Mark up: user action ──▶ EmbedPDF annotation plugin ──▶ binding ──▶ Yjs ──▶ peers
Edit bytes: text/image edit, redact, page op, OCR, tool ──▶ new bytes
        ──▶ openDocumentBuffer (in place) + onDocumentReplaced (version undo, autosave)
Sign:   @signpdf PKCS#7 incremental update ──▶ reload ──▶ verify badge
Export: export plugin bakes annotations ──▶ Download / print-ready PDF / desktop save
```

---

## 10. Key risks & mitigations

| Risk | Mitigation |
|---|---|
| WASM cold-start (UX-P1) | Lazy chunks (AI, signing, pdf-lib, OCR, core WASM load on first use); perf budget E2E (`verify-perf.mjs`) |
| Two PDFium copies on web | Avoided: all PDFium work uses EmbedPDF's engine; the Rust core is lopdf-only in WASM |
| Redaction that doesn't truly remove (UX-S5) | Char-level removal with self-reported low confidence → flatten; text-extraction assertions in CI |
| Signature interop (UX-S2) | OpenSSL verifies our CMS in CI (`verify-signature-openssl.mjs`), tamper unit test; Acrobat fixture still manual |
| Tier-2 scope creep | Explicitly out of v1; text editing is framed as line-level quick edits |
| Rights enforced only in UI | The collab room enforces `readOnly` server-side (UX-S4); the client clamp is defence-in-depth |
| Large documents | Streaming search controller, memoised near-page layers, byte-bounded version undo, closing replaced engine docs |
