# Roadmap

Phased build, reuse-first. Each phase lists scope, what it reuses, and the **ship gates** (from `BENCHMARK.md`) it must clear. Status is as of **2026-12-03** on `main`; the detailed history is the status log in [`CLAUDE.md`](../CLAUDE.md).

Legend: ✅ done · 🟡 partly done · ⏳ in progress on a branch / not started.

---

## Current priorities

What is being worked on next, in order.

| Priority | Item | Status |
|---|---|---|
| **P0** | Publish `@casualoffice/pdf` on npm | 🟡 built + consumer-tested in CI (`tools/sdk-consumers`); not published yet (use `pnpm -C packages/pdf-sdk pack`) |
| **P0** | Standalone desktop app releases (`apps/desktop`) | 🟡 app builds; no release published yet. Also ships inside the Casual Office desktop app |
| **P0** | Compatibility + security testing (real-world PDF corpus, hostile files, fuzzing) | ✅ see [`SECURITY.md`](SECURITY.md), [`COMPATIBILITY.md`](COMPATIBILITY.md) |
| **P0** | SEO tool pages on the website (one page per tool) | ✅ 37 pages, each with a `?tool=` deep link (`verify-tool-deeplinks`) |
| **P1** | Image / object editing beyond images (vector objects, text boxes as objects) | 🟡 images shipped |
| **P1** | PDF/A output + PDF/A / PDF/UA validation | 🟡 shipped via the desktop app (LibreOffice) or a self-hosted `services/convert` (veraPDF); not in the public web editor |
| **P1** | Advanced text editing (paragraph reflow, font re-subsetting — `TEXT-EDITING.md` C/D) | 🟡 line-level shipped |
| **P1** | Office ↔ PDF conversion | 🟡 shipped via the desktop app or a self-hosted `services/convert`; PDF → Excel on device |
| **P1** | Request signatures by email / invite link | ⏳ today only within a co-editing session |
| **P2** | Mobile apps / installable PWA (the web app already has a phone layout) | ⏳ |
| **P2** | Batch processing across many files | ✅ one tool or an Action of ≤ 5 steps, on device |

Also shipped: Convert scan to editable (on device), Extract tables to CSV / Markdown.

---

## Phase 0 — Scaffold & spike ✅

- [x] Repo scaffold: `apps/web` (Vite + React + TS), `packages/pdf-sdk`, `crates/casual-pdf-core`, pnpm + Cargo workspaces.
- [x] EmbedPDF (PDFium-WASM) wired in React.
- [x] `casual-pdf-core` compiling to `wasm32` and native.
- [x] `@schnsrw/design-system` as a `vendor/` submodule.
- [x] **UX-F1** render-parity harness + CI job (web vs native diff 0.217 % < 2 %).

**Gates:** UX-F1 ✅, UX-P1/P2 basic ✅.

## Phase 1 — Production viewer ✅

- [x] Virtualized rendering + tiling, fit modes, zoom presets, rotate, page nav, two-page spread, scroll direction, pan, full screen, thumbnails, text selection.
- [x] **Streaming search controller** (`search-controller.ts`) — fast on 500-page documents; search works after in-place document swaps (`verify-search-after-textedit`).
- [x] **Acrobat-style workspace** (supersedes the earlier tool-strip and task-tab layouts): top bar with All tools · Edit · Comment · Sign tabs, **All tools** panel, floating quick tools, right rail with page nav + zoom, context menus (right-click / Shift+F10 / long-press), ⌘K command palette, ☰ menu grouped File / Edit / View / Pages / Protect / Help, phone layout (bottom toolbar + sheets) at ≤ 40rem. Neutral chrome + blue accent, WCAG 2.2 AA tokens.
- [x] Open / Download / Print, drag-and-drop, welcome screen, open-error handling (password, damaged, missing).
- [x] Bookmarks panel **and editor**; links (add / edit / follow).
- [x] View state (zoom, rotation, spread, position) survives edits.
- [x] Read aloud; print with options.
- [x] Desktop integration — `DocKind::Pdf`, desk bridge, native open/save/recovery/print/fonts (in `services/desktop`). Windowed round-trip smoke test still manual.

**Gates:** UX-P1..P3, UX-P5, UX-I2, UX-I6, UX-F1 — see `BENCHMARK.md` §5.

## Phase 2 — Annotation editor ✅

