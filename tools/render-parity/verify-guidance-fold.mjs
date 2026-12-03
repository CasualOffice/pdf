// E2E: "nothing important hides below the fold" + inline guidance.
//  1. At 1280×720 and 390×844 (phone, touch), every audited tool panel, sheet
//     and dialog shows its PRIMARY action inside the viewport (and inside its
//     scroll container, not covered) right when it opens — no scrolling.
//  2. Prepare a form: the step list advances ① Detect/place → ② Name & set →
//     ④ Try filling, with "Fill it now" after Save (it focuses a real field).
//     Hints are polite live regions; the current step has aria-current.
//  3. Empty states (welcome, comments, bookmarks, no search results, tools hub
//     no-match, can't open) render an illustration.
//  4. Animated guides run normally, pause on hover, and prefers-reduced-motion
//     turns every animation off (static final frame).
// Set GF_SHOTS=<dir> to save screenshots (+ demo frame captures).
//
// Usage: node tools/render-parity/verify-guidance-fold.mjs
import { createServer } from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import { join, normalize, extname, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { toolPanel } from './ui-helpers.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../apps/web/dist');
const port = Number(process.env.GF_PORT || 8479);
const SHOTS = process.env.GF_SHOTS;
if (SHOTS) await mkdir(SHOTS, { recursive: true });
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.pdf': 'application/pdf', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.png': 'image/png', '.json': 'application/json' };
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
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: join(SHOTS, `${name}.png`) }); };

/** Is the element fully on screen: in the viewport, inside every scrolling
 *  ancestor, and not covered by something else at its centre? */
async function onScreen(loc) {
  await loc.waitFor({ state: 'visible', timeout: 8000 });
  return loc.evaluate((el) => {
    const r = el.getBoundingClientRect();
    if (r.top < -1 || r.left < -1 || r.bottom > innerHeight + 1 || r.right > innerWidth + 1) return `outside viewport (${Math.round(r.top)}–${Math.round(r.bottom)} of ${innerHeight})`;
    for (let a = el.parentElement; a; a = a.parentElement) {
      const cs = getComputedStyle(a);
      if (/(auto|scroll|hidden)/.test(cs.overflowY)) {
        const ar = a.getBoundingClientRect();
        if (r.bottom > ar.bottom + 1 || r.top < ar.top - 1) return `below the fold of .${String(a.className).split(' ')[0]}`;
      }
    }
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    if (hit && !el.contains(hit) && !hit.contains(el)) return `covered by .${String(hit.className).split(' ')[0]}`;
    return '';
  });
}

async function openCat(page, cat) {
  const tab = page.locator('.cpdf__tab[data-tab="all"]');
  if (!(await page.locator('#cpdf-tools-panel').count()) && !(await tab.isVisible().catch(() => false))) {
    await page.getByRole('button', { name: 'More tools and panels' }).click();
    await page.locator('[role^=menuitem]', { hasText: /^All tools$/ }).first().click();
    await page.locator('#cpdf-tools-panel').waitFor();
  }
  return toolPanel(page, cat);
}
const palette = async (page, q) => {
  await page.keyboard.press('Control+k');
  await page.keyboard.type(q);
  await page.waitForTimeout(150);
  await page.keyboard.press('Enter');
};
const hubTool = async (page, name) => {
  await palette(page, 'Open the tools hub');
  const hub = page.getByRole('dialog', { name: 'All tools' });
  await hub.waitFor({ timeout: 5000 });
  await hub.getByRole('button', { name: new RegExp(`^${name.replace(/[()]/g, '\\$&')}`) }).first().click();
  return page.locator('.tools-hub');
};
const dragOnPage = async (page, x0, y0, x1, y1) => {
  const b = await page.locator('.cpdf__page').first().boundingBox();
  await page.mouse.move(b.x + b.width * x0, b.y + b.height * y0);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width * x1, b.y + b.height * y1, { steps: 6 });
  await page.mouse.up();
};

