// E2E: tables WITHOUT ruling lines (and half-ruled) — recreated and exported.
//
// A. Scan (fixtures/tables-scan.pdf, image only) → Convert scan to editable PDF
//    → Recreate: the review finds the borderless invoice table (bold header,
//    right-aligned numbers, a wrapped description = one multi-line cell) and the
//    header-only-ruled contacts table — not the two columns of prose. Copy as
//    CSV / Copy as Markdown / Download CSV give the right cells; Export tables
//    (.zip of CSV) holds both; Export as Markdown has the heading, paragraph and
//    both tables in reading order. The recreated PDF draws the tables as real
//    cells (numbers right-aligned), with grid lines by default and without them
//    after "Add grid lines" is turned off.
// B. Digital PDF (fixtures/tables-digital.pdf) → Tools hub → Extract tables:
//    the same two tables from the text runs, exported as CSV / ZIP / Markdown.
// Downloads the PaddleOCR models (~21 MB) on first run, like verify-ocr.
//
// Usage: node tools/render-parity/verify-scan-tables.mjs   [SHOTS=dir]
import { createServer } from 'node:http';
import { readFile, mkdtemp } from 'node:fs/promises';
import { join, normalize, extname, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { chromium } from 'playwright-core';
import { appMenu, appMenuItem } from './ui-helpers.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../apps/web/dist');
const shots = process.env.SHOTS || null;
const port = 8487;
const origin = `http://127.0.0.1:${port}`;
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.pdf': 'application/pdf', '.svg': 'image/svg+xml', '.ttf': 'font/ttf', '.png': 'image/png' };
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
const context = await browser.newContext({ viewport: { width: 1400, height: 1000 }, acceptDownloads: true });
await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
const page = await context.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error') console.log('CONSOLE', m.text().slice(0, 200)); });
const dir = await mkdtemp(join(tmpdir(), 'cpdf-tables-'));
const expected = JSON.parse(await readFile(join(here, 'fixtures/tables.json'), 'utf8'));
const hub = () => page.locator('.tools-hub');
const csvRows = (s) => s.replace(/^﻿/, '').trimEnd().split(/\r?\n/).map((l) => l.split(','));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const lev = (a, b) => {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...new Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
};
/** Scanned text: same shape, ≥ 90 % of cells exact, the rest within an OCR slip (≤ 2 characters). */
const close = (a, b) => a.length === b.length && a.every((r, i) => r.length === b[i].length) &&
  a.flat().filter((c, k) => c === b.flat()[k]).length >= a.flat().length * 0.9 && a.flat().every((c, k) => lev(c, b.flat()[k]) <= 2);
const clip = () => page.evaluate(() => navigator.clipboard.readText());
const download = async (button, name) => {
  const out = join(dir, name);
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 120000 }), button.click()]);
  await dl.saveAs(out);
  return out;
};
const unzip = (f) => JSON.parse(execFileSync('python3', ['-c', 'import zipfile,sys,json\nz=zipfile.ZipFile(sys.argv[1])\nprint(json.dumps({n: z.read(n).decode("utf-8-sig") for n in z.namelist()}))', f]).toString());
const openTool = async (title) => {
  await appMenuItem(page, 'All tools…');
  await page.locator('.tools-hub__card', { hasText: title }).click();
  await page.locator('#tools-hub-title', { hasText: title }).waitFor({ timeout: 5000 });
};

