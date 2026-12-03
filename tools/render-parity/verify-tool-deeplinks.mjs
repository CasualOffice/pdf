// E2E: website tool-page deep links. Every SEO landing page on the marketing
// site (apps/site, one page per tool) has a CTA `…/app/?tool=<id>`; this proves
// each one opens the editor IN that tool:
//   1. collects every CTA from the BUILT site (apps/site/dist/**/index.html,
//      `a[data-deeplink]`) — a tool page whose id has no expectation here fails;
//   2. for each id opens `/?tool=<id>` (with a fixture `?src=` when the tool needs
//      a document) and waits for that tool's own UI (hub dialog, signature
//      dialog, redaction banner, OCR progress, form-authoring panel…);
//   3. checks the no-document path: the welcome screen names the tool, and the
//      PDF the user then opens starts in it (Split, Sign); `?tool=merge` combines
//      the PDFs picked; `?tool=` is dropped from the URL once used.
//
// Usage: pnpm build:web && pnpm build:site && node tools/render-parity/verify-tool-deeplinks.mjs
import { createServer } from 'node:http';
import { readFile, readdir, stat } from 'node:fs/promises';
import { join, normalize, extname, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { PDFDocument } from 'pdf-lib';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../apps/web/dist');
const siteDist = resolve(here, '../../apps/site/dist');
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
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

let failed = false;
const assert = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'}: ${m}`); if (!c) failed = true; };

// ── 1. The site's CTAs ──────────────────────────────────────────────────────
async function htmlFiles(dir) {
  const out = [];
  for (const e of await readdir(dir)) {
    const p = join(dir, e);
    if ((await stat(p)).isDirectory()) out.push(...(await htmlFiles(p)));
    else if (e === 'index.html') out.push(p);
  }
  return out;
}
let pages;
try { pages = await htmlFiles(siteDist); } catch { console.error(`FAIL: no built site at ${siteDist} — run \`pnpm build:site\` first`); process.exit(1); }
const ctas = new Map(); // id → first page that links it
for (const f of pages) {
  const html = await readFile(f, 'utf8');
  for (const m of html.matchAll(/<a\b[^>]*\bdata-deeplink="([^"]+)"[^>]*>/g)) {
    const href = /href="([^"]+)"/.exec(m[0])?.[1] ?? '';
    const id = new URL(href.replace(/&amp;/g, '&')).searchParams.get('tool');
    assert(id === m[1], `${f.slice(siteDist.length)}: CTA href carries ?tool=${m[1]} (${href})`);
    if (!ctas.has(m[1])) ctas.set(m[1], f.slice(siteDist.length));
  }
}
assert(ctas.size >= 20, `the site links ${ctas.size} distinct tool deep links (≥ 20)`);

