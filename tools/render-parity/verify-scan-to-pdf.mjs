// E2E: Scan to PDF (apps/web/src/tools/scan-to-pdf.tsx), fully on device.
//  A. Photo path: two synthetic PHOTOGRAPHS of an A4 page (tilted in 3D on a
//     wooden table, uneven light) → edges found automatically → corner editor
//     keyboard check → "Make searchable" → 2-page PDF whose pages have A4
//     proportions (deskewed, not the squashed outline) and an OCR text layer.
//  B. Camera path: Chromium's fake camera plays a Y4M of a photographed page →
//     live edge overlay appears → Capture → 1-page PDF with A4 proportions →
//     Open in editor.
//  C. Camera blocked: a plain "blocked" message with the "Choose photos" fallback.
// Note: (A) downloads the PaddleOCR models (~21 MB) on first run, like verify-ocr.
//
// Build first: pnpm build:web && cp tools/render-parity/fixtures/sample.pdf apps/web/dist/
// Run:         node tools/render-parity/verify-scan-to-pdf.mjs
import { createServer } from 'node:http';
import { readFile, writeFile, mkdtemp } from 'node:fs/promises';
import { join, normalize, extname, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { chromium } from 'playwright-core';
import { PDFDocument } from 'pdf-lib';
import sharp from 'sharp';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../apps/web/dist');
const port = Number(process.env.PORT || 8283);
const shots = process.env.SHOTS_DIR || null;
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.pdf': 'application/pdf', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.png': 'image/png', '.json': 'application/json' };
const server = createServer(async (req, res) => {
  try {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p.endsWith('/')) p += 'index.html';
    const fp = join(root, normalize(p).replace(/^(\.\.[/\\])+/, ''));
    res.setHeader('Content-Type', MIME[extname(fp)] || 'application/octet-stream');
    res.end(await readFile(fp));
  } catch { res.statusCode = 404; res.end(); }
});
await new Promise((r) => server.listen(port, '127.0.0.1', r));

let failed = false;
const assert = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'}: ${m}`); if (!c) failed = true; };
const shot = async (page, name) => { if (shots) await page.screenshot({ path: join(shots, `scan-${name}.png`) }); };

// ── synthetic photographs ────────────────────────────────────────────────────
const A4 = 210 / 297;
const PW = 1240, PH = 1754; // A4 @ 150 dpi
const lines = ['RECEIPT 5521', 'Contoso Bakery', 'Two sourdough loaves', 'Total due 42.50 EUR', 'Thank you for visiting'];
const pageSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${PW}" height="${PH}">
  <rect width="100%" height="100%" fill="#f7f6f1"/>
  ${lines.map((t, i) => `<text x="130" y="${260 + i * 150}" font-family="DejaVu Sans, Arial, sans-serif" font-size="${i ? 64 : 92}" font-weight="${i ? 400 : 700}" fill="#151515">${t}</text>`).join('\n  ')}
  <rect x="130" y="1100" width="980" height="6" fill="#333"/>
