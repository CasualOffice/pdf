// Generates fixtures/images.pdf — used by verify-edit-images.mjs (Edit images).
//   Page 1: a heading + body text, a JPEG photo (300×200 pt, upper left) and a
//           PNG with transparency (160×160 pt, lower right). Both are top-level
//           page image objects, so they can be moved/resized/replaced/deleted.
//   Page 2: one image drawn INSIDE a Form XObject (pdf-lib embedPdf) — the
//           "can't be edited here" failure path, explained in plain language.
// Images are rasterised by sharp, wrapped by pdf-lib.
import sharp from 'sharp';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

// A "photo": diagonal sky→sand gradient with a sun — a real JPEG (DCTDecode).
const photoSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="400">
  <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#3b82f6"/><stop offset="1" stop-color="#f6d38a"/></linearGradient></defs>
  <rect width="600" height="400" fill="url(#g)"/><circle cx="450" cy="110" r="60" fill="#fde047"/>
  <rect x="0" y="300" width="600" height="100" fill="#15803d"/>
</svg>`;
const jpeg = await sharp(Buffer.from(photoSvg)).jpeg({ quality: 85 }).toBuffer();
// A logo with an alpha channel (PNG → FlateDecode + SMask).
const logoSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="320">
  <circle cx="160" cy="160" r="150" fill="#dc2626"/><rect x="100" y="100" width="120" height="120" fill="#ffffff"/>
</svg>`;
const png = await sharp(Buffer.from(logoSvg)).png().toBuffer();

const pdf = await PDFDocument.create();
const font = await pdf.embedFont(StandardFonts.Helvetica);
const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
const p1 = pdf.addPage([612, 792]);
p1.drawText('Quarterly field report', { x: 72, y: 730, size: 22, font: bold, color: rgb(0.1, 0.1, 0.1) });
p1.drawText('The photo and the logo on this page are real PDF images.', { x: 72, y: 704, size: 12, font });
p1.drawImage(await pdf.embedJpg(jpeg), { x: 72, y: 440, width: 300, height: 200 });
p1.drawImage(await pdf.embedPng(png), { x: 380, y: 120, width: 160, height: 160 });
p1.drawText('Figure 1 - site overview', { x: 72, y: 420, size: 10, font });

// Page 2: an image wrapped in a Form XObject.
const inner = await PDFDocument.create();
const ip = inner.addPage([300, 200]);
ip.drawImage(await inner.embedJpg(jpeg), { x: 0, y: 0, width: 300, height: 200 });
const [embedded] = await pdf.embedPdf(await inner.save());
const p2 = pdf.addPage([612, 792]);
p2.drawText('This image is inside a form XObject.', { x: 72, y: 730, size: 14, font });
p2.drawPage(embedded, { x: 72, y: 400, width: 300, height: 200 });

await writeFile(join(here, 'fixtures/images.pdf'), await pdf.save());
console.log('wrote fixtures/images.pdf');
