// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * Bookmarks (the PDF document outline, ISO 32000-1 §12.3.3) — a pure tree
 * model the Bookmarks panel edits, plus a pdf-lib writer that turns it into a
 * real /Outlines tree (/First /Last /Next /Prev /Parent /Count + /Dest).
 *
 *  - Every tree operation is immutable and side-effect free (unit-tested in
 *    tools/render-parity/verify-outline.test.ts) — the panel calls them and
 *    commits the result; nothing here touches the DOM or the engine.
 *  - `writeOutline` REPLACES the document's outline: the old outline item
 *    dictionaries are deleted from the file (a removed bookmark's title must not
 *    linger in the bytes), the new tree is written, and the file is saved with
 *    pdf-lib (a full rewrite — like every page-edit tool, this invalidates a
 *    pre-existing digital signature; the caller warns).
 *  - `readOutline` reads an /Outlines tree back (explicit destinations, GoTo and
 *    URI actions, named destinations via /Dests or the /Names tree) — used by
 *    the tests and by anything that needs the outline from bytes alone.
 *
 * pdf-lib is imported lazily so it stays off the initial bundle.
 */
import type { PDFDict, PDFDocument, PDFObject, PDFRef } from 'pdf-lib';
import { loadPdf, savePdf } from './pageedit-util.ts';

/** How the target page is shown when the bookmark/link is followed. */
export type OutlineFit = 'xyz' | 'page' | 'width';

export interface OutlineDest {
  /** 0-based page index. */
  pageIndex: number;
  /** /XYZ (position + keep zoom) · /Fit (whole page) · /FitH (page width). Default 'xyz'. */
  fit?: OutlineFit;
  /** PDF user-space left edge for /XYZ (null = unchanged). */
  left?: number | null;
  /** PDF user-space top edge for /XYZ and /FitH. When omitted the writer uses
   *  `fromTop` (distance below the page's top edge), else the page's top. */
  top?: number | null;
  /** Distance below the top of the visible page box, in points — the writer
   *  converts it to user space (handles an offset CropBox). */
  fromTop?: number;
  /** /XYZ zoom factor (null or 0 = keep the reader's current zoom). */
  zoom?: number | null;
}

export interface OutlineItem {
  /** Stable id for the editor (not written to the file). */
  id: string;
  title: string;
  /** In-document destination. */
  dest?: OutlineDest;
  /** A web-link bookmark (/A /URI) — kept as-is when the outline is rewritten. */
  uri?: string;
  /** Expanded in the reader's outline (positive /Count). Default true. */
  open?: boolean;
  children: OutlineItem[];
}

export type Path = number[];

let seq = 0;
/** A fresh id for a new bookmark. */
export function newOutlineId(): string {
  seq += 1;
  return `bm-${Date.now().toString(36)}-${seq.toString(36)}`;
}

// ── Queries ─────────────────────────────────────────────────────────────────

/** Path (child indexes from the root) to the item with `id`, or null. */
export function findPath(items: OutlineItem[], id: string): Path | null {
  for (let i = 0; i < items.length; i++) {
    if (items[i].id === id) return [i];
    const sub = findPath(items[i].children, id);
    if (sub) return [i, ...sub];
  }
  return null;
}

export function getAt(items: OutlineItem[], path: Path): OutlineItem | null {
  let list = items;
  let node: OutlineItem | null = null;
  for (const i of path) {
    node = list[i] ?? null;
    if (!node) return null;
    list = node.children;
  }
  return node;
}

export function findItem(items: OutlineItem[], id: string): OutlineItem | null {
  const p = findPath(items, id);
  return p ? getAt(items, p) : null;
}

/** The item's parent, or null for a top-level item. */
export function parentOf(items: OutlineItem[], id: string): OutlineItem | null {
  const p = findPath(items, id);
  return p && p.length > 1 ? getAt(items, p.slice(0, -1)) : null;
}

/** The list the item lives in (its siblings, itself included). */
export function siblingsOf(items: OutlineItem[], id: string): OutlineItem[] {
  return parentOf(items, id)?.children ?? items;
}

/** Whether `maybeDescendant` is `ancestorId` itself or inside it. */
export function isWithin(items: OutlineItem[], ancestorId: string, maybeDescendantId: string): boolean {
  const a = findItem(items, ancestorId);
  return !!a && (a.id === maybeDescendantId || !!findPath(a.children, maybeDescendantId));
}

/** Total number of items in the tree. */
export function countItems(items: OutlineItem[]): number {
  return items.reduce((n, it) => n + 1 + countItems(it.children), 0);
}

