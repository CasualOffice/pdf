// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * Tier-2 text editing via PDFium — the REAL engine (replaces the inadequate
 * lopdf Tj-rewrite). PDFium edits at the text-object level (FPDFText_SetText →
 * FPDFPage_GenerateContent → save), descends into Form XObjects, and handles
 * Type0/Type3 fonts — the things content-stream surgery can't. Validated in a
 * native spike (crates/casual-pdf-core/examples/edit_text.rs).
 *
 * On the web we need no second PDFium build and no Rust: the PDFium-WASM EmbedPDF
 * already loads exports the full edit API, and `@embedpdf/pdfium`'s `init()`
 * returns a wrapped module whose top level holds the cwrapped FPDF_* / PDFiumExt_*
 * callables and whose `.pdfium` member is the Emscripten module (heap + helpers).
 *
 * FONT CAVEAT (handled fail-closed by callers): embedded fonts are subsetted, so
 * typing a character the run's font doesn't already contain renders as .notdef.
 * Detection/substitution is layered on top; this module is the raw edit engine.
 */
import { init } from '@embedpdf/pdfium';
// Use the locally-bundled WASM asset so the browser can hit its HTTP cache
// (the viewer already fetches this file during render-engine init). The ?url
// Vite suffix emits the asset and returns its hashed public path.
import pdfiumWasmUrl from '@embedpdf/pdfium/pdfium.wasm?url';
import { groupTextRuns, joinPieces, type TextObjGeom } from './textedit-grouping';
import { buildSpans, type PdfTextSpan, type SpanStyle } from './textedit-spans';
import type { OutlineGlyph } from './textedit-sfnt';
import { classifyDecoration, frameBox, fromFrame, mapU, matrixInfo, stretchAlong, toFrame, type Decoration, type Matrix, type MatrixInfo } from './textedit-geom';

const FPDF_PAGEOBJ_TEXT = 1;
// Full rewrite (not FPDF_INCREMENTAL): the edited text replaces the original in
// the output rather than appending a superseding update, so the old text isn't
// left buried in the bytes (matches the native save_to_bytes() behaviour).
const FPDF_NO_INCREMENTAL = 2;

// PDF font descriptor flags (ISO 32000 Table 121; 1-based bit → value).
const FLAG_FIXED_PITCH = 1 << 0;
const FLAG_SERIF = 1 << 1;
const FLAG_ITALIC = 1 << 6;

/** The Emscripten heap helpers (on the wrapped module's `.pdfium`). */
interface Heap {
  _malloc(n: number): number;
  _free(p: number): void;
  HEAPU8: Uint8Array;
  stringToUTF16(s: string, ptr: number, maxBytes: number): void;
}

/** The wrapped PDFium module: cwrapped `FPDF_` / `PDFiumExt_` functions at the
 *  top level, the Emscripten module under `.pdfium`. Runtime shape; the published
 *  types don't declare the cwrapped members, so we assert this. */
export interface Pdfium {
  pdfium: Heap;
  PDFiumExt_Init(): void;
  FPDF_LoadMemDocument(data: number, size: number, password: string): number;
  FPDF_LoadPage(doc: number, index: number): number;
  FPDF_ClosePage(page: number): void;
  FPDF_CloseDocument(doc: number): void;
  FPDFText_LoadPage(page: number): number;
  FPDFText_ClosePage(textPage: number): void;
  FPDFPage_CountObjects(page: number): number;
  FPDFPage_GetObject(page: number, index: number): number;
  FPDFPageObj_GetType(obj: number): number;
  FPDFTextObj_GetText(obj: number, textPage: number, buffer: number, length: number): number;
  FPDFPageObj_GetBounds(obj: number, l: number, b: number, r: number, t: number): boolean;
  FPDFText_SetText(obj: number, wide: number): boolean;
  FPDFTextObj_GetFont(obj: number): number;
  FPDFTextObj_GetFontSize(obj: number, sizeOut: number): boolean;
  FPDFFont_GetFlags(font: number): number;
  FPDFFont_GetWeight(font: number): number;
  FPDFFont_GetBaseFontName(font: number, buffer: number, length: number): number;
  FPDFPageObj_GetMatrix(obj: number, matrixOut: number): boolean;
  FPDFPageObj_SetMatrix(obj: number, matrix: number): boolean;
  FPDFPageObj_Transform(obj: number, a: number, b: number, c: number, d: number, e: number, f: number): void;
  FPDFTextObj_GetTextRenderMode(obj: number): number;
  FPDFPageObj_GetFillColor(obj: number, r: number, g: number, b: number, a: number): boolean;
  FPDFPageObj_SetFillColor(obj: number, r: number, g: number, b: number, a: number): boolean;
  FPDFText_LoadStandardFont(doc: number, fontName: string): number;
  FPDFText_LoadFont(doc: number, data: number, size: number, fontType: number, cid: boolean): number;
  FPDFFont_GetFontData(font: number, buffer: number, length: number, outLength: number): boolean;
  FPDFFont_GetIsEmbedded(font: number): number;
  FPDFFont_GetGlyphWidth(font: number, glyph: number, fontSize: number, width: number): boolean;
  FPDFFont_GetGlyphPath(font: number, glyph: number, fontSize: number): number;
  FPDFGlyphPath_CountGlyphSegments(path: number): number;
  FPDFGlyphPath_GetGlyphPathSegment(path: number, index: number): number;
  FPDFPageObj_GetRotatedBounds(obj: number, quad: number): boolean;
  FPDFPageObj_GetStrokeColor(obj: number, r: number, g: number, b: number, a: number): boolean;
  FPDFPageObj_SetStrokeColor(obj: number, r: number, g: number, b: number, a: number): boolean;
  FPDFPageObj_GetStrokeWidth(obj: number, width: number): boolean;
  FPDFPageObj_SetStrokeWidth(obj: number, width: number): boolean;
  FPDFPageObj_SetIsActive(obj: number, active: boolean): boolean;
  FPDFTextObj_SetTextRenderMode(obj: number, mode: number): boolean;
  FPDFPage_InsertObjectAtIndex(page: number, obj: number, index: number): boolean;
  FPDFPath_CountSegments(path: number): number;
  FPDFPath_GetPathSegment(path: number, index: number): number;
  FPDFPath_GetDrawMode(path: number, fillMode: number, stroke: number): boolean;
  FPDFPathSegment_GetPoint(seg: number, x: number, y: number): boolean;
  FPDFPathSegment_GetType(seg: number): number;
  FPDFPageObj_CreateTextObj(doc: number, font: number, fontSize: number): number;
  FPDFPage_InsertObject(page: number, obj: number): void;
  FPDFPage_GenerateContent(page: number): boolean;
  PDFiumExt_OpenFileWriter(): number;
  FPDF_SaveAsCopy(doc: number, writer: number, flags: number): boolean;
  PDFiumExt_GetFileWriterSize(writer: number): number;
  PDFiumExt_GetFileWriterData(writer: number, buffer: number, size: number): number;
  PDFiumExt_CloseFileWriter(writer: number): void;
  // Page rendering (used to repaint ONE edited page instead of reloading the doc)
  FPDF_GetPageWidthF(page: number): number;
  FPDF_GetPageHeightF(page: number): number;
  FPDFPage_GetRotation(page: number): number;
  FPDFBitmap_Create(width: number, height: number, alpha: number): number;
  FPDFBitmap_FillRect(bitmap: number, left: number, top: number, width: number, height: number, color: number): void;
  FPDFBitmap_GetBuffer(bitmap: number): number;
  FPDFBitmap_GetStride(bitmap: number): number;
  FPDFBitmap_Destroy(bitmap: number): void;
  FPDF_RenderPageBitmap(bitmap: number, page: number, x: number, y: number, w: number, h: number, rotate: number, flags: number): void;
  // Whole-document reading (Compare tool)
  FPDF_GetPageCount(doc: number): number;
  FPDF_GetLastError(): number;
  FPDFText_CountChars(textPage: number): number;
  FPDFText_GetText(textPage: number, start: number, count: number, buffer: number): number;
  FPDFText_GetTextObject(textPage: number, index: number): number;
  FPDFText_GetCharOrigin(textPage: number, index: number, x: number, y: number): boolean;
  FPDFText_GetUnicode(textPage: number, index: number): number;
  FPDFText_IsGenerated(textPage: number, index: number): number;
}

let modulePromise: Promise<Pdfium> | null = null;
/** Drop the cached module after a WASM trap (its heap state is unknown). */
export function resetPdfium(): void {
  modulePromise = null;
}
export async function ensurePdfium(): Promise<Pdfium> {
  if (!modulePromise) {
    // Fetch the locally-bundled WASM. The render engine already fetched this
    // same URL so the browser HTTP cache serves it instantly on the second call.
    const p = (async () => {
      const wasmBinary = new Uint8Array(await (await fetch(pdfiumWasmUrl)).arrayBuffer());
      const wrapped = (await init({ wasmBinary } as Parameters<typeof init>[0])) as unknown as Pdfium;
      wrapped.PDFiumExt_Init();
      return wrapped;
    })();
    modulePromise = p;
    // On init failure (fetch/instantiate), clear the cached *rejected* promise so
    // the next call retries instead of returning the same rejection forever.
    // Guard by identity so we never null out a newer in-flight attempt.
    p.catch(() => { if (modulePromise === p) modulePromise = null; });
  }
  return modulePromise;
}

/** Warm up the PDFium WASM in the background (call when entering text-edit mode
 *  so the module is ready before the user clicks a run). */
export function preloadPdfium(): void {
  ensurePdfium().catch(() => { /* ignore — will retry on actual edit */ });
}

/** Read a text object's current text (UTF-16LE) via a text page. */
function readObjText(p: Pdfium, textPage: number, obj: number): string {
  const m = p.pdfium;
  // First call with null/0 returns the required size. PDFium may express this
  // in UTF-16 code units OR in bytes depending on build; we treat it as units
  // and allocate byteLen = need * 2 to be safe under either interpretation.
  const need = p.FPDFTextObj_GetText(obj, textPage, 0, 0);
  if (need <= 0) return '';
  const byteLen = need * 2;
  const buf = m._malloc(byteLen);
  try {
    // Pass byteLen (not need) so PDFium has the full buffer regardless of
    // whether it interprets the length as bytes or code units.
    p.FPDFTextObj_GetText(obj, textPage, buf, byteLen);
    const u16 = new Uint16Array(m.HEAPU8.buffer, buf, need);
    let s = '';
    for (let i = 0; i < u16.length; i++) {
      if (u16[i] === 0) break; // stop at null terminator, not at `need - 1`
      s += String.fromCharCode(u16[i]);
    }
    return s;
  } finally {
    m._free(buf);
  }
}

/** Write `text` as a NUL-terminated UTF-16LE buffer; returns a pointer to free. */
function allocUtf16(p: Pdfium, text: string): number {
  const bytes = (text.length + 1) * 2;
  const buf = p.pdfium._malloc(bytes);
  p.pdfium.stringToUTF16(text, buf, bytes);
  return buf;
}

/** Serialize the (edited) document to bytes via PDFium's file writer. */
export function saveDoc(p: Pdfium, doc: number): Uint8Array {
  const m = p.pdfium;
  const writer = p.PDFiumExt_OpenFileWriter();
  try {
    if (!p.FPDF_SaveAsCopy(doc, writer, FPDF_NO_INCREMENTAL)) throw new Error('FPDF_SaveAsCopy failed');
    const size = p.PDFiumExt_GetFileWriterSize(writer);
    const buf = m._malloc(size);
    try {
      p.PDFiumExt_GetFileWriterData(writer, buf, size);
      return m.HEAPU8.slice(buf, buf + size);
    } finally {
      m._free(buf);
    }
  } finally {
    p.PDFiumExt_CloseFileWriter(writer);
  }
}

/** Run `fn` with a loaded document + page, cleaning up all PDFium handles. */
export async function withPage<T>(
  src: Uint8Array,
  pageIndex: number,
  fn: (p: Pdfium, doc: number, page: number, textPage: number) => T | Promise<T>,
): Promise<T> {
  const p = await ensurePdfium();
  const m = p.pdfium;
  const srcPtr = m._malloc(src.length);
  m.HEAPU8.set(src, srcPtr);
  const doc = p.FPDF_LoadMemDocument(srcPtr, src.length, '');
  if (!doc) {
    m._free(srcPtr);
    throw new Error('Could not open the document for editing.');
  }
  let page = 0;
  let textPage = 0;
  try {
    page = p.FPDF_LoadPage(doc, pageIndex);
    if (!page) throw new Error(`Could not load page ${pageIndex + 1}.`);
    textPage = p.FPDFText_LoadPage(page);
    return await fn(p, doc, page, textPage); // await: keep the doc loaded across async font fetch
  } finally {
    if (textPage) p.FPDFText_ClosePage(textPage);
    if (page) p.FPDF_ClosePage(page);
    p.FPDF_CloseDocument(doc);
    m._free(srcPtr); // FPDF_LoadMemDocument keeps a reference until close
  }
}

