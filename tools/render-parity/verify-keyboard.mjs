// E2E: keyboard, focus and commands (UX audit families C / G / F).
//  - dialogs (About, Certify, Watermark & numbering, Organize): focus moves in —
//    never onto the destructive primary — Esc closes, focus returns to the opener;
//    Organize with unapplied changes asks before discarding (in-app, not confirm()).
//  - a menu-bar menu opened with the MOUSE closes on Esc.
//  - the mode switch is one Tab stop; arrows change mode.
//  - ⌘F with find already open re-focuses + selects the query.
//  - the View menu + ⌘K palette carry the view/file/help commands (one list).
//  - a Note just placed takes typed text (tool shortcuts don't fire).
//  - Download uses the document's real name, never "document.pdf".
//
// Usage: node tools/render-parity/verify-keyboard.mjs
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, normalize, extname, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { tool, appMenu } from './ui-helpers.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../apps/web/dist');
const port = 8247;
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.pdf': 'application/pdf', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.png': 'image/png' };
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
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
page.setDefaultTimeout(5000);
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
// Focus is restored right after the dialog unmounts (next task) — wait for it.
const focusOn = async (want) => {
  for (let i = 0; i < 40; i++) { if ((await focused()) === want) return true; await page.waitForTimeout(25); }
  return false;
};
const focused = () => page.evaluate(() => {
  const a = document.activeElement;
  return a && a !== document.body ? (a.getAttribute('aria-label') || a.textContent || a.tagName).trim() : 'BODY';
});
const dialog = (name) => page.getByRole('dialog', { name });
const menu = (name) => page.getByRole('button', { name, exact: true });
const closeMenus = () => page.mouse.click(720, 880);