// ── 2. Each deep link opens its tool ────────────────────────────────────────
const dialog = (name) => (p) => p.getByRole('dialog', { name }).waitFor({ state: 'visible', timeout: 20000 });
const hub = (name, src = 'multi.pdf') => ({ src, check: dialog(name) });
const EXPECT = {
  // Tools hub
  split: hub('Split PDF'),
  'remove-blank': hub('Remove blank pages'),
  'alternate-mix': hub('Alternate & mix'),
  'n-up': hub('Pages per sheet (N-up)'),
  booklet: hub('Make a booklet'),
  resize: hub('Resize pages'),
  'pdf-to-images': hub('PDF to images'),
  'images-to-pdf': hub('Images to PDF', null),
  'scan-to-pdf': hub('Scan to PDF', null),
  rotate: hub('Rotate pages'),
  crop: hub('Crop pages'),
  'page-numbers': hub('Page numbers'),
  attachments: hub('Attachments'),
  flatten: hub('Flatten'),
  properties: hub('Properties & clean-up'),
  compress: hub('Compress PDF'),
  compare: hub('Compare'),
  protect: hub('Protect with password'),
  unlock: hub('Unlock PDF', null),
  batch: hub('Batch process', null),
  'office-to-pdf': hub('Word/Excel/PowerPoint to PDF', null),
  'pdf-to-office': hub('PDF to Word/Excel/PowerPoint'),
  'pdf-to-pdfa': hub('Convert to PDF/A'),
  'validate-pdf': hub('Validate PDF/A / accessibility'),
  // Tools that read the document as soon as they open: they must get it (not "No document is open").
  'extract-tables': {
    src: 'multi.pdf',
    check: async (p) => {
      await dialog('Extract tables')(p);
      await p.waitForFunction(() => { const b = document.querySelector('[data-testid=xtables-start]'); return b && !b.disabled; }, null, { timeout: 20000 });
    },
  },
  'scan-to-editable': {
    src: 'scanned.pdf',
    check: async (p) => {
      await dialog('Convert scan to editable PDF')(p);
      await p.waitForFunction(() => { const d = document.querySelector('[role=dialog]')?.textContent ?? ''; return d.includes('Recreate as digital document') && !d.includes('No document is open'); }, null, { timeout: 20000 });
    },
  },
  // Alias of PDF to Office that starts on Excel (the site's /pdf-to-excel/ page).
  'pdf-to-excel': {
    src: 'multi.pdf',
    check: async (p) => {
      await dialog('PDF to Word/Excel/PowerPoint')(p);
      await p.waitForFunction(() => [...document.querySelectorAll('[role=dialog] input[type=radio]')].some((r) => r.checked && /Excel/.test(r.closest('label')?.textContent ?? '')), null, { timeout: 10000 });
    },
  },
  // Editor tools
  sign: { src: 'multi.pdf', check: dialog('Add a signature') },
  organize: { src: 'multi.pdf', check: dialog('Organize pages') },
  watermark: { src: 'multi.pdf', check: dialog('Watermark & numbering') },
  redact: { src: 'multi.pdf', check: (p) => p.locator('.cpdf__placebanner--redact').waitFor({ timeout: 20000 }) },
  'edit-text': { src: 'multi.pdf', check: (p) => p.locator('.cpdf__placebanner:not(.cpdf__placebanner--redact)').waitFor({ timeout: 20000 }) },
  annotate: {
    src: 'multi.pdf',
    check: async (p) => {
      await p.locator('aside.cpdf__panel[aria-label="Comments"]').waitFor({ timeout: 20000 });
      // …and Highlight is the armed tool.
      await p.locator('[aria-pressed="true"]', { hasText: /Highlight/ }).first().waitFor({ timeout: 5000 }).catch(async () => {
        const pressed = await p.locator('[aria-pressed="true"]').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label') || e.textContent));
        if (!pressed.some((t) => /highlight/i.test(t || ''))) throw new Error(`Highlight not armed (pressed: ${pressed.join(', ')})`);
      });
    },
  },
  ocr: {
    src: 'scanned.pdf',
    // The model download is held (route never answers): recognition has STARTED.
    check: (p) => p.locator('.cpdf__ocrbar[data-phase="running"]').waitFor({ timeout: 20000 }),
  },
  'prepare-form': { src: 'flat-form.pdf', check: (p) => p.locator('#cpdf-tools-panel[data-cat="forms"]').waitFor({ timeout: 20000 }) },
  'fill-form': { src: 'form.pdf', check: (p) => p.locator('[data-testid="fill-form-hint"]').waitFor({ timeout: 20000 }) },
  merge: { src: null, check: (p) => p.locator('[data-testid="deeplink-prompt"]', { hasText: 'Merge PDFs' }).waitFor({ timeout: 20000 }) },
};

const browser = await chromium.launch({ headless: true });
const errors = [];
async function fresh() {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
  // OCR model download: hold it (never answered) so the test needs no network.
  await ctx.route(/huggingface\.co|hf\.co/, () => {});
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(String(e)));
  return { ctx, page };
}