/** Map PDFium font flags + name to a CSS font-family stack so the edit input
 *  renders in approximately the same typeface as the original PDF text. */
function cssFontFamily(flags: number, name: string): string {
  const n = name.toLowerCase();
  const mono = (flags & FLAG_FIXED_PITCH) !== 0 || /courier|mono|consol/.test(n);
  const serif = !mono && ((flags & FLAG_SERIF) !== 0 || /times|serif|georgia|roman|garamond|minion/.test(n));
  if (mono) return "'Courier New', Courier, monospace";
  if (serif) return "Georgia, 'Times New Roman', Times, serif";
  return "'Helvetica Neue', Helvetica, Arial, sans-serif";
}

/** A logical text run shown in the edit overlay (may span multiple raw PDFium
 *  text objects that were merged by proximity). */
export interface PdfTextRun {
  /** Primary object index (used for font/matrix info on edit). */
  index: number;
  /** All object indices in this run — the primary plus any adjacent objects
   *  that were merged with it. On edit, secondary objects are cleared. */
  indices: number[];
  text: string;
  /** Axis-aligned bounds in PDF user space (left, bottom, right, top). */
  left: number;
  bottom: number;
  right: number;
  top: number;
  /** False for a symbol / icon / emoji glyph run (Symbol, Dingbats, icon fonts,
   *  private-use codepoints): kept as its own run but not offered for editing,
   *  since re-encoding it through a text font would corrupt it. Other runs are
   *  always editable; engine errors surface via the edit banner. */
  editable: boolean;
  /** CSS font-family stack matching the run's typeface (serif/sans/mono). */
  fontFamily: string;
  /** Font size in PDF user-space points (use × px/pt to get CSS pixels). */
  fontSizePt: number;
  /** CSS font-weight (100–900). */
  fontWeight: number;
  /** True if the run's font is italic/oblique. */
  fontItalic: boolean;
  /** CSS color string for the text fill (e.g. "rgb(0,0,0)"). */
  color: string;
  /**
   * True when the font name contains a subset tag (e.g. "ABCDEF+Arial" per
   * ISO 32000 §9.6.4). Subsetted fonts only carry glyphs already used in the
   * document, so editing may silently substitute a standard font even if no
   * visually new characters are introduced. Surfaced to the UI for a tooltip.
   */
  fontSubsetted: boolean;
  /** Base family name, subset tag stripped (e.g. "Arial"). Used to match a
   *  bundled metric-compatible font so an edit can keep the apparent typeface. */
  fontBaseName: string;
  /** The run as styled spans (one font / weight / italic / size / colour each),
   *  left→right. A plain one-style run has a single span. */
  spans: PdfTextSpan[];
  /** Baseline y in PDF user space (text origin of the first object). Upright
   *  runs only — rotated runs are placed by `matrix`. */
  baseline: number;
  /** Invisible text (render mode 3): an OCR layer over a scanned image. What the
   *  reader SEES is the image's pixels, so editing must replace those pixels. */
  invisible: boolean;
  /** The first object's text matrix (text matrix × CTM, Tz folded into a/b);
   *  e/f = the run's pen origin. Orientation, skew and stretch live here. */
  matrix: Matrix;
  /** Axis-aligned, unskewed, unmirrored (the common case). */
  upright: boolean;
  /** Extent in the run frame (u along the baseline from the pen origin, v up). */
  u0: number;
  u1: number;
  v0: number;
  v1: number;
  /** Underline / strike-through / overline / highlight paths drawn with the run. */
  decorations: Decoration[];
  /** Vertical writing (CJK with a vertical CMap): characters step down the column. */
  vertical?: boolean;
  /** Unit writing direction of the run frame (u axis): the baseline, or down
   *  the column for vertical text. */
  dir?: [number, number];
}

const FPDF_TEXTRENDERMODE_INVISIBLE = 3;
const FPDF_PAGEOBJ_PATH = 2;

/** Style of one text object (font face, size, colour, text state). */
function objStyle(p: Pdfium, obj: number, fallbackSize: number): { style: SpanStyle; subsetted: boolean; fontKey: string } {
  const font = p.FPDFTextObj_GetFont(obj);
  const flags = font ? p.FPDFFont_GetFlags(font) : 0;
  const rawWeight = font ? p.FPDFFont_GetWeight(font) : 400;
  const name = font ? readFontName(p, font) : '';
  const base = name.replace(/^[A-Z]{6}\+/, '');
  const [cr, cg, cb, ca] = readFillColor(p, obj);
  const italic = (flags & FLAG_ITALIC) !== 0 || /italic|oblique/i.test(base);
  // Many embedded fonts report weight 0/400 even when the face is bold — the
  // PostScript name ("Arial-BoldMT", "Helvetica-Bold") is the reliable signal.
  let weight = Math.min(900, Math.max(100, rawWeight > 0 ? rawWeight : 400));
  if (weight < 600 && /bold|black|heavy|semibold|demi/i.test(base)) weight = 700;
  const design = readFontSize(p, obj) || 0;
  const mtx = readMatrix(p, obj);
  const vs = Math.hypot(mtx[2], mtx[3]);
  const rendered = design * (vs > 1e-3 ? vs : 1);
  const fontSizePt = rendered >= 3 && rendered <= 500 ? rendered : fallbackSize;
  const style: SpanStyle = { fontBaseName: base, fontFamily: cssFontFamily(flags, base), fontWeight: weight, fontItalic: italic, fontSizePt, color: `rgb(${cr}, ${cg}, ${cb})` };
  const mode = p.FPDFTextObj_GetTextRenderMode(obj);
  if (mode > 0) style.renderMode = mode;
  if (mode % 4 === 1 || mode % 4 === 2) {
    const [sr, sg, sb] = readStrokeColor(p, obj);
    style.stroke = `rgb(${sr}, ${sg}, ${sb})`;
    style.strokeWidth = readStrokeWidth(p, obj);
  }
  if (ca < 255) style.opacity = Math.round((ca / 255) * 100) / 100;
  return { style, subsetted: /^[A-Z]{6}\+/.test(name), fontKey: font ? fontKeyOf(p, font, name) : '' };
}

/** Identity of a PDF font object: name + embedded flag + program size. */
function fontKeyOf(p: Pdfium, font: number, name: string): string {
  return `${name}|${p.FPDFFont_GetIsEmbedded(font) ? 'e' : 'n'}|${fontDataSize(p, font)}`;
}
function fontDataSize(p: Pdfium, font: number): number {
  const m = p.pdfium;
  const nb = m._malloc(8);
  try {
    if (!p.FPDFFont_GetFontData(font, 0, 0, nb)) return 0;
    return new Uint32Array(m.HEAPU8.buffer, nb, 1)[0];
  } finally { m._free(nb); }
}
/** The font program PDFium uses for `font` (the embedded one when embedded). */
function fontData(p: Pdfium, font: number): Uint8Array | null {
  const m = p.pdfium;
  const n = fontDataSize(p, font);
  if (!n) return null;
  const nb = m._malloc(8);
  const buf = m._malloc(n);
  try {
    if (!p.FPDFFont_GetFontData(font, buf, n, nb)) return null;
    return m.HEAPU8.slice(buf, buf + n);
  } finally { m._free(buf); m._free(nb); }
}

/** The object's four box corners in page space (rotated box for text). */
function objQuad(p: Pdfium, obj: number, bounds: [number, number, number, number]): [number, number][] {
  const m = p.pdfium;
  const b = m._malloc(32);
  try {
    if (p.FPDFPageObj_GetRotatedBounds && p.FPDFPageObj_GetRotatedBounds(obj, b)) {
      const f = new Float32Array(m.HEAPU8.buffer, b, 8);
      return [[f[0], f[1]], [f[2], f[3]], [f[4], f[5]], [f[6], f[7]]];
    }
  } finally { m._free(b); }
  const [l, bo, r, t] = bounds;
  return [[l, bo], [r, bo], [r, t], [l, t]];
}

/** Advance of `ch` in `font` at `design` size, text-space points (0 if unmapped). */
function glyphAdvance(p: Pdfium, font: number, ch: string, design: number): number {
  const m = p.pdfium;
  const b = m._malloc(4);
  try {
    if (!p.FPDFFont_GetGlyphWidth(font, ch.codePointAt(0)!, design, b)) return 0;
    return new Float32Array(m.HEAPU8.buffer, b, 1)[0];
  } finally { m._free(b); }
}

/** Probe an object's character / word spacing (Tc / Tw) — PDFium has no getter,
 *  but it lays out SetText with them: the width of "cc" minus "c" is one advance
 *  plus Tc, and "c c" minus "cc" is a space advance plus Tc plus Tw. MUTATES the
 *  object (callers only probe objects they discard or rewrite). */
function probeSpacing(p: Pdfium, obj: number, text: string, dir: [number, number], hs: number): { tc: number; tw: number } {
  const font = p.FPDFTextObj_GetFont(obj);
  const design = readFontSize(p, obj) || 0;
  const c = [...text].find((ch) => /\S/.test(ch) && glyphAdvance(p, font, ch, design) > 0);
  if (!font || !c || !design) return { tc: 0, tw: 0 };
  const ext = (s: string): number | null => {
    const w = allocUtf16(p, s);
    try {
      if (!p.FPDFText_SetText(obj, w)) return null;
    } finally { p.pdfium._free(w); }
    const q = objQuad(p, obj, [0, 0, 0, 0]);
    const us = q.map(([x, y]) => x * dir[0] + y * dir[1]);
    return Math.max(...us) - Math.min(...us);
  };
  const w1 = ext(c);
  const w2 = ext(c + c);
  if (w1 == null || w2 == null) return { tc: 0, tw: 0 };
  const tcPage = w2 - w1 - glyphAdvance(p, font, c, design) * hs;
  let twPage = 0;
  if (/ /.test(text)) {
    const w3 = ext(`${c} ${c}`);
    if (w3 != null) twPage = w3 - w2 - glyphAdvance(p, font, ' ', design) * hs - tcPage;
  }
  const clean = (x: number) => (Math.abs(x) < 0.02 * hs ? 0 : Math.round((x / hs) * 1000) / 1000);
  return { tc: clean(tcPage), tw: clean(twPage) };
}

interface ObjRec {
  index: number;
  obj: number;
  text: string;
  bounds: [number, number, number, number];
  quad: [number, number][];
  m: Matrix;
  info: MatrixInfo;
  fontSize: number;
  fontName: string;
  invisible: boolean;
  style: { style: SpanStyle; subsetted: boolean; fontKey: string };
}

/** List the text runs on a page. PDFium text objects (a phrase, a word or a
 *  single glyph each) are grouped into logical runs by `groupTextRuns`
 *  (textedit-grouping.ts): same baseline AND an in-flow word gap — a column /
 *  cell / tab gap, a font-size jump, or a symbol/icon glyph starts a new run, so
 *  editing one phrase never pulls its visually separate neighbour into it.
 *  Grouping happens in each object's own frame (textedit-geom.ts), so rotated
 *  lines group exactly like upright ones.
 *
 *  `detail` (the Edit-text tool) also reads each object's character / word
 *  spacing and the decoration paths (underline, strike-through, highlight) of
 *  every run; readers that only need text + boxes (extract) skip it. */
