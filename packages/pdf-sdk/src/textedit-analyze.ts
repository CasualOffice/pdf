// Copyright (c) 2026 Casual Office. SPDX-License-Identifier: Apache-2.0
/**
 * Read how a text run LOOKS on the rendered page, for the Edit-text tool:
 *  - the page colour behind it (so the inline editor / overlay cover blend);
 *  - an ERASED background patch of the run's box (scan-erase.ts — only the ink
 *    is rewritten, so paper texture / colour survive): the editor shows it under
 *    the text being typed (the old words never show through), and a scanned
 *    line's commit draws it over the scan;
 *  - for an OCR'd scan line (invisible text over an image), its visible style:
 *    ink colour, bold vs regular from stroke width, serif vs sans, and a size /
 *    baseline / left edge calibrated so the replacement's glyph box matches the
 *    old ink box (from the real outlines of the matched face, via fontkit).
 * Browser-only (PDFium render + canvas PNG encode).
 */
import type { PdfTextRun } from './textedit-pdfium';
import type { PdfTextSpan } from './textedit-spans';
import { eraseText, BOLD_STROKE_RATIO, MIN_BOLD_SIZE_PX } from './scan-erase';

export interface RunAnalysis {
  /** Page colour behind the run. */
  bg: [number, number, number];
  /** Erased background patch (PNG) and its rect in PDF points. */
  patch: { png: Uint8Array; url: string; rect: { left: number; bottom: number; right: number; top: number } };
  /** The run with its visible style filled in (scanned lines); else the input run. */
  run: PdfTextRun;
}

let cache: { bytes: Uint8Array; pageIndex: number; k: number; img: { width: number; height: number; data: Uint8ClampedArray } } | null = null;

async function pageImage(bytes: Uint8Array, pageIndex: number, pageW: number) {
  const k = Math.min(3, 2400 / Math.max(1, pageW)); // ~216 dpi, bounded
  if (cache && cache.bytes === bytes && cache.pageIndex === pageIndex && cache.k === k) return cache;
  const { renderPageRgba } = await import('./textedit-pdfium');
  const r = await renderPageRgba(bytes, pageIndex, pageW * k, { withAnnotations: false });
  cache = { bytes, pageIndex, k, img: { width: r.width, height: r.height, data: r.rgba } };
  return cache;
}

/** PNG bytes + a data: URL (no blob: URL to track or revoke — patches are small). */
function encodePng(rgba: Uint8ClampedArray, w: number, h: number): { png: Uint8Array; url: string } {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  canvas.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(rgba), w, h), 0, 0);
  const url = canvas.toDataURL('image/png');
  const bin = atob(url.slice(url.indexOf(',') + 1));
  const png = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) png[i] = bin.charCodeAt(i);
  return { png, url };
}

/** Glyph-outline box of `text` in a face, in font units (fontkit). */
async function outlineBox(fontBytes: Uint8Array, text: string) {
  const fontkit = (await import('./fontkit.ts')).default;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const f = fontkit.create(fontBytes as any) as any;
  const run = f.layout(text);
  let x = 0, minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  run.glyphs.forEach((g: { bbox: { minX: number; maxX: number; minY: number; maxY: number } }, i: number) => {
    const b = g.bbox;
    if (b && b.maxX > b.minX) {
      minX = Math.min(minX, x + b.minX); maxX = Math.max(maxX, x + b.maxX);
      minY = Math.min(minY, b.minY); maxY = Math.max(maxY, b.maxY);
    }
    x += run.positions[i].xAdvance;
  });
  return Number.isFinite(minX) ? { minX, maxX, minY, maxY, upm: f.unitsPerEm as number } : null;
}

