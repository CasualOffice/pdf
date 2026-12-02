// Compress PDF engine (packages/pdf-sdk/src/tools/compress.ts). Fixtures are
// generated here: a photo-heavy PDF must shrink a lot at Recommended, text and
// links/forms must survive byte-for-byte in meaning (PyMuPDF reads them back),
// flat graphics stay lossless, and nothing ever gets bigger.
// Run: node --experimental-transform-types --test tools/render-parity/verify-compress.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { PDFDocument, StandardFonts, PDFName, PDFString } from 'pdf-lib';
import { compressPdf, isSignedPdf, CompressError } from '../../packages/pdf-sdk/src/tools/compress.ts';
import { jsCodec, downsample, unpredict, readJpegInfo } from '../../packages/pdf-sdk/src/tools/compress-pixels.ts';

const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)));
const dir = mkdtempSync(join(tmpdir(), 'cpdf-compress-'));
let n = 0;
/** PyMuPDF view of a PDF: per-page text, image sizes + filters, link + widget counts. */
const inspect = (bytes: Uint8Array) => {
  const f = join(dir, `f${n++}.pdf`);
  writeFileSync(f, bytes);
  const py = `
import fitz, sys, json
d = fitz.open(sys.argv[1])
out = []
for p in d:
    imgs = [{'w': i[2], 'h': i[3], 'filter': i[8]} for i in p.get_images(full=True)]
    out.append({'text': p.get_text(), 'images': imgs, 'links': len(p.get_links()), 'widgets': [(w.field_name, w.field_value) for w in p.widgets()]})
print(json.dumps(out))`;
  return JSON.parse(execFileSync('python3', ['-c', py, f]).toString()) as { text: string; images: { w: number; h: number; filter: string }[]; links: number; widgets: [string, string][] }[];
};

/** Photo-like RGBA: smooth gradients + fine noise (compresses like a real photo). */
function photo(w: number, h: number, seed = 1): Uint8ClampedArray {
  const px = new Uint8ClampedArray(w * h * 4);
  let s = seed;
  const rnd = () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4;
    const n = (rnd() - 0.5) * 40;
    px[i] = 128 + 100 * Math.sin(x / 97) + n;
    px[i + 1] = 128 + 90 * Math.cos(y / 71 + x / 300) + n;
    px[i + 2] = 128 + 80 * Math.sin((x + y) / 53) + n;
    px[i + 3] = 255;
  }
  return px;
}

async function photoPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let p = 0; p < 2; p++) {
    const W = 2400, H = 1800; // drawn at 500pt wide → ~345 DPI
    const jpg = await jsCodec.encode(photo(W, H, p + 1), W, H, 0.92);
    const img = await doc.embedJpg(jpg);
    const page = doc.addPage([612, 792]);
    page.drawText(`Holiday report page ${p + 1}`, { x: 56, y: 740, size: 18, font });
    page.drawImage(img, { x: 56, y: 300, width: 500, height: 375 });
    page.drawText('Vector caption: the quick brown fox jumps over the lazy dog.', { x: 56, y: 270, size: 11, font });
    page.drawRectangle({ x: 56, y: 250, width: 500, height: 2 });
    // A link annotation must survive.
    const link = doc.context.register(doc.context.obj({
      Type: 'Annot', Subtype: 'Link', Rect: [56, 265, 300, 285], Border: [0, 0, 0],
      A: { Type: 'Action', S: 'URI', URI: PDFString.of('https://example.com/') },
    }));
    page.node.set(PDFName.of('Annots'), doc.context.obj([link]));
  }
  return doc.save();
}

async function textPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.TimesRoman);
  for (let p = 0; p < 3; p++) {
    const page = doc.addPage([612, 792]);
    for (let l = 0; l < 40; l++) page.drawText(`Page ${p + 1} line ${l + 1}: Lorem ipsum dolor sit amet, consectetur adipiscing.`, { x: 50, y: 750 - l * 17, size: 11, font });
  }
  // pdf-lib leaves content streams uncompressed — exactly what step 3 should fix.
  return doc.save({ useObjectStreams: false });
}

test('photo-heavy PDF shrinks substantially at Recommended; text + links intact', async () => {
  const src = await photoPdf();
  const before = inspect(src);
  const r = await compressPdf(src, { level: 'recommended', codec: jsCodec });
  assert.ok(r.improved);
  assert.equal(r.images.optimized, 2);
  assert.ok(r.size < src.length * 0.25, `expected ≥75% smaller, got ${src.length} → ${r.size}`);
  const after = inspect(r.bytes);
  assert.equal(after.length, before.length);
  for (let i = 0; i < before.length; i++) {
    assert.equal(after[i].text, before[i].text, 'text is identical');
    assert.equal(after[i].links, 1, 'link annotation kept');
    // 500pt at 144 DPI ≈ 1000 px wide (from 2400), aspect kept.
    const im = after[i].images[0];
    assert.ok(im.w >= 990 && im.w <= 1010, `downsampled width ${im.w}`);
    assert.equal(Math.round(im.w / im.h * 100), Math.round(2400 / 1800 * 100));
  }
});

