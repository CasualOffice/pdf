// Copyright (c) 2026 Casual Office. SPDX-License-Identifier: Apache-2.0
/**
 * Commit one Edit-text change, span by span (see textedit-spans.ts).
 *
 * Three cases, one engine:
 *  - **direct** (default): the changed spans' glyphs are REMOVED from the page
 *    content (PDFium), unchanged spans after them are shifted so nothing
 *    overlaps, and the new spans are drawn with pdf-lib — each in its own
 *    matched face (bold stays bold, italic stays italic). When a change is a
 *    plain text change inside one span whose font is fully embedded and already
 *    has every character, the original object is rewritten in place instead
 *    (the exact original typeface).
 *  - **overlay** (non-destructive): cover the changed region with the page
 *    colour and draw on top; nothing in the content stream is rewritten.
 *  - **scanned / OCR** (the run is invisible text over an image): the reader
 *    sees PIXELS, so the old words are erased from the image (an ink-only
 *    background reconstruction, `scan-erase.ts`, drawn as a patch over the
 *    scan), the old invisible words are removed, and the new words are drawn
 *    VISIBLY in a matched look — so the page shows them once and search finds
 *    the new words, not the old ones.
 */
import type { PDFDocument, PDFFont, PDFPage } from 'pdf-lib';
import type { PdfTextRun } from './textedit-pdfium';
import { diffSpans, normalizeSpans, sameStyle, spansText, type EditSpan, type SpanStyle } from './textedit-spans';

export interface ResolvedFace {
  bytes: Uint8Array;
  /** true = the run's own / metric-compatible typeface; false = a Unicode fallback. */
  preserved: boolean;
}

export interface RunEditRequest {
  pageIndex: number;
  run: PdfTextRun;
  spans: EditSpan[];
  mode: 'direct' | 'overlay';
  /** Page colour behind the run (overlay cover). RGB 0–255. */
  bgColor?: [number, number, number];
  /** Scanned runs: the erased background patch (PNG) and where it goes (PDF points). */
  patch?: { png: Uint8Array; rect: { left: number; bottom: number; right: number; top: number } };
  /** Embeddable face for a style (+ the text it must cover), or null → standard-14. */
  resolveFont: (style: SpanStyle, text: string) => Promise<ResolvedFace | null>;
}

export interface RunEditResult {
  bytes: Uint8Array;
  /** A drawn span fell back to a standard font (typeface changed). */
  substituted: boolean;
  /** Original glyphs remain in the file (overlay, or an object that couldn't be blanked). */
  residual: boolean;
  /** Nothing changed. */
  unchanged: boolean;
}

interface Face {
  width(text: string, size: number): number;
  draw(page: PDFPage, text: string, x: number, y: number, size: number, color: string): void;
  substituted: boolean;
}

function parseRgb(css: string): [number, number, number] {
  const m = /rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i.exec(css);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : [0, 0, 0];
}

function standardName(style: SpanStyle): string {
  const f = `${style.fontFamily} ${style.fontBaseName}`.toLowerCase();
  const mono = /courier|mono|consol/.test(f);
  const serif = !mono && /times|serif|georgia|roman|garamond|minion|tinos|cambria|caladea/.test(f) && !/sans/.test(style.fontBaseName.toLowerCase());
  const bold = style.fontWeight >= 600;
  const it = style.fontItalic;
  if (mono) return bold ? (it ? 'CourierBoldOblique' : 'CourierBold') : (it ? 'CourierOblique' : 'Courier');
  if (serif) return bold ? (it ? 'TimesRomanBoldItalic' : 'TimesRomanBold') : (it ? 'TimesRomanItalic' : 'TimesRoman');
  return bold ? (it ? 'HelveticaBoldOblique' : 'HelveticaBold') : (it ? 'HelveticaOblique' : 'Helvetica');
}

/** A face that can draw `text` in `style` into `doc`: the resolved embedded face
 *  when there is one, else the matching standard-14 font (with per-character
 *  Unicode fallback for anything WinAnsi can't encode). */
async function makeFace(doc: PDFDocument, style: SpanStyle, text: string, resolved: ResolvedFace | null): Promise<Face> {
  const lib = await import('pdf-lib');
  const colorOf = (c: string) => { const [r, g, b] = parseRgb(c); return lib.rgb(r / 255, g / 255, b / 255); };
  let font: PDFFont | null = null;
  let preserved = false;
  if (resolved) {
    const fontkit = (await import('./fontkit.ts')).default;
    doc.registerFontkit(fontkit);
    try {
      font = await doc.embedFont(resolved.bytes, { subset: true });
    } catch {
      try { font = await doc.embedFont(resolved.bytes, { subset: false }); } catch { font = null; }
    }
    preserved = !!font && resolved.preserved;
  }
  if (font) {
    let ok = true;
    try { font.encodeText(text); } catch { ok = false; }
    if (ok) {
      const f = font;
      return {
        width: (t, s) => f.widthOfTextAtSize(t, s),
        draw: (page, t, x, y, s, c) => page.drawText(t, { x, y, size: s, font: f, color: colorOf(c) }),
        substituted: !preserved,
      };
    }
  }
  const std = await doc.embedFont(lib.StandardFonts[standardName(style) as keyof typeof lib.StandardFonts]);
  let encodable = true;
  try { std.encodeText(text); } catch { encodable = false; }
  if (encodable) {
    return {
      width: (t, s) => std.widthOfTextAtSize(t, s),
      draw: (page, t, x, y, s, c) => page.drawText(t, { x, y, size: s, font: std, color: colorOf(c) }),
      substituted: true,
    };
  }
  const { textWriter } = await import('./pdf-text');
  const w = await textWriter(doc, [text], { bold: style.fontWeight >= 600 });
  return {
    width: (t, s) => w.width(t, s),
    draw: (page, t, x, y, s, c) => w.draw(page, t, { x, y, size: s, color: colorOf(c) }),
    substituted: true,
  };
}