export async function listTextRuns(src: Uint8Array, pageIndex: number, opts: { detail?: boolean } = {}): Promise<PdfTextRun[]> {
  return withPage(src, pageIndex, (p, _doc, page, textPage) => {
    const m = p.pdfium;
    const recs: ObjRec[] = [];
    const n = p.FPDFPage_CountObjects(page);
    const fl = m._malloc(16);
    try {
      for (let i = 0; i < n; i++) {
        const obj = p.FPDFPage_GetObject(page, i);
        if (p.FPDFPageObj_GetType(obj) !== FPDF_PAGEOBJ_TEXT) continue;
        const text = readObjText(p, textPage, obj);
        if (!text) continue;
        p.FPDFPageObj_GetBounds(obj, fl, fl + 4, fl + 8, fl + 12);
        const f = new Float32Array(m.HEAPU8.buffer, fl, 4);
        const bounds: [number, number, number, number] = [f[0], f[1], f[2], f[3]];
        if (bounds[2] <= bounds[0] || bounds[3] <= bounds[1]) continue;
        // Filter objects moved off-page as a suppress fallback (see suppress() below).
        if (bounds[0] < -1000 || bounds[1] < -1000) continue;
        const mtx = Array.from(readMatrix(p, obj)) as Matrix;
        const info = matrixInfo(mtx);
        const design = readFontSize(p, obj) || 0;
        const scaled = design * info.vscale;
        const font = p.FPDFTextObj_GetFont(obj);
        const st = objStyle(p, obj, bounds[3] - bounds[1]);
        recs.push({
          index: i, obj, text, bounds, quad: objQuad(p, obj, bounds), m: mtx, info,
          fontSize: scaled >= 3 && scaled <= 500 ? scaled : bounds[3] - bounds[1],
          fontName: font ? readFontName(p, font) : '',
          invisible: p.FPDFTextObj_GetTextRenderMode(obj) === FPDF_TEXTRENDERMODE_INVISIBLE,
          style: st,
        });
      }
    } finally { m._free(fl); }

    // Character / word spacing (mutates the objects — after every read above).
    const spacing = new Map<number, { tc: number; tw: number }>();
    if (opts.detail) {
      for (const r of recs) if (!r.invisible && r.text.trim().length) spacing.set(r.index, probeSpacing(p, r.obj, r.text, r.info.dir, r.info.hscale));
    }

    // Vertical writing (Identity-V and other vertical CMaps): the characters of
    // an object step DOWN its column (along −up) instead of along the baseline.
    const vertical = new Set<number>();
    {
      const xy = m._malloc(16);
      const first = new Map<number, [number, number]>();
      const lastOf = new Map<number, [number, number]>();
      try {
        const nc = p.FPDFText_CountChars(textPage);
        for (let i = 0; i < nc; i++) {
          if (p.FPDFText_IsGenerated(textPage, i) === 1) continue;
          const o = p.FPDFText_GetTextObject(textPage, i);
          if (!o || !p.FPDFText_GetCharOrigin(textPage, i, xy, xy + 8)) continue;
          const [x, y] = new Float64Array(m.HEAPU8.buffer, xy, 2);
          if (!first.has(o)) first.set(o, [x, y]);
          lastOf.set(o, [x, y]);
        }
      } finally { m._free(xy); }
      for (const r of recs) {
        const a = first.get(r.obj), b = lastOf.get(r.obj);
        if (!a || !b) continue;
        const d: [number, number] = [b[0] - a[0], b[1] - a[1]];
        const along = d[0] * r.info.dir[0] + d[1] * r.info.dir[1];
        const down = -(d[0] * r.info.up[0] + d[1] * r.info.up[1]);
        if (down > 0.5 && down > 2 * Math.abs(along)) vertical.add(r.index);
      }
    }
    // Group per orientation, in that orientation's frame.
    const buckets = new Map<string, ObjRec[]>();
    for (const r of recs) {
      const k = vertical.has(r.index)
        ? `v|${Math.round(r.info.angle * 2) / 2}`
        : r.info.upright ? 'up' : `${Math.round(r.info.angle * 2) / 2}|${Math.sign(r.m[0] * r.m[3] - r.m[1] * r.m[2])}`;
      const b = buckets.get(k);
      if (b) b.push(r); else buckets.set(k, [r]);
    }
    const byIndex = new Map(recs.map((r) => [r.index, r]));
    const runs: PdfTextRun[] = [];
    for (const objs of buckets.values()) {
      const isV = vertical.has(objs[0].index);
      // The frame's u runs along the writing direction: the baseline, or down
      // the column for vertical text.
      const dir: [number, number] = isV ? [-objs[0].info.up[0], -objs[0].info.up[1]] : objs[0].info.upright ? [1, 0] : objs[0].info.dir;
      const zero: [number, number] = [0, 0];
      const geoms: TextObjGeom[] = objs.map((r) => {
        const fb = frameBox(r.quad, zero, dir);
        const [ou, ov] = toFrame([r.m[4], r.m[5]], zero, dir);
        const baseline = ov >= fb.v0 - 1 && ov <= fb.v1 + 1 ? ov : fb.v0;
        return {
          index: r.index, text: r.text, left: fb.u0, right: fb.u1, bottom: fb.v0, top: fb.v1, baseline,
          fontSize: r.fontSize, fontName: r.fontName, invisible: r.invisible,
          originX: ou >= fb.u0 - r.fontSize && ou <= fb.u1 ? ou : fb.u0,
        };
      });
      for (const { members: g, symbol, text } of groupTextRuns(geoms)) {
        const primary = byIndex.get(g[0].index)!;
        // Run frame: pen origin of the first object, its baseline direction.
        const originU = g[0].originX ?? g[0].left;
        const origin = fromFrame(originU, g[0].baseline ?? g[0].bottom, zero, dir);
        const rel = (u: number) => u - originU;
        const pieces = joinPieces(g);
        const spans = buildSpans(
          g.map((o, k) => {
            const r = byIndex.get(o.index)!;
            const style = { ...r.style.style };
            const sp = spacing.get(o.index);
            if (sp?.tc) style.tc = sp.tc;
            if (sp?.tw) style.tw = sp.tw;
            // Pen origin (exact for drawing) — unless the object starts with a space
            // PDFium didn't report (origin well left of the first glyph): then the
            // visible start is the glyph box.
            const ox = o.originX ?? o.left;
            const leftU = o.left - ox > 0.15 * (o.fontSize ?? o.top - o.bottom) ? o.left : ox;
            return {
              index: o.index, piece: pieces[k],
              left: primary.info.upright ? leftU : Math.min(r.bounds[0], r.bounds[2]),
              right: primary.info.upright ? o.right : Math.max(r.bounds[0], r.bounds[2]),
              style, subsetted: r.style.subsetted, fontKey: r.style.fontKey,
              u0: rel(leftU), u1: rel(o.right),
            };
          }),
        );
        const ps = primary.style.style;
        const runText = spans.length ? spans.map((s) => s.text).join('') : text;
        const mats = primary.m.slice() as Matrix;
        mats[4] = origin[0];
        mats[5] = origin[1];
        const ab = g.map((o) => byIndex.get(o.index)!.bounds);
        runs.push({
          spans,
          baseline: primary.info.upright ? (g[0].baseline ?? g[0].bottom) : origin[1],
          invisible: g.every((o) => o.invisible),
          index: g[0].index,
          indices: g.map((o) => o.index),
          text: runText,
          left: Math.min(...ab.map((b) => b[0])),
          bottom: Math.min(...ab.map((b) => b[1])),
          right: Math.max(...ab.map((b) => b[2])),
          top: Math.max(...ab.map((b) => b[3])),
          // Symbol/icon/emoji glyphs are kept as their own run but never rewritten.
          editable: !symbol,
          fontFamily: ps.fontFamily,
          fontSizePt: ps.fontSizePt,
          fontWeight: ps.fontWeight,
          fontItalic: ps.fontItalic,
          color: ps.color,
          fontSubsetted: primary.style.subsetted,
          // Base family name with any subset tag stripped ("ABCDEF+Arial" → "Arial"),
          // used to match a bundled metric-compatible font (see textedit-fonts.ts).
          fontBaseName: ps.fontBaseName,
          matrix: mats,
          upright: primary.info.upright,
          vertical: isV,
          dir,
          u0: rel(Math.min(...g.map((o) => o.left))),
          u1: rel(Math.max(...g.map((o) => o.right))),
          v0: Math.min(...g.map((o) => o.bottom)) - (g[0].baseline ?? g[0].bottom),
          v1: Math.max(...g.map((o) => o.top)) - (g[0].baseline ?? g[0].bottom),
          decorations: [],
        });
      }
    }
    if (opts.detail) findDecorations(p, page, runs);
    return runs;
  });
}

/**
 * One run's text state the listing skips (probing it for a whole dense page is
 * slow): each span's character / word spacing (Tc / Tw) and the run's
 * decoration paths. Returns a copy of `run` with them filled in.
 */
export async function readRunDetail(src: Uint8Array, pageIndex: number, run: PdfTextRun): Promise<PdfTextRun> {
  return withPage(src, pageIndex, (p, _doc, page, textPage) => {
    const info = matrixInfo(run.matrix);
    const spans = run.spans.map((sp) => {
      const obj = p.FPDFPage_GetObject(page, sp.indices[0]);
      if (!obj || p.FPDFPageObj_GetType(obj) !== FPDF_PAGEOBJ_TEXT) return sp;
      const text = readObjText(p, textPage, obj);
      if (run.vertical) return sp;
      const { tc, tw } = probeSpacing(p, obj, text, run.upright ? [1, 0] : info.dir, Math.hypot(...(Array.from(readMatrix(p, obj)).slice(0, 2) as [number, number])) || 1);
      const out = { ...sp };
      if (tc) out.tc = tc; else delete out.tc;
      if (tw) out.tw = tw; else delete out.tw;
      return out;
    });
    const copy: PdfTextRun = { ...run, spans, decorations: [] };
    findDecorations(p, page, [copy]);
    return copy;
  });
}

/** Attach underline / strike-through / overline / highlight paths to runs. */
function findDecorations(p: Pdfium, page: number, runs: PdfTextRun[]): void {
  const m = p.pdfium;
  const live = runs.filter((r) => !r.invisible && r.editable);
  if (!live.length) return;
  const n = p.FPDFPage_CountObjects(page);
  const fl = m._malloc(16);
  const pt = m._malloc(8);
  const mode = m._malloc(8);
  try {
    for (let i = 0; i < n; i++) {
      const obj = p.FPDFPage_GetObject(page, i);
      if (p.FPDFPageObj_GetType(obj) !== FPDF_PAGEOBJ_PATH) continue;
      const segs = p.FPDFPath_CountSegments(obj);
      if (segs < 2 || segs > 12) continue; // decorations are lines / rectangles
      if (!p.FPDFPageObj_GetBounds(obj, fl, fl + 4, fl + 8, fl + 12)) continue;
      const f = new Float32Array(m.HEAPU8.buffer, fl, 4);
      const [bl, bb, br, bt] = [f[0], f[1], f[2], f[3]];
      const mtx = readMatrix(p, obj);
      const points: [number, number][] = [];
      for (let s = 0; s < segs; s++) {
        const seg = p.FPDFPath_GetPathSegment(obj, s);
        if (!seg || !p.FPDFPathSegment_GetPoint(seg, pt, pt + 4)) continue;
        const [x, y] = new Float32Array(m.HEAPU8.buffer, pt, 2);
        points.push([mtx[0] * x + mtx[2] * y + mtx[4], mtx[1] * x + mtx[3] * y + mtx[5]]);
      }
      if (points.length < 2) continue;
      p.FPDFPath_GetDrawMode(obj, mode, mode + 4);
      const dm = new Int32Array(m.HEAPU8.buffer, mode, 2);
      const filled = dm[0] !== 0;
      const stroked = dm[1] !== 0;
      if (!filled && !stroked) continue;
      const strokeWidth = stroked ? readStrokeWidth(p, obj) : 0;
      for (const r of live) {
        const em = r.fontSizePt;
        if (br < r.left - em || bl > r.right + em || bt < r.bottom - em || bb > r.top + em) continue;
        const origin: [number, number] = [r.matrix[4], r.matrix[5]];
        const dir = r.dir ?? matrixInfo(r.matrix).dir;
        const box = frameBox(points, origin, dir);
        const before = i < Math.min(...r.indices);
        const c = classifyDecoration(box, { em, runU: [r.u0, r.u1], strokeWidth, stroked, filled, before });
        if (!c) continue;
        const [cr, cg, cb] = filled ? readFillColor(p, obj) : readStrokeColor(p, obj);
        r.decorations.push({ kind: c.kind, index: i, color: `rgb(${cr}, ${cg}, ${cb})`, thickness: c.thickness, offset: c.offset, u0: box.u0, u1: box.u1 });
        break;
      }
    }
  } finally { m._free(fl); m._free(pt); m._free(mode); }
}

/* ── Font substitution ───────────────────────────────────────────────────────
   Embedded fonts are subsetted — they only carry the glyphs already used — so an
   edit that introduces a new character would render as .notdef. When that
   happens we swap the run to a standard PDF font (Helvetica / Times / Courier
   family, chosen by the original font's flags and name). Standard fonts are
   required by ISO 32000 §9.6.2 and built into every viewer; no external fetch
   or font data embedding is needed. The original object is emptied and a new
   object with the standard font is inserted (FPDFPage_RemoveObject crashes on
   these builds so we zero-out the original instead). */
