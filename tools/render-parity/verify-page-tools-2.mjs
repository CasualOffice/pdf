// Headless E2E: page tools (wave 2) through the Tools hub UI, outputs checked
// with pdf-lib + PyMuPDF.
//   Page numbers (multi.pdf, skip cover, "Page {n} of {p}") → text on pages 2–3 only
//   N-up (multi.pdf, 4 per sheet)       → 1 landscape-or-portrait sheet with all 3 pages' text
//   Remove blank (generated 5-page doc) → the 2 blank pages detected + removed
//   Alternate & mix (duplex scan order) → pages back in reading order P1…P6
//   Attachments (sample.pdf)            → add a file → in the bytes → Replace → listed → Save extracts it
//
// Usage (after `pnpm build:web && cp tools/render-parity/fixtures/sample.pdf apps/web/dist/`):
//   node tools/render-parity/verify-page-tools-2.mjs
// Optional: SHOTS=/some/dir to save screenshots of each panel.
import { createServer } from 'node:http';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync, mkdtempSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, normalize, extname, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { appMenu } from './ui-helpers.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../apps/web/dist');
const fixtures = resolve(here, 'fixtures');
let port = 0; // assigned on listen (no clash with parallel runs)
const SHOTS = process.env.SHOTS;
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.wasm': 'application/wasm', '.pdf': 'application/pdf', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.ttf': 'font/ttf' };

// ── Generated fixtures (served from memory) ──────────────────────────────────
// '' = empty page, '.' = empty page with a speck of scanner dust.
async function textPages(labels) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const l of labels) {
    const p = doc.addPage([400, 520]);
    if (l && l !== '.') {
      p.drawText(l, { x: 40, y: 460, size: 28, font });
      for (let i = 0; i < 12; i++) p.drawText(`Body line ${i + 1} of page ${l}, enough ink to count.`, { x: 40, y: 410 - i * 24, size: 12, font });
    } else if (l === '.') {
      p.drawRectangle({ x: 200, y: 260, width: 4, height: 4, color: rgb(0.2, 0.2, 0.2) }); // scanner dust
    }
  }
  return doc.save();
}
const generated = {
  '/blanks.pdf': await textPages(['A', '', 'B', '.', 'C']),
  '/duplex.pdf': await textPages(['P1', 'P3', 'P5', 'P6', 'P4', 'P2']),
};

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    let p = decodeURIComponent(url.pathname);
    if (generated[p]) { res.setHeader('Content-Type', 'application/pdf'); res.end(Buffer.from(generated[p])); return; }
    if (p === '/' || p.endsWith('/')) p += 'index.html';
    const rel = normalize(p).replace(/^(\.\.[/\\])+/, '');
    let fp = join(root, rel);
    if (!existsSync(fp) && extname(fp) === '.pdf') fp = join(fixtures, rel);
    const body = await readFile(fp);
    res.setHeader('Content-Type', MIME[extname(fp)] || 'application/octet-stream');
    res.end(body);
  } catch { res.statusCode = 404; res.end('not found'); }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
port = server.address().port;

const macChrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const execPath = process.env.CHROME_PATH || (existsSync(macChrome) ? macChrome : undefined);
const browser = await chromium.launch({ ...(execPath ? { executablePath: execPath } : {}), headless: true });
const ctx = await browser.newContext({ acceptDownloads: true, viewport: { width: 1280, height: 900 } });
const page = await ctx.newPage();
page.setDefaultTimeout(15000);
page.on('pageerror', (e) => console.log('[pageerror]', e.message));

let failed = false;
const pass = (msg) => console.log('PASS:', msg);
const fail = (msg) => { console.error('FAIL:', msg); failed = true; };
const check = (cond, msg) => (cond ? pass(msg) : fail(msg));
const hub = () => page.locator('.tools-hub');
const tmp = mkdtempSync(join(tmpdir(), 'pt2e2e-'));
let n = 0;

/** PyMuPDF: per-page text + attachments. */
function inspect(bytes) {
  const f = join(tmp, `o${n++}.pdf`);
  return writeFile(f, bytes).then(() => JSON.parse(execFileSync('python3', ['-c', `
import fitz, json, sys
d = fitz.open(sys.argv[1])
print(json.dumps({"pages": [{"text": p.get_text(), "w": p.rect.width, "h": p.rect.height} for p in d], "files": d.embfile_names()}))
`, f], { cwd: tmp }).toString()));
}

async function shot(name) {
  if (!SHOTS) return;
  await mkdir(SHOTS, { recursive: true });
  await page.locator('.tools-hub').screenshot({ path: join(SHOTS, `pages-${name}.png`) });
}

async function openDoc(name) {
  await page.goto(`http://127.0.0.1:${port}/?src=/${name}`);
  await page.locator('.cpdf__viewport img').first().waitFor({ timeout: 60000 });
}

async function openTool(title) {
  await appMenu(page);
  await page.getByRole('menuitem', { name: 'All tools…' }).click();
  await hub().waitFor({ timeout: 5000 });
  const esc = title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  await page.locator('.tools-hub__card').filter({ has: page.locator('.tools-hub__name', { hasText: new RegExp(`^${esc}`) }) }).click();
  await page.locator('#tools-hub-title', { hasText: title }).waitFor({ timeout: 5000 });
}