/** Depth-first list of the rows a reader would show (children of collapsed
 *  items hidden) — the panel's keyboard order. */
export function visibleRows(items: OutlineItem[], collapsed: ReadonlySet<string>, depth = 0): { item: OutlineItem; depth: number }[] {
  const out: { item: OutlineItem; depth: number }[] = [];
  for (const it of items) {
    out.push({ item: it, depth });
    if (it.children.length && !collapsed.has(it.id)) out.push(...visibleRows(it.children, collapsed, depth + 1));
  }
  return out;
}

// ── Immutable edits ─────────────────────────────────────────────────────────

/** Replace the list at `parentPath` (root = []) via `fn`. */
function editList(items: OutlineItem[], parentPath: Path, fn: (list: OutlineItem[]) => OutlineItem[]): OutlineItem[] {
  if (!parentPath.length) return fn(items);
  const [h, ...rest] = parentPath;
  return items.map((it, i) => (i === h ? { ...it, children: editList(it.children, rest, fn) } : it));
}

function editItem(items: OutlineItem[], id: string, fn: (it: OutlineItem) => OutlineItem): OutlineItem[] {
  const p = findPath(items, id);
  if (!p) return items;
  return editList(items, p.slice(0, -1), (list) => list.map((it, i) => (i === p[p.length - 1] ? fn(it) : it)));
}

/** Insert `node` into the list at `parentPath` at `index` (clamped; default end). */
export function insertAt(items: OutlineItem[], parentPath: Path, node: OutlineItem, index?: number): OutlineItem[] {
  return editList(items, parentPath, (list) => {
    const at = index == null ? list.length : Math.max(0, Math.min(index, list.length));
    return [...list.slice(0, at), node, ...list.slice(at)];
  });
}

/** Insert `node` as the next sibling of `afterId` (or at the end of the root when
 *  `afterId` is null / missing). */
export function insertAfter(items: OutlineItem[], afterId: string | null, node: OutlineItem): OutlineItem[] {
  const p = afterId ? findPath(items, afterId) : null;
  if (!p) return insertAt(items, [], node);
  return insertAt(items, p.slice(0, -1), node, p[p.length - 1] + 1);
}

/** Remove the item (and its children). */
export function removeItem(items: OutlineItem[], id: string): OutlineItem[] {
  const p = findPath(items, id);
  if (!p) return items;
  return editList(items, p.slice(0, -1), (list) => list.filter((_, i) => i !== p[p.length - 1]));
}

/** Rename; blank titles are refused (a reader shows nothing for them). */
export function renameItem(items: OutlineItem[], id: string, title: string): OutlineItem[] {
  const t = title.replace(/\s+/g, ' ').trim();
  if (!t) return items;
  return editItem(items, id, (it) => ({ ...it, title: t }));
}

export function setDest(items: OutlineItem[], id: string, dest: OutlineDest): OutlineItem[] {
  return editItem(items, id, (it) => ({ ...it, dest, uri: undefined }));
}

export function setOpen(items: OutlineItem[], id: string, open: boolean): OutlineItem[] {
  return editItem(items, id, (it) => ({ ...it, open }));
}

/** Swap with the previous (-1) / next (+1) sibling. No-op at the ends. */
export function moveSibling(items: OutlineItem[], id: string, dir: -1 | 1): OutlineItem[] {
  const p = findPath(items, id);
  if (!p) return items;
  const i = p[p.length - 1];
  return editList(items, p.slice(0, -1), (list) => {
    const j = i + dir;
    if (j < 0 || j >= list.length) return list;
    const next = list.slice();
    [next[i], next[j]] = [next[j], next[i]];
    return next;
  });
}

/** Make the item the last child of its previous sibling (Tab / Alt+→). No-op
 *  for a first child. */
export function indentItem(items: OutlineItem[], id: string): OutlineItem[] {
  const p = findPath(items, id);
  if (!p) return items;
  const i = p[p.length - 1];
  if (i === 0) return items;
  const parent = p.slice(0, -1);
  const node = getAt(items, p)!;
  const without = editList(items, parent, (list) => list.filter((_, k) => k !== i));
  const prevPath = [...parent, i - 1];
  return editList(without, prevPath, (list) => [...list, node]);
}

/** Move the item out of its parent, right after it (⇧Tab / Alt+←). Following
 *  siblings stay with the old parent (Acrobat / Word outline behaviour). */
