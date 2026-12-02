// E2E: opening a file that can't be shown never dead-ends the user.
// password-protected → unlock form (wrong password → says so; right one → opens);
// damaged → "isn't a readable PDF"; missing URL → "couldn't load". All offer
// "Open another file". Fixtures: locked.pdf (AES-256, user pw "secret"), corrupt.pdf (truncated).
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, normalize, extname, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../apps/web/dist');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.pdf': 'application/pdf', '.svg': 'image/svg+xml', '.ttf': 'font/ttf' };
const server = createServer(async (req, res) => {
  try {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p.endsWith('/')) p += 'index.html';
    const fp = p.startsWith('/fixtures/') ? join(here, normalize(p)) : join(root, normalize(p));
    res.setHeader('Content-Type', MIME[extname(fp)] || 'application/octet-stream');
    res.end(await readFile(fp));
  } catch { res.statusCode = 404; res.end(); }
});
await new Promise((r) => server.listen(8161, '127.0.0.1', r));
let failed = false;
const assert = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'}: ${m}`); if (!c) failed = true; };
const browser = await chromium.launch({ headless: true });
const open = async (src) => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await page.goto(`http://127.0.0.1:8161/?src=${encodeURIComponent(src)}`);
  await page.locator('.cpdf__status[role=alert]').waitFor({ timeout: 30000 });
  return page;
};
try {
  let p = await open('/fixtures/locked.pdf');
  await p.getByText('This PDF is password-protected').waitFor({ timeout: 5000 });
  assert(true, 'locked PDF → asks for the password');
  const pw = p.getByLabel('Document password');
  await pw.fill('wrong');
  await p.getByRole('button', { name: 'Open', exact: true }).click();
  await p.getByText('That password didn’t work').waitFor({ timeout: 10000 });
  assert(true, 'wrong password → says so, stays on the form');
  await p.getByLabel('Document password').fill('secret');
  await p.getByRole('button', { name: 'Open', exact: true }).click();
  await p.locator('.cpdf__viewport img').first().waitFor({ timeout: 30000 });
  assert(true, 'right password → the document opens');
  await p.close();

  p = await open('/fixtures/corrupt.pdf');
  assert(await p.getByText('This file isn’t a readable PDF').isVisible(), 'damaged file → plain explanation');
  assert(await p.getByRole('button', { name: 'Open another file' }).isVisible(), 'offers "Open another file"');
  await p.close();

  p = await open('/fixtures/does-not-exist.pdf');
  await p.getByText('We couldn’t load this file').waitFor({ timeout: 5000 });
  assert(true, 'missing URL → "couldn’t load", not "corrupt"');
  await p.close();
} catch (e) { failed = true; console.log('FAIL: threw', e); }
await browser.close(); server.close();
console.log(`RESULT: ${failed ? 'FAIL' : 'PASS'}`);
process.exit(failed ? 1 : 0);
