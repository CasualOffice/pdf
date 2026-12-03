// Unit tests for Scan to PDF's image maths (packages/pdf-sdk/src/tools/scan.ts):
// quad finder, homography, true-aspect recovery, perspective warp, enhancement.
// All inputs are synthetic "photographs" of a page rendered with a pinhole camera.
// Run: node --experimental-transform-types --test tools/render-parity/verify-scan.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  findDocumentQuad, homography, applyHomography, quadAspect, outputSize, warpPerspective, enhance, orderQuad, rotateQuad,
  maxAreaQuad, convexHull, polygonArea, defaultQuad, type Quad, type Pt,
} from '../../packages/pdf-sdk/src/tools/scan.ts';
import { layoutImage } from '../../packages/pdf-sdk/src/tools/images-to-pdf.ts';

const A4 = 210 / 297;

/** Project a W×H rectangle (centred, rotated by rx/ry/rz, at distance d) through a pinhole camera. */
function projectPage(imgW: number, imgH: number, aspect: number, o: { rx: number; ry: number; rz: number; d: number; f: number; cx?: number; cy?: number }): Quad {
  const H = 1, W = aspect;
  const corners = [[-W / 2, -H / 2], [W / 2, -H / 2], [W / 2, H / 2], [-W / 2, H / 2]];
  const { rx, ry, rz } = o;
  const rot = (p: number[]) => {
    let [x, y, z] = p;
    [y, z] = [y * Math.cos(rx) - z * Math.sin(rx), y * Math.sin(rx) + z * Math.cos(rx)];
    [x, z] = [x * Math.cos(ry) + z * Math.sin(ry), -x * Math.sin(ry) + z * Math.cos(ry)];
    [x, y] = [x * Math.cos(rz) - y * Math.sin(rz), x * Math.sin(rz) + y * Math.cos(rz)];
    return [x + (o.cx ?? 0), y + (o.cy ?? 0), z + o.d];
  };
  return corners.map(([x, y]) => {
    const [X, Y, Z] = rot([x, y, 0]);
    return { x: imgW / 2 + (o.f * X) / Z, y: imgH / 2 + (o.f * Y) / Z };
  }) as Quad;
}

let seed = 7;
const rand = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);

/** Render the photo: textured dark table, a white page with "text" bars and a soft shadow. */
function renderPhoto(w: number, h: number, quad: Quad, aspect: number): Uint8ClampedArray {
  const pw = 1000 * aspect, ph = 1000;
  const toPage = homography(quad, [{ x: 0, y: 0 }, { x: pw, y: 0 }, { x: pw, y: ph }, { x: 0, y: ph }]);
  const px = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const p = applyHomography(toPage, { x: x + 0.5, y: y + 0.5 });
    const o = (y * w + x) * 4;
    let r: number, g: number, b: number;
    if (p.x >= 0 && p.x < pw && p.y >= 0 && p.y < ph) {
      const shade = 0.78 + 0.22 * (p.x / pw); // shadow falling across the page
      const line = p.y > 120 && p.y < 880 && Math.floor(p.y / 40) % 2 === 0 && p.x > 80 && p.x < pw - 80 && (Math.floor(p.x / 23) % 5) !== 0;
      const v = (line ? 40 : 245) * shade;
      r = v; g = v * 0.98; b = v * 0.93; // warm cast
    } else {
      const t = 70 + 25 * Math.sin(x / 9) * Math.sin(y / 13) + 15 * rand(); // wood-ish table
      r = t + 20; g = t; b = t - 15;
    }
    px[o] = r; px[o + 1] = g; px[o + 2] = b; px[o + 3] = 255;
  }
  return px;
}

const maxCornerErr = (a: Quad, b: Quad) => Math.max(...a.map((p, i) => Math.hypot(p.x - b[i].x, p.y - b[i].y)));

