// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * Compress PDF — make a PDF smaller without touching its text or vector art.
 *
 * Pure JS over pdf-lib (MIT); runs on the device (a Web Worker in the app).
 * What it does, in order:
 *  1. Measures where every image XObject is drawn (walks page + form + annotation
 *     appearance content streams, tracking the CTM) → its effective DPI.
 *  2. Downsamples images above the level's target DPI (area-average) and
 *     re-encodes photos as JPEG. Flat graphics (screenshots, charts) stay
 *     LOSSLESS (Flate) so text inside them never gets JPEG ringing. Images we
 *     can't safely decode (CMYK, JPX, JBIG2, masks, /Decode arrays, colour-key
 *     masks, premultiplied /Matte) are left untouched. An image is replaced only
 *     when the new stream is clearly smaller.
 *  3. Re-encodes uncompressed / ASCII / LZW / RunLength streams as Flate.
 *  4. De-duplicates byte-identical streams (fonts, images embedded twice).
 *  5. Drops page thumbnails (and, above "Less", app-private /PieceInfo).
 *  6. Drops unreachable objects; writes with object streams.
 * Text, vector paths, fonts, annotations, forms, links, structure tags and
 * outlines are preserved (only streams' encodings change). The output is
 * re-parsed and its page count checked; if it is not smaller, the original
 * bytes are returned (`improved: false`).
 *
 * NOTE: any rewrite invalidates an existing digital signature — callers should
 * warn when `isSignedPdf()` is true.
 */
import {
  PDFDocument, PDFName, PDFDict, PDFArray, PDFRef, PDFRawStream, PDFStream, PDFNumber, PDFBool,
  decodePDFRawStream, type PDFContext, type PDFObject,
} from 'pdf-lib';
import {
  readJpegInfo, unpredict, downsample, looksPhotographic, toRgba, fromRgba, defaultCodec, type JpegCodec,
} from './compress-pixels.ts';

export type CompressLevel = 'extreme' | 'recommended' | 'less';

export interface LevelSettings { dpi: number; quality: number; stripPieceInfo: boolean }
export const COMPRESS_LEVELS: Record<CompressLevel, LevelSettings> = {
  extreme: { dpi: 72, quality: 0.5, stripPieceInfo: true },
  recommended: { dpi: 144, quality: 0.72, stripPieceInfo: true },
  less: { dpi: 220, quality: 0.85, stripPieceInfo: false },
};

export interface CompressProgress { stage: 'analyse' | 'images' | 'streams' | 'write'; fraction: number }

export interface CompressOptions {
  level?: CompressLevel;
  signal?: AbortSignal;
  onProgress?(p: CompressProgress): void;
  /** Override the JPEG codec (tests). Defaults to OffscreenCanvas, else jpeg-js. */
  codec?: JpegCodec;
}

export interface CompressResult {
  /** The compressed bytes, or the ORIGINAL bytes when `improved` is false. */
  bytes: Uint8Array;
  originalSize: number;
  size: number;
  improved: boolean;
  images: { total: number; optimized: number };
  signed: boolean;
}

export class CompressError extends Error {
  constructor(message: string, readonly code: 'encrypted' | 'unreadable' | 'verify') { super(message); this.name = 'CompressError'; }
}

/** True when the file carries a digital signature (any /ByteRange). */
export function isSignedPdf(bytes: Uint8Array): boolean {
  const pat = [0x2f, 0x42, 0x79, 0x74, 0x65, 0x52, 0x61, 0x6e, 0x67, 0x65]; // "/ByteRange"
  outer: for (let i = 0; i <= bytes.length - pat.length; i++) {
    if (bytes[i] !== 0x2f) continue;
    for (let k = 1; k < pat.length; k++) if (bytes[i + k] !== pat[k]) continue outer;
    return true;
  }
  return false;
}

const N = (s: string) => PDFName.of(s);
const abortError = () => new DOMException('Compression cancelled', 'AbortError');
const tick = () => new Promise<void>((r) => setTimeout(r, 0));

type Mat = [number, number, number, number, number, number];
const IDENT: Mat = [1, 0, 0, 1, 0, 0];
const mul = (m: Mat, n: Mat): Mat => [
  m[0] * n[0] + m[1] * n[2], m[0] * n[1] + m[1] * n[3],
  m[2] * n[0] + m[3] * n[2], m[2] * n[1] + m[3] * n[3],
  m[4] * n[0] + m[5] * n[2] + n[4], m[4] * n[1] + m[5] * n[3] + n[5],
];

function numArray(o: PDFObject | undefined, len: number): number[] | null {
  if (!(o instanceof PDFArray) || o.size() !== len) return null;
  const out: number[] = [];
  for (let i = 0; i < len; i++) {
    const v = o.lookup(i);
    if (!(v instanceof PDFNumber)) return null;
    out.push(v.asNumber());
  }
  return out;
}

function streamBytes(s: PDFStream): Uint8Array | null {
  try {
    if (s instanceof PDFRawStream) return decodePDFRawStream(s).decode();
    return s.getContents();
  } catch { return null; }
}

// ── 1. Where is each image drawn? ────────────────────────────────────────────

interface Placement { w: number; h: number }

const WS = new Set([0, 9, 10, 12, 13, 32]);
const DELIM = new Set([0x28, 0x29, 0x3c, 0x3e, 0x5b, 0x5d, 0x7b, 0x7d, 0x2f, 0x25]);

/**
 * Minimal content-stream walker: tracks q/Q/cm and reports every `Do`.
 * Skips strings, arrays, dicts and inline images. Throws on nothing — a
 * malformed stream just ends the walk.
 */
function walkContent(b: Uint8Array, onDo: (name: string, ctm: Mat) => void, start: Mat) {
  let ctm = start;
  const stack: Mat[] = [];
  const ops: (number | string | null)[] = [];
  let i = 0;
  const n = b.length;
  while (i < n) {
    const c = b[i];
    if (WS.has(c)) { i++; continue; }
    if (c === 0x25) { while (i < n && b[i] !== 10 && b[i] !== 13) i++; continue; }
    if (c === 0x28) { // (string)
      let depth = 0;
      for (; i < n; i++) {
        const x = b[i];
        if (x === 0x5c) { i++; continue; }
        if (x === 0x28) depth++;
        else if (x === 0x29 && --depth === 0) { i++; break; }
      }
      ops.push(null); continue;
    }
    if (c === 0x3c) {
      if (b[i + 1] === 0x3c) { i += 2; ops.push(null); continue; }
      while (i < n && b[i] !== 0x3e) i++;
      i++; ops.push(null); continue;
    }
    if (c === 0x3e) { i += b[i + 1] === 0x3e ? 2 : 1; continue; }
    if (c === 0x5b || c === 0x5d || c === 0x7b || c === 0x7d) { i++; ops.push(null); continue; }
    if (c === 0x2f) {
      let j = i + 1;
      while (j < n && !WS.has(b[j]) && !DELIM.has(b[j])) j++;
      let name = '';
      for (let k = i + 1; k < j; k++) name += String.fromCharCode(b[k]);
      ops.push('/' + name.replace(/#([0-9a-fA-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16))));
      i = j; continue;
    }
    let j = i;
    while (j < n && !WS.has(b[j]) && !DELIM.has(b[j])) j++;
    if (j === i) { i++; continue; }
    let tok = '';
    for (let k = i; k < j; k++) tok += String.fromCharCode(b[k]);
    i = j;
    if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(tok)) { ops.push(Number(tok)); continue; }
    switch (tok) {
      case 'q': stack.push(ctm); if (stack.length > 256) return; break;
      case 'Q': ctm = stack.pop() ?? ctm; break;
      case 'cm': {
        const m = ops.slice(-6);
        if (m.length === 6 && m.every((v) => typeof v === 'number')) ctm = mul(m as Mat, ctm);
        break;
      }
      case 'Do': {
        const nm = ops[ops.length - 1];
        if (typeof nm === 'string' && nm.startsWith('/')) onDo(nm.slice(1), ctm);
        break;
      }
      case 'BI': {
        // Inline image: skip to "ID", then past the binary data to a delimited "EI".
        while (i < n && !(b[i] === 0x49 && b[i + 1] === 0x44 && WS.has(b[i - 1]) && (i + 2 >= n || WS.has(b[i + 2])))) i++;
        i += 3;
        while (i < n && !(b[i] === 0x45 && b[i + 1] === 0x49 && WS.has(b[i - 1]) && (i + 2 >= n || WS.has(b[i + 2]) || DELIM.has(b[i + 2])))) i++;
        i += 2;
        break;
      }
    }
    ops.length = 0;
  }
}

function inheritedResources(node: PDFDict): PDFDict | undefined {
  let cur: PDFDict | undefined = node;
  for (let d = 0; cur && d < 64; d++) {
    const r = cur.lookup(N('Resources'));
    if (r instanceof PDFDict) return r;
    const p: PDFObject | undefined = cur.lookup(N('Parent'));
    cur = p instanceof PDFDict ? p : undefined;
  }
  return undefined;
}

function measurePlacements(doc: PDFDocument): { placements: Map<PDFRef, Placement>; incomplete: boolean } {
  const placements = new Map<PDFRef, Placement>();
  let incomplete = false;
  const ctx = doc.context;

  const record = (ref: PDFRef, ctm: Mat, unit: number) => {
    const w = Math.hypot(ctm[0], ctm[1]) * unit;
    const h = Math.hypot(ctm[2], ctm[3]) * unit;
    const prev = placements.get(ref);
    placements.set(ref, { w: Math.max(prev?.w ?? 0, w), h: Math.max(prev?.h ?? 0, h) });
  };

  const walk = (content: Uint8Array, res: PDFDict | undefined, ctm: Mat, unit: number, depth: number, seen: Set<PDFRef>) => {
    const xobjs = res?.lookup(N('XObject'));
    walkContent(content, (name, at) => {
      const ref = xobjs instanceof PDFDict ? xobjs.get(N(name)) : undefined;
      if (!(ref instanceof PDFRef)) return;
      const obj = ctx.lookup(ref);
      if (!(obj instanceof PDFStream)) return;
      const sub = obj.dict.lookup(N('Subtype'));
      if (sub === N('Image')) record(ref, at, unit);
      else if (sub === N('Form')) {
        if (depth > 12 || seen.has(ref)) { if (depth > 12) incomplete = true; return; }
        const m = numArray(obj.dict.lookup(N('Matrix')), 6) as Mat | null;
        const fres = obj.dict.lookup(N('Resources'));
        const bytes = streamBytes(obj);
        if (!bytes) { incomplete = true; return; }
        const next = new Set(seen); next.add(ref);
        walk(bytes, fres instanceof PDFDict ? fres : res, mul(m ?? IDENT, at), unit, depth + 1, next);
      }
    }, ctm);
  };

  for (const page of doc.getPages()) {
    const node = page.node;
    const uu = node.lookup(N('UserUnit'));
    const unit = uu instanceof PDFNumber ? uu.asNumber() : 1;
    const res = inheritedResources(node);
    const contents = node.lookup(N('Contents'));
    const parts: PDFStream[] = [];
    if (contents instanceof PDFStream) parts.push(contents);
    else if (contents instanceof PDFArray) for (let i = 0; i < contents.size(); i++) { const s = contents.lookup(i); if (s instanceof PDFStream) parts.push(s); }
    const chunks = parts.map(streamBytes);
    if (chunks.some((c) => !c)) incomplete = true;
    const joined = concat(chunks.filter((c): c is Uint8Array => !!c), 10);
    walk(joined, res, IDENT, unit, 0, new Set());

    // Annotation appearances (stamps, signatures, widgets) — scaled BBox → Rect.
    const annots = node.lookup(N('Annots'));
    if (annots instanceof PDFArray) {
      for (let i = 0; i < annots.size(); i++) {
        const a = annots.lookup(i);
        if (!(a instanceof PDFDict)) continue;
        const rect = numArray(a.lookup(N('Rect')), 4);
        const ap = a.lookup(N('AP'));
        if (!rect || !(ap instanceof PDFDict)) continue;
        const nAp = ap.lookup(N('N'));
        const streams: PDFStream[] = [];
        if (nAp instanceof PDFStream) streams.push(nAp);
        else if (nAp instanceof PDFDict) for (const [, v] of nAp.entries()) { const s = v instanceof PDFRef ? ctx.lookup(v) : v; if (s instanceof PDFStream) streams.push(s); }
        for (const s of streams) {
          const bbox = numArray(s.dict.lookup(N('BBox')), 4);
          const bytes = streamBytes(s);
          if (!bbox || !bytes) { incomplete = true; continue; }
          const bw = Math.abs(bbox[2] - bbox[0]) || 1, bh = Math.abs(bbox[3] - bbox[1]) || 1;
          const rw = Math.abs(rect[2] - rect[0]), rh = Math.abs(rect[3] - rect[1]);
          const m = numArray(s.dict.lookup(N('Matrix')), 6) as Mat | null;
          const fres = s.dict.lookup(N('Resources'));
          walk(bytes, fres instanceof PDFDict ? fres : undefined, mul(m ?? IDENT, [rw / bw, 0, 0, rh / bh, 0, 0]), unit, 1, new Set());
        }
      }
    }
  }
  return { placements, incomplete };
}

function concat(parts: Uint8Array[], sep: number): Uint8Array {
  const total = parts.reduce((s, p) => s + p.length + 1, 0);
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; out[o++] = sep; }
  return out;
}

// ── 2. Images ────────────────────────────────────────────────────────────────

function filterNames(dict: PDFDict): string[] | null {
  const f = dict.lookup(N('Filter'));
  if (!f) return [];
  if (f instanceof PDFName) return [f.decodeText()];
  if (f instanceof PDFArray) {
    const out: string[] = [];
    for (let i = 0; i < f.size(); i++) { const x = f.lookup(i); if (!(x instanceof PDFName)) return null; out.push(x.decodeText()); }
    return out;
  }
  return null;
}

/** Colour channels for the spaces we can round-trip (1 or 3), else null. */
function channelsOf(cs: PDFObject | undefined): number | null {
  if (cs === N('DeviceRGB') || cs === N('CalRGB')) return 3;
  if (cs === N('DeviceGray') || cs === N('CalGray')) return 1;
  if (cs instanceof PDFArray && cs.size() >= 1) {
    const kind = cs.lookup(0);
    if (kind === N('CalRGB')) return 3;
    if (kind === N('CalGray')) return 1;
    if (kind === N('ICCBased')) {
      const s = cs.lookup(1);
      const n = s instanceof PDFStream ? s.dict.lookup(N('N')) : undefined;
      const v = n instanceof PDFNumber ? n.asNumber() : 0;
      return v === 1 || v === 3 ? v : null;
    }
  }
  return null;
}

function predictorOf(dict: PDFDict): number {
  let p = dict.lookup(N('DecodeParms'));
  if (p instanceof PDFArray) p = p.size() === 1 ? p.lookup(0) : undefined;
  if (p instanceof PDFDict) {
    const v = p.lookup(N('Predictor'));
    return v instanceof PDFNumber ? v.asNumber() : 1;
  }
  return 1;
}

function intOf(d: PDFDict, key: string): number {
  const v = d.lookup(N(key));
  return v instanceof PDFNumber ? v.asNumber() : 0;
}

/** Decode an eligible image to interleaved 8-bit samples, or null to leave it alone. */
async function decodeImage(s: PDFRawStream, codec: JpegCodec): Promise<{ px: Uint8Array; w: number; h: number; ch: number; jpeg: boolean } | null> {
  const d = s.dict;
  if (d.lookup(N('ImageMask')) === PDFBool.True) return null;
  if (intOf(d, 'BitsPerComponent') !== 8) return null;
  if (d.lookup(N('Decode'))) return null;
  if (d.lookup(N('Mask')) instanceof PDFArray) return null; // colour-key mask needs exact colours
  const w = intOf(d, 'Width'), h = intOf(d, 'Height');
  if (w < 1 || h < 1 || w * h > 100e6) return null;
  const ch = channelsOf(d.lookup(N('ColorSpace')));
  if (!ch) return null;
  const filters = filterNames(d);
  if (!filters) return null;
  if (filters[filters.length - 1] === 'DCTDecode') {
    // Plain JPEG, or a JPEG wrapped in lossless filters (e.g. [/FlateDecode /DCTDecode]).
    const outer = filters.slice(0, -1);
    if (!outer.every((f) => LOSSLESS.includes(f))) return null;
    let jpeg = s.contents;
    if (outer.length) {
      const parms = d.lookup(N('DecodeParms'));
      if (parms instanceof PDFArray) { for (let i = 0; i < outer.length; i++) if (parms.lookup(i) instanceof PDFDict) return null; }
      else if (parms) return null;
      try { jpeg = decodePDFRawStream({ dict: s.dict.context.obj({ Filter: outer }), contents: s.contents } as PDFRawStream).decode(); } catch { return null; }
    }
    const info = readJpegInfo(jpeg);
    if (!info || info.components !== ch || info.width !== w || info.height !== h) return null;
    const r = await codec.decode(jpeg);
    if (r.width !== w || r.height !== h) return null;
    return { px: fromRgba(r.rgba, ch), w, h, ch, jpeg: true };
  }
  if (!filters.every((f) => ['FlateDecode', 'LZWDecode', 'ASCII85Decode', 'ASCIIHexDecode', 'RunLengthDecode'].includes(f))) return null;
  if (filters.length > 1 && d.lookup(N('DecodeParms'))) return null;
  const raw = streamBytes(s);
  if (!raw) return null;
  const px = unpredict(raw, predictorOf(d), ch, w, h);
  if (!px || px.length < w * h * ch) return null;
  return { px: px.length === w * h * ch ? px : px.subarray(0, w * h * ch), w, h, ch, jpeg: false };
}

function replaceStream(ctx: PDFContext, ref: PDFRef, old: PDFRawStream, contents: Uint8Array, filter: 'DCTDecode' | 'FlateDecode', set: Record<string, PDFObject>) {
  const dict = old.dict.clone(ctx);
  dict.delete(N('DecodeParms'));
  dict.delete(N('Length'));
  dict.set(N('Filter'), N(filter));
  for (const [k, v] of Object.entries(set)) dict.set(N(k), v);
  ctx.assign(ref, PDFRawStream.of(dict, contents));
}

// ── 3–6. Streams, duplicates, cleanup ────────────────────────────────────────

const LOSSLESS = ['FlateDecode', 'LZWDecode', 'ASCII85Decode', 'ASCIIHexDecode', 'RunLengthDecode'];

function recompressStreams(ctx: PDFContext): void {
  for (const [ref, obj] of ctx.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFRawStream)) continue;
    const d = obj.dict;
    if (d.lookup(N('Type')) === N('Metadata')) continue; // keep XMP readable as plain XML
    const filters = filterNames(d);
    if (!filters) continue;
    const needs = filters.length === 0 ? obj.contents.length > 64 : filters.some((f) => f !== 'FlateDecode') && filters.every((f) => LOSSLESS.includes(f)) && !d.lookup(N('DecodeParms'));
    if (!needs) continue;
    const raw = filters.length === 0 ? obj.contents : streamBytes(obj);
    if (!raw) continue;
    const fl = ctx.flateStream(raw);
    if (fl.contents.length >= obj.contents.length) continue;
    replaceStream(ctx, ref, obj, fl.contents, 'FlateDecode', {});
  }
}