export async function analyzeRun(bytes: Uint8Array, pageIndex: number, run: PdfTextRun, page: { width: number; height: number }): Promise<RunAnalysis> {
  const { k, img } = await pageImage(bytes, pageIndex, page.width);
  const lineH = run.invisible ? (run.top - run.bottom) * 0.8 : run.fontSizePt;
  const pad = Math.max(2, lineH * 0.3);
  const box = {
    x: (run.left - pad) * k,
    y: (page.height - run.top - pad) * k,
    w: (run.right - run.left + 2 * pad) * k,
    h: (run.top - run.bottom + 2 * pad) * k,
  };
  const er = eraseText(img, box, lineH * k);
  const { png, url } = encodePng(er.patch, er.box.w, er.box.h);
  const rect = {
    left: er.box.x / k,
    right: (er.box.x + er.box.w) / k,
    top: page.height - er.box.y / k,
    bottom: page.height - (er.box.y + er.box.h) / k,
  };
  const out: RunAnalysis = {
    bg: er.bg,
    patch: { png, url, rect },
    run,
  };
  if (!run.invisible || !er.inkBox) return out;

  // Scanned line: the visible style comes from the pixels, not the (invisible) font.
  const fontBaseName = er.serif ? 'Times New Roman' : 'Arial';
  const fontFamily = er.serif ? "'Times New Roman', Times, serif" : 'Arial, Helvetica, sans-serif';
  const ink = {
    left: er.inkBox.x0 / k,
    right: er.inkBox.x1 / k,
    top: page.height - er.inkBox.y0 / k,
    bottom: page.height - er.inkBox.y1 / k,
  };
  // Size / baseline / left from the matched face's real outlines for this text,
  // so the replacement's glyph box lands on the old ink box.
  const calibrate = async (weight: number) => {
    let fontSizePt = (ink.top - ink.bottom) / 0.72;
    let baseline = ink.bottom;
    let left = ink.left;
    try {
      const { matchFont, fetchFontBytes } = await import('./textedit-fonts');
      const m = matchFont(fontBaseName, weight, false);
      const ob = m ? await outlineBox(await fetchFontBytes(m.url), run.text) : null;
      if (ob && ob.maxY > ob.minY && ob.maxX > ob.minX) {
        const byH = ((ink.top - ink.bottom) * ob.upm) / (ob.maxY - ob.minY);
        const byW = ((ink.right - ink.left) * ob.upm) / (ob.maxX - ob.minX);
        // Height is the visual cue (cap / x-height); width only guards against an
        // OCR misread making the size absurd. Never smaller than legible.
        fontSizePt = Math.max(4, Math.min(Math.max(byH, byW * 0.7), byW * 1.3));
        baseline = ink.bottom - (ob.minY / ob.upm) * fontSizePt;
        left = ink.left - (ob.minX / ob.upm) * fontSizePt;
      }
    } catch { /* keep the box-derived estimate */ }
    return { fontSizePt, baseline, left };
  };
  let cal = await calibrate(400);
  // Weight is matched, not copied: stroke width relative to the (now known) size.
  const sizePx = cal.fontSizePt * k;
  const fontWeight = er.stemPx > 0 && sizePx >= MIN_BOLD_SIZE_PX && er.stemPx / sizePx >= BOLD_STROKE_RATIO ? 700 : 400;
  if (fontWeight === 700) cal = await calibrate(700);
  const { fontSizePt, baseline, left } = cal;
  const color = `rgb(${er.fg[0]}, ${er.fg[1]}, ${er.fg[2]})`;
  const span: PdfTextSpan = {
    ...(run.spans[0] ?? { indices: [run.index], subsetted: false }),
    text: run.text,
    indices: run.spans.flatMap((s) => s.indices),
    left,
    right: ink.right,
    fontBaseName,
    fontFamily,
    fontWeight,
    fontItalic: false,
    fontSizePt,
    color,
  };
  out.run = { ...run, spans: [span], baseline, fontBaseName, fontFamily, fontWeight, fontItalic: false, fontSizePt, color, fontSubsetted: false };
  return out;
}
