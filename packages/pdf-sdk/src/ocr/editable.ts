// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * Convert a SCANNED PDF into an EDITABLE one (Acrobat's "Recognize text →
 * Editable text" / ClearScan, on device).
 *
 * Per page:
 *  1. Render the page (native orientation) near the scan's own resolution and
 *     recognise it with PaddleOCR PP-OCRv5 (`OcrSession`) — lines, plus each
 *     character's x from the CTC alignment → words (`splitWords`).
 *  2. Per line, read the ink back (`eraseText`, a port of the author's
 *     graphic-trans mask/erase): colour, stroke weight → bold, serif feet →
 *     serif, slant → italic; then erase ONLY that ink from the page image,
 *     filling from the local background field. Never erased: words the
 *     recogniser is unsure of (kept as pixels + flagged for review), lines whose
 *     ink can't be separated cleanly from their background, and straight rules
 *     (table lines) crossing a line box. Photos, logos, stamps and signatures
 *     aren't text lines, so they stay as they are.
 *  3. Rebuild the page: the cleaned image as the background (JPEG when the scan
 *     was JPEG, else PNG), and every line as REAL text in a matched open face
 *     (Arimo / Tinos, bold / italic faces; Noto for other scripts), sized from
 *     the glyph outlines to the scanned ink box, baseline-aligned, horizontally
 *     scaled to the ink width, each word placed at its scanned x (one TJ per
 *     line, so Edit text sees a whole line), in the ink colour. Unsure words are
 *     invisible text over their kept pixels, so they're still searchable.
 * Pages that already carry visible text are left alone.
 *
 * Output rewrites the file (pdf-lib save): prior signatures are invalidated.
 */
import type { OcrLine } from './index';
import { boldFlags, columnInk, estimateSlant, inkExtent, fitHorizontal, ruleMask, splitWords, tjAdjust, type WordBox } from './editable-core';

export type ConvertMode = 'editable' | 'searchable';

export interface ConvertProgress {
  stage: 'download' | 'page' | 'save';
  /** download: bytes so far; page: pages finished. */
  done: number;
  total: number;
  /** 1-based page number being worked on (stage 'page'). */
  page?: number;
  /** What's happening on that page. */
  step?: 'render' | 'recognize' | 'rebuild';
}

export interface ConvertOptions {
  mode?: ConvertMode;
  /** 0-based page indices (default: all). */
  pages?: number[];
  /** Words below this recognition score are kept as image and flagged (default 0.75). */
  minWordScore?: number;
  /** Add a review note over each word kept as image (default true). */
  markUnsure?: boolean;
  onProgress?: (p: ConvertProgress) => void;
  signal?: AbortSignal;
}

export interface UnsureWord {
  pageIndex: number;
  text: string;
  score: number;
  /** PDF user-space rect (points, y up). */
  rect: { x: number; y: number; width: number; height: number };
}

export interface ConvertResult {
  bytes: Uint8Array;
  mode: ConvertMode;
  /** Pages converted. */
  pages: number[];
  /** Pages skipped because they already have real text. */
  skipped: number[];
  lines: number;
  /** Words drawn as real text. */
  words: number;
  /** Words kept as image (too unsure to replace). */
  unsure: UnsureWord[];
  /** Typefaces used (display names). */
  fonts: string[];
}

const abortError = () => new DOMException('Conversion cancelled', 'AbortError');

