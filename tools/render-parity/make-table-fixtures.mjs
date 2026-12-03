// Generates the table fixtures (verify-scan-tables.mjs):
//  - fixtures/tables-digital.pdf — real text (pdf-lib, Helvetica): a BORDERLESS
//    invoice table (bold header, right-aligned numbers, one wrapped description
//    = a multi-line cell), a HEADER-ONLY-RULED contacts table (header not bold,
//    one rule under it), and two columns of prose that must NOT be a table.
//  - fixtures/tables-scan.pdf — the same page as an image only (a scan).
//  - fixtures/tables.json — the expected tables.
import sharp from 'sharp';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const W = 595.28, H = 841.89;
// [text, x, baseline y (from top), size, bold, anchor]
const T = [];
const t = (text, x, y, size = 11, bold = false, anchor = 'start') => T.push({ text, x, y, size, bold, anchor });
const rules = [];

t('Invoice 2291', 60, 80, 22, true);
t('Thank you for your order. The items below were delivered on 3 March.', 60, 110);
// Borderless table: right edges of the numeric columns at 360 / 450 / 535.
const inv = [
  ['Item', 'Qty', 'Unit price', 'Amount'],
  ['Laser printer', '2', '240.00', '480.00'],
  ['Annual maintenance plan', '1', '180.00', '180.00'],
  ['Toner cartridge', '6', '35.50', '213.00'],
  ['Delivery', '1', '15.00', '15.00'],
];
const invY = [150, 172, 194, 229, 251];
inv.forEach((r, i) => {
  t(r[0], 60, invY[i], 11, i === 0);
  t(r[1], 360, invY[i], 11, i === 0, 'end');
  t(r[2], 450, invY[i], 11, i === 0, 'end');
  t(r[3], 535, invY[i], 11, i === 0, 'end');
});
t('for two printers', 60, 207); // the wrapped second line of row 2's description
t('Total due: 888.00 EUR', 60, 290, 11, true);
t('Contacts', 60, 335, 14, true);
const con = [['Name', 'Role', 'Office'], ['Maria Lopez', 'Director', 'Madrid'], ['Tom Becker', 'Accountant', 'Berlin'], ['Ana Silva', 'Support lead', 'Lisbon']];
const conY = [365, 389, 409, 429];
con.forEach((r, i) => { t(r[0], 60, conY[i]); t(r[1], 220, conY[i]); t(r[2], 380, conY[i]); });
rules.push({ x0: 60, x1: 535, y: 372, w: 1 });
// Two columns of prose (not a table).
const left = ['The northern offices handled most', 'of the winter orders and kept their', 'stock levels high through careful', 'planning and weekly reviews.'];
const right = ['The southern offices grew faster', 'than expected thanks to new partners', 'in the port cities and a better', 'schedule for the small shops.'];
left.forEach((s, i) => t(s, 60, 490 + i * 15));
right.forEach((s, i) => t(s, 320, 490 + i * 15));

// ── Digital PDF.
const pdf = await PDFDocument.create();
const reg = await pdf.embedFont(StandardFonts.Helvetica);
const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
const page = pdf.addPage([W, H]);
for (const it of T) {
  const f = it.bold ? bold : reg;
  const x = it.anchor === 'end' ? it.x - f.widthOfTextAtSize(it.text, it.size) : it.x;
  page.drawText(it.text, { x, y: H - it.y, size: it.size, font: f, color: rgb(0.1, 0.1, 0.1) });
}
for (const r of rules) page.drawLine({ start: { x: r.x0, y: H - r.y }, end: { x: r.x1, y: H - r.y }, thickness: r.w, color: rgb(0.2, 0.2, 0.2) });
await writeFile(join(here, 'fixtures/tables-digital.pdf'), await pdf.save());

// ── Scan (150 dpi image of the same page).
const k = 150 / 72;
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${Math.round(W * k)}" height="${Math.round(H * k)}">
  <rect width="100%" height="100%" fill="#fcfcf8"/>
  ${T.map((it) => `<text x="${it.x * k}" y="${it.y * k}" font-family="Arial, Liberation Sans, DejaVu Sans, sans-serif" font-size="${it.size * k}" font-weight="${it.bold ? 700 : 400}" text-anchor="${it.anchor}" fill="#1a1a1a">${esc(it.text)}</text>`).join('\n  ')}
  ${rules.map((r) => `<rect x="${r.x0 * k}" y="${(r.y - r.w / 2) * k}" width="${(r.x1 - r.x0) * k}" height="${r.w * k}" fill="#333"/>`).join('')}
</svg>`;
const png = await sharp(Buffer.from(svg)).png().toBuffer();
const scan = await PDFDocument.create();
const img = await scan.embedPng(png);
scan.addPage([W, H]).drawImage(img, { x: 0, y: 0, width: W, height: H });
await writeFile(join(here, 'fixtures/tables-scan.pdf'), await scan.save());

const expected = {
  invoice: [inv[0], inv[1], ['Annual maintenance plan for two printers', '1', '180.00', '180.00'], inv[3], inv[4]],
  invoiceAlign: ['left', 'right', 'right', 'right'],
  contacts: con,
};
await writeFile(join(here, 'fixtures/tables.json'), JSON.stringify(expected, null, 2));
console.log('wrote fixtures/tables-digital.pdf, tables-scan.pdf, tables.json');
