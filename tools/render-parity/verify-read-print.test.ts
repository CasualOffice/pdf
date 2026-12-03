// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0
//
// Unit tests for read aloud (sentence splitting, highlight rects, start-from-
// selection) and print with options (page subset, pages per sheet, fit /
// actual size, comments on/off). Outputs are read back with pdf-lib.
//
//   node --experimental-transform-types --test tools/render-parity/verify-read-print.test.ts
//
import test from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument, PDFName, PDFArray, StandardFonts, degrees } from 'pdf-lib';
import { splitSentences, speakable, rangeRects, sentenceAt, offsetOfSelection } from '../../packages/pdf-sdk/src/read-aloud-core.ts';
import { buildPrintPdf, sheetCount } from '../../packages/pdf-sdk/src/tools/print.ts';

// ── Read aloud ────────────────────────────────────────────────────────────
test('sentences: split on punctuation and line structure, keep offsets', () => {
  const text = 'Page ALPHA\nDr. Smith met us. It rained! Did it?\nCommon line';
  const s = splitSentences(text, 'en');
  const said = s.map((x) => x.text);
  assert.ok(said.includes('Dr. Smith met us.'), `abbreviation kept with its sentence: ${JSON.stringify(said)}`);
  assert.ok(said.includes('It rained!'));
  assert.ok(said.includes('Did it?'));
  for (const x of s) assert.equal(speakable(text.slice(x.start, x.end)), x.text, 'offsets map back to the spoken text');
});

test('sentences: hyphenation across a line end is joined; empty text has none', () => {
  assert.equal(speakable('an exam-\nple of it'), 'an example of it');
  assert.deepEqual(splitSentences('   \n \n'), []);
  assert.deepEqual(splitSentences('— • —'), [], 'punctuation-only lines are not spoken');
});

test('sentences: a long list without punctuation is split at line breaks', () => {
  const lines = Array.from({ length: 12 }, (_, i) => `Row ${i} with some words in the table cell`);
  const s = splitSentences(lines.join('\n'));
  assert.ok(s.length > 1, 'split into several utterances');
  assert.ok(s.every((x) => x.end - x.start <= 260), 'no utterance runs away');
});

test('highlight: a sentence maps to proportional rects across runs', () => {
  const runs = [
    { charStart: 0, charEnd: 10, frac: { x: 0.1, y: 0.1, w: 0.5, h: 0.02 } },
    { charStart: 11, charEnd: 21, frac: { x: 0.1, y: 0.2, w: 0.5, h: 0.02 } },
  ];
  const r = rangeRects(runs, 5, 16);
  assert.equal(r.length, 2);
  assert.ok(Math.abs(r[0].x - 0.35) < 1e-9 && Math.abs(r[0].w - 0.25) < 1e-9, 'starts mid-run');
  assert.ok(Math.abs(r[1].x - 0.1) < 1e-9 && Math.abs(r[1].w - 0.25) < 1e-9, 'ends mid-run');
  assert.deepEqual(rangeRects(runs, 30, 40), []);
});

test('start from a selection: finds the sentence holding the selected text', () => {
  const text = 'Page ALPHA\nThis page contains the secret appleone here.\nCommon line';
  const spans = splitSentences(text, 'en');
  const at = offsetOfSelection(text, '  secret   appleone ');
  assert.equal(spans[sentenceAt(spans, at)].text, 'This page contains the secret appleone here.');
  assert.equal(offsetOfSelection(text, 'not on this page'), 0, 'unknown text → page start');
});

// ── Print ─────────────────────────────────────────────────────────────────
async function fixture(n: number, opts: { rotateSecond?: boolean; annotate?: boolean } = {}): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < n; i++) {
    const p = doc.addPage([612, 792]);
    p.drawText(`Page ${i + 1}`, { x: 72, y: 700, size: 24, font });
    if (opts.rotateSecond && i === 1) p.setRotation(degrees(90));
    if (opts.annotate) {
      const annot = doc.context.obj({ Type: 'Annot', Subtype: 'Square', Rect: [100, 100, 200, 200], C: [1, 0, 0], F: 4 });
      p.node.set(PDFName.of('Annots'), doc.context.obj([doc.context.register(annot)]));
    }
  }
  return doc.save();
}

test('print: sheet counts', () => {
  assert.equal(sheetCount(5, 1), 5);
  assert.equal(sheetCount(5, 2), 3);
  assert.equal(sheetCount(5, 4), 2);
  assert.equal(sheetCount(0, 4), 0);
});

test('print: a page subset at actual size keeps each page size', async () => {
  const out = await buildPrintPdf(await fixture(4), { pages: [2, 4], perSheet: 1, scale: 'actual' });
  const doc = await PDFDocument.load(out.bytes);
  assert.equal(doc.getPageCount(), 2);
  assert.deepEqual(doc.getPages().map((p) => [Math.round(p.getWidth()), Math.round(p.getHeight())]), [[612, 792], [612, 792]]);
});

test('print: fit to paper orients the sheet like the (rotated) page', async () => {
  const out = await buildPrintPdf(await fixture(2, { rotateSecond: true }), { pages: [1, 2], perSheet: 1, scale: 'fit', paper: 'a4' });
  const doc = await PDFDocument.load(out.bytes);
  const sizes = doc.getPages().map((p) => [Math.round(p.getWidth()), Math.round(p.getHeight())]);
  assert.deepEqual(sizes, [[595, 842], [842, 595]], 'portrait page → portrait A4; /Rotate 90 page → landscape A4');
});

test('print: 2 and 4 pages per sheet', async () => {
  const src = await fixture(5);
  const two = await PDFDocument.load((await buildPrintPdf(src, { pages: [1, 2, 3, 4, 5], perSheet: 2, scale: 'fit', paper: 'letter' })).bytes);
  assert.equal(two.getPageCount(), 3);
  assert.deepEqual([Math.round(two.getPage(0).getWidth()), Math.round(two.getPage(0).getHeight())], [792, 612], '2-up is landscape');
  const four = await PDFDocument.load((await buildPrintPdf(src, { pages: [1, 2, 3, 4, 5], perSheet: 4, scale: 'fit', paper: 'letter' })).bytes);
  assert.equal(four.getPageCount(), 2);
  assert.deepEqual([Math.round(four.getPage(0).getWidth()), Math.round(four.getPage(0).getHeight())], [612, 792], '4-up is portrait');
});

test('print: comments off leaves no markup; on draws it into the content', async () => {
  const src = await fixture(1, { annotate: true });
  for (const annotations of [true, false]) {
    const out = await buildPrintPdf(src, { pages: [1], perSheet: 1, scale: 'actual', annotations });
    const doc = await PDFDocument.load(out.bytes);
    const annots = doc.getPage(0).node.lookupMaybe(PDFName.of('Annots'), PDFArray);
    assert.ok(!annots || annots.size() === 0, 'the printed sheet carries no live annotations');
  }
  // The "on" output is larger: the square was drawn in.
  const on = (await buildPrintPdf(src, { pages: [1], perSheet: 1, scale: 'actual', annotations: true })).bytes.length;
  const off = (await buildPrintPdf(src, { pages: [1], perSheet: 1, scale: 'actual', annotations: false })).bytes.length;
  assert.ok(on !== off, 'comments on/off produce different output');
});

test('print: no valid page → a plain error', async () => {
  await assert.rejects(buildPrintPdf(await fixture(2), { pages: [9], perSheet: 1, scale: 'fit' }), /at least one page/);
});
