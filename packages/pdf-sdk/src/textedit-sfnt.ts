// Copyright (c) 2026 Casual Office. SPDX-License-Identifier: Apache-2.0
/**
 * Minimal sfnt (TrueType / OpenType) table surgery for the Edit-text tool —
 * pure, no DOM / PDFium (unit-tested in tools/render-parity/verify-textedit-sfnt.test.ts).
 *
 * Two jobs:
 *  1. A PDF's embedded font program is usually a SUBSET with no usable Unicode
 *     `cmap` (and often no `name` / `OS/2` / `post`): the PDF maps codes to
 *     glyphs itself. A browser can't load that as a FontFace. `withUnicodeCmap`
 *     adds a Unicode cmap (code point → glyph id, recovered by the caller) and
 *     the tables a browser's sanitizer requires, so the inline editor shows the
 *     document's REAL face.
 *  2. Our subsetter (fontkit) writes glyph data but no `cmap` / `name`; PDFium's
 *     FPDFText_LoadFont needs both (it builds the PDF font's widths, ToUnicode
 *     and BaseFont from them). The same function completes those subsets.
 */

const TAG = (s: string) => (s.charCodeAt(0) << 24) | (s.charCodeAt(1) << 16) | (s.charCodeAt(2) << 8) | s.charCodeAt(3);
const tagStr = (n: number) => String.fromCharCode((n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255);

export interface Sfnt {
  /** 0x00010000 (TrueType outlines) or 'OTTO' (CFF outlines). */
  flavor: number;
  tables: Map<string, Uint8Array>;
}

/** Parse an sfnt's table directory (TrueType / OpenType; not collections / WOFF). */
export function readSfnt(bytes: Uint8Array): Sfnt | null {
  if (bytes.length < 12) return null;
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const flavor = v.getUint32(0);
  if (flavor !== 0x00010000 && flavor !== TAG('OTTO') && flavor !== TAG('true')) return null;
  const n = v.getUint16(4);
  if (12 + n * 16 > bytes.length) return null;
  const tables = new Map<string, Uint8Array>();
  for (let i = 0; i < n; i++) {
    const r = 12 + i * 16;
    const tag = tagStr(v.getUint32(r));
    const off = v.getUint32(r + 8);
    const len = v.getUint32(r + 12);
    if (off + len > bytes.length) return null;
    tables.set(tag, bytes.subarray(off, off + len));
  }
  return { flavor: flavor === TAG('true') ? 0x00010000 : flavor, tables };
}

function checksum(b: Uint8Array): number {
  let sum = 0;
  const padded = b.length % 4 ? b.length + (4 - (b.length % 4)) : b.length;
  for (let i = 0; i < padded; i += 4) {
    const w = ((b[i] ?? 0) << 24) | ((b[i + 1] ?? 0) << 16) | ((b[i + 2] ?? 0) << 8) | (b[i + 3] ?? 0);
    sum = (sum + (w >>> 0)) >>> 0;
  }
  return sum;
}

/** Serialize tables into an sfnt (sorted directory, 4-byte padding, checksums). */
export function writeSfnt(font: Sfnt): Uint8Array {
  const tags = [...font.tables.keys()].sort();
  const n = tags.length;
  let es = 0;
  while (1 << (es + 1) <= n) es++;
  const searchRange = (1 << es) * 16;
  let size = 12 + n * 16;
  const offsets: number[] = [];
  for (const t of tags) {
    offsets.push(size);
    size += (font.tables.get(t)!.length + 3) & ~3;
  }
  const out = new Uint8Array(size);
  const v = new DataView(out.buffer);
  v.setUint32(0, font.flavor);
  v.setUint16(4, n);
  v.setUint16(6, searchRange);
  v.setUint16(8, es);
  v.setUint16(10, n * 16 - searchRange);
  let headOff = -1;
  tags.forEach((t, i) => {
    let data = font.tables.get(t)!;
    if (t === 'head' && data.length >= 12) {
      data = new Uint8Array(data); // a copy (Buffer#slice would be a view)
      new DataView(data.buffer, data.byteOffset, data.byteLength).setUint32(8, 0); // checkSumAdjustment, set below
      headOff = offsets[i];
    }
    out.set(data, offsets[i]);
    const r = 12 + i * 16;
    v.setUint32(r, TAG(t));
    v.setUint32(r + 4, checksum(data));
    v.setUint32(r + 8, offsets[i]);
    v.setUint32(r + 12, data.length);
  });
  if (headOff >= 0) v.setUint32(headOff + 8, (0xb1b0afba - checksum(out)) >>> 0);
  return out;
}

/** A `cmap` with a (3,1) format-4 subtable (BMP) and a (3,10) format-12 one. */
export function cmapTable(map: Map<number, number>): Uint8Array {
  const entries = [...map.entries()].filter(([cp, g]) => cp >= 0 && g > 0).sort((a, b) => a[0] - b[0]);
  // Runs of consecutive code points with consecutive glyph ids.
  const runs: { start: number; end: number; gid: number }[] = [];
  for (const [cp, g] of entries) {
    const last = runs[runs.length - 1];
    if (last && cp === last.end + 1 && g === last.gid + (cp - last.start)) last.end = cp;
    else runs.push({ start: cp, end: cp, gid: g });
  }
  // Format 4 (BMP only; idDelta segments).
  const bmp = runs.filter((r) => r.start <= 0xfffe).map((r) => ({ ...r, end: Math.min(r.end, 0xfffe) }));
  const segs = [...bmp, { start: 0xffff, end: 0xffff, gid: 1 }];
  const segX2 = segs.length * 2;
  const f4len = 16 + segs.length * 8;
  const f4 = new DataView(new ArrayBuffer(f4len));
  let es = 0;
  while (1 << (es + 1) <= segs.length) es++;
  f4.setUint16(0, 4);
  f4.setUint16(2, f4len);
  f4.setUint16(4, 0);
  f4.setUint16(6, segX2);
  f4.setUint16(8, (1 << es) * 2);
  f4.setUint16(10, es);
  f4.setUint16(12, segX2 - (1 << es) * 2);
  segs.forEach((s, i) => {
    f4.setUint16(14 + i * 2, s.end);
    f4.setUint16(16 + segX2 + i * 2, s.start);
    f4.setUint16(16 + segX2 * 2 + i * 2, s.start === 0xffff ? 1 : (s.gid - s.start) & 0xffff);
    f4.setUint16(16 + segX2 * 3 + i * 2, 0);
  });
  // Format 12 (all planes).
  const f12len = 16 + runs.length * 12;
  const f12 = new DataView(new ArrayBuffer(f12len));
  f12.setUint16(0, 12);
  f12.setUint32(4, f12len);
  f12.setUint32(12, runs.length);
  runs.forEach((r, i) => {
    f12.setUint32(16 + i * 12, r.start);
    f12.setUint32(20 + i * 12, r.end);
    f12.setUint32(24 + i * 12, r.gid);
  });
  const out = new Uint8Array(4 + 16 + f4len + f12len);
  const v = new DataView(out.buffer);
  v.setUint16(2, 2);
  v.setUint16(4, 3);
  v.setUint16(6, 1);
  v.setUint32(8, 20);
  v.setUint16(12, 3);
  v.setUint16(14, 10);
  v.setUint32(16, 20 + f4len);
  out.set(new Uint8Array(f4.buffer), 20);
  out.set(new Uint8Array(f12.buffer), 20 + f4len);
  return out;
}

/** A Windows-platform `name` table (family, subfamily, unique, full, PostScript). */
export function nameTable(family: string, postscript: string, subfamily = 'Regular'): Uint8Array {
  const recs: [number, string][] = [[1, family], [2, subfamily], [3, postscript], [4, `${family} ${subfamily}`], [6, postscript.replace(/[^\x21-\x7e]|[[\](){}<>/%]/g, '')]];
  const strs = recs.map(([, s]) => {
    const b = new Uint8Array(s.length * 2);
    for (let i = 0; i < s.length; i++) { b[i * 2] = s.charCodeAt(i) >> 8; b[i * 2 + 1] = s.charCodeAt(i) & 255; }
    return b;
  });
  const hdr = 6 + recs.length * 12;
  const out = new Uint8Array(hdr + strs.reduce((n, b) => n + b.length, 0));
  const v = new DataView(out.buffer);
  v.setUint16(2, recs.length);
  v.setUint16(4, hdr);
  let off = 0;
  recs.forEach(([id], i) => {
    const r = 6 + i * 12;
    v.setUint16(r, 3);
    v.setUint16(r + 2, 1);
    v.setUint16(r + 4, 0x409);
    v.setUint16(r + 6, id);
    v.setUint16(r + 8, strs[i].length);
    v.setUint16(r + 10, off);
    out.set(strs[i], hdr + off);
    off += strs[i].length;
  });
  return out;
}

/** `post` version 3 (no glyph names). */
function postTable(italicAngle = 0): Uint8Array {
  const v = new DataView(new ArrayBuffer(32));
  v.setUint32(0, 0x00030000);
  v.setInt32(4, Math.round(italicAngle * 65536));
  v.setInt16(8, -100);
  v.setInt16(10, 50);
  return new Uint8Array(v.buffer);
}

/** `OS/2` version 4 from the font's own vertical metrics. */
function os2Table(asc: number, desc: number, gap: number, weight: number, italic: boolean, firstCp: number, lastCp: number): Uint8Array {
  const v = new DataView(new ArrayBuffer(96));
  v.setUint16(0, 4);
  v.setInt16(2, 500);
  v.setUint16(4, Math.max(100, Math.min(900, weight)));
  v.setUint16(6, 5);
  v.setUint16(8, 0); // fsType: installable
  v.setUint32(42, 1); // ulUnicodeRange1: Basic Latin
  v.setUint8(58, 0x43); v.setUint8(59, 0x50); v.setUint8(60, 0x44); v.setUint8(61, 0x46); // 'CPDF'
  v.setUint16(62, italic ? 0x01 : weight >= 600 ? 0x20 : 0x40);
  v.setUint16(64, Math.min(firstCp, 0xffff));
  v.setUint16(66, Math.min(lastCp, 0xffff));
  v.setInt16(68, asc);
  v.setInt16(70, desc);
  v.setInt16(72, gap);
  v.setUint16(74, Math.max(0, asc));
  v.setUint16(76, Math.max(0, -desc));
  v.setUint32(78, 1);
  return new Uint8Array(v.buffer);
}

export interface WebFontNames {
  family: string;
  postscript: string;
  weight?: number;
  italic?: boolean;
}

/**
 * Complete a font program for loading: replace its `cmap` with a Unicode one
 * built from `map` (code point → glyph id) and add `name` / `OS/2` / `post`
 * when missing. Returns null when the program isn't an sfnt or lacks the
 * metric tables a font needs (bare CFF, Type 1 …).
 */
export function withUnicodeCmap(program: Uint8Array, map: Map<number, number>, names: WebFontNames, opts: { replaceName?: boolean } = {}): Uint8Array | null {
  const f = readSfnt(program);
  if (!f) return null;
  for (const t of ['head', 'hhea', 'hmtx', 'maxp']) if (!f.tables.has(t)) return null;
  if (!f.tables.has('glyf') && !f.tables.has('CFF ') && !f.tables.has('CFF2')) return null;
  if (f.tables.has('glyf') && !f.tables.has('loca')) return null;
  const tables = new Map(f.tables);
  tables.set('cmap', cmapTable(map));
  if (opts.replaceName || !tables.has('name')) tables.set('name', nameTable(names.family, names.postscript, names.italic ? (names.weight && names.weight >= 600 ? 'Bold Italic' : 'Italic') : names.weight && names.weight >= 600 ? 'Bold' : 'Regular'));
  const hhea = new DataView(tables.get('hhea')!.buffer, tables.get('hhea')!.byteOffset, 36);
  if (!tables.has('OS/2')) {
    const cps = [...map.keys()];
    tables.set('OS/2', os2Table(hhea.getInt16(4), hhea.getInt16(6), hhea.getInt16(8), names.weight ?? 400, !!names.italic, cps.length ? Math.min(...cps) : 0x20, cps.length ? Math.max(...cps) : 0x7e));
  }
  if (!tables.has('post') || f.flavor === 0x00010000) tables.set('post', postTable(names.italic ? -12 : 0)); // v3: old glyph names would be wrong for a subset
  // Hinting / variation / layout tables reference glyph ids or need tables we
  // drop; outlines + metrics are all a subset needs.
  for (const t of ['GSUB', 'GPOS', 'GDEF', 'kern', 'fvar', 'gvar', 'avar', 'HVAR', 'MVAR', 'STAT', 'DSIG', 'hdmx', 'LTSH', 'VDMX']) tables.delete(t);
  return writeSfnt({ flavor: f.flavor, tables });
}

// ── CFF synthesis ────────────────────────────────────────────────────────────
// Bare CFF (FontFile3 /Type1C, CIDFontType0C) and Type 1 (FontFile) programs
// can't be loaded by a browser, and a Type 1 program isn't CFF at all. Their
// OUTLINES are known though (PDFium decodes every program type —
// FPDFFont_GetGlyphPath), so the face is rebuilt as an OpenType-CFF font: each
// character's outline becomes a Type 2 charstring (unhinted), wrapped with the
// cmap / head / hhea / hmtx / maxp / name / OS/2 / post a browser requires.

/** One glyph outline in font units (1000 / em), y up. */
export interface OutlineGlyph {
  /** Unicode code point drawn by this glyph. */
  cp: number;
  /** Advance width, font units. */
  advance: number;
  /** Path commands: M x y | L x y | C x1 y1 x2 y2 x y (contours close implicitly). */
  path: (['M', number, number] | ['L', number, number] | ['C', number, number, number, number, number, number])[];
}

function cffNum(v: number): number[] {
  v = Math.round(v);
  if (v >= -107 && v <= 107) return [v + 139];
  if (v >= 108 && v <= 1131) { v -= 108; return [(v >> 8) + 247, v & 255]; }
  if (v >= -1131 && v <= -108) { v = -v - 108; return [(v >> 8) + 251, v & 255]; }
  return [28, (v >> 8) & 255, v & 255]; // shortint (|v| < 32768)
}
const dictInt32 = (v: number) => [29, (v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255];

function cffIndex(items: Uint8Array[]): Uint8Array {
  if (!items.length) return new Uint8Array([0, 0]);
  const total = items.reduce((n, b) => n + b.length, 0) + 1;
  const offSize = total < 256 ? 1 : total < 65536 ? 2 : total < 1 << 24 ? 3 : 4;
  const out = new Uint8Array(3 + (items.length + 1) * offSize + total - 1);
  out[0] = items.length >> 8; out[1] = items.length & 255; out[2] = offSize;
  let off = 1, p = 3;
  const put = (v: number) => { for (let k = offSize - 1; k >= 0; k--) out[p++] = (v >>> (8 * k)) & 255; };
  put(off);
  for (const it of items) { off += it.length; put(off); }
  for (const it of items) { out.set(it, p); p += it.length; }
  return out;
}

/** Type 2 charstring: width, then the outline (rmoveto / rlineto / rrcurveto), endchar. */
export function type2Charstring(g: Pick<OutlineGlyph, 'advance' | 'path'>): Uint8Array {
  const out: number[] = [...cffNum(g.advance)];
  let x = 0, y = 0;
  const d = (nx: number, ny: number) => { const r = [Math.round(nx) - x, Math.round(ny) - y]; x = Math.round(nx); y = Math.round(ny); return r; };
  for (const c of g.path) {
    if (c[0] === 'M') { const [dx, dy] = d(c[1], c[2]); out.push(...cffNum(dx), ...cffNum(dy), 21); }
    else if (c[0] === 'L') { const [dx, dy] = d(c[1], c[2]); out.push(...cffNum(dx), ...cffNum(dy), 5); }
    else {
      const a = d(c[1], c[2]), b = d(c[3], c[4]), e = d(c[5], c[6]);
      out.push(...cffNum(a[0]), ...cffNum(a[1]), ...cffNum(b[0]), ...cffNum(b[1]), ...cffNum(e[0]), ...cffNum(e[1]), 8);
    }
  }
  out.push(14);
  return new Uint8Array(out);
}

/** A bare CFF font (one face, custom charset "gN"). */
export function buildCff(psName: string, glyphs: Pick<OutlineGlyph, 'advance' | 'path'>[], bbox: [number, number, number, number]): Uint8Array {
  const enc = (s: string) => new Uint8Array([...s].map((c) => c.charCodeAt(0) & 127));
  const names = glyphs.map((_, i) => `g${i}`).slice(1); // glyph 0 is .notdef
  const strings = cffIndex(names.map(enc));
  const charset = new Uint8Array(1 + names.length * 2);
  names.forEach((_, i) => { const sid = 391 + i; charset[1 + i * 2] = sid >> 8; charset[2 + i * 2] = sid & 255; });
  const charstrings = cffIndex(glyphs.map(type2Charstring));
  const priv = new Uint8Array([139, 20, 139, 21]); // defaultWidthX 0, nominalWidthX 0
  const header = new Uint8Array([1, 0, 4, 4]);
  const nameIdx = cffIndex([enc(psName)]);
  const gsubrs = cffIndex([]);
  // Top DICT with fixed-size offsets, so its length is known before layout.
  const top = (chs: number, cs: number, pv: number) => new Uint8Array([
    ...bbox.flatMap(cffNum), 5,
    ...dictInt32(chs), 15,
    ...dictInt32(cs), 17,
    ...dictInt32(priv.length), ...dictInt32(pv), 18,
  ]);
  const topLen = cffIndex([top(0, 0, 0)]).length;
  const base = header.length + nameIdx.length + topLen + strings.length + gsubrs.length;
  const csOff = base + charset.length;
  const pvOff = csOff + charstrings.length;
  const topIdx = cffIndex([top(base, csOff, pvOff)]);
  const out = new Uint8Array(pvOff + priv.length);
  let p = 0;
  for (const part of [header, nameIdx, topIdx, strings, gsubrs, charset, charstrings, priv]) { out.set(part, p); p += part.length; }
  return out;
}

const u16 = (v: number) => [(v >> 8) & 255, v & 255];
const i16 = (v: number) => u16(Math.round(v) & 0xffff);
const u32 = (v: number) => [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255];

/**
 * An OpenType-CFF web font from outlines: glyph i+1 draws `glyphs[i]` (glyph 0
 * is .notdef), mapped by code point. Units per em 1000.
 */
export function buildCffWebFont(glyphs: OutlineGlyph[], names: WebFontNames & { ascent?: number; descent?: number }): Uint8Array {
  const all: Pick<OutlineGlyph, 'advance' | 'path'>[] = [{ advance: 500, path: [] }, ...glyphs];
  let x0 = 0, y0 = 0, x1 = 0, y1 = 0;
  const lsb: number[] = [];
  for (const g of all) {
    let gx = Infinity;
    for (const c of g.path) for (let k = 1; k < c.length; k += 2) {
      const px = c[k] as number, py = c[k + 1] as number;
      gx = Math.min(gx, px); x0 = Math.min(x0, px); x1 = Math.max(x1, px); y0 = Math.min(y0, py); y1 = Math.max(y1, py);
    }
    lsb.push(Number.isFinite(gx) ? Math.round(gx) : 0);
  }
  const bbox: [number, number, number, number] = [Math.floor(x0), Math.floor(y0), Math.ceil(x1), Math.ceil(y1)];
  const asc = Math.round(names.ascent ?? Math.max(y1, 800));
  const desc = Math.round(names.descent ?? Math.min(y0, -200));
  const bold = (names.weight ?? 400) >= 600;
  const tables = new Map<string, Uint8Array>();
  tables.set('CFF ', buildCff(names.postscript, all, bbox));
  tables.set('head', new Uint8Array([
    ...u32(0x00010000), ...u32(0x00010000), ...u32(0), ...u32(0x5f0f3cf5), ...u16(3), ...u16(1000),
    ...u32(0), ...u32(0), ...u32(0), ...u32(0), ...bbox.flatMap(i16),
    ...u16((names.italic ? 2 : 0) | (bold ? 1 : 0)), ...u16(8), ...i16(2), ...i16(0), ...i16(0),
  ]));
  const maxAdv = Math.max(...all.map((g) => g.advance));
  tables.set('hhea', new Uint8Array([
    ...u32(0x00010000), ...i16(asc), ...i16(desc), ...i16(0), ...u16(Math.round(maxAdv)), ...i16(Math.min(...lsb)), ...i16(0), ...i16(bbox[2]),
    ...i16(1), ...i16(0), ...i16(0), 0, 0, 0, 0, 0, 0, 0, 0, ...i16(0), ...u16(all.length),
  ]));
  tables.set('hmtx', new Uint8Array(all.flatMap((g, i) => [...u16(Math.max(0, Math.round(g.advance))), ...i16(lsb[i])])));
  tables.set('maxp', new Uint8Array([...u32(0x00005000), ...u16(all.length)]));
  tables.set('cmap', cmapTable(new Map(glyphs.map((g, i) => [g.cp, i + 1]))));
  tables.set('name', nameTable(names.family, names.postscript, names.italic ? (bold ? 'Bold Italic' : 'Italic') : bold ? 'Bold' : 'Regular'));
  const cps = glyphs.map((g) => g.cp);
  tables.set('OS/2', os2Table(asc, desc, 0, names.weight ?? 400, !!names.italic, cps.length ? Math.min(...cps) : 32, cps.length ? Math.max(...cps) : 126));
  tables.set('post', postTable(names.italic ? -12 : 0));
  return writeSfnt({ flavor: TAG('OTTO'), tables });
}
