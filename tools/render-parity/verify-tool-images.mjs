// E2E: the PDF → Images and Images → PDF tools (apps/web/src/tools/*).
//  1. multi.pdf (3 Letter pages) → PNG @ Normal (150 DPI) → a ZIP of 3 PNGs, each 1275 × 1650.
//  2. Welcome screen (no document) → Images → PDF with 3 generated PNGs, US Letter,
//     reorder one by keyboard → a 3-page Letter PDF; Open in editor → 3 pages shown.
//  3. That PDF → "Extract embedded images" → a ZIP of the 3 original PNG images.
//
// Build first: pnpm build:web && cp tools/render-parity/fixtures/sample.pdf apps/web/dist/
// Run:         node tools/render-parity/verify-tool-images.mjs
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, normalize, extname, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';
import { chromium } from 'playwright-core';
import { PDFDocument } from 'pdf-lib';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../apps/web/dist');
const fixtures = resolve(here, 'fixtures');
const port = 8197;
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.wasm': 'application/wasm', '.pdf': 'application/pdf', '.png': 'image/png', '.svg': 'image/svg+xml' };

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    let p = decodeURIComponent(url.pathname);
    if (p === '/' || p.endsWith('/')) p += 'index.html';
    const base = p.startsWith('/fixtures/') ? fixtures : root;
    const rel = p.startsWith('/fixtures/') ? p.slice('/fixtures'.length) : p;
    const fp = join(base, normalize(rel).replace(/^(\.\.[/\\])+/, ''));
    const body = await readFile(fp);
    res.setHeader('Content-Type', MIME[extname(fp)] || 'application/octet-stream');
    res.end(body);
  } catch { res.statusCode = 404; res.end('not found'); }
});
await new Promise((r) => server.listen(port, '127.0.0.1', r));

let failed = false;
const pass = (m) => console.log('PASS:', m);
const fail = (m) => { console.error('FAIL:', m); failed = true; };

// ── helpers ──────────────────────────────────────────────────────────────────
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = (b) => { let c = ~0 >>> 0; for (const x of b) c = CRC[(c ^ x) & 0xff] ^ (c >>> 8); return ~c >>> 0; };

function makePng(w, h, rgb) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.alloc(h * (1 + w * 3));
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) raw.set(rgb, y * (1 + w * 3) + 1 + x * 3);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

/** Read a STORE zip's entries via the central directory. */
function readZip(buf) {
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (eocd < 0) throw new Error('not a zip');
  const n = buf.readUInt16LE(eocd + 10);
  let cd = buf.readUInt32LE(eocd + 16);
  const out = [];
  for (let i = 0; i < n; i++) {
    const size = buf.readUInt32LE(cd + 20);
    const nlen = buf.readUInt16LE(cd + 28);
    const off = buf.readUInt32LE(cd + 42);
    const name = buf.subarray(cd + 46, cd + 46 + nlen).toString('utf8');
    const lnlen = buf.readUInt16LE(off + 26);
    const data = buf.subarray(off + 30 + lnlen, off + 30 + lnlen + size);
    if (crc32(data) !== buf.readUInt32LE(cd + 16)) throw new Error(`bad CRC for ${name}`);
    out.push({ name, data });
    cd += 46 + nlen;
  }
  return out;
}
const pngSize = (b) => (b[0] === 0x89 && b[1] === 0x50 ? { w: b.readUInt32BE(16), h: b.readUInt32BE(20) } : null);

const macChrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const execPath = process.env.CHROME_PATH || (existsSync(macChrome) ? macChrome : undefined);
const browser = await chromium.launch({ ...(execPath ? { executablePath: execPath } : {}), headless: true });
const ctx = await browser.newContext({ acceptDownloads: true });
const page = await ctx.newPage();
page.setDefaultTimeout(15000);
page.on('pageerror', (e) => console.error('pageerror:', e.message));

const openTool = async (title) => {
  await page.getByRole('button', { name: 'Pages', exact: true }).first().click();
  await page.getByRole('menuitem', { name: 'All tools…' }).click();
  await page.getByRole('dialog', { name: 'All tools' }).waitFor({ timeout: 5000 });
  await page.locator('.tools-hub__card', { hasText: title }).click();
};
const saveDownload = async (trigger) => {
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 60000 }), trigger()]);
  const p = await dl.path();
  return { name: dl.suggestedFilename(), buf: await readFile(p) };
};

