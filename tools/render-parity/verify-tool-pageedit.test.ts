// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0
//
// Unit tests for the page-edit tool engines (packages/pdf-sdk/src/tools/):
// crop (box math incl. /Rotate + offset MediaBox, auto-trim bounds), rotate
// (filters + cumulative /Rotate), flatten (no AcroForm fields left, annotation
// appearance drawn into content), sanitize (JS / embedded files / metadata gone
// from the BYTES, not just unlinked). Deterministic, no browser.
//
//   node --experimental-transform-types --test tools/render-parity/verify-tool-pageedit.test.ts
//
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFDocument, PDFName, PDFDict, PDFArray, PDFString, degrees, StandardFonts } from 'pdf-lib';
import { computeCropBox, contentBounds, cropPages, readPageGeometry } from '../../packages/pdf-sdk/src/tools/crop.ts';
import { selectPages, rotatePages, normAngle } from '../../packages/pdf-sdk/src/tools/rotate.ts';
import { flattenPdf, inspectFlatten, appearanceMatrix } from '../../packages/pdf-sdk/src/tools/flatten.ts';
import { inspectDocument, cleanDocument } from '../../packages/pdf-sdk/src/tools/sanitize.ts';
import { parsePageRange } from '../../packages/pdf-sdk/src/tools/pageedit-util.ts';

const here = dirname(fileURLToPath(import.meta.url));
const fixture = (n: string) => new Uint8Array(readFileSync(resolve(here, 'fixtures', n)));
const latin1 = (b: Uint8Array) => Buffer.from(b).toString('latin1');

// ── page ranges ────────────────────────────────────────────────────────────
test('parsePageRange: lists, ranges, open ranges, plain errors', () => {
  assert.deepEqual(parsePageRange('1-3, 5', 10), [1, 2, 3, 5]);
  assert.deepEqual(parsePageRange('8-', 10), [8, 9, 10]);
  assert.deepEqual(parsePageRange('3,3,1', 5), [1, 3]);
  assert.throws(() => parsePageRange('12', 5), /doesn’t exist/);
  assert.throws(() => parsePageRange('5-2', 9), /backwards/);
  assert.throws(() => parsePageRange('abc', 9), /isn’t a page/);
  assert.throws(() => parsePageRange('  ', 9), /Enter the pages/);
});

// ── crop ───────────────────────────────────────────────────────────────────
test('computeCropBox: unrotated page, fraction rect (top-left origin)', () => {
  const box = { x: 0, y: 0, width: 600, height: 800 };
  // keep the TOP half → page-space y 400..800
  assert.deepEqual(computeCropBox(box, box, 0, { rect: { x: 0, y: 0, w: 1, h: 0.5 } }), { x: 0, y: 400, width: 600, height: 400 });
});

test('computeCropBox: /Rotate 90 maps the visual top-left quarter to page space', () => {
  const box = { x: 0, y: 0, width: 612, height: 792 };
  // Visual page is 792 wide × 612 tall; its top-left corner is page-space bottom-left.
  assert.deepEqual(computeCropBox(box, box, 90, { rect: { x: 0, y: 0, w: 0.5, h: 0.5 } }), { x: 0, y: 0, width: 306, height: 396 });
  // Visual LEFT margin (20pt) on a 90° page trims page-space BOTTOM (y).
  assert.deepEqual(computeCropBox(box, box, 90, { margins: { top: 0, right: 0, bottom: 0, left: 20 } }), { x: 0, y: 20, width: 612, height: 772 });
});

test('computeCropBox: offset MediaBox origin, margins in points, clamp, too-small', () => {
  const box = { x: 36, y: 36, width: 540, height: 720 };
  assert.deepEqual(computeCropBox(box, box, 0, { margins: { top: 10, right: 0, bottom: 0, left: 20 } }), { x: 56, y: 36, width: 520, height: 710 });
  assert.equal(computeCropBox(box, box, 0, { margins: { top: 0, right: 530, bottom: 0, left: 0 } }), null);
  // a crop box larger than the media box is clamped to it
  const media = { x: 36, y: 36, width: 540, height: 720 };
  const big = { x: 0, y: 0, width: 612, height: 792 };
  assert.deepEqual(computeCropBox(big, media, 0, { rect: { x: 0, y: 0, w: 1, h: 1 } }), media);
});

