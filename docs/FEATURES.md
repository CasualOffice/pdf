# Feature Map — must-haves → building blocks

Every required feature mapped to **what we reuse / which OSS provides it / what we build**, with its **status on `main`** (2026-12-03). "Build" means glue + UI, not a new engine. Licenses are MIT/Apache/BSD only (fonts OFL-1.1; see `RESEARCH.md`). Gate → test mapping: `BENCHMARK.md` §5.

Status legend: ✅ shipped · 🟡 partial · ⏳ not started / in progress on a branch.

## Status at a glance

| Area | Status | Notes |
|---|---|---|
| Viewer (render, scroll, zoom, search, thumbnails, bookmarks, spread, rotate, dark) | ✅ | streaming search controller; phone layout |
| Acrobat-style workspace (All tools, quick tools, right rail, context menus, ⌘K, grouped ☰ menu) | ✅ | `ui/chrome.tsx`, `apps/web/src/Menu.tsx` |
| Annotations, stamps, shapes, eraser, measure | ✅ | |
| Comments (threads, replies, @-mentions, resolve, anchors, markers) | ✅ | |
| Forms: fill, flatten, **Prepare a form** + auto-detect | ✅ | |
| Edit text (styled spans, WYSIWYG, matched fonts, Unicode, scanned lines) | ✅ | line-level, no reflow (Tier 2 later) |
| Edit images | ✅ | |
| Links + bookmarks editor | ✅ | |
| Redaction (char-level default, flatten mode, search/selection/AI marks) | ✅ | |
| E-signature, certified PKCS#7, verify, own .p12 | ✅ | |
| Request signatures (order, audit, certificate) | ✅ | needs a collab session to reach other signers |
| Page ops: organize, insert/merge, extract, watermark, header/footer, Bates | ✅ | |
| Tools hub (26 tools) | ✅ | see "Tools hub" below |
| OCR + Scan to PDF | ✅ | |
| Convert scan to editable (recreate / keep look / searchable) | ✅ | on device (PaddleOCR) |
| Extract tables (CSV / Markdown), PDF → Excel | ✅ | on device |
| Batch processing (one tool or an Action of ≤ 5 steps) | ✅ | on device, worker pool |
| Office ↔ PDF, PDF → PDF/A | 🟡 | needs the desktop app (LibreOffice) or a self-hosted `services/convert`; the public web editor has neither |
| PDF/A + PDF/UA validation | 🟡 | needs a self-hosted `services/convert` (veraPDF) |
| Website tool landing pages (37) + `?tool=` deep links | ✅ | `apps/site/src/tool-pages.ts`, `verify-tool-deeplinks` |
| Print with options, read aloud | ✅ | |
| Restrict permissions, protect, unlock | ✅ | |
| Co-editing, presence, cursors, suggestions, Share button | ✅ | needs a collaboration server (the public web editor has none); per-role invite links need server-minted tokens |
| Ask AI + MCP server | ✅ | desktop or collab runtime only |
| Autosave / crash recovery | ✅ | bytes snapshot (web), shell sidecar (desktop) |
| npm SDK (`@casualoffice/pdf`) | 🟡 | built + consumer-tested in CI (`tools/sdk-consumers`), not published yet: use `pnpm -C packages/pdf-sdk pack` |
| Standalone desktop app (`apps/desktop`) | 🟡 | builds for Windows / macOS / Linux; no release published yet; also built into Casual Office desktop |

---

## Must-haves (from the brief)

