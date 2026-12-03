// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0
//
// E2E: the app TELLS the user what happened and never loses their state.
// (UX audit families D "no feedback", E "state lost", H "narrow widths".)
//
//  1. Form fill → the document is marked unsaved (dot), Edit → Undo is honest
//     (disabled before any edit), and leaving asks with an IN-APP dialog.
//  2. Insert PDF → a confirmation toast, the view lands on the inserted pages,
//     and version undo restores the pre-insert document WITH the typed form value.
//  3. 390 px phone width in Edit mode: nothing is clipped off-screen; tools that
//     don't fit are reachable from "More ▾"; Undo/Redo/Comments stay visible.
//  4. Theme: the dark choice persists across reloads; with no choice, the OS
//     preference (prefers-color-scheme) is the default.
//
//   node tools/render-parity/verify-feedback.mjs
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
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.pdf': 'application/pdf', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json', '.ttf': 'font/ttf', '.woff2': 'font/woff2' };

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
const errors = [];
const open = async (viewport, url, opts = {}) => {
  const ctx = await browser.newContext({ viewport, ...opts });
  const page = await ctx.newPage();
  page.setDefaultTimeout(8000);
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(`${base}${url}`, { waitUntil: 'domcontentloaded', timeout: 20000 });
  return { ctx, page };
};
const waitDoc = (page) => page.locator('.cpdf__viewport img').first().waitFor({ state: 'visible', timeout: 30000 });
const total = async (page) => Number(((await page.locator('.cpdf__pagetotal').textContent()) || '').replace(/\D/g, '')) || 0;
const field = (page) => page.locator('.cpdf__page input[type="text"], .cpdf__page input:not([type]), .cpdf__page textarea').first();
// The app's commands live under the single ☰ Menu (grouped by File / Edit / …).
const menuItem = async (page, group, item) => {
  await page.getByRole('button', { name: 'Menu', exact: true }).first().click();
  await page.getByRole('menu', { name: 'Menu' }).getByRole('menuitem', { name: group }).first().click();
  return page.getByRole('menu', { name: group }).getByRole('menuitem', { name: item }).first();
};