test('cropPages on geom.pdf: /Rotate 90 page + offset-origin page keep geometry; reset restores', async () => {
  const src = fixture('geom.pdf');
  const { bytes, cropped } = await cropPages(src, [
    { page: 1, rect: { x: 0, y: 0, w: 0.5, h: 0.5 } },
    { page: 2, margins: { top: 10, right: 0, bottom: 0, left: 20 } },
  ]);
  assert.deepEqual(cropped, [1, 2]);
  const doc = await PDFDocument.load(bytes);
  const [p1, p2] = doc.getPages();
  assert.equal(p1.getRotation().angle, 90, '/Rotate kept');
  assert.deepEqual(p1.getCropBox(), { x: 0, y: 0, width: 306, height: 396 });
  assert.deepEqual(p1.getMediaBox(), { x: 0, y: 0, width: 612, height: 792 }, 'non-destructive: MediaBox untouched');
  assert.deepEqual(p2.getCropBox(), { x: 56, y: 36, width: 520, height: 710 });
  const geo = await readPageGeometry(bytes);
  assert.deepEqual([geo[0].width, geo[0].height, geo[0].cropped], [396, 306, true], 'visual size of a rotated crop');
  const reset = await cropPages(bytes, [{ page: 1, reset: true }, { page: 2, reset: true }]);
  const geo2 = await readPageGeometry(reset.bytes);
  assert.equal(geo2.some((g) => g.cropped), false);
});

test('cropPages: a crop that leaves too little is skipped, not applied', async () => {
  const src = fixture('sample.pdf');
  const r = await cropPages(src, [{ page: 1, rect: { x: 0.5, y: 0.5, w: 0.001, h: 0.5 } }]);
  assert.deepEqual(r.skipped, [1]);
  assert.deepEqual(r.cropped, []);
});

test('contentBounds: finds the ink box with padding; blank page → null', () => {
  const w = 100, h = 50;
  const px = new Uint8ClampedArray(w * h * 4).fill(255);
  assert.equal(contentBounds(px, w, h), null);
  for (let y = 10; y < 20; y++) for (let x = 30; x < 70; x++) px.set([0, 0, 0, 255], (y * w + x) * 4);
  const r = contentBounds(px, w, h, { pad: 0 })!;
  assert.deepEqual([r.x, r.y, +r.w.toFixed(4), +r.h.toFixed(4)], [0.3, 0.2, 0.4, 0.2]);
  const p = contentBounds(px, w, h, { pad: 0.05 })!;
  assert.ok(p.x < r.x && p.y < r.y && p.w > r.w);
});

// ── rotate ─────────────────────────────────────────────────────────────────
test('selectPages: odd / even / range / orientation uses DISPLAYED shape', () => {
  const shapes = [
    { width: 600, height: 800, rotation: 0 },   // portrait
    { width: 800, height: 600, rotation: 0 },   // landscape
    { width: 600, height: 800, rotation: 90 },  // displays landscape
    { width: 600, height: 800, rotation: 0 },
  ];
  assert.deepEqual(selectPages(shapes, 'all'), [1, 2, 3, 4]);
  assert.deepEqual(selectPages(shapes, 'odd'), [1, 3]);
  assert.deepEqual(selectPages(shapes, 'even'), [2, 4]);
  assert.deepEqual(selectPages(shapes, 'landscape'), [2, 3]);
  assert.deepEqual(selectPages(shapes, 'portrait'), [1, 4]);
  assert.deepEqual(selectPages(shapes, 'range', [2, 4]), [2, 4]);
  assert.equal(normAngle(-90), 270);
  assert.equal(normAngle(450), 90);
});

test('rotatePages: adds to the existing /Rotate, cumulatively', async () => {
  const src = fixture('geom.pdf'); // page 1 already /Rotate 90, page 2 = 0
  const a = await rotatePages(src, { delta: 90, filter: 'all' });
  let d = await PDFDocument.load(a.bytes);
  assert.deepEqual(d.getPages().map((p) => p.getRotation().angle), [180, 90]);
  const b = await rotatePages(a.bytes, { delta: -90, filter: 'range', range: [2] });
  d = await PDFDocument.load(b.bytes);
  assert.deepEqual(d.getPages().map((p) => p.getRotation().angle), [180, 0]);
  const c = await rotatePages(b.bytes, { delta: 180, filter: 'all' });
  d = await PDFDocument.load(c.bytes);
  assert.deepEqual(d.getPages().map((p) => p.getRotation().angle), [0, 180]);
  await assert.rejects(rotatePages(src, { delta: 0, filter: 'all' }), /Choose a rotation/);
});