try {
  // ── A. Scan → Recreate.
  await page.goto(`${origin}/?src=${encodeURIComponent('/fixtures/tables-scan.pdf')}`, { waitUntil: 'networkidle', timeout: 60000 });
  await page.locator('.cpdf__viewport img').first().waitFor({ timeout: 60000 });
  if (shots) await page.screenshot({ path: `${shots}/tables-0-scan.png` });
  await openTool('Convert scan to editable PDF');
  await page.getByTestId('scan-editable-start').click();
  await page.getByTestId('recreate-summary').waitFor({ timeout: 400000 });
  const tables = page.getByTestId('recreate-table');
  const n = await tables.count();
  assert(n === 2, `the review lists the two tables (and not the prose columns): ${n}`);
  assert((await tables.evaluateAll((els) => els.map((e) => e.getAttribute('data-inferred')))).every((v) => v === 'true'), 'both were found from the layout (no full grid of rules)');
  await page.getByTestId('recreate-preview').first().waitFor({ timeout: 120000 });
  if (shots) await hub().screenshot({ path: `${shots}/tables-1-review.png` });

  await tables.nth(0).getByRole('button', { name: 'Copy as CSV' }).click();
  const inv = csvRows(await clip());
  console.log('invoice CSV:', JSON.stringify(inv));
  assert(close(inv, expected.invoice), 'Copy as CSV: the borderless invoice table, cell for cell (wrapped description joined)');
  await tables.nth(1).getByRole('button', { name: 'Copy as Markdown' }).click();
  const md2 = await clip();
  console.log('contacts MD:\n' + md2);
  assert(md2.startsWith('| Name | Role | Office |\n| --- | --- | --- |\n| Maria Lopez | Director | Madrid |'), 'Copy as Markdown: the header-only-ruled table with its header row');
  const csv2 = await download(tables.nth(1).getByRole('button', { name: 'Download CSV' }), 'contacts.csv');
  assert(close(csvRows(await readFile(csv2, 'utf8')), expected.contacts), 'Download CSV: the contacts table');
  const zip = unzip(await download(hub().getByRole('button', { name: 'Export tables (.zip of CSV)' }), 'tables.zip'));
  assert(Object.keys(zip).length === 2 && close(csvRows(Object.values(zip)[0]), expected.invoice), `Export tables: a ZIP of ${Object.keys(zip).length} CSV files (${Object.keys(zip).join(', ')})`);
  const mdAll = await readFile(await download(hub().getByRole('button', { name: 'Export as Markdown' }), 'doc.md'), 'utf8');
  console.log('document MD:\n' + mdAll);
  assert(/^# Invoice 2291/m.test(mdAll), 'Markdown: the heading');
  assert(/Thank you for your order/.test(mdAll), 'Markdown: the paragraph');
  assert(/\| Item \| Qty \| Unit price \| Amount \|\n\| --- \| ---: \| ---: \| ---: \|/.test(mdAll), 'Markdown: the invoice table with right-aligned number columns');
  assert(mdAll.indexOf('Invoice 2291') < mdAll.indexOf('| Item') && mdAll.indexOf('| Item') < mdAll.indexOf('| Name') && mdAll.indexOf('| Name') < mdAll.indexOf('northern'), 'Markdown: reading order heading → invoice → contacts → prose');
  assert(/The northern of+ices handled most of the winter orders and kept their stock levels/.test(mdAll), 'Markdown: prose lines joined into paragraphs');

  const PDF = `
import fitz, json, sys
p = fitz.open(sys.argv[1])[0]
words = p.get_text('words')
def x1(t): return [w[2] for w in words if w[4] == t]
print(json.dumps(dict(text=p.get_text(), drawings=len(p.get_drawings()), a480=x1('480.00'), a180=x1('180.00'), a15=x1('15.00'), invisible=sum(1 for t in p.get_texttrace() if t['type'] == 3))))`;
  const withGrid = JSON.parse(execFileSync('python3', ['-c', PDF, await download(hub().getByRole('button', { name: 'Download', exact: true }), 'grid.pdf')]).toString());
  console.log('recreated:', JSON.stringify({ ...withGrid, text: withGrid.text.slice(0, 200) }));
  assert(withGrid.invisible === 0 && /Laser printer/.test(withGrid.text) && /Support lead/.test(withGrid.text), 'the recreated tables are real visible text');
  assert(withGrid.a480.length === 1 && withGrid.a180.length >= 2 && Math.abs(withGrid.a480[0] - Math.max(...withGrid.a180)) < 1.5 && Math.abs(withGrid.a15[0] - Math.min(...withGrid.a180)) < 1.5, `numbers are right-aligned in their columns (480.00 / 180.00 end at ${withGrid.a480[0]?.toFixed(1)} / ${Math.max(...withGrid.a180).toFixed(1)}; 15.00 / 180.00 at ${withGrid.a15[0]?.toFixed(1)} / ${Math.min(...withGrid.a180).toFixed(1)})`);
  assert(withGrid.drawings >= 18, `grid lines drawn for both inferred tables by default (${withGrid.drawings})`);
  await tables.nth(0).getByRole('checkbox', { name: /Add grid lines/ }).uncheck();
  await page.waitForTimeout(300);
  const noGrid = JSON.parse(execFileSync('python3', ['-c', PDF, await download(hub().getByRole('button', { name: 'Download', exact: true }), 'nogrid.pdf')]).toString());
  assert(noGrid.drawings < withGrid.drawings && noGrid.drawings >= 7, `"Add grid lines" off keeps the invoice borderless (${withGrid.drawings} → ${noGrid.drawings} lines)`);
  if (shots) {
    await page.waitForTimeout(1500);
    await hub().screenshot({ path: `${shots}/tables-2-review-borderless.png` });
    execFileSync('python3', ['-c', 'import fitz,sys\nfitz.open(sys.argv[1])[0].get_pixmap(dpi=80).save(sys.argv[2])', join(dir, 'grid.pdf'), `${shots}/tables-3-recreated.png`]);
  }

  // ── B. Digital PDF → Extract tables.
  await page.goto(`${origin}/?src=${encodeURIComponent('/fixtures/tables-digital.pdf')}`, { waitUntil: 'networkidle', timeout: 60000 });
  await page.locator('.cpdf__viewport img').first().waitFor({ timeout: 60000 });
  await openTool('Extract tables');
  await page.getByTestId('xtables-start').click();
  await page.getByTestId('xtables-summary').waitFor({ timeout: 60000 });
  const xt = page.getByTestId('xtable');
  assert((await xt.count()) === 2, `Extract tables finds the two tables in the digital PDF (${await xt.count()})`);
  await xt.nth(0).getByRole('button', { name: 'Copy as CSV' }).click();
  const dinv = csvRows(await clip());
  console.log('digital invoice:', JSON.stringify(dinv));
  assert(same(dinv, expected.invoice), 'digital: the invoice table, cell for cell');
  await xt.nth(1).getByRole('button', { name: 'Copy as CSV' }).click();
  assert(same(csvRows(await clip()), expected.contacts), 'digital: the contacts table');
  if (shots) await hub().screenshot({ path: `${shots}/tables-4-extract.png` });
  const dzip = unzip(await download(hub().getByRole('button', { name: 'Download all (.zip of CSV)' }), 'digital.zip'));
  assert(Object.keys(dzip).length === 2, 'digital: Download all gives a ZIP of two CSV files');
  const dmd = await readFile(await download(hub().getByRole('button', { name: 'Download Markdown' }), 'digital.md'), 'utf8');
  assert(/## Page 1, table 1/.test(dmd) && /\| Laser printer \| 2 \| 240\.00 \| 480\.00 \|/.test(dmd), 'digital: Download Markdown has the tables');

  // ── C. Fully ruled invoice (FUN-5): the column lines decide the columns, so
  // the narrow "Item" column isn't merged into "Description".
  await page.goto(`${origin}/?src=${encodeURIComponent('/fixtures/ruled-invoice.pdf')}`, { waitUntil: 'networkidle', timeout: 60000 });
  await page.locator('.cpdf__viewport img').first().waitFor({ timeout: 60000 });
  await openTool('Extract tables');
  await page.getByTestId('xtables-start').click();
  await page.getByTestId('xtables-summary').waitFor({ timeout: 60000 });
  const rxt = page.getByTestId('xtable');
  assert((await rxt.count()) === 1, `ruled invoice: one table (${await rxt.count()})`);
  await rxt.nth(0).getByRole('button', { name: 'Copy as CSV' }).click();
  const rinv = csvRows(await clip());
  console.log('ruled invoice:', JSON.stringify(rinv.slice(0, 2)));
  assert(same(rinv[0], ['Item', 'Description', 'Qty', 'Unit', 'Total']), 'ruled invoice: 5 columns in the header');
  assert(same(rinv[1], ['SKU-4400', 'Widget model A with extended warranty', '1', '$20.00', '$20.00']), 'ruled invoice: SKU and description in separate cells');
  assert(rinv.length === 11, `ruled invoice: 11 rows (${rinv.length})`);
  assert(errors.length === 0, `no page errors (${errors.join(' | ')})`);
} catch (err) {
  console.log('DRIVER ERROR:', err.stack || err.message);
  if (shots) await page.screenshot({ path: `${shots}/tables-error.png` }).catch(() => {});
  failed = true;
} finally {
  await browser.close();
  server.close();
}
console.log(`RESULT: ${failed ? 'FAIL' : 'PASS'}`);
process.exit(failed ? 1 : 0);
