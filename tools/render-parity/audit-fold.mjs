// Audit helper: opens every tool panel / dialog / flow at several viewport
// sizes and lists each PRIMARY action, key option or status that is outside the
// viewport or its scroll container on open ("hidden until you scroll"), plus
// whether the surface tells the user what to do next.
//
// Usage: AUDIT_OUT=<dir> node tools/render-parity/audit-fold.mjs
// Writes <dir>/audit.json, <dir>/audit.md and a screenshot per flow × size.
import { createServer } from 'node:http';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join, normalize, extname, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { toolPanel } from './ui-helpers.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../apps/web/dist');
const port = Number(process.env.AUDIT_PORT || 8461);
const out = process.env.AUDIT_OUT || join(here, 'audit-out');
await mkdir(out, { recursive: true });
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

export const SIZES = (process.env.AUDIT_SIZES || '1440x900,1366x768,1280x720,390x844').split(',').map((s) => { const [w, h] = s.split('x').map(Number); return { w, h }; });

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
  await hub.getByRole('button', { name: new RegExp(`^${name}`) }).first().click();
};
/** Open the tools panel on a category — desktop tab or the phone ⋯ menu. */
export async function openCat(page, cat) {
  const tab = page.locator('.cpdf__tab[data-tab="all"]');
  if (!(await page.locator('#cpdf-tools-panel').count()) && !(await tab.isVisible().catch(() => false))) {
    await page.getByRole('button', { name: 'More tools and panels' }).click();
    await page.locator('[role^=menuitem]', { hasText: /^All tools$/ }).first().click();
    await page.locator('#cpdf-tools-panel').waitFor();
  }
  return toolPanel(page, cat);
}
const panelRow = async (page, cat, row) => {
  const panel = await openCat(page, cat);
  if (row) await panel.locator('.cpdf__tp-row', { hasText: row }).first().click();
};

const HUB = ['Split PDF', 'Remove blank pages', 'Alternate & mix', 'Pages per sheet', 'Make a booklet', 'Resize pages', 'PDF to images', 'Images to PDF', 'Scan to PDF', 'Rotate pages', 'Crop pages', 'Page numbers', 'Attachments', 'Flatten', 'Properties & clean-up', 'Compress PDF', 'Compare', 'Protect with password', 'Unlock PDF'];

export const FLOWS = [
  { id: 'all-tools', open: (p) => openCat(p, 'all') },
  { id: 'edit-panel', open: (p) => panelRow(p, 'edit') },
  { id: 'edit-text', open: (p) => panelRow(p, 'edit', /^Edit text/) },
  { id: 'edit-images', open: (p) => panelRow(p, 'edit', /^Edit images/) },
  { id: 'comment-panel', open: (p) => panelRow(p, 'comment'), key: ['#cpdf-stamps'] },
  { id: 'measure', open: (p) => panelRow(p, 'comment', /^Distance|^Measure distance|Distance/), key: ['.cpdf__scale'] },
  { id: 'fill-sign', open: (p) => panelRow(p, 'sign') },
  { id: 'add-signature', open: async (p) => panelRow(p, 'sign', 'Add my signature') },
  { id: 'certify', open: (p) => palette(p, 'Certify with digital ID') },
  { id: 'request-signatures', open: (p) => panelRow(p, 'sign', 'Request e-signatures') },
  { id: 'prepare-form', open: (p) => panelRow(p, 'forms'), key: ['[data-testid="form-save"]'] },
  { id: 'prepare-form-field', open: async (p) => {
    await panelRow(p, 'forms', 'Text field');
    const b = await p.locator('.cpdf__page').first().boundingBox();
    await p.mouse.click(b.x + b.width * 0.5, b.y + b.height * 0.4);
  }, key: ['[data-testid="form-save"]'] },
  { id: 'redact-marked', open: async (p) => {
    await panelRow(p, 'redact');
    const b = await p.locator('.cpdf__page').first().boundingBox();
    await p.mouse.move(b.x + b.width * 0.2, b.y + b.height * 0.2);
    await p.mouse.down(); await p.mouse.move(b.x + b.width * 0.6, b.y + b.height * 0.3, { steps: 6 }); await p.mouse.up();
  } },
  { id: 'organize', open: (p) => panelRow(p, 'organize') },
  { id: 'redact', open: (p) => panelRow(p, 'redact'), key: ['.cpdf__tp-row:has-text("Apply")'] },
  { id: 'ocr', open: (p) => panelRow(p, 'ocr') },
  { id: 'protect', open: (p) => panelRow(p, 'protect') },
  { id: 'convert', open: (p) => panelRow(p, 'convert') },
  { id: 'restrict', open: (p) => palette(p, 'Restrict permissions') },
  { id: 'watermark', open: (p) => palette(p, 'Watermark & numbering') },
  { id: 'print', open: (p) => palette(p, 'Print') },
  { id: 'find', open: async (p) => { await p.keyboard.press('Control+f'); } },
  { id: 'bookmarks', open: (p) => palette(p, 'Bookmarks') },
  { id: 'link', open: (p) => panelRow(p, 'edit', 'Add or edit link') },
  { id: 'read-aloud', open: (p) => palette(p, 'Read aloud') },
  { id: 'tools-hub', open: (p) => palette(p, 'Open the tools hub') },
  ...HUB.map((n) => ({ id: `hub-${n.toLowerCase().replace(/[^a-z]+/g, '-')}`, hub: n, open: (p) => hubTool(p, n) })),
];

