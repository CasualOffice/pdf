// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * INDEPENDENT post-redaction check (audit SEC-1). After any redaction the output
 * is re-opened with PDFium — a different parser from the lopdf core and pdf-lib
 * that produced it — and every marked page is inspected for anything still
 * intersecting a mark:
 *
 *   - text: every non-blank character whose box overlaps a mark,
 *   - annotations (incl. form widgets, links, popups) whose /Rect overlaps,
 *   - images: image objects overlapping a mark, and Form XObjects overlapping a
 *     mark that contain an image anywhere inside.
 *
 * The caller flattens every page this reports (and re-checks; a page that still
 * leaks after flattening aborts the redaction). Pure over a PDFium handle so it
 * runs in Node tests and the browser alike.
 */

/** A mark in PDF user space (bottom-left origin, points). */
export interface UserRectOnPage {
  pageIndex: number;
  left: number;
  bottom: number;
  right: number;
  top: number;
}

export interface RedactionLeak {
  pageIndex: number;
  kind: 'text' | 'annotation' | 'image';
  detail: string;
}

/** The PDFium functions the check needs (cwrapped @embedpdf/pdfium module). */
export interface CheckPdfium {
  pdfium: { _malloc(n: number): number; _free(p: number): void; HEAPU8: Uint8Array };
  FPDF_LoadMemDocument(data: number, size: number, password: string): number;
  FPDF_CloseDocument(doc: number): void;
  FPDF_LoadPage(doc: number, index: number): number;
  FPDF_ClosePage(page: number): void;
  FPDFText_LoadPage(page: number): number;
  FPDFText_ClosePage(textPage: number): void;
  FPDFText_CountChars(textPage: number): number;
  FPDFText_GetUnicode(textPage: number, index: number): number;
  FPDFText_GetCharBox(textPage: number, index: number, l: number, r: number, b: number, t: number): boolean;
  FPDFPage_GetAnnotCount(page: number): number;
  FPDFPage_GetAnnot(page: number, index: number): number;
  FPDFPage_CloseAnnot(annot: number): void;
  FPDFAnnot_GetRect(annot: number, rect: number): boolean;
  FPDFAnnot_GetSubtype(annot: number): number;
  FPDFPage_CountObjects(page: number): number;
  FPDFPage_GetObject(page: number, index: number): number;
  FPDFPageObj_GetType(obj: number): number;
  FPDFPageObj_GetBounds(obj: number, l: number, b: number, r: number, t: number): boolean;
  FPDFFormObj_CountObjects(obj: number): number;
  FPDFFormObj_GetObject(obj: number, index: number): number;
}

const OBJ_IMAGE = 3;
const OBJ_FORM = 5;
const EPS = 0.01;

function overlaps(l: number, b: number, r: number, t: number, m: UserRectOnPage): boolean {
  const L = Math.min(l, r), R = Math.max(l, r), B = Math.min(b, t), T = Math.max(b, t);
  return L < m.right - EPS && R > m.left + EPS && B < m.top - EPS && T > m.bottom + EPS;
}

function formHasImage(p: CheckPdfium, form: number, depth: number): boolean {
  if (depth > 8) return true; // fail closed on pathological nesting
  const n = p.FPDFFormObj_CountObjects(form);
  for (let i = 0; i < n; i++) {
    const o = p.FPDFFormObj_GetObject(form, i);
    if (!o) continue;
    const t = p.FPDFPageObj_GetType(o);
    if (t === OBJ_IMAGE) return true;
    if (t === OBJ_FORM && formHasImage(p, o, depth + 1)) return true;
  }
  return false;
}

/**
 * Inspect `bytes` for anything left under the marks. `skipImagesOn` = pages that
 * were flattened (their full-page image is the redaction itself). Throws if the
 * output can't be opened — the caller treats that as a failed redaction.
 */