test('homography maps the four points exactly and composes with its inverse', () => {
  const src: Pt[] = [{ x: 10, y: 20 }, { x: 300, y: 35 }, { x: 280, y: 410 }, { x: 25, y: 380 }];
  const dst: Pt[] = [{ x: 0, y: 0 }, { x: 200, y: 0 }, { x: 200, y: 300 }, { x: 0, y: 300 }];
  const H = homography(src, dst);
  src.forEach((p, i) => { const q = applyHomography(H, p); assert.ok(Math.hypot(q.x - dst[i].x, q.y - dst[i].y) < 1e-6); });
  const Hi = homography(dst, src);
  const p = { x: 123, y: 77 };
  const r = applyHomography(Hi, applyHomography(H, p));
  assert.ok(Math.hypot(r.x - p.x, r.y - p.y) < 1e-6, 'H⁻¹·H = identity');
  assert.throws(() => homography([{ x: 0, y: 0 }, { x: 1, y: 1 }, { x: 2, y: 2 }, { x: 3, y: 3 }], dst), /usable page outline/);
});

test('quadAspect recovers the true A4 proportions from a tilted shot (not the outline’s)', () => {
  for (const o of [
    { rx: 0.5, ry: 0.15, rz: 0.08, d: 2.4, f: 900 },
    { rx: -0.35, ry: -0.3, rz: -0.12, d: 2.2, f: 1100 },
    // Pure tilt: f is unobservable → the typical-camera prior (0.8 × long side) is used.
    { rx: 0.6, ry: 0, rz: 0, d: 2.0, f: 1280 },
  ]) {
    const q = projectPage(1600, 1200, A4, o);
    const est = quadAspect(q, 1600, 1200);
    assert.ok(Math.abs(est / A4 - 1) < 0.02, `aspect ${est.toFixed(4)} ≈ ${A4.toFixed(4)}`);
  }
  // Fronto-parallel: falls back to the outline proportions (exact).
  const flat: Quad = [{ x: 100, y: 100 }, { x: 310, y: 100 }, { x: 310, y: 397 }, { x: 100, y: 397 }];
  assert.ok(Math.abs(quadAspect(flat, 800, 600) - 210 / 297) < 1e-9);
  const size = outputSize(projectPage(1600, 1200, A4, { rx: 0.5, ry: 0.15, rz: 0.08, d: 2.4, f: 900 }), 1600, 1200);
  assert.ok(Math.abs(size.width / size.height / A4 - 1) < 0.02, `output ${size.width}×${size.height}`);
});

test('orderQuad / rotateQuad / maxAreaQuad', () => {
  const q = orderQuad([{ x: 90, y: 95 }, { x: 5, y: 3 }, { x: 8, y: 99 }, { x: 97, y: 2 }]);
  assert.deepEqual(q.map((p) => [p.x, p.y]), [[5, 3], [97, 2], [90, 95], [8, 99]]);
  const r = rotateQuad(q, 90);
  assert.deepEqual(r[0], q[3], 'rotated 90° clockwise: new top-left is the old bottom-left');
  assert.deepEqual(rotateQuad(q, 0), q);
  // A rectangle with chamfered corners + interior clutter → max-area quad ≈ the rectangle.
  const pts: Pt[] = [];
  for (let x = 12; x <= 88; x += 2) pts.push({ x, y: 20 }, { x, y: 80 });
  for (let y = 22; y <= 78; y += 2) pts.push({ x: 10, y }, { x: 90, y });
  for (let i = 0; i < 200; i++) pts.push({ x: 15 + 70 * rand(), y: 25 + 50 * rand() });
  const hull = convexHull(pts);
  const mq = maxAreaQuad(hull)!;
  let brute = 0;
  for (let a = 0; a < hull.length; a++) for (let b = a + 1; b < hull.length; b++) for (let c = b + 1; c < hull.length; c++) for (let d = c + 1; d < hull.length; d++) {
    brute = Math.max(brute, polygonArea([hull[a], hull[b], hull[c], hull[d]]));
  }
  assert.ok(Math.abs(polygonArea(mq) - brute) < 1e-9, `quad area ${polygonArea(mq)} = brute-force max ${brute}`);
  assert.ok(brute > 0.94 * 80 * 60);
});

test('findDocumentQuad finds a skewed page on a textured table (synthetic photo)', () => {
  const W = 800, H = 600;
  for (const o of [
    { rx: 0.45, ry: 0.12, rz: 0.1, d: 2.3, f: 700 },
    { rx: -0.3, ry: -0.25, rz: -0.18, d: 2.6, f: 750, cx: 0.15 },
    { rx: 0.1, ry: 0.05, rz: 1.45, d: 2.0, f: 600 }, // landscape-ish: rotated ~83°
  ]) {
    const truth = orderQuad(projectPage(W, H, A4, o));
    const px = renderPhoto(W, H, truth, A4);
    const r = findDocumentQuad(px, W, H);
    assert.ok(r, 'a page was found');
    const err = maxCornerErr(r!.quad, truth);
    assert.ok(err < 0.005 * Math.max(W, H), `corner error ${err.toFixed(1)}px (method ${r!.method}, confidence ${r!.confidence.toFixed(2)})`);
  }
});

