// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * "Recreate as digital document": turn scans / phone photos of a printed
 * document into a clean, born-digital PDF — on device.
 *
 * analyzeScan (per input page):
 *   1. Render near the photo's own resolution (as displayed, /Rotate applied).
 *   2. Find the sheet in the photo (tools/scan.ts quad detection) and
 *      perspective-correct it; whiten the paper (shadow / colour-cast removal).
 *   3. Orientation 0/90/180/270: recognise a small copy in candidate rotations
 *      and keep the one the recogniser is most confident about.
 *   4. Deskew small angles (projection profile), split two-page spreads, drop
 *      blank pages, and put pages in order by their printed page numbers.
 *   5. Recognise the upright page (PaddleOCR PP-OCRv5); per line read the ink
 *      back (scan-erase.ts) for size, weight, slant, serif, colour.
 *   6. Layout: ruled tables (crossing rules → grid → cell text), separators,
 *      figures (signatures, stamps, logos, photos = ink blobs that aren't text;
 *      text-like lines the recogniser can't read are figures too), bullets,
 *      reading order by XY-cut (columns), then headings / paragraphs (soft wraps
 *      joined, hyphens removed) / list items / header & footer / alignment.
 * buildDigitalPdf: a white page of standard size (A4 / Letter / source aspect);
 * every block re-typeset as REAL text in a matched open face with proper word
 * wrapping and alignment, tables redrawn with borders, figures placed as
 * cropped transparent PNGs, flowing down the page with sensible page breaks.
 * Words the recogniser was unsure of are typeset but flagged with a review note.
 */
import type { OcrLine, OcrPage } from './index';
import { boldFlags, columnInk, estimateSlant, inkExtent, splitWords, tjAdjust } from './editable-core';
import {
  type Block, type Box, type LLine, type LWord, type TableGrid, type TextBlock,
  blocksFromColumn, boxOf, components, dilate, estimateSkew, findRules, findTables, inkMaskFromGray, intersects,
  median, mergeRowItems, orderByPageNumbers, outputPageSize, pageNumberOf, rotate90, spreadSplit, wrapWords, xyCut,
} from './layout-core';
import { detectTables, groupRows, isNumeric, type TItem } from './table-core';

export interface RecreateProgress {
  stage: 'download' | 'analyze' | 'build';
  done: number;
  total: number;
  /** 1-based source page. */
  page?: number;
  step?: 'render' | 'straighten' | 'orient' | 'recognize' | 'layout';
}

export interface FlaggedWord { text: string; score: number; box: Box }

export interface Figure { box: Box; png: Uint8Array; kind: 'signature' | 'image' }

export interface AnalyzedPage {
  id: string;
  /** 0-based source page. */
  source: number;
  /** Left / right half of a two-page spread. */
  half?: 0 | 1;
  /** Clockwise rotation applied to make the page upright. */
  rotation: 0 | 90 | 180 | 270;
  /** Degrees of deskew applied. */
  skew: number;
  /** The sheet was found in a photo and perspective-corrected. */
  perspective: boolean;
  width: number;
  height: number;
  /** Small JPEG data URL of the normalised page (for previews). */
  thumb: string;
  blocks: Block[];
  figures: Figure[];
  flagged: FlaggedWord[];
  pageNumber: number | null;
  blank: boolean;
  /** Words recognised. */
  words: number;
}

export interface AnalyzeResult {
  pages: AnalyzedPage[];
  /** Source pages dropped as blank (0-based). */
  dropped: number[];
  /** Pages were re-ordered by their printed page numbers. */
  reordered: boolean;
}

export interface AnalyzeOptions {
  pages?: number[];
  /** Words below this score are flagged for review (default 0.8). */
  minWordScore?: number;
  /** Re-order pages by printed page numbers (default true). */
  reorder?: boolean;
  /** Drop blank pages (default true). */
  dropBlank?: boolean;
  onProgress?: (p: RecreateProgress) => void;
  signal?: AbortSignal;
}

const abortError = () => new DOMException('Cancelled', 'AbortError');
type Rot = 0 | 90 | 180 | 270;
interface Img { data: Uint8ClampedArray; width: number; height: number }

// ── Canvas helpers ──────────────────────────────────────────────────────────

function canvas(w: number, h: number): { c: OffscreenCanvas | HTMLCanvasElement; g: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D } {
  if (typeof OffscreenCanvas !== 'undefined') {
    const c = new OffscreenCanvas(w, h);
    return { c, g: c.getContext('2d', { willReadFrequently: true })! };
  }
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return { c, g: c.getContext('2d', { willReadFrequently: true })! };
}
async function toBlob(c: OffscreenCanvas | HTMLCanvasElement, type: string, quality?: number): Promise<Blob> {
  if ('convertToBlob' in c) return c.convertToBlob({ type, quality });
  return new Promise((res, rej) => (c as HTMLCanvasElement).toBlob((b) => (b ? res(b) : rej(new Error('Could not encode an image.'))), type, quality));
}
function scaled(img: Img, maxSide: number): Img {
  const f = Math.min(1, maxSide / Math.max(img.width, img.height));
  if (f >= 1) return img;
  const w = Math.max(1, Math.round(img.width * f)), h = Math.max(1, Math.round(img.height * f));
  const src = canvas(img.width, img.height);
  src.g.putImageData(new ImageData(new Uint8ClampedArray(img.data), img.width, img.height), 0, 0);
  const dst = canvas(w, h);
  dst.g.imageSmoothingQuality = 'high';
  dst.g.drawImage(src.c as CanvasImageSource, 0, 0, w, h);
  return { data: dst.g.getImageData(0, 0, w, h).data, width: w, height: h };
}
function rotateBy(img: Img, deg: number, fill: [number, number, number]): Img {
  const src = canvas(img.width, img.height);
  src.g.putImageData(new ImageData(new Uint8ClampedArray(img.data), img.width, img.height), 0, 0);
  const dst = canvas(img.width, img.height);
  dst.g.fillStyle = `rgb(${fill[0]},${fill[1]},${fill[2]})`;
  dst.g.fillRect(0, 0, img.width, img.height);
  dst.g.translate(img.width / 2, img.height / 2);
  dst.g.rotate((deg * Math.PI) / 180);
  dst.g.drawImage(src.c as CanvasImageSource, -img.width / 2, -img.height / 2);
  return { data: dst.g.getImageData(0, 0, img.width, img.height).data, width: img.width, height: img.height };
}
async function thumbUrl(img: Img): Promise<string> {
  const t = scaled(img, 520);
  const { c, g } = canvas(t.width, t.height);
  g.putImageData(new ImageData(new Uint8ClampedArray(t.data), t.width, t.height), 0, 0);
  const blob = await toBlob(c, 'image/jpeg', 0.8);
  const bin = new Uint8Array(await blob.arrayBuffer());
  let s = '';
  for (let i = 0; i < bin.length; i += 0x8000) s += String.fromCharCode(...bin.subarray(i, i + 0x8000));
  return `data:image/jpeg;base64,${btoa(s)}`;
}
const bitmapOf = (img: Img) => createImageBitmap(new ImageData(new Uint8ClampedArray(img.data), img.width, img.height));

/** Paper colour = the bright end of the border pixels. */
function paperOf(img: Img): [number, number, number] {
  const ch: number[][] = [[], [], []];
  const { width: W, height: H, data } = img;
  const take = (x: number, y: number) => { const i = (y * W + x) * 4; for (let c = 0; c < 3; c++) ch[c].push(data[i + c]); };
  for (let x = 0; x < W; x += 3) { take(x, 2); take(x, H - 3); }
  for (let y = 0; y < H; y += 3) { take(2, y); take(W - 3, y); }
  return ch.map((a) => { a.sort((p, q) => p - q); return a[Math.floor(a.length * 0.7)] ?? 255; }) as [number, number, number];
}

// ── Fonts (for size calibration and typesetting) ────────────────────────────

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const fkCache = new WeakMap<Uint8Array, any>();
async function fontkitOf(bytes: Uint8Array) {
  let f = fkCache.get(bytes);
  if (!f) {
    const fontkit = (await import('../fontkit.ts')).default;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    f = fontkit.create(bytes as any) as any;
    fkCache.set(bytes, f);
  }
  return f;
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function outlineY(f: any, text: string): { minY: number; maxY: number } {
  let minY = Infinity, maxY = -Infinity;
  for (const g of f.layout(text).glyphs as { bbox: { minY: number; maxY: number; maxX: number; minX: number } }[]) {
    if (g.bbox && g.bbox.maxX > g.bbox.minX) { minY = Math.min(minY, g.bbox.minY); maxY = Math.max(maxY, g.bbox.maxY); }
  }
  return Number.isFinite(minY) ? { minY, maxY } : { minY: 0, maxY: 0 };
}

// ── Analysis ────────────────────────────────────────────────────────────────

type Session = InstanceType<typeof import('./index').OcrSession>;

/** Mean-confidence × amount of text recognised — how "readable" an orientation is. */
const readability = (p: Omit<OcrPage, 'pageIndex'>) => p.lines.filter((l) => l.score >= 0.5).reduce((s, l) => s + l.score * l.score * l.text.replace(/\s/g, '').length, 0);

async function orient(session: Session, img: Img, signal?: AbortSignal): Promise<Rot> {
  const small = scaled(img, 1100);
  const q = new Map<Rot, number>();
  const run = async (r: Rot) => {
    if (signal?.aborted) throw abortError();
    const im = rotate90(small.data, small.width, small.height, r);
    q.set(r, readability(await session.page(0, await bitmapOf(im))));
    return q.get(r)!;
  };
  const q0 = await run(0);
  const q180 = await run(180);
  // Sideways pages read badly both ways up; then try the quarter turns.
  if (Math.max(q0, q180) < 120) { await run(90); await run(270); }
  let best: Rot = 0;
  for (const [r, v] of q) if (v > (q.get(best) ?? 0) * 1.08) best = r;
  return best;
}

interface OcrPx extends OcrLine, Box { words?: LWord[] }

/** Analyse one upright, normalised page image. */
async function analyzeImage(session: Session, img: Img, minWordScore: number, signal?: AbortSignal): Promise<Omit<AnalyzedPage, 'id' | 'source' | 'rotation' | 'skew' | 'perspective' | 'thumb'> & { lines: LLine[] }> {
  const { eraseText } = await import('../scan-erase');
  const { toGray, boxBlur } = await import('../tools/scan');
  const { matchFont, fetchFontBytes } = await import('../textedit-fonts');
  const W = img.width, H = img.height;
  const ocr = await session.page(0, await bitmapOf(img));
  if (signal?.aborted) throw abortError();

  // Rows split by the detector (a bullet and its text) → one line.
  const merged = mergeRowItems<OcrPx>(
    ocr.lines.map((l) => ({ ...l, x0: l.x, y0: l.y, x1: l.x + l.w, y1: l.y + l.h })) as (OcrPx & Box)[],
    1.2,
    (a, b) => {
      const box = boxOf([a, b]);
      const text = `${a.text} ${b.text}`;
      const chars = a.chars && b.chars ? [...a.chars, { c: ' ', x0: a.x + a.w, x1: b.x, p: Math.min(a.score, b.score) }, ...b.chars] : undefined;
      return { ...a, ...box, text, score: Math.min(a.score, b.score), x: box.x0, y: box.y0, w: box.x1 - box.x0, h: box.y1 - box.y0, chars } as OcrPx & Box;
    },
  ) as (OcrPx & Box)[];

  const src = { width: W, height: H, data: img.data };
  const sans = await fetchFontBytes(matchFont('Arial', 400, false)!.url);
  const serifF = await fetchFontBytes(matchFont('Times New Roman', 400, false)!.url);
  const lines: LLine[] = [];
  const ratios: number[] = [];
  const graphicBoxes: Box[] = [];
  for (const l of merged) {
    const nonSpace = l.text.replace(/\s/g, '').length;
    // Text-like ink the recogniser can't read (signatures, handwriting, logos) is a figure.
    if (l.score < 0.6 || nonSpace < 0.3 * (l.w / Math.max(1, l.h)) || !/[\p{L}\p{N}]/u.test(l.text)) { graphicBoxes.push(l); continue; }
    const pad = Math.max(2, l.h * 0.15);
    const er = eraseText(src, { x: l.x - pad, y: l.y - pad, w: l.w + 2 * pad, h: l.h + 2 * pad }, l.h * 0.8);
    if (!er.inkBox) continue;
    const B = er.box;
    const cols = columnInk(er.inkMask, B.w, B.h, Math.round(l.y - B.y), Math.round(l.y + l.h - B.y));
    const words: LWord[] = splitWords(l, cols, B.x).map((wd) => ({ text: wd.text, score: wd.score, x0: wd.x0, x1: wd.x1, y0: l.y, y1: l.y + l.h }));
    const fk = await fontkitOf(er.serif ? serifF : sans);
    const o = outlineY(fk, l.text);
    // The ink of THIS line only (not its neighbours' ascenders, not a rule through it).
    const m = l.h * 0.05;
    const ie = inkExtent(er.strong, B.w, B.h, l.x - B.x, l.y - m - B.y, l.x + l.w - B.x, l.y + l.h + m - B.y);
    if (!ie) continue;
    const inkBottom = B.y + ie.y1;
    const inkH = ie.y1 - ie.y0;
    // Size from the glyph outlines of this text, sanity-bounded by the detector box.
    const fromInk = o.maxY > o.minY ? (inkH * fk.unitsPerEm) / (o.maxY - o.minY) : l.h * 0.75;
    const size = Math.max(l.h * 0.45, Math.min(l.h * 1.0, fromInk));
    const base = inkBottom + (o.minY / fk.unitsPerEm) * size; // minY < 0 for descenders
    const [r, g, b] = er.fg;
    const chroma = Math.max(r, g, b) - Math.min(r, g, b);
    // A clean document: near-black ink → black; real colour (headings, links) kept.
    const color: [number, number, number] = chroma < 50 && Math.max(r, g, b) < 140 ? [0, 0, 0] : [r, g, b];
    ratios.push(er.stemPx / Math.max(1, size));
    lines.push({
      x0: l.x0, y0: l.y0, x1: l.x1, y1: l.y1,
      text: words.map((wd) => wd.text).join(' '),
      words,
      score: l.score,
      size,
      base,
      bold: false,
      italic: estimateSlant(er.strong, B.w, B.h).italic,
      serif: er.serif,
      color,
    });
  }
  const bolds = boldFlags(ratios, lines.map((l) => l.size));
  lines.forEach((l, i) => { l.bold = bolds[i]; });
  // Serif vs sans per line is noisy: a page is (almost always) one family —
  // follow the clear majority by characters.
  const serifChars = lines.reduce((n, l) => n + (l.serif ? l.text.length : 0), 0);
  const allChars = lines.reduce((n, l) => n + l.text.length, 0);
  if (allChars) { const pageSerif = serifChars > allChars * 0.5; for (const l of lines) l.serif = pageSerif; }
  const bodyH = median(lines.map((l) => l.y1 - l.y0)) || Math.max(12, H / 60);
  const bodySize = median(lines.map((l) => l.size)) || bodyH * 0.7;

  // ── Ink analysis on a reduced copy (rules, figures, bullets).
  const a = Math.min(1, 1500 / Math.max(W, H));
  const small = a < 1 ? scaled(img, 1500) : img;
  const sw = small.width, sh = small.height;
  const gray = toGray(small.data, sw, sh);
  const ink = inkMaskFromGray(gray, sw, sh, boxBlur);
  const bh = bodyH * a;
  const segs = findRules(ink, sw, sh, Math.max(sw * 0.08, 4 * bh), Math.max(sh * 0.04, 2.5 * bh)).map((s) => ({ ...s, x0: s.x0 / a, x1: s.x1 / a, y0: s.y0 / a, y1: s.y1 / a }));
  const tables = findTables(segs, Math.max(4, bodyH * 0.2));
  const usedSegs = new Set(tables.flatMap((t) => t.used));
  const edge = Math.max(4, W * 0.012);
  // Separators: free-standing horizontal rules (not a table's, not the sheet's edge).
  let separators = segs.filter((s) => s.dir === 'h' && !usedSegs.has(s) && s.x1 - s.x0 > W * 0.15 && s.x0 > edge && s.x1 < W - edge && s.y0 > edge && s.y1 < H - edge);

  // Figures: ink that is neither recognised text nor a rule.
  const fig = new Uint8Array(ink);
  const clear = (b: Box, m: number) => {
    for (let y = Math.max(0, Math.floor((b.y0 - m) * a)); y < Math.min(sh, Math.ceil((b.y1 + m) * a)); y++)
      for (let x = Math.max(0, Math.floor((b.x0 - m) * a)); x < Math.min(sw, Math.ceil((b.x1 + m) * a)); x++) fig[y * sw + x] = 0;
  };
  for (const l of lines) clear(l, bodyH * 0.12);
  for (const s of segs) clear(s, 3 / a);
  const comps = components(dilate(fig, sw, sh, Math.max(2, Math.round(bh * 0.45))), sw, sh, 4).map((c) => ({ ...c, x0: c.x0 / a, x1: c.x1 / a, y0: c.y0 / a, y1: c.y1 / a }));
  // Bullets: small round blobs just left of a line, centred on it.
  for (const c of comps) {
    const cw = c.x1 - c.x0, ch = c.y1 - c.y0;
    if (cw > bodyH * 0.75 || ch > bodyH * 0.75 || cw < bodyH * 0.12) continue;
    const cy = (c.y0 + c.y1) / 2;
    const line = lines.find((l) => cy > l.y0 && cy < l.y1 && l.x0 - c.x1 >= -2 && l.x0 - c.x1 < bodyH * 2.5);
    if (line) { line.bullet = true; (c as { bullet?: boolean }).bullet = true; }
  }
  let figBoxes: Box[] = [
    ...comps.filter((c) => {
      if ((c as { bullet?: boolean }).bullet) return false;
      if (Math.max(c.x1 - c.x0, c.y1 - c.y0) < bodyH * 1.4 || (c.x1 - c.x0) * (c.y1 - c.y0) < (bodyH * 1.2) ** 2) return false;
      // Slivers of the table / page edge / shadows that touch the border aren't content.
      const e = 3 / a;
      if (c.x0 <= e || c.y0 <= e || c.x1 >= W - e || c.y1 >= H - e) return false;
      return (c.x1 - c.x0) * (c.y1 - c.y0) < W * H * 0.6;
    }),
    ...graphicBoxes,
  ].map((b) => ({ x0: b.x0, y0: b.y0, x1: b.x1, y1: b.y1 }));
  // Figures inside a table are cell content we can't type (kept out); merge overlapping figures.
  figBoxes = figBoxes.filter((f) => !tables.some((t) => intersects(f, t.grid)));
  for (let changed = true; changed;) {
    changed = false;
    for (let i = 0; i < figBoxes.length && !changed; i++) for (let j = i + 1; j < figBoxes.length; j++) {
      if (intersects(figBoxes[i], figBoxes[j])) { figBoxes[i] = boxOf([figBoxes[i], figBoxes[j]]); figBoxes.splice(j, 1); changed = true; break; }
    }
  }
  // A stroke right next to a figure (a signature's underline flourish) is part of it.
  separators = separators.filter((r) => {
    const f = figBoxes.findIndex((b) => Math.min(b.x1, r.x1) - Math.max(b.x0, r.x0) > 0 && r.y0 < b.y1 + bodyH && r.y1 > b.y0 - bodyH);
    if (f < 0) return true;
    figBoxes[f] = boxOf([figBoxes[f], r]);
    return false;
  });
  const figures: Figure[] = [];
  const paper = paperOf(img);
  for (const f of figBoxes) {
    const m = bodyH * 0.2;
    const x0 = Math.max(0, Math.floor(f.x0 - m)), y0 = Math.max(0, Math.floor(f.y0 - m));
    const x1 = Math.min(W, Math.ceil(f.x1 + m)), y1 = Math.min(H, Math.ceil(f.y1 + m));
    const cw = x1 - x0, ch = y1 - y0;
    if (cw < 4 || ch < 4) continue;
    const out = new Uint8ClampedArray(cw * ch * 4);
    let strong = 0, colours = 0;
    for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) {
      const si = ((y0 + y) * W + x0 + x) * 4, di = (y * cw + x) * 4;
      const d = Math.max(Math.abs(img.data[si] - paper[0]), Math.abs(img.data[si + 1] - paper[1]), Math.abs(img.data[si + 2] - paper[2]));
      // Background removal: paper → transparent, ink keeps its colour (soft edge).
      const alpha = Math.max(0, Math.min(1, (d - 22) / 45));
      out[di] = img.data[si]; out[di + 1] = img.data[si + 1]; out[di + 2] = img.data[si + 2];
      out[di + 3] = Math.round(alpha * 255);
      if (alpha > 0.5) { strong++; const c = Math.max(img.data[si], img.data[si + 1], img.data[si + 2]) - Math.min(img.data[si], img.data[si + 1], img.data[si + 2]); if (c > 60) colours++; }
    }
    if (strong < 12) continue;
    const { c, g } = canvas(cw, ch);
    g.putImageData(new ImageData(out, cw, ch), 0, 0);
    const png = new Uint8Array(await (await toBlob(c, 'image/png')).arrayBuffer());
    // Thin, mostly one-colour strokes → a signature / handwriting; else an image.
    figures.push({ box: { x0, y0, x1, y1 }, png, kind: strong / (cw * ch) < 0.16 && colours / strong < 0.5 ? 'signature' : 'image' });
  }

  // ── Tables: words → cells.
  const tableGrids: TableGrid[] = tables.map((t) => ({ ...t.grid, cells: t.grid.ys.slice(1).map(() => t.grid.xs.slice(1).map(() => [] as LLine[])) }));
  const inTable = new Set<LLine>();
  for (const l of lines) {
    const cy = (l.y0 + l.y1) / 2;
    const tg = tableGrids.find((t) => cy > t.y0 && cy < t.y1 && (l.x0 + l.x1) / 2 > t.x0 && (l.x0 + l.x1) / 2 < t.x1);
    if (!tg) continue;
    inTable.add(l);
    const r = tg.ys.findIndex((y, i) => i + 1 < tg.ys.length && cy >= y && cy < tg.ys[i + 1]);
    const byCell = new Map<number, LWord[]>();
    for (const wd of l.words) {
      const cx = (wd.x0 + wd.x1) / 2;
      const c = tg.xs.findIndex((x, i) => i + 1 < tg.xs.length && cx >= x && cx < tg.xs[i + 1]);
      if (c >= 0) byCell.set(c, [...(byCell.get(c) ?? []), wd]);
    }
    for (const [c, ws] of byCell) {
      if (r < 0) continue;
      const b = boxOf(ws);
      tg.cells[r][c].push({ ...l, ...b, y0: l.y0, y1: l.y1, words: ws, text: ws.map((x) => x.text).join(' ') });
    }
  }
  // Ruled grids: header (bold first row) + numeric columns right-aligned.
  for (const g of tableGrids) {
    const txt = g.cells.map((r) => r.map((c) => c.map((l) => l.text).join(' ')));
    g.header = g.cells[0]?.flat().length > 0 && g.cells[0].flat().every((l) => l.bold);
    g.align = g.xs.slice(1).map((_, c) => {
      const vals = txt.slice(1).map((r) => r[c]).filter(Boolean);
      return vals.length && vals.filter(isNumeric).length >= vals.length * 0.6 ? 'right' : 'left';
    });
  }

  // ── Tables WITHOUT ruling lines (or with only some): from the words' layout.
  {
    type WItem = TItem & { line: LLine; word: LWord };
    const free = lines.filter((l) => !inTable.has(l));
    const witems: WItem[] = free.flatMap((l) => l.words.map((wd) => ({ text: wd.text, x0: wd.x0, x1: wd.x1, y0: l.y0, y1: l.y1, bold: l.bold, score: wd.score, line: l, word: wd })));
    const trows = groupRows(witems);
    const found = detectTables(trows, bodyH, separators.map((s) => ({ x0: s.x0, x1: s.x1, y: (s.y0 + s.y1) / 2 })));
    for (const t of found) {
      const cells = t.cells.map((row) => row.map((c) => {
        const byLine = new Map<LLine, LWord[]>();
        for (const it of c as WItem[]) byLine.set(it.line, [...(byLine.get(it.line) ?? []), it.word]);
        return [...byLine].map(([l, ws]) => ({ ...l, ...boxOf(ws), y0: l.y0, y1: l.y1, words: ws, text: ws.map((x) => x.text).join(' ') }));
      }));
      tableGrids.push({ x0: t.x0, y0: t.y0, x1: t.x1, y1: t.y1, xs: t.xs, ys: t.ys, cells, inferred: true, gridLines: true, header: t.header, align: t.align });
      for (const k of t.rowIndices) for (const it of trows[k].items as WItem[]) inTable.add(it.line);
      // Its rules (a header rule, row lines) are part of the table now.
      separators = separators.filter((s) => {
        const y = (s.y0 + s.y1) / 2;
        return !(y > t.y0 - bodyH * 1.2 && y < t.y1 + bodyH * 1.2 && Math.min(s.x1, t.x1) - Math.max(s.x0, t.x0) > (t.x1 - t.x0) * 0.5);
      });
    }
  }

  // ── Reading order over everything that flows.
  type Item = { box: Box; line?: LLine; table?: TableGrid; figure?: number; rule?: Box };
  const items: Item[] = [
    ...lines.filter((l) => !inTable.has(l)).map((l) => ({ box: l as Box, line: l })),
    ...tableGrids.map((t) => ({ box: t as Box, table: t })),
    ...figures.map((f, i) => ({ box: f.box, figure: i })),
    ...separators.map((s) => ({ box: s as Box, rule: s as Box })),
  ];
  const order = xyCut(items.map((i) => i.box), bodyH * 1.5, bodyH * 0.9);
  const blocks: Block[] = [];
  let group: LLine[] = [];
  const textGroups: LLine[][] = [];
  const pending: (Block | { group: number })[] = [];
  const flushGroup = () => { if (group.length) { textGroups.push(group); pending.push({ group: textGroups.length - 1 }); group = []; } };
  for (const k of order) {
    const it = items[k];
    if (it.line) {
      const prev = group[group.length - 1];
      const sameCol = prev && Math.min(prev.x1, it.line.x1) - Math.max(prev.x0, it.line.x0) > 0 && it.line.y0 - prev.y1 < bodyH * 2.5 && it.line.y0 >= prev.y0;
      if (!sameCol) flushGroup();
      group.push(it.line);
      continue;
    }
    flushGroup();
    if (it.table) pending.push({ kind: 'table', box: it.box, grid: it.table });
    else if (it.figure !== undefined) pending.push({ kind: 'figure', box: it.box, index: it.figure });
    else if (it.rule) pending.push({ kind: 'rule', box: it.box });
  }
  flushGroup();
  // Column of each group: widened to groups that share its x-range (same column).
  const gbox = textGroups.map((g) => boxOf(g));
  const colOf = (i: number): Box => {
    let c = { ...gbox[i] };
    for (let j = 0; j < gbox.length; j++) {
      if (j === i || textGroups[j].length < 2) continue;
      const ov = Math.min(c.x1, gbox[j].x1) - Math.max(c.x0, gbox[j].x0);
      if (ov >= 0.8 * Math.max(c.x1 - c.x0, gbox[j].x1 - gbox[j].x0)) c = { ...c, x0: Math.min(c.x0, gbox[j].x0), x1: Math.max(c.x1, gbox[j].x1) };
    }
    return c;
  };
  for (const p of pending) {
    if ('group' in p) blocks.push(...blocksFromColumn(textGroups[p.group], colOf(p.group), bodySize, H));
    else blocks.push(p);
  }

  const flagged: FlaggedWord[] = [];
  for (const l of lines) for (const wd of l.words) if (wd.score < minWordScore) flagged.push({ text: wd.text, score: Math.round(wd.score * 100) / 100, box: wd });
  const words = lines.reduce((n, l) => n + l.words.length, 0);
  const blank = !lines.length && !figures.length && !tableGrids.length;
  return { width: W, height: H, blocks, figures, flagged, pageNumber: pageNumberOf(lines, H), blank, words, lines };
}

/**
 * Analyse (normalise + recognise + lay out) scanned pages. `forceRotation`
 * (per source page) overrides orientation detection (the UI's rotate button).
 */
export async function analyzeScan(bytes: Uint8Array, opts: AnalyzeOptions & { forceRotation?: Map<number, Rot> } = {}): Promise<AnalyzeResult> {
  const { OcrSession } = await import('./index');
  const { renderPageRgba } = await import('../textedit-pdfium');
  const { findDocumentQuad, outputSize, warpPerspective, enhance, toGray, boxBlur, downscaleGray } = await import('../tools/scan');
  const { PDFDocument } = await import('pdf-lib');
  const signal = opts.signal;
  const check = () => { if (signal?.aborted) throw abortError(); };
  const pdf = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
  const count = pdf.getPageCount();
  const wanted = (opts.pages ?? Array.from({ length: count }, (_, i) => i)).filter((i) => i >= 0 && i < count);
  if (!wanted.length) throw new Error('Choose at least one page.');
  const session = new OcrSession((p) => opts.onProgress?.({ stage: 'download', done: p.done, total: p.total }));
  const onAbort = () => session.terminate();
  signal?.addEventListener('abort', onAbort);
  const pages: AnalyzedPage[] = [];
  const dropped: number[] = [];
  try {
    for (let n = 0; n < wanted.length; n++) {
      check();
      const source = wanted[n];
      const progress = (step: RecreateProgress['step']) => opts.onProgress?.({ stage: 'analyze', done: n, total: wanted.length, page: source + 1, step });
      progress('render');
      const pg = pdf.getPage(source);
      const { width: pw, height: ph } = pg.getSize();
      const rot = ((pg.getRotation().angle % 360) + 360) % 360;
      const dispW = rot % 180 ? ph : pw;
      // ~220 dpi, long side ≤ 3000 px.
      const target = Math.min(3000 / Math.max(pw, ph), 220 / 72) * dispW;
      const r = await renderPageRgba(bytes, source, target, { withAnnotations: false, visual: true });
      let img: Img = { data: r.rgba, width: r.width, height: r.height };
      check();
      // Straighten: find the sheet in a photo and perspective-correct it.
      progress('straighten');
      let perspective = false;
      const quad = findDocumentQuad(img.data, img.width, img.height);
      if (quad) {
        const q = quad.quad;
        const area = Math.abs((q[0].x * q[1].y - q[1].x * q[0].y) + (q[1].x * q[2].y - q[2].x * q[1].y) + (q[2].x * q[3].y - q[3].x * q[2].y) + (q[3].x * q[0].y - q[0].x * q[3].y)) / 2;
        if (area < img.width * img.height * 0.88 && area > img.width * img.height * 0.2) {
          const size = outputSize(q, img.width, img.height, 2600);
          img = { data: warpPerspective(img.data, img.width, img.height, q, size.width, size.height), width: size.width, height: size.height };
          perspective = true;
        }
      }
      if (perspective) enhance(img.data, img.width, img.height, 'document');
      check();
      progress('orient');
      const rotation: Rot = opts.forceRotation?.get(source) ?? (await orient(session, img, signal));
      if (rotation) img = rotate90(img.data, img.width, img.height, rotation);
      // Deskew small angles.
      const g = downscaleGray(toGray(img.data, img.width, img.height), img.width, img.height, 1200);
      const skew = estimateSkew(inkMaskFromGray(g.gray, g.w, g.h, boxBlur), g.w, g.h);
      if (Math.abs(skew) >= 0.3) img = rotateBy(img, -skew, paperOf(img));
      check();
      progress('recognize');
      let a = await analyzeImage(session, img, opts.minWordScore ?? 0.8, signal);
      // Two-page spread → two pages.
      const split = spreadSplit(a.lines, img.width, img.height);
      const halves: { img: Img; res: typeof a; half?: 0 | 1 }[] = [];
      if (split) {
        for (const [hx0, hx1, half] of [[0, split, 0], [split, img.width, 1]] as const) {
          const hw = hx1 - hx0;
          const d = new Uint8ClampedArray(hw * img.height * 4);
          for (let y = 0; y < img.height; y++) d.set(img.data.subarray((y * img.width + hx0) * 4, (y * img.width + hx1) * 4), y * hw * 4);
          const him = { data: d, width: hw, height: img.height };
          halves.push({ img: him, res: await analyzeImage(session, him, opts.minWordScore ?? 0.8, signal), half });
        }
      } else halves.push({ img, res: a });
      for (const hv of halves) {
        a = hv.res;
        if (a.blank && opts.dropBlank !== false) { dropped.push(source); continue; }
        const { lines: _l, ...rest } = a;
        void _l;
        pages.push({ ...rest, id: `p${source}-${hv.half ?? 0}-${rotation}`, source, half: hv.half, rotation, skew, perspective, thumb: await thumbUrl(hv.img) });
      }
    }
    opts.onProgress?.({ stage: 'analyze', done: wanted.length, total: wanted.length });
    const orderIdx = opts.reorder === false ? pages.map((_, i) => i) : orderByPageNumbers(pages.map((p) => p.pageNumber));
    const reordered = orderIdx.some((v, i) => v !== i);
    return { pages: orderIdx.map((i) => pages[i]), dropped, reordered };
  } finally {
    signal?.removeEventListener('abort', onAbort);
    session.terminate();
  }
}

// ── Typesetting ─────────────────────────────────────────────────────────────

export interface BuildOptions {
  /** Add a review note over each flagged word (default true). */
  markUnsure?: boolean;
  onProgress?: (p: RecreateProgress) => void;
}

export interface BuildReport {
  pages: number;
  paragraphs: number;
  headings: number;
  listItems: number;
  tables: number;
  figures: number;
  /** Flagged words (typeset, with a review note). */
  flagged: { page: number; text: string; score: number }[];
  fonts: string[];
}

/** Typeset analysed pages as a clean, born-digital PDF. */
export async function buildDigitalPdf(pages: AnalyzedPage[], opts: BuildOptions = {}): Promise<{ bytes: Uint8Array; report: BuildReport }> {
  const lib = await import('pdf-lib');
  const { PDFDocument, PDFName, PDFNumber, PDFOperator, PDFHexString, PDFArray, rgb, pushGraphicsState, popGraphicsState, beginText, endText, setFontAndSize, setTextMatrix, setFillingRgbColor } = lib;
  const { resolveEditFont } = await import('../textedit-fonts');
  const pdf = await PDFDocument.create();
  pdf.registerFontkit((await import('../fontkit.ts')).default);
  const embedded = new Map<Uint8Array, import('pdf-lib').PDFFont>();
  const fontNames = new Set<string>();
  const report: BuildReport = { pages: 0, paragraphs: 0, headings: 0, listItems: 0, tables: 0, figures: 0, flagged: [], fonts: [] };

  const faceFor = async (serif: boolean, bold: boolean, italic: boolean, text: string) => {
    const r = await resolveEditFont(serif ? 'Times New Roman' : 'Arial', bold ? 700 : 400, italic, text, true);
    if (!r) throw new Error('No font can draw this text.');
    let f = embedded.get(r.bytes);
    if (!f) {
      try { f = await pdf.embedFont(r.bytes, { subset: true }); } catch { f = await pdf.embedFont(r.bytes, { subset: false }); }
      embedded.set(r.bytes, f);
    }
    fontNames.add(r.name + (bold ? ' Bold' : '') + (italic ? ' Italic' : ''));
    return f;
  };

  for (let pi = 0; pi < pages.length; pi++) {
    const ap = pages[pi];
    opts.onProgress?.({ stage: 'build', done: pi, total: pages.length });
    const size = outputPageSize(ap.width / ap.height);
    const s = size.width / ap.width; // pt per px
    const PH = size.height;
    const topMargin = Math.min(54, Math.max(24, (Math.min(...ap.blocks.map((b) => b.box.y0), ap.height) * s)));
    const bottomLimit = PH - 36;
    let page = pdf.addPage([size.width, PH]);
    report.pages++;
    let ops: import('pdf-lib').PDFOperator[] = [];
    let fontKeys = new Map<import('pdf-lib').PDFFont, import('pdf-lib').PDFName>();
    let placed: { x0: number; x1: number; bottom: number }[] = [];
    let shift = 0; // how far the flow has been pushed down (pt) on this page
    const notes: { rect: number[]; text: string; score: number }[] = [];
    const flush = () => {
      if (ops.length) page.pushOperators(pushGraphicsState(), ...ops, popGraphicsState());
      addNotes();
      ops = [];
    };
    const addNotes = () => {
      if (opts.markUnsure === false || !notes.length) { notes.length = 0; return; }
      const arr = pdf.context.obj([]) as import('pdf-lib').PDFArray;
      const existing = page.node.lookup(PDFName.of('Annots'));
      const target = existing instanceof PDFArray ? existing : arr;
      if (!(existing instanceof PDFArray)) page.node.set(PDFName.of('Annots'), arr);
      for (const n of notes) {
        target.push(pdf.context.register(pdf.context.obj({
          Type: 'Annot', Subtype: 'Square', Rect: n.rect, C: [0.96, 0.55, 0.05], BS: { W: 1, S: 'D', D: [3, 2] }, F: 4,
          T: PDFHexString.fromText('Text recognition'),
          Contents: PDFHexString.fromText(`Please check: recognised as “${n.text}” (confidence ${Math.round(n.score * 100)} %). Delete this note when it’s right.`),
        })));
      }
      notes.length = 0;
    };
    const newPage = () => {
      flush();
      page = pdf.addPage([size.width, PH]);
      report.pages++;
      fontKeys = new Map();
      placed = [];
      return topMargin;
    };
    const keyOf = (f: import('pdf-lib').PDFFont) => {
      let k = fontKeys.get(f);
      if (!k) { k = page.node.newFontDictionary(f.name, f.ref); fontKeys.set(f, k); }
      return k;
    };
    /** Where a block of x-span [x0, x1] may start (pt from the top), given its source top. */
    const topFor = (x0: number, x1: number, srcTop: number) => {
      let t = srcTop + shift;
      for (const p of placed) if (Math.min(p.x1, x1) - Math.max(p.x0, x0) > 0 && p.bottom > t) t = p.bottom;
      return t;
    };
    /** Draw one line of words at (x, baseline) with optional extra space per gap (justify). */
    const drawWords = (font: import('pdf-lib').PDFFont, fsz: number, color: [number, number, number], words: { text: string; score: number }[], x: number, baseline: number, extraGap: number) => {
      const items: import('pdf-lib').PDFObject[] = [];
      let cx = x;
      words.forEach((wd, i) => {
        if (i) {
          items.push(font.encodeText(' '));
          cx += font.widthOfTextAtSize(' ', fsz);
          if (extraGap) { items.push(PDFNumber.of(tjAdjust(extraGap, fsz, 100))); cx += extraGap; }
        }
        items.push(font.encodeText(wd.text));
        const ww = font.widthOfTextAtSize(wd.text, fsz);
        if (wd.score < 0.8) {
          report.flagged.push({ page: report.pages, text: wd.text, score: wd.score });
          notes.push({ rect: [cx - 1, PH - baseline - fsz * 0.25, cx + ww + 1, PH - baseline + fsz * 0.85], text: wd.text, score: wd.score });
        }
        cx += ww;
      });
      ops.push(
        beginText(),
        setFontAndSize(keyOf(font), fsz),
        setFillingRgbColor(color[0] / 255, color[1] / 255, color[2] / 255),
        setTextMatrix(1, 0, 0, 1, x, PH - baseline),
        PDFOperator.of(lib.PDFOperatorNames.ShowTextAdjusted, [pdf.context.obj(items)]),
        endText(),
      );
    };

    for (const block of ap.blocks) {
      if (block.kind === 'figure') {
        const f = ap.figures[block.index];
        const x0 = f.box.x0 * s, x1 = f.box.x1 * s;
        const hgt = (f.box.y1 - f.box.y0) * s;
        let top = topFor(x0, x1, f.box.y0 * s);
        if (top + hgt > bottomLimit && top > topMargin + 1) { top = newPage(); shift = top - f.box.y0 * s; }
        flush();
        const img = await pdf.embedPng(f.png);
        page.drawImage(img, { x: x0, y: PH - top - hgt, width: x1 - x0, height: hgt });
        placed.push({ x0, x1, bottom: top + hgt });
        report.figures++;
        continue;
      }
      if (block.kind === 'rule') {
        const x0 = block.box.x0 * s, x1 = block.box.x1 * s;
        const top = topFor(x0, x1, block.box.y0 * s);
        const th = Math.max(0.75, (block.box.y1 - block.box.y0) * s);
        flush();
        page.drawRectangle({ x: x0, y: PH - top - th, width: x1 - x0, height: th, color: rgb(0.15, 0.15, 0.15) });
        placed.push({ x0, x1, bottom: top + th });
        continue;
      }
      if (block.kind === 'table') {
        const g = block.grid;
        const xs = g.xs.map((x) => x * s);
        const all = g.cells.flat(2);
        const fsz = Math.max(6, Math.round(median(all.map((l) => l.size)) * s * 2) / 2 || 10);
        const pad = fsz * 0.45;
        // Row heights: the source's, or taller when the text wraps more.
        const cellLines: { font: import('pdf-lib').PDFFont; lines: { text: string; score: number }[][]; color: [number, number, number] }[][] = [];
        const rowH: number[] = [];
        for (let r = 0; r < g.cells.length; r++) {
          cellLines.push([]);
          let need = (g.ys[r + 1] - g.ys[r]) * s;
          for (let c = 0; c < g.cells[r].length; c++) {
            const ls = g.cells[r][c];
            const toks = ls.flatMap((l) => l.words.map((wd) => ({ text: wd.text, score: wd.score })));
            const bold = ls.some((l) => l.bold);
            const font = await faceFor(ls.some((l) => l.serif), bold, false, toks.map((t) => t.text).join(' ') || 'x');
            const cw = xs[c + 1] - xs[c] - 2 * pad;
            const wrapped = wrapWords(toks.map((t) => t.text), (t) => font.widthOfTextAtSize(t, fsz), cw);
            let k = 0;
            const lines = wrapped.map((wl) => wl.map(() => toks[k++]));
            cellLines[r].push({ font, lines, color: ls[0]?.color ?? [0, 0, 0] });
            need = Math.max(need, lines.length * fsz * 1.25 + 2 * pad);
          }
          rowH.push(need);
        }
        const x0 = xs[0], x1 = xs[xs.length - 1];
        let top = topFor(x0, x1, g.y0 * s);
        const total = rowH.reduce((p, q) => p + q, 0);
        if (top + total > bottomLimit && top > topMargin + 1) { top = newPage(); shift = top - g.y0 * s; }
        flush();
        const ys = [top];
        for (const hh of rowH) ys.push(ys[ys.length - 1] + hh);
        const line = (ax: number, ay: number, bx: number, by: number) => page.drawLine({ start: { x: ax, y: PH - ay }, end: { x: bx, y: PH - by }, thickness: 0.8, color: rgb(0.13, 0.13, 0.13) });
        if (g.gridLines !== false) {
          for (const y of ys) line(x0, y, x1, y);
          for (const x of xs) line(x, ys[0], x, ys[ys.length - 1]);
        }
        for (let r = 0; r < cellLines.length; r++) for (let c = 0; c < cellLines[r].length; c++) {
          const cl = cellLines[r][c];
          const right = g.align?.[c] === 'right';
          cl.lines.forEach((wl, i) => {
            const w = cl.font.widthOfTextAtSize(wl.map((t) => t.text).join(' '), fsz);
            drawWords(cl.font, fsz, cl.color, wl, right ? xs[c + 1] - pad - w : xs[c] + pad, ys[r] + pad + fsz * 0.85 + i * fsz * 1.25, 0);
          });
        }
        placed.push({ x0, x1, bottom: ys[ys.length - 1] });
        report.tables++;
        continue;
      }
      // ── Text blocks.
      const b = block as TextBlock;
      if (!b.tokens.length) continue;
      const fsz = Math.max(5, Math.round(b.size * s * 2) / 2);
      const font = await faceFor(b.serif, b.bold, b.italic, b.text);
      const measure = (t: string) => font.widthOfTextAtSize(t, fsz);
      const leading = Math.max(fsz * 1.08, b.pitch ? b.pitch * s : fsz * 1.2);
      const colX0 = b.col.x0 * s;
      let colX1 = b.col.x1 * s;
      const single = b.lines.length === 1;
      // A one-line block keeps its line: wrap only if it would run off the page.
      if (single) colX1 = Math.max(colX1, Math.min(size.width - 36, b.box.x0 * s + measure(b.text) + 1));
      const textX = (b.textX ?? b.box.x0) * s;
      const startX = b.kind === 'list-item' ? textX : single && b.align === 'left' ? b.box.x0 * s : colX0;
      const width = colX1 - startX;
      const words = b.tokens;
      const wrapped = wrapWords(words.map((t) => t.text), measure, width, b.indent * s);
      let k = 0;
      const outLines = wrapped.map((wl) => wl.map(() => words[k++]));
      const srcTop = b.box.y0 * s;
      const firstBaseOffset = (b.lines[0].base - b.box.y0) * s;
      const isFurniture = b.kind === 'header' || b.kind === 'footer';
      let top = isFurniture ? srcTop : topFor(startX, colX1, srcTop);
      if (!isFurniture && top + firstBaseOffset > bottomLimit && top > topMargin + 1) { top = newPage(); shift = top - srcTop; }
      let baseline = top + firstBaseOffset;
      if (b.kind === 'list-item' && b.marker) {
        const mx = b.box.x0 * s;
        drawWords(font, fsz, b.color, [{ text: b.marker, score: 1 }], mx, baseline, 0);
      }
      let broke = false;
      outLines.forEach((wl, i) => {
        if (i && !isFurniture && baseline + leading > bottomLimit) {
          baseline = newPage() + fsz; // the rest continues on a new page
          broke = true;
        } else if (i) baseline += leading;
        const lw = measure(wl.map((t) => t.text).join(' '));
        const indent = i === 0 ? b.indent * s : 0;
        let x = startX + indent;
        let extra = 0;
        if (b.align === 'center') x = (colX0 + colX1) / 2 - lw / 2;
        else if (b.align === 'right') x = colX1 - lw;
        else if (b.align === 'justify' && i < outLines.length - 1 && wl.length > 1) extra = Math.max(0, (colX1 - startX - indent - lw) / (wl.length - 1));
        drawWords(font, fsz, b.color, wl, x, baseline, extra);
      });
      const bottom = baseline + fsz * 0.3;
      if (!isFurniture) {
        placed.push({ x0: startX, x1: colX1, bottom });
        // After a break inside the block, what follows flows on from here.
        if (broke) shift = bottom - b.box.y1 * s;
      }
      if (b.kind === 'heading') report.headings++;
      else if (b.kind === 'list-item') report.listItems++;
      else if (b.kind === 'paragraph') report.paragraphs++;
    }
    flush();
  }
  opts.onProgress?.({ stage: 'build', done: pages.length, total: pages.length });
  report.fonts = [...fontNames];
  pdf.setProducer('Casual PDF — recreated from a scan');
  return { bytes: await pdf.save(), report };
}

export type { Block, LLine };