// The standard-14 fonts render via WinAnsi/CP1252 encoding only. When we
// substitute a subset/embedded font with a standard one, any character outside
// this repertoire (CJK, Arabic, Hebrew, most symbols/box-drawing) can't be shown
// — PDFium encodes it as .notdef (tofu) or drops it, silently. These are the
// codepoints CP1252 CAN represent beyond Latin-1 (smart quotes, dashes, euro, …).
const WINANSI_HIGH = new Set([
  0x20ac, 0x201a, 0x0192, 0x201e, 0x2026, 0x2020, 0x2021, 0x02c6, 0x2030, 0x0160, 0x2039, 0x0152,
  0x017d, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014, 0x02dc, 0x2122, 0x0161, 0x203a,
  0x0153, 0x017e, 0x0178,
]);
/** First character of `text` that a standard-14 (WinAnsi) font can't render, or null. */
export function firstUnencodable(text: string): string | null {
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    const ok =
      cp === 0x09 || cp === 0x0a || cp === 0x0d ||
      (cp >= 0x20 && cp <= 0x7e) ||
      (cp >= 0xa0 && cp <= 0xff) ||
      WINANSI_HIGH.has(cp);
    if (!ok) return ch;
  }
  return null;
}
function pickStandardFont(flags: number, weight: number, name: string): string {
  const n = name.toLowerCase();
  const mono = (flags & FLAG_FIXED_PITCH) !== 0 || /courier|mono|consol/.test(n);
  const serif = !mono && ((flags & FLAG_SERIF) !== 0 || /times|serif|georgia|roman|garamond|minion/.test(n));
  const bold = weight >= 600 || /bold|black|heavy|semibold/.test(n);
  const italic = (flags & FLAG_ITALIC) !== 0 || /italic|oblique/.test(n);
  if (mono) return bold ? (italic ? 'Courier-BoldOblique' : 'Courier-Bold') : (italic ? 'Courier-Oblique' : 'Courier');
  if (serif) return bold ? (italic ? 'Times-BoldItalic' : 'Times-Bold') : (italic ? 'Times-Italic' : 'Times-Roman');
  return bold ? (italic ? 'Helvetica-BoldOblique' : 'Helvetica-Bold') : (italic ? 'Helvetica-Oblique' : 'Helvetica');
}
function readFontName(p: Pdfium, font: number): string {
  const m = p.pdfium;
  const buf = m._malloc(256);
  try {
    const len = p.FPDFFont_GetBaseFontName(font, buf, 256);
    let s = '';
    for (let i = 0; i < Math.min(Math.max(len - 1, 0), 255); i++) s += String.fromCharCode(m.HEAPU8[buf + i]);
    return s;
  } finally {
    m._free(buf);
  }
}
function readMatrix(p: Pdfium, obj: number): Float32Array {
  const buf = p.pdfium._malloc(24);
  try {
    p.FPDFPageObj_GetMatrix(obj, buf);
    return new Float32Array(p.pdfium.HEAPU8.buffer, buf, 6).slice();
  } finally {
    p.pdfium._free(buf);
  }
}
function setMatrix(p: Pdfium, obj: number, mtx: Float32Array): void {
  const buf = p.pdfium._malloc(24);
  try {
    new Float32Array(p.pdfium.HEAPU8.buffer, buf, 6).set(mtx);
    p.FPDFPageObj_SetMatrix(obj, buf);
  } finally {
    p.pdfium._free(buf);
  }
}
function readFontSize(p: Pdfium, obj: number): number {
  const buf = p.pdfium._malloc(4);
  try {
    p.FPDFTextObj_GetFontSize(obj, buf);
    return new Float32Array(p.pdfium.HEAPU8.buffer, buf, 1)[0];
  } finally {
    p.pdfium._free(buf);
  }
}
function readStrokeColor(p: Pdfium, obj: number): [number, number, number, number] {
  const m = p.pdfium;
  const buf = m._malloc(16);
  try {
    if (!p.FPDFPageObj_GetStrokeColor(obj, buf, buf + 4, buf + 8, buf + 12)) return [0, 0, 0, 255];
    const u = new Uint32Array(m.HEAPU8.buffer, buf, 4);
    return [u[0], u[1], u[2], u[3]];
  } finally {
    m._free(buf);
  }
}
function readStrokeWidth(p: Pdfium, obj: number): number {
  const m = p.pdfium;
  const buf = m._malloc(4);
  try {
    if (!p.FPDFPageObj_GetStrokeWidth(obj, buf)) return 1;
    return new Float32Array(m.HEAPU8.buffer, buf, 1)[0];
  } finally {
    m._free(buf);
  }
}
function readFillColor(p: Pdfium, obj: number): [number, number, number, number] {
  const m = p.pdfium;
  const buf = m._malloc(16);
  try {
    if (!p.FPDFPageObj_GetFillColor(obj, buf, buf + 4, buf + 8, buf + 12)) return [0, 0, 0, 255];
    const u = new Uint32Array(m.HEAPU8.buffer, buf, 4);
    return [u[0], u[1], u[2], u[3]];
  } finally {
    m._free(buf);
  }
}

/** Replace the logical text run starting at `objectIndex` on `pageIndex` with
 *  `newText`; returns updated document bytes and a flag indicating whether the
 *  engine fell back to a standard PDF font.
 *
 *  `objectIndices` lists all PDFium object indices grouped into this run
 *  (secondary objects are zeroed out after the primary is edited).
 *
 *  Font strategy (fail-closed):
 *  - No new glyphs AND font is non-subsetted → keep original font (safe).
 *  - Any new glyph OR font has a subset tag (ISO 32000 §9.6.4 "ABCDEF+Name")
 *    → substitute Helvetica/Times/Courier (standard fonts: every viewer has
 *    them, no embedding required). Subsetted fonts are treated as unreliable
 *    even for same-char edits because their glyph-id encoding may not match
 *    the Unicode PDFium returns via FPDFTextObj_GetText. */
export async function editTextRun(
  src: Uint8Array,
  pageIndex: number,
  objectIndex: number,
  objectIndices: number[],
  newText: string,
): Promise<{ bytes: Uint8Array; substituted: boolean; residual: boolean }> {
  try {
    return await withPage(src, pageIndex, (p, doc, page, textPage) => {
      const m = p.pdfium;
      const obj = p.FPDFPage_GetObject(page, objectIndex);
      if (!obj || p.FPDFPageObj_GetType(obj) !== FPDF_PAGEOBJ_TEXT) throw new Error('Selected object is not editable text.');
      const origText = readObjText(p, textPage, obj);
      // A logical run can span multiple text objects (objectIndices). Compare the
      // new text against the WHOLE run's characters, not just the primary object,
      // so a char that already exists elsewhere in the run isn't flagged "new" and
      // needlessly forces a standard-font substitution (fidelity loss).
      const runText =
        objectIndices.length > 1
          ? objectIndices
              .map((oi) => {
                const o = p.FPDFPage_GetObject(page, oi);
                return o && p.FPDFPageObj_GetType(o) === FPDF_PAGEOBJ_TEXT ? readObjText(p, textPage, o) : '';
              })
              .join('')
          : origText;
      const newChars = [...newText].filter((c) => !runText.includes(c));

      const font = p.FPDFTextObj_GetFont(obj);
      const flags = font ? p.FPDFFont_GetFlags(font) : 0;
      const weight = font ? p.FPDFFont_GetWeight(font) : 400;
      const name = font ? readFontName(p, font) : '';
      // Subsetted font: base name starts with 6 uppercase letters + "+" per
      // ISO 32000 §9.6.4. Even for same-char edits, glyph-id mapping is
      // unreliable → always substitute a standard font.
      const isSubset = /^[A-Z]{6}\+/.test(name);
      const needsSubstitution = newChars.length > 0 || isSubset;

      // Fail closed BEFORE mutating: if we'll substitute a standard font but the
      // new text contains a character WinAnsi can't encode, PDFium would silently
      // render tofu / drop it yet still report success. Refuse instead — nothing
      // is saved (we throw before saveDoc), so the document is unchanged. (Pure
      // deletion doesn't add characters, so it's exempt.)
      if (needsSubstitution && newText.length > 0) {
        const bad = firstUnencodable(newText);
        if (bad) {
          throw new Error(
            `"${bad}" can't be shown in a substitute font, and the original font is embedded as a subset (its glyphs can't be extended here). The edit was not applied.`,
          );
        }
      }

      // True if any object was hidden by moving it off-page rather than truly
      // cleared — its original glyphs remain in the output bytes (the space-clear
      // path removes them; the off-page fallback does not). Surfaced so the UI can
      // warn that text edit is NOT a secure removal tool — use Redaction for that.
      let residual = false;

      // Suppress an object by replacing its text with a single space.
      // FPDFText_SetText("") aborts in the WASM build; a space is invisible but
      // keeps the object valid in the content stream.
      // For subsetted fonts the space glyph is often absent → SetText returns
      // false. Fallback: move the object far off-page so it never appears in
      // listTextRuns (filtered by the `left < -1000` guard) and isn't rendered.
      const moveOffPage = (o: number) => {
        residual = true;
        const mtx = readMatrix(p, o);
        mtx[4] = -99999; // x translation
        mtx[5] = -99999; // y translation
        setMatrix(p, o, mtx);
      };
      const suppressObj = (o: number) => {
        if (!o || p.FPDFPageObj_GetType(o) !== FPDF_PAGEOBJ_TEXT) return;
        const sp = allocUtf16(p, ' ');
        const ok = p.FPDFText_SetText(o, sp);
        m._free(sp);
        if (!ok) moveOffPage(o);
      };
      const suppress = (idx: number) => {
        if (idx === objectIndex) return;
        const o = p.FPDFPage_GetObject(page, idx);
        if (!o || p.FPDFPageObj_GetType(o) !== FPDF_PAGEOBJ_TEXT) return;
        suppressObj(o);
      };

      // Zero out every secondary object in the group first so no ghost text
      // from per-character objects lingers after the primary is replaced.
      for (const idx of objectIndices) suppress(idx);

      if (newText.length === 0) {
        // Deleting all text in the run: suppress the primary too. Calling
        // FPDFText_SetText("") is not reliable in this WASM build.
        suppressObj(obj);
      } else if (!needsSubstitution) {
        // Keep original font — all chars already present and font is not subsetted.
        const wide = allocUtf16(p, newText);
        try {
          if (!p.FPDFText_SetText(obj, wide)) throw new Error('FPDFText_SetText failed.');
        } finally {
          m._free(wide);
        }
      } else {
        // Substitute a standard PDF font so all characters render correctly
        // (ISO 32000 §9.6.2 — every conforming viewer includes the 14 standard fonts).
        const size = readFontSize(p, obj) || 12;
        const matrix = readMatrix(p, obj);
        const color = readFillColor(p, obj);
        const stdFontName = pickStandardFont(flags, weight, name);
        const subFont = p.FPDFText_LoadStandardFont(doc, stdFontName);
        if (!subFont) throw new Error(`Could not load standard font "${stdFontName}".`);
        // Blank the primary (secondaries already suppressed above).
        // Same fallback as suppress(): move off-page if space glyph is absent.
        const space = allocUtf16(p, ' ');
        const primaryOk = p.FPDFText_SetText(obj, space);
        m._free(space);
        if (!primaryOk) moveOffPage(obj);
        // `matrix` was captured before this — newObj is still placed correctly.
        const newObj = p.FPDFPageObj_CreateTextObj(doc, subFont, size);
        const wide = allocUtf16(p, newText);
        try {
          // Check the result (was ignored) — with the encodability guard above a
          // false here means a genuine engine failure, not a silent bad glyph.
          if (!p.FPDFText_SetText(newObj, wide)) throw new Error('Could not set the substituted text.');
        } finally {
          m._free(wide);
        }
        setMatrix(p, newObj, matrix);
        p.FPDFPageObj_SetFillColor(newObj, color[0], color[1], color[2], color[3]);
        p.FPDFPage_InsertObject(page, newObj);
      }

      if (!p.FPDFPage_GenerateContent(page)) throw new Error('FPDFPage_GenerateContent failed.');
      return { bytes: saveDoc(p, doc), substituted: needsSubstitution, residual };
    });
  } catch (e) {
    // If the WASM module aborted, its heap is unknown — reset the singleton so
    // the next call gets a fresh instance. Document unchanged (error propagates).
    const msg = e instanceof Error ? e.message : String(e);
    if (msg === 'unreachable' || e instanceof WebAssembly.RuntimeError) {
      modulePromise = null;
      throw new Error('A PDFium internal error occurred — the document is unchanged. Try again.');
    }
    throw e;
  }
}

