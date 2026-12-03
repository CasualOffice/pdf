// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0
//
// Unit tests for the page tools (wave 2): page numbers, split by bookmarks /
// size / in half, N-up, booklet, resize, blank-page scoring, alternate & mix,
// attachments. Engines are pure bytes-in/bytes-out; outputs are read back with
// pdf-lib and (for text placement) PyMuPDF.
//
//   node --experimental-transform-types --test tools/render-parity/verify-page-tools-2.test.ts
//
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PDFDocument, PDFName, PDFDict, PDFArray, PDFString, StandardFonts, degrees, rgb } from 'pdf-lib';
import { planPageNumbers, addPageNumbers, formatPageNumber } from '../../packages/pdf-sdk/src/page-furniture.ts';
import { readBookmarks, planByBookmarks, groupBySize, splitBySize, halfBoxes, splitPagesInHalf, maxBookmarkLevel } from '../../packages/pdf-sdk/src/tools/split-more.ts';
import { nupCells, nupGrid, placeInCell, nUp, bookletOrder, booklet, resizeTransform, resizePages, PAPER } from '../../packages/pdf-sdk/src/tools/layout.ts';
import { inkRatio, blankPages, mixOrder, duplexSides, alternateMix, removePages } from '../../packages/pdf-sdk/src/tools/pages-mix.ts';
import { listAttachments, updateAttachments, extractAttachment, uniqueName } from '../../packages/pdf-sdk/src/tools/attachments.ts';

/** n pages, each with "P<i>" drawn near the top-left, width encodes the index. */
async function makePdf(n: number, opts: { size?: [number, number]; rotate?: number } = {}): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < n; i++) {
    const p = doc.addPage(opts.size ?? [300, 400]);
    p.drawText(`P${i + 1}`, { x: 20, y: (opts.size?.[1] ?? 400) - 40, size: 18, font });
    if (opts.rotate) p.setRotation(degrees(opts.rotate));
  }
  return doc.save();
}

const tmp = mkdtempSync(join(tmpdir(), 'pt2-'));
let k = 0;
/** PyMuPDF: per page, words with their bbox in DISPLAYED coords (top-left origin). */
function words(bytes: Uint8Array): { w: number; h: number; words: [number, number, number, number, string][] }[] {
  const f = join(tmp, `f${k++}.pdf`);
  writeFileSync(f, bytes);
  const out = execFileSync('python3', ['-c', `
import fitz, json, sys
d = fitz.open(sys.argv[1])
def disp(p, x):
    r = fitz.Rect(x[:4]) * p.rotation_matrix
    return [r.x0, r.y0, r.x1, r.y1, x[4]]
print(json.dumps([{"w": p.rect.width, "h": p.rect.height, "words": [disp(p, x) for x in p.get_text("words")]} for p in d]))
`, f], { cwd: tmp }).toString();
  return JSON.parse(out);
}

// ─── Page numbers ───────────────────────────────────────────────────────────

test('page numbers: format tokens', () => {
  assert.equal(formatPageNumber('Page {n} of {p}', 3, 10), 'Page 3 of 10');
  assert.equal(formatPageNumber('{page}/{pages}', 1, 2), '1/2');
  assert.equal(formatPageNumber('', 7, 9), '7');
});

test('page numbers: plan — skip first, range, first number, {p}, facing mirror', () => {
  const sizes = Array.from({ length: 6 }, () => ({ vw: 600, vh: 800 }));
  const m = (t: string) => t.length * 5;
  const plan = planPageNumbers(sizes, { skipFirst: 1, pages: [1, 2, 3, 4, 5], firstNumber: 1, format: '{n}/{p}', position: 'bottom-right', facing: true, margin: 20 }, m);
  assert.deepEqual(plan.map((s) => s.pageIndex), [1, 2, 3, 4]);
  assert.deepEqual(plan.map((s) => s.text), ['1/4', '2/4', '3/4', '4/4']);
  // page 2 (even) → mirrored to the left; page 3 (odd) → right.
  assert.equal(plan[0]!.u, 20);
  assert.equal(plan[1]!.u, 600 - 20 - 15);
  assert.equal(plan[0]!.v, 20);
  const top = planPageNumbers(sizes, { position: 'top-center', fontSize: 10, margin: 30 }, m)[0]!;
  assert.equal(top.u, (600 - 5) / 2);
  assert.ok(Math.abs(top.v - (800 - 30 - 7.2)) < 1e-9);
});

