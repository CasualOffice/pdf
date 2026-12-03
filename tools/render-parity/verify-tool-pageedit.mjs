// Headless E2E: the page-edit tools through the Tools hub UI.
//   Rotate (sample.pdf)  → Download has /Rotate 90; Replace in editor marks dirty
//   Crop (sample.pdf)    → Auto-trim → Crop → CropBox inside MediaBox
//   Flatten (form.pdf)   → Download has no AcroForm fields
//   Properties (sample)  → new Title lands in the downloaded file
//
// Usage (after `pnpm build:web && cp tools/render-parity/fixtures/sample.pdf apps/web/dist/`):
//   node tools/render-parity/verify-tool-pageedit.mjs
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, normalize, extname, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { PDFDocument, PDFName } from 'pdf-lib';
import { tool, appMenu, appMenuItem } from './ui-helpers.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../apps/web/dist');
const fixtures = resolve(here, 'fixtures');
const port = 8163;
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.wasm': 'application/wasm', '.pdf': 'application/pdf', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.ttf': 'font/ttf' };

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    let p = decodeURIComponent(url.pathname);
    if (p === '/' || p.endsWith('/')) p += 'index.html';
    const rel = normalize(p).replace(/^(\.\.[/\\])+/, '');
    let fp = join(root, rel);
    // PDFs not copied into dist are served straight from the fixtures folder.
    if (!existsSync(fp) && extname(fp) === '.pdf') fp = join(fixtures, rel);
    const body = await readFile(fp);
    res.setHeader('Content-Type', MIME[extname(fp)] || 'application/octet-stream');
    res.end(body);
  } catch { res.statusCode = 404; res.end('not found'); }
});
await new Promise((r) => server.listen(port, '127.0.0.1', r));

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

async function openDoc(name) {
  await page.goto(`http://127.0.0.1:${port}/?src=/${name}`);
  await page.locator('.cpdf__viewport img').first().waitFor({ timeout: 60000 });
}

async function openTool(title) {
  await appMenuItem(page, 'All tools…');
  await page.locator('.tools-hub').waitFor({ timeout: 5000 });
  await page.locator('.tools-hub__card', { hasText: title }).click();
  await page.locator('#tools-hub-title', { hasText: title }).waitFor({ timeout: 5000 });
}

async function downloadResult() {
  const [dl] = await Promise.all([
    page.waitForEvent('download', { timeout: 10000 }),
    page.locator('.tools-hub').getByRole('button', { name: 'Download', exact: true }).click(),
  ]);
  const path = await dl.path();
  return { name: dl.suggestedFilename(), bytes: new Uint8Array(await readFile(path)) };
}