### Modes: View / Edit / Suggest (all surfaces, collab optional)
- **One core, configured.** Every surface (desktop / web / SDK) runs **View** (read-only), **Edit** (direct), and **Suggest** (proposals accepted/rejected by an owner), **with or without** collab. See `ARCHITECTURE.md` §2b.
- **Built ✅:** a `mode` prop on the SDK; the Yjs overlay tags entries `state: applied | suggested` (Suggest writes `suggested`; Accept → `applied`; Reject → remove) with a Suggestions panel and a dashed on-canvas outline; View renders read-only. `role` clamps the allowed modes (`modes.ts`).
- **Reuse:** `services/collab` for the collab-on path. Solo persistence is the recovery bytes snapshot; overlay persistence via `y-indexeddb` is deferred.
- **Rights → mode** server-enforced: `viewer→View`, `commenter/suggester→Suggest`, `editor→Edit`, `signer→sign`.
- **Gates:** UX-S4 (mode can't be escalated client-side), UX-C* (when collab on).

### Co-editing (real-time collaborative editing)
- **Reuse:** `services/collab` (Yjs + Hocuspocus + WS) — unchanged.
- **Built ✅:** `Y.Doc` bindings for annotations (`collab-binding.ts`), forms (`form-binding.ts`), comments and signing over `HocuspocusProvider`; awareness for avatars, current page and live cursors; **Share** button starts a session in place. 2-client E2Es: `verify-collab-2client`, `-share`, `-forms`, `-signing`.
- **Gates:** UX-C1..C4. **Differentiator** — competitors charge for this or lack it.

### Public links (shareable view/comment/sign links)
- **Reuse:** collab share tokens + `resolveJoinRole()` (role + expiry + room binding + optional password) + share-link REST APIs.
- **Status 🟡:** the Share dialog gives an invite link to the room; server-side `readOnly` enforcement exists in collab. Per-role invite links (viewer / commenter / editor) need server-minted share tokens and are not built.
- **Gates:** UX-S4.

### Document signing — e-signature (visible)
- **OSS:** drawn/typed/uploaded signature → annotation; flatten via `pdf-lib` / `pdfium-render`.
- **Built ✅:** Sign dialog (draw / type), placement, baked on Download.
- **Gates:** UX-S1.

### Document signing — certified digital signature (PKCS#7)
- **OSS:** `@signpdf/signpdf` + `node-forge` (BSD-3) for detached CMS over ByteRange via incremental update; `pdf-lib` for placeholder + appearance; native path via Rust `cms`/`rsa`/`p256`. `pdfium-render` verifies on read.
- **Built ✅:** `sign.ts` signs as an incremental update with a stable self-signed identity (WebCrypto RSA-2048 + forge X.509; kept in the OS keychain on desktop, IndexedDB on web) or the user's own .p12/.pfx (read locally, never uploaded); `verify.ts` + the signature badge/dialog verify any PDF's signatures. The Rust/native signing path is not used.
- **Gates:** UX-S2 (validates in Acrobat), UX-S3 (tamper-evident).

### Signing workflows (request to sign, signing order, audit)
- **Reuse:** collab rooms + share tokens (one signer = one scoped link) + SQLite for state/audit.
- **Built ✅:** `signing.ts` over the Yjs `signing` map (recipients, parallel or sequential order, status, DocuSign-style audit trail), Signatures panel, certificate-of-completion page. Not built: email notifications, per-recipient field placement, reminders, AES/QES identity.
- **Gates:** UX-S1..S3.

### Reading rights / permissions ("reading reigns")
- **Two layers:**
  1. **App/room rights** — role-based access via collab (`viewer/commenter/editor/signer`), enforced server-side.
  2. **PDF-level permissions/encryption** — owner/user password, print/copy/edit flags, AES encryption via `lopdf` / `pdfium-render`.
- **Built ✅:** Restrict permissions (AES-256, empty open password + owner password + flags), Protect with password, Unlock (Rust core `restrict.rs`). Password-protected files open via an unlock form.
- **Gates:** UX-S4.

---

## Other essentials for production-grade PDF editing

### Viewing (the foundation)
- **OSS:** EmbedPDF (PDFium-WASM) — high-fidelity render, **virtualized** scroll, zoom/pan, rotate, fit modes, thumbnails, outline/bookmarks, text search + selection.
- **Gates:** UX-P1..P5, UX-F1.

### Annotations
- **OSS:** EmbedPDF annotation plugins (highlight, ink, note, shapes, text, stamp); persist into binary via `pdf-lib`.
- **Built ✅:** object bar at the selection, properties panel, marquee multi-select, copy/paste/duplicate, keyboard nudge, highlight / underline / strike-through / squiggly, notes, text boxes, ink, insert image.
- **Shipped (2026-12-02):** shapes beyond rect/ellipse/arrow — line, polyline, polygon, **cloud** (polygon with a cloudy /BE border), **callout** (FreeText + leader line), with fill / opacity / solid·dashed·cloudy line style; **stamps** — 8 standard + 4 dynamic (name + date/time) as *vector* appearances (one-page pdf-lib PDF → `EPDFAnnot_SetAppearanceFromPage`), custom image stamps (PNG/JPEG/SVG → PNG, per-user localStorage); **ink eraser** (partial = split strokes, or whole strokes; one undo step); **measure** distance/perimeter/area (LINE/POLYLINE/POLYGON with `LineDimension`/`PolyLineDimension`/`PolygonDimension` intents, value in /Contents, scale in custom data, FreeText label). No `/Measure` viewport dictionary yet (PDFium API gap) — other readers see the shape + label, not a live measurement. E2E `verify-stamps-shapes.mjs`, unit `verify-measure-shapes.test.ts`.
- **Gates:** UX-I1..I4, UX-P4.

### Forms (AcroForm)
- **OSS:** EmbedPDF form fill; `pdf-lib` read/fill/flatten fields (text/checkbox/radio/dropdown).
- **Built ✅:** fill via `@embedpdf/plugin-form`, flatten tool.
- **Prepare a form (authoring) — SHIPPED 2026-12-02:** place text / multi-line / checkbox / radio / dropdown / list / date / signature / reset-button fields (`pdf-lib` writer `packages/pdf-sdk/src/tools/form-author.ts`), auto-detect fields on flat forms from the rendered page + text labels (`tools/form-detect.ts`). Gate: `verify-form-authoring` (E2E) + `verify-form-authoring.test.ts`.

### Page operations
- **OSS:** `lopdf` / `pdfium-render` — reorder, rotate, insert, delete, merge, split, extract; `casual-pdf-core` worker runs these off-thread.
- **Built ✅:** Organize page grid (drag-reorder, multi-select, rotate, delete, extract, keyboard), Insert PDF (`merge.ts`), and the Tools hub split variants. Implemented in JS (PDFium-WASM page merge + pdf-lib), not the Rust core.

### Edit images (existing image objects) — SHIPPED 2026-12-02
- **OSS:** PDFium page-object API in the bundled PDFium-WASM (`FPDFPageObj_*`, `FPDFImageObj_*`, EmbedPDF's `EPDFImageObj_SetJpeg/SetPng`) — the same engine + in-place page-patch path as quick text edits.
- **Build:** `imageedit-geometry.ts` (pure matrix math: move / resize / rotate 90° / flip / crop-to-unit-square / fit-in-frame), `imageedit-core.ts` (list / transform / remove / replace / crop / extract on a PDFium handle — Node-testable), `imageedit-pdfium.ts` (browser glue, bounded decode), `ui/image-edit.tsx` (selection frame + handles, drag preview, bar, keyboard, context menu). Images inside Form XObjects are listed as **locked** with a plain-language reason (extract still works).
- **Gates:** `verify-edit-images.mjs` (E2E: move / resize / replace / delete / crop verified with PyMuPDF bboxes + image xref counts) + `verify-edit-images.test.ts` (geometry + real-PDFium engine).

### Redaction (true removal)
- **Built ✅:** mark areas, text selections, all search matches or AI-detected PII. Default **Remove text** mode: `casual-pdf-core` (`redact.rs`) removes only the intersecting glyphs (Type0/CID aware, single-use Form XObjects); pages it can't prove clean are flattened. **Flatten** mode rasterises the page (MediaBox/CropBox/Rotate preserved) for images/vectors.
- **Gates:** UX-S5 (verified by text-extraction assertion).

### Comments & review
- **Built ✅:** threaded comments (`comments.ts`) anchored to a page or a text-selection region, replies, @-mentions, resolve / reopen, on-page markers; sync over collab or a local doc. Not yet: anchors surviving page reorder.
- **Gates:** UX-C4.

### Watermark / header / footer / Bates numbering
- **OSS:** `pdf-lib` / `pdfium-render` stamping.
- **Built ✅:** `page-furniture.ts` + `PageFurnitureDialog.tsx`; page numbers as a separate tool.

### Export / print / download
- **Built ✅:** Download bakes annotations (EmbedPDF export plugin); desktop saves through the shell.
- **Gates:** UX-F2, UX-F3.
- **Shipped (2026-12-03): Print with options.** Dialog (all / current page / range · 1, 2 or 4 per sheet · fit to A4/Letter or actual size · comments on/off) → a print-ready PDF built on the device (`@casualoffice/pdf/tools/print`, pdf-lib, reuses `layout.ts` N-up placement; comments + form values flattened in) → browser print via a hidden frame (WebKit/Android: a tab), or the desktop shell's `print_pdf` command when present (falls back to webview print). Also "Save as print-ready PDF". Gate: `verify-phone-read-print.mjs` + `verify-read-print.test.ts`.

### Read aloud
- **Shipped (2026-12-03):** Web Speech API (`speechSynthesis`) — reads the current page or from the selection, one sentence per utterance, sentence highlighted on the page (from `extract.ts` run rects), continues to the next page; play/pause/stop, speed, voice (remembered per device); plain message when the browser has no voices. View menu, ⌘K, ⌘⇧U, page/text context menus, phone ⋯. On-device voices only.

### Versioning & autosave / recovery
- **Built ✅:** web: debounced IndexedDB snapshot of the bytes with Restore / Discard (`apps/web/src/recovery.ts`), dirty-state guard, version undo/redo stack (byte-bounded); desktop: chunked atomic save + recovery sidecar. Server-side versions in the collab blob host are not used.
- **Gates:** UX-I5.

---

### OCR and Scan to PDF — SHIPPED
- **OSS:** PaddleOCR PP-OCRv5 mobile ONNX models (Apache-2.0) on onnxruntime-web (MIT) in a Web Worker; own pre/post-processing (`ocr/engine.ts`).
- **Built:** scanned-document detection → "Make searchable"; invisible text layer via pdf-lib. **Scan to PDF** tool: camera/photos → page detection, perspective correction, deskew, enhancement, optional OCR (`tools/scan.ts`).
- **Gates:** `verify-ocr`, `verify-ocr-engine.test.ts`, `verify-scan-to-pdf`, `verify-scan.test.ts`.

### Tools hub — SHIPPED
One file per tool in `apps/web/src/tools/`, engines in `packages/pdf-sdk/src/tools/` (pure bytes, progress + cancel): Split (pages / bookmarks / size / half), Remove blank pages, Alternate & mix, N-up, Booklet, Resize pages, PDF → images, Images → PDF, Scan to PDF, Rotate, Crop (auto margins), Page numbers, Attachments, Flatten, Properties & clean-up (metadata, JavaScript, embedded files), Compress, Compare, Protect with password, Unlock, **Batch**, **Convert scan to editable**, **Extract tables**, **Word/Excel/PowerPoint → PDF**, **PDF → Word/Excel/PowerPoint** (Excel on device), **PDF → PDF/A**, **Validate PDF/A / PDF/UA**. The convert tools (`runsOn: 'converter'`) use LibreOffice in the desktop app or a self-hosted [`services/convert`](../services/convert/README.md) and say which before they start. Gates: `verify-tool-*`, `verify-page-tools-2`, `verify-compare.test.ts`, `verify-compress.test.ts`, `verify-batch`, `verify-scan-editable`, `verify-scan-tables`, `verify-table-detect.test.ts`, `verify-convert`, `verify-convert-client.test.ts`, `verify-convert-service.test.ts`, `verify-convert-docker` (with Docker).

### Ask AI + MCP — SHIPPED
Ask this PDF with citations, summaries, source highlight, PII detection (50 types) → redaction marks, form filling; desktop (local llama.cpp) or collab (`/api/ai`). MCP stdio server with 9 pure-bytes tools. See `AI.md`.

---

## Later / stretch (not v1)

| Feature | Status | Path |
|---|---|---|
| **True body-text editing + reflow (Tier 2)** | Not started (line-level quick edits shipped) | see `TEXT-EDITING.md` Options C/D |
| **PDF/A & Office conversion in the public web editor** | Not planned | would mean uploading files; available via the desktop app or a self-hosted converter |
| **Request signatures by email / link** | Not started | today signers are reached through a shared co-editing room only |
| **Mobile apps** | Planned (P2) | the web app already has a phone layout |

---

## Build-vs-reuse summary

| Layer | Source | Net new work |
|---|---|---|
| Render/view engine | EmbedPDF + PDFium (MIT/Apache) | config + UI |
| Binary write-side | pdf-lib + signpdf (MIT) | glue |
| Heavy ops | pdf-lib (most tools) + Rust/lopdf (redaction, encryption) + PDFium-WASM (text/image edit, render) | engines + the crate |
| OCR | PaddleOCR ONNX + onnxruntime-web | pipeline + text layer |
| Co-editing / presence | `services/collab` (reuse) | Y.Doc binding |
| Public links / rights / auth | `services/collab` (reuse) | role extension |
| Desktop shell / offline / recovery | `services/desktop` (reuse) | DocKind + bridge |
| UI components | `@schnsrw/design-system` (reuse) | the app UX |
| **Genuinely new** | — | **app UX, Yjs PDF model + bindings, Rust core, signing/redaction/text-edit/OCR flows** |