test('levels are ordered: extreme ≤ recommended ≤ less < original', async () => {
  const src = await photoPdf();
  const [x, r, l] = await Promise.all((['extreme', 'recommended', 'less'] as const).map((level) => compressPdf(src, { level, codec: jsCodec })));
  assert.ok(x.size <= r.size && r.size <= l.size && l.size < src.length, `${x.size} ${r.size} ${l.size} ${src.length}`);
});

test('text-only PDF never grows and keeps its extractable text identical', async () => {
  for (const src of [await textPdf(), fixture('multi.pdf'), fixture('sample.pdf'), fixture('roboto.pdf')]) {
    const before = inspect(src);
    for (const level of ['less', 'recommended', 'extreme'] as const) {
      const r = await compressPdf(src, { level, codec: jsCodec });
      assert.ok(r.size <= src.length, `${level}: ${src.length} → ${r.size}`);
      if (!r.improved) assert.equal(r.bytes, src, 'not smaller → the original bytes are returned');
      assert.deepEqual(inspect(r.bytes).map((p) => p.text), before.map((p) => p.text));
    }
  }
  const t = await textPdf();
  const r = await compressPdf(t, { level: 'recommended', codec: jsCodec });
  assert.ok(r.size < t.length * 0.6, `uncompressed content streams get Flate (${t.length} → ${r.size})`);
});

test('form fields survive', async () => {
  const src = fixture('form.pdf');
  const r = await compressPdf(src, { level: 'extreme', codec: jsCodec });
  assert.deepEqual(inspect(r.bytes)[0].widgets, inspect(src)[0].widgets);
});

test('flat graphics are downsampled losslessly (never JPEG), photos become JPEG', async () => {
  const doc = await PDFDocument.create();
  const W = 2000, H = 1500;
  const flat = new Uint8Array(W * H * 3);
  for (let i = 0; i < W * H; i++) { const band = Math.floor((i % W) / 250) % 3; flat[i * 3 + band] = 255; }
  const ref = doc.context.register(doc.context.flateStream(flat, { Type: 'XObject', Subtype: 'Image', Width: W, Height: H, ColorSpace: 'DeviceRGB', BitsPerComponent: 8 }));
  const page = doc.addPage([612, 792]);
  page.node.set(PDFName.of('Resources'), doc.context.obj({ XObject: { Im0: ref } }));
  const cs = doc.context.flateStream(new TextEncoder().encode('q 200 0 0 150 50 500 cm /Im0 Do Q'));
  page.node.set(PDFName.of('Contents'), doc.context.register(cs));
  const src = await doc.save();
  const r = await compressPdf(src, { level: 'recommended', codec: jsCodec });
  const im = inspect(r.bytes)[0].images[0];
  assert.equal(im.filter, 'FlateDecode');
  assert.ok(im.w <= 420 && im.w >= 380, `200pt @144dpi ≈ 400px, got ${im.w}`);
});

test('isSignedPdf, encrypted input, cancel', async () => {
  assert.equal(isSignedPdf(new TextEncoder().encode('%PDF-1.7 <</Type/Sig/ByteRange [0 1 2 3]>>')), true);
  assert.equal(isSignedPdf(fixture('sample.pdf')), false);
  await assert.rejects(compressPdf(fixture('locked.pdf'), { codec: jsCodec }), (e: unknown) => e instanceof CompressError && e.code === 'encrypted');
  await assert.rejects(compressPdf(fixture('corrupt.pdf'), { codec: jsCodec }), (e: unknown) => e instanceof CompressError);
  const ac = new AbortController();
  ac.abort();
  await assert.rejects(compressPdf(fixture('sample.pdf'), { signal: ac.signal, codec: jsCodec }), (e: unknown) => (e as Error).name === 'AbortError');
});

test('pixel helpers: box downsample, PNG predictor, JPEG header', async () => {
  assert.deepEqual([...downsample(new Uint8Array([0, 100, 200, 100]), 4, 1, 1, 2, 1)], [50, 150]);
  // PNG Up filter on row 2.
  const data = new Uint8Array([0, 10, 20, 2, 1, 1]);
  assert.deepEqual([...unpredict(data, 12, 1, 2, 2)!], [10, 20, 11, 21]);
  const jpg = await jsCodec.encode(new Uint8ClampedArray(16 * 8 * 4).fill(200), 16, 8, 0.8);
  assert.deepEqual(readJpegInfo(jpg), { width: 16, height: 8, components: 3, progressive: false });
});