async function downloadResult() {
  const [dl] = await Promise.all([
    page.waitForEvent('download', { timeout: 15000 }),
    hub().getByRole('button', { name: 'Download', exact: true }).click(),
  ]);
  return { name: dl.suggestedFilename(), bytes: new Uint8Array(await readFile(await dl.path())) };
}

try {
  // ── Page numbers ──────────────────────────────────────────────────────────
  await openDoc('multi.pdf');
  await openTool('Page numbers');
  const go = hub().getByRole('button', { name: /^Number \d+ pages?$/ });
  await go.waitFor({ timeout: 10000 });
  check(await hub().getByRole('radio', { name: 'Bottom centre' }).isChecked(), 'page numbers: bottom centre is the default');
  await hub().getByTestId('pagenum-skip').fill('1');
  await hub().getByTestId('pagenum-format').selectOption('Page {n} of {p}');
  await hub().getByRole('radio', { name: 'Bottom right' }).check();
  const preview = hub().getByTestId('pagenum-preview');
  await preview.waitFor({ timeout: 10000 });
  check((await preview.textContent()) === 'Page 1 of 2', `page numbers: live preview shows "${await preview.textContent()}"`);
  await page.waitForTimeout(400); // let the thumbnail paint for the screenshot
  await shot('page-numbers');
  check(/^Number 2 pages$/.test((await go.textContent()) ?? ''), 'page numbers: skipping the cover numbers 2 pages');
  await go.click();
  await hub().getByTestId('pagenum-result').waitFor({ timeout: 15000 });
  {
    const { name, bytes } = await downloadResult();
    check(name === 'multi-numbered.pdf', `page numbers: download name (${name})`);
    const r = await inspect(bytes);
    check(!/Page \d of 2/.test(r.pages[0].text), 'page numbers: cover page not numbered');
    check(r.pages[1].text.includes('Page 1 of 2') && r.pages[2].text.includes('Page 2 of 2'), 'page numbers: pages 2–3 read "Page 1 of 2", "Page 2 of 2"');
  }
  await hub().getByRole('button', { name: 'Replace in editor' }).click();
  await hub().waitFor({ state: 'detached', timeout: 5000 });
  pass('page numbers: replaced in editor');

  // ── N-up ──────────────────────────────────────────────────────────────────
  await openDoc('multi.pdf');
  await openTool('Pages per sheet');
  await hub().getByRole('radio', { name: /^4/ }).check();
  await hub().getByRole('checkbox', { name: /border/ }).check();
  await shot('n-up');
  await hub().getByRole('button', { name: 'Make 1 sheet' }).click();
  await hub().getByTestId('nup-result').waitFor({ timeout: 15000 });
  {
    const { bytes } = await downloadResult();
    const r = await inspect(bytes);
    check(r.pages.length === 1, `n-up: 3 pages → ${r.pages.length} sheet`);
    check(['ALPHA', 'BRAVO', 'CHARLIE'].every((w) => r.pages[0].text.includes(w)), 'n-up: all three pages’ text on the sheet (vector, selectable)');
  }
  await page.keyboard.press('Escape');

  // ── Booklet + Resize (light checks) ───────────────────────────────────────
  await openDoc('multi.pdf');
  await openTool('Make a booklet');
  await shot('booklet');
  await hub().getByRole('button', { name: /^Make booklet/ }).click();
  await hub().getByTestId('booklet-result').waitFor({ timeout: 15000 });
  {
    const r = await inspect((await downloadResult()).bytes);
    check(r.pages.length === 2 && r.pages[0].w > r.pages[0].h, `booklet: 3 pages → 2 landscape sides (${r.pages.length})`);
    check(r.pages[0].text.includes('ALPHA') && r.pages[1].text.includes('BRAVO') && r.pages[1].text.includes('CHARLIE'), 'booklet: front = [blank, 1], back = [2, 3]');
  }
  await page.keyboard.press('Escape');
  await openDoc('sample.pdf');
  await openTool('Resize pages');
  await hub().getByRole('button', { name: /^Resize 1 page$/ }).waitFor({ timeout: 10000 });
  await hub().getByRole('combobox', { name: 'Size' }).selectOption('a3');
  await shot('resize');
  await hub().getByRole('button', { name: /^Resize 1 page$/ }).click();
  await hub().getByTestId('resize-result').waitFor({ timeout: 15000 });
  {
    const r = await inspect((await downloadResult()).bytes);
    check(Math.abs(r.pages[0].w - 841.89) < 1 && Math.abs(r.pages[0].h - 1190.55) < 1, `resize: page is A3 (${r.pages[0].w}×${r.pages[0].h})`);
    check(r.pages[0].text.includes('Casual PDF'), 'resize: text kept');
  }
  await page.keyboard.press('Escape');

  // ── Split: pages in half ──────────────────────────────────────────────────
  await openDoc('multi.pdf');
  await openTool('Split PDF');
  await hub().getByRole('radio', { name: /Split pages in half/ }).check();
  await shot('split-half');
  await hub().getByRole('button', { name: 'Split pages in half' }).click();
  await hub().getByTestId('split-half-result').waitFor({ timeout: 15000 });
  {
    const r = await inspect((await downloadResult()).bytes);
    check(r.pages.length === 6, `split in half: 3 → ${r.pages.length} pages`);
  }
  await page.keyboard.press('Escape');

  // ── Remove blank pages ────────────────────────────────────────────────────
  await openDoc('blanks.pdf');
  await openTool('Remove blank pages');
  const removeBtn = hub().getByRole('button', { name: /^Remove \d+ pages?$/ });
  await removeBtn.waitFor({ timeout: 20000 });
  check((await removeBtn.textContent()) === 'Remove 2 pages', `remove blank: detected 2 blank pages ("${await removeBtn.textContent()}")`);
  check(await hub().locator('.blank-thumb').count() === 2, 'remove blank: preview shows the 2 detected pages');
  await shot('remove-blank');
  // Strictest setting: the page with a dust speck is no longer "blank".
  await hub().getByTestId('blank-sensitivity').fill('0');
  check((await removeBtn.textContent()) === 'Remove 1 page', `remove blank: strictest sensitivity keeps the dusty page ("${await removeBtn.textContent()}")`);
  await hub().getByTestId('blank-sensitivity').fill('2');
  await removeBtn.click();
  await hub().getByTestId('blank-result').waitFor({ timeout: 15000 });
  {
    const { bytes } = await downloadResult();
    const r = await inspect(bytes);
    check(r.pages.length === 3, `remove blank: 5 → ${r.pages.length} pages`);
    check(r.pages.every((p) => p.text.trim().length > 0), 'remove blank: every remaining page has text');
  }
  await page.keyboard.press('Escape');

  // ── Alternate & mix (duplex scan) ─────────────────────────────────────────
  await openDoc('duplex.pdf');
  await openTool('Alternate & mix');
  check(await hub().getByRole('checkbox', { name: /Reverse backs/ }).isChecked(), 'mix: duplex mode reverses the backs by default');
  await shot('alternate-mix');
  await hub().getByRole('button', { name: 'Mix pages' }).click();
  await hub().getByTestId('mix-result').waitFor({ timeout: 15000 });
  {
    const { bytes } = await downloadResult();
    const r = await inspect(bytes);
    const order = r.pages.map((p) => /P\d/.exec(p.text)?.[0]);
    check(order.join(',') === 'P1,P2,P3,P4,P5,P6', `mix: reading order restored (${order.join(',')})`);
  }
  await page.keyboard.press('Escape');

  // ── Attachments ───────────────────────────────────────────────────────────
  await openDoc('sample.pdf');
  await openTool('Attachments');
  await hub().getByTestId('attach-empty').waitFor({ timeout: 10000 });
  pass('attachments: empty state shown');
  const payload = 'name,amount\nalice,10\nbob,20\n';
  await hub().getByTestId('attach-file').setInputFiles({ name: 'invoice.csv', mimeType: 'text/csv', buffer: Buffer.from(payload) });
  await hub().locator('.attach-list__item--new', { hasText: 'invoice.csv' }).waitFor({ timeout: 5000 });
  await shot('attachments');
  await hub().getByRole('button', { name: 'Apply 1 change' }).click();
  await hub().getByTestId('attach-result').waitFor({ timeout: 10000 });
  {
    const { bytes } = await downloadResult();
    const r = await inspect(bytes);
    check(r.files.length === 1 && r.files[0] === 'invoice.csv', `attachments: embedded file in the bytes (${r.files})`);
  }
  await hub().getByRole('button', { name: 'Replace in editor' }).click();
  await hub().waitFor({ state: 'detached', timeout: 5000 });
  await page.locator('.cpdf__viewport img').first().waitFor({ timeout: 20000 });
  await page.waitForTimeout(500);
  await openTool('Attachments');
  const item = hub().locator('.attach-list__item', { hasText: 'invoice.csv' });
  await item.waitFor({ timeout: 10000 });
  pass('attachments: listed after Replace in editor');
  const [dl] = await Promise.all([
    page.waitForEvent('download', { timeout: 10000 }),
    hub().getByRole('button', { name: 'Save invoice.csv to your device' }).click(),
  ]);
  const got = await readFile(await dl.path(), 'utf8');
  check(dl.suggestedFilename() === 'invoice.csv' && got === payload, 'attachments: Save extracts the exact file');
  await hub().getByRole('button', { name: 'Delete invoice.csv' }).click();
  await hub().getByRole('button', { name: 'Apply 1 change' }).click();
  await hub().getByTestId('attach-result').waitFor({ timeout: 10000 });
  {
    const { bytes } = await downloadResult();
    const r = await inspect(bytes);
    check(r.files.length === 0, 'attachments: deleted file is gone from the bytes');
  }
} catch (e) {
  fail(`unexpected error: ${e?.stack || e}`);
} finally {
  await browser.close();
  server.close();
}
if (failed) { console.error('verify-page-tools-2: FAILED'); process.exit(1); }
console.log('verify-page-tools-2: all checks passed');
