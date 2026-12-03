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