export function findRedactionLeaks(
  p: CheckPdfium,
  bytes: Uint8Array,
  marks: UserRectOnPage[],
  opts: { skipImagesOn?: Iterable<number> } = {},
): RedactionLeak[] {
  const skip = new Set(opts.skipImagesOn ?? []);
  const byPage = new Map<number, UserRectOnPage[]>();
  for (const m of marks) byPage.set(m.pageIndex, [...(byPage.get(m.pageIndex) ?? []), m]);
  const heap = p.pdfium;
  const ptr = heap._malloc(bytes.length);
  heap.HEAPU8.set(bytes, ptr);
  const doc = p.FPDF_LoadMemDocument(ptr, bytes.length, '');
  if (!doc) {
    heap._free(ptr);
    throw new Error('The redacted file could not be re-opened for verification.');
  }
  const buf = heap._malloc(32);
  const leaks: RedactionLeak[] = [];
  try {
    for (const [pi, rects] of byPage) {
      const page = p.FPDF_LoadPage(doc, pi);
      if (!page) throw new Error(`Could not re-open page ${pi + 1} for verification.`);
      try {
        // ── text ──
        const tp = p.FPDFText_LoadPage(page);
        if (tp) {
          try {
            const n = p.FPDFText_CountChars(tp);
            let found = '';
            for (let i = 0; i < n; i++) {
              const u = p.FPDFText_GetUnicode(tp, i);
              if (u <= 0x20 || u === 0xa0 || u === 0xfffe || u === 0xffff) continue;
              if (!p.FPDFText_GetCharBox(tp, i, buf, buf + 8, buf + 16, buf + 24)) continue;
              const d = new Float64Array(heap.HEAPU8.buffer.slice(buf, buf + 32));
              const [l, r, b, t] = [d[0], d[1], d[2], d[3]];
              if (rects.some((m) => overlaps(l, b, r, t, m))) found += String.fromCodePoint(u);
            }
            if (found) leaks.push({ pageIndex: pi, kind: 'text', detail: `${found.length} character(s)` });
          } finally {
            p.FPDFText_ClosePage(tp);
          }
        }
        // ── annotations / widgets / links ──
        const na = p.FPDFPage_GetAnnotCount(page);
        for (let i = 0; i < na; i++) {
          const a = p.FPDFPage_GetAnnot(page, i);
          if (!a) continue;
          try {
            if (!p.FPDFAnnot_GetRect(a, buf)) continue;
            const f = new Float32Array(heap.HEAPU8.buffer.slice(buf, buf + 16)); // left, top, right, bottom
            if (rects.some((m) => overlaps(f[0], f[3], f[2], f[1], m))) {
              leaks.push({ pageIndex: pi, kind: 'annotation', detail: `subtype ${p.FPDFAnnot_GetSubtype(a)}` });
            }
          } finally {
            p.FPDFPage_CloseAnnot(a);
          }
        }
        // ── images ──
        if (!skip.has(pi)) {
          const no = p.FPDFPage_CountObjects(page);
          for (let i = 0; i < no; i++) {
            const o = p.FPDFPage_GetObject(page, i);
            if (!o) continue;
            const t = p.FPDFPageObj_GetType(o);
            if (t !== OBJ_IMAGE && t !== OBJ_FORM) continue;
            if (!p.FPDFPageObj_GetBounds(o, buf, buf + 4, buf + 8, buf + 12)) continue;
            const f = new Float32Array(heap.HEAPU8.buffer.slice(buf, buf + 16)); // l, b, r, t
            if (!rects.some((m) => overlaps(f[0], f[1], f[2], f[3], m))) continue;
            if (t === OBJ_IMAGE || formHasImage(p, o, 0)) {
              leaks.push({ pageIndex: pi, kind: 'image', detail: t === OBJ_IMAGE ? 'image' : 'image inside a grouped graphic' });
            }
          }
        }
      } finally {
        p.FPDF_ClosePage(page);
      }
    }
  } finally {
    heap._free(buf);
    p.FPDF_CloseDocument(doc);
    heap._free(ptr);
  }
  return leaks;
}

/** The text currently under the marks (whole words around any marked
 *  character), per page — used to scrub the same words from document metadata
 *  and bookmark titles. */
export function textUnderMarks(p: CheckPdfium, bytes: Uint8Array, marks: UserRectOnPage[]): string[] {
  const byPage = new Map<number, UserRectOnPage[]>();
  for (const m of marks) byPage.set(m.pageIndex, [...(byPage.get(m.pageIndex) ?? []), m]);
  const heap = p.pdfium;
  const ptr = heap._malloc(bytes.length);
  heap.HEAPU8.set(bytes, ptr);
  const doc = p.FPDF_LoadMemDocument(ptr, bytes.length, '');
  if (!doc) {
    heap._free(ptr);
    return [];
  }
  const buf = heap._malloc(32);
  const out: string[] = [];
  try {
    for (const [pi, rects] of byPage) {
      const page = p.FPDF_LoadPage(doc, pi);
      if (!page) continue;
      const tp = p.FPDFText_LoadPage(page);
      try {
        if (!tp) continue;
        const n = p.FPDFText_CountChars(tp);
        let cur = '';
        let hit = false;
        const flush = () => {
          if (hit && cur.trim()) out.push(cur.trim());
          cur = '';
          hit = false;
        };
        for (let i = 0; i < n; i++) {
          const u = p.FPDFText_GetUnicode(tp, i);
          if (u <= 0x20 || u === 0xa0) { flush(); continue; }
          cur += String.fromCodePoint(u);
          if (p.FPDFText_GetCharBox(tp, i, buf, buf + 8, buf + 16, buf + 24)) {
            const d = new Float64Array(heap.HEAPU8.buffer.slice(buf, buf + 32));
            if (rects.some((m) => overlaps(d[0], d[2], d[1], d[3], m))) hit = true;
          }
        }
        flush();
      } finally {
        if (tp) p.FPDFText_ClosePage(tp);
        p.FPDF_ClosePage(page);
      }
    }
  } finally {
    heap._free(buf);
    p.FPDF_CloseDocument(doc);
    heap._free(ptr);
  }
  return [...new Set(out)];
}
