// E2E: OCR (PaddleOCR PP-OCRv5 in a worker) makes a SCANNED PDF searchable.
// Opens an image-only fixture → the editor offers "Make searchable" → recognise →
// Find locates words that only existed as pixels → the downloaded PDF carries an
// invisible text layer (PyMuPDF extracts it) while the page image is unchanged.
// Note: downloads the official PaddlePaddle ONNX models (~21 MB) on first run.
//
// Usage: node tools/render-parity/verify-ocr.mjs
import { createServer } from 'node:http';
import { readFile, mkdtemp } from 'node:fs/promises';
import { join, normalize, extname, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { chromium } from 'playwright-core';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../apps/web/dist');
const port = 8159;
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
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, acceptDownloads: true });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error') console.log('CONSOLE', m.text().slice(0, 200)); });

const totalFor = async (term) => {
  const input = page.locator('input[aria-label="Find in document"]');
  if (!(await input.isVisible().catch(() => false))) await page.getByRole('button', { name: /^Find in document/ }).click();
  await input.waitFor({ state: 'visible', timeout: 5000 });
  await input.fill('');
  await input.fill(term);
  let total = 0;
  for (let i = 0; i < 25; i++) {
    const txt = (await page.locator('.cpdf__search-count').textContent()) || '0/0';
    total = Number(txt.split('/')[1] || 0);
    if (total > 0) break;
    await page.waitForTimeout(300);
  }
  return total;
};

try {
  await page.goto(`http://127.0.0.1:${port}/?src=${encodeURIComponent('/fixtures/scanned.pdf')}`, { waitUntil: 'networkidle', timeout: 60000 });
  await page.locator('.cpdf__viewport img').first().waitFor({ timeout: 60000 });
  assert((await totalFor('Northwind')) === 0, 'before OCR the scan has no searchable text');

  const offer = page.getByRole('button', { name: 'Make searchable' });
  await offer.waitFor({ timeout: 20000 });
  assert(true, 'editor noticed the scan and offered "Make searchable"');
  await offer.click();
  await page.locator('[data-testid=ocr-done]').waitFor({ timeout: 240000 });
  const doneText = await page.locator('[data-testid=ocr-done]').textContent();
  console.log('ocr:', doneText);
  assert(/\d+ lines on 1 page/.test(doneText), 'recognition finished and reported its lines');

  assert((await totalFor('Northwind')) >= 1, 'after OCR, Find locates a word that only existed as pixels');
  assert((await totalFor('4417')) >= 1, 'numbers are recognised too');

  const dir = await mkdtemp(join(tmpdir(), 'cpdf-ocr-'));
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: /^Download/ }).click()]);
  const out = join(dir, 'ocr.pdf');
  await dl.saveAs(out);
  const info = JSON.parse(execFileSync('python3', ['-c', "import fitz,sys,json\nd=fitz.open(sys.argv[1])\np=d[0]\nprint(json.dumps({'text':p.get_text(),'images':len(p.get_images())}))", out]).toString());
  console.log('extracted:', JSON.stringify(info.text.slice(0, 160)));
  assert(/INVOICE\s*4417/i.test(info.text) && /Northwind/i.test(info.text), 'the saved PDF carries the recognised text layer');
  assert(info.images >= 1, 'the original page image is kept (layer is invisible, page looks the same)');
  assert(errors.length === 0, `no page errors (${errors.length})`);
} catch (e) {
  failed = true;
  console.log('FAIL: threw', e);
} finally {
  await browser.close();
  server.close();
}
console.log(`RESULT: ${failed ? 'FAIL' : 'PASS'}`);
process.exit(failed ? 1 : 0);