function fnv(b: Uint8Array, h = 0x811c9dc5): number {
  for (let i = 0; i < b.length; i++) { h ^= b[i]; h = Math.imul(h, 0x01000193); }
  return h >>> 0;
}
const sameBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((v, i) => v === b[i]);

/** Map every ref through `remap`, everywhere (dicts, arrays, stream dicts, trailer). */
function rewriteRefs(ctx: PDFContext, remap: Map<PDFRef, PDFRef>) {
  const fix = (o: PDFObject | undefined, seen: Set<PDFObject>): void => {
    if (!o || seen.has(o)) return;
    seen.add(o);
    if (o instanceof PDFDict) {
      for (const [k, v] of o.entries()) {
        if (v instanceof PDFRef) { const t = remap.get(v); if (t) o.set(k, t); }
        else fix(v, seen);
      }
    } else if (o instanceof PDFArray) {
      for (let i = 0; i < o.size(); i++) {
        const v = o.get(i);
        if (v instanceof PDFRef) { const t = remap.get(v); if (t) o.set(i, t); }
        else fix(v, seen);
      }
    } else if (o instanceof PDFStream) fix(o.dict, seen);
  };
  const seen = new Set<PDFObject>();
  for (const [, obj] of ctx.enumerateIndirectObjects()) fix(obj, seen);
}

