# Repository Overview

A map of this repo: what's here, how it's organized, how it builds and ships. Start here, then read the deeper docs.

## What this is

**Casual PDF** — a production-grade, high-fidelity PDF **viewer + editor** with real-time co-editing, e-signing, certified digital signatures, true redaction, OCR, a 25+ tool hub and an AI assistant. It runs on **web, desktop (Tauri), and embed** from one codebase. Reuse-first: built on sibling infra (`collab`, `desktop`, `design-system`) and MIT/Apache/BSD open source — not a from-scratch PDF engine.

> Status (2026-12-03): **shipping.** The editor is live at [pdf.casualoffice.org/app/](https://pdf.casualoffice.org/app/) and the website at [pdf.casualoffice.org](https://pdf.casualoffice.org), deployed on every push to `main`; the same build is bundled into the Casual Office desktop app. See [`ROADMAP.md`](./ROADMAP.md) for what's done, in progress and next.

## The one decision

**PDFium is the single rendering/editing engine across every runtime** — web (EmbedPDF, PDFium-WASM), desktop (`pdfium-render`, native), and a shared Rust core (`casual-pdf-core`, compiles to both). One engine → identical fidelity everywhere (gate UX-F1, checked in CI). Editable state is a **Yjs CRDT overlay** on top of **immutable PDF bytes**.

## Directory map

```text
pdf/
├── README.md               # what it does, honest limits, develop, layout
├── CLAUDE.md               # working rules + locked decisions + status log
├── CONTRIBUTING.md         # how to work in this repo, gates, conventions
├── LICENSE · NOTICE        # Apache-2.0 + third-party inventory
├── apps/
│   ├── web/                # the editor (Vite + React 18 + TS): App shell, menus, dialogs,
│   │   └── src/tools/      #   the Tools hub (one file per tool) + desk-bridge-bootstrap.ts
│   └── site/               # the website (prerendered React, SEO/GEO files, real screenshots)
├── packages/
│   └── pdf-sdk/            # @casualoffice/pdf — the editor component + engines
│       └── src/            #   ui/ (workspace), tools/, ocr/, ai/, mcp/, textedit-*, imageedit-*,
│                           #   redact*, sign/verify, search-controller, collab-binding, …
├── crates/
│   └── casual-pdf-core/    # Rust (lopdf; pdfium-render for parity): redaction, encryption → wasm + native
├── tools/
│   ├── render-parity/      # UX-F1 harness + every verify-*.mjs E2E and *.test.ts unit test, fixtures
│   └── build-core-wasm.sh  # rebuild the Rust core into packages/pdf-sdk/src/wasm/
├── vendor/design-system/   # @schnsrw/design-system (git submodule, link: override)
├── scripts/check-links.sh  # local markdown link checker
├── docs/
│   ├── OVERVIEW.md         # ← you are here
│   ├── ARCHITECTURE.md     # system design, document model, engines, collab/desktop wiring
│   ├── FEATURES.md         # every feature → reuse / OSS / build, with its gate
│   ├── ROADMAP.md          # phases (done / in progress) + current priorities
│   ├── BENCHMARK.md        # competitive bar + UX-* gates → automated tests
│   ├── RESEARCH.md         # OSS survey + license table + competitive landscape
│   ├── TEXT-EDITING.md     # text-edit engine: scope, design, what shipped
│   └── AI.md               # Ask AI / MCP / RAG design and what shipped
└── .github/workflows/      # ci.yml, deploy-pages.yml
```

## Reading order

1. [`README.md`](../README.md) — what it does today.
2. **This file** — the map.
3. [`ARCHITECTURE.md`](./ARCHITECTURE.md) — how it all fits.
4. [`FEATURES.md`](./FEATURES.md) — feature → building block.
5. [`BENCHMARK.md`](./BENCHMARK.md) — the quality bar (UX-* gates) and their tests.
6. [`ROADMAP.md`](./ROADMAP.md) — what's done and what's next.
7. [`RESEARCH.md`](./RESEARCH.md) — why these libraries (with licenses).
8. [`CLAUDE.md`](../CLAUDE.md) — locked decisions + working rules.

## Modes & surfaces

One core, shipped three ways, run three modes, with collab optional — all from the **same codebase**.

- **Surfaces:** desktop (Tauri) · web app · embeddable SDK (`@casualoffice/pdf`).
- **Modes:** **View** (read-only) · **Edit** (direct changes) · **Suggest** (proposals an owner accepts/rejects — like Google Docs suggesting).
- **Collab:** **off** = solo single-user · **on** = co-editing via `services/collab` (enabled when a collab server URL is configured; the **Share** button starts a session).

Mode and collab are **independent runtime flags**, not separate builds. Full detail in [`ARCHITECTURE.md`](./ARCHITECTURE.md) §2b.

## Locked decisions (at a glance)

| # | Decision |
|---|---|
| 1 | PDFium is the single engine (web WASM / desktop native / shared Rust core) |
| 2 | CRDT overlay (Yjs) over immutable base bytes — never CRDT-merge raw PDF |
| 3 | Yjs is the CRDT (no Automerge/Loro/custom) |
| 4 | MIT / Apache-2.0 / BSD only — **no (A)GPL** (MuPDF excluded); OFL-1.1 for font assets |
| 5 | Reuse `services/collab` as-is for co-editing / links / rights |
| 6 | Reuse `services/desktop` (Tauri 2) — `DocKind::Pdf` |
| 7 | Standalone repo, built into the desktop shell; publish `@casualoffice/pdf` |
| 8 | v1 = Tier 1 full editor (annotate/forms/sign/redact/page-ops); Tier 2 reflow later |
| 9 | One core × 3 surfaces × 3 modes (view/edit/suggest) × collab on/off — same codebase |

## CI & deployment

- **CI** (`.github/workflows/ci.yml`) runs on every push/PR to `main`:
  - **docs** — markdown lint + relative-link check.
  - **web** — install / lint / typecheck / build. Checkout uses `submodules: recursive` so `vendor/design-system` is present.
  - **rust** — `fmt` / `clippy -D warnings` / `test` / `wasm32` build.
  - **render-parity** — UX-F1 web (PDFium-WASM) vs native (`pdfium-render`) pixel diff, < 2 %.
  - **unit-tests** — `pnpm test:unit` (`tools/render-parity/*.test.ts`), the MCP stdio smoke test, redaction cover geometry.
  - **editor-tests** — ~50 Playwright E2Es (`verify-*.mjs`) against the built editor, including the perf budget. Gate → test map: [`BENCHMARK.md`](./BENCHMARK.md) §5.
- **Deploy** (`.github/workflows/deploy-pages.yml`) → GitHub Pages, **live on push to `main`** at [pdf.casualoffice.org](https://pdf.casualoffice.org):
  - the website (`apps/site`, `SITE_BASE=/`) at `/`, the editor (`apps/web`, `PAGES_BASE=/app/`) at `/app/`; old `/site/` links redirect to `/`.
  - repo variable **`PAGES_CUSTOM_DOMAIN` = `pdf.casualoffice.org`** → the workflow writes a `CNAME`; Pages source = GitHub Actions; HTTPS enforced.
  - deploy retries with backoff on transient Pages backend failures.
- **Desktop** — `services/desktop`'s `scripts/build-pdf.sh` builds `apps/web` with `PAGES_BASE=./` and copies `dist/` into the shell at `/pdf/`.