/** Faces for a list of styled texts, deduplicated by style. */
async function facesFor(doc: PDFDocument, items: { text: string; style: SpanStyle }[], req: RunEditRequest): Promise<Face[]> {
  const byKey = new Map<string, { style: SpanStyle; text: string; idx: number[] }>();
  items.forEach((it, i) => {
    const k = JSON.stringify([it.style.fontBaseName, it.style.fontWeight >= 600, it.style.fontItalic, it.style.fontFamily]);
    const e = byKey.get(k);
    if (e) { e.text += it.text; e.idx.push(i); } else byKey.set(k, { style: it.style, text: it.text, idx: [i] });
  });
  const out: Face[] = new Array(items.length);
  for (const e of byKey.values()) {
    let resolved: ResolvedFace | null = null;
    try { resolved = await req.resolveFont(e.style, e.text); } catch { resolved = null; }
    const face = await makeFace(doc, e.style, e.text, resolved);
    for (const i of e.idx) out[i] = face;
  }
  return out;
}

const WS = /^\s*$/;
// pdf-lib yields to the event loop every ~100 objects by default (parse) and
// every 50 (save) — on a 500-page document that alone turns a commit into a
// second. A commit is one short task; don't yield.
const FAST_LOAD = { parseSpeed: Infinity, updateMetadata: false } as const;
const FAST_SAVE = { objectsPerTick: Infinity } as const;