- [x] Highlight / underline / strike-through / squiggly, notes, text boxes, ink + **eraser**, shapes (rect, ellipse, line, arrow, polyline, polygon, cloud, callout), **stamps** (standard, dynamic, custom image), **measure** (distance / perimeter / area), insert image.
- [x] Object bar + properties panel, marquee multi-select, copy / paste / duplicate, keyboard nudge, undo / redo.
- [x] Form fill + flatten; **Prepare a form** (author fields) + auto-detect on flat forms.
- [x] **Edit text** — styled spans, WYSIWYG editor, matched fonts (bundled / Google Fonts / system / Noto), Unicode, scanned (OCR) lines. Line-level; no reflow.
- [x] **Edit images** — move, resize, crop, rotate, flip, replace, delete, extract.
- [x] Autosave + crash recovery (UX-I5).
- [ ] Snap-to-align while moving.

**Gates:** UX-I1..I3, UX-I5, UX-P4 (not automated), UX-F2 (partial).

## Phase 3 — Co-editing, comments, links 🟡

- [x] Y.Doc bindings to `services/collab`: annotations, forms, comments, signing; presence avatars with page; live cursors.
- [x] Suggest mode: proposals with accept / reject + on-canvas outline.
- [x] Threaded comments: replies, @-mentions, resolve, region anchors, on-page markers.
- [x] **Share** button — start a session in place, invite link.
- [x] Role → mode clamp in the client; server enforces `readOnly`.
- [ ] Per-role invite links (server-minted share tokens).
- [ ] Comment anchors that survive page reorder.
- [ ] Solo overlay persistence (`y-indexeddb`); collab-aware undo (UX-I4).
- [ ] Offline → online merge test (UX-C3).

**Gates:** UX-C1, UX-C2, UX-C4 ✅ (automated); UX-C3, UX-S4 server-side ⏳.

## Phase 4 — Signing & rights ✅

- [x] E-signature (draw / type) baked on save.
- [x] Certified PKCS#7 (self-signed identity or own .p12 / .pfx), incremental update; verifier + details dialog; OpenSSL interop test.
- [x] Request signatures: recipients, parallel / sequential order, audit trail, certificate of completion (over collab).
- [x] Restrict permissions, Protect with password, Unlock (AES-256, Rust core).
- [ ] Email notifications, per-recipient field placement, AES / QES identities.
- [ ] Acrobat-validation fixture in CI (OpenSSL covers interop today).

**Gates:** UX-S1, UX-S2 (OpenSSL), UX-S3, UX-S5 ✅.

## Phase 5 — Heavy ops & page management ✅

- [x] Organize (reorder, rotate, delete, extract), Insert PDF.
- [x] Redaction: char-level removal by default (Rust core), flatten mode, by area / selection / search / AI.
- [x] Watermark, header & footer, Bates, page numbers.
- [x] OCR (PaddleOCR, Web Worker) — scanned PDFs made searchable.
- [x] Tools hub, 25+ tools: split (pages / bookmarks / size / half), remove blank, alternate & mix, N-up, booklet, resize, PDF ↔ images, Scan to PDF, rotate, crop, flatten, properties & clean-up, attachments, compress, compare, protect, unlock.
- [x] Ask AI (desktop + collab runtimes) and MCP server.

**Gates:** UX-S5, UX-P5 ✅.

## Phase 6 — Polish, embed, hardening 🟡

- [x] Perf budget E2E in CI (`verify-perf`), lazy-loaded heavy chunks, memory/leak loops.
- [x] Accessibility: keyboard map dialog, focus management, WCAG 2.2 AA tokens, keyboard E2E.
- [x] Website at `/` with prerendered SEO/GEO, real screenshots; editor at `/app/`.
- [x] SDK dependency shape: `yjs` required peer, `@hocuspocus/provider` optional peer.
- [ ] npm publish (P0), standalone desktop releases (P0), compat + security testing (P0), SEO tool pages (P0).
- [ ] i18n.

---

## Stretch (post-v1)

- **Tier 2** text editing with reflow (scoped, `TEXT-EDITING.md` Option D).
- PDF/A & PDF/UA (now P1).
- Office ↔ PDF conversion (now P1, in progress).

---

## Sequencing rationale

- **Viewer first** — fidelity + perf is the foundation everything paints on.
- **Single-user editing before collab** — get interaction right, then make it multiplayer (the Y.Doc model was defined early so collab was a binding, not a rewrite).
- **Signing after collab** — signing workflows lean on the same rooms and links.
- **Distribution now** — with the editor feature-complete for Tier 1, the next work is getting it into people's hands (npm, desktop releases, tool pages) and proving it on real-world and hostile files.