test('page numbers: real output lands where planned (incl. /Rotate 90)', async () => {
  const src = await makePdf(3);
  const { bytes, numbered } = await addPageNumbers(src, { position: 'bottom-center', format: 'Page {n} of {p}', skipFirst: 1, fontSize: 12, margin: 20 });
  assert.equal(numbered, 2);
  const w = words(bytes);
  assert.ok(!w[0]!.words.some((x) => x[4] === 'Page'), 'page 1 skipped');
  const p2 = w[1]!.words.filter((x) => x[4] !== 'P2').map((x) => x[4]).join(' ');
  assert.equal(p2, 'Page 1 of 2');
  const y = w[1]!.words.find((x) => x[4] === 'Page')![3];
  assert.ok(y > 400 - 20 - 4 && y <= 400 - 20 + 4, `bottom margin baseline ~20pt (got bottom ${y})`);

  const rot = await makePdf(1, { rotate: 90 });
  const r = await addPageNumbers(rot, { position: 'bottom-right', margin: 20 });
  const rw = words(r.bytes)[0]!;
  assert.equal(rw.w, 400, 'rotated page displays landscape');
  const num = rw.words.find((x) => x[4] === '1')!;
  assert.ok(num[2] > rw.w - 30 && num[3] > rw.h - 30, `number at displayed bottom-right (${num})`);
});

test('page numbers: nothing to number → plain error', async () => {
  await assert.rejects(addPageNumbers(await makePdf(2), { skipFirst: 5 }), /No pages match/);
});

// ─── Split: bookmarks ───────────────────────────────────────────────────────

async function withOutline(n: number): Promise<Uint8Array> {
  const doc = await PDFDocument.load(await makePdf(n));
  const ctx = doc.context;
  const pages = doc.getPages();
  const outlineRef = ctx.nextRef();
  const mk = (title: string, page: number, extra: Record<string, unknown> = {}) => ({ title, page, ref: ctx.nextRef(), extra });
  const ch1 = mk('Intro', 1), ch2 = mk('Chapter: Two', 3), sec = mk('Section 2.1', 4), ch3 = mk('Named', 6);
  // Named destination for ch3 via /Names /Dests.
  const dests = ctx.obj({ Names: [PDFString.of('chap3'), ctx.obj([pages[5]!.ref, PDFName.of('Fit')])] });
  doc.catalog.set(PDFName.of('Names'), ctx.obj({ Dests: dests }));
  const item = (b: ReturnType<typeof mk>, parent: unknown, prev?: ReturnType<typeof mk>, next?: ReturnType<typeof mk>, kids?: ReturnType<typeof mk>[]) => {
    const d: Record<string, unknown> = { Title: PDFString.of(b.title), Parent: parent };
    if (b.title === 'Named') d.Dest = PDFString.of('chap3');
    else d.Dest = ctx.obj([pages[b.page - 1]!.ref, PDFName.of('XYZ'), null, null, null]);
    if (prev) d.Prev = prev.ref;
    if (next) d.Next = next.ref;
    if (kids?.length) { d.First = kids[0]!.ref; d.Last = kids[kids.length - 1]!.ref; d.Count = kids.length; }
    ctx.assign(b.ref, ctx.obj(d as never));
  };
  item(ch1, outlineRef, undefined, ch2);
  item(ch2, outlineRef, ch1, ch3, [sec]);
  item(sec, ch2.ref);
  item(ch3, outlineRef, ch2);
  ctx.assign(outlineRef, ctx.obj({ Type: 'Outlines', First: ch1.ref, Last: ch3.ref, Count: 3 }));
  doc.catalog.set(PDFName.of('Outlines'), outlineRef);
  return doc.save();
}

test('split by bookmarks: read outline (explicit + named dests), plan levels', async () => {
  const src = await withOutline(8);
  const { bookmarks, pageCount } = await readBookmarks(src);
  assert.equal(pageCount, 8);
  assert.deepEqual(bookmarks.map((b) => [b.title, b.level, b.pageIndex]), [['Intro', 1, 0], ['Chapter: Two', 1, 2], ['Section 2.1', 2, 3], ['Named', 1, 5]]);
  assert.equal(maxBookmarkLevel(bookmarks), 2);
  const top = planByBookmarks(bookmarks, 1, 8, 'book');
  assert.deepEqual(top.map((f) => f.pages), [[0, 1], [2, 3, 4], [5, 6, 7]]);
  assert.equal(top[1]!.name, 'book-02-Chapter_ Two.pdf');
  const l2 = planByBookmarks(bookmarks, 2, 8, 'book');
  assert.deepEqual(l2.map((f) => f.pages), [[0, 1], [2], [3, 4], [5, 6, 7]]);
  // Front matter before the first bookmark.
  const fm = planByBookmarks([{ title: 'A', level: 1, pageIndex: 2 }], 1, 4, 'x');
  assert.deepEqual(fm.map((f) => [f.name, f.pages]), [['x-01-front matter.pdf', [0, 1]], ['x-02-A.pdf', [2, 3]]]);
  assert.deepEqual(planByBookmarks([], 1, 4, 'x'), []);
});