try {
  for (const [id, from] of ctas) {
    const exp = EXPECT[id];
    if (!exp) { assert(false, `${from}: deep link ?tool=${id} has no expectation in verify-tool-deeplinks.mjs`); continue; }
    const { ctx, page } = await fresh();
    try {
      const q = new URLSearchParams({ tool: id });
      if (exp.src) q.set('src', `/fixtures/${exp.src}`);
      await page.goto(`${base}/?${q}`, { waitUntil: 'domcontentloaded', timeout: 30000 });
      await exp.check(page);
      assert(true, `?tool=${id} opens its tool (${from})`);
      if (exp.src || id !== 'merge') {
        await page.waitForFunction(() => !new URL(location.href).searchParams.has('tool'), null, { timeout: 5000 }).then(
          () => assert(true, `?tool=${id} is dropped from the URL once used`),
          () => assert(false, `?tool=${id} is dropped from the URL once used (${page.url()})`),
        );
      }
    } catch (e) {
      assert(false, `?tool=${id} opens its tool (${from}) — ${String(e).split('\n')[0]}`);
      await page.screenshot({ path: join(here, `out-deeplink-${id}.png`) }).catch(() => {});
    } finally {
      await ctx.close();
    }
  }

  // ── 3. No document yet: the welcome screen says what the link is for ─────
  for (const [id, name] of [['split', 'Split PDF'], ['sign', 'Add a signature'], ['extract-tables', 'Extract tables'], ['scan-to-editable', 'Convert scan to editable PDF']]) {
    const { ctx, page } = await fresh();
    try {
      await page.goto(`${base}/?tool=${id}`, { waitUntil: 'domcontentloaded', timeout: 30000 });
      const prompt = page.locator('[data-testid="deeplink-prompt"]');
      await prompt.waitFor({ timeout: 15000 });
      await page.waitForTimeout(500);
      assert((await page.getByRole('dialog').count()) === 0, `?tool=${id} without a PDF: no tool opens before a document is chosen`);
      assert(/open a PDF to start/.test(await prompt.textContent()), `?tool=${id} without a PDF: the welcome screen asks for one (“${(await prompt.textContent()).trim()}”)`);
      await page.getByTestId('open-file-input').setInputFiles(join(here, 'fixtures/multi.pdf'));
      await dialog(name)(page);
      assert(true, `?tool=${id}: the PDF opened next starts in the tool`);
    } catch (e) {
      assert(false, `?tool=${id} welcome flow — ${String(e).split('\n')[0]}`);
    } finally {
      await ctx.close();
    }
  }

  // Merge: pick two PDFs → one document with every page.
  {
    const { ctx, page } = await fresh();
    try {
      await page.goto(`${base}/?tool=merge`, { waitUntil: 'domcontentloaded', timeout: 30000 });
      await page.getByRole('button', { name: 'Choose PDFs to merge' }).waitFor({ timeout: 15000 });
      const files = ['multi.pdf', 'sample.pdf'].map((f) => join(here, 'fixtures', f));
      let expected = 0;
      for (const f of files) expected += (await PDFDocument.load(await readFile(f))).getPageCount();
      await page.getByTestId('merge-files-input').setInputFiles(files);
      const done = page.getByTestId('merge-done');
      await done.waitFor({ timeout: 20000 });
      const text = await done.textContent();
      assert(new RegExp(`Merged 2 PDFs into one ${expected}-page document`).test(text), `?tool=merge combines the picked PDFs (“${text}”)`);
      await page.locator('.cpdf__viewport img').first().waitFor({ timeout: 30000 });
      assert(true, 'the merged document opens in the editor');
    } catch (e) {
      assert(false, `?tool=merge flow — ${String(e).split('\n')[0]}`);
    } finally {
      await ctx.close();
    }
  }

  // An unknown id is ignored (normal welcome screen, no prompt, no error).
  {
    const { ctx, page } = await fresh();
    await page.goto(`${base}/?tool=nope`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.locator('.welcome').waitFor({ timeout: 15000 });
    assert((await page.locator('[data-testid="deeplink-prompt"]').count()) === 0, 'an unknown ?tool= is ignored');
    await ctx.close();
  }
  assert(errors.length === 0, `no page errors${errors.length ? `: ${errors.slice(0, 3).join(' | ')}` : ''}`);
} finally {
  await browser.close();
  server.close();
}
console.log(failed ? '\nDEEP LINKS: FAIL' : '\nDEEP LINKS: PASS');
process.exit(failed ? 1 : 0);
