// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * PDF → Excel ON THIS DEVICE. LibreOffice has no PDF → spreadsheet import
 * (verified: `--infilter=calc_pdf_import` → "no export filter"), so instead of a
 * server round-trip we rebuild the table grid from the PDF's positioned text:
 *   - `layoutGrid`: text runs → rows (shared baseline band) → columns (left
 *     edges clustered across the whole page), one cell per (row, column);
 *   - `buildXlsx`: rows → a minimal Office Open XML workbook (one sheet per
 *     page), numbers stored as numbers. Dependency-free (STORE zip).
 * Honest limits: no formulas, merged cells, borders or formatting; works best on
 * text-based tables (scans need “Recognize text” first).
 */
import { crc32 } from '../tools/zip-store.ts';

export interface TextBox { text: string; left: number; right: number; top: number; bottom: number }

export type Cell = string | number;

/** Group runs into rows/columns. Coordinates are PDF user space (y up). */
export function layoutGrid(runs: readonly TextBox[], opts: { columnTolerance?: number } = {}): Cell[][] {
  const items = runs.filter((r) => r.text.trim()).map((r) => ({ ...r, text: r.text.replace(/\s+/g, ' ').trim(), mid: (r.top + r.bottom) / 2, h: Math.max(1, r.top - r.bottom) }));
  if (!items.length) return [];
  // Rows: sweep top → bottom; a run joins the current row when its vertical
  // centre lies inside the row's band.
  items.sort((a, b) => b.mid - a.mid || a.left - b.left);
  const rows: (typeof items)[] = [];
  for (const it of items) {
    const row = rows[rows.length - 1];
    if (row) {
      const top = Math.max(...row.map((r) => r.top));
      const bottom = Math.min(...row.map((r) => r.bottom));
      const h = Math.min(...row.map((r) => r.h), it.h);
      if (it.mid <= top && it.mid >= bottom && Math.abs(it.mid - row[0].mid) < h * 0.8) { row.push(it); continue; }
    }
    rows.push([it]);
  }
  // Words of one phrase (gap under ~a space) form one cell.
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i].sort((a, b) => a.left - b.left);
    const merged: typeof row = [];
    for (const r of row) {
      const prev = merged[merged.length - 1];
      if (prev && r.left - prev.right < Math.max(3, Math.min(prev.h, r.h) * 0.6)) {
        merged[merged.length - 1] = { ...prev, text: `${prev.text} ${r.text}`, right: Math.max(prev.right, r.right) };
      } else merged.push(r);
    }
    rows[i] = merged;
  }
  // Columns: cluster every cell's left edge on the page.
  const tol = opts.columnTolerance ?? 8;
  const lefts = rows.flat().map((r) => r.left).sort((a, b) => a - b);
  const anchors: number[] = [];
  for (const x of lefts) {
    if (!anchors.length || x - anchors[anchors.length - 1] > tol) anchors.push(x);
  }
  const colOf = (x: number) => {
    let c = 0;
    for (let i = 0; i < anchors.length; i++) if (anchors[i] <= x + tol / 2) c = i;
    return c;
  };
  const grid: Cell[][] = rows.map((row) => {
    row.sort((a, b) => a.left - b.left);
    const cells: string[] = [];
    for (const r of row) {
      const c = colOf(r.left);
      cells[c] = cells[c] ? `${cells[c]} ${r.text}` : r.text;
    }
    return Array.from({ length: cells.length }, (_, i) => toCellValue(cells[i] ?? ''));
  });
  // Drop columns that are empty in every row (can happen when clusters merge).
  const width = Math.max(...grid.map((r) => r.length));
  const used = Array.from({ length: width }, (_, c) => grid.some((r) => r[c] !== '' && r[c] != null));
  return grid.map((r) => r.filter((_, c) => used[c]));
}