function dedupeStreams(ctx: PDFContext): number {
  let removed = 0;
  for (let pass = 0; pass < 3; pass++) {
    const groups = new Map<string, { ref: PDFRef; s: PDFRawStream; dictKey: string }[]>();
    for (const [ref, obj] of ctx.enumerateIndirectObjects()) {
      if (!(obj instanceof PDFRawStream) || obj.contents.length < 64) continue;
      const dict = obj.dict.clone(ctx);
      dict.delete(N('Length'));
      const dictKey = dict.toString();
      const key = `${obj.contents.length}:${fnv(obj.contents)}:${fnv(new TextEncoder().encode(dictKey))}`;
      const g = groups.get(key) ?? [];
      g.push({ ref, s: obj, dictKey });
      groups.set(key, g);
    }
    const remap = new Map<PDFRef, PDFRef>();
    for (const g of groups.values()) {
      if (g.length < 2) continue;
      const keep = g[0];
      for (const o of g.slice(1)) if (o.dictKey === keep.dictKey && sameBytes(o.s.contents, keep.s.contents)) remap.set(o.ref, keep.ref);
    }
    if (!remap.size) break;
    rewriteRefs(ctx, remap);
    for (const r of remap.keys()) ctx.delete(r);
    removed += remap.size;
  }
  return removed;
}

