// E2E: Split PDF tool (All tools hub). Opens the 3-page fixture, opens the hub
// from the Pages menu, checks live range validation, splits into a ZIP and
// extracts pages into one PDF — then verifies the DOWNLOADED bytes with pdf-lib.
//
// Usage: node tools/render-parity/verify-tool-split.mjs   (after `pnpm build:web`)
import { createServer } from 'node:http';
import { readFile, mkdtemp } from 'node:fs/promises';
import { join, normalize, extname, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { chromium } from 'playwright-core';
import { PDFDocument } from 'pdf-lib';
import { tool, appMenu, appMenuItem } from './ui-helpers.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../apps/web/dist');
// fflate is an SDK dependency — resolve it from there (no extra harness dep).
const { unzipSync } = createRequire(resolve(here, '../../packages/pdf-sdk/package.json'))('fflate');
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
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;

let failed = false;
const assert = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'}: ${m}`); if (!c) failed = true; };
const pageCount = async (bytes) => (await PDFDocument.load(bytes)).getPageCount();

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, acceptDownloads: true });
page.setDefaultTimeout(10000);
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
const dir = await mkdtemp(join(tmpdir(), 'cpdf-split-'));
try {
  await page.goto(`http://127.0.0.1:${port}/?src=${encodeURIComponent('/fixtures/multi.pdf')}`, { waitUntil: 'networkidle', timeout: 30000 });
  await page.locator('.cpdf__viewport img').first().waitFor({ timeout: 30000 });

  await appMenuItem(page, 'All tools…');
  const hub = page.getByRole('dialog', { name: 'All tools' });
  await hub.waitFor({ timeout: 5000 });
  await hub.getByRole('button', { name: /^Split PDF/ }).click({ timeout: 5000 });
  const dialog = page.getByRole('dialog', { name: 'Split PDF' });
  await dialog.waitFor({ timeout: 5000 });

  // Defaults: custom ranges, pre-filled with two halves → a 2-file preview.
  const input = dialog.getByTestId('split-ranges');
  await input.waitFor({ timeout: 5000 });
  assert(await dialog.getByRole('radio', { name: /Custom ranges/ }).isChecked({ timeout: 3000 }), 'Custom ranges is the default mode');
  assert((await input.inputValue({ timeout: 3000 })) === '1-2, 3', `default ranges are "1-2, 3" (got "${await input.inputValue()}")`);

  // Live validation: an out-of-range page explains itself and disables Split.
  await input.fill('1-2, 9', { timeout: 3000 });
  const err = dialog.getByTestId('split-input-error');
  await err.waitFor({ timeout: 3000 });
  assert(/Page 9 doesn't exist — this PDF has 3 pages/.test(await err.textContent({ timeout: 3000 })), 'out-of-range page gets a plain-language error');
  assert((await input.getAttribute('aria-invalid', { timeout: 3000 })) === 'true', 'invalid input is marked aria-invalid');
  const submit = dialog.locator('button[type=submit]');
  assert(await submit.isDisabled({ timeout: 3000 }), 'Split is disabled while the ranges are invalid');

  // Custom ranges → ZIP with two files.
  await input.fill('1-2, 3', { timeout: 3000 });
  await err.waitFor({ state: 'detached', timeout: 3000 });
  const preview = await dialog.getByTestId('split-preview').textContent({ timeout: 3000 });
  assert(/2 files in .*-split\.zip/.test(preview) && /-p1-2\.pdf — 2 pages/.test(preview) && /-p3\.pdf — 1 page/.test(preview), `preview lists the resulting files (${preview})`);
  const [zipDl] = await Promise.all([
    page.waitForEvent('download', { timeout: 15000 }),
    submit.click({ timeout: 3000 }),
  ]);
  assert(/-split\.zip$/.test(zipDl.suggestedFilename()), `ZIP download is named *-split.zip (${zipDl.suggestedFilename()})`);
  const zipPath = join(dir, 'out.zip');
  await zipDl.saveAs(zipPath);
  const entries = unzipSync(new Uint8Array(await readFile(zipPath)));
  const names = Object.keys(entries).sort();
  assert(names.length === 2 && names[0].endsWith('-p1-2.pdf') && names[1].endsWith('-p3.pdf'), `ZIP holds -p1-2.pdf and -p3.pdf (${names.join(', ')})`);
  assert((await pageCount(entries[names[0]])) === 2, 'p1-2.pdf has 2 pages');
  assert((await pageCount(entries[names[1]])) === 1, 'p3.pdf has 1 page');
  const result = dialog.getByTestId('split-result');
  await result.waitFor({ timeout: 5000 });
  assert(/2 files saved as/.test(await result.textContent({ timeout: 3000 })), 'result summarises the files');

  // Extract pages 1 and 3 → one PDF, downloaded directly.
  await dialog.getByRole('button', { name: 'Split another way' }).click({ timeout: 3000 });
  await dialog.getByRole('radio', { name: /Extract pages/ }).check({ timeout: 3000 });
  await dialog.getByTestId('split-ranges').fill('3, 1', { timeout: 3000 });
  const [pdfDl] = await Promise.all([
    page.waitForEvent('download', { timeout: 15000 }),
    dialog.locator('button[type=submit]').click({ timeout: 3000 }),
  ]);
  assert(/-extracted\.pdf$/.test(pdfDl.suggestedFilename()), `single output downloads as a PDF (${pdfDl.suggestedFilename()})`);
  const pdfPath = join(dir, 'extract.pdf');
  await pdfDl.saveAs(pdfPath);
  assert((await pageCount(await readFile(pdfPath))) === 2, 'extracted PDF has 2 pages');

  // One file per page → ZIP of 3 single-page PDFs.
  await dialog.getByRole('button', { name: 'Split another way' }).click({ timeout: 3000 });
  await dialog.getByRole('radio', { name: /One file per page/ }).check({ timeout: 3000 });
  const [eachDl] = await Promise.all([
    page.waitForEvent('download', { timeout: 15000 }),
    dialog.locator('button[type=submit]').click({ timeout: 3000 }),
  ]);
  const eachPath = join(dir, 'each.zip');
  await eachDl.saveAs(eachPath);
  const each = unzipSync(new Uint8Array(await readFile(eachPath)));
  const counts = await Promise.all(Object.values(each).map(pageCount));
  assert(counts.length === 3 && counts.every((c) => c === 1), `one-per-page ZIP has 3 single-page PDFs (${counts})`);

  // FUN-4: By file size with the DEFAULT (5) and a typed whole number (8) runs —
  // the native step constraint used to reject both and Split silently did nothing.
  for (const mb of ['5', '8']) {
    await dialog.getByRole('button', { name: 'Split another way' }).click({ timeout: 3000 });
    await dialog.getByRole('radio', { name: /By file size/ }).check({ timeout: 3000 });
    await dialog.getByTestId('split-size').fill(mb, { timeout: 3000 });
    const [sizeDl] = await Promise.all([
      page.waitForEvent('download', { timeout: 20000 }),
      dialog.locator('button[type=submit]').click({ timeout: 3000 }),
    ]);
    const sizePath = join(dir, `size-${mb}.pdf`);
    await sizeDl.saveAs(sizePath);
    assert((await pageCount(await readFile(sizePath))) === 3, `split by size ${mb} MB runs and downloads (all 3 pages fit in one file)`);
  }

  // Done closes the hub; the open document is untouched.
  await dialog.getByRole('button', { name: 'Done' }).click({ timeout: 3000 });
  await dialog.waitFor({ state: 'detached', timeout: 3000 });
  const total = await page.locator('.cpdf__pagetotal').textContent({ timeout: 3000 });
  assert(/3/.test(total ?? ''), 'open document still has 3 pages');
  assert(errors.length === 0, `no page errors (${errors.join(' | ')})`);
} catch (e) {
  console.error('FAIL: exception', e);
  failed = true;
} finally {
  await browser.close();
  server.close();
}
process.exit(failed ? 1 : 0);
