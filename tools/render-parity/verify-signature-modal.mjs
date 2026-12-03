// Fill & Sign dialog (UXD-18/19) + honest "Request e-signatures" without a
// co-editing server (UXD-13):
//  - the dialog has Draw / Type / Image tabs; an uploaded PNG becomes a stamp;
//  - the last signature is remembered (localStorage): reopening shows a "Saved"
//    tab selected, one click places it again; "Forget" removes it;
//  - solo, Request e-signatures explains it needs co-editing — no form, no
//    "Sent" status for a request that went nowhere.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, normalize, extname, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import { chromium } from 'playwright-core';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../apps/web/dist');
const fixtures = resolve(here, 'fixtures');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.pdf': 'application/pdf', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.ttf': 'font/ttf', '.woff2': 'font/woff2' };
const server = createServer(async (req, res) => {
  try {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p.endsWith('/')) p += 'index.html';
    const fp = p.startsWith('/fixtures/') ? join(fixtures, p.slice(10)) : join(root, normalize(p).replace(/^(\.\.[/\\])+/, ''));
    res.setHeader('Content-Type', MIME[extname(fp)] || 'application/octet-stream');
    res.end(await readFile(fp));
  } catch { res.statusCode = 404; res.end(); }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
const mac = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const browser = await chromium.launch({ ...(existsSync(mac) ? { executablePath: mac } : {}), headless: true });
let failed = false;
const assert = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'}: ${m}`); if (!c) failed = true; };

// A tiny opaque PNG "signature" made in the browser (no fixture file needed).
const pngB64 = async (page) => page.evaluate(() => {
  const c = document.createElement('canvas'); c.width = 240; c.height = 80;
  const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, 240, 80); g.fillStyle = '#1a3b8c'; g.font = '40px serif'; g.fillText('A. Test', 10, 55);
  return c.toDataURL('image/png').split(',')[1];
});

try {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(`${base}/?src=/fixtures/multi.pdf`, { waitUntil: 'networkidle', timeout: 60000 });
  await page.locator('.cpdf__viewport img').first().waitFor({ state: 'visible', timeout: 60000 });
  const stamps = () => page.evaluate(() => document.querySelectorAll('.cpdf__page [data-annotation-id], .cpdf__page img[src^="blob:"], .cpdf__page img[src^="data:"]').length);
  const p0 = await page.locator('.cpdf__page').first().boundingBox();
  const dialog = page.getByRole('dialog', { name: 'Add a signature' });

  // 1. Tabs: Draw, Type, Image (no Saved yet).
  await page.getByRole('button', { name: 'Add my signature' }).first().click();
  await dialog.waitFor();
  const tabs = await dialog.getByRole('tab').allInnerTexts();
  assert(JSON.stringify(tabs.map((t) => t.trim())) === JSON.stringify(['Draw', 'Type', 'Image']), `tabs are Draw / Type / Image (${tabs.join(', ')})`);

  // 2. Type a signature, place it.
  await dialog.getByRole('tab', { name: 'Type' }).click();
  await dialog.locator('input[type=text]').first().fill('Ann Signer');
  const before = await stamps();
  await dialog.getByRole('button', { name: 'Add signature' }).click();
  await page.mouse.click(p0.x + p0.width * 0.4, p0.y + p0.height * 0.6);
  await page.waitForTimeout(800);
  const afterOne = await stamps();
  assert(afterOne > before, `typed signature placed (${before} → ${afterOne})`);
  await page.keyboard.press('Escape');

  // 3. Reopen: the Saved tab is selected and one click places it again.
  await page.getByRole('button', { name: 'Add my signature' }).first().click();
  await dialog.waitFor();
  assert((await dialog.getByRole('tab', { name: 'Saved' }).getAttribute('aria-selected')) === 'true', 'reopening selects the remembered signature');
  assert(await dialog.getByTestId('sig-saved').locator('img').count() === 1, 'the saved signature is previewed');
  await dialog.getByRole('button', { name: 'Add signature' }).click();
  await page.mouse.click(p0.x + p0.width * 0.4, p0.y + p0.height * 0.8);
  await page.waitForTimeout(800);
  const afterTwo = await stamps();
  assert(afterTwo > afterOne, `saved signature placed with one click (${afterOne} → ${afterTwo})`);
  await page.keyboard.press('Escape');

  // 4. Image tab: upload a PNG → it becomes the signature.
  await page.getByRole('button', { name: 'Add my signature' }).first().click();
  await dialog.waitFor();
  await dialog.getByRole('tab', { name: 'Image' }).click();
  await dialog.getByTestId('sig-upload-input').setInputFiles({ name: 'sig.png', mimeType: 'image/png', buffer: Buffer.from(await pngB64(page), 'base64') });
  await dialog.locator('.cpdf__sigupload-img').waitFor({ timeout: 5000 });
  const addBtn = dialog.getByRole('button', { name: 'Add signature' });
  await page.waitForTimeout(300);
  assert(await addBtn.isEnabled(), 'an uploaded image enables Add signature');
  await addBtn.click();
  await page.mouse.click(p0.x + p0.width * 0.7, p0.y + p0.height * 0.5);
  await page.waitForTimeout(800);
  assert((await stamps()) > afterTwo, 'uploaded image signature placed');
  await page.keyboard.press('Escape');

  // 5. Forget removes the remembered signature.
  await page.getByRole('button', { name: 'Add my signature' }).first().click();
  await dialog.waitFor();
  await dialog.getByRole('button', { name: 'Forget this signature' }).click();
  assert(await dialog.getByRole('tab', { name: 'Saved' }).count() === 0, '"Forget this signature" removes it');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  assert(await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('cpdf:signature:')).length) === 0, 'nothing left in storage after Forget');

  // 6. Solo: Request e-signatures explains it needs co-editing (never "Sent").
  await page.getByRole('button', { name: 'Request e-signatures', exact: true }).first().click();
  await page.getByTestId('sign-request-solo').waitFor({ timeout: 5000 });
  assert(await page.getByTestId('sign-request-submit').count() === 0, 'solo: no request form that would pretend to send');
  assert(/co-editing/i.test(await page.getByTestId('sign-request-solo').innerText()), 'solo: explains it needs co-editing');
  assert(errors.length === 0, `no page errors (${errors.join(' | ')})`);
} catch (e) {
  console.log('DRIVER ERROR:', e.message);
  failed = true;
} finally {
  await browser.close();
  server.close();
}
console.log(failed ? 'RESULT: FAIL' : 'RESULT: PASS');
process.exit(failed ? 1 : 0);
