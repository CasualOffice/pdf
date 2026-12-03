# Changelog

All notable changes to `@casualoffice/pdf`. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versions follow
[Semantic Versioning](https://semver.org/) (pre-1.0: minor versions may break).

## [0.1.0] - unreleased

First npm release.

### Added

- Published ESM build: one file per entry point, shared code-split chunks,
  self-contained module workers (OCR, compress, scan) and WASM/fonts emitted as
  files referenced with `new URL(..., import.meta.url)`. Verified in Vite, Next.js
  (app router, Turbopack) and webpack 5 on every release.
- `@casualoffice/pdf/style.css` (all styles), `@casualoffice/pdf/theme.css`
  (tokens only) and `@casualoffice/pdf/styled` (main entry with the stylesheet
  auto-imported).
- Type declarations for every entry point.
- `THIRD_PARTY_LICENSES.md`, generated from the build, plus the OFL font licences.
- `casual-pdf-mcp` bin: the headless MCP server.

### Changed

- Third-party dependencies are bundled; the only peers are `react`, `react-dom`,
  `yjs` and `@hocuspocus/provider` (now a required peer so every bundler can
  resolve the lazy collab import).
- `/sign` resolves the `@signpdf` CommonJS exports under any bundler interop and
  needs no `Buffer` global.
