// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0
//
// E2E (UXD-7): ONE continuous history across a text edit. Annotate twice → edit
// text → Done → ⌘Z undoes the text edit, then each annotation in turn; ⌘⇧Z
// redoes them all. (Leaving text editing reloads the document, which used to
// drop its annotation history: after one ⌘Z nothing earlier could be undone.)
//
//   node tools/render-parity/verify-undo-continuity.mjs
//
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, normalize, extname, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { tool } from './ui-helpers.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../apps/web/dist');
const fixtures = resolve(here, 'fixtures');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.pdf': 'application/pdf', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.ttf': 'font/ttf', '.woff2': 'font/woff2' };
const server = createServer(async (req, res) => {
  try {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p.endsWith('/')) p += 'index.html';
    const rel = normalize(p).replace(/^(\.\.[/\\])+/, '');
    let b;
    try { b = await readFile(join(root, rel)); } catch { b = await readFile(join(fixtures, rel.replace(/^\/+/, ''))); }
    res.setHeader('Content-Type', MIME[extname(rel)] || 'application/octet-stream');
    res.end(b);
  } catch { res.statusCode = 404; res.end('nf'); }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

const mac = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const browser = await chromium.launch({ ...(existsSync(mac) ? { executablePath: mac } : {}), headless: true });
let failed = false;
const assert = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'}: ${m}`); if (!c) failed = true; };
const poll = async (fn, ok, ms = 10000) => {
  const end = Date.now() + ms;
  let v;
  while (Date.now() < end) { v = await fn(); if (ok(v)) return v; await new Promise((r) => setTimeout(r, 200)); }
  return v;
};

try {
  const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
  const errors = [];
  page.on('pageerror', (e) => { errors.push(String(e)); console.log('PAGEERROR', String(e)); });
  await page.addInitScript(() => {
    window.__casualPdfAiTransport__ = {
      drivesLoop: true,
      label: 'Test',
      async call(payload) {
        window.__exec = payload.toolExecutor;
        payload.onText && payload.onText('Ready.');
        return { data: { ok: true }, status: 200, updatedHistory: [] };
      },
    };
  });
  await page.goto(`${base}/?src=%2Fsample.pdf`, { waitUntil: 'domcontentloaded' });
  await page.locator('.cpdf__viewport img').first().waitFor({ state: 'visible', timeout: 30000 });
  await page.getByRole('radio', { name: 'Edit mode' }).click();
  await page.locator('[data-testid=ai-toggle]').click();
  await page.locator('[data-testid=ai-input]').fill('hi');
  await page.locator('[data-testid=ai-send]').click();
  await page.waitForFunction(() => !!window.__exec, null, { timeout: 15000 });
  await page.locator('[data-testid=ai-toggle]').click(); // close the AI panel
  const exec = (name, args) => page.evaluate(([n, a]) => window.__exec(n, a), [name, args]);
  // Annotation count = rows in the Comments panel's annotation index.
  const highlights = () => page.locator('.cpdf__comment-row').count();
  // The document is swapped during Done / undo — a read in that moment can
  // reject; poll again instead of failing.
  const text = async () => { try { return (await exec('get_page_text', { page: 0 })).data?.text ?? ''; } catch { return ''; } };

  // Two annotations (two history steps).
  assert((await exec('highlight_source', { page: 0, text: 'parity' })).data?.highlighted >= 1, 'annotation 1 added');
  await page.waitForTimeout(400);
  assert((await exec('highlight_source', { page: 0, text: 'fixture' })).data?.highlighted >= 1, 'annotation 2 added');
  await page.waitForTimeout(600);
  await page.locator('[aria-label="Comments & annotations"]').click();
  await poll(highlights, (n) => n === 2, 5000);
  assert((await highlights()) === 2, `two annotations listed (${await highlights()})`);
  await page.locator('[aria-label="Comments & annotations"]').click();

  // A text edit, then Done.
  await tool(page, /^Quick text edits/);
  const run = page.getByRole('button', { name: /Edit text: The quick brown fox/ });
  await run.waitFor({ state: 'visible', timeout: 30000 });
  await run.click();
  const input = page.locator('.cpdf__textedit-input');
  await input.waitFor({ state: 'visible', timeout: 5000 });
  await input.fill('The slow green turtle');
  await input.press('Enter');
  await page.waitForTimeout(3500);
  await tool(page, /^(Quick text edits|Stop editing text)/);
  const edited = await poll(text, (t) => /slow green turtle/.test(t), 15000);
  assert(/slow green turtle/.test(edited), 'the text edit is in the document after Done');

  const count = async () => {
    await page.locator('[aria-label="Comments & annotations"]').click();
    await page.waitForTimeout(400);
    const n = await highlights();
    await page.locator('[aria-label="Comments & annotations"]').click();
    return n;
  };
  const undo = async (keys) => {
    await page.locator('.cpdf__viewport').click({ position: { x: 5, y: 5 } }).catch(() => {});
    await page.keyboard.press(keys);
    await page.waitForTimeout(1800);
    await page.locator('.cpdf__viewport img').first().waitFor({ state: 'visible', timeout: 20000 });
  };

  // ⌘Z #1: the text edit goes, both annotations stay.
  await undo('Control+z');
  const t1 = await poll(text, (t) => /quick brown fox/.test(t));
  assert(/quick brown fox/.test(t1) && (await count()) === 2, '⌘Z #1 undoes the text edit; both annotations remain');
  // ⌘Z #2 / #3: each annotation in turn.
  await undo('Control+z');
  assert((await poll(count, (n) => n === 1)) === 1, '⌘Z #2 undoes the second annotation');
  await undo('Control+z');
  assert((await poll(count, (n) => n === 0)) === 0, '⌘Z #3 undoes the first annotation');
  // ⌘⇧Z ×3 brings everything back.
  await undo('Control+Shift+z');
  await undo('Control+Shift+z');
  assert((await poll(count, (n) => n === 2)) === 2, '⌘⇧Z ×2 redo both annotations');
  await undo('Control+Shift+z');
  assert(/slow green turtle/.test(await poll(text, (t) => /slow green turtle/.test(t))), '⌘⇧Z #3 redoes the text edit');
  assert(errors.length === 0, `no uncaught errors (${errors.join(' | ')})`);
} catch (e) {
  console.log('FAIL: unexpected error', e);
  failed = true;
} finally {
  await browser.close();
  server.close();
}
console.log(failed ? '\nFAILED' : '\nALL PASS');
process.exit(failed ? 1 : 0);
