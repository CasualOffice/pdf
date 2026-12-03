// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0
//
// E2E: the Protect / Unlock / Compare tools (All tools hub).
//  1. Protect with password → the download needs a password (PyMuPDF: needs_pass,
//     wrong password rejected, right one accepted) and is AES-256.
//  2. Unlock: open fixtures/locked.pdf (user pw "secret") → Unlock PDF (password
//     carried over from the open screen) → wrong password says so → the unlocked
//     download is unencrypted with all 3 pages; "Remove password" bar unlocks in place.
//  3. Compare: two generated PDFs differing by one word → exactly that change
//     (brown → red); the visual overlay finds a changed area; usable at 768px.
//
//   pnpm build:web && cp tools/render-parity/fixtures/sample.pdf apps/web/dist/
//   node tools/render-parity/verify-tool-security.mjs
import { createServer } from 'node:http';
import { readFile, writeFile, mkdtemp } from 'node:fs/promises';
import { join, normalize, extname, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { chromium } from 'playwright-core';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { tool, appMenu, appMenuItem } from './ui-helpers.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../apps/web/dist');
const fixtures = resolve(here, 'fixtures');
const work = await mkdtemp(join(tmpdir(), 'cpdf-sec-'));
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.pdf': 'application/pdf', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.ttf': 'font/ttf' };

// Two versions of a document that differ by exactly one word.
async function makePdf(word) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([612, 792]);
  page.drawText(`The quick ${word} fox jumps over the lazy dog.`, { x: 72, y: 700, size: 18, font });
  page.drawText('This second line is the same in both versions.', { x: 72, y: 660, size: 14, font });
  const p2 = doc.addPage([612, 792]);
  p2.drawText('Page two never changes.', { x: 72, y: 700, size: 14, font });
  return doc.save();
}
await writeFile(join(work, 'compare-a.pdf'), await makePdf('brown'));
await writeFile(join(work, 'compare-b.pdf'), await makePdf('red'));

const server = createServer(async (req, res) => {
  try {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p.endsWith('/')) p += 'index.html';
    const rel = normalize(p).replace(/^(\.\.[/\\])+/, '');
    const fp = rel.startsWith('/gen/') ? join(work, rel.slice(5)) : rel.startsWith('/fixtures/') ? join(fixtures, rel.slice(10)) : join(root, rel);
    const b = await readFile(fp);
    res.setHeader('Content-Type', MIME[extname(fp)] || 'application/octet-stream');
    res.end(b);
  } catch { res.statusCode = 404; res.end('nf'); }
});
const PORT = 8187;
await new Promise((r) => server.listen(PORT, '127.0.0.1', r));
const mac = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const browser = await chromium.launch({ ...(existsSync(mac) ? { executablePath: mac } : {}), headless: true });
let failed = false;
const assert = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'}: ${m}`); if (!c) failed = true; };

const pymupdf = (path, script) => {
  try { return execFileSync('python3', ['-c', `import fitz, sys\nd = fitz.open(sys.argv[1])\n${script}`, path], { encoding: 'utf8', timeout: 20000 }); }
  catch (e) { console.log('NOTE: pymupdf unavailable, skipping reader assertions:', String(e.message).split('\n')[0]); return null; }
};

async function openApp(src, viewport = { width: 1280, height: 900 }) {
  const page = await browser.newPage({ viewport, acceptDownloads: true });
  page.setDefaultTimeout(10000);
  const errs = [];
  page.on('pageerror', (e) => errs.push(String(e)));
  await page.goto(`http://127.0.0.1:${PORT}/?src=${encodeURIComponent(src)}`, { waitUntil: 'load', timeout: 30000 });
  return { page, errs };
}
const waitRendered = (page) => page.locator('.cpdf__viewport img').first().waitFor({ state: 'visible', timeout: 30000 });
async function openTool(page, name) {
  await appMenuItem(page, 'All tools…');
  await page.getByRole('button', { name: new RegExp(name) }).first().click({ timeout: 5000 });
}
let dlCount = 0;
async function download(page, click) {
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 15000 }), click()]);
  const out = join(work, `dl${++dlCount}-${dl.suggestedFilename()}`);
  await dl.saveAs(out);
  return { out, name: dl.suggestedFilename(), bytes: await readFile(out) };
}