// ── flatten ────────────────────────────────────────────────────────────────
test('appearanceMatrix: maps BBox (with Matrix) onto Rect', () => {
  assert.deepEqual(appearanceMatrix([0, 0, 100, 20], null, [50, 60, 150, 80]), [1, 0, 0, 1, 50, 60]);
  assert.deepEqual(appearanceMatrix([0, 0, 10, 10], null, [0, 0, 20, 40]), [2, 0, 0, 4, 0, 0]);
  // a 90° Matrix: transformed bbox is 20×100, fitted into a 20×100 rect at (5,5)
  const m = appearanceMatrix([0, 0, 100, 20], [0, 1, -1, 0, 0, 0], [5, 5, 25, 105])!;
  assert.deepEqual(m.map((n) => Math.round(n * 1000) / 1000), [1, 0, 0, 1, 25, 5]);
});

test('flattenPdf(forms): form.pdf → no AcroForm fields, values drawn into content', async () => {
  const src = fixture('form.pdf');
  const filled = await PDFDocument.load(src);
  filled.getForm().getTextField('fullName').setText('Ada Lovelace');
  const srcFilled = await filled.save();
  const before = await inspectFlatten(srcFilled);
  assert.equal(before.fields, 2);
  const r = await flattenPdf(srcFilled, { forms: true, annotations: false });
  assert.equal(r.fields, 2);
  const doc = await PDFDocument.load(r.bytes);
  assert.equal(doc.catalog.has(PDFName.of('AcroForm')), false, 'empty /AcroForm dropped'); // check BEFORE getForm() (it creates one)
  assert.equal(doc.getForm().getFields().length, 0, 'no fields left');
  const annots = doc.getPages()[0].node.lookupMaybe(PDFName.of('Annots'), PDFArray);
  assert.ok(!annots || annots.size() === 0, 'no widgets left');
  const after = await inspectFlatten(r.bytes);
  assert.equal(after.fields, 0);
});

/** A one-page PDF with a Square annotation (with appearance), a Link, and a Text note without AP. */
async function annotatedPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([400, 400]);
  const ctx = doc.context;
  const ap = ctx.stream('0 0 1 rg 0 0 50 30 re f', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 50, 30] });
  const apRef = ctx.register(ap);
  const square = ctx.obj({ Type: 'Annot', Subtype: 'Square', Rect: [100, 100, 150, 130], AP: { N: apRef }, F: 4 });
  const link = ctx.obj({ Type: 'Annot', Subtype: 'Link', Rect: [10, 10, 60, 30], A: { S: 'URI', URI: PDFString.of('https://example.com') } });
  const note = ctx.obj({ Type: 'Annot', Subtype: 'Text', Rect: [200, 200, 220, 220], Contents: PDFString.of('hi') });
  page.node.set(PDFName.of('Annots'), ctx.obj([ctx.register(square), ctx.register(link), ctx.register(note)]));
  return doc.save();
}

test('flattenPdf(annotations): appearance drawn into content; links kept; no-AP note kept + reported', async () => {
  const src = await annotatedPdf();
  const before = await inspectFlatten(src);
  assert.equal(before.annotations, 1);
  assert.equal(before.noAppearance, 1);
  const r = await flattenPdf(src, { forms: false, annotations: true });
  assert.equal(r.annotations, 1);
  assert.equal(r.kept, 1);
  const doc = await PDFDocument.load(r.bytes);
  const page = doc.getPages()[0];
  const annots = page.node.lookup(PDFName.of('Annots'), PDFArray);
  const subs = annots.asArray().map((_, i) => annots.lookup(i, PDFDict).lookup(PDFName.of('Subtype'))!.toString());
  assert.deepEqual(subs.sort(), ['/Link', '/Text']);
  const xobjs = page.node.Resources()!.lookup(PDFName.of('XObject'), PDFDict);
  assert.ok(xobjs.keys().some((k) => k.asString().startsWith('/Flat')), 'appearance registered as an XObject');
  await assert.rejects(flattenPdf(src, { forms: false, annotations: false }), /Choose what to flatten/);
});

// ── sanitize ───────────────────────────────────────────────────────────────
const SECRET = 'TOP-SECRET-ATTACHMENT-PAYLOAD-42';