// ─── Split: size ────────────────────────────────────────────────────────────

test('split by size: greedy grouping', () => {
  assert.deepEqual(groupBySize([3, 3, 3, 3], 7), [[0, 1], [2, 3]]);
  assert.deepEqual(groupBySize([10, 1, 1], 5), [[0], [1, 2]]);
  assert.deepEqual(groupBySize([1, 1, 1], 100, 2), [[0, 1, 2]]);
});

test('split by size: every real output under the target (pages with unique images)', async () => {
  const doc = await PDFDocument.create();
  for (let i = 0; i < 6; i++) {
    // Incompressible noise image per page (~30 KB) so pages have real weight.
    const p = doc.addPage([200, 200]);
    const w = 100, h = 100, data = new Uint8Array(w * h * 3);
    let s = i * 7919 + 1;
    for (let j = 0; j < data.length; j++) { s = (s * 1103515245 + 12345) & 0x7fffffff; data[j] = s >> 16; }
    const img = doc.context.register(doc.context.stream(data, { Type: 'XObject', Subtype: 'Image', Width: w, Height: h, ColorSpace: 'DeviceRGB', BitsPerComponent: 8 }));
    p.node.setXObject(PDFName.of('Im0'), img);
    p.pushOperators(...[]);
    p.drawRectangle({ x: 0, y: 0, width: 10, height: 10, color: rgb(0, 0, 0) });
  }
  const src = await doc.save();
  const target = 75 * 1024;
  const { outputs, oversized } = await splitBySize(src, target, 'big');
  assert.equal(oversized.length, 0);
  assert.ok(outputs.length >= 3, `split into ${outputs.length}`);
  for (const o of outputs) assert.ok(o.bytes.length <= target, `${o.name} ${o.bytes.length} ≤ ${target}`);
  const total = outputs.reduce((a, o) => a + o.pageCount, 0);
  assert.equal(total, 6);
  assert.match(outputs[0]!.name, /^big-part01-p1(-\d+)?\.pdf$/);
});

// ─── Split: in half ─────────────────────────────────────────────────────────

test('split in half: boxes honour /Rotate', () => {
  const box = { x: 10, y: 20, width: 200, height: 100 };
  assert.deepEqual(halfBoxes(box, 0, 'vertical'), [{ x: 10, y: 20, width: 100, height: 100 }, { x: 110, y: 20, width: 100, height: 100 }]);
  assert.deepEqual(halfBoxes(box, 0, 'horizontal'), [{ x: 10, y: 70, width: 200, height: 50 }, { x: 10, y: 20, width: 200, height: 50 }]);
  // /Rotate 90 (clockwise): visual left = page-space BOTTOM half.
  const [l] = halfBoxes(box, 90, 'vertical');
  assert.deepEqual(l, { x: 10, y: 20, width: 200, height: 50 });
  assert.deepEqual(halfBoxes(box, 0, 'vertical', true)[0], { x: 110, y: 20, width: 100, height: 100 });
});

test('split in half: spread → two pages, shared content, correct text per half', async () => {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const p = doc.addPage([600, 400]);
  p.drawText('LEFT', { x: 50, y: 200, size: 20, font });
  p.drawText('RIGHT', { x: 400, y: 200, size: 20, font });
  doc.addPage([300, 400]);
  const src = await doc.save();
  const { bytes, pageCount, split } = await splitPagesInHalf(src, { direction: 'vertical', pages: [1] });
  assert.equal(split, 1);
  assert.equal(pageCount, 3);
  const w = words(bytes);
  assert.deepEqual([w[0]!.w, w[1]!.w, w[2]!.w], [300, 300, 300]);
  const visible = (pg: (typeof w)[number]) => pg.words.filter((x) => x[0] >= 0 && x[2] <= pg.w).map((x) => x[4]);
  assert.deepEqual(visible(w[0]!), ['LEFT']);
  assert.deepEqual(visible(w[1]!), ['RIGHT']);
  assert.ok(bytes.length < src.length * 1.5, 'content not duplicated');
});

