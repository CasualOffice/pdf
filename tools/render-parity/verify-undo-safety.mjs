// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0
//
// E2E: undo never undoes the wrong thing, and AI writes need the user
// (audit BUG-7/8/9, SEC-7). Drives the REAL AI bridge through an injected
// transport that hands the test its tool executor.
//
//  1. SEC-7  fill_form in View mode is refused (nothing changes).
//  2. SEC-7  in Edit mode a dialog lists field → now → will be; "Don’t fill" →
//            DECLINED and nothing changes; "Fill" applies it.
//  3. BUG-9  two quick ⌘Z after two fills step back exactly two versions; two
//            ⌘⇧Z come back — no version orphaned or doubled.
//  4. BUG-7  inside Prepare a form, ⌘Z says "Nothing more to undo in Prepare a
//            form" instead of falling through to a version undo.
//  5. BUG-8  "Annotation deleted · Undo" is disabled once another change is made.
//
//   node tools/render-parity/verify-undo-safety.mjs
//
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, normalize, extname, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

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
const poll = async (fn, ok, ms = 8000) => {
  const end = Date.now() + ms;
  let v;
  while (Date.now() < end) { v = await fn(); if (ok(v)) return v; await new Promise((r) => setTimeout(r, 150)); }
  return v;
};

try {
  const page = await browser.newPage({ viewport: { width: 1400, height: 950 } });
  const errors = [];
  page.on('pageerror', (e) => { errors.push(String(e)); console.log('PAGEERROR', String(e)); });
  const injectAi = () => {
    window.__casualPdfAiTransport__ = {
      drivesLoop: true,
      label: 'Test',
      async call(payload) {
        window.__exec = payload.toolExecutor;
        payload.onText && payload.onText('Ready.');
        return { data: { ok: true }, status: 200, updatedHistory: [] };
      },
    };
  };
  await page.addInitScript(injectAi);
  await page.goto(`${base}/?src=%2Fform.pdf`, { waitUntil: 'domcontentloaded' });
  await page.locator('.cpdf__viewport img').first().waitFor({ state: 'visible', timeout: 30000 });
  await page.locator('[data-testid=ai-toggle]').click();
  await page.locator('[data-testid=ai-input]').fill('hi');
  await page.locator('[data-testid=ai-send]').click();
  await page.waitForFunction(() => !!window.__exec, null, { timeout: 15000 });
  const exec = (name, args) => page.evaluate(([n, a]) => window.__exec(n, a), [name, args]);
  const value = async () => {
    const r = await exec('list_form_fields', {});
    return r?.data?.fields?.find((f) => f.name === 'fullName')?.value ?? null;
  };

  // 1. View mode → refused.
  const refused = await exec('fill_form', { fields: [{ name: 'fullName', value: 'Mallory' }] });
  assert(refused.ok === false && refused.code === 'NOT_ALLOWED', `fill_form in View mode is refused (${refused.code})`);
  assert(!(await value()), 'nothing was filled');

  // 2. Edit mode → confirm dialog with the diff.
  await page.getByRole('radio', { name: 'Edit mode' }).click();
  await page.waitForTimeout(300);
  const fill = (v) => page.evaluate((val) => { window.__fillRes = null; window.__exec('fill_form', { fields: [{ name: 'fullName', value: val }, { name: 'nope', value: 'x' }] }).then((r) => { window.__fillRes = r; }); }, v);
  const fillRes = () => page.waitForFunction(() => window.__fillRes, null, { timeout: 15000 }).then((h) => h.jsonValue());
  await fill('Ada Lovelace');
  const diff = page.getByTestId('ai-fill-diff');
  await diff.waitFor({ state: 'visible', timeout: 10000 });
  const rows = await diff.locator('tbody tr').allTextContents();
  assert(rows.some((r) => /fullName.*\(empty\).*Ada Lovelace/.test(r)), `the dialog lists field → now → will be (${JSON.stringify(rows)})`);
  assert(rows.some((r) => /nope.*no such field.*skipped/.test(r)), 'an unknown field is shown as skipped');
  await page.getByRole('button', { name: 'Don’t fill' }).click();
  const declined = await fillRes();
  assert(declined.ok === false && declined.code === 'DECLINED', 'Don’t fill → DECLINED');
  assert(!(await value()), 'declining changes nothing');
  await fill('Ada Lovelace');
  await diff.waitFor({ state: 'visible' });
  await page.getByRole('button', { name: /^Fill 1 field/ }).click();
  const ok = await fillRes();
  assert(ok.ok === true && ok.data.filled.includes('fullName'), 'Fill applies the approved value');
  await poll(value, (v) => v === 'Ada Lovelace');
  assert((await value()) === 'Ada Lovelace', 'the field holds the approved value');

  // 3. A second version, then two quick ⌘Z / ⌘⇧Z.
  await fill('Grace Hopper');
  await diff.waitFor({ state: 'visible' });
  await page.getByRole('button', { name: /^Fill 1 field/ }).click();
  await fillRes();
  await poll(value, (v) => v === 'Grace Hopper');
  await page.locator('.cpdf__viewport').click({ position: { x: 5, y: 5 } }).catch(() => {});
  await page.waitForTimeout(600);
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+z');
  const back = await poll(value, (v) => !v, 10000);
  assert(!back, `two quick ⌘Z step back exactly two versions (now ${JSON.stringify(back)})`);
  await page.waitForTimeout(600);
  await page.keyboard.press('Control+Shift+z');
  await page.keyboard.press('Control+Shift+z');
  const fwd = await poll(value, (v) => v === 'Grace Hopper', 10000);
  assert(fwd === 'Grace Hopper', `two quick ⌘⇧Z come back to the latest version (now ${JSON.stringify(fwd)})`);

  // 4. An open tool session (Prepare a form) owns undo.
  await page.keyboard.press('Control+k');
  await page.keyboard.type('Prepare a form');
  await page.waitForTimeout(300);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(800);
  await page.locator('.cpdf__viewport').click({ position: { x: 5, y: 5 } }).catch(() => {});
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+z');
  const blocked = page.getByTestId('undo-blocked');
  await blocked.waitFor({ state: 'visible', timeout: 5000 }).catch(() => {});
  assert(/Prepare a form/.test((await blocked.textContent().catch(() => '')) || ''), '⌘Z inside Prepare a form says there is nothing more to undo there');
  await page.waitForTimeout(800);
  assert((await value()) === 'Grace Hopper', 'and does NOT fall through to a version undo (which would drop the session)');
  assert(errors.length === 0, `no uncaught errors (${errors.join(' | ')})`);

  // 5. A delete toast's Undo is disabled once something else changes.
  const p2 = await browser.newPage({ viewport: { width: 1400, height: 950 } });
  p2.on('pageerror', (e) => { errors.push(String(e)); console.log('PAGEERROR', String(e)); });
  await p2.addInitScript(injectAi);
  await p2.goto(`${base}/?src=%2Fsample.pdf`, { waitUntil: 'domcontentloaded' });
  await p2.locator('.cpdf__viewport img').first().waitFor({ state: 'visible', timeout: 30000 });
  await p2.getByRole('radio', { name: 'Edit mode' }).click();
  await p2.locator('[data-testid=ai-toggle]').click();
  await p2.locator('[data-testid=ai-input]').fill('hi');
  await p2.locator('[data-testid=ai-send]').click();
  await p2.waitForFunction(() => !!window.__exec, null, { timeout: 15000 });
  const words = (await p2.evaluate(() => window.__exec('get_page_text', { page: 0 }))).data.text.match(/[A-Za-z]{5,}/g);
  await p2.evaluate((w) => window.__exec('highlight_source', { page: 0, text: w }), words[0]);
  await p2.waitForTimeout(500);
  await p2.locator('.cpdf__viewport').click({ position: { x: 5, y: 5 } }).catch(() => {});
  await p2.keyboard.press('Control+a');
  await p2.waitForTimeout(200);
  await p2.keyboard.press('Delete');
  const undoBtn = p2.getByTestId('undo-delete-toast-action');
  await undoBtn.waitFor({ state: 'visible', timeout: 5000 });
  assert(await undoBtn.isEnabled(), 'right after a delete, the toast’s Undo is available');
  await p2.evaluate((w) => window.__exec('highlight_source', { page: 0, text: w }), words[1]);
  const disabled = await poll(() => undoBtn.isDisabled().catch(() => false), (d) => d, 3000);
  assert(disabled, 'after another change, the toast’s Undo is disabled (it would undo the wrong step)');
} catch (e) {
  console.log('FAIL: unexpected error', e);
  failed = true;
} finally {
  await browser.close();
  server.close();
}
console.log(failed ? '\nFAILED' : '\nALL PASS');
process.exit(failed ? 1 : 0);