async function dirtyPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create({ updateMetadata: false });
  doc.setTitle('Old title');
  doc.setAuthor('Mallory');
  doc.setProducer('LeakyWriter 9.1');
  doc.setCreator('LeakyCreator');
  const page = doc.addPage([300, 300]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  page.drawText('Body text stays', { x: 20, y: 200, size: 12, font });
  await doc.attach(new TextEncoder().encode(SECRET), 'secret.txt', { mimeType: 'text/plain' });
  const ctx = doc.context;
  // document-level JS + an OpenAction JS + an XMP stream + a page thumbnail + a comment
  const js = ctx.register(ctx.obj({ S: 'JavaScript', JS: PDFString.of('app.alert("pwned-script-marker")') }));
  doc.catalog.set(PDFName.of('OpenAction'), js);
  const jsNames = ctx.obj({ Names: [PDFString.of('init'), ctx.register(ctx.obj({ S: 'JavaScript', JS: PDFString.of('var leakyDocScript = 1;') }))] });
  // (attach() is deferred to save(); it adds /EmbeddedFiles into this same /Names)
  doc.catalog.set(PDFName.of('Names'), ctx.obj({ JavaScript: jsNames }));
  doc.catalog.set(PDFName.of('Metadata'), ctx.register(ctx.stream('<x:xmpmeta>xmp-marker-LeakyWriter</x:xmpmeta>', { Type: 'Metadata', Subtype: 'XML' })));
  page.node.set(PDFName.of('Thumb'), ctx.register(ctx.stream('thumb-bytes', { Width: 1, Height: 1 })));
  const note = ctx.obj({ Type: 'Annot', Subtype: 'Text', Rect: [10, 10, 30, 30], Contents: PDFString.of('private reviewer note') });
  page.node.set(PDFName.of('Annots'), ctx.obj([ctx.register(note)]));
  return doc.save({ useObjectStreams: false });
}

test('inspectDocument reports properties + every hidden-data category', async () => {
  const src = await dirtyPdf();
  const r = await inspectDocument(src);
  assert.equal(r.properties.title, 'Old title');
  assert.equal(r.properties.author, 'Mallory');
  assert.ok(r.hidden.metadata >= 4, `metadata ${r.hidden.metadata}`);
  assert.equal(r.hidden.javascript, 2);
  assert.equal(r.hidden.embeddedFiles, 1);
  assert.equal(r.hidden.thumbnails, 1);
  assert.equal(r.hidden.comments, 1);
});

test('cleanDocument removes JS, embedded files, metadata, thumbnails, comments from the BYTES', async () => {
  const src = await dirtyPdf();
  assert.ok(latin1(src).includes('pwned-script-marker'));
  const r = await cleanDocument(src, {
    properties: { title: 'Clean title', author: '', subject: 'Q3', keywords: 'a, b' },
    remove: { metadata: true, javascript: true, embeddedFiles: true, thumbnails: true, comments: true },
  });
  const s = latin1(r.bytes);
  for (const marker of ['pwned-script-marker', 'leakyDocScript', 'LeakyWriter', 'LeakyCreator', 'Mallory', 'thumb-bytes', 'private reviewer note', 'xmp-marker']) {
    assert.ok(!s.includes(marker), `"${marker}" still in the bytes`);
  }
  assert.ok(!s.includes('/JavaScript'), '/JavaScript gone');
  assert.ok(!s.includes('/EmbeddedFiles'), '/EmbeddedFiles gone');
  assert.equal(r.removed.javascript, 2);
  assert.equal(r.removed.embeddedFiles, 1);
  assert.equal(r.propertiesChanged, true);
  const after = await inspectDocument(r.bytes);
  assert.deepEqual(after.properties, { title: 'Clean title', author: '', subject: 'Q3', keywords: 'a, b' });
  assert.deepEqual({ ...after.hidden, metadata: 0 }, { metadata: 0, javascript: 0, embeddedFiles: 0, thumbnails: 0, comments: 0 });
  assert.equal(after.hidden.metadata, 3, 'only the 3 properties the user kept');
  const doc = await PDFDocument.load(r.bytes);
  assert.equal(doc.getPageCount(), 1, 'page content kept');
});

test('cleanDocument with nothing to remove only rewrites the properties', async () => {
  const src = await dirtyPdf();
  const r = await cleanDocument(src, { properties: { title: 'T2', author: 'Mallory', subject: '', keywords: '' }, remove: {} });
  const after = await inspectDocument(r.bytes);
  assert.equal(after.properties.title, 'T2');
  assert.equal(after.hidden.javascript, 2, 'scripts untouched when not selected');
  assert.equal(after.hidden.embeddedFiles, 1);
});

test('rotate keeps a dirty doc otherwise intact (no metadata injected by pdf-lib)', async () => {
  const src = await dirtyPdf();
  const r = await rotatePages(src, { delta: 90, filter: 'all' });
  const doc = await PDFDocument.load(r.bytes, { updateMetadata: false });
  assert.equal(doc.getProducer(), 'LeakyWriter 9.1');
  assert.equal(doc.getPages()[0].getRotation().angle, 90);
  void degrees;
});
