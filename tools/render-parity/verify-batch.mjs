// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0
//
// E2E: Batch mode (/?tool=batch).
//  1. 5 PDFs (3 plain, 1 password-protected [fixtures/locked.pdf, "secret"], 1
//     corrupt) → Action Compress → Page numbers ("Page {n} of {p}") → the ZIP has
//     4 valid PDFs, each numbered, plus errors.txt; the corrupt one shows an error
//     row with a plain reason; the rest still complete.
//  2. Save as a reusable Action → reload → re-run the saved Action → same result.
//  3. Merge all into one → a single PDF with every page (protected one included).
//  4. Phone width (390px): Run bar visible without scrolling.
//
//   pnpm build:web && cp tools/render-parity/fixtures/sample.pdf apps/web/dist/
//   node tools/render-parity/verify-batch.mjs
import { createServer } from 'node:http';
import { readFile, writeFile, mkdtemp, mkdir } from 'node:fs/promises';
import { join, normalize, extname, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { chromium } from 'playwright-core';
import { PDFDocument, StandardFonts } from 'pdf-lib';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../apps/web/dist');
const fixtures = resolve(here, 'fixtures');
const work = await mkdtemp(join(tmpdir(), 'cpdf-batch-'));
const shots = process.env.BATCH_SHOTS || '';
if (shots) await mkdir(shots, { recursive: true });
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.pdf': 'application/pdf', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.ttf': 'font/ttf' };

async function makePdf(label, pages) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < pages; i++) {
    const p = doc.addPage([612, 792]);
    p.drawText(`${label} — body text on page ${i + 1}.`, { x: 72, y: 700, size: 16, font });
  }
  return doc.save();
}
const files = {
  'alpha.pdf': await makePdf('Alpha', 2),
  'beta.pdf': await makePdf('Beta', 3),
  'gamma.pdf': await makePdf('Gamma', 1),
  'broken.pdf': new TextEncoder().encode('%PDF-1.7\n1 0 obj << /Type /Catalog >> endobj\nthis file is truncated garbage\n'),
};
for (const [n, b] of Object.entries(files)) await writeFile(join(work, n), b);
await writeFile(join(work, 'locked.pdf'), await readFile(join(fixtures, 'locked.pdf')));
const lockedPages = (await PDFDocument.load(await readFile(join(fixtures, 'locked.pdf')), { ignoreEncryption: true })).getPageCount();
const inputPaths = ['alpha.pdf', 'beta.pdf', 'locked.pdf', 'broken.pdf', 'gamma.pdf'].map((n) => join(work, n));