/** Apply one span-level text edit to `src`. */
export async function commitRunEdit(src: Uint8Array, req: RunEditRequest & { noInplace?: boolean }): Promise<RunEditResult> {
  const { run, pageIndex } = req;
  const lib = await import('pdf-lib');
  const orig = run.spans.map((s) => ({ text: s.text, style: s as SpanStyle }));
  const out = normalizeSpans(req.spans);
  if (!run.invisible && spansText(out) === spansText(orig) && out.length === orig.length && out.every((s, i) => sameStyle(s.style, orig[i].style))) {
    return { bytes: src, substituted: false, residual: false, unchanged: true };
  }

  // ── Scanned (OCR) line: erase the pixels, remove the old invisible words, draw the new ones visibly.
  if (run.invisible) {
    const { applyRunObjectPlan } = await import('./textedit-pdfium');
    const all = run.spans.flatMap((s) => s.indices);
    const { bytes: blanked, residual } = await applyRunObjectPlan(src, pageIndex, { blank: all, shift: [], dx: 0 });
    const doc = await lib.PDFDocument.load(blanked, FAST_LOAD);
    const page = doc.getPage(pageIndex);
    if (req.patch) {
      const img = await doc.embedPng(req.patch.png);
      const r = req.patch.rect;
      page.drawImage(img, { x: r.left, y: r.bottom, width: r.right - r.left, height: r.top - r.bottom });
    } else {
      const [br, bg, bb] = req.bgColor ?? [255, 255, 255];
      const pad = run.fontSizePt * 0.15;
      page.drawRectangle({ x: run.left - pad, y: run.bottom - pad, width: run.right - run.left + 2 * pad, height: run.top - run.bottom + 2 * pad, color: lib.rgb(br / 255, bg / 255, bb / 255) });
    }
    const faces = await facesFor(doc, out, req);
    let x = run.spans[0]?.left ?? run.left;
    out.forEach((s, i) => {
      if (!WS.test(s.text)) faces[i].draw(page, s.text, x, run.baseline, s.style.fontSizePt, s.style.color);
      x += faces[i].width(s.text, s.style.fontSizePt);
    });
    return { bytes: await doc.save(FAST_SAVE), substituted: false, residual, unchanged: false };
  }

  const d = diffSpans(orig, out);
  const oldMid = d.oldMiddle.map((i) => run.spans[i]);
  const suffixSpans = run.spans.slice(run.spans.length - d.suffix);
  const startX = oldMid.length
    ? oldMid[0].left
    : suffixSpans.length
      ? suffixSpans[0].left
      : (run.spans[d.prefix - 1]?.right ?? run.left);

  // In place: one span → one span, same style, the font fully embedded, one
  // object, and every character already drawn by THAT span (an untagged subset
  // may hold nothing else) → keep the exact original face.
  const spanChars = new Set(oldMid.length ? oldMid[0].text : '');
  const inplace =
    !req.noInplace &&
    req.mode === 'direct' &&
    oldMid.length === 1 &&
    d.newMiddle.length === 1 &&
    oldMid[0].indices.length === 1 &&
    !oldMid[0].subsetted &&
    sameStyle(oldMid[0], d.newMiddle[0].style) &&
    d.newMiddle[0].text.trim().length > 0 &&
    [...d.newMiddle[0].text].every((c) => spanChars.has(c) || c === ' ');

  // Measure (a scratch document — the faces' metrics are what get drawn).
  const scratch = await lib.PDFDocument.create();
  const measureItems = [...d.newMiddle, ...oldMid.map((s) => ({ text: s.text, style: s as SpanStyle }))];
  const mFaces = inplace ? [] : await facesFor(scratch, measureItems, req);
  const wNew = inplace ? 0 : d.newMiddle.reduce((w, s, i) => w + mFaces[i].width(s.text, s.style.fontSizePt), 0);
  const wOld = inplace ? 0 : oldMid.reduce((w, s, i) => w + mFaces[d.newMiddle.length + i].width(s.text, s.fontSizePt), 0);
  let dx = wNew - wOld;
  if (!inplace && suffixSpans.length) {
    // Never let the new GLYPHS run into the kept text after it (a trailing
    // space is layout — the gap to the next span is already in its position).
    const tail = d.newMiddle.length ? d.newMiddle[d.newMiddle.length - 1] : null;
    const tailWs = tail ? tail.text.length - tail.text.trimEnd().length : 0;
    const wTrim = tail && tailWs ? wNew - mFaces[d.newMiddle.length - 1].width(tail.text.slice(tail.text.length - tailWs), tail.style.fontSizePt) : wNew;
    const minDx = startX + wTrim - suffixSpans[0].left;
    if (dx < minDx) dx = minDx;
  }

  if (req.mode === 'overlay') {
    const doc = await lib.PDFDocument.load(src, FAST_LOAD);
    const page = doc.getPage(pageIndex);
    const [br, bg, bb] = req.bgColor ?? [255, 255, 255];
    const pad = Math.max(0.5, run.fontSizePt * 0.06);
    const coverRight = suffixSpans.length && Math.abs(dx) > 0.01 ? run.right : (oldMid.length ? oldMid[oldMid.length - 1].right : startX);
    if (coverRight > startX) {
      page.drawRectangle({ x: startX - pad, y: run.bottom - pad, width: coverRight - startX + 2 * pad, height: run.top - run.bottom + 2 * pad, color: lib.rgb(br / 255, bg / 255, bb / 255) });
    }
    const redraw = [...d.newMiddle, ...(Math.abs(dx) > 0.01 ? suffixSpans.map((s) => ({ text: s.text, style: s as SpanStyle })) : [])];
    const faces = await facesFor(doc, redraw, req);
    let x = startX;
    let substituted = false;
    redraw.forEach((s, i) => {
      if (i === d.newMiddle.length) x = suffixSpans[0].left + dx;
      if (!WS.test(s.text)) { faces[i].draw(page, s.text, x, run.baseline, s.style.fontSizePt, s.style.color); substituted ||= faces[i].substituted; }
      x += faces[i].width(s.text, s.style.fontSizePt);
    });
    return { bytes: await doc.save(FAST_SAVE), substituted, residual: true, unchanged: false };
  }

  // Direct: remove the changed glyphs, shift what follows, draw the new spans.
  const { applyRunObjectPlan } = await import('./textedit-pdfium');
  let res: Awaited<ReturnType<typeof applyRunObjectPlan>>;
  try {
    res = await applyRunObjectPlan(src, pageIndex, {
      blank: oldMid.flatMap((s) => s.indices),
      inplace: inplace ? { index: oldMid[0].indices[0], text: d.newMiddle[0].text } : undefined,
      shift: suffixSpans.flatMap((s) => s.indices),
      dx,
    });
  } catch (e) {
    // The original font couldn't take the text after all → draw it instead.
    if (inplace) return commitRunEdit(src, { ...req, noInplace: true });
    throw e;
  }
  if (inplace || !d.newMiddle.some((s) => !WS.test(s.text))) {
    return { bytes: res.bytes, substituted: false, residual: res.residual, unchanged: false };
  }
  const doc = await lib.PDFDocument.load(res.bytes, FAST_LOAD);
  const page = doc.getPage(pageIndex);
  const faces = await facesFor(doc, d.newMiddle, req);
  let x = startX;
  let substituted = false;
  d.newMiddle.forEach((s, i) => {
    if (!WS.test(s.text)) { faces[i].draw(page, s.text, x, run.baseline, s.style.fontSizePt, s.style.color); substituted ||= faces[i].substituted; }
    x += faces[i].width(s.text, s.style.fontSizePt);
  });
  return { bytes: await doc.save(FAST_SAVE), substituted, residual: res.residual, unchanged: false };
}
