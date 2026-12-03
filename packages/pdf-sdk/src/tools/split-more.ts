// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * More ways to split (Sejda/iLovePDF parity), next to `split.ts`:
 *
 *  - **By bookmarks**: read the outline (/Outlines, explicit + named
 *    destinations), then start a new file at every bookmark of level ≤ N.
 *    Pages before the first bookmark become their own "front matter" file.
 *  - **By file size**: greedy — measure each page's own cost once, pack pages
 *    into files under the target, then VERIFY each real output and re-split any
 *    that came out too big (shared fonts make estimates pessimistic, never
 *    optimistic, but images can surprise). A single page larger than the target
 *    is reported, not silently dropped.
 *  - **Split each page in half** (scanned book spreads): each page becomes two
 *    pages sharing the SAME content stream and resources (no duplication — the
 *    file doesn't double in size), each with its own CropBox/MediaBox half, in
 *    VISUAL space (honours /Rotate). Annotations go to the half they sit in.
 *
 * Planning is pure (unit-tested); building reuses `splitPdf` for page copies.
 */
import type { PDFDocument, PDFDict as PDFDictT, PDFObject } from 'pdf-lib';
import { safeBaseName, splitPdf, SplitAbortedError, SplitError, type SplitFilePlan, type SplitOutput } from './split.ts';

export interface Bookmark {
  title: string;
  /** 1 = top level. */
  level: number;
  /** 0-based page index the bookmark points at, or null if unresolvable. */
  pageIndex: number | null;
}

const MAX_OUTLINE = 20000;

/** Read the document outline (flattened, in document order). */
export async function readBookmarks(src: Uint8Array): Promise<{ bookmarks: Bookmark[]; pageCount: number }> {
  const lib = await import('pdf-lib');
  let doc: PDFDocument;
  try {
    doc = await lib.PDFDocument.load(src, { ignoreEncryption: true, updateMetadata: false });
  } catch {
    throw new SplitError("This PDF couldn't be read, so it can't be split. It may be damaged.");
  }
  return { bookmarks: outlineOf(doc, lib), pageCount: doc.getPageCount() };
}

type Lib = typeof import('pdf-lib');

function outlineOf(doc: PDFDocument, lib: Lib): Bookmark[] {
  const { PDFName, PDFDict, PDFArray, PDFRef, PDFString, PDFHexString } = lib;
  const ctx = doc.context;
  const pageRefs = doc.getPages().map((p) => p.ref.toString());
  const pageOf = (ref: PDFObject | undefined): number | null => {
    if (ref instanceof PDFRef) {
      const i = pageRefs.indexOf(ref.toString());
      return i >= 0 ? i : null;
    }
    // Remote-style integer page numbers (non-conforming but common).
    if (ref instanceof lib.PDFNumber) {
      const n = ref.asNumber();
      return n >= 0 && n < pageRefs.length ? n : null;
    }
    return null;
  };
  const str = (o: PDFObject | undefined): string | null => (o instanceof PDFString || o instanceof PDFHexString ? o.decodeText() : o instanceof PDFName ? o.decodeText() : null);

  // Named destinations: catalog /Dests dict (PDF 1.1) + /Names /Dests name tree.
  const named = new Map<string, PDFObject>();
  const oldDests = doc.catalog.lookupMaybe(PDFName.of('Dests'), PDFDict);
  if (oldDests) for (const [k, v] of oldDests.entries()) named.set(k.decodeText(), v);
  const walkTree = (node: PDFDictT | undefined, depth: number) => {
    if (!node || depth > 32) return;
    const names = node.lookupMaybe(PDFName.of('Names'), PDFArray);
    if (names) for (let i = 0; i + 1 < names.size(); i += 2) { const k = str(names.lookup(i)); if (k != null) named.set(k, names.get(i + 1)); }
    const kids = node.lookupMaybe(PDFName.of('Kids'), PDFArray);
    if (kids) for (let i = 0; i < kids.size(); i++) walkTree(kids.lookupMaybe(i, PDFDict), depth + 1);
  };
  walkTree(doc.catalog.lookupMaybe(PDFName.of('Names'), PDFDict)?.lookupMaybe(PDFName.of('Dests'), PDFDict), 0);

  const resolveDest = (d: PDFObject | undefined, depth = 0): number | null => {
    if (!d || depth > 4) return null;
    const v = d instanceof PDFRef ? ctx.lookup(d) : d;
    if (v instanceof PDFArray) return pageOf(v.get(0));
    if (v instanceof PDFDict) return resolveDest(v.get(PDFName.of('D')), depth + 1); // {/D [...]} form
    const name = str(v);
    if (name != null) return resolveDest(named.get(name), depth + 1);
    return null;
  };

  const out: Bookmark[] = [];
  const seen = new Set<string>();
  const visit = (first: PDFObject | undefined, level: number) => {
    let cur = first;
    while (cur instanceof PDFRef && out.length < MAX_OUTLINE && level <= 64) {
      const key = cur.toString();
      if (seen.has(key)) break; // cyclic outline — stop, don't hang
      seen.add(key);
      const item = ctx.lookup(cur);
      if (!(item instanceof PDFDict)) break;
      let pageIndex = resolveDest(item.get(PDFName.of('Dest')));
      if (pageIndex == null) {
        const a = item.lookupMaybe(PDFName.of('A'), PDFDict);
        if (a && a.lookupMaybe(PDFName.of('S'), PDFName)?.asString() === '/GoTo') pageIndex = resolveDest(a.get(PDFName.of('D')));
      }
      out.push({ title: (str(item.lookup(PDFName.of('Title'))) ?? '').trim() || 'Untitled', level, pageIndex });
      visit(item.get(PDFName.of('First')), level + 1);
      cur = item.get(PDFName.of('Next'));
    }
  };
  const root = doc.catalog.lookupMaybe(PDFName.of('Outlines'), PDFDict);
  if (root) visit(root.get(PDFName.of('First')), 1);
  return out;
}

/** Deepest bookmark level present (0 if none resolve to a page). */
export function maxBookmarkLevel(bookmarks: Bookmark[]): number {
  return bookmarks.reduce((m, b) => (b.pageIndex == null ? m : Math.max(m, b.level)), 0);
}

const slug = (t: string) => safeBaseName(t).replace(/\s+/g, ' ').slice(0, 60).trim() || 'section';

/**
 * Pure: start a new file at every bookmark with level ≤ `level`. Bookmarks on the
 * same page collapse (first title wins); pages before the first bookmark become
 * `…-front-matter.pdf`. Names: `<base>-01-<title>.pdf`.
 */
export function planByBookmarks(bookmarks: Bookmark[], level: number, pageCount: number, baseName: string): SplitFilePlan[] {
  const base = safeBaseName(baseName);
  const starts = new Map<number, string>();
  for (const b of bookmarks) {
    if (b.level > level || b.pageIndex == null || b.pageIndex < 0 || b.pageIndex >= pageCount) continue;
    if (!starts.has(b.pageIndex)) starts.set(b.pageIndex, b.title);
  }
  const points = [...starts.keys()].sort((a, b) => a - b);
  if (!points.length) return [];
  const sections: { title: string; from: number; to: number }[] = [];
  if (points[0]! > 0) sections.push({ title: 'front matter', from: 0, to: points[0]! - 1 });
  points.forEach((p, i) => sections.push({ title: starts.get(p)!, from: p, to: (points[i + 1] ?? pageCount) - 1 }));
  const pad = String(sections.length).length < 2 ? 2 : String(sections.length).length;
  const used = new Set<string>();
  return sections.map((s, i) => {
    let name = `${base}-${String(i + 1).padStart(pad, '0')}-${slug(s.title)}.pdf`;
    for (let k = 2; used.has(name.toLowerCase()); k++) name = name.replace(/( \(\d+\))?\.pdf$/, ` (${k}).pdf`);
    used.add(name.toLowerCase());
    return { name, pages: Array.from({ length: s.to - s.from + 1 }, (_, j) => s.from + j) };
  });
}

/**
 * Pure greedy packing: consecutive pages into groups whose estimated size
 * (`overhead + Σ cost`) stays ≤ `target`. A page that alone exceeds the target
 * gets a group of its own (flagged by the caller).
 */
export function groupBySize(costs: number[], target: number, overhead = 0): number[][] {
  const groups: number[][] = [];
  let cur: number[] = [];
  let sum = overhead;
  costs.forEach((c, i) => {
    if (cur.length && sum + c > target) { groups.push(cur); cur = []; sum = overhead; }
    cur.push(i);
    sum += c;
  });
  if (cur.length) groups.push(cur);
  return groups;
}

export interface SizeSplitResult {
  outputs: SplitOutput[];
  /** 1-based pages that alone are bigger than the target. */
  oversized: number[];
}

const yieldToUi = () => new Promise<void>((r) => setTimeout(r, 0));

/** Split into files of at most `targetBytes` each (best effort; see `oversized`). */
export async function splitBySize(
  source: Uint8Array,
  targetBytes: number,
  baseName: string,
  opts: { signal?: AbortSignal; onProgress?: (p: { phase: 'measure' | 'build'; done: number; total: number }) => void } = {},
): Promise<SizeSplitResult> {
  const { signal, onProgress } = opts;
  const check = () => { if (signal?.aborted) throw new SplitAbortedError(); };
  if (!(targetBytes > 0)) throw new SplitError('Enter a file size greater than 0.');
  const { PDFDocument } = await import('pdf-lib');
  let src: PDFDocument;
  try {
    src = await PDFDocument.load(source, { ignoreEncryption: true, updateMetadata: false });
  } catch {
    throw new SplitError("This PDF couldn't be read, so it can't be split. It may be damaged.");
  }
  if (src.isEncrypted) throw new SplitError('This PDF is password-protected, so its pages can’t be copied. Remove the protection first, then try again.');
  const n = src.getPageCount();
  // Cost of one page = its single-page file minus an empty file's overhead.
  const empty = await PDFDocument.create({ updateMetadata: false });
  empty.addPage([10, 10]);
  const overhead = (await empty.save({ useObjectStreams: true })).length;
  const costs: number[] = [];
  for (let i = 0; i < n; i++) {
    check();
    const d = await PDFDocument.create({ updateMetadata: false });
    const [p] = await d.copyPages(src, [i]);
    d.addPage(p!);
    costs.push(Math.max(0, (await d.save({ useObjectStreams: true })).length - overhead));
    onProgress?.({ phase: 'measure', done: i + 1, total: n });
    if (i % 4 === 3) await yieldToUi();
  }
  const base = safeBaseName(baseName);
  let groups = groupBySize(costs, targetBytes, overhead);
  const oversized = costs.map((c, i) => (c + overhead > targetBytes ? i + 1 : 0)).filter(Boolean);

  // Build, verify, re-split anything that came out too big (bounded passes).
  let outputs: SplitOutput[] = [];
  for (let pass = 0; pass < 6; pass++) {
    check();
    const plan = groups.map((g) => ({ name: '', pages: g }));
    // Attachments would be repeated in every part and break the size target.
    outputs = await splitPdf(source, plan, { signal, attachments: false, onProgress: (p) => onProgress?.({ phase: 'build', done: p.done, total: p.total }) });
    const next: number[][] = [];
    let changed = false;
    outputs.forEach((o, i) => {
      const g = groups[i]!;
      if (o.bytes.length > targetBytes && g.length > 1) {
        const mid = Math.ceil(g.length / 2);
        next.push(g.slice(0, mid), g.slice(mid));
        changed = true;
      } else next.push(g);
    });
    if (!changed) break;
    groups = next;
  }
  const pad = Math.max(2, String(outputs.length).length);
  outputs = outputs.map((o, i) => {
    const g = groups[i]!;
    const a = g[0]! + 1, b = g[g.length - 1]! + 1;
    return { ...o, name: `${base}-part${String(i + 1).padStart(pad, '0')}-p${a === b ? a : `${a}-${b}`}.pdf` };
  });
  return { outputs, oversized };
}

// ─── Split each page in half ────────────────────────────────────────────────

export type HalfDirection = 'vertical' | 'horizontal';

export interface Box { x: number; y: number; width: number; height: number }

/**
 * Pure: the two page-space boxes for a page whose visible box is `box` with
 * `/Rotate` = `rotation`, cut by a VISUAL line: `vertical` = left | right,
 * `horizontal` = top / bottom. Returned in reading order (left/top first;
 * right first when `rtl`).
 */
export function halfBoxes(box: Box, rotation: number, dir: HalfDirection, rtl = false): [Box, Box] {
  const rot = ((Math.round(rotation / 90) * 90) % 360 + 360) % 360;
  const { x, y, width: W, height: H } = box;
  // Visual halves expressed as fractions of the visual page (u→right, v→up).
  const vis: [number, number, number, number][] = dir === 'vertical'
    ? [[0, 0, 0.5, 1], [0.5, 0, 1, 1]] // left, right
    : [[0, 0.5, 1, 1], [0, 0, 1, 0.5]]; // top, bottom
  const map = ([u0, v0, u1, v1]: [number, number, number, number]): Box => {
    // visual fraction rect → page-space fraction rect
    let fx0: number, fy0: number, fx1: number, fy1: number;
    switch (rot) {
      case 90: fx0 = 1 - v1; fx1 = 1 - v0; fy0 = u0; fy1 = u1; break;
      case 180: fx0 = 1 - u1; fx1 = 1 - u0; fy0 = 1 - v1; fy1 = 1 - v0; break;
      case 270: fx0 = v0; fx1 = v1; fy0 = 1 - u1; fy1 = 1 - u0; break;
      default: fx0 = u0; fx1 = u1; fy0 = v0; fy1 = v1;
    }
    return { x: x + fx0 * W, y: y + fy0 * H, width: (fx1 - fx0) * W, height: (fy1 - fy0) * H };
  };
  const a = map(vis[0]!), b = map(vis[1]!);
  return dir === 'vertical' && rtl ? [b, a] : [a, b];
}

/**
 * Split each selected page (1-based `pages`, default all) into two pages.
 * Unselected pages are kept as they are.
 */
export async function splitPagesInHalf(
  source: Uint8Array,
  opts: { direction: HalfDirection; rtl?: boolean; pages?: number[]; signal?: AbortSignal; onProgress?: (p: { done: number; total: number }) => void },
): Promise<{ bytes: Uint8Array; pageCount: number; split: number }> {
  const lib = await import('pdf-lib');
  const { PDFDocument, PDFName, PDFArray, PDFDict, PDFNumber } = lib;
  let doc: PDFDocument;
  try {
    doc = await PDFDocument.load(source, { updateMetadata: false });
  } catch (e) {
    if (/encrypt/i.test(String((e as Error)?.message))) throw new SplitError('This PDF is password-protected. Remove the protection first, then try again.');
    throw new SplitError("This PDF couldn't be read, so it can't be split. It may be damaged.");
  }
  const pages = doc.getPages();
  const want = opts.pages ? new Set(opts.pages) : null;
  let split = 0;
  // Walk backwards so insert indices stay valid.
  for (let i = pages.length - 1; i >= 0; i--) {
    if (opts.signal?.aborted) throw new SplitAbortedError();
    if (want && !want.has(i + 1)) continue;
    const page = pages[i]!;
    const crop = page.getCropBox();
    const [first, second] = halfBoxes(crop, page.getRotation().angle, opts.direction, opts.rtl);
    // Inherited /Resources must be explicit: the twin may land under a different /Pages parent.
    const res = page.node.getInheritableAttribute(PDFName.of('Resources'));
    if (res) page.node.set(PDFName.of('Resources'), res);
    // Second half: a shallow clone of the page dict — shares /Contents + /Resources.
    const leaf = page.node.clone(doc.context) as typeof page.node;
    const ref = doc.context.register(leaf);
    const twin = lib.PDFPage.of(leaf, ref, doc);
    const setBoxes = (p: typeof page, b: Box) => {
      p.setMediaBox(b.x, b.y, b.width, b.height);
      p.setCropBox(b.x, b.y, b.width, b.height);
      for (const k of ['BleedBox', 'TrimBox', 'ArtBox']) p.node.delete(PDFName.of(k));
    };
    // Rotation is inherited-sensitive: make it explicit on both halves.
    const rot = page.getRotation();
    setBoxes(page, first);
    setBoxes(twin, second);
    page.setRotation(rot);
    twin.setRotation(rot);
    // Annotations: each goes to the half containing its centre.
    const annots = page.node.Annots();
    if (annots) {
      const keepA: PDFObject[] = [], keepB: PDFObject[] = [];
      const inBox = (b: Box, cx: number, cy: number) => cx >= b.x && cx <= b.x + b.width && cy >= b.y && cy <= b.y + b.height;
      for (let k = 0; k < annots.size(); k++) {
        const raw = annots.get(k);
        const a = annots.lookupMaybe(k, PDFDict);
        const r = a?.lookupMaybe(PDFName.of('Rect'), PDFArray);
        const nums = r ? r.asArray().map((o) => (o instanceof PDFNumber ? o.asNumber() : 0)) : null;
        const cx = nums ? (nums[0]! + nums[2]!) / 2 : first.x, cy = nums ? (nums[1]! + nums[3]!) / 2 : first.y;
        if (nums && inBox(second, cx, cy) && !inBox(first, cx, cy)) {
          keepB.push(raw);
          if (raw instanceof lib.PDFRef && a) a.set(PDFName.of('P'), ref);
        } else keepA.push(raw);
      }
      page.node.set(PDFName.of('Annots'), doc.context.obj(keepA));
      if (keepB.length) twin.node.set(PDFName.of('Annots'), doc.context.obj(keepB));
      else twin.node.delete(PDFName.of('Annots'));
    }
    doc.insertPage(i + 1, twin);
    split++;
    opts.onProgress?.({ done: split, total: want ? want.size : pages.length });
    if (split % 16 === 0) await yieldToUi();
  }
  if (!split) throw new SplitError('No pages were selected to split.');
  const bytes = await doc.save({ useObjectStreams: true });
  return { bytes, pageCount: doc.getPageCount(), split };
}