/** In-page probe: list primary actions / statuses and whether each is visible
 *  without scrolling (inside the viewport AND every scroll container). */
export function probe(extraKeys) {
  const vw = innerWidth, vh = innerHeight;
  const surface = [...document.querySelectorAll('[role="dialog"][aria-modal="true"], .cpdf__toolpanel, .cpdf__panel, .cpdf__organize, .cpdf__findbar, .cpdf__readaloud, [data-testid="read-aloud"]')].filter((e) => e.getClientRects().length).pop() || document.body;
  const sel = ['.signdlg__btn--primary', '.cpdf__btn--primary', '.tool-actions button', '.signdlg__actions button', '.cpdf__tp-foot button', '[data-testid="form-save"]', 'button[type="submit"]', ...(extraKeys || [])];
  const seen = new Set();
  const items = [];
  for (const s of sel) {
    let list = [];
    try { list = [...surface.querySelectorAll(s)]; } catch { /* :has-text isn't CSS */ }
    for (const el of list) {
      if (seen.has(el) || !el.getClientRects().length) continue;
      seen.add(el);
      const r = el.getBoundingClientRect();
      let hidden = r.bottom > vh + 1 || r.top < -1 || r.right > vw + 1 || r.left < -1 ? 'outside viewport' : '';
      for (let a = el.parentElement; a && !hidden; a = a.parentElement) {
        const cs = getComputedStyle(a);
        if (/(auto|scroll|hidden)/.test(cs.overflowY + cs.overflowX)) {
          const ar = a.getBoundingClientRect();
          if (r.bottom > ar.bottom + 1 || r.top < ar.top - 1) hidden = `below fold of .${(a.className || a.tagName).toString().split(' ')[0]}`;
        }
      }
      if (!hidden) {
        const cx = Math.min(vw - 1, Math.max(0, r.left + r.width / 2)), cy = Math.min(vh - 1, Math.max(0, r.top + r.height / 2));
        const hit = document.elementFromPoint(cx, cy);
        if (hit && !el.contains(hit) && !hit.contains(el)) hidden = `covered by .${(hit.className || hit.tagName).toString().split(' ')[0]}`;
      }
      items.push({ label: (el.getAttribute('aria-label') || el.textContent || s).trim().slice(0, 40), hidden });
    }
  }
  const text = (surface.innerText || '').toLowerCase();
  const guided = !!surface.querySelector('[data-guide], .cpdf__guide, .guide') || /\b(click|drag|choose|pick|select|tap|drop|type)\b/.test(text);
  const scroll = (() => { const b = surface.querySelector('.cpdf__tp-body, .tools-hub__panel, .tools-hub__body') || surface; return b.scrollHeight > b.clientHeight + 2; })();
  return { surface: (surface.className || surface.tagName).toString().split(' ')[0], items, guided, scrolls: scroll };
}

async function run() {
  const browser = await chromium.launch({ headless: true });
  const rows = [];
  const only = process.env.AUDIT_ONLY ? new RegExp(process.env.AUDIT_ONLY) : null;
  for (const size of SIZES) {
    const phone = size.w < 640;
    const ctx = await browser.newContext({ viewport: { width: size.w, height: size.h }, hasTouch: phone, isMobile: phone, deviceScaleFactor: 1 });
    for (const f of FLOWS) {
      if (only && !only.test(f.id)) continue;
      const page = await ctx.newPage();
      page.setDefaultTimeout(6000);
      let row = { flow: f.id, size: `${size.w}x${size.h}` };
      try {
        await page.goto(`http://127.0.0.1:${port}/?src=/fixtures/multi.pdf`);
        await page.waitForSelector('.cpdf__page', { timeout: 30000 });
        await page.waitForTimeout(700);
        await f.open(page);
        await page.waitForTimeout(700);
        const r = await page.evaluate(probe, f.key);
        row = { ...row, ...r };
        await page.screenshot({ path: join(out, `${f.id}-${size.w}x${size.h}.png`) });
      } catch (e) { row.error = String(e.message || e).split('\n')[0].slice(0, 120); }
      rows.push(row);
      console.log(JSON.stringify(row));
      await page.close();
    }
    await ctx.close();
  }
  await browser.close();
  await writeFile(join(out, 'audit.json'), JSON.stringify(rows, null, 2));
  const md = ['| Flow | Size | Surface | Hidden on open | Scrolls | Says what to do |', '|---|---|---|---|---|---|'];
  for (const r of rows) {
    const hid = r.error ? `ERROR ${r.error}` : (r.items || []).filter((i) => i.hidden).map((i) => `${i.label} (${i.hidden})`).join('; ') || '—';
    md.push(`| ${r.flow} | ${r.size} | ${r.surface ?? ''} | ${hid} | ${r.scrolls ? 'yes' : ''} | ${r.guided ? 'yes' : 'NO'} |`);
  }
  await writeFile(join(out, 'audit.md'), md.join('\n') + '\n');
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try { await run(); } finally { server.close(); }
}
