// Unit tests for Edit images: the pure geometry (packages/pdf-sdk/src/imageedit-geometry.ts)
// and the PDFium engine (imageedit-core.ts) driven by the REAL PDFium-WASM in Node
// against fixtures/images.pdf (make-images-fixture.mjs).
// Run: node --experimental-transform-types --test tools/render-parity/verify-edit-images.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  type Mat, applyPoint, bboxOf, boxToBox, clampMove, concat, cropToUV, croppedMatrix, fitContain, flip, invert, isRealCrop,
  placeInBox, resizeBox, rotate90, translate, uvToPixels, boundPixels,
} from '../../packages/pdf-sdk/src/imageedit-geometry.ts';
import {
  type ImagePdfium, LOCKED_IN_FORM, applyImageOp, extractImage, listImageObjects, prepareCrop, renderImageUpright, renderPageWithout,
} from '../../packages/pdf-sdk/src/imageedit-core.ts';

const here = dirname(fileURLToPath(import.meta.url));
const near = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} ≈ ${b}`);
const nearBox = (a: { left: number; bottom: number; right: number; top: number }, b: typeof a, eps = 1e-6) => {
  near(a.left, b.left, eps); near(a.bottom, b.bottom, eps); near(a.right, b.right, eps); near(a.top, b.top, eps);
};
const IMG: Mat = [300, 0, 0, 200, 72, 440]; // the fixture's photo

// ── geometry ─────────────────────────────────────────────────────────────────
test('concat applies the first matrix, then the second; invert undoes', () => {
  const m = concat([2, 0, 0, 3, 0, 0], [1, 0, 0, 1, 10, 20]);
  assert.deepEqual(applyPoint(m, 1, 1), [12, 23]);
  const back = concat(IMG, invert(IMG));
  [1, 0, 0, 1, 0, 0].forEach((v, i) => near(back[i], v));
});

test('bboxOf / placeInBox move + resize keep orientation', () => {
  nearBox(bboxOf(IMG), { left: 72, bottom: 440, right: 372, top: 640 });
  const moved = translate(IMG, 50, -100);
  nearBox(bboxOf(moved), { left: 122, bottom: 340, right: 422, top: 540 });
  const r = rotate90(IMG);
  const placed = placeInBox(r, { left: 0, bottom: 0, right: 100, top: 150 });
  nearBox(bboxOf(placed), { left: 0, bottom: 0, right: 100, top: 150 });
  // still rotated: the unit square's x-axis maps to a vertical page direction
  near(placed[0], 0); near(Math.abs(placed[1]), 150);
  nearBox(bboxOf(concat(IMG, boxToBox(bboxOf(IMG), bboxOf(IMG)))), bboxOf(IMG));
});

test('rotate90 turns the box about its centre; four turns = identity', () => {
  const b = bboxOf(rotate90(IMG));
  nearBox(b, { left: 122, bottom: 390, right: 322, top: 690 }, 1e-9);
  let m = IMG;
  for (let i = 0; i < 4; i++) m = rotate90(m);
  m.forEach((v, i) => near(v, IMG[i], 1e-9));
  // clockwise: the image's top edge (v=1) ends up on the right
  const [x] = applyPoint(rotate90(IMG, true), 0.5, 1);
  assert.ok(x > 300, 'top edge → right side');
});

test('flip mirrors in place; twice = identity', () => {
  const h = flip(IMG, 'h');
  nearBox(bboxOf(h), bboxOf(IMG));
  assert.ok(h[0] < 0, 'u axis reversed');
  flip(h, 'h').forEach((v, i) => near(v, IMG[i]));
  const v = flip(IMG, 'v');
  assert.ok(v[3] < 0, 'v axis reversed');
});

test('resizeBox: corners keep aspect (Shift frees), opposite corner stays, min size', () => {
  const box = { left: 0, bottom: 0, right: 300, top: 200 };
  const se = resizeBox(box, 'se', 60, -10);
  near(se.left, 0); near(se.top, 200);
  near((se.right - se.left) / (se.top - se.bottom), 1.5);
  near(se.right, 360);
  const free = resizeBox(box, 'se', 60, -10, true);
  nearBox(free, { left: 0, bottom: -10, right: 360, top: 200 });
  const nw = resizeBox(box, 'nw', 30, 0);
  near(nw.right, 300); near(nw.bottom, 0);
  near((nw.right - nw.left) / (nw.top - nw.bottom), 1.5);
  const tiny = resizeBox(box, 'se', -1000, 1000);
  assert.ok(tiny.right - tiny.left >= 4 && tiny.top - tiny.bottom >= 4, 'never collapses');
  const e = resizeBox(box, 'e', 20, 99);
  nearBox(e, { left: 0, bottom: 0, right: 320, top: 200 });
});

test('cropToUV / croppedMatrix: the kept part stays exactly where it was (any rotation)', () => {
  const crop = { left: 122, bottom: 490, right: 322, top: 590 };
  for (const m of [IMG, rotate90(IMG), flip(IMG, 'h'), flip(rotate90(IMG, false), 'v')]) {
    const b = bboxOf(m);
    const c = { left: b.left + 20, bottom: b.bottom + 30, right: b.right - 40, top: b.top - 10 };
    const uv = cropToUV(m, c);
    nearBox(bboxOf(croppedMatrix(m, uv)), c, 1e-6);
  }
  const uv = cropToUV(IMG, crop);
  near(uv.u0, 50 / 300); near(uv.u1, 250 / 300); near(uv.v0, 50 / 200); near(uv.v1, 150 / 200);
  assert.ok(isRealCrop(uv));
  assert.equal(isRealCrop({ u0: 0, v0: 0, u1: 1, v1: 1 }), false);
  // crop larger than the image is clamped to it
  const all = cropToUV(IMG, { left: 0, bottom: 0, right: 999, top: 999 });
  assert.deepEqual(all, { u0: 0, v0: 0, u1: 1, v1: 1 });
});

test('uvToPixels: v is up, pixel rows are top-down; never empty', () => {
  assert.deepEqual(uvToPixels({ u0: 0.25, v0: 0.5, u1: 0.75, v1: 1 }, 400, 200), { x: 100, y: 0, w: 200, h: 100 });
  assert.deepEqual(uvToPixels({ u0: 0, v0: 0, u1: 0.001, v1: 0.001 }, 10, 10), { x: 0, y: 9, w: 1, h: 1 });
});

test('fitContain keeps aspect, centred, upright', () => {
  const m = fitContain({ left: 0, bottom: 0, right: 300, top: 200 }, 1);
  assert.deepEqual(m, [200, 0, 0, 200, 50, 0]);
  const w = fitContain({ left: 0, bottom: 0, right: 300, top: 200 }, 3);
  assert.deepEqual(w, [300, 0, 0, 100, 0, 50]);
});

test('clampMove keeps part of the image on the page', () => {
  const page = { left: 0, bottom: 0, right: 612, top: 792 };
  const box = { left: 72, bottom: 440, right: 372, top: 640 };
  assert.deepEqual(clampMove(box, 10, 10, page), [10, 10]);
  const [dx] = clampMove(box, 5000, 0, page);
  near(box.left + dx, 612 - 24);
  const [, dy] = clampMove(box, 0, -5000, page);
  near(box.top + dy, 24);
});

test('boundPixels caps area and side', () => {
  assert.deepEqual(boundPixels(100, 50, 1e6, 8192), { width: 100, height: 50, scale: 1 });
  const b = boundPixels(20000, 10000, 24e6, 8192);
  assert.ok(b.width <= 8192 && b.width * b.height <= 24e6 + 20000);
});

// ── engine (real PDFium-WASM) ────────────────────────────────────────────────
const req = createRequire(join(here, '../../packages/pdf-sdk/package.json'));
const pdfiumEntry = req.resolve('@embedpdf/pdfium');
const { init } = await import(pdfiumEntry.replace(/index\.cjs$/, 'index.js'));
const p = (await init({ wasmBinary: readFileSync(join(dirname(pdfiumEntry), 'pdfium.wasm')) })) as ImagePdfium & Record<string, (...a: number[]) => number>;
(p as unknown as { PDFiumExt_Init(): void }).PDFiumExt_Init();
const fixture = readFileSync(join(here, 'fixtures/images.pdf'));

function open(bytes: Uint8Array, pageIndex = 0) {
  const m = p.pdfium;
  const ptr = m._malloc(bytes.length);
  m.HEAPU8.set(bytes, ptr);
  const doc = p.FPDF_LoadMemDocument(ptr, bytes.length, '' as unknown as number);
  const page = p.FPDF_LoadPage(doc, pageIndex);
  const save = () => {
    assert.ok(p.FPDFPage_GenerateContent(page));
    const w = p.PDFiumExt_OpenFileWriter();
    p.FPDF_SaveAsCopy(doc, w, 2);
    const n = p.PDFiumExt_GetFileWriterSize(w);
    const b = m._malloc(n);
    p.PDFiumExt_GetFileWriterData(w, b, n);
    const out = m.HEAPU8.slice(b, b + n);
    m._free(b);
    p.PDFiumExt_CloseFileWriter(w);
    return out;
  };
  const close = () => { p.FPDF_ClosePage(page); p.FPDF_CloseDocument(doc); m._free(ptr); };
  return { doc, page, save, close };
}

test('engine: lists the two page images with bounds, pixels, filters', () => {
  const o = open(fixture);
  const imgs = listImageObjects(p, o.page);
  o.close();
  assert.equal(imgs.length, 2);
  const [photo, logo] = imgs;
  nearBox(photo, { left: 72, bottom: 440, right: 372, top: 640 }, 0.01);
  assert.deepEqual([photo.pixelWidth, photo.pixelHeight], [600, 400]);
  assert.deepEqual(photo.filters, ['DCTDecode']);
  nearBox(logo, { left: 380, bottom: 120, right: 540, top: 280 }, 0.01);
  assert.equal(photo.locked, undefined);
});

test('engine: an image inside a form XObject is listed as locked, with a plain reason', () => {
  const o = open(fixture, 1);
  const imgs = listImageObjects(p, o.page);
  o.close();
  assert.equal(imgs.length, 1);
  assert.equal(imgs[0].locked, LOCKED_IN_FORM);
  assert.equal(imgs[0].formChild, 0);
});

test('engine: move, delete, replace round-trip through save', () => {
  let o = open(fixture);
  const [photo] = listImageObjects(p, o.page);
  applyImageOp(p, o.doc, o.page, { kind: 'matrix', index: photo.index, matrix: translate(photo.matrix, 50, -100) });
  let bytes = o.save();
  o.close();
  o = open(bytes);
  let imgs = listImageObjects(p, o.page);
  nearBox(imgs[0], { left: 122, bottom: 340, right: 422, top: 540 }, 0.01);
  applyImageOp(p, o.doc, o.page, { kind: 'delete', index: imgs[1].index });
  bytes = o.save();
  o.close();
  o = open(bytes);
  imgs = listImageObjects(p, o.page);
  assert.equal(imgs.length, 1, 'logo deleted');
  const png = readFileSync(join(here, 'fixtures/images.pdf')); // not an image → engine refuses
  assert.throws(() => applyImageOp(p, o.doc, o.page, { kind: 'replace', index: imgs[0].index, data: png, mime: 'image/png' }), /PNG or JPEG/);
  o.close();
});

test('engine: crop keeps the visible part in place and removes the rest', () => {
  const o = open(fixture);
  const [photo] = listImageObjects(p, o.page);
  const crop = { left: 122, bottom: 490, right: 322, top: 590 };
  const c = prepareCrop(p, o.doc, o.page, photo.index, cropToUV(photo.matrix, crop));
  assert.deepEqual([c.pixels.width, c.pixels.height], [400, 200]);
  assert.equal(c.photo, true);
  nearBox(bboxOf(c.matrix), crop, 0.01);
  applyImageOp(p, o.doc, o.page, { kind: 'crop', index: photo.index, uv: cropToUV(photo.matrix, crop) });
  const [after] = listImageObjects(p, o.page);
  nearBox(after, crop, 0.05);
  assert.deepEqual([after.pixelWidth, after.pixelHeight], [400, 200]);
  o.close();
});

test('engine: upright render has the alpha; extract returns the original JPEG bytes', () => {
  const o = open(fixture);
  const [photo, logo] = listImageObjects(p, o.page);
  const r = renderImageUpright(p, o.doc, o.page, p.FPDFPage_GetObject(o.page, logo.index));
  assert.deepEqual([r.width, r.height], [320, 320]);
  assert.equal(r.rgba[3], 0, 'transparent corner');
  assert.equal(r.rgba[(160 * 320 + 160) * 4 + 3], 255, 'opaque centre');
  const ex = extractImage(p, o.doc, o.page, photo.index);
  assert.equal(ex.kind, 'jpeg');
  const bytes = (ex as { bytes: Uint8Array }).bytes;
  assert.deepEqual([bytes[0], bytes[1], bytes[2]], [0xff, 0xd8, 0xff]);
  const bg = renderPageWithout(p, o.page, 306, photo.index);
  const at = (x: number, y: number) => bg.rgba[(y * bg.width + x) * 4];
  assert.equal(at(100, 200), 255, 'photo hidden in the drag background');
  o.close();
});
