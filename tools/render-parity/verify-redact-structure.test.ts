// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0
//
// Unit gate for the redaction safety pieces (audit SEC-1 / FUN-25 / BUG-5):
//   - findRedactionLeaks (independent PDFium re-check) sees text, annotations and
//     images under a mark — and nothing once they're removed;
//   - scrubUnderMarks removes annotations + the whole form field under a mark and
//     scrubs the redacted words from metadata / bookmarks / comments / links;
//   - buildRedactedPdf flattens IN PLACE: bookmarks, attachments, the form
//     field elsewhere and metadata survive, and the old page content leaves the
//     bytes.
// Real PDFium-WASM in Node; fixture from make-redact-leaks-fixture.mjs.
//
//   node --experimental-transform-types --test tools/render-parity/verify-redact-structure.test.ts
//
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';
import { PDFDocument, PDFName, PDFDict, PDFArray, PDFHexString, PDFString } from 'pdf-lib';
import { buildRedactedPdf, scrubUnderMarks } from '../../packages/pdf-sdk/src/redact.ts';
import { findRedactionLeaks, textUnderMarks, type CheckPdfium } from '../../packages/pdf-sdk/src/redact-check.ts';

const here = dirname(fileURLToPath(import.meta.url));
const req = createRequire(join(here, '../../packages/pdf-sdk/package.json'));
const pdfiumEntry = req.resolve('@embedpdf/pdfium');
const { init } = await import(pdfiumEntry.replace(/index\.cjs$/, 'index.js'));
const p = (await init({ wasmBinary: readFileSync(join(dirname(pdfiumEntry), 'pdfium.wasm')) })) as CheckPdfium & { PDFiumExt_Init(): void };
p.PDFiumExt_Init();

const fixture = new Uint8Array(readFileSync(join(here, 'fixtures/redact-leaks.pdf')));
const MARK0 = { pageIndex: 0, left: 60, bottom: 410, right: 420, top: 630 };

function whitePng(w: number, h: number): Uint8Array {
  const crcT = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (b: Buffer) => { let c = 0xffffffff; for (const x of b) c = crcT[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (t: string, d: Buffer) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.alloc((w * 3 + 1) * h, 255);
  for (let y = 0; y < h; y++) raw[y * (w * 3 + 1)] = 0;
  return new Uint8Array(Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]));
}

async function structure(bytes: Uint8Array) {
  const doc = await PDFDocument.load(bytes);
  const outlines = doc.catalog.lookup(PDFName.of('Outlines'));
  const titles: string[] = [];
  if (outlines instanceof PDFDict) {
    let cur = outlines.lookup(PDFName.of('First'));
    while (cur instanceof PDFDict) {
      const t = cur.lookup(PDFName.of('Title'));
      titles.push(t instanceof PDFHexString || t instanceof PDFString ? t.decodeText() : '');
      cur = cur.lookup(PDFName.of('Next'));
    }
  }
  const names = doc.catalog.lookup(PDFName.of('Names'));
  const hasFiles = names instanceof PDFDict && names.has(PDFName.of('EmbeddedFiles'));
  const fields = doc.getForm().getFields().map((f) => f.getName());
  const annots = doc.getPages().map((pg) => {
    const a = pg.node.lookup(PDFName.of('Annots'));
    return a instanceof PDFArray ? a.size() : 0;
  });
  return { titles, hasFiles, fields, annots, title: doc.getTitle() ?? '' };
}

test('re-check finds text, comments, the field and the image under a mark', () => {
  const leaks = findRedactionLeaks(p, fixture, [MARK0]);
  const kinds = new Set(leaks.map((l) => l.kind));
  assert.ok(kinds.has('text') && kinds.has('annotation') && kinds.has('image'), JSON.stringify(leaks));
  assert.deepEqual(findRedactionLeaks(p, fixture, [{ pageIndex: 0, left: 450, bottom: 20, right: 600, top: 60 }]), [], 'an empty region is clean');
});

test('textUnderMarks returns the whole words touched by the mark', () => {
  const words = textUnderMarks(p, fixture, [MARK0]);
  assert.ok(words.includes('123-45-6789'), JSON.stringify(words));
  assert.ok(!words.includes('PUBLIC'));
});

test('scrubUnderMarks removes annotations + the whole field under the mark and the words elsewhere', async () => {
  const terms = textUnderMarks(p, fixture, [MARK0]);
  const r = await scrubUnderMarks(fixture, [MARK0], terms);
  const s = await structure(r.bytes);
  assert.ok(!s.fields.includes('ssn'), 'field under the mark removed');
  assert.ok(s.fields.includes('keep'), 'field elsewhere kept');
  assert.ok(!s.title.includes('123-45-6789'), 'Info title scrubbed');
  assert.deepEqual(s.titles, ['Chapter one', 'About [redacted]'], 'bookmark kept, its redacted word scrubbed');
  assert.ok(s.hasFiles, 'attachment kept');
  const raw = Buffer.from(r.bytes).toString('latin1');
  for (const secret of ['NOTE-SECRET', 'FIELD-SECRET']) assert.ok(!raw.includes(secret), `${secret} gone from the bytes`);
  const leaks = findRedactionLeaks(p, r.bytes, [MARK0]);
  assert.ok(!leaks.some((l) => l.kind === 'annotation'), 'no annotation left under the mark');
});

test('buildRedactedPdf flattens IN PLACE — structure survives, old content leaves the file', async () => {
  const out = await buildRedactedPdf(fixture, [{ pageIndex: 0, png: whitePng(61, 79) }]);
  const s = await structure(out);
  assert.deepEqual(s.titles, ['Chapter one', 'About 123-45-6789'], 'bookmarks kept');
  assert.ok(s.hasFiles, 'attachment kept');
  assert.ok(s.fields.includes('keep') && s.fields.includes('ssn'), 'form fields kept (none were under a mark here)');
  assert.equal(s.annots.length, 3, 'page count unchanged');
  assert.ok(s.title.includes('Report'), 'metadata kept');
  const leaks = findRedactionLeaks(p, out, [MARK0], { skipImagesOn: [0] });
  assert.ok(!leaks.some((l) => l.kind === 'text'), 'flattened page has no text left');
  assert.ok(!Buffer.from(out).toString('latin1').includes('SECRET-SSN'), 'old content stream is gone from the bytes');
  const doc = await PDFDocument.load(out);
  assert.equal(doc.getPage(0).getMediaBox().width, 612, 'geometry kept');
});