// Each flow opens a surface and names its primary action. Desktop-only flows
// (keyboard palette dialogs) are skipped on the phone.
const FLOWS = [
  { id: 'prepare-form', open: (p) => openCat(p, 'forms'), primary: (p) => p.getByTestId('form-save') },
  { id: 'prepare-form-selected', open: async (p) => {
    const panel = await openCat(p, 'forms');
    await panel.locator('.cpdf__tp-row', { hasText: /^Multi-line text$/ }).click();
    const b = await p.locator('.cpdf__page').first().boundingBox();
    await p.mouse.click(b.x + b.width * 0.5, b.y + b.height * 0.35);
  }, primary: (p) => p.getByTestId('form-save') },
  { id: 'redact-marked', open: async (p) => { await openCat(p, 'redact'); await dragOnPage(p, 0.15, 0.15, 0.6, 0.25); }, primary: (p) => p.getByTestId('redact-apply') },
  { id: 'fill-sign', open: (p) => openCat(p, 'sign'), primary: (p) => p.getByTestId('sign-primary') },
  { id: 'edit-text', open: async (p) => { const panel = await openCat(p, 'edit'); await panel.locator('.cpdf__tp-row', { hasText: /^Edit text/ }).click(); }, primary: (p) => p.getByTestId('edit-done') },
  { id: 'ocr', open: (p) => openCat(p, 'ocr'), primary: (p) => p.locator('#cpdf-tools-panel [data-testid=tp-actions] .cpdf__btn--primary') },
  { id: 'organize', open: (p) => openCat(p, 'organize'), primary: (p) => p.getByRole('dialog', { name: 'Organize pages' }).getByRole('button', { name: 'Apply changes' }) },
  { id: 'request-signatures', open: async (p) => {
    const panel = await openCat(p, 'sign');
    await panel.locator('.cpdf__tp-row', { hasText: 'Request e-signatures' }).click();
    const sw = p.getByRole('button', { name: /^Switch to (Edit|Suggest)$/ });
    if (await sw.first().isVisible().catch(() => false)) await sw.first().click();
  }, primary: (p) => p.getByTestId('sign-request-submit').or(p.getByTestId('sign-request-solo')) },
  { id: 'certify', desktop: true, open: (p) => palette(p, 'Certify with digital ID'), primary: (p) => p.getByRole('button', { name: 'Sign and download' }) },
  { id: 'restrict', desktop: true, open: (p) => palette(p, 'Restrict permissions'), primary: (p) => p.getByRole('button', { name: 'Protect & download' }) },
  { id: 'watermark', desktop: true, open: (p) => palette(p, 'Watermark & numbering'), primary: (p) => p.getByRole('button', { name: 'Apply', exact: true }) },
  { id: 'print', desktop: true, open: (p) => palette(p, 'Print'), primary: (p) => p.getByRole('dialog').getByRole('button', { name: 'Print', exact: true }) },
  ...['Split PDF', 'Remove blank pages', 'Pages per sheet', 'Make a booklet', 'Resize pages', 'PDF to images', 'Rotate pages', 'Page numbers', 'Flatten', 'Properties & clean-up', 'Compress PDF', 'Compare', 'Protect with password'].map((n) => ({
    id: `hub-${n.toLowerCase().replace(/[^a-z]+/g, '-')}`,
    desktop: true,
    open: (p) => hubTool(p, n),
    primary: (p) => p.locator('.tools-hub__panel .tool-actions .signdlg__btn--primary').first(),
  })),
];