// ─── N-up / booklet / resize ────────────────────────────────────────────────

test('n-up: grid + cell order', () => {
  assert.deepEqual(nupGrid(6), { cols: 3, rows: 2, landscape: true });
  const across = nupCells(200, 100, 2, 2, 'across', 0, 0);
  assert.deepEqual(across.map((c) => [c.x, c.y]), [[0, 50], [100, 50], [0, 0], [100, 0]]);
  const down = nupCells(200, 100, 2, 2, 'down', 0, 0);
  assert.deepEqual(down.map((c) => [c.x, c.y]), [[0, 50], [0, 0], [100, 50], [100, 0]]);
  assert.deepEqual(nupCells(200, 100, 2, 1, 'across-rtl', 0, 0).map((c) => c.x), [100, 0]);
  assert.throws(() => nupCells(100, 100, 3, 3, 'across', 60, 0), /margins are too large/);
});

test('n-up: placement fits + rotation lands inside the cell', () => {
  const cell = { x: 10, y: 10, w: 100, h: 100 };
  const p0 = placeInCell(200, 100, 0, cell);
  assert.deepEqual(p0.box, { x: 10, y: 35, w: 100, h: 50 });
  for (const rot of [90, 180, 270]) {
    const p = placeInCell(200, 100, rot, cell);
    // Map native corners through translate·rotate·scale; must cover p.box.
    const th = (p.rotate * Math.PI) / 180;
    const pts = [[0, 0], [200, 0], [0, 100], [200, 100]].map(([u, v]) => {
      const x = u! * p.xScale, y = v! * p.yScale;
      return [p.x + x * Math.cos(th) - y * Math.sin(th), p.y + x * Math.sin(th) + y * Math.cos(th)];
    });
    const xs = pts.map((q) => q[0]!), ys = pts.map((q) => q[1]!);
    const near = (a: number, b: number) => Math.abs(a - b) < 1e-6;
    assert.ok(near(Math.min(...xs), p.box.x) && near(Math.max(...xs), p.box.x + p.box.w), `rot ${rot} x`);
    assert.ok(near(Math.min(...ys), p.box.y) && near(Math.max(...ys), p.box.y + p.box.h), `rot ${rot} y`);
    if (rot % 180) assert.deepEqual([p.box.w, p.box.h], [50, 100]);
  }
});

test('n-up: 4 per sheet on 6 pages → 2 sheets, text order preserved', async () => {
  const { bytes, sheets } = await nUp(await makePdf(6), { perSheet: 4, border: true });
  assert.equal(sheets, 2);
  const w = words(bytes);
  assert.equal(w.length, 2);
  const order = (pg: (typeof w)[number]) => pg.words.filter((x) => /^P\d$/.test(x[4])).sort((a, b) => (Math.abs(a[1] - b[1]) > 20 ? a[1] - b[1] : a[0] - b[0])).map((x) => x[4]);
  assert.deepEqual(order(w[0]!), ['P1', 'P2', 'P3', 'P4']);
  assert.deepEqual(order(w[1]!), ['P5', 'P6']);
});

test('booklet: saddle-stitch order', () => {
  assert.deepEqual(bookletOrder(8), [[7, 0], [1, 6], [5, 2], [3, 4]]);
  assert.deepEqual(bookletOrder(5), [[null, 0], [1, null], [null, 2], [3, 4]]);
  assert.deepEqual(bookletOrder(4, true), [[0, 3], [2, 1]]);
});

test('booklet: 6 pages → 4 sides with 2 blanks', async () => {
  const { bytes, sides, blanks } = await booklet(await makePdf(6));
  assert.equal(sides, 4);
  assert.equal(blanks, 2);
  const w = words(bytes);
  assert.equal(w[0]!.w, 600);
  // Sheet 1 front = [blank(8), P1]: P1 on the right half.
  const p1 = w[0]!.words.find((x) => x[4] === 'P1')!;
  assert.ok(p1[0] > 300, 'P1 on the right of the first side');
});

