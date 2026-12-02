// Unit tests for the PDF → Images / Images → PDF engines
// (packages/pdf-sdk/src/tools/{pdf-to-images,images-to-pdf,zip-store}.ts).
// Run: node --experimental-transform-types --test tools/render-parity/verify-tool-images.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deflateSync } from 'node:zlib';
import { PDFDocument } from 'pdf-lib';
import {
  parsePageRange, renderSize, pageImageName, pngUnpredict, samplesToRgba, estimateOutputBytes, MAX_SIDE_PX, MAX_PIXELS,
} from '../../packages/pdf-sdk/src/tools/pdf-to-images.ts';
import {
  layoutImage, rotatedDrawParams, rotatedSize, jpegInfo, pngInfo, sniffImage, imagesToPdf, PAGE_SIZES, MARGINS, type Rotation,
} from '../../packages/pdf-sdk/src/tools/images-to-pdf.ts';
import { ZipStoreWriter, crc32 } from '../../packages/pdf-sdk/src/tools/zip-store.ts';

const near = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} ≈ ${b}`);

// ── page ranges ──────────────────────────────────────────────────────────────
test('parsePageRange: empty = all, singles, spans, open ends, dedupe + sort', () => {
  assert.deepEqual(parsePageRange('', 3), { pages: [0, 1, 2] });
  assert.deepEqual(parsePageRange(' 3, 1-2 ,2', 5), { pages: [0, 1, 2] });
  assert.deepEqual(parsePageRange('4-', 6), { pages: [3, 4, 5] });
  assert.deepEqual(parsePageRange('-2', 6), { pages: [0, 1] });
  assert.deepEqual(parsePageRange('5-3', 6), { pages: [2, 3, 4] }, 'reversed span is normalised');
  assert.deepEqual(parsePageRange('2–3', 6), { pages: [1, 2] }, 'en dash accepted');
});

test('parsePageRange: plain-language errors', () => {
  assert.match((parsePageRange('7', 6) as { error: string }).error, /6 pages/);
  assert.match((parsePageRange('0', 6) as { error: string }).error, /start at 1/);
  assert.match((parsePageRange('a-b', 6) as { error: string }).error, /isn’t a page/);
  assert.match((parsePageRange('-', 6) as { error: string }).error, /range/);
  assert.match((parsePageRange(', ,', 6) as { error: string }).error, /at least one/);
  assert.ok('error' in parsePageRange('1', 0));
});

// ── render sizing ────────────────────────────────────────────────────────────
test('renderSize: Letter at 150 / 300 DPI', () => {
  assert.deepEqual(renderSize(612, 792, 150), { width: 1275, height: 1650, dpi: 150, clamped: false });
  assert.deepEqual(renderSize(612, 792, 300), { width: 2550, height: 3300, dpi: 300, clamped: false });
});

test('renderSize: huge pages are clamped to canvas-safe limits, aspect kept', () => {
  const r = renderSize(14400, 14400, 300); // 200 in square
  assert.ok(r.clamped);
  assert.ok(r.width <= MAX_SIDE_PX && r.height <= MAX_SIDE_PX);
  assert.ok(r.width * r.height <= MAX_PIXELS * 1.001);
  assert.equal(r.width, r.height);
  const long = renderSize(612, 14400, 300);
  assert.ok(long.clamped && long.height <= MAX_SIDE_PX);
  near(long.width / long.height, 612 / 14400, 0.002);
});

test('pageImageName pads to the page-count width; estimate scales with format', () => {
  assert.equal(pageImageName('doc', 3, 120, 'png'), 'doc-page-003.png');
  assert.equal(pageImageName('doc', 3, 9, 'jpg'), 'doc-page-3.jpg');
  assert.ok(estimateOutputBytes([1e6, 1e6], 'png') > estimateOutputBytes([1e6, 1e6], 'jpg'));
});

// ── embedded-image decoding ──────────────────────────────────────────────────
test('pngUnpredict: Sub / Up / Paeth rows decode to the raw samples', () => {
  // 3 px RGB rows. Row0 filter Sub, row1 filter Up, row2 filter Paeth.
  const raw = [
    [10, 20, 30, 11, 22, 33, 12, 24, 36],
    [15, 25, 35, 16, 27, 38, 17, 29, 41],
    [1, 2, 3, 4, 5, 6, 7, 8, 9],
  ];
  const enc: number[] = [];
  enc.push(1, ...raw[0].map((v, i) => (v - (i >= 3 ? raw[0][i - 3] : 0)) & 0xff));
  enc.push(2, ...raw[1].map((v, i) => (v - raw[0][i]) & 0xff));
  const paeth = (a: number, b: number, c: number) => {
    const p = a + b - c;
    const pa = Math.abs(p - a); const pb = Math.abs(p - b); const pc = Math.abs(p - c);
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
  };
  enc.push(4, ...raw[2].map((v, i) => (v - paeth(i >= 3 ? raw[2][i - 3] : 0, raw[1][i], i >= 3 ? raw[1][i - 3] : 0)) & 0xff));
  const out = pngUnpredict(new Uint8Array(enc), 3, 8, 3);
  assert.deepEqual(Array.from(out), raw.flat());
});

test('samplesToRgba: gray/rgb/cmyk/indexed/1-bit, with Decode inversion', () => {
  assert.deepEqual(Array.from(samplesToRgba(new Uint8Array([0, 255]), 2, 1, { kind: 'gray' }, 8)!), [0, 0, 0, 255, 255, 255, 255, 255]);
  assert.deepEqual(Array.from(samplesToRgba(new Uint8Array([1, 2, 3]), 1, 1, { kind: 'rgb' }, 8)!), [1, 2, 3, 255]);
  assert.deepEqual(Array.from(samplesToRgba(new Uint8Array([0, 0, 0, 255]), 1, 1, { kind: 'cmyk' }, 8)!), [0, 0, 0, 255]);
  const idx = samplesToRgba(new Uint8Array([0b00010000]), 2, 1, { kind: 'indexed', base: 'rgb', hival: 1, lookup: new Uint8Array([9, 8, 7, 1, 2, 3]) }, 2)!;
  assert.deepEqual(Array.from(idx), [9, 8, 7, 255, 1, 2, 3, 255]);
  // 1-bit gray, 3 px: 1,0,1 ; inverted Decode flips.
  assert.deepEqual(Array.from(samplesToRgba(new Uint8Array([0b10100000]), 3, 1, { kind: 'gray' }, 1)!).filter((_, i) => i % 4 === 0), [255, 0, 255]);
  assert.deepEqual(Array.from(samplesToRgba(new Uint8Array([0b10100000]), 3, 1, { kind: 'gray' }, 1, true)!).filter((_, i) => i % 4 === 0), [0, 255, 0]);
  assert.equal(samplesToRgba(new Uint8Array([1]), 1, 1, { kind: 'rgb' }, 8), null, 'short data → null, not garbage');
});

// ── images → PDF layout ──────────────────────────────────────────────────────
test('layoutImage fit: page = image at 96 dpi + margins', () => {
  const l = layoutImage(800, 600, { pageSize: 'fit', orientation: 'portrait', margin: 'small' });
  near(l.pageWidth, 600 + 2 * MARGINS.small);
  near(l.pageHeight, 450 + 2 * MARGINS.small);
  assert.deepEqual(l.box, { x: 18, y: 18, width: 600, height: 450 });
  const huge = layoutImage(40000, 20000, { pageSize: 'fit', orientation: 'auto', margin: 'none' });
  assert.ok(huge.pageWidth <= 14400 && huge.pageHeight <= 14400);
  near(huge.pageWidth / huge.pageHeight, 2);
});

test('layoutImage A4/Letter: orientation + contain + centred inside the margin', () => {
  const [aw, ah] = PAGE_SIZES.a4;
  const p = layoutImage(1000, 500, { pageSize: 'a4', orientation: 'portrait', margin: 'big' });
  assert.equal(p.pageWidth, aw);
  assert.equal(p.pageHeight, ah);
  near(p.box.width, aw - 72);
  near(p.box.height, (aw - 72) / 2);
  near(p.box.x, 36);
  near(p.box.y, (ah - p.box.height) / 2);
  const l = layoutImage(1000, 500, { pageSize: 'letter', orientation: 'landscape', margin: 'none' });
  assert.deepEqual([l.pageWidth, l.pageHeight], [792, 612]);
  near(l.box.width / l.box.height, 2);
  const auto1 = layoutImage(1000, 500, { pageSize: 'a4', orientation: 'auto', margin: 'none' });
  const auto2 = layoutImage(500, 1000, { pageSize: 'a4', orientation: 'auto', margin: 'none' });
  assert.ok(auto1.pageWidth > auto1.pageHeight, 'wide image → landscape');
  assert.ok(auto2.pageWidth < auto2.pageHeight, 'tall image → portrait');
  // Small images are scaled up to fill the content box (contain).
  const tiny = layoutImage(10, 10, { pageSize: 'letter', orientation: 'portrait', margin: 'none' });
  near(tiny.box.width, 612);
});

test('rotatedDrawParams: the rotated image exactly covers the box for every rotation', () => {
  const box = { x: 30, y: 40, width: 200, height: 100 };
  for (const r of [0, 90, 180, 270] as Rotation[]) {
    const p = rotatedDrawParams(r, box);
    // pdf-lib: rotate counter-clockwise by p.rotate degrees about (p.x, p.y).
    const t = (p.rotate * Math.PI) / 180;
    const corners = [[0, 0], [p.width, 0], [0, p.height], [p.width, p.height]].map(([u, v]) => [
      p.x + u * Math.cos(t) - v * Math.sin(t),
      p.y + u * Math.sin(t) + v * Math.cos(t),
    ]);
    const xs = corners.map((c) => c[0]);
    const ys = corners.map((c) => c[1]);
    near(Math.min(...xs), box.x, 1e-9);
    near(Math.max(...xs), box.x + box.width, 1e-9);
    near(Math.min(...ys), box.y, 1e-9);
    near(Math.max(...ys), box.y + box.height, 1e-9);
    // Clockwise: the image's top-left (u=0, v=h) lands at the box's top-right for 90°.
    if (r === 90) {
      const [x, y] = corners[2];
      near(x, box.x + box.width, 1e-9);
      near(y, box.y + box.height, 1e-9);
    }
  }
  assert.deepEqual(rotatedSize(4, 3, 90), { width: 3, height: 4 });
  assert.deepEqual(rotatedSize(4, 3, 180), { width: 4, height: 3 });
});

// ── format sniffing ──────────────────────────────────────────────────────────
function jpegWithExif(orientation: number, w: number, h: number, littleEndian = false): Uint8Array {
  const tiff = littleEndian
    ? [0x49, 0x49, 0x2a, 0x00, 8, 0, 0, 0, 1, 0, 0x12, 0x01, 3, 0, 1, 0, 0, 0, orientation, 0, 0, 0, 0, 0, 0, 0]
    : [0x4d, 0x4d, 0x00, 0x2a, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, orientation, 0, 0, 0, 0, 0, 0];
  const app1 = [0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff];
  const sof = [8, h >> 8, h & 0xff, w >> 8, w & 0xff, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1];
  return new Uint8Array([
    0xff, 0xd8,
    0xff, 0xe1, (app1.length + 2) >> 8, (app1.length + 2) & 0xff, ...app1,
    0xff, 0xc0, (sof.length + 2) >> 8, (sof.length + 2) & 0xff, ...sof,
    0xff, 0xd9,
  ]);
}

test('jpegInfo: frame size + EXIF orientation (both byte orders); none → 1', () => {
  assert.deepEqual(jpegInfo(jpegWithExif(6, 640, 480)), { width: 640, height: 480, orientation: 6 });
  assert.deepEqual(jpegInfo(jpegWithExif(8, 300, 200, true)), { width: 300, height: 200, orientation: 8 });
  const noExif = new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, 0, 10, 0, 20, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1, 0xff, 0xd9]);
  assert.deepEqual(jpegInfo(noExif), { width: 20, height: 10, orientation: 1 });
  assert.equal(jpegInfo(new Uint8Array([1, 2, 3])), null);
});

/** A real PNG (8-bit RGB, unfiltered) built with zlib. */
function makePng(w: number, h: number, rgb: [number, number, number]): Uint8Array {
  const crcOf = (b: Uint8Array) => crc32(b);
  const chunk = (type: string, data: Uint8Array) => {
    const body = new Uint8Array(4 + data.length);
    body.set(new TextEncoder().encode(type));
    body.set(data, 4);
    const out = new Uint8Array(12 + data.length);
    const v = new DataView(out.buffer);
    v.setUint32(0, data.length);
    out.set(body, 4);
    v.setUint32(8 + data.length, crcOf(body));
    return out;
  };
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, w); dv.setUint32(4, h); ihdr[8] = 8; ihdr[9] = 2;
  const raw = new Uint8Array(h * (1 + w * 3));
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) raw.set(rgb, y * (1 + w * 3) + 1 + x * 3);
  const parts = [new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', new Uint8Array())];
  const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

test('sniffImage / pngInfo; HEIC is recognised so it can be refused clearly', () => {
  const png = makePng(7, 5, [1, 2, 3]);
  assert.equal(sniffImage(png), 'png');
  assert.deepEqual(pngInfo(png), { width: 7, height: 5 });
  const heic = new Uint8Array([0, 0, 0, 24, ...new TextEncoder().encode('ftypheic')]);
  assert.equal(sniffImage(heic), 'heic');
  assert.equal(sniffImage(new Uint8Array([0x52, 0x49, 0x46, 0x46])), 'other');
});

test('imagesToPdf: 3 PNGs → 3 pages with the chosen size, rotation swaps fit pages', async () => {
  const imgs = [makePng(40, 20, [255, 0, 0]), makePng(20, 40, [0, 255, 0]), makePng(30, 30, [0, 0, 255])].map((bytes, i) => ({
    image: { name: `i${i}.png`, kind: 'png' as const, bytes, width: 0, height: 0, converted: false },
    rotation: 0 as Rotation,
  }));
  const letter = await PDFDocument.load(await imagesToPdf(imgs, { pageSize: 'letter', orientation: 'portrait', margin: 'small' }));
  assert.equal(letter.getPageCount(), 3);
  for (const p of letter.getPages()) assert.deepEqual([p.getWidth(), p.getHeight()], [612, 792]);
  imgs[0].rotation = 90;
  const fit = await PDFDocument.load(await imagesToPdf(imgs, { pageSize: 'fit', orientation: 'auto', margin: 'none' }));
  const sizes = fit.getPages().map((p) => [p.getWidth(), p.getHeight()]);
  assert.deepEqual(sizes, [[15, 30], [15, 30], [22.5, 22.5]], 'rotated 40×20 becomes a 20×40 (×0.75) page');
});

// ── zip ──────────────────────────────────────────────────────────────────────
test('ZipStoreWriter: valid STORE archive, unique names, CRCs', async () => {
  const z = new ZipStoreWriter(new Date(2026, 0, 2, 3, 4, 6));
  z.add('a.png', new Uint8Array([1, 2, 3]));
  z.add('a.png', new Uint8Array([4, 5]));
  const buf = new Uint8Array(await z.finish().arrayBuffer());
  const v = new DataView(buf.buffer);
  const eocd = buf.length - 22;
  assert.equal(v.getUint32(eocd, true), 0x06054b50);
  assert.equal(v.getUint16(eocd + 10, true), 2);
  let cd = v.getUint32(eocd + 16, true);
  const names: string[] = [];
  for (let k = 0; k < 2; k++) {
    assert.equal(v.getUint32(cd, true), 0x02014b50);
    const nlen = v.getUint16(cd + 28, true);
    const off = v.getUint32(cd + 42, true);
    const size = v.getUint32(cd + 20, true);
    names.push(new TextDecoder().decode(buf.subarray(cd + 46, cd + 46 + nlen)));
    const data = buf.subarray(off + 30 + v.getUint16(off + 26, true), off + 30 + v.getUint16(off + 26, true) + size);
    assert.equal(crc32(data), v.getUint32(cd + 16, true));
    cd += 46 + nlen;
  }
  assert.deepEqual(names, ['a.png', 'a (2).png']);
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
});