function collectGarbage(ctx: PDFContext) {
  const live = new Set<PDFRef>();
  const visit = (o: PDFObject | undefined) => {
    const stack: (PDFObject | undefined)[] = [o];
    while (stack.length) {
      const x = stack.pop();
      if (!x) continue;
      if (x instanceof PDFRef) { if (live.has(x)) continue; live.add(x); stack.push(ctx.lookup(x)); }
      else if (x instanceof PDFDict) for (const [, v] of x.entries()) stack.push(v);
      else if (x instanceof PDFArray) for (let i = 0; i < x.size(); i++) stack.push(x.get(i));
      else if (x instanceof PDFStream) stack.push(x.dict);
    }
  };
  const t = ctx.trailerInfo;
  visit(t.Root as PDFObject | undefined);
  visit(t.Info as PDFObject | undefined);
  visit(t.Encrypt as PDFObject | undefined);
  if (!live.size) return;
  for (const [ref] of ctx.enumerateIndirectObjects()) if (!live.has(ref)) ctx.delete(ref);
}

// ── Entry point ──────────────────────────────────────────────────────────────

export async function compressPdf(input: Uint8Array, opts: CompressOptions = {}): Promise<CompressResult> {
  const level = COMPRESS_LEVELS[opts.level ?? 'recommended'];
  const codec = opts.codec ?? defaultCodec();
  const signal = opts.signal;
  const progress = (stage: CompressProgress['stage'], fraction: number) => opts.onProgress?.({ stage, fraction: Math.max(0, Math.min(1, fraction)) });
  const check = () => { if (signal?.aborted) throw abortError(); };
  const signed = isSignedPdf(input);

  progress('analyse', 0);
  let doc: PDFDocument;
  try {
    doc = await PDFDocument.load(input, { updateMetadata: false, throwOnInvalidObject: false, ignoreEncryption: true });
    if (doc.getPageCount() < 1) throw new Error('no pages');
  } catch {
    throw new CompressError('This PDF couldn’t be read for compression. It may be damaged.', 'unreadable');
  }
  // pdf-lib can't decrypt; rewriting encrypted streams would corrupt them.
  if (doc.isEncrypted) throw new CompressError('This PDF is password-protected or permission-restricted, so it can’t be compressed here. Remove the protection first.', 'encrypted');
  check();
  const ctx = doc.context;
  const pageCount = doc.getPageCount();
  const { placements, incomplete } = measurePlacements(doc);
  progress('analyse', 0.08);

  // Largest page side: the conservative display size for images we never saw drawn.
  let pageMax = 0;
  for (const p of doc.getPages()) { const { width, height } = p.getSize(); pageMax = Math.max(pageMax, width, height); }
  pageMax ||= 842;

  // Images, and which streams are masks of other images.
  const images: [PDFRef, PDFRawStream][] = [];
  const maskUse = new Map<PDFRef, number>();
  for (const [ref, obj] of ctx.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFRawStream) || obj.dict.lookup(N('Subtype')) !== N('Image')) continue;
    images.push([ref, obj]);
    for (const k of ['SMask', 'Mask']) {
      const m = obj.dict.get(N(k));
      if (m instanceof PDFRef) maskUse.set(m, (maskUse.get(m) ?? 0) + 1);
    }
  }
  const candidates = images.filter(([ref]) => !maskUse.has(ref));
  let optimized = 0;

  for (let idx = 0; idx < candidates.length; idx++) {
    check();
    progress('images', idx / Math.max(1, candidates.length));
    await tick();
    const [ref, s] = candidates[idx];
    try {
      if (s.contents.length < 4096) continue;
      const smaskRef = s.dict.get(N('SMask'));
      const smask = smaskRef instanceof PDFRef ? ctx.lookup(smaskRef) : undefined;
      if (smask instanceof PDFStream && smask.dict.lookup(N('Matte'))) continue; // premultiplied: dims must match
      const img = await decodeImage(s, codec);
      if (!img) continue;
      const { w, h, ch } = img;

      // Effective size on the page → target pixel dims for this level's DPI.
      // Never seen drawn (patterns, Type3 glyphs…) or a stream we couldn't walk:
      // assume it may fill the largest page — conservative, so it's never under-sized.
      const k = pageMax / Math.max(w, h);
      const fit = { w: w * k, h: h * k };
      const seen = placements.get(ref);
      const at = !seen ? fit : incomplete ? { w: Math.max(seen.w, fit.w), h: Math.max(seen.h, fit.h) } : seen;
      const needW = (at.w / 72) * level.dpi, needH = (at.h / 72) * level.dpi;
      const scale = Math.min(1, Math.max(needW / w, needH / h));
      const resize = scale < 0.8;
      const nw = resize ? Math.max(1, Math.round(w * scale)) : w;
      const nh = resize ? Math.max(1, Math.round(h * scale)) : h;
      const px = resize ? downsample(img.px, w, h, ch, nw, nh) : img.px;

      const photo = img.jpeg || looksPhotographic(px, ch);
      let out: Uint8Array | null = null;
      let filter: 'DCTDecode' | 'FlateDecode' = 'DCTDecode';
      if (photo) out = await codec.encode(toRgba(px, ch, nw, nh), nw, nh, level.quality);
      else if (resize) { out = ctx.flateStream(px).contents; filter = 'FlateDecode'; }
      if (!out) continue;
      if (out.length >= s.contents.length * (resize ? 0.97 : 0.9)) continue;

      const cs = filter === 'DCTDecode' && ch === 1 ? N('DeviceRGB') : (s.dict.get(N('ColorSpace')) as PDFObject);
      replaceStream(ctx, ref, s, out, filter, {
        Width: PDFNumber.of(nw), Height: PDFNumber.of(nh), BitsPerComponent: PDFNumber.of(8), ColorSpace: cs,
      });
      optimized++;

      // Resize the soft mask with its image (when it's ours alone and losslessly decodable).
      if (resize && smaskRef instanceof PDFRef && smask instanceof PDFRawStream && maskUse.get(smaskRef) === 1
        && intOf(smask.dict, 'Width') === w && intOf(smask.dict, 'Height') === h && intOf(smask.dict, 'BitsPerComponent') === 8) {
        const mf = filterNames(smask.dict);
        if (mf && mf.every((f) => LOSSLESS.includes(f)) && !(mf.length > 1 && smask.dict.lookup(N('DecodeParms')))) {
          const raw = streamBytes(smask);
          const mpx = raw && unpredict(raw, predictorOf(smask.dict), 1, w, h);
          if (mpx && mpx.length >= w * h) {
            const small = downsample(mpx.subarray(0, w * h), w, h, 1, nw, nh);
            replaceStream(ctx, smaskRef, smask, ctx.flateStream(small).contents, 'FlateDecode', { Width: PDFNumber.of(nw), Height: PDFNumber.of(nh) });
          }
        }
      }
    } catch (e) {
      if ((e as Error)?.name === 'AbortError') throw e;
      // Any single image we can't process is simply left as it was.
    }
  }
  check();
  progress('streams', 0.9);
  await tick();

  recompressStreams(ctx);
  dedupeStreams(ctx);
  for (const p of doc.getPages()) {
    p.node.delete(N('Thumb'));
    if (level.stripPieceInfo) p.node.delete(N('PieceInfo'));
  }
  if (level.stripPieceInfo) doc.catalog.delete(N('PieceInfo'));
  collectGarbage(ctx);
  check();
  progress('write', 0.94);
  await tick();

  const out = await doc.save({ useObjectStreams: true, addDefaultPage: false, updateFieldAppearances: false, objectsPerTick: 200 });
  check();

  // Safety net: the result must re-open with the same page count.
  try {
    const again = await PDFDocument.load(out, { updateMetadata: false });
    if (again.getPageCount() !== pageCount) throw new Error('page count');
  } catch {
    throw new CompressError('Compression produced a file that didn’t verify, so your original was kept.', 'verify');
  }
  progress('write', 1);

  const improved = out.length < input.length;
  return {
    bytes: improved ? out : input,
    originalSize: input.length,
    size: improved ? out.length : input.length,
    improved,
    images: { total: candidates.length, optimized },
    signed,
  };
}