const server = createServer(async (req, res) => {
  try {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p.endsWith('/')) p += 'index.html';
    const rel = normalize(p).replace(/^(\.\.[/\\])+/, '');
    const b = await readFile(join(root, rel));
    res.setHeader('Content-Type', MIME[extname(rel)] || 'application/octet-stream');
    res.end(b);
  } catch { res.statusCode = 404; res.end('nf'); }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const PORT = server.address().port;
const mac = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const browser = await chromium.launch({ ...(existsSync(mac) ? { executablePath: mac } : {}), headless: true });
let failed = false;
const assert = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'}: ${m}`); if (!c) failed = true; };

/** Minimal STORE-zip reader (the app writes stored entries). */
function unzipStore(buf) {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let eocd = buf.length - 22;
  while (eocd >= 0 && dv.getUint32(eocd, true) !== 0x06054b50) eocd--;
  const count = dv.getUint16(eocd + 10, true);
  let off = dv.getUint32(eocd + 16, true);
  const out = {};
  for (let i = 0; i < count; i++) {
    const size = dv.getUint32(off + 20, true);
    const nlen = dv.getUint16(off + 28, true), xlen = dv.getUint16(off + 30, true), clen = dv.getUint16(off + 32, true);
    const local = dv.getUint32(off + 42, true);
    const name = new TextDecoder().decode(buf.subarray(off + 46, off + 46 + nlen));
    const lnl = dv.getUint16(local + 26, true), lxl = dv.getUint16(local + 28, true);
    out[name] = buf.subarray(local + 30 + lnl + lxl, local + 30 + lnl + lxl + size);
    off += 46 + nlen + xlen + clen;
  }
  return out;
}

const pymupdfText = (path) => {
  try { return execFileSync('python3', ['-c', 'import fitz, sys\nd = fitz.open(sys.argv[1])\nprint("\\f".join(p.get_text() for p in d))', path], { encoding: 'utf8', timeout: 20000 }); }
  catch (e) { console.log('NOTE: pymupdf unavailable, skipping text assertions:', String(e.message).split('\n')[0]); return null; }
};

async function openBatch(viewport = { width: 1280, height: 900 }, page) {
  page ??= await browser.newPage({ viewport, acceptDownloads: true });
  page.setDefaultTimeout(15000);
  page.__errs = [];
  page.on('pageerror', (e) => page.__errs.push(String(e)));
  await page.goto(`http://127.0.0.1:${PORT}/?tool=batch`, { waitUntil: 'load', timeout: 30000 });
  await page.getByTestId('batch-bar').waitFor({ state: 'visible', timeout: 30000 });
  return page;
}
async function addAll(page) {
  await page.getByTestId('batch-file-input').setInputFiles(inputPaths);
  await page.locator('[data-testid="batch-row"]').nth(4).waitFor();
  // Wait until the files are inspected (page counts + protection).
  await page.waitForFunction(() => ![...document.querySelectorAll('[data-testid="batch-row"]')].some((r) => r.textContent.includes('Checking…')), null, { timeout: 30000 });
  await page.getByTestId('batch-row-password').fill('secret');
}
async function runAndZip(page, label) {
  await page.getByTestId('batch-run').click();
  await page.getByTestId('batch-summary').waitFor({ timeout: 90000 });
  if (shots) await page.screenshot({ path: join(shots, `${label}-summary.png`) });
  const dl = page.waitForEvent('download');
  await page.getByTestId('batch-download').click();
  const d = await dl;
  const p = join(work, `${label}-${d.suggestedFilename()}`);
  await d.saveAs(p);
  return { path: p, name: d.suggestedFilename(), bytes: new Uint8Array(await readFile(p)) };
}

async function checkNumberedZip(zip, label) {
  assert(zip.name.endsWith('.zip'), `${label}: downloads a ZIP (${zip.name})`);
  const entries = unzipStore(zip.bytes);
  const pdfs = Object.keys(entries).filter((n) => n.endsWith('.pdf')).sort();
  assert(pdfs.length === 4, `${label}: ZIP has 4 PDFs (${pdfs.join(', ')})`);
  assert(pdfs.every((n) => /-processed\.pdf$/.test(n)), `${label}: default naming {name}-processed.pdf`);
  assert('errors.txt' in entries && /broken\.pdf/.test(new TextDecoder().decode(entries['errors.txt'])), `${label}: errors.txt lists the corrupt file`);
  const expectPages = { 'alpha-processed.pdf': 2, 'beta-processed.pdf': 3, 'gamma-processed.pdf': 1, 'locked-processed.pdf': lockedPages };
  for (const n of pdfs) {
    let ok = false, pages = 0;
    try { const d = await PDFDocument.load(entries[n]); pages = d.getPageCount(); ok = !d.isEncrypted; } catch { ok = false; }
    assert(ok && pages === expectPages[n], `${label}: ${n} is a valid, unencrypted PDF with ${expectPages[n]} pages (got ${pages})`);
    const fp = join(work, `${label}-${n}`);
    await writeFile(fp, entries[n]);
    const text = pymupdfText(fp);
    if (text != null) {
      const per = text.split('\f');
      assert(per.every((t, i) => t.includes(`Page ${i + 1} of ${pages}`)), `${label}: ${n} every page carries "Page n of ${pages}"`);
    }
  }
}

try {
  // ── 1. Chain on 5 files ─────────────────────────────────────────────────
  const page = await openBatch();
  if (shots) await page.screenshot({ path: join(shots, '1-empty.png') });
  await page.getByTestId('batch-add-step').selectOption('compress');
  await page.getByTestId('batch-add-step').selectOption('page-numbers');
  const pn = page.locator('[data-step="page-numbers"]');
  await pn.getByLabel('Format').selectOption('Page {n} of {p}');
  await addAll(page);
  const statuses = await page.locator('[data-testid="batch-row"] .batch__status').allTextContents();
  assert(statuses.some((s) => /Password entered/.test(s)), `the locked PDF is detected and its password field filled (${statuses.join(' | ')})`);
  assert(statuses.some((s) => /damaged/i.test(s)), 'the corrupt PDF is flagged before running');
  if (shots) await page.screenshot({ path: join(shots, '2-ready.png') });
  const zip1 = await runAndZip(page, 'chain');
  const errRows = page.locator('[data-testid="batch-summary-row"][data-status="error"]');
  assert(await errRows.count() === 1, 'exactly one error row');
  const reason = (await errRows.first().textContent()) || '';
  assert(/broken\.pdf/.test(reason) && /damaged|couldn’t|could not/i.test(reason) && !/undefined|TypeError/.test(reason), `plain-language reason: "${reason.trim()}"`);
  assert(await page.locator('[data-testid="batch-summary-row"][data-status="done"]').count() === 4, '4 files processed');
  const results = await page.locator('[data-testid="batch-result"]').allTextContents();
  assert(results.length === 4 && results.every((t) => /Compress PDF: (already optimised|saved \d+%)/.test(t) && /Page numbers: added to \d+ pages?/.test(t)), `each result names every step (${results[0]})`);
  const grew = await page.locator('[data-testid="batch-summary-row"][data-status="done"]').evaluateAll((rows) => rows.map((r) => r.textContent));
  assert(grew.every((t) => { const m = t.match(/([\d.]+) (B|KB|MB) → ([\d.]+) (B|KB|MB)/); if (!m) return false; const v = (n, u) => Number(n) * (u === 'MB' ? 1048576 : u === 'KB' ? 1024 : 1); return v(m[3], m[4]) <= v(m[1], m[2]) || /\+[\d.]+ (B|KB|MB) from /.test(t); }), 'a file that grew says which step added the bytes');
  await checkNumberedZip(zip1, 'chain');

  // ── 2. Save the Action, reload, re-run it ──────────────────────────────
  await page.getByRole('button', { name: 'Change' }).click();
  await page.getByRole('button', { name: 'Save as a reusable Action' }).click();
  await page.getByLabel('Action name').fill('Shrink and number');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByText('Saved the Action “Shrink and number”').waitFor();
  const page2 = await openBatch(undefined, page);
  await page2.getByTestId('batch-saved').selectOption({ label: 'Shrink and number' });
  const loaded = await page2.locator('[data-testid="batch-step"]').evaluateAll((els) => els.map((e) => e.dataset.step));
  assert(JSON.stringify(loaded) === JSON.stringify(['compress', 'page-numbers']), `saved Action reloads its steps (${loaded})`);
  await addAll(page2);
  const zip2 = await runAndZip(page2, 'saved');
  await checkNumberedZip(zip2, 'saved');

  // ── 3. Merge all into one ──────────────────────────────────────────────
  const page3 = await openBatch();
  await page3.getByRole('button', { name: 'Merge all into one' }).click();
  await page3.getByTestId('batch-file-input').setInputFiles(inputPaths.filter((p) => !p.endsWith('broken.pdf')));
  await page3.waitForFunction(() => document.querySelectorAll('[data-testid="batch-row"]').length === 4 && ![...document.querySelectorAll('[data-testid="batch-row"]')].some((r) => r.textContent.includes('Checking…')), null, { timeout: 30000 });
  await page3.getByTestId('batch-row-password').fill('secret');
  const merged = await runAndZip(page3, 'merge');
  assert(merged.name === 'merged.pdf', `merge downloads one PDF (${merged.name})`);
  let mergedPages = 0;
  try { mergedPages = (await PDFDocument.load(merged.bytes)).getPageCount(); } catch { /* */ }
  assert(mergedPages === 2 + 3 + 1 + lockedPages, `merged PDF has all ${2 + 3 + 1 + lockedPages} pages (got ${mergedPages})`);

  // ── 4. Phone layout ────────────────────────────────────────────────────
  const phone = await openBatch({ width: 390, height: 800 });
  await phone.getByRole('button', { name: 'Compress', exact: true }).click();
  await phone.getByTestId('batch-file-input').setInputFiles(inputPaths.slice(0, 2));
  await phone.locator('[data-testid="batch-row"]').nth(1).waitFor();
  const bar = await phone.getByTestId('batch-run').boundingBox();
  assert(bar && bar.y + bar.height <= 800 && bar.x >= 0 && bar.x + bar.width <= 390, 'phone: Run button visible without scrolling');
  const overflow = await phone.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  assert(!overflow, 'phone: no horizontal page scroll');
  if (shots) await phone.screenshot({ path: join(shots, '4-phone.png') });

  for (const p of [page, page3, phone]) assert(p.__errs.length === 0, `no page errors (${p.__errs.join('; ')})`);
} catch (e) {
  console.log('FAIL: driver error', e);
  failed = true;
} finally {
  await browser.close();
  server.close();
}
console.log(failed ? 'verify-batch: FAILED' : 'verify-batch: ALL PASS');
process.exit(failed ? 1 : 0);