try {
  await page.goto(`http://127.0.0.1:${port}/?src=${encodeURIComponent('/fixtures/multi.pdf')}`, { waitUntil: 'networkidle', timeout: 60000 });
  await page.locator('.cpdf__viewport img').first().waitFor({ timeout: 60000 });
  await page.waitForTimeout(500);

  // ── Download: the real name (clean document → <title>.pdf).
  {
    const [dl] = await Promise.all([page.waitForEvent('download'), page.keyboard.press('Control+s')]);
    assert(dl.suggestedFilename() === 'multi.pdf', `download named after the document ("${dl.suggestedFilename()}")`);
  }

  // ── Menu opened by mouse closes on Esc.
  await menu('View').click();
  await page.getByRole('menu', { name: 'View' }).waitFor();
  await page.keyboard.press('Escape');
  assert((await page.getByRole('menu').count()) === 0, 'mouse-opened View menu closes on Escape');
  assert(await focusOn('View'), 'focus returns to the View menu button');

  // ── View menu carries the view commands, with shortcuts.
  await menu('View').click();
  const viewMenu = page.getByRole('menu', { name: 'View' });
  for (const name of ['Zoom in', 'Zoom out', 'Actual size', 'Fit width', 'Fit page', 'Rotate view clockwise', 'Two-page spread', 'Horizontal scrolling', 'Page thumbnails', 'Comments panel', 'Full screen', 'Dark theme']) {
    assert((await viewMenu.locator('[role^="menuitem"]', { hasText: name }).count()) > 0, `View menu has "${name}"`);
  }
  assert(/⌘\+/.test(await viewMenu.textContent()), 'View menu shows the zoom shortcut');
  await viewMenu.getByRole('menuitemcheckbox', { name: 'Page thumbnails' }).click();
  await menu('View').click();
  assert((await page.getByRole('menuitemcheckbox', { name: 'Page thumbnails' }).getAttribute('aria-checked')) === 'true', 'View → Page thumbnails toggles the panel (checked)');
  await page.keyboard.press('Escape');

  // ── Pages + Protect menus.
  await menu('Pages').click();
  for (const name of ['Organize pages', 'Rotate pages', 'Extract pages', 'Recognize text (OCR)', 'All tools…']) {
    assert((await page.getByRole('menu', { name: 'Pages' }).getByRole('menuitem', { name }).count()) === 1, `Pages menu has "${name}"`);
  }
  await page.keyboard.press('Escape');
  await menu('Protect').click();
  assert((await page.getByRole('menu', { name: 'Protect' }).getByRole('menuitemcheckbox', { name: 'Redact areas' }).count()) === 1, 'Protect menu has "Redact areas"');
  await page.keyboard.press('Escape');

  // ── About: Esc closes, focus back on the Help trigger.
  await menu('Help').click();
  await page.getByRole('menuitem', { name: 'About Casual PDF' }).click();
  await dialog('About Casual PDF').waitFor();
  await page.keyboard.press('Escape');
  assert((await dialog('About Casual PDF').count()) === 0, 'About closes on Escape');
  assert(await focusOn('Help'), `focus returns to Help after About (got "${await focused()}")`);

  // ── Certify: focus does NOT land on "Sign and download"; Tab stays inside; Esc → Protect.
  await menu('Protect').click();
  await page.getByRole('menuitem', { name: /Certify with digital ID/ }).click();
  await dialog('Sign document').waitFor();
  const first = await focused();
  assert(!/Sign and download/.test(first), `Certify does not autofocus the signing button (focus: "${first}")`);
  for (let i = 0; i < 6; i++) await page.keyboard.press('Tab');
  assert(await page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]')), 'Tab is trapped inside Certify');
  await page.keyboard.press('Escape');
  assert((await dialog('Sign document').count()) === 0, 'Certify closes on Escape');
  assert(await focusOn('Protect'), `focus returns to Protect after Certify (got "${await focused()}")`);

  // ── Watermark & numbering (renamed from "Page Furniture").
  await menu('Pages').click();
  await page.getByRole('menuitem', { name: 'Watermark & numbering…' }).click();
  await dialog('Watermark & numbering').waitFor();
  assert((await dialog('Watermark & numbering').getByRole('heading', { name: 'Watermark & numbering' }).count()) === 1, 'dialog titled "Watermark & numbering"');
  await page.keyboard.press('Escape');
  assert((await dialog('Watermark & numbering').count()) === 0, 'Watermark & numbering closes on Escape');
  assert(await focusOn('Pages'), `focus returns to Pages (got "${await focused()}")`);

  // ── Restrict is not under Sign ▾ any more.
  await page.getByRole('button', { name: 'Sign options' }).click();
  assert((await page.getByRole('menu', { name: 'Sign' }).getByRole('menuitem', { name: /Restrict/ }).count()) === 0, 'Sign ▾ no longer lists Restrict');
  await page.keyboard.press('Escape');

  // ── Mode switch: one Tab stop, arrows change the mode.
  const tabbable = await page.locator('[role="radiogroup"][aria-label="Mode"] [role="radio"]').evaluateAll((els) => els.filter((e) => e.tabIndex === 0).length);
  assert(tabbable === 1, 'mode radiogroup is a single Tab stop');
  await page.getByRole('radio', { name: 'View mode' }).focus();
  // Suggest needs a co-editing session, so solo it's disabled and → skips it.
  const suggestOn = !(await page.getByRole('radio', { name: 'Suggest mode' }).isDisabled());
  await page.keyboard.press('ArrowRight');
  if (suggestOn) {
    assert((await page.getByRole('radio', { name: 'Suggest mode' }).getAttribute('aria-checked')) === 'true', '→ moves to Suggest');
    await page.keyboard.press('ArrowRight');
  }
  assert((await page.getByRole('radio', { name: 'Edit mode' }).getAttribute('aria-checked')) === 'true', '→ moves to Edit (skipping modes that are unavailable)');
  assert((await focused()) === 'Edit mode', 'focus follows the checked mode');

  // ── ⌘F with find open: re-focus + select the query.
  await page.keyboard.press('Control+f');
  await page.keyboard.type('quick');
  await page.locator('.cpdf__viewport').focus();
  await page.keyboard.press('Control+f');
  const sel = await page.evaluate(() => { const a = document.activeElement; return [a?.getAttribute('aria-label'), a?.selectionStart, a?.selectionEnd, a?.value?.length]; });
  assert(sel[0] === 'Find in document' && sel[1] === 0 && sel[2] === sel[3], '⌘F again focuses the find field with the query selected');
  await page.keyboard.press('Escape');

  // ── ⌘K: the new commands are there and run.
  await page.keyboard.press('Control+k');
  const pal = dialog('Search tools');
  await pal.waitFor();
  const has = async (q) => { await page.keyboard.press('Control+a'); await page.keyboard.type(q); return pal.getByRole('option', { name: new RegExp(q, 'i') }).count(); };
  for (const q of ['Open', 'Download', 'Print', 'Dark theme', 'Zoom in', 'Fit page', 'Keyboard shortcuts', 'About Casual PDF', 'Apply redactions']) {
    assert((await has(q)) > 0, `⌘K finds "${q}"`);
  }
  const zoomBefore = (await page.locator('.cpdf__zoomlabel').textContent()).trim();
  await page.keyboard.press('Control+a');
  await page.keyboard.type('Zoom in');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(400);
  const zoomAfter = (await page.locator('.cpdf__zoomlabel').textContent()).trim();
  assert(zoomAfter !== zoomBefore, `⌘K "Zoom in" zooms (${zoomBefore} → ${zoomAfter})`);
  await page.keyboard.press('Control+k');
  await page.keyboard.type('Keyboard shortcuts');
  await page.keyboard.press('Enter');
  await dialog('Keyboard shortcuts').waitFor();
  for (let i = 0; i < 4; i++) await page.keyboard.press('Tab');
  assert(await page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]')), 'Shortcuts dialog traps Tab');
  await page.keyboard.press('Escape');
  assert((await dialog('Keyboard shortcuts').count()) === 0, 'Shortcuts closes on Escape');

  // ── Organize: Esc with changes asks (in-app), "Keep editing" keeps it open.
  await tool(page, 'Organize pages');
  const org = dialog('Organize pages');
  await org.waitFor();
  await org.getByRole('option').nth(0).click();
  await page.keyboard.press('r');
  await page.keyboard.press('Escape');
  const ask = page.getByRole('alertdialog', { name: 'Discard page changes?' });
  await ask.waitFor();
  assert((await focused()) === 'Keep editing', 'discard prompt focuses the safe choice');
  await page.keyboard.press('Escape');
  assert((await ask.count()) === 0 && (await org.count()) === 1, 'Esc on the prompt keeps Organize open');
  await page.keyboard.press('Escape');
  await ask.waitFor();
  await ask.getByRole('button', { name: 'Discard changes' }).click();
  assert((await org.count()) === 0, 'Discard closes Organize without applying');

  // ── A Note just placed takes typed text; tool shortcuts don't fire.
  await page.getByRole('button', { name: /^Note/ }).click();
  const img = await page.locator('.cpdf__viewport img').first().boundingBox();
  await page.mouse.click(img.x + 220, img.y + 220);
  await page.waitForTimeout(300);
  await page.keyboard.type('hot');
  await page.waitForTimeout(300);
  const tool = await page.locator('.cpdf').first().getAttribute('data-tool');
  const noteText = await page.locator('.cpdf__comment-input').inputValue().catch(() => '');
  assert(!tool, `no tool shortcut fired while typing (tool: ${tool})`);
  assert(noteText === 'hot', `typing went into the note ("${noteText}")`);

  // ── Download after an edit: "<title>-edited.pdf".
  await page.locator('.cpdf__viewport').focus();
  const [dl2] = await Promise.all([page.waitForEvent('download'), page.keyboard.press('Control+s')]);
  assert(dl2.suggestedFilename() === 'multi-edited.pdf', `edited download is "multi-edited.pdf" ("${dl2.suggestedFilename()}")`);

  assert(errors.length === 0, `no page errors (${errors.join(' | ')})`);
} catch (e) {
  failed = true;
  console.log('FAIL: threw', e);
} finally {
  await browser.close();
  server.close();
}
console.log(`RESULT: ${failed ? 'FAIL' : 'PASS'}`);
process.exit(failed ? 1 : 0);