// ── Worker runner (the app path) ─────────────────────────────────────────────

/**
 * Run `compressPdf` in a Web Worker so the editor stays responsive. Cancel via
 * `signal` terminates the worker immediately. Falls back to the calling thread
 * if workers are unavailable.
 */
export function compressPdfInWorker(input: Uint8Array, opts: Omit<CompressOptions, 'codec'> = {}): Promise<CompressResult> {
  if (typeof Worker === 'undefined') return compressPdf(input, opts);
  return new Promise<CompressResult>((resolve, reject) => {
    let worker: Worker;
    try {
      worker = new Worker(new URL('./compress.worker.ts', import.meta.url), { type: 'module' });
    } catch {
      compressPdf(input, opts).then(resolve, reject);
      return;
    }
    let started = false;
    const onAbort = () => { worker.terminate(); reject(abortError()); };
    if (opts.signal?.aborted) { onAbort(); return; }
    opts.signal?.addEventListener('abort', onAbort, { once: true });
    const done = () => { opts.signal?.removeEventListener('abort', onAbort); worker.terminate(); };
    worker.onmessage = (e: MessageEvent) => {
      const m = e.data;
      started = true;
      if (m.type === 'progress') opts.onProgress?.(m.progress);
      else if (m.type === 'result') { done(); resolve(m.result); }
      else if (m.type === 'error') { done(); reject(m.code ? new CompressError(m.message, m.code) : new Error(m.message)); }
    };
    worker.onerror = (ev) => {
      ev.preventDefault?.();
      done();
      // A worker that failed to even start (CSP, old webview): run here instead.
      if (!started) compressPdf(input, opts).then(resolve, reject);
      else reject(new Error('Compression stopped unexpectedly.'));
    };
    const copy = input.slice();
    worker.postMessage({ bytes: copy, level: opts.level ?? 'recommended' }, [copy.buffer]);
  });
}