/** "1,234.50" → 1234.5; keeps codes like "007", dates, percents and text as text. */
export function toCellValue(s: string): Cell {
  const t = s.trim();
  if (/^-?(\d{1,3}(,\d{3})+|\d+)(\.\d+)?$/.test(t) && !/^-?0\d/.test(t) && t.replace(/[-,.]/g, '').length <= 15) {
    return Number(t.replace(/,/g, ''));
  }
  return t;
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)
  // XML 1.0 forbids most control characters.
  // eslint-disable-next-line no-control-regex
  .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');

export function columnName(i: number): string {
  let s = '';
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

function sheetXml(rows: Cell[][]): string {
  const body = rows.map((row, r) => {
    const cells = row.map((v, c) => {
      if (v === '' || v == null) return '';
      const ref = `${columnName(c)}${r + 1}`;
      return typeof v === 'number'
        ? `<c r="${ref}"><v>${v}</v></c>`
        : `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${esc(v)}</t></is></c>`;
    }).join('');
    return `<row r="${r + 1}">${cells}</row>`;
  }).join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${body}</sheetData></worksheet>`;
}

/** Excel sheet names: ≤31 chars, no []:*?/\ , unique. */
function sheetName(name: string, taken: Set<string>): string {
  let base = name.replace(/[[\]:*?/\\]/g, ' ').trim().slice(0, 31) || 'Sheet';
  let n = base;
  for (let i = 2; taken.has(n.toLowerCase()); i++) n = `${base.slice(0, 27)} (${i})`;
  taken.add(n.toLowerCase());
  return n;
}

/** STORE-only zip of in-memory entries. */
export function zipStore(files: { name: string; data: Uint8Array }[]): Uint8Array {
  const enc = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const f of files) {
    const name = enc.encode(f.name);
    const crc = crc32(f.data);
    const local = new Uint8Array(30 + name.length);
    const dv = new DataView(local.buffer);
    dv.setUint32(0, 0x04034b50, true); dv.setUint16(4, 20, true); dv.setUint16(6, 0x0800, true);
    dv.setUint32(14, crc, true); dv.setUint32(18, f.data.length, true); dv.setUint32(22, f.data.length, true);
    dv.setUint16(26, name.length, true);
    local.set(name, 30);
    const cen = new Uint8Array(46 + name.length);
    const cv = new DataView(cen.buffer);
    cv.setUint32(0, 0x02014b50, true); cv.setUint16(4, 20, true); cv.setUint16(6, 20, true); cv.setUint16(8, 0x0800, true);
    cv.setUint32(16, crc, true); cv.setUint32(20, f.data.length, true); cv.setUint32(24, f.data.length, true);
    cv.setUint16(28, name.length, true); cv.setUint32(42, offset, true);
    cen.set(name, 46);
    chunks.push(local, f.data);
    central.push(cen);
    offset += local.length + f.data.length;
  }
  const cenSize = central.reduce((n, c) => n + c.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true); ev.setUint16(8, files.length, true); ev.setUint16(10, files.length, true);
  ev.setUint32(12, cenSize, true); ev.setUint32(16, offset, true);
  const all = [...chunks, ...central, end];
  const out = new Uint8Array(all.reduce((n, c) => n + c.length, 0));
  let p = 0;
  for (const c of all) { out.set(c, p); p += c.length; }
  return out;
}

export function buildXlsx(sheets: { name: string; rows: Cell[][] }[]): Uint8Array {
  const enc = new TextEncoder();
  const list = sheets.length ? sheets : [{ name: 'Sheet1', rows: [] }];
  const taken = new Set<string>();
  const named = list.map((s) => ({ ...s, name: sheetName(s.name, taken) }));
  const files = [
    { name: '[Content_Types].xml', data: enc.encode(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${named.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`) },
    { name: '_rels/.rels', data: enc.encode(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`) },
    { name: 'xl/workbook.xml', data: enc.encode(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${named.map((s, i) => `<sheet name="${esc(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`) },
    { name: 'xl/_rels/workbook.xml.rels', data: enc.encode(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${named.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}</Relationships>`) },
    ...named.map((s, i) => ({ name: `xl/worksheets/sheet${i + 1}.xml`, data: enc.encode(sheetXml(s.rows)) })),
  ];
  return zipStore(files);
}
