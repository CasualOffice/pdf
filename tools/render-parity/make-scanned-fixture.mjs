// Generates fixtures/scanned.pdf: an IMAGE-ONLY page (no text layer), like a
// scan — used by verify-ocr.mjs. Text is rasterised by sharp, wrapped by pdf-lib.
import sharp from 'sharp';
import { PDFDocument } from 'pdf-lib';
import { writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const W = 1275, H = 1650; // 8.5x11in at 150 dpi
const lines = ['INVOICE 4417', 'Bill to: Northwind Traders', 'Total due: 1,280.00 EUR', 'Payment within thirty days'];
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">
  <rect width="100%" height="100%" fill="#fbfbf7"/>
  ${lines.map((t, i) => `<text x="120" y="${220 + i * 110}" font-family="DejaVu Sans, Arial, sans-serif" font-size="${i ? 44 : 64}" fill="#111">${t}</text>`).join('\n  ')}
</svg>`;
const png = await sharp(Buffer.from(svg)).png().toBuffer();
const pdf = await PDFDocument.create();
const img = await pdf.embedPng(png);
const page = pdf.addPage([612, 792]);
page.drawImage(img, { x: 0, y: 0, width: 612, height: 792 });
await writeFile(join(here, 'fixtures/scanned.pdf'), await pdf.save());
console.log('wrote fixtures/scanned.pdf');
