// E2E: Edit images (Acrobat "Edit a PDF" style) on fixtures/images.pdf
// (make-images-fixture.mjs: page 1 = a JPEG photo + a PNG logo, page 2 = an image
// inside a form XObject). Drives the real UI, then verifies the DOWNLOADED bytes
// with PyMuPDF (get_image_info bboxes + image xref counts):
//   1. Edit a PDF → Edit images; both page-1 images become selectable.
//   2. MOVE the photo by drag → bbox moved by the drag (no page jump).
//   3. RESIZE it from the SE corner → aspect kept, NW corner fixed.
//   4. REPLACE the logo (PNG) → new image fitted inside the old frame.
//      Download #1 → bboxes + the replaced image's pixel size.
//   5. Extract the photo → the original JPEG bytes.
//   6. Context menu → Delete → "Undo" toast restores it; Delete key deletes it.
//   7. Crop the photo (drag the E crop handle) → narrower, left edge fixed.
//   8. Keyboard: arrow-nudge moves the photo.
//      Download #2 → the logo's image is gone from the FILE (xref count), crop + nudge.
//   9. The form-XObject image on page 2 explains why it can't be moved.
//  Screenshots (light / dark / phone) → $SHOT_DIR (optional).
//
// Build first: pnpm build:web && cp tools/render-parity/fixtures/sample.pdf apps/web/dist/
// Run:         node tools/render-parity/verify-edit-images.mjs
import { createServer } from 'node:http';
import { readFile, writeFile, mkdtemp } from 'node:fs/promises';
import { join, normalize, extname, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { deflateSync } from 'node:zlib';
import { chromium } from 'playwright-core';
import { toolPanel } from './ui-helpers.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../apps/web/dist');
const port = 8199;
const SHOTS = process.env.SHOT_DIR || '';
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.pdf': 'application/pdf', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.png': 'image/png' };
const server = createServer(async (req, res) => {
  try {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p.endsWith('/')) p += 'index.html';
    const fp = p.startsWith('/fixtures/') ? join(here, normalize(p)) : join(root, normalize(p).replace(/^(\.\.[/\\])+/, ''));
    res.setHeader('Content-Type', MIME[extname(fp)] || 'application/octet-stream');
    res.end(await readFile(fp));
  } catch { res.statusCode = 404; res.end(); }
});
await new Promise((r) => server.listen(port, '127.0.0.1', r));

let failed = false;
const assert = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'}: ${m}`); if (!c) failed = true; };
const near = (a, b, eps) => Math.abs(a - b) <= eps;

// PyMuPDF: per page [{xref, bbox(top-left origin), w, h}] + every /Image xref in the file.
const inspect = (file) => JSON.parse(execFileSync('python3', ['-c', `
import fitz, sys, json
d = fitz.open(sys.argv[1])
pages = [[{'xref': i.get('xref'), 'bbox': list(i['bbox']), 'w': i['width'], 'h': i['height']} for i in p.get_image_info(xrefs=True)] for p in d]
def sub(x):
    try: return d.xref_get_key(x, 'Subtype')[1]
    except Exception: return None
xs = [x for x in range(1, d.xref_length()) if sub(x) == '/Image']
print(json.dumps({'pages': pages, 'imageXrefs': xs}))
`, file]).toString());

// A small solid PNG (the replacement picture), 200×100.
function makePng(w, h, rgb) {
  const crcT = new Uint32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (b) => { let c = ~0 >>> 0; for (const x of b) c = crcT[(c ^ x) & 0xff] ^ (c >>> 8); return ~c >>> 0; };
  const chunk = (t, data) => { const body = Buffer.concat([Buffer.from(t), data]); const l = Buffer.alloc(4); l.writeUInt32BE(data.length); const c = Buffer.alloc(4); c.writeUInt32BE(crc(body)); return Buffer.concat([l, body, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.alloc(h * (1 + w * 3));
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) raw.set(rgb, y * (1 + w * 3) + 1 + x * 3);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 1000 }, acceptDownloads: true });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
const dir = await mkdtemp(join(tmpdir(), 'cpdf-images-'));
const shot = async (name) => { if (SHOTS) await page.screenshot({ path: join(SHOTS, name) }); };