/** A span-level rewrite of one run's text objects (see textedit-commit.ts). */
export interface RunObjectPlan {
  /** Objects whose glyphs are removed (set to a space; off-page when the font
   *  has no space glyph — then `residual`). */
  blank: number[];
  /** Optional in-place rewrite of ONE object in its own font (all characters
   *  already exist in it and it isn't a subset): keeps the original typeface. */
  inplace?: { index: number; text: string };
  /** Objects shifted horizontally (the unchanged spans after the edit). */
  shift: number[];
  /** Fixed shift in points; ignored when `inplace` is set (then the shift is the
   *  in-place object's measured width change). */
  dx: number;
}

/** Apply a RunObjectPlan with PDFium (GenerateContent + full rewrite, so blanked
 *  glyphs are gone from the bytes). Returns the shift actually applied. */
export async function applyRunObjectPlan(
  src: Uint8Array,
  pageIndex: number,
  plan: RunObjectPlan,
): Promise<{ bytes: Uint8Array; residual: boolean; dx: number }> {
  try {
    return await withPage(src, pageIndex, (p, doc, page, textPage) => {
      const m = p.pdfium;
      let residual = false;
      const textObj = (i: number) => {
        const o = p.FPDFPage_GetObject(page, i);
        return o && p.FPDFPageObj_GetType(o) === FPDF_PAGEOBJ_TEXT ? o : 0;
      };
      const width = (o: number) => {
        const fl = m._malloc(16);
        try {
          p.FPDFPageObj_GetBounds(o, fl, fl + 4, fl + 8, fl + 12);
          const f = new Float32Array(m.HEAPU8.buffer, fl, 4);
          return f[2] - f[0];
        } finally { m._free(fl); }
      };
      const blank = (o: number) => {
        const sp = allocUtf16(p, ' ');
        const ok = p.FPDFText_SetText(o, sp);
        m._free(sp);
        if (!ok) {
          residual = true;
          const mtx = readMatrix(p, o);
          mtx[4] = -99999;
          mtx[5] = -99999;
          setMatrix(p, o, mtx);
        }
      };
      let dx = plan.dx;
      if (plan.inplace) {
        const o = textObj(plan.inplace.index);
        if (!o) throw new Error('Selected object is not editable text.');
        const before = width(o);
        // The span text carries a word space that may be layout (a gap to the
        // next object), not a character of this object — don't add it.
        let t = plan.inplace.text;
        if (!/\s$/.test(readObjText(p, textPage, o))) t = t.replace(/\s+$/, '');
        const wide = allocUtf16(p, t);
        try {
          if (!p.FPDFText_SetText(o, wide)) throw new Error('FPDFText_SetText failed.');
        } finally { m._free(wide); }
        dx = width(o) - before;
      }
      for (const i of plan.blank) {
        if (plan.inplace && i === plan.inplace.index) continue;
        const o = textObj(i);
        if (o) blank(o);
      }
      if (Math.abs(dx) > 0.01) {
        for (const i of plan.shift) {
          const o = textObj(i);
          if (o) p.FPDFPageObj_Transform(o, 1, 0, 0, 1, dx, 0);
        }
      }
      if (!p.FPDFPage_GenerateContent(page)) throw new Error('FPDFPage_GenerateContent failed.');
      return { bytes: saveDoc(p, doc), residual, dx };
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (msg === 'unreachable' || e instanceof WebAssembly.RuntimeError) {
      modulePromise = null;
      throw new Error('A PDFium internal error occurred — the document is unchanged. Try again.');
    }
    throw e;
  }
}

/* ── Fidelity-preserving run edit ────────────────────────────────────────────
   The edited text is written by PDFium as text objects that carry the ORIGINAL
   object's full state: the same font object where it has the glyphs (in place —
   SetText on the original object keeps its matrix, Tc/Tw/Tz/Ts, render mode,
   stroke, ExtGState opacity, clip and its spot in the content stream), else a
   new object inserted right where the original was drawn, with the original's
   matrix (rotation / skew / Tz / rise), colours + alpha, stroke, render mode
   and emulated Tc / Tw. Old glyphs are removed with SetIsActive(false), so they
   are gone from the saved bytes. Decoration paths are stretched to the new text. */

/** How each character of a planned span can be drawn in its template's own font. */
export interface RunFontPlan {
  /** Per code point of the text: the template's font has the glyph AND maps it
   *  back to the same character (search / copy keep working). */
  covered: boolean[];
  /** The font's PostScript name (subset tag kept). */
  fontName: string;
  embedded: boolean;
  subsetted: boolean;
  /** The embedded font program (when embedded) — may be a full font. */
  program: Uint8Array | null;
}

/** Check which characters a run's own fonts can draw (no changes are saved). */
export async function planRunFonts(src: Uint8Array, pageIndex: number, items: { template: number; text: string }[]): Promise<RunFontPlan[]> {
  return withPage(src, pageIndex, (p, doc, page) => {
    const m = p.pdfium;
    const byTemplate = new Map<number, { font: number; design: number; chars: Set<string>; ok: Set<string>; name: string; program: Uint8Array | null; embedded: boolean }>();
    for (const it of items) {
      let e = byTemplate.get(it.template);
      if (!e) {
        const obj = p.FPDFPage_GetObject(page, it.template);
        const font = obj && p.FPDFPageObj_GetType(obj) === FPDF_PAGEOBJ_TEXT ? p.FPDFTextObj_GetFont(obj) : 0;
        const embedded = !!font && !!p.FPDFFont_GetIsEmbedded(font);
        e = { font, design: obj ? readFontSize(p, obj) || 12 : 12, chars: new Set(), ok: new Set(), name: font ? readFontName(p, font) : '', program: embedded ? fontData(p, font) : null, embedded };
        byTemplate.set(it.template, e);
      }
      for (const ch of it.text) e.chars.add(ch);
    }
    for (const e of byTemplate.values()) {
      if (!e.font) continue;
      // 1. A glyph outline exists for the character (spaces: an advance).
      const cand = [...e.chars].filter((ch) => {
        if (/\s/.test(ch)) return ch === ' ' && glyphAdvance(p, e.font, ch, e.design) > 0;
        const g = p.FPDFFont_GetGlyphPath(e.font, ch.codePointAt(0)!, e.design);
        return !!g && p.FPDFGlyphPath_CountGlyphSegments(g) > 0;
      });
      if (!cand.length) continue;
      // 2. It round-trips: encoded with this font, the page's text layer reads
      //    the same character back (else search/copy would see something else).
      const tmp = p.FPDFPageObj_CreateTextObj(doc, e.font, e.design);
      if (!tmp) continue;
      const probe = cand.join('');
      const w = allocUtf16(p, probe);
      const set = p.FPDFText_SetText(tmp, w);
      m._free(w);
      if (!set) continue;
      p.FPDFPage_InsertObject(page, tmp);
      const tp = p.FPDFText_LoadPage(page);
      let back = '';
      try { back = readObjText(p, tp, tmp); } finally { p.FPDFText_ClosePage(tp); }
      const a = [...probe];
      const b = [...back];
      let j = 0;
      for (const ch of a) {
        if (b[j] === ch) { e.ok.add(ch); j++; continue; }
        // A dropped character (unmappable) — or a substituted one: skip both.
        if (b[j] !== undefined && !a.includes(b[j])) j++;
      }
    }
    return items.map((it) => {
      const e = byTemplate.get(it.template)!;
      return {
        covered: [...it.text].map((ch) => e.ok.has(ch)),
        fontName: e.name,
        embedded: e.embedded,
        subsetted: /^[A-Z]{6}\+/.test(e.name),
        program: e.program,
      };
    });
  });
}

/** One piece of new text to place. */
export interface PlacedChunk {
  text: string;
  /** Object whose state (matrix, size, colours, render mode, stroke) is copied. */
  template: number;
  /** 'own' = the template's font object; 'bytes' = a TrueType program to load
   *  (deduplicated by `key`); 'standard' = a standard-14 font. */
  font: { kind: 'own' } | { kind: 'bytes'; key: string; bytes: Uint8Array } | { kind: 'standard'; name: string };
  /** Rewrite the template object itself (keeps every bit of its state). */
  reuse?: boolean;
  /** Fill colour override (0–255) — e.g. after a style change. */
  color?: [number, number, number];
  /** Character / word spacing to reproduce on NEW objects (text-space units). */
  tc?: number;
  tw?: number;
  /** Which new span this chunk belongs to (its kept characters are aligned to
   *  that span's old characters — `RunEditOp.spanOld`). */
  span?: number;
  /** Per character: kerning before it, 1/1000 em (the face's kern / GPOS pairs). */
  kern?: number[];
}

export interface RunEditOp {
  /** Run frame: pen origin + baseline direction (textedit-geom.ts). */
  origin: [number, number];
  dir: [number, number];
  /** Pen position (u) where the new text starts, or null = after `startAfter`'s advance. */
  startU: number | null;
  startAfter?: number;
  /** End (u) of the replaced glyphs' extent (= start when nothing is replaced). */
  oldEndU: number | null;
  /** Objects whose glyphs are replaced (removed). */
  blank: number[];
  /** Objects after the edit, shifted along the baseline by the width change. */
  shift: number[];
  chunks: PlacedChunk[];
  /** Decoration paths and their extents (u) — stretched / moved with the text. */
  decorations: { index: number; u0: number; u1: number }[];
  /** Per new span: the old objects it replaces (their unchanged characters keep
   *  their exact positions, TJ kerning included). */
  spanOld?: number[][];
  /** Vertical writing (CJK, Identity-V): the run advances down its column. */
  vertical?: boolean;
}

export interface RunEditOutcome {
  bytes: Uint8Array;
  /** Shift applied to the text after the edit (points, along the baseline). */
  dx: number;
}

export async function applyRunEdit(src: Uint8Array, pageIndex: number, op: RunEditOp): Promise<RunEditOutcome> {
  try {
    return await withPage(src, pageIndex, (p, doc, page, textPage) => {
      const m = p.pdfium;
      const textObj = (i: number) => {
        const o = p.FPDFPage_GetObject(page, i);
        return o && p.FPDFPageObj_GetType(o) === FPDF_PAGEOBJ_TEXT ? o : 0;
      };
      // Resolve every handle BEFORE inserting (insertion shifts indices).
      const handles = new Map<number, number>();
      for (const i of [...op.blank, ...op.shift, ...op.chunks.map((c) => c.template), ...(op.startAfter != null ? [op.startAfter] : [])]) {
        const o = textObj(i);
        if (!o) throw new Error('Selected object is not editable text.');
        handles.set(i, o);
      }
      const decoHandles = op.decorations.map((d) => ({ ...d, obj: p.FPDFPage_GetObject(page, d.index) })).filter((d) => d.obj && p.FPDFPageObj_GetType(d.obj) === FPDF_PAGEOBJ_PATH);
      const uOf = (x: number, y: number) => toFrame([x, y], op.origin, op.dir)[0];
      const vOf = (x: number, y: number) => toFrame([x, y], op.origin, op.dir)[1];
      const extent = (o: number) => {
        const q = objQuad(p, o, [0, 0, 0, 0]);
        const us = q.map(([x, y]) => uOf(x, y));
        return [Math.min(...us), Math.max(...us)] as const;
      };
      const indexOf = (o: number) => {
        const n = p.FPDFPage_CountObjects(page);
        for (let i = 0; i < n; i++) if (p.FPDFPage_GetObject(page, i) === o) return i;
        return n - 1;
      };

      // Fonts.
      const loaded = new Map<string, number>();
      const fontFor = (c: PlacedChunk, tmpl: number): number => {
        if (c.font.kind === 'own') return p.FPDFTextObj_GetFont(tmpl);
        const key = c.font.kind === 'bytes' ? `b:${c.font.key}` : `s:${c.font.name}`;
        let f = loaded.get(key);
        if (!f) {
          if (c.font.kind === 'bytes') {
            const buf = m._malloc(c.font.bytes.length);
            m.HEAPU8.set(c.font.bytes, buf);
            // TrueType, as a CID font (Identity-H + ToUnicode built from its cmap).
            f = p.FPDFText_LoadFont(doc, buf, c.font.bytes.length, 2, true);
            // PDFium copies the data into the document; the buffer can go.
            m._free(buf);
          } else {
            f = p.FPDFText_LoadStandardFont(doc, c.font.name);
          }
          if (!f) throw new Error('Could not load a font for the edited text.');
          loaded.set(key, f);
        }
        return f;
      };

      // Start of the new text.
      let pen: number;
      if (op.startU != null) pen = op.startU;
      else if (op.startAfter != null) {
        const o = handles.get(op.startAfter)!;
        const mt = readMatrix(p, o);
        const hs = Math.hypot(mt[0], mt[1]) || 1;
        const st = op.chunks[0];
        const f = p.FPDFTextObj_GetFont(o);
        const design = readFontSize(p, o) || 12;
        const t = readObjText(p, textPage, o);
        pen = uOf(mt[4], mt[5]) + [...t].reduce((w, ch) => w + glyphAdvance(p, f, ch, design) + (st?.tc ?? 0) + (ch === ' ' ? st?.tw ?? 0 : 0), 0) * hs;
      } else pen = 0;
      const start = pen;

      let after = handles.get(op.chunks[0]?.template ?? op.blank[0] ?? -1) ?? 0;
      const reused = new Set<number>();
      let newEnd = start;

      // ── Where the replaced characters were (before anything changes): each
      // character's pen position along the run, per old object (so TJ kerning of
      // the characters an edit keeps is kept exactly).
      const oldPens = new Map<number, { ch: string; u: number }[]>();
      {
        const n = p.FPDFText_CountChars(textPage);
        const xy = m._malloc(16);
        try {
          for (let i = 0; i < n; i++) {
            if (p.FPDFText_IsGenerated(textPage, i) === 1) continue;
            const o = p.FPDFText_GetTextObject(textPage, i);
            if (!o) continue;
            if (!p.FPDFText_GetCharOrigin(textPage, i, xy, xy + 8)) continue;
            const [x, y] = new Float64Array(m.HEAPU8.buffer, xy, 2);
            const list = oldPens.get(o) ?? [];
            list.push({ ch: String.fromCodePoint(p.FPDFText_GetUnicode(textPage, i)), u: uOf(x, y) });
            oldPens.set(o, list);
          }
        } finally { m._free(xy); }
        // Character origins → pen positions (vertical text reports the glyph's
        // horizontal origin, offset from the object's pen origin).
        for (const [o, list] of oldPens) {
          const mt = readMatrix(p, o);
          const d = list.length ? list[0].u - uOf(mt[4], mt[5]) : 0;
          for (const c of list) c.u -= d;
        }
      }

      interface ChunkInfo { c: PlacedChunk; tmpl: number; tm: Float32Array; font: number; design: number; hs: number; vs: number; vT: number; own: boolean }
      const infos: ChunkInfo[] = op.chunks.map((c) => {
        const tmpl = handles.get(c.template)!;
        const tm = readMatrix(p, tmpl);
        return {
          c, tmpl, tm, font: fontFor(c, tmpl), design: readFontSize(p, tmpl) || 12,
          hs: Math.hypot(tm[0], tm[1]) || 1, vs: Math.hypot(tm[2], tm[3]) || 1, vT: vOf(tm[4], tm[5]), own: c.font.kind === 'own',
        };
      });
      // Advance of one character along the run (page units). Vertical text in the
      // run's own (vertical) font is measured from PDFium's own layout — it
      // applies the font's W2 / DW2 vertical metrics; a horizontal fallback face
      // steps one em (DW2's default).
      const vAdvCache = new Map<string, number>();
      const advOf = (k: ChunkInfo, ch: string): number => {
        if (!op.vertical) return glyphAdvance(p, k.font, ch, k.design) * k.hs;
        if (!k.own) return k.design * k.vs;
        const key = `${k.font}|${ch}`;
        let v = vAdvCache.get(key);
        if (v == null) {
          v = k.design * k.vs;
          const t = /\S/.test(ch) ? p.FPDFPageObj_CreateTextObj(doc, k.font, k.design) : 0;
          if (t) {
            setMatrix(p, t, Float32Array.from([k.tm[0], k.tm[1], k.tm[2], k.tm[3], 0, 0]));
            const ext = (str: string) => {
              const w = allocUtf16(p, str);
              try { if (!p.FPDFText_SetText(t, w)) return null; } finally { m._free(w); }
              const q = objQuad(p, t, [0, 0, 0, 0]).map(([x, y]) => x * op.dir[0] + y * op.dir[1]);
              return Math.max(...q) - Math.min(...q);
            };
            const a1 = ext(ch), a2 = ext(ch + ch);
            if (a1 != null && a2 != null && a2 > a1) v = a2 - a1;
          }
          vAdvCache.set(key, v);
        }
        return v;
      };
      const spacing = (k: ChunkInfo, ch: string) => ((k.c.tc ?? 0) + (ch === ' ' ? k.c.tw ?? 0 : 0)) * (op.vertical ? k.vs : k.hs);

      // ── Lay out every character: kept characters at their original positions /
      // gaps, new ones by advance + Tc / Tw + the face's kerning.
      interface Ch { ch: string; k: ChunkInfo; u: number }
      interface Ent { ch: string; k: ChunkInfo; kern: number; span: number }
      const order: Ent[] = [];
      const bySpan = new Map<number, Ent[]>();
      for (const k of infos) {
        [...k.c.text].forEach((ch, i) => {
          const e: Ent = { ch, k, kern: k.c.kern?.[i] ?? 0, span: k.c.span ?? 0 };
          order.push(e);
          const l = bySpan.get(e.span) ?? [];
          l.push(e);
          bySpan.set(e.span, l);
        });
      }
      // Kerning is applied to new characters only where the original line was
      // kerned (a typesetter's TJ adjustments) — text set without kerning stays so.
      const kernedSpan = new Set<number>();
      const fixed = new Map<Ent, number>(); // absolute position (kept prefix)
      const gap = new Map<Ent, number>(); // gap from the previous character (kept suffix)
      for (const [span, list] of bySpan) {
        const old = (op.spanOld?.[span] ?? []).flatMap((i) => oldPens.get(handles.get(i) ?? textObj(i)) ?? []);
        if (!old.length) continue;
        let pre = 0;
        while (pre < list.length && pre < old.length && list[pre].ch === old[pre].ch) pre++;
        let suf = 0;
        while (suf < list.length - pre && suf < old.length - pre && list[list.length - 1 - suf].ch === old[old.length - 1 - suf].ch) suf++;
        for (let i = 0; i < pre; i++) fixed.set(list[i], old[i].u);
        const k0 = list[0].k;
        for (let i = 1; i < old.length && !op.vertical; i++) {
          const nat = advOf(k0, old[i - 1].ch) + spacing(k0, old[i - 1].ch);
          if (Math.abs(old[i].u - old[i - 1].u - nat) > 0.004 * k0.design * k0.vs) { kernedSpan.add(span); break; }
        }
        for (let i = 1; i < suf; i++) gap.set(list[list.length - suf + i], old[old.length - suf + i].u - old[old.length - suf + i - 1].u);
      }
      const chars: Ch[] = [];
      let u = start;
      order.forEach((e, i) => {
        if (fixed.has(e)) u = fixed.get(e)!;
        else if (i > 0 && gap.has(e)) u += gap.get(e)!;
        else if (i > 0) {
          const prev = order[i - 1];
          u += advOf(prev.k, prev.ch) + spacing(prev.k, prev.ch) + (prev.k === e.k && !op.vertical && kernedSpan.has(e.span) ? (e.kern / 1000) * e.k.design * e.k.hs : 0);
        }
        chars.push({ ch: e.ch, k: e.k, u });
      });

      // ── Objects: consecutive characters of a chunk share one object while the
      // object's own layout puts them where they belong; a kerned / gapped pair
      // starts a new object. The first group of a reused chunk IS the original
      // object (every bit of its state kept).
      const draw = (k: ChunkInfo, text: string, u0: number, reuse: boolean) => {
        const at = (uu: number): [number, number] => fromFrame(uu, k.vT, op.origin, op.dir);
        if (reuse) {
          reused.add(k.tmpl);
          const w = allocUtf16(p, text);
          try {
            if (!p.FPDFText_SetText(k.tmpl, w)) throw new Error('FPDFText_SetText failed.');
          } finally { m._free(w); }
          const [x, y] = at(u0);
          if (Math.abs(x - k.tm[4]) > 0.001 || Math.abs(y - k.tm[5]) > 0.001) setMatrix(p, k.tmpl, Float32Array.from([k.tm[0], k.tm[1], k.tm[2], k.tm[3], x, y]));
          if (/\S/.test(text)) newEnd = Math.max(newEnd, extent(k.tmpl)[1]);
          after = k.tmpl;
          return;
        }
        const blank = !/\S/.test(text);
        if (blank && glyphAdvance(p, k.font, ' ', k.design) <= 0) return;
        const o = p.FPDFPageObj_CreateTextObj(doc, k.font, k.design);
        if (!o) throw new Error('Could not create the edited text.');
        const w = allocUtf16(p, text);
        try {
          if (!p.FPDFText_SetText(o, w)) throw new Error('Could not set the edited text.');
        } finally { m._free(w); }
        let [x, y] = at(u0);
        if (op.vertical && !k.own) {
          // A horizontal face in a vertical line: centre the glyph on the column,
          // its top at the pen (DW2's default 0.88 em position vector).
          const gw = glyphAdvance(p, k.font, text, k.design) * k.hs;
          const r = [k.tm[0] / k.hs, k.tm[1] / k.hs];
          const up = [k.tm[2] / k.vs, k.tm[3] / k.vs];
          x += -r[0] * gw / 2 - up[0] * 0.88 * k.design * k.vs;
          y += -r[1] * gw / 2 - up[1] * 0.88 * k.design * k.vs;
        }
        setMatrix(p, o, Float32Array.from([k.tm[0], k.tm[1], k.tm[2], k.tm[3], x, y]));
        const [fr, fg, fb, fa] = readFillColor(p, k.tmpl);
        const [sr, sg, sb, sa] = readStrokeColor(p, k.tmpl);
        const mode = p.FPDFTextObj_GetTextRenderMode(k.tmpl);
        const col = k.c.color ?? [fr, fg, fb];
        p.FPDFPageObj_SetFillColor(o, col[0], col[1], col[2], fa);
        p.FPDFPageObj_SetStrokeColor(o, sr, sg, sb, sa);
        if (mode % 4 === 1 || mode % 4 === 2) p.FPDFPageObj_SetStrokeWidth(o, readStrokeWidth(p, k.tmpl));
        if (mode) p.FPDFTextObj_SetTextRenderMode(o, mode);
        p.FPDFPage_InsertObjectAtIndex(page, o, indexOf(after) + 1);
        after = o;
        if (!blank) newEnd = Math.max(newEnd, extent(o)[1]);
      };
      let ci = 0;
      for (const k of infos) {
        const mine = chars.slice(ci, ci + [...k.c.text].length);
        ci += mine.length;
        let reuse = !!k.c.reuse && k.own && !reused.has(k.tmpl);
        let g: Ch[] = [];
        const flush = () => {
          if (!g.length) return;
          draw(k, g.map((c) => c.ch).join(''), g[0].u, reuse);
          reuse = false;
          g = [];
        };
        for (const c of mine) {
          if (g.length) {
            const prev = g[g.length - 1];
            // Natural next position inside one object: the reused original applies
            // its own Tc / Tw; a new object has none.
            const nat = prev.u + advOf(k, prev.ch) + (reuse ? spacing(k, prev.ch) : 0);
            if ((op.vertical && !k.own) || Math.abs(c.u - nat) > 0.01) flush();
          }
          g.push(c);
        }
        flush();
      }

      // Remove the replaced glyphs (not emitted by GenerateContent → gone from the file).
      for (const i of op.blank) {
        const o = handles.get(i)!;
        if (!reused.has(o)) p.FPDFPageObj_SetIsActive(o, false);
      }
      const oldEnd = op.oldEndU ?? start;
      const dx = newEnd - oldEnd;
      if (Math.abs(dx) > 0.01) {
        for (const i of op.shift) p.FPDFPageObj_Transform(handles.get(i)!, 1, 0, 0, 1, op.dir[0] * dx, op.dir[1] * dx);
      }
      // Underlines / strike-throughs / highlights follow the text.
      for (const d of decoHandles) {
        const n0 = mapU(d.u0, start, oldEnd, newEnd, dx);
        const n1 = mapU(d.u1, start, oldEnd, newEnd, dx);
        if (Math.abs(n0 - d.u0) < 0.01 && Math.abs(n1 - d.u1) < 0.01) continue;
        if (n1 - n0 < 0.5) { p.FPDFPageObj_SetIsActive(d.obj, false); continue; }
        const t = stretchAlong(op.dir, op.origin, d.u0, d.u1, n0, n1);
        p.FPDFPageObj_Transform(d.obj, t[0], t[1], t[2], t[3], t[4], t[5]);
      }
      if (!p.FPDFPage_GenerateContent(page)) throw new Error('FPDFPage_GenerateContent failed.');
      return { bytes: saveDoc(p, doc), dx };
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (msg === 'unreachable' || e instanceof WebAssembly.RuntimeError) {
      modulePromise = null;
      throw new Error('A PDFium internal error occurred — the document is unchanged. Try again.');
    }
    throw e;
  }
}

/**
 * The document's own embedded faces on a page, rebuilt as loadable web fonts
 * (keyed by `PdfTextSpan.fontKey`) so the inline editor types in the REAL face.
 * An embedded subset has no Unicode cmap; each character the page draws is
 * matched to its glyph by outline box + advance (PDFium's glyph path vs. the
 * program's glyphs, via fontkit) and a cmap is written (textedit-sfnt.ts).
 * Fonts that aren't embedded, or whose program isn't an sfnt (bare CFF /
 * Type 1), are skipped — the editor uses the matched face for those.
 */
export async function pageWebFonts(src: Uint8Array, pageIndex: number): Promise<Record<string, { bytes: Uint8Array; weight: number; italic: boolean; name: string; id: string }>> {
  const [{ default: fontkit }, { withUnicodeCmap, buildCffWebFont }] = await Promise.all([import('./fontkit.ts'), import('./textedit-sfnt')]);
  return withPage(src, pageIndex, (p, _doc, page, textPage) => {
    const fonts = new Map<string, { font: number; chars: Set<string>; name: string }>();
    const n = p.FPDFPage_CountObjects(page);
    for (let i = 0; i < n; i++) {
      const obj = p.FPDFPage_GetObject(page, i);
      if (p.FPDFPageObj_GetType(obj) !== FPDF_PAGEOBJ_TEXT) continue;
      const font = p.FPDFTextObj_GetFont(obj);
      if (!font || !p.FPDFFont_GetIsEmbedded(font)) continue;
      const name = readFontName(p, font);
      const key = fontKeyOf(p, font, name);
      let e = fonts.get(key);
      if (!e) { e = { font, chars: new Set(), name }; fonts.set(key, e); }
      for (const ch of readObjText(p, textPage, obj)) if (/\S/.test(ch)) e.chars.add(ch);
    }
    const out: Record<string, { bytes: Uint8Array; weight: number; italic: boolean; name: string; id: string }> = {};
    const m = p.pdfium;
    for (const [key, e] of fonts) {
      // A font object's program never changes; its rebuilt face is reused across
      // commits (the key carries the program size).
      const cacheKey = `${key}|${[...e.chars].sort().join('')}`;
      if (webFontCache.has(cacheKey)) {
        const c = webFontCache.get(cacheKey);
        if (c) out[key] = c;
        continue;
      }
      webFontCache.set(cacheKey, null);
      const id = `cpdfe${key.replace(/[^A-Za-z0-9]/g, '').slice(0, 24)}${key.length}`;
      const base = e.name.replace(/^[A-Z]{6}\+/, '');
      const weight = /bold|black|heavy|semibold|demi/i.test(base) ? 700 : 400;
      const italic = /italic|oblique/i.test(base);
      // 1. A TrueType / OpenType program: the program itself, with a Unicode cmap.
      const rebuilt = ((): Uint8Array | null => {
        const prog = fontData(p, e.font);
        if (!prog) return null;
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        let fk: any;
        try { fk = fontkit.create(prog as never); } catch { return null; }
        if (!fk || typeof fk.getGlyph !== 'function') return null;
        const upm = fk.unitsPerEm || 1000;
        // Glyph signatures (em units): control box + advance — built only when the
        // program's own cmap doesn't explain what PDFium draws (subsets have none).
        const sigOf = (g: number) => {
          try {
            const gl = fk.getGlyph(g);
            const b = gl.path.cbox;
            return { id: g, box: Number.isFinite(b.minX) ? [b.minX / upm, b.minY / upm, b.maxX / upm, b.maxY / upm] : [], adv: gl.advanceWidth / upm };
          } catch { return null; }
        };
        let sigs: { id: number; box: number[]; adv: number }[] | null = null;
        const allSigs = () => {
          if (!sigs) {
            sigs = [];
            for (let g = 1; g < Math.min(fk.numGlyphs, 4000); g++) { const s = sigOf(g); if (s) sigs.push(s); }
          }
          return sigs;
        };
        const map = new Map<number, number>();
        const seg = m._malloc(8);
        try {
          for (const ch of [...e.chars, ' ']) {
            const cp = ch.codePointAt(0)!;
            const adv = glyphAdvance(p, e.font, ch, 1000) / 1000;
            let box: number[] = [];
            if (ch !== ' ') {
              const path = p.FPDFFont_GetGlyphPath(e.font, cp, 1000);
              const ns = path ? p.FPDFGlyphPath_CountGlyphSegments(path) : 0;
              if (!ns) return null;
              let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
              for (let s = 0; s < ns; s++) {
                const sg = p.FPDFGlyphPath_GetGlyphPathSegment(path, s);
                if (!sg || !p.FPDFPathSegment_GetPoint(sg, seg, seg + 4)) return null;
                const [x, y] = new Float32Array(m.HEAPU8.buffer, seg, 2);
                x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
              }
              box = [x0, y0, x1, y1];
            }
            // Prefer the program's own cmap when it agrees with what PDFium draws.
            let best = -1, bestD = Infinity;
            try {
              const own = fk.glyphForCodePoint(cp);
              if (own && own.id > 0) {
                const s = sigOf(own.id);
                if (s) { const d = sigDist(s, box, adv); if (d < 0.01) { best = own.id; bestD = d; } }
              }
            } catch { /* no cmap */ }
            if (best < 0) {
              for (const s of allSigs()) {
                const d = sigDist(s, box, adv);
                if (d < bestD) { bestD = d; best = s.id; }
              }
            }
            if (best > 0 && bestD < 0.02) map.set(cp, best);
          }
        } finally { m._free(seg); }
        if (!map.size) return null;
        return withUnicodeCmap(prog, map, { family: id, postscript: id, weight, italic }, { replaceName: true });
      })();
      // 2. Bare CFF / Type 1 / anything else PDFium can draw: rebuild the face as
      //    OpenType-CFF from the outlines PDFium decodes (textedit-sfnt.ts).
      const bytes = rebuilt ?? synthesizeFace(p, e.font, [...e.chars], { family: id, postscript: id, weight, italic }, buildCffWebFont);
      if (bytes) {
        out[key] = { bytes, weight, italic, name: base, id: cacheKey };
        webFontCache.set(cacheKey, out[key]);
      }
    }
    return out;
  });
}

/** Outlines of `chars` in `font` (PDFium-decoded, any program type) as an
 *  OpenType-CFF web font. */
function synthesizeFace(
  p: Pdfium, font: number, chars: string[], names: { family: string; postscript: string; weight: number; italic: boolean },
  build: (g: OutlineGlyph[], n: { family: string; postscript: string; weight: number; italic: boolean }) => Uint8Array,
): Uint8Array | null {
  const m = p.pdfium;
  const pt = m._malloc(8);
  const glyphs: OutlineGlyph[] = [];
  try {
    for (const ch of new Set([...chars, ' '])) {
      const cp = ch.codePointAt(0)!;
      const advance = glyphAdvance(p, font, ch, 1000);
      const path: OutlineGlyph['path'] = [];
      if (/\S/.test(ch)) {
        const gp = p.FPDFFont_GetGlyphPath(font, cp, 1000);
        const ns = gp ? p.FPDFGlyphPath_CountGlyphSegments(gp) : 0;
        if (!ns) continue;
        const bz: number[] = [];
        for (let k = 0; k < ns; k++) {
          const sg = p.FPDFGlyphPath_GetGlyphPathSegment(gp, k);
          if (!sg || !p.FPDFPathSegment_GetPoint(sg, pt, pt + 4)) continue;
          const [fx, fy] = new Float32Array(m.HEAPU8.buffer, pt, 2);
          const x = fx * 1000, y = fy * 1000; // PDFium glyph paths are in em units
          const type = p.FPDFPathSegment_GetType(sg); // 0 line, 1 bezier, 2 move
          if (type === 2) path.push(['M', x, y]);
          else if (type === 0) path.push(['L', x, y]);
          else {
            bz.push(x, y);
            if (bz.length === 6) { path.push(['C', bz[0], bz[1], bz[2], bz[3], bz[4], bz[5]]); bz.length = 0; }
          }
        }
        if (!path.length) continue;
      } else if (advance <= 0) continue;
      glyphs.push({ cp, advance: advance > 0 ? advance : 500, path });
    }
  } finally { m._free(pt); }
  if (!glyphs.some((g) => g.path.length)) return null;
  return build(glyphs, names);
}

const webFontCache = new Map<string, { bytes: Uint8Array; weight: number; italic: boolean; name: string; id: string } | null>();

function sigDist(s: { box: number[]; adv: number }, box: number[], adv: number): number {
  if (!s.box.length !== !box.length) return Infinity;
  let d = Math.abs(s.adv - adv);
  for (let i = 0; i < box.length; i++) d += Math.abs(s.box[i] - box[i]) / 4;
  return d;
}

/** Spike/diagnostic: replace every occurrence of `find` with `replace` in the
 *  text objects on `pageIndex`. Mirrors the native edit_text example so the web
 *  path can be verified the same way. */
export async function replaceTextOnPage(src: Uint8Array, pageIndex: number, find: string, replace: string): Promise<Uint8Array> {
  return withPage(src, pageIndex, (p, doc, page, textPage) => {
    let edited = 0;
    const n = p.FPDFPage_CountObjects(page);
    for (let i = 0; i < n; i++) {
      const obj = p.FPDFPage_GetObject(page, i);
      if (p.FPDFPageObj_GetType(obj) !== FPDF_PAGEOBJ_TEXT) continue;
      const cur = readObjText(p, textPage, obj);
      if (!cur.includes(find)) continue;
      const wide = allocUtf16(p, cur.split(find).join(replace));
      try {
        p.FPDFText_SetText(obj, wide);
        edited++;
      } finally {
        p.pdfium._free(wide);
      }
    }
    if (edited > 0 && !p.FPDFPage_GenerateContent(page)) throw new Error('FPDFPage_GenerateContent failed.');
    return saveDoc(p, doc);
  });
}

/** A redaction region in PDF user space (bottom-left origin, points). */
export interface RedactUserRect {
  pageIndex: number;
  left: number;
  bottom: number;
  right: number;
  top: number;
}

/**
 * SURGICAL text redaction (user decision 2026-07-06): remove the text objects
 * that fall within the marked regions from the page content stream, keeping the
 * rest of the page as real, selectable text. PDFium rebuilds the content stream
 * (FPDFPage_GenerateContent) and saves NON-INCREMENTAL, so cleared text is gone
 * from the output bytes — NOT hidden.
 *
 * Caveat handled by the caller via verification + fallback: on subsetted fonts
 * `FPDFText_SetText(' ')` can fail; we then move the object off-page (its glyphs
 * REMAIN in the bytes) and flag that page in `residualPages`. The caller must
 * treat a residual page as NOT securely redacted and fall back to flattening it.
 * Object-level granularity: a text object overlapping a region is removed whole.
 */
export async function redactTextInRegion(
  src: Uint8Array,
  rects: RedactUserRect[],
): Promise<{ bytes: Uint8Array; residualPages: number[]; suppressed: number; removedBounds: RedactUserRect[] }> {
  const p = await ensurePdfium();
  const m = p.pdfium;
  const srcPtr = m._malloc(src.length);
  m.HEAPU8.set(src, srcPtr);
  const doc = p.FPDF_LoadMemDocument(srcPtr, src.length, '');
  if (!doc) {
    m._free(srcPtr);
    throw new Error('Could not open the document for redaction.');
  }
  const residual = new Set<number>();
  const removedBounds: RedactUserRect[] = [];
  let suppressed = 0;
  const byPage = new Map<number, RedactUserRect[]>();
  for (const r of rects) {
    const a = byPage.get(r.pageIndex);
    if (a) a.push(r);
    else byPage.set(r.pageIndex, [r]);
  }
  const fl = m._malloc(16);
  try {
    for (const [pi, prs] of byPage) {
      const page = p.FPDF_LoadPage(doc, pi);
      if (!page) continue;
      try {
        const n = p.FPDFPage_CountObjects(page);
        for (let i = 0; i < n; i++) {
          const obj = p.FPDFPage_GetObject(page, i);
          if (!obj || p.FPDFPageObj_GetType(obj) !== FPDF_PAGEOBJ_TEXT) continue;
          if (!p.FPDFPageObj_GetBounds(obj, fl, fl + 4, fl + 8, fl + 12)) continue;
          const f = new Float32Array(m.HEAPU8.buffer, fl, 4);
          const [ol, ob, or_, ot] = [f[0], f[1], f[2], f[3]];
          // Overlap the object bbox with any region rect (both PDF user space).
          if (!prs.some((r) => ol < r.right && or_ > r.left && ob < r.top && ot > r.bottom)) continue;
          suppressed += 1;
          // Record the removed object's bounds so the caller can box the ACTUAL
          // removed text (often a whole line), not just the marked sub-region —
          // otherwise removed neighbours would vanish with no black box over them.
          removedBounds.push({ pageIndex: pi, left: ol, bottom: ob, right: or_, top: ot });
          const sp = allocUtf16(p, ' ');
          const ok = p.FPDFText_SetText(obj, sp);
          m._free(sp);
          if (!ok) {
            // Space-clear failed (subsetted font) → hide off-page, but the glyphs
            // stay in the bytes: mark this page residual so the caller flattens it.
            const mtx = readMatrix(p, obj);
            mtx[4] = -99999;
            mtx[5] = -99999;
            setMatrix(p, obj, mtx);
            residual.add(pi);
          }
        }
        p.FPDFPage_GenerateContent(page);
      } finally {
        p.FPDF_ClosePage(page);
      }
    }
    const bytes = saveDoc(p, doc);
    return { bytes, residualPages: [...residual], suppressed, removedBounds };
  } finally {
    m._free(fl);
    p.FPDF_CloseDocument(doc);
    m._free(srcPtr);
  }
}


/**
 * Render ONE page of in-memory bytes to a PNG blob — used to repaint just the
 * page a text edit changed, instead of reloading (and re-rendering) the whole
 * document after every commit. Renders in the page's NATIVE orientation (the
 * viewer ignores /Rotate for display), without annotations (the viewer's
 * annotation layer draws those on top), on white.
 */
export async function renderPageImage(src: Uint8Array, pageIndex: number, targetWidthPx: number, opts: { withAnnotations?: boolean } = {}): Promise<Blob> {
  const { width, height, rgba } = await renderPageRgba(src, pageIndex, targetWidthPx, opts);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  canvas.getContext('2d')!.putImageData(new ImageData(rgba, width, height), 0, 0);
  return await new Promise<Blob>((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not encode the page image.'))), 'image/png'));
}

/**
 * Render ONE page of in-memory bytes to raw RGBA pixels on white. Default is
 * NATIVE orientation (the in-app viewer's convention); `visual: true` renders
 * the page as spec-compliant readers DISPLAY it (/Rotate applied) — used by the
 * page tools (crop preview + auto-trim), whose geometry is in visual space.
 * Either way the area rendered is the page's CropBox.
 */
export async function renderPageRgba(
  src: Uint8Array,
  pageIndex: number,
  targetWidthPx: number,
  opts: { withAnnotations?: boolean; visual?: boolean } = {},
): Promise<{ width: number; height: number; rgba: Uint8ClampedArray<ArrayBuffer> }> {
  return withPage(src, pageIndex, (p, _doc, page) => rasterize(p, page, targetWidthPx, !!opts.withAnnotations, !!opts.visual));
}

/** Render a loaded page to RGBA at `targetWidthPx` on white — native orientation
 *  unless `visual` (then as readers display it, /Rotate applied). */
function rasterize(p: Pdfium, page: number, targetWidthPx: number, withAnnotations: boolean, visual = false): { width: number; height: number; rgba: Uint8ClampedArray<ArrayBuffer> } {
  const opts = { withAnnotations, visual };
  {
    const rot = ((p.FPDFPage_GetRotation(page) % 4) + 4) % 4;
    const dispW = p.FPDF_GetPageWidthF(page);
    const dispH = p.FPDF_GetPageHeightF(page);
    const [nativeW, nativeH] = rot % 2 && !opts.visual ? [dispH, dispW] : [dispW, dispH];
    const w = Math.max(1, Math.round(targetWidthPx));
    const h = Math.max(1, Math.round((targetWidthPx * nativeH) / nativeW));
    const bmp = p.FPDFBitmap_Create(w, h, 0);
    if (!bmp) throw new Error('Could not allocate a page bitmap.');
    try {
      p.FPDFBitmap_FillRect(bmp, 0, 0, w, h, 0xffffffff);
      // rotate = undo the page's own /Rotate → native orientation; FPDF_ANNOT (0x01)
      // only when the caller bakes the page (the viewer draws annotations itself).
      p.FPDF_RenderPageBitmap(bmp, page, 0, 0, w, h, opts.visual ? 0 : (4 - rot) % 4, opts.withAnnotations ? 0x01 : 0);
      const stride = p.FPDFBitmap_GetStride(bmp);
      const ptr = p.FPDFBitmap_GetBuffer(bmp);
      const heap = p.pdfium.HEAPU8;
      const out = new Uint8ClampedArray(new ArrayBuffer(w * h * 4));
      for (let y = 0; y < h; y++) {
        const row = ptr + y * stride;
        for (let x = 0; x < w; x++) {
          const si = row + x * 4; // PDFium bitmaps are BGRx
          const di = (y * w + x) * 4;
          out[di] = heap[si + 2];
          out[di + 1] = heap[si + 1];
          out[di + 2] = heap[si];
          out[di + 3] = 255;
        }
      }
      return { width: w, height: h, rgba: out };
    } finally {
      p.FPDFBitmap_Destroy(bmp);
    }
  }
}

/** A PDFium document held open for rendering many pages in sequence (PDF →
 *  Images). The bytes are copied into the WASM heap ONCE; each page is loaded,
 *  rendered and closed in turn so memory stays bounded to one page bitmap. */
export interface PdfiumRenderDoc {
  pageCount: number;
  /** Displayed page size in PDF points (honours the page's /Rotate). */
  pageSize(pageIndex: number): { width: number; height: number };
  /** Render one page (displayed orientation, annotations baked, on white) to RGBA. */
  renderPage(pageIndex: number, widthPx: number, heightPx: number): { width: number; height: number; rgba: Uint8ClampedArray };
  close(): void;
}

export async function openRenderDoc(src: Uint8Array): Promise<PdfiumRenderDoc> {
  const p = await ensurePdfium();
  const m = p.pdfium;
  const srcPtr = m._malloc(src.length);
  if (!srcPtr) throw new Error('Not enough memory to open this document.');
  m.HEAPU8.set(src, srcPtr);
  const doc = p.FPDF_LoadMemDocument(srcPtr, src.length, '');
  if (!doc) {
    m._free(srcPtr);
    throw new Error('Could not open the document (it may be damaged or password-protected).');
  }
  const count = (p as unknown as { FPDF_GetPageCount(doc: number): number }).FPDF_GetPageCount(doc);
  let closed = false;
  const withLoaded = <T,>(i: number, fn: (page: number) => T): T => {
    if (closed) throw new Error('Document is closed.');
    const page = p.FPDF_LoadPage(doc, i);
    if (!page) throw new Error(`Could not load page ${i + 1}.`);
    try { return fn(page); } finally { p.FPDF_ClosePage(page); }
  };
  return {
    pageCount: count,
    pageSize: (i) => withLoaded(i, (page) => ({ width: p.FPDF_GetPageWidthF(page), height: p.FPDF_GetPageHeightF(page) })),
    renderPage: (i, widthPx, heightPx) => withLoaded(i, (page) => {
      const w = Math.max(1, Math.round(widthPx));
      const h = Math.max(1, Math.round(heightPx));
      const bmp = p.FPDFBitmap_Create(w, h, 0);
      if (!bmp) throw new Error('Not enough memory to render this page at that size.');
      try {
        p.FPDFBitmap_FillRect(bmp, 0, 0, w, h, 0xffffffff);
        // rotate 0 = the page as displayed (its own /Rotate applied); 0x01 = FPDF_ANNOT.
        p.FPDF_RenderPageBitmap(bmp, page, 0, 0, w, h, 0, 0x01);
        const stride = p.FPDFBitmap_GetStride(bmp);
        const ptr = p.FPDFBitmap_GetBuffer(bmp);
        const heap = m.HEAPU8;
        const out = new Uint8ClampedArray(w * h * 4);
        for (let y = 0; y < h; y++) {
          const row = ptr + y * stride;
          for (let x = 0; x < w; x++) {
            const si = row + x * 4; // BGRx
            const di = (y * w + x) * 4;
            out[di] = heap[si + 2];
            out[di + 1] = heap[si + 1];
            out[di + 2] = heap[si];
            out[di + 3] = 255;
          }
        }
        return { width: w, height: h, rgba: out };
      } finally {
        p.FPDFBitmap_Destroy(bmp);
      }
    }),
    close: () => {
      if (closed) return;
      closed = true;
      p.FPDF_CloseDocument(doc);
      m._free(srcPtr);
    },
  };
}

/** PDFium's "password required or incorrect" load error. */
const FPDF_ERR_PASSWORD = 4;

export class PdfPasswordError extends Error {
  constructor() {
    super('This PDF is password-protected.');
    this.name = 'PdfPasswordError';
  }
}

/** A document kept open for many page reads (text + renders). ALWAYS `close()`. */
export interface PdfiumDocument {
  pageCount: number;
  /** Plain text of a page in reading order (PDFium text page). */
  pageText(pageIndex: number): string;
  /** RGBA render of a page at `targetWidthPx`, native orientation, annotations included. */
  renderPage(pageIndex: number, targetWidthPx: number): { width: number; height: number; data: Uint8ClampedArray<ArrayBuffer> };
  close(): void;
}

/** Open `src` once for repeated reads. Throws `PdfPasswordError` when the file
 *  needs a password (or the given one is wrong). */
export async function openPdfiumDocument(src: Uint8Array, password = ''): Promise<PdfiumDocument> {
  const p = await ensurePdfium();
  const m = p.pdfium;
  const srcPtr = m._malloc(src.length);
  m.HEAPU8.set(src, srcPtr);
  const doc = p.FPDF_LoadMemDocument(srcPtr, src.length, password);
  if (!doc) {
    const err = p.FPDF_GetLastError();
    m._free(srcPtr);
    if (err === FPDF_ERR_PASSWORD) throw new PdfPasswordError();
    throw new Error('This file couldn’t be read as a PDF.');
  }
  let closed = false;
  const withLoaded = <T>(pageIndex: number, fn: (page: number) => T): T => {
    if (closed) throw new Error('Document is closed.');
    const page = p.FPDF_LoadPage(doc, pageIndex);
    if (!page) throw new Error(`Could not load page ${pageIndex + 1}.`);
    try { return fn(page); } finally { p.FPDF_ClosePage(page); }
  };
  return {
    pageCount: p.FPDF_GetPageCount(doc),
    pageText: (pageIndex) =>
      withLoaded(pageIndex, (page) => {
        const tp = p.FPDFText_LoadPage(page);
        if (!tp) return '';
        try {
          const n = p.FPDFText_CountChars(tp);
          if (n <= 0) return '';
          const buf = m._malloc((n + 1) * 2);
          try {
            const written = p.FPDFText_GetText(tp, 0, n, buf); // UTF-16LE incl. NUL
            const u16 = new Uint16Array(m.HEAPU8.buffer, buf, Math.max(0, written - 1));
            let s = '';
            for (let i = 0; i < u16.length; i += 4096) s += String.fromCharCode(...u16.subarray(i, i + 4096));
            return s;
          } finally {
            m._free(buf);
          }
        } finally {
          p.FPDFText_ClosePage(tp);
        }
      }),
    renderPage: (pageIndex, targetWidthPx) =>
      withLoaded(pageIndex, (page) => {
        const r = rasterize(p, page, targetWidthPx, true);
        return { width: r.width, height: r.height, data: r.rgba };
      }),
    close: () => {
      if (closed) return;
      closed = true;
      p.FPDF_CloseDocument(doc);
      m._free(srcPtr);
    },
  };
}