test('findDocumentQuad returns null when there is no page (just a table)', () => {
  const W = 320, H = 240;
  const px = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < W * H; i++) { const v = 90 + 30 * rand(); px[i * 4] = v; px[i * 4 + 1] = v; px[i * 4 + 2] = v; px[i * 4 + 3] = 255; }
  assert.equal(findDocumentQuad(px, W, H), null);
});

test('warpPerspective deskews the page: upright, A4 proportions, no table left at the edges', () => {
  const W = 800, H = 600;
  const truth = orderQuad(projectPage(W, H, A4, { rx: 0.45, ry: 0.12, rz: 0.1, d: 2.3, f: 700 }));
  const px = renderPhoto(W, H, truth, A4);
  const found = findDocumentQuad(px, W, H)!.quad;
  const { width, height } = outputSize(found, W, H, 1000);
  assert.ok(Math.abs(width / height / A4 - 1) < 0.015, `aspect ${(width / height).toFixed(3)}`);
  const out = warpPerspective(px, W, H, found, width, height);
  // Border rows/cols of the result are paper (bright), not the dark table.
  let dark = 0, n = 0;
  const at = (x: number, y: number) => out[(y * width + x) * 4 + 1];
  for (let x = 2; x < width - 2; x += 3) { n += 2; if (at(x, 3) < 140) dark++; if (at(x, height - 4) < 140) dark++; }
  for (let y = 2; y < height - 2; y += 3) { n += 2; if (at(3, y) < 140) dark++; if (at(width - 4, y) < 140) dark++; }
  assert.ok(dark / n < 0.03, `${((dark / n) * 100).toFixed(1)}% of the border is table`);
  // The text bars are horizontal after the warp: a text row is dark across its width.
  const rowMean = (y: number) => { let s = 0; for (let x = Math.round(width * 0.15); x < width * 0.85; x++) s += at(x, y); return s / (width * 0.7); };
  const textRow = Math.round(height * (180 / 1000));  // a bar spans 160–200
  const gapRow = Math.round(height * (220 / 1000));   // the gap below spans 200–240
  assert.ok(rowMean(textRow) < rowMean(gapRow) - 60, `text row ${rowMean(textRow).toFixed(0)} vs gap ${rowMean(gapRow).toFixed(0)}`);
});

test('enhance: document removes the shadow + cast; bw is pure black & white; grayscale is neutral', () => {
  const w = 240, h = 160;
  const make = () => {
    const px = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const shade = 0.55 + 0.45 * (x / w);
      const ink = y > 60 && y < 70 && x > 30 && x < 210;
      const v = (ink ? 30 : 235) * shade;
      const o = (y * w + x) * 4;
      px[o] = v; px[o + 1] = v * 0.95; px[o + 2] = v * 0.85; px[o + 3] = 255;
    }
    return px;
  };
  const paper = (px: Uint8ClampedArray, x: number) => px[(20 * w + x) * 4 + 1];
  const doc = make();
  enhance(doc, w, h, 'document');
  assert.ok(paper(doc, 10) > 240 && paper(doc, 230) > 240, `paper is white across the shadow (${paper(doc, 10)}, ${paper(doc, 230)})`);
  const o = (20 * w + 120) * 4;
  assert.ok(Math.abs(doc[o] - doc[o + 2]) < 8, 'colour cast removed');
  assert.ok(doc[(65 * w + 40) * 4 + 1] < 80, 'ink stays dark in the shadow');
  const bw = make();
  enhance(bw, w, h, 'bw');
  const values = new Set<number>();
  for (let i = 0; i < bw.length; i += 4) values.add(bw[i]);
  assert.deepEqual([...values].sort((a, b) => a - b), [0, 255]);
  assert.equal(bw[(65 * w + 40) * 4], 0, 'ink → black');
  assert.equal(bw[(20 * w + 10) * 4], 255, 'shadowed paper → white');
  const gray = make();
  enhance(gray, w, h, 'grayscale');
  assert.ok(gray[o] === gray[o + 1] && gray[o + 1] === gray[o + 2]);
  const orig = make();
  enhance(orig, w, h, 'original');
  assert.deepEqual(orig, make());
});