try {
  // ── 1. PDF → PNG ───────────────────────────────────────────────────────────
  await page.goto(`http://127.0.0.1:${port}/?src=/fixtures/multi.pdf`);
  await page.locator('.cpdf__viewport img').first().waitFor({ timeout: 60000 });
  await openTool('PDF to images');
  await page.getByRole('radio', { name: /^PNG/ }).check();
  const convert = page.getByRole('button', { name: /Convert 3 pages to PNG/ });
  await convert.waitFor({ timeout: 15000 });
  const est = await page.locator('.imgtool-note', { hasText: 'Estimated size' }).textContent({ timeout: 10000 }).catch(() => null);
  if (est) pass(`size estimate shown (${est.trim()})`); else fail('no size estimate shown');
  const z1 = await saveDownload(() => convert.click());
  if (z1.name === 'multi-images.zip') pass(`zip named ${z1.name}`); else fail(`unexpected download name ${z1.name}`);
  const entries = readZip(z1.buf);
  const sizes = entries.map((e) => pngSize(e.data));
  if (entries.length === 3) pass('3 images in the zip'); else fail(`expected 3 images, got ${entries.length}`);
  if (sizes.every((s) => s && s.w === 1275 && s.h === 1650)) pass('each PNG is 1275 × 1650 (Letter @ 150 DPI)');
  else fail(`unexpected PNG sizes ${JSON.stringify(sizes)}`);
  if (entries.map((e) => e.name).join() === 'multi-page-1.png,multi-page-2.png,multi-page-3.png') pass('files named per page in order');
  else fail(`names: ${entries.map((e) => e.name)}`);
  await page.locator('.tool-result', { hasText: 'Saved 3 images' }).waitFor({ timeout: 5000 });
  pass('result summary shown');
  // Single page via a range → one JPG file (no zip), High = 300 DPI.
  await page.getByRole('button', { name: 'Convert again' }).click();
  await page.getByRole('radio', { name: /^JPG/ }).check();
  await page.getByRole('radio', { name: /^High/ }).check();
  await page.getByRole('textbox', { name: /Page range/ }).fill('2');
  const one = await saveDownload(() => page.getByRole('button', { name: 'Convert 1 page to JPG' }).click());
  const isJpeg = one.buf[0] === 0xff && one.buf[1] === 0xd8;
  // SOF0 size
  let jw = 0; let jh = 0;
  for (let i = 2; i < one.buf.length - 9; ) {
    if (one.buf[i] !== 0xff) { i++; continue; }
    const m = one.buf[i + 1];
    if (m >= 0xc0 && m <= 0xc2) { jh = one.buf.readUInt16BE(i + 5); jw = one.buf.readUInt16BE(i + 7); break; }
    i += 2 + one.buf.readUInt16BE(i + 2);
  }
  if (one.name === 'multi-page-2.jpg' && isJpeg && jw === 2550 && jh === 3300) pass('range "2" → single multi-page-2.jpg at 2550 × 3300 (300 DPI)');
  else fail(`single JPG: ${one.name} jpeg=${isJpeg} ${jw}×${jh}`);

  // ── 2. Images → PDF with no document open ──────────────────────────────────
  const dir = mkdtempSync(join(tmpdir(), 'cpdf-img-'));
  const files = [['red.png', 400, 200, [255, 0, 0]], ['green.png', 200, 400, [0, 255, 0]], ['blue.png', 300, 300, [0, 0, 255]]].map(([n, w, h, c]) => {
    const p = join(dir, n);
    writeFileSync(p, makePng(w, h, c));
    return p;
  });
  await page.goto(`http://127.0.0.1:${port}/`);
  await page.locator('.welcome').waitFor({ timeout: 30000 });
  await openTool('Images to PDF');
  await page.locator('input[type=file][accept*="image/webp"]').setInputFiles(files);
  await page.locator('.imgtool-item').nth(2).waitFor({ timeout: 10000 });
  await page.getByRole('button', { name: 'Create PDF from 3 images' }).waitFor({ timeout: 15000 });
  pass('3 images read');
  // Keyboard reorder: move the 3rd (blue) to the front.
  await page.locator('.imgtool-item').nth(2).focus();
  await page.keyboard.press('Alt+ArrowLeft');
  await page.keyboard.press('Alt+ArrowLeft');
  const order = await page.locator('.imgtool-name').allTextContents();
  if (order.join() === 'blue.png,red.png,green.png') pass('keyboard reorder works'); else fail(`order after reorder: ${order}`);
  await page.getByRole('radio', { name: /^US Letter/ }).check();
  await page.getByRole('radio', { name: /^Small/ }).check();
  await page.getByRole('button', { name: 'Create PDF from 3 images' }).click();
  const dlBtn = page.getByRole('button', { name: 'Download', exact: true });
  await dlBtn.waitFor({ timeout: 20000 });
  const pdf1 = await saveDownload(() => dlBtn.click());
  const doc = await PDFDocument.load(pdf1.buf);
  const pageSizes = doc.getPages().map((p) => [p.getWidth(), p.getHeight()]);
  if (doc.getPageCount() === 3) pass('PDF has 3 pages'); else fail(`PDF has ${doc.getPageCount()} pages`);
  // Auto orientation: wide red image → landscape Letter, others portrait.
  if (JSON.stringify(pageSizes) === JSON.stringify([[612, 792], [792, 612], [612, 792]])) pass('US Letter pages, auto-oriented per image');
  else fail(`page sizes ${JSON.stringify(pageSizes)}`);
  await page.getByRole('button', { name: 'Open in editor' }).click();
  await page.locator('.cpdf__viewport img').first().waitFor({ timeout: 60000 });
  await page.waitForFunction(() => /3/.test(document.querySelector('.cpdf__pagetotal')?.textContent ?? ''), null, { timeout: 15000 });
  pass('opened in the editor (3 pages)');

  // ── 3. Extract the embedded images back out ────────────────────────────────
  await openTool('PDF to images');
  await page.getByRole('radio', { name: /^Extract embedded images/ }).check();
  const z2 = await saveDownload(() => page.getByRole('button', { name: 'Extract images' }).click());
  const ex = readZip(z2.buf);
  const exSizes = ex.map((e) => pngSize(e.data));
  if (ex.length === 3 && JSON.stringify(exSizes.map((s) => s && [s.w, s.h])) === JSON.stringify([[300, 300], [400, 200], [200, 400]]))
    pass('extracted the 3 original images at native size, in page order');
  else fail(`extracted ${ex.length}: ${ex.map((e) => e.name)} ${JSON.stringify(exSizes)}`);
} catch (e) {
  fail(`threw: ${e?.message ?? e}`);
}

await browser.close();
server.close();
process.exit(failed ? 1 : 0);
