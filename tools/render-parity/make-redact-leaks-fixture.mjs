// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0
//
// Fixture for the redaction leak gate (audit SEC-1 / BUG-5 / FUN-25): every
// kind of content that is NOT plain page text, placed under a known mark, plus
// document structure that must survive the redaction.
//
//   page 0  text "SECRET-SSN 123-45-6789", an IMAGE, a sticky note + a free-text
//           comment ("NOTE-SECRET"), a FILLED text field ("FIELD-SECRET-987")
//           — all inside MARK0. Outside: "Visible PUBLIC", field "keep".
//   page 1  text drawn through a Form XObject: "XOBJ-SECRET" (inside MARK1)
//           and "XOBJ-PUBLIC" (outside).
//   page 2  "HIGHLIGHT-SECRET" under a highlight whose comment quotes it
//           (inside MARK2); "ANNOT-PAGE-PUBLIC" outside; a link elsewhere whose
//           URL contains HIGHLIGHT-SECRET.
//   doc     bookmarks ("Chapter one", "About 123-45-6789"), an attachment,
//           Info /Title "Report 123-45-6789", field "keep" = "KEEP-FIELD".
//
// Marks (fractional, top-left, 612×792 pages) are exported for the E2E.
//   (cd packages/pdf-sdk && node ../../tools/render-parity/make-redact-leaks-fixture.mjs)
import { PDFDocument, PDFName, PDFString, PDFHexString, StandardFonts, rgb } from 'pdf-lib';
import { writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

const W = 612, H = 792;
const frac = (x0, y0, x1, y1) => ({ x: x0 / W, y: (H - y1) / H, w: (x1 - x0) / W, h: (y1 - y0) / H });
export const MARKS = [
  { pageIndex: 0, ...frac(60, 410, 420, 630) },
  { pageIndex: 1, ...frac(60, 580, 300, 630) },
  { pageIndex: 2, ...frac(60, 590, 300, 625) },
];

function png(w, h) {
  // Minimal RGB PNG (stripes) — no image library needed.
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (b) => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const o = y * (w * 3 + 1) + 1 + x * 3; raw[o] = (x * 7) & 255; raw[o + 1] = y % 4 < 2 ? 200 : 30; raw[o + 2] = 90; }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

const doc = await PDFDocument.create();
doc.setTitle('Report 123-45-6789');
const font = await doc.embedFont(StandardFonts.Helvetica);
const ctx = doc.context;
const annot = (page, dict) => {
  const ref = ctx.register(ctx.obj({ Type: 'Annot', ...dict }));
  page.node.addAnnot(ref);
  return ref;
};

// ── page 0 ──
const p0 = doc.addPage([W, H]);
p0.drawText('Visible PUBLIC', { x: 72, y: 700, size: 18, font });
p0.drawText('SECRET-SSN 123-45-6789', { x: 72, y: 600, size: 14, font });
const img = await doc.embedPng(png(37, 23));
p0.drawImage(img, { x: 300, y: 560, width: 100, height: 60 });
annot(p0, { Subtype: 'Text', Rect: [80, 500, 100, 520], Contents: PDFString.of('NOTE-SECRET sticky'), Name: 'Comment' });
annot(p0, { Subtype: 'FreeText', Rect: [72, 465, 260, 490], Contents: PDFString.of('NOTE-SECRET free text'), DA: PDFString.of('/Helv 10 Tf 0 g') });
const form = doc.getForm();
const ssn = form.createTextField('ssn');
ssn.setText('FIELD-SECRET-987');
ssn.addToPage(p0, { x: 72, y: 420, width: 180, height: 20, font });
const keep = form.createTextField('keep');
keep.setText('KEEP-FIELD');
keep.addToPage(p0, { x: 72, y: 200, width: 180, height: 20, font });

// ── page 1: text through a Form XObject ──
const inner = await PDFDocument.create();
const ip = inner.addPage([W, H]);
const ifont = await inner.embedFont(StandardFonts.Helvetica);
ip.drawText('XOBJ-SECRET', { x: 72, y: 600, size: 16, font: ifont });
ip.drawText('XOBJ-PUBLIC', { x: 72, y: 300, size: 16, font: ifont });
const [embedded] = await doc.embedPdf(await inner.save());
const p1 = doc.addPage([W, H]);
p1.drawPage(embedded, { x: 0, y: 0 });

// ── page 2: a highlight over text, and a link quoting the secret ──
const p2 = doc.addPage([W, H]);
p2.drawText('HIGHLIGHT-SECRET', { x: 72, y: 600, size: 16, font });
p2.drawText('ANNOT-PAGE-PUBLIC', { x: 72, y: 300, size: 16, font });
annot(p2, {
  Subtype: 'Highlight', Rect: [70, 596, 230, 616], QuadPoints: [70, 616, 230, 616, 70, 596, 230, 596],
  C: [1, 1, 0], Contents: PDFString.of('comment about HIGHLIGHT-SECRET'),
});
annot(p2, {
  Subtype: 'Link', Rect: [72, 100, 250, 120], Border: [0, 0, 0],
  A: { S: 'URI', URI: PDFString.of('https://example.com/HIGHLIGHT-SECRET') },
});
annot(p2, {
  Subtype: 'Link', Rect: [72, 150, 250, 170], Border: [0, 0, 0],
  A: { S: 'URI', URI: PDFString.of('https://example.com/public') },
});

// ── document structure that must survive ──
await doc.attach(Buffer.from('attached notes'), 'notes.txt', { mimeType: 'text/plain', description: 'Notes' });
const outlines = ctx.nextRef();
const o1 = ctx.nextRef(), o2 = ctx.nextRef();
ctx.assign(o1, ctx.obj({ Title: PDFHexString.fromText('Chapter one'), Parent: outlines, Next: o2, Dest: [p0.ref, PDFName.of('Fit')] }));
ctx.assign(o2, ctx.obj({ Title: PDFHexString.fromText('About 123-45-6789'), Parent: outlines, Prev: o1, Dest: [p2.ref, PDFName.of('Fit')] }));
ctx.assign(outlines, ctx.obj({ Type: 'Outlines', First: o1, Last: o2, Count: 2 }));
doc.catalog.set(PDFName.of('Outlines'), outlines);

const bytes = await doc.save({ useObjectStreams: false });
writeFileSync(new URL('./fixtures/redact-leaks.pdf', import.meta.url), bytes);
console.log('wrote fixtures/redact-leaks.pdf', bytes.length, 'bytes');
