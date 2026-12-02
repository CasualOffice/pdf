// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0
//
// Unit tests for the Split PDF engine (packages/pdf-sdk/src/tools/split.ts):
// range parsing + messages, planning per mode, real output page counts, rotation
// + box preservation, abort, ZIP packing, and a 500-page timing budget.
//
//   node --experimental-transform-types --test tools/render-parity/verify-tool-split.test.ts
//
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFDocument, degrees } from 'pdf-lib';
import { createRequire } from 'node:module';
import {
  parseRanges,
  planSplit,
  splitPdf,
  zipFiles,
  everyNPages,
  SplitError,
} from '../../packages/pdf-sdk/src/tools/split.ts';

const here = dirname(fileURLToPath(import.meta.url));
// fflate is an SDK dependency (not hoisted to the root) — resolve it from there.
const { unzipSync } = createRequire(resolve(here, '../../packages/pdf-sdk/package.json'))('fflate') as typeof import('fflate');

async function makePdf(n: number): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < n; i++) doc.addPage([200 + i, 300]); // width encodes the source page
  return doc.save();
}
const widths = async (bytes: Uint8Array) => (await PDFDocument.load(bytes)).getPages().map((p) => Math.round(p.getWidth()) - 200);

const ok = (input: string, count: number) => {
  const r = parseRanges(input, count);
  assert.ok(r.ok, `expected ok for "${input}": ${!r.ok ? r.error : ''}`);
  return r.ranges;
};
const err = (input: string, count: number) => {
  const r = parseRanges(input, count);
  assert.ok(!r.ok, `expected error for "${input}"`);
  return r.error;
};

test('parseRanges: singles, ranges, open ends, whitespace, dashes', () => {
  assert.deepEqual(ok('1-3, 5, 8-', 10), [{ from: 1, to: 3 }, { from: 5, to: 5 }, { from: 8, to: 10 }]);
  assert.deepEqual(ok(' -2 ;4 - 6,', 10), [{ from: 1, to: 2 }, { from: 4, to: 6 }]);
  assert.deepEqual(ok('2–4', 10), [{ from: 2, to: 4 }]); // en dash
  assert.deepEqual(ok('9-last', 10), [{ from: 9, to: 10 }]);
  assert.deepEqual(ok('end', 7), [{ from: 7, to: 7 }]);
  assert.deepEqual(ok('3-3', 5), [{ from: 3, to: 3 }]);
  assert.deepEqual(ok('1-2,1-2', 5), [{ from: 1, to: 2 }, { from: 1, to: 2 }]);
});

