// E2E: phone polish + read aloud + print with options.
//  1. Phone (360 / 390 px, touch): the bottom bar shows Undo AND Redo without
//     sideways scrolling; the active-tool chip names the tool and Select is one
//     tap away; a long-press on text selects a word; picking Highlight shows a
//     colour row above the bar.
//  2. Read aloud (mocked speechSynthesis): opens from ⌘K and the page context
//     menu; speaks sentence by sentence with the sentence highlighted on the
//     page; pause / resume / speed / voice / stop work; continues onto the next
//     page; a browser with no voices gets a plain message, not a dead button.
//  3. Print: the dialog builds a print-ready PDF for the chosen range / pages
//     per sheet / size (checked with pdf-lib); Print hands it to a print frame.
// Set PRP_SHOTS=<dir> to also save screenshots.
//
// Usage: node tools/render-parity/verify-phone-read-print.mjs
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, normalize, extname, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { PDFDocument } from 'pdf-lib';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../apps/web/dist');
const port = Number(process.env.PRP_PORT || 8377);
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
const shots = process.env.PRP_SHOTS;
const shot = async (page, name) => { if (shots) await page.screenshot({ path: `${shots}/${name}.png` }); };

// A deterministic speechSynthesis: records utterances, "speaks" each in 120 ms.
const mockSpeech = (voices) => {
  const log = [];
  const timers = new Set();
  let current = null;
  let paused = false;
  const finish = (u) => { current = null; u.onend?.({}); };
  const synth = {
    get speaking() { return !!current; },
    get paused() { return paused; },
    get pending() { return false; },
    getVoices: () => voices.map((v) => ({ ...v, default: false })),
    speak(u) {
      log.push({ text: u.text, rate: u.rate, voice: u.voice?.voiceURI ?? '' });
      current = u;
      const tick = () => {
        const t = setTimeout(() => { timers.delete(t); if (current !== u) return; if (paused) { tick(); return; } finish(u); }, 120);
        timers.add(t);
      };
      tick();
    },
    cancel() { const u = current; current = null; paused = false; if (u) u.onerror?.({ error: 'interrupted' }); },
    pause() { paused = true; },
    resume() { paused = false; },
    addEventListener() {},
    removeEventListener() {},
  };
  Object.defineProperty(window, 'speechSynthesis', { value: synth, configurable: true });
  window.SpeechSynthesisUtterance = class { constructor(t) { this.text = t; this.rate = 1; this.voice = null; this.lang = ''; } };
  window.__speech = { log, isPaused: () => paused };
};