interface Outline { minX: number; maxX: number; minY: number; maxY: number; advance: number }
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const parsed = new WeakMap<Uint8Array, any>();
async function fontkitFont(bytes: Uint8Array) {
  let f = parsed.get(bytes);
  if (!f) {
    const fontkit = (await import('../fontkit.ts')).default;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    f = fontkit.create(bytes as any) as any;
    parsed.set(bytes, f);
  }
  return f;
}
/** Glyph-outline extents + advance of `text` in font units (fontkit, no kerning — matches the PDF /W advances). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function outline(f: any, text: string): Outline {
  const run = f.layout(text);
  let x = 0, minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const g of run.glyphs as { bbox: { minX: number; maxX: number; minY: number; maxY: number }; advanceWidth: number }[]) {
    const b = g.bbox;
    if (b && b.maxX > b.minX) {
      minX = Math.min(minX, x + b.minX); maxX = Math.max(maxX, x + b.maxX);
      minY = Math.min(minY, b.minY); maxY = Math.max(maxY, b.maxY);
    }
    x += g.advanceWidth;
  }
  return Number.isFinite(minX) ? { minX, maxX, minY, maxY, advance: x } : { minX: 0, maxX: x, minY: 0, maxY: 0, advance: x };
}

/** The largest image painted on a page: its pixel width and whether it's a JPEG. */
async function scanImageInfo(page: import('pdf-lib').PDFPage): Promise<{ pxW: number; jpeg: boolean } | null> {
  const { PDFDict, PDFName, PDFStream, PDFNumber, PDFArray } = await import('pdf-lib');
  let best: { pxW: number; jpeg: boolean } | null = null;
  const seen = new Set<unknown>();
  const visit = (res: unknown, depth: number) => {
    if (!(res instanceof PDFDict) || depth > 4) return;
    const xo = res.lookup(PDFName.of('XObject'));
    if (!(xo instanceof PDFDict)) return;
    for (const key of xo.keys()) {
      const obj = xo.lookup(key);
      if (!(obj instanceof PDFStream) || seen.has(obj)) continue;
      seen.add(obj);
      const sub = obj.dict.lookup(PDFName.of('Subtype'));
      if (sub === PDFName.of('Image')) {
        const w = obj.dict.lookup(PDFName.of('Width'));
        const pxW = w instanceof PDFNumber ? w.asNumber() : 0;
        const filt = obj.dict.lookup(PDFName.of('Filter'));
        const names = filt instanceof PDFArray ? filt.asArray().map(String) : filt ? [String(filt)] : [];
        if (!best || pxW > best.pxW) best = { pxW, jpeg: names.some((n) => /DCT|JPX/.test(n)) };
      } else if (sub === PDFName.of('Form')) visit(obj.dict.lookup(PDFName.of('Resources')), depth + 1);
    }
  };
  visit(page.node.Resources(), 0);
  return best;
}

async function encodeImage(rgba: Uint8ClampedArray, w: number, h: number, jpeg: boolean): Promise<Uint8Array> {
  const data = new ImageData(new Uint8ClampedArray(rgba), w, h);
  let blob: Blob;
  if (typeof OffscreenCanvas !== 'undefined') {
    const c = new OffscreenCanvas(w, h);
    c.getContext('2d')!.putImageData(data, 0, 0);
    blob = await c.convertToBlob(jpeg ? { type: 'image/jpeg', quality: 0.88 } : { type: 'image/png' });
  } else {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    c.getContext('2d')!.putImageData(data, 0, 0);
    blob = await new Promise<Blob>((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('Could not encode the page image.'))), jpeg ? 'image/jpeg' : 'image/png', 0.88));
  }
  return new Uint8Array(await blob.arrayBuffer());
}

/** Pages (0-based) whose VISIBLE text is substantial — they're not scans. */
async function hasRealText(bytes: Uint8Array, pageIndex: number): Promise<boolean> {
  try {
    const { listTextRuns } = await import('../textedit-pdfium');
    const runs = await listTextRuns(bytes, pageIndex);
    const chars = runs.filter((r) => !r.invisible).reduce((n, r) => n + r.text.replace(/\s+/g, '').length, 0);
    return chars >= 20;
  } catch {
    return false;
  }
}

interface LinePlan {
  line: OcrLine;
  er: import('../scan-erase').EraseResult;
  words: (WordBox & { keep: boolean })[];
  /** Bottom / height of the line's own ink (image px). */
  inkBottom?: number;
  inkH?: number;
  /** The face the line is redrawn in; null → the whole line stays as pixels. */
  face: null | {
    resolved: import('../textedit-fonts').ResolvedFont;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    fk: any;
    upm: number;
    size: number;
    snapped?: number;
    bold: boolean;
    italic: boolean;
  };
}

/**
 * Convert `bytes`. `mode: 'searchable'` adds the invisible OCR text layer (the
 * page images are untouched); `'editable'` (default) rebuilds each scanned page
 * as a cleaned background image + real, editable text.
 */