try {
  // ── Rotate ────────────────────────────────────────────────────────────────
  await openDoc('sample.pdf');
  await openTool('Rotate pages');
  const rotateBtn = page.locator('.tools-hub').getByRole('button', { name: /^Rotate 1 page$/ });
  await rotateBtn.waitFor({ timeout: 10000 });
  check(await page.getByRole('radio', { name: /Right 90°/ }).isChecked(), 'rotate: Right 90° is the default');
  await rotateBtn.click();
  await page.locator('.tool-result', { hasText: 'Rotated page 1' }).waitFor({ timeout: 10000 });
  pass('rotate: result summary shown');
  {
    const { name, bytes } = await downloadResult();
    check(name === 'sample-rotated.pdf', `rotate: download name (${name})`);
    const doc = await PDFDocument.load(bytes);
    check(doc.getPages()[0].getRotation().angle === 90, `rotate: downloaded page /Rotate = ${doc.getPages()[0].getRotation().angle}`);
  }
  await page.locator('.tools-hub').getByRole('button', { name: 'Replace in editor' }).click();
  await page.locator('.tools-hub').waitFor({ state: 'detached', timeout: 5000 });
  await page.locator('.cpdf__viewport img').first().waitFor({ timeout: 20000 });
  // The unsaved dot appears once the replaced document has mounted — wait for it.
  const dirty = await page.locator('.appbar__dirty, button:has-text("Download changes")').first().waitFor({ state: 'visible', timeout: 10000 }).then(() => true, () => false);
  check(dirty, 'rotate: Replace in editor marks the document changed');
  // UXD-15: the rotation is visible in the editor (portrait page → landscape).
  const pg = await page.locator('.cpdf__page').first().boundingBox();
  check(pg && pg.width > pg.height, `rotate: the editor shows the page rotated (${pg && Math.round(pg.width)}×${pg && Math.round(pg.height)})`);

  // ── Crop (auto-trim) ──────────────────────────────────────────────────────
  await openDoc('sample.pdf');
  await openTool('Crop pages');
  await page.locator('.pe-crop__loading').waitFor({ state: 'detached', timeout: 15000 });
  await page.getByRole('button', { name: 'Auto-trim white margins' }).click();
  await page.locator('.pe-crop__box').waitFor({ timeout: 10000 });
  pass('crop: auto-trim drew a crop box');
  await page.locator('.tools-hub').getByRole('button', { name: 'Crop', exact: true }).click();
  await page.locator('.tool-result', { hasText: 'Cropped page 1' }).waitFor({ timeout: 10000 });
  {
    const { name, bytes } = await downloadResult();
    check(name === 'sample-cropped.pdf', `crop: download name (${name})`);
    const p = (await PDFDocument.load(bytes)).getPages()[0];
    const c = p.getCropBox(), m = p.getMediaBox();
    // sample.pdf has a full-bleed header band, so auto-trim keeps the full width
    // and trims the empty bottom of the page.
    check(c.width <= m.width && c.height < m.height * 0.9 && c.x >= m.x && c.y > m.y,`crop: CropBox ${JSON.stringify(c)} inside MediaBox ${JSON.stringify(m)}`);
  }
  await page.keyboard.press('Escape');

  // ── Flatten (form) ────────────────────────────────────────────────────────
  await openDoc('form.pdf');
  await openTool('Flatten');
  const found = page.getByTestId('flatten-found');
  await found.waitFor({ timeout: 10000 });
  const foundText = await found.textContent();
  check(/2 form fields/.test(foundText ?? ''), `flatten: inspection found the fields ("${foundText}")`);
  check(await page.locator('.pe-warn', { hasText: 'permanent' }).isVisible(), 'flatten: permanence warning shown');
  await page.locator('.tools-hub').getByRole('button', { name: 'Flatten', exact: true }).click();
  await page.locator('.tool-result', { hasText: 'Flattened 2 form fields' }).waitFor({ timeout: 10000 });
  {
    const { name, bytes } = await downloadResult();
    check(name === 'form-flattened.pdf', `flatten: download name (${name})`);
    const doc = await PDFDocument.load(bytes);
    check(!doc.catalog.has(PDFName.of('AcroForm')), 'flatten: no /AcroForm left');
    check(doc.getForm().getFields().length === 0, 'flatten: no form fields left');
  }
  await page.locator('.tools-hub').getByRole('button', { name: 'Replace in editor' }).click();
  await page.locator('.tools-hub').waitFor({ state: 'detached', timeout: 5000 });
  pass('flatten: replaced in editor');

  // ── Properties ────────────────────────────────────────────────────────────
  await openDoc('sample.pdf');
  await openTool('Properties & clean-up');
  const title = page.getByRole('textbox', { name: 'Title' });
  await title.waitFor({ timeout: 10000 });
  await title.fill('Quarterly report');
  await page.locator('.tools-hub').getByRole('button', { name: /Save properties|Remove & save/ }).click();
  await page.locator('.tool-result', { hasText: 'Document properties updated' }).waitFor({ timeout: 10000 });
  {
    const { name, bytes } = await downloadResult();
    check(name === 'sample-cleaned.pdf', `properties: download name (${name})`);
    const doc = await PDFDocument.load(bytes, { updateMetadata: false });
    check(doc.getTitle() === 'Quarterly report', `properties: title saved ("${doc.getTitle()}")`);
  }
} catch (e) {
  fail(`unexpected: ${e?.message ?? e}`);
  await page.screenshot({ path: resolve(here, 'verify-tool-pageedit-fail.png') }).catch(() => {});
} finally {
  await browser.close();
  server.close();
}
if (failed) { console.error('verify-tool-pageedit: FAILED'); process.exit(1); }
console.log('verify-tool-pageedit: all checks passed');