</svg>`;
const pageRaw = await sharp(Buffer.from(pageSvg)).removeAlpha().raw().toBuffer();

function solve(A, b) {
  const n = b.length, M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = 0; r < n; r++) if (r !== c) { const f = M[r][c] / M[c][c]; for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k]; }
  }
  return M.map((r, i) => r[n] / r[i]);
}
function homography(src, dst) {
  const A = [], b = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = src[i], [u, v] = dst[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
  }
  return [...solve(A, b), 1];
}
/** Pinhole projection of a tilted A4 sheet (height 1, centred, distance d). */
function project(W, H, { rx, ry, rz, d, f }) {
  const corners = [[-A4 / 2, -0.5], [A4 / 2, -0.5], [A4 / 2, 0.5], [-A4 / 2, 0.5]];
  return corners.map(([x, y]) => {
    let z = 0;
    [y, z] = [y * Math.cos(rx) - z * Math.sin(rx), y * Math.sin(rx) + z * Math.cos(rx)];
    [x, z] = [x * Math.cos(ry) + z * Math.sin(ry), -x * Math.sin(ry) + z * Math.cos(ry)];
    [x, y] = [x * Math.cos(rz) - y * Math.sin(rz), x * Math.sin(rz) + y * Math.cos(rz)];
    return [W / 2 + (f * x) / (z + d), H / 2 + (f * y) / (z + d)];
  });
}
/** RGB photo: wood-grain table + the projected page with a light fall-off. */
function photo(W, H, pose) {
  const quad = project(W, H, pose);
  const Hm = homography(quad, [[0, 0], [PW, 0], [PW, PH], [0, PH]]);
  const out = Buffer.alloc(W * H * 3);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const X = x + 0.5, Y = y + 0.5, dd = Hm[6] * X + Hm[7] * Y + Hm[8];
    const u = (Hm[0] * X + Hm[1] * Y + Hm[2]) / dd, v = (Hm[3] * X + Hm[4] * Y + Hm[5]) / dd;
    const o = (y * W + x) * 3;
    if (u >= 0 && v >= 0 && u < PW - 1 && v < PH - 1) {
      const i0 = Math.floor(u), j0 = Math.floor(v), au = u - i0, av = v - j0;
      const light = 0.8 + 0.2 * (x / W);
      for (let c = 0; c < 3; c++) {
        const s = (i, j) => pageRaw[(j * PW + i) * 3 + c];
        const t = s(i0, j0) + (s(i0 + 1, j0) - s(i0, j0)) * au;
        const bt = s(i0, j0 + 1) + (s(i0 + 1, j0 + 1) - s(i0, j0 + 1)) * au;
        out[o + c] = Math.max(0, Math.min(255, (t + (bt - t) * av) * light * [1, 0.98, 0.92][c]));
      }
    } else {
      const g = 72 + 22 * Math.sin(x / 7 + Math.sin(y / 40) * 3) + 8 * Math.sin(y / 3.1);
      out[o] = g + 28; out[o + 1] = g + 8; out[o + 2] = g - 12;
    }
  }
  return out;
}

const dir = await mkdtemp(join(tmpdir(), 'cpdf-scan-'));
const photo1 = join(dir, 'photo-1.png');
const photo2 = join(dir, 'photo-2.png');
await writeFile(photo1, await sharp(photo(1600, 1200, { rx: 0.42, ry: 0.14, rz: 0.09, d: 2.15, f: 1280 }), { raw: { width: 1600, height: 1200, channels: 3 } }).png().toBuffer());
await writeFile(photo2, await sharp(photo(1600, 1200, { rx: -0.3, ry: -0.2, rz: -0.12, d: 2.3, f: 1280 }), { raw: { width: 1600, height: 1200, channels: 3 } }).png().toBuffer());

// Y4M (4:2:0, full-range BT.601) for Chromium's fake camera.
const VW = 1280, VH = 720;
const frame = photo(VW, VH, { rx: 0.35, ry: -0.1, rz: 0.06, d: 2.3, f: 1024 });
const Y = Buffer.alloc(VW * VH), U = Buffer.alloc((VW / 2) * (VH / 2)), V = Buffer.alloc((VW / 2) * (VH / 2));
for (let y = 0; y < VH; y++) for (let x = 0; x < VW; x++) {
  const o = (y * VW + x) * 3, r = frame[o], g = frame[o + 1], b = frame[o + 2];
  Y[y * VW + x] = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
  if (!(x & 1) && !(y & 1)) {
    const k = (y / 2) * (VW / 2) + x / 2;
    U[k] = Math.max(0, Math.min(255, Math.round(128 - 0.168736 * r - 0.331264 * g + 0.5 * b)));
    V[k] = Math.max(0, Math.min(255, Math.round(128 + 0.5 * r - 0.418688 * g - 0.081312 * b)));
  }
}
const y4m = join(dir, 'camera.y4m');
const oneFrame = Buffer.concat([Buffer.from('FRAME\n'), Y, U, V]);
await writeFile(y4m, Buffer.concat([Buffer.from(`YUV4MPEG2 W${VW} H${VH} F15:1 Ip A1:1 C420jpeg\n`), oneFrame, oneFrame]));

const pdfInfo = async (buf) => {
  const doc = await PDFDocument.load(buf);
  return doc.getPages().map((p) => p.getSize());
};
const openScan = async (page) => {
  await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'Scan a document' }).click();
  await page.getByRole('dialog', { name: 'Scan to PDF' }).waitFor({ timeout: 10000 });
};
const download = async (page, name) => {
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 60000 }), page.getByRole('button', { name: 'Download', exact: true }).click()]);
  const out = join(dir, name);
  await dl.saveAs(out);
  return { path: out, name: dl.suggestedFilename(), buf: await readFile(out) };
};

const browsers = [];
// SCAN_ONLY=a,c runs a subset (debugging).
const want = (k) => !process.env.SCAN_ONLY || process.env.SCAN_ONLY.split(',').includes(k);
try {
  // ── A. photos → searchable PDF ─────────────────────────────────────────────
  if (want('a')) {
    const browser = await chromium.launch({ headless: true });
    browsers.push(browser);
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, acceptDownloads: true });
    page.setDefaultTimeout(20000);
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await openScan(page);
    assert(await page.getByRole('button', { name: 'Use camera' }).isVisible(), 'start screen offers the camera');
    assert(await page.getByRole('button', { name: 'Choose photos' }).isVisible(), '…and choosing photos');
    await shot(page, 'start');
    await page.locator('[data-testid=scan-file-input]').setInputFiles([photo1, photo2]);
    await page.locator('.scan-page[data-status=ready]').nth(1).waitFor({ timeout: 60000 });
    const statuses = await page.locator('[data-testid=scan-page-status]').allTextContents();
    console.log('statuses:', statuses);
    assert(statuses.length === 2 && statuses.every((s) => /Edges found · Document/.test(s)), 'both photos: page edges found automatically, Document filter');
    await shot(page, 'pages');

    // Corner editor: keyboard moves a corner; Cancel leaves the page as it was.
    await page.getByRole('button', { name: 'Adjust corners of page 1' }).click();
    const handle = page.locator('.scan-handle').first();
    await handle.waitFor();
    const before = await handle.getAttribute('style');
    await handle.focus();
    await page.keyboard.press('Shift+ArrowRight');
    const after = await handle.getAttribute('style');
    assert(before !== after, 'a focused corner moves with the arrow keys');
    await shot(page, 'adjust');
    await page.getByRole('button', { name: 'Auto-detect edges' }).click();
    await page.getByRole('button', { name: 'Auto-detect edges' }).waitFor({ state: 'visible' });
    await page.getByRole('button', { name: 'Cancel' }).click();

    await page.getByRole('checkbox', { name: /Make searchable/ }).check();
    await page.getByRole('button', { name: 'Create PDF (2 pages)' }).click();
    await page.locator('[data-testid=scan-result]').waitFor({ timeout: 300000 });
    const resultText = await page.locator('[data-testid=scan-result]').textContent();
    console.log('result:', resultText);
    assert(/2-page PDF/.test(resultText) && /searchable/.test(resultText), 'result: 2-page searchable PDF');
    await shot(page, 'result');
    const dl = await download(page, 'scan-a.pdf');
    assert(/^Scan \d{4}-\d{2}-\d{2}\.pdf$/.test(dl.name), `download named ${dl.name}`);
    const sizes = await pdfInfo(dl.buf);
    assert(sizes.length === 2, 'output has 2 pages');
    for (const [i, s] of sizes.entries()) {
      const ratio = s.width / s.height;
      assert(Math.abs(ratio / A4 - 1) < 0.025, `page ${i + 1} deskewed to A4 proportions (${ratio.toFixed(3)} vs ${A4.toFixed(3)})`);
    }
    const text = execFileSync('python3', ['-c', "import fitz,sys\nd=fitz.open(sys.argv[1])\nprint('\\n---\\n'.join(p.get_text() for p in d))", dl.path]).toString();
    console.log('ocr text:', JSON.stringify(text.slice(0, 200)));
    const parts = text.split('---');
    assert(parts.length === 2 && parts.every((t) => /Contoso/i.test(t) && /5521/.test(t)), 'OCR text layer present on both pages (Contoso, 5521)');

    await page.getByRole('button', { name: 'Open in editor' }).click();
    await page.locator('.cpdf__viewport img').first().waitFor({ timeout: 60000 });
    assert(true, 'scanned PDF opened in the editor');
    await page.waitForTimeout(800);
    await shot(page, 'editor');
    assert(errors.length === 0, `no page errors (${errors.join(' | ')})`);
    await browser.close();
  }

  // ── B. fake camera → PDF ───────────────────────────────────────────────────
  if (want('b')) {
    const browser = await chromium.launch({ headless: true, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${y4m}`] });
    browsers.push(browser);
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, acceptDownloads: true, permissions: ['camera'] });
    const page = await ctx.newPage();
    page.setDefaultTimeout(20000);
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await openScan(page);
    await page.getByRole('button', { name: 'Use camera' }).click();
    await page.locator('.scan-camera video').waitFor();
    const capture = page.getByRole('button', { name: 'Capture page' });
    await capture.waitFor();
    await page.waitForFunction(() => !document.querySelector('.scan-shutter')?.hasAttribute('disabled'), null, { timeout: 20000 });
    await page.locator('.scan-camera__overlay polygon').waitFor({ timeout: 20000 });
    assert(true, 'live edge overlay follows the page in the camera preview');
    await shot(page, 'camera');
    await capture.click();
    await page.getByRole('button', { name: 'Done (1)' }).click();
    await page.locator('.scan-page[data-status=ready]').first().waitFor({ timeout: 60000 });
    const st = await page.locator('[data-testid=scan-page-status]').first().textContent();
    assert(/Edges found/.test(st), `captured frame: edges found (${st})`);
    await page.getByRole('button', { name: 'Create PDF (1 page)' }).click();
    await page.locator('[data-testid=scan-result]').waitFor({ timeout: 60000 });
    const dl = await download(page, 'scan-b.pdf');
    const sizes = await pdfInfo(dl.buf);
    assert(sizes.length === 1, 'camera scan: 1 page');
    const ratio = sizes[0].width / sizes[0].height;
    assert(Math.abs(ratio / A4 - 1) < 0.03, `camera scan deskewed to A4 proportions (${ratio.toFixed(3)})`);
    const tracks = await page.evaluate(() => [...document.querySelectorAll('video')].length);
    assert(tracks === 0, 'camera preview closed after Done');
    assert(errors.length === 0, `no page errors (${errors.join(' | ')})`);
    await browser.close();
  }

  // ── C. camera blocked (on a phone-sized screen) ──────────────────────────────────────────────────────
  if (want('c')) {
    // The user said "Block" on the permission prompt: the browser rejects with NotAllowedError.
    const browser = await chromium.launch({ headless: true });
    browsers.push(browser);
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }); // phone layout
    await page.addInitScript(() => {
      navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('Permission denied', 'NotAllowedError'));
    });
    await openScan(page);
    await page.getByRole('button', { name: 'Use camera' }).click();
    const err = page.locator('[data-testid=scan-camera-error]');
    await err.waitFor({ timeout: 15000 });
    const msg = await err.textContent();
    console.log('blocked:', msg);
    assert(/Camera access is blocked/.test(msg) && /site settings/.test(msg), 'plain-language "blocked" message with how to fix it');
    assert(await page.getByRole('button', { name: 'Try again' }).isVisible(), 'offers Try again');
    assert(await page.getByRole('button', { name: 'Choose photos' }).isVisible(), 'falls back to choosing photos');
    await shot(page, 'camera-blocked');
    await page.locator('[data-testid=scan-file-input]').setInputFiles([photo1]);
    await page.locator('.scan-page[data-status=ready]').first().waitFor({ timeout: 60000 });
    assert(true, 'choosing photos from the blocked-camera screen adds the page');
    await browser.close();
  }
} catch (e) {
  console.error('FAIL:', e);
  failed = true;
} finally {
  for (const b of browsers) await b.close().catch(() => {});
  server.close();
}
console.log(failed ? '\nverify-scan-to-pdf: FAILED' : '\nverify-scan-to-pdf: all passed');
process.exit(failed ? 1 : 0);