const browser = await chromium.launch({ headless: true });
const base = `http://127.0.0.1:${port}`;
const openDoc = async (page, src = '/fixtures/multi.pdf') => {
  await page.goto(`${base}/?src=${src}`);
  await page.locator('.cpdf__page').first().waitFor({ timeout: 30000 });
  await page.waitForTimeout(600);
};
try {
  // ── 1. Primary actions above the fold ──────────────────────────────────────
  for (const size of [{ w: 1280, h: 720 }, { w: 390, h: 844 }]) {
    const phone = size.w < 640;
    const ctx = await browser.newContext({ viewport: { width: size.w, height: size.h }, hasTouch: phone, isMobile: phone, deviceScaleFactor: 1 });
    for (const f of FLOWS) {
      if (phone && f.desktop) continue;
      if (process.env.GF_ONLY && !new RegExp(process.env.GF_ONLY).test(f.id)) continue;
      const page = await ctx.newPage();
      page.setDefaultTimeout(8000);
      try {
        await openDoc(page);
        await f.open(page);
        await page.waitForTimeout(450);
        const why = await onScreen(f.primary(page));
        assert(!why, `${size.w}×${size.h} ${f.id}: primary action visible on open${why ? ` — ${why}` : ''}`);
        await shot(page, `fold-${f.id}-${size.w}x${size.h}`);
      } catch (e) {
        assert(false, `${size.w}×${size.h} ${f.id}: ${String(e.message || e).split('\n')[0]}`);
      }
      await page.close();
    }
    await ctx.close();
  }

  if (process.env.GF_ONLY) { server.close(); await browser.close(); process.exit(failed ? 1 : 0); }
  // ── 2. Prepare a form: steps advance to "Fill it now" ─────────────────────
  for (const size of [{ w: 1280, h: 720 }, { w: 390, h: 844 }]) {
    const phone = size.w < 640;
    const ctx = await browser.newContext({ viewport: { width: size.w, height: size.h }, hasTouch: phone, isMobile: phone });
    const page = await ctx.newPage();
    page.setDefaultTimeout(10000);
    await openDoc(page);
    const panel = await openCat(page, 'forms');
    const current = () => panel.locator('.cpdf__guide-steps li[aria-current="step"]').innerText();
    assert(/Detect or place fields/.test(await current()), `${size.w}: step 1 "Detect or place fields" is current on open`);
    assert(await panel.locator('.cpdf__guide-live[aria-live="polite"]').count() === 1, `${size.w}: the hint is a polite live region`);
    assert(/Pick a field type/.test(await panel.locator('.cpdf__guide-live').innerText()), `${size.w}: the hint says what to do first`);
    assert(await panel.locator('[data-demo="form"]').count() === 1, `${size.w}: an animated guide shows placing a field`);
    await panel.locator('.cpdf__tp-row', { hasText: /^Text field$/ }).click();
    assert(/Click on the page where the text field should go/.test(await panel.locator('.cpdf__guide-live').innerText()), `${size.w}: picking a type says where to click`);
    if (phone) await page.locator('.cpdf__sheet-scrim').count(); // sheet stays; the page is above it
    const b = await page.locator('.cpdf__page').first().boundingBox();
    await page.mouse.click(b.x + b.width * 0.5, b.y + Math.min(b.height * 0.25, 120));
    await page.waitForTimeout(200);
    assert(/Name & set properties/.test(await current()), `${size.w}: placing a field advances to "Name & set properties"`);
    assert(!(await onScreen(page.getByTestId('form-save'))), `${size.w}: Save stays visible with the properties open`);
    await shot(page, `form-step2-${size.w}`);
    await page.getByTestId('form-save').click();
    await page.getByTestId('form-fill-now').waitFor({ timeout: 20000 });
    assert(/Try filling/.test(await current()), `${size.w}: after Save the current step is "Try filling"`);
    assert(/Form saved — 1 field/.test(await page.locator('[data-testid="guide-done-forms"]').innerText()), `${size.w}: success says "Form saved — 1 field"`);
    assert(!(await onScreen(page.getByTestId('form-fill-now'))), `${size.w}: "Fill it now" is on screen`);
    assert(await page.locator('.cpdf__guide-steps li[data-state="done"]').count() === 3, `${size.w}: the three finished steps are ticked`);
    await shot(page, `form-saved-${size.w}`);
    await page.getByTestId('form-fill-now').click();
    await page.waitForTimeout(400);
    const focused = await page.evaluate(() => { const a = document.activeElement; return !!a && !!a.closest('.cpdf__page') && /INPUT|TEXTAREA|SELECT/.test(a.tagName); });
    assert(focused, `${size.w}: "Fill it now" puts the cursor in the new field`);
    await ctx.close();
  }

  // ── 3. Empty states carry an illustration ─────────────────────────────────
  {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    const page = await ctx.newPage();
    page.setDefaultTimeout(10000);
    await page.goto(`${base}/`);
    await page.locator('.welcome').waitFor();
    assert(await page.locator('.welcome svg[data-illustration="document"]').count() === 1, 'welcome screen has an illustration');
    await shot(page, 'empty-welcome');
    await page.goto(`${base}/?src=/fixtures/corrupt.pdf`);
    await page.locator('.cpdf__status[role="alert"]').waitFor({ timeout: 30000 });
    assert(await page.locator('.cpdf__status[role="alert"] svg[data-illustration]').count() === 1, "can't-open state has an illustration");
    await shot(page, 'empty-cant-open');
    await openDoc(page);
    await page.getByRole('button', { name: 'Comments & annotations' }).click();
    await page.getByTestId('empty-comments').waitFor();
    assert(await page.locator('[data-testid="empty-comments"] svg[data-illustration="comments"]').count() === 1, 'empty Comments has an illustration');
    await shot(page, 'empty-comments');
    await page.getByRole('button', { name: 'Bookmarks', exact: true }).click();
    await page.getByTestId('empty-bookmarks').waitFor();
    assert(await page.locator('[data-testid="empty-bookmarks"] svg[data-illustration="bookmarks"]').count() === 1, 'empty Bookmarks has an illustration');
    await shot(page, 'empty-bookmarks');
    await page.keyboard.press('Control+f');
    await page.getByRole('textbox', { name: 'Find in document' }).fill('zzqqxxnotthere');
    await page.getByTestId('search-empty').waitFor();
    assert(await page.locator('[data-testid="search-empty"] svg[data-illustration="search"]').count() === 1, 'no search results shows an illustration + what to try');
    await shot(page, 'empty-search');
    await page.keyboard.press('Escape');
    await palette(page, 'Open the tools hub');
    await page.locator('.tools-hub__search').fill('qqzzx');
    assert(await page.locator('[data-testid="empty-tools"] svg[data-illustration]').count() === 1, 'tools hub with no match shows an illustration');
    await ctx.close();
  }

  // ── 4. Animated guides: play, pause on hover, reduced motion = still ─────
  {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    const page = await ctx.newPage();
    page.setDefaultTimeout(10000);
    await openDoc(page);
    await openCat(page, 'redact');
    const demo = page.locator('[data-demo="redact"]');
    await demo.waitFor();
    await page.waitForFunction(() => document.querySelector('[data-demo="redact"]')?.getAttribute('data-play') === 'true');
    const anim = () => page.locator('.demo-redact-bar').evaluate((el) => { const cs = getComputedStyle(el); return { name: cs.animationName, state: cs.animationPlayState }; });
    await page.mouse.move(700, 400); // not hovering the guide
    const a = await anim();
    assert(a.name === 'cpdf-demo-sweep' && a.state === 'running', `redact guide animates (${a.name}, ${a.state})`);
    if (SHOTS) for (const t of [300, 1300, 2600]) { await page.waitForTimeout(t === 300 ? 300 : 1000); await demo.screenshot({ path: join(SHOTS, `demo-redact-frame-${t}.png`) }); }
    await demo.hover();
    assert((await anim()).state === 'paused', 'hovering the guide pauses it');
    await demo.focus();
    await page.mouse.move(5, 5);
    assert((await anim()).state === 'paused', 'focusing the guide pauses it');
    // Other demos: capture frames for the record.
    if (SHOTS) {
      for (const [cat, row, name] of [['forms', null, 'form'], ['sign', null, 'sign'], ['edit', /^Edit text/, 'edit-text'], ['organize', null, 'organize']]) {
        const p2 = await ctx.newPage();
        await openDoc(p2);
        const pnl = await openCat(p2, cat);
        if (row) await pnl.locator('.cpdf__tp-row', { hasText: row }).click();
        if (cat === 'organize') await p2.keyboard.press('Escape');
        await p2.mouse.move(700, 400); // hovering a guide pauses it
        const d = p2.locator(`[data-demo="${name}"]`);
        if (await d.count()) for (const t of [400, 1800, 3400]) { await p2.waitForTimeout(t === 400 ? 400 : 1400); await d.screenshot({ path: join(SHOTS, `demo-${name}-frame-${t}.png`) }); }
        await p2.close();
      }
    }
    await ctx.close();

    const rctx = await browser.newContext({ viewport: { width: 1280, height: 720 }, reducedMotion: 'reduce' });
    const rp = await rctx.newPage();
    rp.setDefaultTimeout(10000);
    await openDoc(rp);
    await openCat(rp, 'redact');
    await rp.locator('[data-demo="redact"]').waitFor();
    const names = await rp.evaluate(() => [...document.querySelectorAll('.cpdf-demo *, .cpdf__guide-hint, .cpdf__toolpanel')].map((e) => getComputedStyle(e).animationName).filter((n) => n !== 'none'));
    assert(names.length === 0, `prefers-reduced-motion: no guide/panel animation runs (${names.join(',') || 'none'})`);
    const still = await rp.locator('.demo-redact-bar').evaluate((el) => getComputedStyle(el).transform);
    assert(still === 'none', 'reduced motion shows the final frame (bar fully drawn)');
    await rctx.close();
  }

  // ── 5. First-use hint goes away after first success (remembered) ─────────
  {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    const page = await ctx.newPage();
    page.setDefaultTimeout(10000);
    await openDoc(page);
    await openCat(page, 'ocr');
    assert(await page.getByTestId('guide-hint-ocr').count() === 1, 'a tool shows its first-use hint');
    await page.getByTestId('guide-hint-ocr').getByRole('button', { name: 'Hide this tip' }).click();
    assert(await page.getByTestId('guide-hint-ocr').count() === 0, '"Got it" hides the tip');
    await page.reload();
    await page.locator('.cpdf__page').first().waitFor({ timeout: 30000 });
    await openCat(page, 'ocr');
    assert(await page.getByTestId('guide-hint-ocr').count() === 0, 'the hidden tip stays hidden after reload');
    await ctx.close();
  }
} finally {
  await browser.close();
  server.close();
}
console.log(failed ? '\nverify-guidance-fold: FAILED' : '\nverify-guidance-fold: all checks passed');
process.exit(failed ? 1 : 0);