export async function convertScannedPdf(bytes: Uint8Array, opts: ConvertOptions = {}): Promise<ConvertResult> {
  const mode = opts.mode ?? 'editable';
  const minWordScore = opts.minWordScore ?? 0.75;
  const signal = opts.signal;
  const lib = await import('pdf-lib');
  const { PDFDocument, PDFName, PDFNumber, PDFOperator, PDFHexString, PDFArray, pushGraphicsState, popGraphicsState, beginText, endText, setFontAndSize, setTextRenderingMode, TextRenderingMode, setCharacterSqueeze, setTextMatrix, setFillingRgbColor } = lib;
  const { OcrSession, MIN_LINE_SCORE, addTextLayer } = await import('./index');
  const { renderPageRgba } = await import('../textedit-pdfium');
  const { eraseText } = await import('../scan-erase');

  const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
  const count = pdf.getPageCount();
  const wanted = (opts.pages ?? Array.from({ length: count }, (_, i) => i)).filter((i) => i >= 0 && i < count);
  if (!wanted.length) throw new Error('Choose at least one page to convert.');

  const result: ConvertResult = { bytes, mode, pages: [], skipped: [], lines: 0, words: 0, unsure: [], fonts: [] };
  const session = new OcrSession((p) => opts.onProgress?.({ stage: 'download', done: p.done, total: p.total }));
  const onAbort = () => session.terminate();
  signal?.addEventListener('abort', onAbort);
  const check = () => { if (signal?.aborted) throw abortError(); };

  const ocrPages: import('./index').OcrPage[] = [];
  if (mode === 'editable') pdf.registerFontkit((await import('../fontkit.ts')).default);
  const embedded = new Map<Uint8Array, import('pdf-lib').PDFFont>();
  const { resolveEditFont } = await import('../textedit-fonts');
  const unsureScale = new Map<number, { cbx: number; cby: number; cbh: number; kx: number; ky: number }>();
  const unsure = (pageIndex: number, line: OcrLine, w: WordBox) => {
    const k = unsureScale.get(pageIndex)!;
    result.unsure.push({
      pageIndex,
      text: w.text,
      score: Math.round(w.score * 100) / 100,
      rect: { x: k.cbx + w.x0 / k.kx, y: k.cby + k.cbh - (line.y + line.h) / k.ky, width: (w.x1 - w.x0) / k.kx, height: line.h / k.ky },
    });
  };
  const fontNames = new Set<string>();

  try {
    for (let n = 0; n < wanted.length; n++) {
      check();
      const pageIndex = wanted[n];
      const progress = (step: ConvertProgress['step']) => opts.onProgress?.({ stage: 'page', done: n, total: wanted.length, page: pageIndex + 1, step });
      progress('render');
      if (await hasRealText(bytes, pageIndex)) { result.skipped.push(pageIndex); continue; }
      const page = pdf.getPage(pageIndex);
      const cb = page.getCropBox();
      const info = await scanImageInfo(page);
      // Near the scan's own resolution (so the background stays sharp without
      // bloating), within 144–300 dpi.
      const k = Math.min(300 / 72, Math.max(2, info?.pxW ? info.pxW / cb.width : 2.5));
      const img = await renderPageRgba(bytes, pageIndex, cb.width * k, { withAnnotations: false });
      check();
      const W = img.width;
      const H = img.height;
      const kx = W / cb.width;
      const ky = H / cb.height;
      unsureScale.set(pageIndex, { cbx: cb.x, cby: cb.y, cbh: cb.height, kx, ky });
      progress('recognize');
      const bitmap = await createImageBitmap(new ImageData(new Uint8ClampedArray(img.rgba), W, H));
      const ocr = await session.page(pageIndex, bitmap);
      check();
      if (mode === 'searchable') {
        ocrPages.push(ocr);
        result.pages.push(pageIndex);
        result.lines += ocr.lines.filter((l) => l.score >= MIN_LINE_SCORE).length;
        continue;
      }

      // ── Editable: analyse every line (ink, words, style, face, size).
      progress('rebuild');
      const src = { width: W, height: H, data: img.rgba };
      const toPtX = (px: number) => cb.x + px / kx;
      const toPtY = (py: number) => cb.y + cb.height - py / ky;
      const plans: LinePlan[] = [];
      for (const line of ocr.lines) {
        const pad = Math.max(2, line.h * 0.15);
        const er = eraseText(src, { x: line.x - pad, y: line.y - pad, w: line.w + 2 * pad, h: line.h + 2 * pad }, line.h * 0.8);
        const B = er.box;
        // Column ink over the line's own rows (not the padding ring).
        const cols = columnInk(er.inkMask, B.w, B.h, Math.round(line.y - B.y), Math.round(line.y + line.h - B.y));
        const words = splitWords(line, cols, B.x).map((w) => ({ ...w, keep: !er.inkOnly || line.score < MIN_LINE_SCORE || w.score < minWordScore }));
        const plan: LinePlan = { line, er, words, face: null };
        plans.push(plan);
        // The ink of THIS line only (not neighbours' ascenders, not a rule through it).
        const mY = line.h * 0.05;
        const ie = inkExtent(er.strong, B.w, B.h, line.x - B.x, line.y - mY - B.y, line.x + line.w - B.x, line.y + line.h + mY - B.y);
        if (!ie || !words.length || words.every((w) => w.keep)) continue;
        plan.inkBottom = B.y + ie.y1;
        plan.inkH = ie.y1 - ie.y0;
      }
      // Serif vs sans per line is noisy; a page is (almost always) one family.
      const serifChars = plans.reduce((n, p) => n + (p.inkBottom !== undefined && p.er.serif ? p.line.text.length : 0), 0);
      const allChars = plans.reduce((n, p) => n + (p.inkBottom !== undefined ? p.line.text.length : 0), 0);
      const pageSerif = serifChars > allChars * 0.5;
      const ratios: number[] = [];
      const picks: ((bold: boolean) => Promise<{ resolved: import('../textedit-fonts').ResolvedFont; fk: unknown; size: number } | null>)[] = [];
      for (const plan of plans) {
        if (plan.inkBottom === undefined) continue;
        const { er, words } = plan;
        const B = er.box;
        const text = words.map((w) => w.text).join(' ');
        const italic = estimateSlant(er.strong, B.w, B.h).italic;
        const inkHpt = plan.inkH! / ky;
        const pick = async (bold: boolean) => {
          const resolved = await resolveEditFont(pageSerif ? 'Times New Roman' : 'Arial', bold ? 700 : 400, italic, text, true);
          if (!resolved) return null;
          const fk = await fontkitFont(resolved.bytes);
          const o = outline(fk, text);
          const size = Math.max(3, Math.min(400, (inkHpt * fk.unitsPerEm) / Math.max(1, o.maxY - o.minY)));
          return { resolved, fk, size };
        };
        const f = await pick(false);
        if (!f) { words.forEach((w) => { w.keep = true; }); continue; } // no face draws these characters → keep the pixels
        plan.face = { ...f, bold: false, italic, upm: f.fk.unitsPerEm as number };
        ratios.push(er.stemPx / (f.size * ky));
        picks.push(pick);
      }
      // Weight: stroke width relative to the size, and to the page's body text.
      const bolds = boldFlags(ratios, plans.filter((p) => p.face).map((p) => p.face!.size * ky));
      let bi = 0;
      for (const plan of plans) {
        if (!plan.face) continue;
        const k = bi++;
        if (!bolds[k]) continue;
        const f = await picks[k](true);
        if (f) plan.face = { ...plan.face, ...f, bold: true, upm: (f.fk as { unitsPerEm: number }).unitsPerEm };
      }
      // Lines of one paragraph come out a hair apart (11.8 / 12.1 pt): snap sizes
      // within 6 % (same face) to their median so the text reads evenly.
      for (const p of plans) {
        if (!p.face) continue;
        const peers = plans.filter((q) => q.face && q.face.resolved.bytes === p.face!.resolved.bytes && Math.abs(q.face.size - p.face!.size) / p.face!.size < 0.06).map((q) => q.face!.size).sort((x, y) => x - y);
        p.face.snapped = peers[peers.length >> 1];
      }

      // ── Erase the ink of the words that become real text.
      const keep = new Uint8Array(W * H); // never rewrite these pixels
      for (const { line, words } of plans) {
        for (const w of words) {
          if (!w.keep) continue;
          const m = Math.max(2, line.h * 0.2);
          const x0 = Math.max(0, Math.floor(w.x0 - m)), x1 = Math.min(W, Math.ceil(w.x1 + m));
          const y0 = Math.max(0, Math.floor(line.y - m)), y1 = Math.min(H, Math.ceil(line.y + line.h + m));
          for (let y = y0; y < y1; y++) keep.fill(1, y * W + x0, y * W + x1);
        }
      }
      const outPx = new Uint8ClampedArray(img.rgba);
      for (const { line, er, face } of plans) {
        if (!face) continue;
        const B = er.box;
        const rules = ruleMask(er.inkMask, B.w, B.h, Math.max(24, line.h * 2.5), Math.max(1, Math.round(line.h * 0.05)));
        // Only inside the line box (+ a halo): the padding ring belongs to whatever is next to the line.
        const halo = Math.max(1, Math.round(line.h * 0.06));
        const ax0 = line.x - halo, ax1 = line.x + line.w + halo, ay0 = line.y - halo, ay1 = line.y + line.h + halo;
        for (let y = 0; y < B.h; y++) {
          const gy = B.y + y;
          if (gy < ay0 || gy >= ay1) continue;
          for (let x = 0; x < B.w; x++) {
            const i = y * B.w + x;
            const gx = B.x + x;
            if (!er.writeMask[i] || rules[i] || gx < ax0 || gx >= ax1) continue;
            const gi = gy * W + gx;
            if (keep[gi]) continue;
            outPx[gi * 4] = er.patch[i * 4];
            outPx[gi * 4 + 1] = er.patch[i * 4 + 1];
            outPx[gi * 4 + 2] = er.patch[i * 4 + 2];
          }
        }
      }
      check();

      // ── Rebuild the page: cleaned background + real text.
      const imgBytes = await encodeImage(outPx, W, H, !!info?.jpeg);
      const image = info?.jpeg ? await pdf.embedJpg(imgBytes) : await pdf.embedPng(imgBytes);
      // Fresh content + resources (annotations / links on the page are kept).
      page.node.set(PDFName.of('Contents'), pdf.context.obj([]));
      page.node.set(PDFName.of('Resources'), pdf.context.obj({}));
      page.drawImage(image, { x: cb.x, y: cb.y, width: cb.width, height: cb.height });

      const ops: import('pdf-lib').PDFOperator[] = [pushGraphicsState()];
      const fontKeys = new Map<import('pdf-lib').PDFFont, import('pdf-lib').PDFName>();
      let invisibleFont: import('pdf-lib').PDFFont | null = null;
      for (const { line, er, words, face, inkBottom } of plans) {
        if (!face) {
          // Kept entirely as pixels — flagged, and still searchable as invisible text.
          if (!words.length) continue;
          for (const w of words) unsure(pageIndex, line, w);
          if (!invisibleFont) {
            const { fetchNotoFont } = await import('../textedit-fonts');
            invisibleFont = await pdf.embedFont(await fetchNotoFont(false), { subset: true });
          }
          const text = words.map((w) => w.text).join(' ');
          let ok = true;
          try { invisibleFont.encodeText(text); } catch { ok = false; }
          if (!ok) continue;
          let key = fontKeys.get(invisibleFont);
          if (!key) { key = page.node.newFontDictionary(invisibleFont.name, invisibleFont.ref); fontKeys.set(invisibleFont, key); }
          const size = Math.max(1, (line.h / ky) * 0.72);
          const nat = invisibleFont.widthOfTextAtSize(text, size) || 1;
          ops.push(
            beginText(),
            setFontAndSize(key, size),
            setTextRenderingMode(TextRenderingMode.Invisible),
            setCharacterSqueeze(Math.min(500, Math.max(10, ((line.w / kx) / nat) * 100))),
            setTextMatrix(1, 0, 0, 1, toPtX(line.x), toPtY(line.y + line.h) + (line.h / ky) * 0.22),
            PDFOperator.of(lib.PDFOperatorNames.ShowText, [invisibleFont.encodeText(text)]),
            endText(),
          );
          void er;
          continue;
        }
        let font = embedded.get(face.resolved.bytes);
        if (!font) {
          try { font = await pdf.embedFont(face.resolved.bytes, { subset: true }); } catch { font = await pdf.embedFont(face.resolved.bytes, { subset: false }); }
          embedded.set(face.resolved.bytes, font);
        }
        fontNames.add(face.resolved.name + (face.bold ? ' Bold' : '') + (face.italic ? ' Italic' : ''));
        let key = fontKeys.get(font);
        if (!key) { key = page.node.newFontDictionary(font.name, font.ref); fontKeys.set(font, key); }
        const size = face.snapped ?? face.size;
        const upm = face.upm;
        const outs = words.map((w) => outline(face.fk, w.text));
        // Baseline where the ink sits (from the outline's lowest point).
        const lineOutline = outline(face.fk, words.map((w) => w.text).join(' '));
        const baseline = toPtY(inkBottom!) - (lineOutline.minY / upm) * size;
        // Horizontal scale: the words' scanned ink widths vs the face's.
        let inkW = 0, natW = 0;
        words.forEach((w, i) => { inkW += (w.x1 - w.x0) / kx; natW += ((outs[i].maxX - outs[i].minX) / upm) * size; });
        const tz = fitHorizontal(inkW, natW);
        const th = tz / 100;
        const [r, g, b] = er.fg;
        const startOf = (i: number) => toPtX(words[i].x0) - (outs[i].minX / upm) * size * th;
        // Runs of consecutive words with the same visibility → one TJ each.
        const segs: { keep: boolean; idx: number[] }[] = [];
        words.forEach((w, i) => {
          const last = segs[segs.length - 1];
          if (last && last.keep === w.keep) last.idx.push(i);
          else segs.push({ keep: w.keep, idx: [i] });
        });
        for (const seg of segs) {
          const items: import('pdf-lib').PDFObject[] = [];
          let pen = startOf(seg.idx[0]);
          seg.idx.forEach((i, j) => {
            const w = words[i];
            if (j) {
              // " " then a move to where the scanned word starts.
              items.push(font!.encodeText(' '));
              const adj = tjAdjust(startOf(i) - (pen + font!.widthOfTextAtSize(' ', size) * th), size, tz);
              if (adj) items.push(PDFNumber.of(adj));
            }
            items.push(font!.encodeText(w.text));
            pen = startOf(i) + font!.widthOfTextAtSize(w.text, size) * th;
            if (w.keep) unsure(pageIndex, line, w);
            else result.words++;
          });
          ops.push(
            beginText(),
            setFontAndSize(key, size),
            setTextRenderingMode(seg.keep ? TextRenderingMode.Invisible : TextRenderingMode.Fill),
            setFillingRgbColor(r / 255, g / 255, b / 255),
            setCharacterSqueeze(tz),
            setTextMatrix(1, 0, 0, 1, startOf(seg.idx[0]), baseline),
            PDFOperator.of(lib.PDFOperatorNames.ShowTextAdjusted, [pdf.context.obj(items)]),
            endText(),
          );
        }
        result.lines++;
      }
      ops.push(popGraphicsState());
      page.pushOperators(...ops);

      // Review notes over the words kept as pixels.
      if (opts.markUnsure !== false) {
        const mine = result.unsure.filter((u) => u.pageIndex === pageIndex);
        if (mine.length) {
          const annots = page.node.lookup(PDFName.of('Annots'));
          const arr = annots instanceof PDFArray ? annots : pdf.context.obj([]);
          if (!(annots instanceof PDFArray)) page.node.set(PDFName.of('Annots'), arr);
          for (const u of mine) {
            const m = 1.5;
            const ref = pdf.context.register(pdf.context.obj({
              Type: 'Annot',
              Subtype: 'Square',
              Rect: [u.rect.x - m, u.rect.y - m, u.rect.x + u.rect.width + m, u.rect.y + u.rect.height + m],
              C: [0.96, 0.55, 0.05],
              BS: { W: 1, S: 'D', D: [3, 2] },
              F: 4,
              T: PDFHexString.fromText('Text recognition'),
              Contents: PDFHexString.fromText(`Kept as image — not sure this reads “${u.text}”. Check it, then delete this note.`),
              NM: PDFHexString.fromText(`ocr-unsure-${pageIndex}-${Math.round(u.rect.x)}-${Math.round(u.rect.y)}`),
            }));
            (arr as import('pdf-lib').PDFArray).push(ref);
          }
        }
      }
      result.pages.push(pageIndex);
    }
    opts.onProgress?.({ stage: 'page', done: wanted.length, total: wanted.length });
    check();
    opts.onProgress?.({ stage: 'save', done: 0, total: 1 });
    if (mode === 'searchable') {
      result.bytes = ocrPages.some((p) => p.lines.length) ? await addTextLayer(bytes, ocrPages) : bytes;
    } else {
      result.bytes = result.pages.length ? await pdf.save() : bytes;
    }
    result.fonts = [...fontNames];
    return result;
  } finally {
    signal?.removeEventListener('abort', onAbort);
    session.terminate();
  }
}