test('parseRanges: plain-language errors', () => {
  assert.match(err('', 5), /at least one page/);
  assert.match(err(' , ,', 5), /at least one page/);
  assert.match(err('0', 5), /start at 1/);
  assert.match(err('12', 10), /Page 12 doesn't exist — this PDF has 10 pages/);
  assert.match(err('2', 1), /this PDF has 1 page\./);
  assert.match(err('5-3', 10), /backwards — did you mean 3-5/);
  assert.match(err('abc', 10), /“abc” isn't a page number/);
  assert.match(err('1-2-3', 10), /isn't a page number/);
  assert.match(err('-', 10), /missing its page numbers/);
  assert.match(err('1.5', 10), /isn't a page number/);
});

test('planSplit: every mode', () => {
  assert.deepEqual(everyNPages(7, 3), [{ from: 1, to: 3 }, { from: 4, to: 6 }, { from: 7, to: 7 }]);
  const ranges = planSplit({ kind: 'ranges', ranges: ok('1-3, 5, 8-', 10) }, 10, 'report');
  assert.deepEqual(ranges.map((f) => f.name), ['report-p1-3.pdf', 'report-p5.pdf', 'report-p8-10.pdf']);
  assert.deepEqual(ranges[2]!.pages, [7, 8, 9]);
  const merged = planSplit({ kind: 'ranges', ranges: ok('4-5, 1', 10), mergeAll: true }, 10, 'report');
  assert.deepEqual(merged, [{ name: 'report-merged.pdf', pages: [3, 4, 0] }]);
  const extract = planSplit({ kind: 'extract', ranges: ok('5, 1-2, 2', 10) }, 10, 'r');
  assert.deepEqual(extract, [{ name: 'r-extracted.pdf', pages: [0, 1, 4] }]);
  assert.equal(planSplit({ kind: 'each' }, 4, 'r').length, 4);
  assert.equal(planSplit({ kind: 'every', n: 2 }, 5, 'r').length, 3);
  assert.equal(planSplit({ kind: 'every', n: 99 }, 5, 'r').length, 1);
  const dup = planSplit({ kind: 'ranges', ranges: ok('1-2,1-2', 5) }, 5, 'a/b');
  assert.deepEqual(dup.map((f) => f.name), ['a_b-p1-2.pdf', 'a_b-p1-2 (2).pdf']);
});

test('splitPdf: output page counts and page order', async () => {
  const src = await makePdf(10);
  const plan = planSplit({ kind: 'ranges', ranges: ok('1-3, 5, 8-', 10) }, 10, 'x');
  const progress: number[] = [];
  const out = await splitPdf(src, plan, { onProgress: (p) => progress.push(p.done) });
  assert.deepEqual(out.map((o) => o.pageCount), [3, 1, 3]);
  assert.deepEqual(await widths(out[0]!.bytes), [0, 1, 2]);
  assert.deepEqual(await widths(out[2]!.bytes), [7, 8, 9]);
  assert.deepEqual(progress, [0, 1, 2, 3]);
  const merged = await splitPdf(src, planSplit({ kind: 'ranges', ranges: ok('4-5, 1', 10), mergeAll: true }, 10, 'x'));
  assert.deepEqual(await widths(merged[0]!.bytes), [3, 4, 0]);
});

test('splitPdf: keeps /Rotate and boxes, including inherited ones (geom fixture)', async () => {
  const geom = new Uint8Array(await readFile(resolve(here, 'fixtures/geom.pdf')));
  const srcDoc = await PDFDocument.load(geom);
  const n = srcDoc.getPageCount();
  const out = await splitPdf(geom, planSplit({ kind: 'each' }, n, 'g'));
  assert.equal(out.length, n);
  for (let i = 0; i < n; i++) {
    const a = srcDoc.getPage(i);
    const b = (await PDFDocument.load(out[i]!.bytes)).getPage(0);
    assert.equal(b.getRotation().angle, a.getRotation().angle, `rotation page ${i + 1}`);
    assert.deepEqual(b.getMediaBox(), a.getMediaBox(), `mediabox page ${i + 1}`);
    assert.deepEqual(b.getCropBox(), a.getCropBox(), `cropbox page ${i + 1}`);
  }
  // A rotation set on the page itself survives too.
  const d = await PDFDocument.create();
  d.addPage([100, 200]).setRotation(degrees(270));
  d.addPage([100, 200]);
  const [r] = await splitPdf(await d.save(), [{ name: 'r.pdf', pages: [0] }]);
  assert.equal((await PDFDocument.load(r!.bytes)).getPage(0).getRotation().angle, 270);
});

test('splitPdf: abort, bad page, unreadable input', async () => {
  const src = await makePdf(5);
  const ac = new AbortController();
  await assert.rejects(
    splitPdf(src, planSplit({ kind: 'each' }, 5, 'x'), { signal: ac.signal, onProgress: (p) => { if (p.done === 2) ac.abort(); } }),
    (e: Error) => e.name === 'AbortError',
  );
  await assert.rejects(splitPdf(src, [{ name: 'a.pdf', pages: [9] }]), (e: Error) => e instanceof SplitError && /Page 10 doesn't exist/.test(e.message));
  await assert.rejects(splitPdf(new Uint8Array([1, 2, 3]), [{ name: 'a.pdf', pages: [0] }]), (e: Error) => e instanceof SplitError && /couldn't be read/.test(e.message));
  await assert.rejects(splitPdf(src, []), SplitError);
});

test('zipFiles: entries round-trip', async () => {
  const src = await makePdf(4);
  const out = await splitPdf(src, planSplit({ kind: 'every', n: 2 }, 4, 'z'));
  const zip = await zipFiles(out);
  const entries = unzipSync(zip);
  assert.deepEqual(Object.keys(entries).sort(), ['z-p1-2.pdf', 'z-p3-4.pdf']);
  assert.equal((await PDFDocument.load(entries['z-p3-4.pdf']!)).getPageCount(), 2);
});

test('500 pages, one file per page, finishes well under budget', async () => {
  const src = await makePdf(500);
  const t0 = performance.now();
  const out = await splitPdf(src, planSplit({ kind: 'each' }, 500, 'big'));
  const zip = await zipFiles(out);
  const ms = performance.now() - t0;
  assert.equal(out.length, 500);
  assert.equal(Object.keys(unzipSync(zip)).length, 500);
  console.log(`  500-page split + zip: ${ms.toFixed(0)} ms`);
  assert.ok(ms < 20_000, `took ${ms} ms`);
});
