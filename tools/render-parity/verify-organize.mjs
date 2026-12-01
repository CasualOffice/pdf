// E2E: Organize pages (page grid). Reorder with the keyboard (⌥+arrows),
// rotate (R), delete, Extract the selection to a new PDF, Apply — then verify
// the DOWNLOADED bytes: page order (PyMuPDF text), rotation (pdf-lib), count.
//
// Usage: node tools/render-parity/verify-organize.mjs
import { createServer } from 'node:http';
import { readFile, writeFile, mkdtemp } from 'node:fs/promises';
import { join, normalize, extname, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { chromium } from 'playwright-core';
import { PDFDocument } from 'pdf-lib';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../apps/web/dist');
const port = 8158;
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.pdf': 'application/pdf', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.png': 'image/png' };
const server = createServer(async (req, res) => {
  try {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p.endsWith('/')) p += 'index.html';
    // Fixtures are served straight from the repo so the test is self-contained.
    const fp = p.startsWith('/fixtures/') ? join(here, normalize(p)) : join(root, normalize(p).replace(/^(\.\.[/\\])+/, ''));
    res.setHeader('Content-Type', MIME[extname(fp)] || 'application/octet-stream');
    res.end(await readFile(fp));
  } catch { res.statusCode = 404; res.end(); }
});
await new Promise((r) => server.listen(port, '127.0.0.1', r));

let failed = false;
const assert = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'}: ${m}`); if (!c) failed = true; };
const firstLines = (file) => execFileSync('python3', ['-c', "import fitz,sys\nd=fitz.open(sys.argv[1])\nprint('|'.join((p.get_text().strip().splitlines() or [''])[0] for p in d))", file]).toString().trim().split('|');

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, acceptDownloads: true });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
const dir = await mkdtemp(join(tmpdir(), 'cpdf-organize-'));
try {
  await page.goto(`http://127.0.0.1:${port}/?src=${encodeURIComponent('/fixtures/multi.pdf')}`, { waitUntil: 'networkidle', timeout: 60000 });
  await page.locator('.cpdf__viewport img').first().waitFor({ timeout: 60000 });
  await page.waitForTimeout(800);

  await page.getByRole('button', { name: /^Mode:/ }).click();
  await page.getByRole('menuitemradio', { name: 'Edit mode' }).click();
  await page.getByRole('tab', { name: 'Pages' }).click();
  await page.getByRole('button', { name: /^Organize pages/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Organize pages' });
  await dialog.waitFor({ timeout: 10000 });
  const opts = dialog.getByRole('option');
  assert((await opts.count()) === 3, 'grid shows all 3 pages as selectable options');

  // Rotate page 1 (R).
  await opts.nth(0).click();
  await page.keyboard.press('r');
  assert((await opts.nth(0).getAttribute('aria-label')).includes('rotated 90'), 'R rotates the selected page 90°');

  // Extract page 1 → a separate 1-page PDF (the open document is untouched).
  const [exDl] = await Promise.all([page.waitForEvent('download'), dialog.getByRole('button', { name: /^Save the selected pages/ }).click()]);
  const exPath = join(dir, 'extract.pdf');
  await exDl.saveAs(exPath);
  const ex = await PDFDocument.load(await readFile(exPath));
  assert(ex.getPageCount() === 1 && ex.getPage(0).getRotation().angle === 90, 'Extract downloads just the selected page, with its rotation');

  // Move page 3 to the front with ⌥+← twice (keyboard reorder).
  await opts.nth(2).click();
  await page.keyboard.press('Alt+ArrowLeft');
  await page.keyboard.press('Alt+ArrowLeft');
  assert((await opts.nth(0).getAttribute('aria-label')).includes('was 3'), '⌥+← moves the selected page to the front');

  // Delete the page now at position 3 (originally page 2).
  await opts.nth(2).click();
  await page.keyboard.press('Delete');
  assert((await opts.count()) === 2, 'Delete removes the selected page');

  await dialog.getByRole('button', { name: 'Apply changes' }).click();
  await dialog.waitFor({ state: 'detached', timeout: 15000 });
  await page.locator('.cpdf__viewport img').first().waitFor({ timeout: 30000 });
  await page.waitForTimeout(1000);

  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: /^Download/ }).click()]);
  const outPath = join(dir, 'out.pdf');
  await dl.saveAs(outPath);
  const out = await PDFDocument.load(await readFile(outPath));
  assert(out.getPageCount() === 2, `output has 2 pages (got ${out.getPageCount()})`);
  const order = firstLines(outPath);
  console.log('output page order:', order);
  assert(/CHARLIE/i.test(order[0] ?? '') && /ALPHA/i.test(order[1] ?? ''), 'output order is [page 3, page 1]');
  assert(out.getPage(1).getRotation().angle === 90 && out.getPage(0).getRotation().angle === 0, 'rotation survives into the saved PDF (page 1 at 90°)');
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