const browser = await chromium.launch({ headless: true });
try {
  // ── 1. Phone ─────────────────────────────────────────────────────────────
  for (const width of [360, 390]) {
    const ctx = await browser.newContext({ viewport: { width, height: 800 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
    await ctx.addInitScript(mockSpeech, [{ voiceURI: 'v-en', name: 'Test English', lang: 'en-US', localService: true }]);
    const page = await ctx.newPage();
    page.setDefaultTimeout(8000);
    await page.goto(`http://127.0.0.1:${port}/?src=/fixtures/sample.pdf`);
    await page.waitForSelector('.cpdf__page');
    await page.waitForTimeout(1200);
    const bar = page.locator('.cpdf__qtools--phone');
    const fits = await bar.evaluate((el) => el.scrollWidth <= el.clientWidth + 1);
    assert(fits, `${width}px: the bottom bar needs no sideways scrolling`);
    for (const name of ['Undo (⌘Z)', 'Redo (⌘⇧Z)']) {
      const b = await bar.getByRole('button', { name }).boundingBox();
      assert(!!b && b.x >= 0 && b.x + b.width <= width + 0.5, `${width}px: ${name.split(' ')[0]} is fully on screen`);
    }
    const chip = page.getByTestId('active-tool');
    assert(await chip.isVisible(), `${width}px: the active tool is shown`);
    const before = await chip.getAttribute('data-tool');
    assert(before === 'Pan' || before === 'Select', `${width}px: the chip names the tool (${before})`);
    if (width === 360) {
      // Select ⇄ Pan in one tap from the bar's first button.
      const first = bar.locator('.cpdf__qt-main').first();
      if (before === 'Pan') {
        await first.tap();
        assert((await chip.getAttribute('data-tool')) === 'Select', 'one tap switches Pan → Select');
        await first.tap();
        assert((await chip.getAttribute('data-tool')) === 'Pan', 'and one tap back to Pan');
      } else {
        await first.tap();
        assert((await chip.getAttribute('data-tool')) === 'Pan', 'one tap switches Select → Pan');
        await chip.tap();
        assert((await chip.getAttribute('data-tool')) === 'Select', 'tapping the chip returns to Select');
        await first.tap();
      }
      await shot(page, 'phone-360-pan');
      // Long-press on body text (Pan is on) selects a word → selection bar.
      const pb = await page.locator('.cpdf__page').first().boundingBox();
      const vp = page.locator('.cpdf__viewport');
      // "The quick brown fox…" line — find it via the selection geometry is
      // overkill; probe a few points down the text column.
      let selected = false;
      for (const fy of [0.165, 0.175, 0.185, 0.155, 0.195, 0.145, 0.205]) {
        const at = { x: pb.x + pb.width * 0.25, y: pb.y + pb.height * fy };
        await vp.dispatchEvent('pointerdown', { pointerType: 'touch', clientX: at.x, clientY: at.y, isPrimary: true, bubbles: true });
        await page.waitForTimeout(700);
        await vp.dispatchEvent('pointerup', { pointerType: 'touch', clientX: at.x, clientY: at.y, isPrimary: true, bubbles: true });
        await page.waitForTimeout(250);
        if (await page.getByTestId('selbar').count()) { selected = true; break; }
        if (await page.getByTestId('context-menu').count()) await page.keyboard.press('Escape');
      }
      assert(selected, 'a long-press on text selects it (selection bar shows)');
      assert((await chip.getAttribute('data-tool')) === 'Select', 'the long-press switched Pan → Select');
      assert(!(await page.getByTestId('context-menu').count()), 'no context menu on top of the selection bar');
      await shot(page, 'phone-360-longpress');
      await page.keyboard.press('Escape');
    }
    // Highlight → a colour row above the bar.
    await page.getByRole('radio', { name: /^Edit/ }).first().tap().catch(async () => { await page.getByRole('button', { name: /^Edit/ }).first().tap(); });
    await page.waitForTimeout(300);
    await bar.getByRole('button', { name: /Highlight/ }).first().tap();
    const row = page.getByTestId('phone-style');
    await row.waitFor({ state: 'visible' });
    const sw = row.locator('.cpdf__objbar-swatch');
    assert((await sw.count()) >= 5, `${width}px: Highlight shows the colour row (${await sw.count()} colours)`);
    await sw.nth(2).tap();
    assert((await sw.nth(2).getAttribute('aria-pressed')) === 'true', `${width}px: tapping a colour sets the highlight colour`);
    const rb = await row.boundingBox();
    const bb = await bar.boundingBox();
    assert(!!rb && !!bb && rb.y + rb.height <= bb.y + 1, `${width}px: the colour row sits directly above the bar`);
    assert(await bar.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), `${width}px: still no sideways scrolling in Edit mode`);
    assert((await chip.getAttribute('data-tool')) === 'Highlight', `${width}px: the chip says Highlight`);
    await shot(page, `phone-${width}-highlight`);
    // ⋯ → Read aloud: the controls fit the phone, above the bottom bar.
    await bar.getByRole('button', { name: 'More tools and panels' }).tap();
    await page.locator('[role^="menuitem"]').filter({ hasText: /^Read aloud$/ }).first().tap();
    const pra = page.getByTestId('read-aloud');
    await pra.waitFor({ state: 'visible' });
    await page.waitForFunction(() => window.__speech.log.length >= 1);
    const rb2 = await pra.boundingBox();
    const bb2 = await bar.boundingBox();
    assert(!!rb2 && rb2.x >= 0 && rb2.x + rb2.width <= width + 0.5 && rb2.y + rb2.height <= bb2.y, `${width}px: read-aloud controls fit on screen above the bar`);
    await shot(page, `phone-${width}-read-aloud`);
    await pra.getByRole('button', { name: 'Close read aloud' }).tap();
    await ctx.close();
  }

  // ── 2. Read aloud ────────────────────────────────────────────────────────
  {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 } });
    await ctx.addInitScript(mockSpeech, [
      { voiceURI: 'v-en', name: 'Test English', lang: 'en-US', localService: true },
      { voiceURI: 'v-fr', name: 'Test French', lang: 'fr-FR', localService: true },
    ]);
    const page = await ctx.newPage();
    page.setDefaultTimeout(8000);
    await page.goto(`http://127.0.0.1:${port}/?src=/fixtures/multi.pdf`);
    await page.waitForSelector('.cpdf__page');
    await page.waitForTimeout(1200);
    // ⌘K → "Read aloud".
    await page.keyboard.press('Control+k');
    await page.keyboard.type('Read aloud');
    await page.keyboard.press('Enter');
    const ra = page.getByTestId('read-aloud');
    await ra.waitFor({ state: 'visible' });
    await page.waitForFunction(() => window.__speech.log.length >= 1);
    const first = await page.evaluate(() => window.__speech.log[0].text);
    assert(/Page ALPHA/.test(first), `reads page 1 from the start (“${first}”)`);
    assert(await page.getByTestId('read-aloud-mark').count() > 0, 'the spoken sentence is highlighted on the page');
    const markPage = await page.getByTestId('read-aloud-mark').first().evaluate((el) => el.closest('[data-page-index]')?.getAttribute('data-page-index'));
    assert(markPage === '0', 'the highlight is on page 1');
    await shot(page, 'read-aloud-playing');
    // Pause / resume.
    await ra.getByRole('button', { name: 'Pause reading' }).click();
    assert(await page.evaluate(() => window.__speech.isPaused()), 'Pause pauses the speech engine');
    assert(/paused/.test(await ra.locator('[role="status"]').textContent()), 'the status says paused');
    await ra.getByRole('button', { name: 'Resume reading' }).click();
    assert(!(await page.evaluate(() => window.__speech.isPaused())), 'Resume resumes');
    // Speed + voice (take effect on the sentence being read).
    await ra.getByLabel('Reading speed').selectOption('1.5');
    await ra.getByLabel('Voice').selectOption('v-fr');
    await page.waitForFunction(() => window.__speech.log.some((u) => u.rate === 1.5 && u.voice === 'v-fr'));
    assert(true, 'speed and voice apply to the next utterance');
    assert((await ra.getByLabel('Voice').locator('option').count()) === 3, 'the voice picker lists the browser voices');
    // Continues onto page 2.
    await page.waitForFunction(() => window.__speech.log.some((u) => /BRAVO/.test(u.text)), null, { timeout: 15000 });
    assert(/Page 2/.test(await ra.locator('[role="status"]').textContent()), 'reading continues onto the next page');
    // Stop.
    await ra.getByRole('button', { name: 'Stop reading' }).click();
    await page.waitForTimeout(200);
    assert((await page.getByTestId('read-aloud-mark').count()) === 0, 'Stop clears the highlight');
    const n = await page.evaluate(() => window.__speech.log.length);
    await page.waitForTimeout(500);
    assert((await page.evaluate(() => window.__speech.log.length)) === n, 'nothing more is spoken after Stop');
    await ra.getByRole('button', { name: 'Close read aloud' }).click();
    // Right-click the page → "Read this page aloud".
    const vb = await page.locator('.cpdf__viewport').boundingBox();
    await page.mouse.click(vb.x + vb.width / 2, vb.y + vb.height / 2, { button: 'right' });
    await page.getByTestId('context-menu').getByRole('menuitem', { name: 'Read this page aloud' }).click();
    await ra.waitFor({ state: 'visible' });
    await page.waitForFunction((k) => window.__speech.log.length > k, n);
    assert(true, 'the page context menu starts reading');
    await ra.getByRole('button', { name: 'Close read aloud' }).click();
    // From a selection: double-click a word in the 2nd sentence → right-click →
    // "Read aloud from here" starts at that sentence, not the page top.
    await page.evaluate(() => { window.__speech.mark = window.__speech.log.length; });
    await page.locator('.cpdf__viewport').focus();
    await page.keyboard.press('Home');
    await page.waitForTimeout(600);
    const p1b = await page.locator('.cpdf__page[data-page-index="0"]').boundingBox();
    // "appleone" sits ~47% across, ~16% down page 1.
    let fromSel = false;
    for (const fy of [0.16, 0.155, 0.165, 0.15, 0.17]) {
      await page.mouse.dblclick(p1b.x + p1b.width * 0.47, p1b.y + p1b.height * fy);
      await page.waitForTimeout(250);
      if (!(await page.getByTestId('selbar').count())) continue;
      await page.mouse.click(p1b.x + p1b.width * 0.47, p1b.y + p1b.height * fy, { button: 'right' });
      const item = page.getByTestId('context-menu').getByRole('menuitem', { name: 'Read aloud from here' });
      await item.waitFor({ timeout: 3000 }).catch(() => {});
      if (!(await item.count())) { await page.keyboard.press('Escape'); continue; }
      await item.click();
      await page.waitForFunction(() => window.__speech.log.length > window.__speech.mark);
      const said = await page.evaluate(() => window.__speech.log[window.__speech.mark].text);
      fromSel = /secret appleone/.test(said) && !/ALPHA/.test(said);
      console.log(`  (from selection: “${said}”)`);
      break;
    }
    assert(fromSel, 'Read aloud from a selection starts at the selected sentence');
    await ra.getByRole('button', { name: 'Close read aloud' }).click();
    await page.close();

    // No voices → a plain message, Play disabled.
    const ctx2 = await browser.newContext({ viewport: { width: 1280, height: 860 } });
    await ctx2.addInitScript(mockSpeech, []);
    const p2 = await ctx2.newPage();
    await p2.goto(`http://127.0.0.1:${port}/?src=/fixtures/multi.pdf`);
    await p2.waitForSelector('.cpdf__page');
    await p2.waitForTimeout(1000);
    await p2.keyboard.press('Control+Shift+U');
    const ra2 = p2.getByTestId('read-aloud');
    await ra2.waitFor({ state: 'visible' });
    await p2.waitForFunction(() => /no speech voices/.test(document.querySelector('[data-testid="read-aloud"] [role="status"]')?.textContent ?? ''), null, { timeout: 5000 });
    assert(true, 'no voices → a plain explanation');
    assert(await ra2.getByRole('button', { name: 'Start reading' }).isDisabled(), 'and Play is disabled, not dead');
    await shot(p2, 'read-aloud-novoices');
    await ctx2.close();
    await ctx.close();
  }

  // ── 3. Print ─────────────────────────────────────────────────────────────
  {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, acceptDownloads: true, locale: 'en-US' });
    const page = await ctx.newPage();
    page.setDefaultTimeout(10000);
    await page.goto(`http://127.0.0.1:${port}/?src=/fixtures/multi.pdf`);
    await page.waitForSelector('.cpdf__page');
    await page.waitForTimeout(1200);
    const save = async () => {
      const dl = page.waitForEvent('download');
      await page.getByTestId('print-dialog').getByRole('button', { name: 'Save as print-ready PDF' }).click();
      const d = await dl;
      return PDFDocument.load(await readFile(await d.path()));
    };
    // Pages 2-3, two per sheet → one landscape Letter sheet.
    await page.keyboard.press('Control+p');
    const dlg = page.getByTestId('print-dialog');
    await dlg.waitFor({ state: 'visible' });
    await shot(page, 'print-dialog');
    await dlg.getByLabel('Page range, for example 1-3, 5').fill('2-3');
    await dlg.getByLabel('Pages per sheet', { exact: true }).selectOption('2');
    assert(/2 pages on 1 sheet/.test(await page.getByTestId('print-summary').textContent()), 'the summary counts pages and sheets');
    assert(await dlg.getByRole('radio', { name: /Actual size/ }).isDisabled(), 'Actual size is off with several pages per sheet');
    let pdf = await save();
    let sz = pdf.getPage(0).getSize();
    assert(pdf.getPageCount() === 1 && Math.round(sz.width) === 792 && Math.round(sz.height) === 612, `2-up of pages 2-3 → 1 landscape Letter sheet (${pdf.getPageCount()} × ${Math.round(sz.width)}×${Math.round(sz.height)})`);
    // 4 per sheet, all pages, A4 → 1 portrait A4 sheet.
    await page.keyboard.press('Control+p');
    await dlg.waitFor({ state: 'visible' });
    await dlg.getByRole('radio', { name: /All pages/ }).check();
    await dlg.getByLabel('Pages per sheet', { exact: true }).selectOption('4');
    await dlg.getByLabel('Paper', { exact: true }).selectOption('a4');
    pdf = await save();
    sz = pdf.getPage(0).getSize();
    assert(pdf.getPageCount() === 1 && Math.round(sz.width) === 595 && Math.round(sz.height) === 842, '4-up of all 3 pages → 1 portrait A4 sheet');
    // Bad range → a plain error, buttons disabled.
    await page.keyboard.press('Control+p');
    await dlg.waitFor({ state: 'visible' });
    await dlg.getByLabel('Page range, for example 1-3, 5').fill('7');
    assert(/doesn’t exist/.test(await dlg.getByRole('alert').first().textContent()), 'an impossible range explains itself');
    assert(await dlg.getByRole('button', { name: 'Print', exact: true }).isDisabled(), 'and Print waits for a valid range');
    // Current page, actual size, no comments → 1 page at the page's own size.
    await dlg.getByRole('radio', { name: /Current page/ }).check();
    await dlg.getByLabel('Pages per sheet', { exact: true }).selectOption('1');
    await dlg.getByRole('radio', { name: /Actual size/ }).check();
    await dlg.getByRole('checkbox', { name: 'Print comments and markups' }).uncheck();
    pdf = await save();
    sz = pdf.getPage(0).getSize();
    assert(pdf.getPageCount() === 1 && Math.round(sz.width) === 612 && Math.round(sz.height) === 792, 'current page at actual size → one 612×792 page');
    // Print → a print frame with the built PDF.
    await page.keyboard.press('Control+p');
    await dlg.waitFor({ state: 'visible' });
    await dlg.getByRole('button', { name: 'Print', exact: true }).click();
    await page.waitForSelector('iframe[data-print-frame]', { state: 'attached' });
    const fsrc = await page.locator('iframe[data-print-frame]').getAttribute('src');
    assert(/^blob:/.test(fsrc ?? ''), 'Print hands a print-ready PDF to the browser’s print');
    await dlg.waitFor({ state: 'detached', timeout: 20000 }).catch(() => {});
    const err = (await dlg.count()) ? await dlg.getByRole('alert').allTextContents() : [];
    assert(!(await dlg.count()) || err.length > 0, `the dialog closes once printing starts${err.length ? ` (or explains: ${err[0]})` : ''}`);
    await ctx.close();
  }
} catch (e) {
  console.error(e);
  failed = true;
} finally {
  await browser.close();
  server.close();
}
console.log(failed ? '\nFAILED' : '\nALL PASS');
process.exit(failed ? 1 : 0);
