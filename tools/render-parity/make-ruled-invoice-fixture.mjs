// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0
//
// fixtures/ruled-invoice.pdf — a fully ruled invoice grid like ReportLab's
// Table with GRID style: Item | Description | Qty | Unit | Total, column lines at
// 58/118/348/388/458/538 pt. The narrow "Item" column's text ends ~14 pt before
// the description, so whitespace-only column detection merges them (FUN-5);
// the vertical rules must decide the columns.
//
//   node tools/render-parity/make-ruled-invoice-fixture.mjs
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';

const here = dirname(fileURLToPath(import.meta.url));
const doc = await PDFDocument.create();
const font = await doc.embedFont(StandardFonts.Helvetica);
const bold = await doc.embedFont(StandardFonts.HelveticaBold);
const page = doc.addPage([595, 842]);
const H = 842;
page.drawText('INVOICE INV-2025-0042', { x: 197, y: H - 98, size: 16, font: bold });
const cols = [58, 118, 348, 388, 458, 538];
const rows = [['Item', 'Description', 'Qty', 'Unit', 'Total']];
const models = 'ABCDEFGHIJ';
for (let i = 0; i < 10; i++) {
  const qty = (i * 7) % 9 + 1, unit = 20 + i * 13;
  rows.push([`SKU-44${String(i).padStart(2, '0')}`, `Widget model ${models[i]} with extended warranty`, String(qty), `$${unit}.00`, `$${qty * unit}.00`]);
}
const top = 130, rowH = 18;
rows.forEach((r, i) => {
  const yTop = top + i * rowH;
  r.forEach((t, c) => page.drawText(t, { x: cols[c] + 6, y: H - (yTop + 13), size: 10, font: i === 0 ? bold : font }));
});
const bottom = top + rows.length * rowH;
const line = (x1, y1, x2, y2) => page.drawLine({ start: { x: x1, y: H - y1 }, end: { x: x2, y: H - y2 }, thickness: 0.5, color: rgb(0, 0, 0) });
for (let i = 0; i <= rows.length; i++) line(cols[0], top + i * rowH, cols[cols.length - 1], top + i * rowH);
for (const x of cols) line(x, top, x, bottom);
const out = join(here, 'fixtures', 'ruled-invoice.pdf');
writeFileSync(out, await doc.save());
console.log('wrote', out);