try {
  // ── 1 + 2: form dirty, honest Undo, in-app discard, Insert toast + undo ──
  {
    const { ctx, page } = await open({ width: 1280, height: 900 }, '/?src=%2Fform.pdf');
    await waitDoc(page);
    await page.waitForTimeout(800);
    assert((await page.locator('.appbar__dirty').count()) === 0, 'a freshly opened form is not marked unsaved');
    const undoItem = await menuItem(page, 'Edit', 'Undo');
    assert(await undoItem.isDisabled(), 'Edit → Undo is disabled when there is nothing to undo');
    await page.keyboard.press('Escape');

    await field(page).click();
    await field(page).fill('Hello42');
    await page.keyboard.press('Tab');
    const dirty = await poll(() => page.locator('.appbar__dirty').count(), (n) => n > 0, 5000);
    assert(dirty > 0, 'typing in a form field marks the document unsaved (dot)');

    // Leaving with unsaved changes asks in-app (no native confirm()).
    let nativeDialog = false;
    page.once('dialog', (d) => { nativeDialog = true; void d.dismiss(); });
    await (await menuItem(page, 'File', 'Open…')).click();
    const discard = page.locator('[data-testid=discard-dialog]');
    await discard.waitFor({ state: 'visible', timeout: 3000 });
    assert(!nativeDialog, 'unsaved-changes prompt is an in-app dialog, not window.confirm');
    await discard.getByRole('button', { name: 'Cancel' }).click();
    assert((await discard.count()) === 0, 'Cancel closes the discard dialog');

    // Insert PDF → toast, view jumps to the inserted pages.
    const before = await total(page);
    const chooser = page.waitForEvent('filechooser');
    await (await menuItem(page, 'Pages', 'Insert PDF…')).click();
    await (await chooser).setFiles(resolve(fixtures, 'multi.pdf'));
    const toast = page.locator('.cpdf-toast', { hasText: 'Inserted' });
    await toast.waitFor({ state: 'visible', timeout: 20000 });
    assert(true, `Insert PDF confirms with a toast: “${(await toast.locator('.cpdf-toast__msg').textContent())?.trim()}”`);
    const after = await poll(() => total(page), (n) => n > before, 15000);
    assert(after > before, `inserted pages are in the document (${before} → ${after})`);
    const shown = await poll(() => page.locator('.cpdf__pageinput').inputValue(), (v) => Number(v) === before + 1, 8000);
    assert(Number(shown) === before + 1, `the view lands on the first inserted page (page ${shown})`);
    assert((await field(page).inputValue()) === 'Hello42', 'the merged document keeps the typed form value');

    // Version undo → back to the pre-insert document, form value intact.
    await (await menuItem(page, 'Edit', 'Undo')).click();
    const undone = await poll(() => total(page), (n) => n === before, 15000);
    assert(undone === before, `Edit → Undo removes the inserted pages (${undone} pages)`);
    await field(page).waitFor({ state: 'visible', timeout: 10000 });
    const kept = await poll(() => field(page).inputValue(), (v) => v === 'Hello42', 5000);
    assert(kept === 'Hello42', `version undo keeps the typed form value (got “${kept}”)`);
    await ctx.close();
  }

  // ── 3: 390 px phone — Acrobat-mobile layout: nothing clipped, page full
  //    width, tools in a bottom toolbar, everything reachable from ⋯ ─────────
  {
    const { ctx, page } = await open({ width: 390, height: 844 }, '/?src=%2Fsample.pdf');
    await waitDoc(page);
    await page.getByRole('radio', { name: 'Edit mode' }).click();
    await page.waitForTimeout(400);
    const clipped = await page.evaluate(() =>
      [...document.querySelectorAll('.cpdf__head button, .cpdf__head input')]
        .filter((b) => b.getClientRects().length)
        .filter((b) => { const r = b.getBoundingClientRect(); return r.right > innerWidth + 0.5 || r.left < -0.5; })
        .map((b) => b.getAttribute('aria-label') || b.textContent.trim()),
    );
    assert(clipped.length === 0, `no top-bar control is cut off at 390px${clipped.length ? ` (${clipped.join(', ')})` : ''}`);
    assert((await page.locator('.cpdf__rrail').isVisible()) === false, 'no side rail on a phone');
    const bar = page.getByRole('toolbar', { name: 'Quick tools' });
    const bb = await bar.boundingBox();
    assert(!!bb && bb.y + bb.height >= 843 && bb.width >= 389, 'the quick tools are a full-width bottom toolbar');
    for (const name of ['Undo (⌘Z)', 'Redo (⌘⇧Z)']) {
      assert((await bar.getByRole('button', { name, exact: true }).count()) === 1, `“${name}” is in the bottom toolbar`);
    }
    const pg = await page.locator('.cpdf__page').first().boundingBox();
    assert(!!pg && pg.width >= 340, `the page fills the width (${Math.round(pg?.width ?? 0)}px)`);
    assert(await page.getByLabel('Document name').isVisible(), 'the document name stays visible in the header');
    await bar.getByRole('button', { name: 'More tools and panels' }).click();
    const menu = page.getByRole('menu', { name: 'More tools and panels' });
    await menu.waitFor({ state: 'visible', timeout: 3000 });
    const items = await menu.getByRole('menuitem').or(menu.getByRole('menuitemradio')).allTextContents();
    for (const want of ['Edit text', 'Organize pages', 'Add my signature', 'Redact', 'Comments & annotations', 'Page thumbnails', 'All tools']) {
      assert(items.some((t) => t.includes(want)), `“${want}” is reachable from ⋯`);
    }
    const mb = await menu.boundingBox();
    assert(mb && mb.x >= 0 && mb.x + mb.width <= 390.5, 'the ⋯ menu opens inside the screen');
    await menu.getByRole('menuitemradio', { name: /Comments & annotations/ }).or(menu.getByRole('menuitem', { name: /Comments & annotations/ })).first().click();
    const sheet = page.locator('.cpdf__rightpanel[data-panel="comments"]');
    await sheet.waitFor({ state: 'visible', timeout: 3000 });
    const sb = await sheet.boundingBox();
    assert(!!sb && sb.x <= 0.5 && sb.width >= 389, 'panels open as a full-width bottom sheet');
    await page.getByRole('button', { name: 'Close side panel' }).click();
    // Theme stays reachable on a phone: Menu → Dark theme.
    await page.getByRole('button', { name: 'Menu', exact: true }).click();
    await page.getByRole('menu', { name: 'Menu' }).getByRole('menuitem', { name: 'View' }).first().click();
    assert(await page.getByRole('menuitem', { name: /theme/i }).or(page.getByRole('menuitemcheckbox', { name: /theme/i })).or(page.getByRole('menuitemradio', { name: /theme/i })).first().isVisible(), 'the theme toggle is reachable from the Menu at 390px');
    await page.keyboard.press('Escape');
    await ctx.close();
  }

  // ── 4: theme persists; the OS preference is the default ──────────────────
  {
    const { ctx, page } = await open({ width: 1100, height: 800 }, '/', { colorScheme: 'light' });
    await page.getByRole('button', { name: 'Switch to dark theme' }).click();
    assert((await page.evaluate(() => document.documentElement.dataset.theme)) === 'dark', 'theme toggles to dark');
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: 'Switch to light theme' }).waitFor({ timeout: 5000 });
    assert((await page.evaluate(() => document.documentElement.dataset.theme)) === 'dark', 'the dark theme survives a reload');
    await ctx.close();
    const os = await open({ width: 1100, height: 800 }, '/', { colorScheme: 'dark' });
    await os.page.getByRole('button', { name: /Switch to (light|dark) theme/ }).waitFor({ timeout: 5000 });
    assert((await os.page.evaluate(() => document.documentElement.dataset.theme)) === 'dark', 'with no saved choice, an OS dark preference opens in dark');
    await os.ctx.close();
  }
  assert(errors.length === 0, `no page errors${errors.length ? `: ${errors.join(' | ')}` : ''}`);
} catch (e) {
  console.log('FAIL: exception', String(e));
  failed = true;
} finally {
  await browser.close();
  server.close();
}
console.log(failed ? '\nRESULT: FAIL' : '\nRESULT: PASS');
process.exit(failed ? 1 : 0);