test('resize: transform maths', () => {
  const t = resizeTransform({ x: 0, y: 0, width: 612, height: 792 }, 0, PAPER.a4!, 'fit', true);
  assert.ok(Math.abs(t.nativeW - 595.28) < 1e-6);
  assert.ok(Math.abs(t.m[0] - 595.28 / 612) < 1e-9);
  // Landscape page keeps landscape when keepOrientation.
  const l = resizeTransform({ x: 0, y: 0, width: 792, height: 612 }, 0, PAPER.a4!, 'fit', true);
  assert.ok(l.nativeW > l.nativeH);
  // Rotated page: native dims swap.
  const r = resizeTransform({ x: 0, y: 0, width: 612, height: 792 }, 90, PAPER.a4!, 'fit', true);
  // Native portrait under /Rotate 90 displays landscape → stays landscape (A4 landscape), native portrait.
  assert.ok(r.nativeW < r.nativeH && Math.abs(r.nativeH - 841.89) < 1e-6);
  const s = resizeTransform({ x: 0, y: 0, width: 100, height: 100 }, 0, { width: 200, height: 400 }, 'stretch', false);
  assert.deepEqual(s.m, [2, 0, 0, 4, 0, 0]);
});

test('resize: Letter → A4, text + annotation move with content', async () => {
  const doc = await PDFDocument.load(await makePdf(2, { size: [612, 792] }));
  const page = doc.getPages()[0]!;
  const annot = doc.context.obj({ Type: 'Annot', Subtype: 'Square', Rect: [100, 100, 200, 200] });
  page.node.set(PDFName.of('Annots'), doc.context.obj([doc.context.register(annot)]));
  const { bytes, resized } = await resizePages(await doc.save(), { ...PAPER.a4!, mode: 'fit' });
  assert.equal(resized, 2);
  const out = await PDFDocument.load(bytes);
  const p = out.getPages()[0]!;
  assert.ok(Math.abs(p.getWidth() - 595.28) < 0.01 && Math.abs(p.getHeight() - 841.89) < 0.01);
  const rect = (p.node.Annots()!.lookup(0, PDFDict).lookup(PDFName.of('Rect'), PDFArray)).asArray().map((n) => Number(n.toString()));
  const s = 595.28 / 612;
  const dy = (841.89 - 792 * s) / 2;
  assert.ok(Math.abs(rect[0]! - 100 * s) < 0.01 && Math.abs(rect[1]! - (100 * s + dy)) < 0.01, `rect ${rect}`);
  const w = words(bytes)[0]!;
  const t = w.words.find((x) => x[4] === 'P1')!;
  assert.ok(Math.abs(t[0] - 20 * s) < 1, `text x scaled (${t[0]})`);
});

// ─── Blank pages / mix ──────────────────────────────────────────────────────

test('blank: ink ratio — white, tinted paper, text, border noise', () => {
  const img = (w: number, h: number, fill: number[]) => { const a = new Uint8ClampedArray(w * h * 4); for (let i = 0; i < w * h; i++) a.set(fill, i * 4); return a; };
  const white = img(100, 100, [255, 255, 255, 255]);
  assert.equal(inkRatio(white, 100, 100), 0);
  const cream = img(100, 100, [240, 230, 200, 255]);
  assert.equal(inkRatio(cream, 100, 100), 0, 'tinted paper is still blank');
  const text = img(100, 100, [255, 255, 255, 255]);
  for (let y = 40; y < 45; y++) for (let x = 20; x < 80; x++) text.set([0, 0, 0, 255], (y * 100 + x) * 4);
  assert.ok(inkRatio(text, 100, 100) > 0.02);
  const edge = img(100, 100, [255, 255, 255, 255]);
  for (let y = 0; y < 100; y++) for (let x = 0; x < 3; x++) edge.set([0, 0, 0, 255], (y * 100 + x) * 4);
  assert.equal(inkRatio(edge, 100, 100), 0, 'scanner edge shadow ignored');
  assert.deepEqual(blankPages([0, 0.5, 0.0005, 0], 0.001, new Set([4])), [1, 3]);
});

test('remove pages: refuses to remove all; removes the rest', async () => {
  const src = await makePdf(3);
  await assert.rejects(removePages(src, [1, 2, 3]), /Keep at least one/);
  const r = await removePages(src, [2]);
  assert.equal(r.pageCount, 2);
  assert.deepEqual(words(r.bytes).map((p) => p.words[0]![4]), ['P1', 'P3']);
});

test('alternate & mix: order maths', () => {
  assert.deepEqual(mixOrder(3, 3), [['a', 0], ['b', 0], ['a', 1], ['b', 1], ['a', 2], ['b', 2]]);
  assert.deepEqual(mixOrder(2, 2, { reverseB: true }), [['a', 0], ['b', 1], ['a', 1], ['b', 0]]);
  assert.deepEqual(mixOrder(1, 3), [['a', 0], ['b', 0], ['b', 1], ['b', 2]]);
  assert.deepEqual(mixOrder(4, 2, { takeA: 2 }), [['a', 0], ['a', 1], ['b', 0], ['a', 2], ['a', 3], ['b', 1]]);
  assert.deepEqual(duplexSides(5), { fronts: [0, 1, 2], backs: [3, 4] });
});

