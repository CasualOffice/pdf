// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * Page rendering for tool panels (crop preview, auto-trim): PDFium-WASM — the
 * same engine as the viewer (locked decision #1) — rendering arbitrary bytes
 * off-screen. Lazy subpath so the panels don't pull PDFium glue up front.
 */
export { renderPageRgba } from '../textedit-pdfium.ts';
