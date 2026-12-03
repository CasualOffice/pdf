// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0
//
// E2E for redaction placed FROM TEXT (audit UXD-2/UXD-3): "Redact all N matches"
// in the find bar and "Redact selected text" on a selection. Both used to flip
// the (already top-left) rects vertically, so the black box landed mirrored and
// the matched text stayed in the file. For each path we Apply in the default
// "Remove text" mode, download, and assert with PyMuPDF that the word is GONE
// and the rest of the page's text is kept — on a normal page and on a /Rotate 90
// page.
//
//   node tools/render-parity/verify-redact-selection.mjs
//
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, normalize, extname, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { chromium } from 'playwright-core';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../apps/web/dist');
const fixtures = resolve(here, 'fixtures');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.pdf': 'application/pdf', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json' };
const server = createServer(async (req, res) => {
  try {
    const u = new URL(req.url, 'http://x');
    let p = decodeURIComponent(u.pathname);
    if (p.endsWith('/')) p += 'index.html';
    const rel = normalize(p).replace(/^(\.\.[/\\])+/, '');
    let b;
    try { b = await readFile(join(root, rel)); } catch { b = await readFile(join(fixtures, rel.replace(/^\/+/, ''))); }
    res.setHeader('Content-Type', MIME[extname(rel)] || 'application/octet-stream');
    res.end(b);
  } catch { res.statusCode = 404; res.end('nf'); }
});
const PORT = 8197;
await new Promise((r) => server.listen(PORT, '127.0.0.1', r));
const mac = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const browser = await chromium.launch({ ...(existsSync(mac) ? { executablePath: mac } : {}), headless: true });
let failed = false;
const assert = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'}: ${m}`); if (!c) failed = true; };

const pageText = (file, pageIndex) =>
  execSync(`python3 -c "import fitz,sys; d=fitz.open(sys.argv[1]); print(d[int(sys.argv[2])].get_text())" ${file} ${pageIndex}`).toString().replace(/\s+/g, ' ');

async function open(src) {
  const page = await browser.newPage({ viewport: { width: 1200, height: 1100 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.text().includes('[redact]')) console.log('CONSOLE', m.text()); });
  await page.goto(`http://127.0.0.1:${PORT}/?src=${encodeURIComponent('/' + src)}`, { waitUntil: 'networkidle', timeout: 60000 });
  await page.locator('.cpdf__viewport img').first().waitFor({ state: 'visible', timeout: 60000 });
  await page.waitForTimeout(800);
  return { page, errors };
}

async function find(page, term) {
  await page.getByRole('button', { name: 'Find in document' }).click();
  const input = page.locator('input[aria-label="Find in document"]');
  await input.waitFor({ state: 'visible', timeout: 5000 });
  await input.fill(term);
  for (let i = 0; i < 30; i++) {
    const txt = (await page.locator('.cpdf__search-count').textContent().catch(() => '')) || '';
    if (Number(txt.split('/')[1] || 0) > 0) return Number(txt.split('/')[1]);
    await page.waitForTimeout(250);
  }
  return 0;
}

async function applyAndDownload(page, out) {
  await page.getByRole('button', { name: 'Apply redactions' }).click();
  await page.waitForTimeout(300);
  await page.getByRole('button', { name: 'Remove text & redact' }).click();
  await page.locator('.cpdf__viewport img').first().waitFor({ state: 'visible', timeout: 40000 });
  await page.waitForTimeout(3000);
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 20000 }), page.keyboard.press('Meta+s')]);
  await dl.saveAs(out);
}

try {
  // ── 1. "Redact all N matches" on a normal page ───────────────────────────────
  {
    const { page, errors } = await open('multi.pdf');
    await page.getByRole('radio', { name: 'Edit mode' }).click();
    const n = await find(page, 'appleone');
    assert(n >= 1, `search finds "appleone" (${n})`);
    await page.getByRole('button', { name: /^Redact all \d+ match/ }).click();
    await page.waitForTimeout(300);
    await applyAndDownload(page, '/tmp/redact-matches.pdf');
    const t = pageText('/tmp/redact-matches.pdf', 0);
    console.log('page 1 after:', JSON.stringify(t.slice(0, 120)));
    assert(!/appleone/i.test(t), 'search-match redaction: "appleone" is GONE from the file');
    assert(/ALPHA/.test(t), 'search-match redaction: the rest of the page keeps its text');
    assert(errors.length === 0, `no page errors (${errors.length})`);
    await page.close();
  }
  // ── 2. "Redact all N matches" on a /Rotate 90 page ───────────────────────────
  {
    const { page, errors } = await open('geom.pdf');
    await page.getByRole('radio', { name: 'Edit mode' }).click();
    const n = await find(page, 'quick');
    assert(n >= 1, `search finds "quick" on the rotated page (${n})`);
    await page.getByRole('button', { name: /^Redact all \d+ match/ }).click();
    await page.waitForTimeout(300);
    await applyAndDownload(page, '/tmp/redact-matches-rot.pdf');
    const t = pageText('/tmp/redact-matches-rot.pdf', 0);
    console.log('rotated page after:', JSON.stringify(t.slice(0, 120)));
    assert(!/quick/i.test(t), 'rotated page: "quick" is GONE from the file');
    assert(/second line/.test(t), 'rotated page: the other line keeps its text');
    assert(errors.length === 0, `no page errors (${errors.length})`);
    await page.close();
  }
  // ── 3. "Redact selected text" (drag-select a word) ───────────────────────────
  for (const [src, term, keep, pi, out] of [
    ['multi.pdf', 'appleone', /ALPHA/, 0, '/tmp/redact-sel.pdf'],
    ['geom.pdf', 'quick', /second line/, 0, '/tmp/redact-sel-rot.pdf'],
  ]) {
    const { page, errors } = await open(src);
    await find(page, term);
    const hit = await page.locator('[data-search-hit="active"]').first().boundingBox();
    await page.getByRole('button', { name: 'Close find' }).click();
    await page.waitForTimeout(300);
    assert(!!hit, `${src}: located "${term}" on screen`);
    const y = hit.y + hit.height / 2;
    await page.mouse.move(hit.x + 1, y);
    await page.mouse.down();
    await page.mouse.move(hit.x + hit.width - 1, y, { steps: 10 });
    await page.mouse.up();
    await page.waitForTimeout(500);
    await page.getByRole('button', { name: 'Redact selected text' }).click();
    await page.waitForTimeout(400);
    await applyAndDownload(page, out);
    const t = pageText(out, pi);
    console.log(`${src} after selection redaction:`, JSON.stringify(t.slice(0, 120)));
    assert(!new RegExp(term, 'i').test(t), `${src}: selected "${term}" is GONE from the file`);
    assert(keep.test(t), `${src}: the rest of the page keeps its text`);
    assert(errors.length === 0, `no page errors (${errors.length})`);
    await page.close();
  }
} catch (e) {
  console.log('FAIL: exception', String(e));
  failed = true;
} finally {
  await browser.close();
  server.close();
}
console.log(failed ? '\nRESULT: FAIL' : '\nRESULT: PASS');
process.exit(failed ? 1 : 0);