const objs = () => page.locator('.cpdf__page[data-page-index="0"] [data-testid=image-object]');
const scrollTop = () => page.locator('.cpdf__viewport').evaluate((el) => el.scrollTop);
const settle = async () => {
  // Wait for the commit to finish (banner leaves "Applying edit…") and the layer to re-read the page.
  await page.waitForFunction(() => !/Applying edit/.test(document.querySelector('.cpdf__placebanner')?.textContent ?? ''), null, { timeout: 30000 });
  await page.waitForTimeout(700);
};
const pxPerPt = async () => (await page.locator('.cpdf__page[data-page-index="0"]').boundingBox()).width / 612;
const download = async (name) => {
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: /^Download/ }).first().click()]);
  const f = join(dir, name);
  await writeFile(f, await readFile(await dl.path()));
  return f;
};
const banner = () => page.locator('.cpdf__placebanner').textContent();

try {
  await page.goto(`http://127.0.0.1:${port}/?src=${encodeURIComponent('/fixtures/images.pdf')}`, { waitUntil: 'networkidle', timeout: 60000 });
  await page.locator('.cpdf__page[data-page-index="0"] img').first().waitFor({ state: 'visible', timeout: 60000 });
  await page.getByRole('radio', { name: 'Edit mode' }).click();
  await page.waitForTimeout(300);

  // 1 ── Edit a PDF → Edit images
  const panel = await toolPanel(page, 'edit');
  await panel.locator('.cpdf__tp-row', { hasText: /^Edit images/ }).first().click();
  await objs().first().waitFor({ state: 'visible', timeout: 30000 });
  assert((await objs().count()) === 2, 'both images on page 1 are selectable objects');
  assert(/Image 1 of 2, 300 by 200 points/.test((await objs().nth(0).getAttribute('aria-label')) ?? ''), 'screen-reader label names the image and its size');
  const s = await pxPerPt();

  // 2 ── MOVE the photo by drag
  const top0 = await scrollTop();
  let b = await objs().nth(0).boundingBox();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(200);
  await page.mouse.move(b.x + b.width / 2 + 30, b.y + b.height / 2 + 40, { steps: 4 });
  await page.waitForTimeout(150);
  assert((await page.locator('.cpdf__imgedit-bg').count()) === 1, 'while dragging, the page is shown without the image (no double)');
  await page.mouse.move(b.x + b.width / 2 + 60, b.y + b.height / 2 + 80, { steps: 4 });
  await page.mouse.up();
  await settle();
  assert(/Image moved/.test(await banner()), 'banner confirms the move');
  assert(Math.abs((await scrollTop()) - top0) < 2, 'no page jump after the move');
  assert((await page.locator('[data-testid=page-patch]').count()) === 1, 'only the edited page was repainted');
  assert((await objs().nth(0).getAttribute('data-selected')) === 'true', 'the moved image stays selected');
  await page.getByTestId('image-bar').waitFor({ state: 'visible' });
  await shot('images-selected-light.png');
  const dx = 60 / s;
  const dy = 80 / s;

  // 3 ── RESIZE from the SE corner (aspect kept)
  const h = page.getByTestId('image-handle-se');
  const hb = await h.boundingBox();
  await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
  await page.mouse.down();
  await page.mouse.move(hb.x + hb.width / 2 - 30, hb.y + hb.height / 2 + 5, { steps: 3 });
  await page.mouse.move(hb.x + hb.width / 2 - 60, hb.y + hb.height / 2 + 10, { steps: 3 });
  await page.mouse.up();
  await settle();
  assert(/Image resized/.test(await banner()), 'banner confirms the resize');
  const newW = 300 - 60 / s;

  // 4 ── REPLACE the logo with a 200×100 PNG
  await objs().nth(1).click();
  await page.getByTestId('image-bar').waitFor({ state: 'visible' });
  await page.getByTestId('image-replace-input').first().setInputFiles({ name: 'green.png', mimeType: 'image/png', buffer: makePng(200, 100, [20, 160, 60]) });
  await settle();
  assert(/Image replaced/.test(await banner()), 'banner confirms the replace');

  const f1 = await download('after-replace.pdf');
  const r1 = inspect(f1);
  const [photo, logo] = r1.pages[0];
  assert(r1.pages[0].length === 2, `page 1 still has 2 images (${r1.pages[0].length})`);
  assert(near(photo.bbox[0], 72 + dx, 1.5) && near(photo.bbox[1], 152 + dy, 1.5), `photo moved: top-left ${photo.bbox.slice(0, 2).map((v) => v.toFixed(1))} ≈ ${[72 + dx, 152 + dy].map((v) => v.toFixed(1))}`);
  assert(near(photo.bbox[2] - photo.bbox[0], newW, 2) && near((photo.bbox[2] - photo.bbox[0]) / (photo.bbox[3] - photo.bbox[1]), 1.5, 0.02), `photo resized from the corner, aspect kept: ${(photo.bbox[2] - photo.bbox[0]).toFixed(1)} × ${(photo.bbox[3] - photo.bbox[1]).toFixed(1)}`);
  assert(logo.w === 200 && logo.h === 100, `logo replaced by the new 200×100 picture (${logo.w}×${logo.h})`);
  // Fitted inside the old 160×160 frame at (380, 512) [top-left]: 160×80, centred vertically.
  assert(near(logo.bbox[0], 380, 1) && near(logo.bbox[2], 540, 1) && near(logo.bbox[1], 552, 1) && near(logo.bbox[3], 632, 1), `replacement fits the old frame: ${logo.bbox.map((v) => v.toFixed(0))}`);
  assert(r1.pages[1].length === 1, 'page 2 untouched');

  // 5 ── Extract the photo → the original JPEG
  await objs().nth(0).click();
  await page.getByTestId('image-bar').waitFor({ state: 'visible' });
  const [ex] = await Promise.all([page.waitForEvent('download'), page.getByTestId('image-bar').getByRole('button', { name: 'Extract image' }).click()]);
  const exBytes = await readFile(await ex.path());
  assert(ex.suggestedFilename().endsWith('.jpg') && exBytes[0] === 0xff && exBytes[1] === 0xd8, `Extract image downloads the original JPEG (${ex.suggestedFilename()}, ${exBytes.length} bytes)`);

  // 6 ── Context menu → Delete, Undo toast, then keyboard Delete
  b = await objs().nth(1).boundingBox();
  await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2, { button: 'right' });
  const menu = page.getByTestId('context-menu');
  await menu.waitFor({ state: 'visible' });
  for (const item of ['Replace image…', 'Crop image', 'Rotate clockwise', 'Flip horizontally', 'Extract image', 'Delete image']) {
    assert((await menu.getByRole('menuitem', { name: new RegExp(`^${item.replace('…', '.')}`) }).count()) === 1, `image context menu has "${item}"`);
  }
  await shot('images-context-menu.png');
  await menu.getByRole('menuitem', { name: /^Delete image/ }).click();
  await settle();
  assert((await objs().count()) === 1, 'Delete image removed it from the page');
  const undo = page.getByRole('button', { name: 'Undo', exact: true }).last();
  await undo.click();
  await page.waitForTimeout(1200);
  assert((await objs().count()) === 2, 'the toast’s Undo brings the image back');
  await objs().nth(1).click();
  await page.keyboard.press('Delete');
  await settle();
  assert((await objs().count()) === 1, 'Delete key removes the selected image');

  // 7 ── Crop the photo: drag the east crop handle 40px left
  await objs().nth(0).click();
  await page.getByTestId('image-bar').getByRole('button', { name: 'Crop image' }).click();
  await page.getByTestId('image-crop').waitFor({ state: 'visible' });
  const ch = await page.getByTestId('crop-handle-e').boundingBox();
  await page.mouse.move(ch.x + ch.width / 2, ch.y + ch.height / 2);
  await page.mouse.down();
  await page.mouse.move(ch.x + ch.width / 2 - 20, ch.y + ch.height / 2, { steps: 3 });
  await page.mouse.move(ch.x + ch.width / 2 - 40, ch.y + ch.height / 2, { steps: 3 });
  await page.mouse.up();
  await shot('images-crop.png');
  await page.getByTestId('apply-crop').click();
  await settle();
  assert(/cropped/i.test(await banner()), 'banner confirms the crop');

  // 8 ── Keyboard nudge: 3 × Shift+ArrowRight = 30pt
  await objs().nth(0).focus();
  for (let i = 0; i < 3; i++) await page.keyboard.press('Shift+ArrowRight');
  await page.waitForTimeout(600);
  await settle();

  const f2 = await download('after-delete.pdf');
  const r2 = inspect(f2);
  const fixtureXrefs = inspect(join(here, 'fixtures/images.pdf')).imageXrefs.length;
  assert(r2.pages[0].length === 1, `page 1 now has one image (${r2.pages[0].length})`);
  assert(r2.imageXrefs.length === 2, `the deleted image is gone from the FILE: ${r2.imageXrefs.length} image objects (photo + page-2 image; fixture had ${fixtureXrefs} incl. the logo's soft mask)`);
  const p2 = r2.pages[0][0];
  const cropW = newW - 40 / s;
  assert(near(p2.bbox[2] - p2.bbox[0], cropW, 2), `crop narrowed the photo: ${(p2.bbox[2] - p2.bbox[0]).toFixed(1)} ≈ ${cropW.toFixed(1)}`);
  assert(near(p2.bbox[0], 72 + dx + 30, 1.5), `crop kept the left edge + keyboard nudge moved it 30pt right (${p2.bbox[0].toFixed(1)})`);
  assert(p2.w < 600, `cropped-off pixels are removed from the image (${p2.w}px wide, was 600)`);

  // 9 ── The form-XObject image on page 2 explains itself
  await page.locator('.cpdf__page[data-page-index="1"]').scrollIntoViewIfNeeded();
  const locked = page.locator('.cpdf__page[data-page-index="1"] [data-testid=image-object]');
  await locked.first().waitFor({ state: 'visible', timeout: 20000 });
  assert((await locked.first().getAttribute('data-locked')) === 'true', 'the image inside a form XObject is marked locked');
  await locked.first().click();
  await page.waitForTimeout(300);
  assert(/grouped graphic/.test(await banner()), 'clicking it explains, in plain language, why it can’t be moved');
  const lb = await locked.first().boundingBox();
  await page.mouse.move(lb.x + 40, lb.y + 40);
  await page.mouse.down();
  await page.mouse.move(lb.x + 120, lb.y + 120, { steps: 3 });
  await page.mouse.up();
  await page.waitForTimeout(400);
  const lb2 = await locked.first().boundingBox();
  assert(Math.abs(lb2.x - lb.x) < 1 && Math.abs(lb2.y - lb.y) < 1, 'a locked image does not move');

  // Screenshots: dark + phone
  if (SHOTS) {
    await page.locator('.cpdf__page[data-page-index="0"]').scrollIntoViewIfNeeded();
    await objs().nth(0).click();
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
    await page.waitForTimeout(400);
    await shot('images-selected-dark.png');
    await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'));
    await page.emulateMedia({ colorScheme: 'light' });
    await page.getByRole('button', { name: 'Close tools panel' }).click();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(800);
    await objs().nth(0).scrollIntoViewIfNeeded();
    await objs().nth(0).click();
    await page.waitForTimeout(400);
    await shot('images-phone.png');
  }
  assert(errors.length === 0, `no page errors (${errors.join(' | ')})`);
} catch (e) {
  console.log('DRIVER ERROR:', e.message);
  if (SHOTS) await page.screenshot({ path: join(SHOTS, 'images-failure.png') }).catch(() => {});
  failed = true;
} finally {
  await browser.close();
  server.close();
}
process.exit(failed ? 1 : 0);