test('defaultQuad + images-to-pdf "auto" page size keeps the scan’s aspect (long side = A4)', () => {
  const d = defaultQuad(1000, 800);
  assert.deepEqual(d[0], { x: 40, y: 32 });
  const l = layoutImage(1240, 1754, { pageSize: 'auto', orientation: 'auto', margin: 'none' });
  assert.ok(Math.abs(l.pageHeight - 841.89) < 1e-6);
  assert.ok(Math.abs(l.pageWidth / l.pageHeight - 1240 / 1754) < 1e-9);
  assert.deepEqual(l.box, { x: 0, y: 0, width: l.pageWidth, height: l.pageHeight });
  const land = layoutImage(2000, 1000, { pageSize: 'auto', orientation: 'auto', margin: 'small' });
  assert.ok(Math.abs(land.pageWidth - 841.89) < 1e-6 && Math.abs(land.pageHeight - (18 + (841.89 - 36) / 2 + 18)) < 1e-6);
});

test('buildScanPdf: one page per scan, Auto page size follows each scan; OCR boxes map into the page', async () => {
  const { buildScanPdf, ocrToPage } = await import('../../packages/pdf-sdk/src/tools/scan-client.ts');
  const { PDFDocument } = await import('pdf-lib');
  const { deflateSync } = await import('node:zlib');
  const png = (w: number, h: number) => {
    const crcT = new Uint32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
    const crc = (b: Uint8Array) => { let c = ~0 >>> 0; for (const x of b) c = crcT[(c ^ x) & 0xff] ^ (c >>> 8); return ~c >>> 0; };
    const chunk = (type: string, data: Buffer) => {
      const body = Buffer.concat([Buffer.from(type), data]);
      const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
      const c = Buffer.alloc(4); c.writeUInt32BE(crc(body));
      return Buffer.concat([len, body, c]);
    };
    const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
    const raw = Buffer.alloc(h * (1 + w * 3), 255);
    for (let y = 0; y < h; y++) raw[y * (1 + w * 3)] = 0;
    return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
  };
  const pages = [
    { blob: new Blob([png(210, 297)], { type: 'image/png' }), width: 210, height: 297, mime: 'image/png' as const },
    { blob: new Blob([png(300, 200)], { type: 'image/png' }), width: 300, height: 200, mime: 'image/png' as const },
  ];
  const r = await buildScanPdf(pages, { pageSize: 'auto' });
  const doc = await PDFDocument.load(r.bytes);
  assert.equal(doc.getPageCount(), 2);
  const [a, b] = doc.getPages().map((p) => p.getSize());
  assert.ok(Math.abs(a.width / a.height - 210 / 297) < 1e-3 && Math.abs(a.height - 841.89) < 0.01, 'portrait scan → A4-tall page of the same shape');
  assert.ok(Math.abs(b.width / b.height - 1.5) < 1e-3 && Math.abs(b.width - 841.89) < 0.01, 'landscape scan → landscape page');
  await assert.rejects(buildScanPdf([], { pageSize: 'auto' }), /at least one page/);

  // A4 layout of a square scan: the image is centred; OCR lines land inside its box.
  const layout = layoutImage(1000, 1000, { pageSize: 'a4', orientation: 'auto', margin: 'none' });
  const m = ocrToPage({ width: 1000, height: 1000, lines: [{ text: 'Hi', score: 1, x: 0, y: 0, w: 1000, h: 100 }] }, layout, 3);
  assert.equal(m.pageIndex, 3);
  assert.equal(m.width, layout.pageWidth);
  const top = layout.pageHeight - layout.box.y - layout.box.height;
  assert.ok(Math.abs(m.lines[0].x - layout.box.x) < 1e-9 && Math.abs(m.lines[0].y - top) < 1e-9);
  assert.ok(Math.abs(m.lines[0].w - layout.box.width) < 1e-9 && Math.abs(m.lines[0].h - layout.box.height / 10) < 1e-9);
});