export function outdentItem(items: OutlineItem[], id: string): OutlineItem[] {
  const p = findPath(items, id);
  if (!p || p.length < 2) return items;
  const node = getAt(items, p)!;
  const parentPath = p.slice(0, -1);
  const without = editList(items, parentPath, (list) => list.filter((_, k) => k !== p[p.length - 1]));
  return insertAt(without, parentPath.slice(0, -1), node, parentPath[parentPath.length - 1] + 1);
}

export type DropPosition = 'before' | 'after' | 'inside';

/** Drag-and-drop: put `id` before / after / inside (as last child of) `targetId`.
 *  Refuses to drop an item into itself or its own descendants. */
export function moveItem(items: OutlineItem[], id: string, targetId: string, pos: DropPosition): OutlineItem[] {
  if (id === targetId || isWithin(items, id, targetId)) return items;
  const node = findItem(items, id);
  if (!node) return items;
  const without = removeItem(items, id);
  const tp = findPath(without, targetId);
  if (!tp) return items;
  if (pos === 'inside') return editList(without, tp, (list) => [...list, node]);
  const at = tp[tp.length - 1] + (pos === 'after' ? 1 : 0);
  return insertAt(without, tp.slice(0, -1), node, at);
}

// ── From the engine's bookmark objects (EmbedPDF getBookmarks) ──────────────

/** The shape `@embedpdf/plugin-bookmark` returns (structural, no import). */
export interface EngineBookmark {
  title: string;
  target?: {
    type: string;
    destination?: EngineDest;
    action?: { type: number; destination?: EngineDest; uri?: string };
  };
  children?: EngineBookmark[];
}
interface EngineDest {
  pageIndex: number;
  zoom?: { mode: number; params?: { x: number; y: number; zoom: number } };
  view?: number[];
}

/** PdfZoomMode values: XYZ = 1, FitPage = 2, FitHorizontal = 3. */
function destFromEngine(d: EngineDest): OutlineDest {
  const mode = d.zoom?.mode;
  if (mode === 1 && d.zoom?.params) {
    const { x, y, zoom } = d.zoom.params;
    return { pageIndex: d.pageIndex, fit: 'xyz', left: Number.isFinite(x) ? x : null, top: Number.isFinite(y) ? y : null, zoom: zoom || null };
  }
  if (mode === 3) return { pageIndex: d.pageIndex, fit: 'width', top: d.view?.[0] ?? null };
  return { pageIndex: d.pageIndex, fit: 'page' };
}

export function fromEngineBookmarks(list: EngineBookmark[] | undefined, mkId: () => string = newOutlineId): OutlineItem[] {
  return (list ?? []).map((b) => {
    const t = b.target;
    let dest: OutlineDest | undefined;
    let uri: string | undefined;
    if (t?.type === 'destination' && t.destination) dest = destFromEngine(t.destination);
    else if (t?.type === 'action' && t.action) {
      if (t.action.destination && (t.action.type === 1 || t.action.type === 2)) dest = destFromEngine(t.action.destination);
      else if (t.action.type === 3 && t.action.uri) uri = t.action.uri;
    }
    return { id: mkId(), title: b.title || 'Untitled', dest, uri, open: true, children: fromEngineBookmarks(b.children, mkId) };
  });
}

// ── Writing /Outlines with pdf-lib ──────────────────────────────────────────

/** Number of items a reader shows under an item when it's expanded: its
 *  children, plus (recursively) the children of the open ones. */
function visibleDescendants(it: OutlineItem): number {
  return it.children.reduce((n, c) => n + 1 + (c.open === false ? 0 : visibleDescendants(c)), 0);
}

/** Collect every outline item dict reachable from /Outlines (cycle-safe). */
function oldOutlineRefs(doc: PDFDocument, lib: typeof import('pdf-lib')): PDFRef[] {
  const { PDFName, PDFDict, PDFRef } = lib;
  const out: PDFRef[] = [];
  const seen = new Set<string>();
  const rootRef = doc.catalog.get(PDFName.of('Outlines'));
  const visit = (ref: PDFObject | undefined, depth: number) => {
    let cur = ref;
    let guard = 0;
    while (cur instanceof PDFRef && !seen.has(cur.toString()) && guard++ < 100_000 && depth < 64) {
      seen.add(cur.toString());
      out.push(cur);
      const dict = doc.context.lookupMaybe(cur, PDFDict);
      if (!dict) break;
      visit(dict.get(PDFName.of('First')), depth + 1);
      cur = dict.get(PDFName.of('Next'));
    }
  };
  if (rootRef instanceof PDFRef) {
    seen.add(rootRef.toString());
    out.push(rootRef);
    const root = doc.context.lookupMaybe(rootRef, PDFDict);
    if (root) visit(root.get(PDFName.of('First')), 0);
  }
  return out;
}