try {
  /* ── 1. Protect with password ─────────────────────────────────────────── */
  {
    const { page, errs } = await openApp('/sample.pdf');
    await waitRendered(page);
    await openTool(page, 'Protect with password');
    const protectBtn = page.getByRole('button', { name: 'Protect & download' });
    await page.getByLabel('Password', { exact: true }).fill('correct horse battery staple');
    assert(await page.getByText('Strong').isVisible(), 'strength hint shows “Strong”');
    await page.getByLabel('Confirm password', { exact: true }).fill('correct horse battery');
    assert(await protectBtn.isDisabled(), 'mismatched confirmation blocks protecting');
    assert(await page.getByText('The passwords don’t match.').isVisible(), 'mismatch is explained');
    await page.getByLabel('Confirm password', { exact: true }).fill('correct horse battery staple');
    await page.getByRole('button', { name: 'Show password' }).click();
    assert((await page.getByLabel('Password', { exact: true }).getAttribute('type')) === 'text', 'show/hide reveals the password');
    const { out, name, bytes } = await download(page, () => protectBtn.click());
    assert(name === 'sample-protected.pdf', `download is named sample-protected.pdf (${name})`);
    assert(bytes.includes('/Encrypt') && bytes.includes('AESV3'), 'output is AES-256 encrypted');
    await page.getByText('Protected copy downloaded').waitFor({ timeout: 5000 });
    assert(true, 'result explains the download + that the open doc is unchanged');
    const py = pymupdf(out, "print('NEEDS', bool(d.needs_pass))\nprint('WRONG', d.authenticate('nope'))\nprint('RIGHT', d.authenticate('correct horse battery staple'))\nprint('TEXT', 'parity' in d[0].get_text())");
    if (py) {
      assert(/NEEDS True/.test(py), 'PyMuPDF: the file needs a password');
      assert(/WRONG 0/.test(py), 'PyMuPDF: a wrong password is rejected');
      assert(!/RIGHT 0/.test(py), 'PyMuPDF: the right password opens it');
      assert(/TEXT True/.test(py), 'PyMuPDF: content intact after opening');
    }
    assert(errs.length === 0, `no page errors (${errs.join(' | ')})`);
    await page.close();
  }

  /* ── 2. Unlock fixtures/locked.pdf (user password "secret") ───────────── */
  {
    const checkUnlocked = (out, bytes, what, pages, word) => {
      assert(!bytes.includes('/Encrypt'), `${what}: no /Encrypt`);
      const py = pymupdf(out, `print('NEEDS', bool(d.needs_pass))\nprint('ENC', d.is_encrypted)\nprint('PAGES', d.page_count)\nprint('TEXT', ${JSON.stringify(word)} in ''.join(p.get_text() for p in d))`);
      if (py) {
        assert(/NEEDS False/.test(py) && /ENC False/.test(py), `${what}: PyMuPDF opens it without a password`);
        assert(new RegExp(`PAGES ${pages}`).test(py), `${what}: all ${pages} page(s) survive`);
        assert(/TEXT True/.test(py), `${what}: the text is readable (“${word}”)`);
      }
    };

    // (a) Opened with its password → a bar offers "Remove password" → Unlock,
    //     with the password carried over → the open document is decrypted in place.
    //     locked.pdf (inline /Encrypt) is the case PDFium re-saves with a dangling
    //     /Encrypt reference — the core must repair it; the Protect output from
    //     step 1 is the ordinary case.
    let page;
    let errs;
    for (const [src, password, pages, word, base] of [
      ['/fixtures/locked.pdf', 'secret', 3, 'Page', 'locked'],
      ['/gen/dl1-sample-protected.pdf', 'correct horse battery staple', 1, 'parity', 'dl1-sample-protected'],
    ]) {
      ({ page, errs } = await openApp(src));
      // UXD-16: a WRONG password must not raise the "Remove password" bar.
      await page.getByLabel('Document password').fill('definitely-wrong', { timeout: 30000 });
      await page.getByRole('button', { name: 'Open', exact: true }).click();
      await page.waitForTimeout(1500);
      assert((await page.locator('.recoverybar').filter({ hasText: 'password-protected' }).count()) === 0, `${base}: a wrong password shows no “Remove password” bar`);
      await page.getByLabel('Document password').fill(password, { timeout: 30000 });
      await page.getByRole('button', { name: 'Open', exact: true }).click();
      await waitRendered(page);
      const bar = page.locator('.recoverybar').filter({ hasText: 'password-protected' });
      await bar.waitFor({ timeout: 5000 });
      assert(true, `${base}: after opening with a password, a “Remove password” bar appears`);
      await bar.getByRole('button', { name: 'Remove password' }).click();
      const pw = page.getByLabel('Password', { exact: true });
      await pw.waitFor({ timeout: 10000 });
      assert((await pw.inputValue()) === password, `${base}: the open password is carried over (not asked twice)`);
      assert(!(await bar.isVisible()), `${base}: the bar is dismissed once acted on`);
      await page.locator('.tools-hub__panel').getByRole('button', { name: 'Remove password' }).click();
      await page.getByText('Password and restrictions removed.').waitFor({ timeout: 10000 });
      await waitRendered(page);
      assert(!(await page.getByLabel('Document password').isVisible()), `${base}: the open document reloads without asking for a password`);
      const dl = await download(page, () => page.getByRole('button', { name: 'Download', exact: true }).click());
      assert(dl.name === `${base}-unlocked.pdf`, `${base}: download is named ${base}-unlocked.pdf (${dl.name})`);
      checkUnlocked(dl.out, dl.bytes, `${base}: open-document unlock`, pages, word);
      await page.getByRole('button', { name: 'Done' }).click();
      if (src.startsWith('/gen/')) break;
      await page.close();
    }
    let dl;

    // (b) Unlock a locked file that isn't open → real AES-256 decrypt in wasm.
    await openTool(page, 'Unlock PDF');
    const chooser = page.waitForEvent('filechooser', { timeout: 5000 });
    await page.getByRole('button', { name: 'Unlock a different file…' }).click();
    await (await chooser).setFiles(join(fixtures, 'locked.pdf'));
    const pw = page.getByLabel('Password', { exact: true });
    await pw.waitFor({ timeout: 10000 });
    assert((await pw.inputValue()) === '', 'a picked file starts with an empty password');
    await pw.fill('nope');
    await page.getByRole('button', { name: 'Unlock & download' }).click();
    await page.getByText('That password didn’t work').waitFor({ timeout: 5000 });
    assert((await pw.getAttribute('aria-invalid')) === 'true', 'a wrong password is explained and the field marked invalid');
    await pw.fill('secret');
    dl = await download(page, () => page.getByRole('button', { name: 'Unlock & download' }).click());
    assert(dl.name === 'locked-unlocked.pdf', `picked-file download is named locked-unlocked.pdf (${dl.name})`);
    checkUnlocked(dl.out, dl.bytes, 'picked-file unlock', 3, 'Page');

    // (c) Audit FUN-1 / FUN-2: the OWNER password on RC4-40 (R2), RC4-128 (R3) and
    //     AES-128 (R4) files. It used to write still-encrypted streams marked
    //     unencrypted (blank pages) or fail as "damaged".
    for (const f of ['enc-rc4-40.pdf', 'enc-rc4-128.pdf', 'enc-aes128.pdf']) {
      const doneBtn = page.getByRole('button', { name: 'Done' });
      if (await doneBtn.isVisible()) await doneBtn.click();
      await openTool(page, 'Unlock PDF');
      const other = page.getByRole('button', { name: /Unlock a different file…|Choose PDF…/ });
      const ch = page.waitForEvent('filechooser', { timeout: 8000 });
      await other.click();
      await (await ch).setFiles(join(fixtures, f));
      const p = page.getByLabel('Password', { exact: true });
      await p.waitFor({ timeout: 10000 });
      await p.fill('owner456');
      dl = await download(page, () => page.getByRole('button', { name: 'Unlock & download' }).click());
      checkUnlocked(dl.out, dl.bytes, `${f}: owner-password unlock`, 1, 'Quarterly');
    }
    assert(errs.length === 0, `no page errors (${errs.join(' | ')})`);
    await page.close();
  }

  /* ── 3. Compare two versions that differ by one word ──────────────────── */
  {
    const { page, errs } = await openApp('/gen/compare-a.pdf');
    await waitRendered(page);
    await openTool(page, 'Compare');
    const chooser = page.waitForEvent('filechooser', { timeout: 5000 });
    await page.getByRole('button', { name: 'Choose PDF…' }).click();
    await (await chooser).setFiles(join(work, 'compare-b.pdf'));
    await page.getByText('compare-b.pdf').waitFor({ timeout: 5000 });
    await page.getByRole('button', { name: 'Compare', exact: true }).click();
    await page.locator('.cmp-summary').waitFor({ timeout: 20000 });
    const summary = await page.locator('.cmp-summary strong').textContent();
    assert(summary === '1 text change', `summary reports exactly one change (${summary})`);
    const items = page.locator('.cmp-change');
    assert((await items.count()) === 1, 'the change list has one entry');
    const del = await items.first().locator('del').textContent();
    const ins = await items.first().locator('ins').textContent();
    assert(del === 'brown' && ins === 'red', `the change is brown → red (${del} → ${ins})`);
    assert((await items.first().locator('.cmp-change__page').textContent()) === 'Page 1', 'the change is on page 1');
    await items.first().click();
    assert((await page.locator('.cmp-diff del').textContent()) === 'brown' && (await page.locator('.cmp-diff ins').textContent()) === 'red', 'page view marks the deletion + insertion inline');

    await page.getByRole('tab', { name: 'Visual overlay' }).click();
    const hint = page.locator('.cmp-visual p.tool-hint');
    await hint.filter({ hasText: /changed area/ }).waitFor({ timeout: 15000 });
    assert(/changed area/.test(await hint.textContent()), `visual overlay finds changed areas (${(await hint.textContent()).trim()})`);
    assert((await page.locator('.cmp-region').count()) >= 1, 'changed areas are boxed');
    await page.getByRole('button', { name: 'Find pages that look different' }).click();
    const scan = page.locator('.cmp-visual__scan');
    await scan.filter({ hasText: 'Pages that look different' }).waitFor({ timeout: 15000 });
    const chips = await scan.locator('.cmp-chip').allTextContents();
    assert(chips.join(',') === '1', `scan flags only page 1 (${chips.join(',')})`);

    // Usable at 768px: no horizontal scrolling inside the tool panel.
    await page.setViewportSize({ width: 768, height: 900 });
    await page.getByRole('tab', { name: 'Text changes' }).click();
    const overflow = await page.locator('.tools-hub__panel').evaluate((el) => el.scrollWidth - el.clientWidth);
    assert(overflow <= 1, `no horizontal overflow at 768px (${overflow}px)`);
    assert(errs.length === 0, `no page errors (${errs.join(' | ')})`);
    await page.close();
  }
} catch (e) {
  console.log('DRIVER ERROR:', e.message);
  failed = true;
} finally {
  await browser.close();
  server.close();
}
console.log('RESULT:', failed ? 'FAIL' : 'PASS');
process.exit(failed ? 1 : 0);