test('alternate & mix: duplex scan (fronts then reversed backs) → reading order', async () => {
  // Scan: fronts 1,3,5 then backs scanned reversed: 6,4,2.
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const n of [1, 3, 5, 6, 4, 2]) doc.addPage([200, 200]).drawText(`P${n}`, { x: 20, y: 150, size: 18, font });
  const { bytes, pageCount } = await alternateMix(await doc.save(), null, { reverseB: true });
  assert.equal(pageCount, 6);
  assert.deepEqual(words(bytes).map((p) => p.words[0]![4]), ['P1', 'P2', 'P3', 'P4', 'P5', 'P6']);
  const two = await alternateMix(await makePdf(2), await makePdf(3));
  assert.equal(two.pageCount, 5);
});

// ─── Attachments ────────────────────────────────────────────────────────────

test('attachments: add, list, extract, delete (really gone from the bytes)', async () => {
  const src = await makePdf(1);
  assert.deepEqual(await listAttachments(src), []);
  const data = new TextEncoder().encode('hello,world\n1,2\n'.repeat(50));
  const a = await updateAttachments(src, { add: [{ name: 'data.csv', bytes: data, mimeType: 'text/csv', description: 'Numbers' }, { name: 'data.csv', bytes: new Uint8Array([1, 2, 3]) }] });
  assert.deepEqual(a.added, ['data.csv', 'data (2).csv']);
  const list = await listAttachments(a.bytes);
  assert.deepEqual(list.map((x) => [x.name, x.size, x.mimeType]), [['data (2).csv', 3, null], ['data.csv', data.length, 'text/csv']]);
  assert.equal(list[1]!.description, 'Numbers');
  const ex = await extractAttachment(a.bytes, 'data.csv');
  assert.deepEqual(ex.bytes, data);
  // pdf-lib sees it too (interop).
  const viaLib = await PDFDocument.load(a.bytes);
  assert.ok(viaLib.catalog.lookup(PDFName.of('Names'), PDFDict).has(PDFName.of('EmbeddedFiles')));
  const d = await updateAttachments(a.bytes, { remove: ['data.csv'] });
  assert.equal(d.removed, 1);
  assert.deepEqual((await listAttachments(d.bytes)).map((x) => x.name), ['data (2).csv']);
  assert.ok(d.bytes.length < a.bytes.length - 50, 'stream garbage-collected');
  const e = await updateAttachments(d.bytes, { remove: ['data (2).csv'] });
  assert.deepEqual(await listAttachments(e.bytes), []);
  assert.ok(!(await PDFDocument.load(e.bytes)).catalog.has(PDFName.of('AF')));
});

test('attachments: reads a /Kids name tree and pdf-lib-made attachments', async () => {
  const doc = await PDFDocument.create();
  doc.addPage();
  await doc.attach(new Uint8Array([9, 9]), 'lib.bin', { mimeType: 'application/octet-stream' });
  const bytes = await doc.save();
  const l = await listAttachments(bytes);
  assert.deepEqual(l.map((x) => x.name), ['lib.bin']);
  // Rewrap into a Kids tree.
  const d2 = await PDFDocument.load(bytes);
  const ef = d2.catalog.lookup(PDFName.of('Names'), PDFDict).lookup(PDFName.of('EmbeddedFiles'), PDFDict);
  const names = ef.get(PDFName.of('Names'));
  ef.delete(PDFName.of('Names'));
  ef.set(PDFName.of('Kids'), d2.context.obj([d2.context.register(d2.context.obj({ Names: names, Limits: [PDFString.of('lib.bin'), PDFString.of('lib.bin')] }))]));
  const kids = await d2.save();
  assert.deepEqual((await listAttachments(kids)).map((x) => x.name), ['lib.bin']);
  const added = await updateAttachments(kids, { add: [{ name: 'b.txt', bytes: new Uint8Array([65]) }] });
  assert.deepEqual((await listAttachments(added.bytes)).map((x) => x.name), ['b.txt', 'lib.bin']);
  assert.equal(uniqueName('a', new Set(['a', 'a (2)'])), 'a (3)');
});