/**
 * Replace the document outline with `items` and return the saved bytes.
 * An empty list removes the outline entirely.
 */
export async function writeOutline(src: Uint8Array, items: OutlineItem[]): Promise<Uint8Array> {
  const lib = await import('pdf-lib');
  const doc = await loadPdf(src);
  applyOutline(doc, items, lib);
  return savePdf(doc);
}

/** In-place variant on a loaded document (tests + callers composing edits). */
export function applyOutline(doc: PDFDocument, items: OutlineItem[], lib: typeof import('pdf-lib')): void {
  const { PDFName, PDFNumber, PDFHexString, PDFString, PDFNull } = lib;
  const ctx = doc.context;
  // Drop the old tree so removed titles don't linger in the bytes.
  for (const ref of oldOutlineRefs(doc, lib)) ctx.delete(ref);
  doc.catalog.delete(PDFName.of('Outlines'));
  if (!items.length) return;

  const pages = doc.getPages();
  const num = (n: number | null | undefined) => (n == null || !Number.isFinite(n) ? PDFNull : PDFNumber.of(Math.round(n * 100) / 100));
  const destArray = (d: OutlineDest) => {
    const pi = Math.max(0, Math.min(d.pageIndex, pages.length - 1));
    const page = pages[pi];
    const box = page.getCropBox();
    const topEdge = box.y + box.height;
    const top = d.top ?? (d.fromTop != null ? topEdge - d.fromTop : topEdge);
    const fit = d.fit ?? 'xyz';
    if (fit === 'page') return ctx.obj([page.ref, PDFName.of('Fit')]);
    if (fit === 'width') return ctx.obj([page.ref, PDFName.of('FitH'), num(top)]);
    return ctx.obj([page.ref, PDFName.of('XYZ'), num(d.left ?? null), num(top), num(d.zoom || null)]);
  };

  const rootRef = ctx.nextRef();
  // Pre-allocate refs so siblings can point at each other.
  const build = (list: OutlineItem[], parentRef: PDFRef): PDFRef[] => {
    const refs = list.map(() => ctx.nextRef());
    list.forEach((it, i) => {
      const dict: PDFDict = ctx.obj({}) as PDFDict;
      dict.set(PDFName.of('Title'), PDFHexString.fromText(it.title || 'Untitled'));
      dict.set(PDFName.of('Parent'), parentRef);
      if (i > 0) dict.set(PDFName.of('Prev'), refs[i - 1]);
      if (i < list.length - 1) dict.set(PDFName.of('Next'), refs[i + 1]);
      if (it.children.length) {
        const kids = build(it.children, refs[i]);
        dict.set(PDFName.of('First'), kids[0]);
        dict.set(PDFName.of('Last'), kids[kids.length - 1]);
        const n = visibleDescendants({ ...it, open: true });
        dict.set(PDFName.of('Count'), PDFNumber.of(it.open === false ? -n : n));
      }
      if (it.dest) dict.set(PDFName.of('Dest'), destArray(it.dest));
      else if (it.uri) dict.set(PDFName.of('A'), ctx.obj({ S: 'URI', URI: PDFString.of(it.uri) }));
      ctx.assign(refs[i], dict);
    });
    return refs;
  };
  const top = build(items, rootRef);
  const total = items.reduce((n, it) => n + 1 + (it.open === false ? 0 : visibleDescendants(it)), 0);
  const root = ctx.obj({ Type: 'Outlines' }) as PDFDict;
  root.set(PDFName.of('First'), top[0]);
  root.set(PDFName.of('Last'), top[top.length - 1]);
  root.set(PDFName.of('Count'), PDFNumber.of(total));
  ctx.assign(rootRef, root);
  doc.catalog.set(PDFName.of('Outlines'), rootRef);
}

// ── Reading /Outlines with pdf-lib ──────────────────────────────────────────

export interface ReadOutlineItem {
  title: string;
  /** 0-based page, when the item points into the document. */
  pageIndex?: number;
  fit?: OutlineFit;
  uri?: string;
  /** The item's /Count (sign = open/closed), when it has children. */
  count?: number;
  children: ReadOutlineItem[];
}

export async function readOutline(src: Uint8Array): Promise<ReadOutlineItem[]> {
  const lib = await import('pdf-lib');
  const { PDFDocument } = lib;
  const doc = await PDFDocument.load(src, { updateMetadata: false, ignoreEncryption: true });
  return readOutlineFrom(doc, lib);
}

export function readOutlineFrom(doc: PDFDocument, lib: typeof import('pdf-lib')): ReadOutlineItem[] {
  const { PDFName, PDFDict, PDFArray, PDFRef, PDFString, PDFHexString, PDFNumber } = lib;
  const ctx = doc.context;
  const pageIndexOf = new Map<string, number>();
  doc.getPages().forEach((p, i) => pageIndexOf.set(p.ref.toString(), i));
  const text = (o: PDFObject | undefined): string | undefined =>
    o instanceof PDFString || o instanceof PDFHexString ? o.decodeText() : undefined;

  // Named destinations: /Dests (PDF 1.1) and the /Names /Dests name tree.
  const named = (name: string): PDFObject | undefined => {
    const old = ctx.lookupMaybe(doc.catalog.get(PDFName.of('Dests')), PDFDict);
    const hit = old?.get(PDFName.of(name));
    if (hit) return hit;
    const names = ctx.lookupMaybe(doc.catalog.get(PDFName.of('Names')), PDFDict);
    const tree = ctx.lookupMaybe(names?.get(PDFName.of('Dests')), PDFDict);
    const search = (node: PDFDict | undefined, depth: number): PDFObject | undefined => {
      if (!node || depth > 32) return undefined;
      const arr = ctx.lookupMaybe(node.get(PDFName.of('Names')), PDFArray);
      if (arr) for (let i = 0; i + 1 < arr.size(); i += 2) if (text(arr.get(i)) === name) return arr.get(i + 1);
      const kids = ctx.lookupMaybe(node.get(PDFName.of('Kids')), PDFArray);
      if (kids) for (let i = 0; i < kids.size(); i++) { const r = search(ctx.lookupMaybe(kids.get(i), PDFDict), depth + 1); if (r) return r; }
      return undefined;
    };
    return search(tree, 0);
  };
  const resolveDest = (d: PDFObject | undefined): { pageIndex?: number; fit?: OutlineFit } => {
    let v: PDFObject | undefined = d instanceof PDFRef ? ctx.lookup(d) : d;
    if (v instanceof PDFName) v = named(v.decodeText());
    else if (v instanceof PDFString || v instanceof PDFHexString) v = named(v.decodeText());
    if (v instanceof PDFRef) v = ctx.lookup(v);
    if (v instanceof PDFDict) v = v.get(PDFName.of('D'));
    if (v instanceof PDFRef) v = ctx.lookup(v);
    if (!(v instanceof PDFArray) || v.size() < 2) return {};
    const target = v.get(0);
    const pageIndex = target instanceof PDFRef ? pageIndexOf.get(target.toString()) : target instanceof PDFNumber ? target.asNumber() : undefined;
    const k = v.get(1);
    const kind = k instanceof PDFName ? k.decodeText() : '';
    const fit: OutlineFit = kind === 'Fit' || kind === 'FitB' ? 'page' : kind === 'FitH' || kind === 'FitBH' ? 'width' : 'xyz';
    return { pageIndex, fit };
  };

  const seen = new Set<string>();
  const walk = (first: PDFObject | undefined, depth: number): ReadOutlineItem[] => {
    const out: ReadOutlineItem[] = [];
    let cur = first;
    while (cur instanceof PDFRef && !seen.has(cur.toString()) && depth < 64) {
      seen.add(cur.toString());
      const dict = ctx.lookupMaybe(cur, PDFDict);
      if (!dict) break;
      const item: ReadOutlineItem = { title: text(dict.get(PDFName.of('Title'))) ?? '', children: [] };
      const dest = dict.get(PDFName.of('Dest'));
      const action = ctx.lookupMaybe(dict.get(PDFName.of('A')), PDFDict);
      if (dest) Object.assign(item, resolveDest(dest));
      else if (action) {
        const s = action.get(PDFName.of('S'));
        const kind = s instanceof PDFName ? s.decodeText() : '';
        if (kind === 'GoTo') Object.assign(item, resolveDest(action.get(PDFName.of('D'))));
        else if (kind === 'URI') item.uri = text(ctx.lookup(action.get(PDFName.of('URI')))) ?? undefined;
      }
      const count = dict.get(PDFName.of('Count'));
      if (count instanceof PDFNumber) item.count = count.asNumber();
      item.children = walk(dict.get(PDFName.of('First')), depth + 1);
      out.push(item);
      cur = dict.get(PDFName.of('Next'));
    }
    return out;
  };
  const root = ctx.lookupMaybe(doc.catalog.get(PDFName.of('Outlines')), PDFDict);
  return root ? walk(root.get(PDFName.of('First')), 0) : [];
}
