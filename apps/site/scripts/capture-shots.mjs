// Captures the product screenshots used on the marketing site from the REAL
// editor (apps/web), driven headless with Playwright. Nothing is mocked: each
// shot is the built app operating on a demo document.
//
// Prereqs (from the repo root):
//   pnpm build:web
//   cp apps/web/dist/sample.pdf apps/web/dist/rental-agreement.pdf   (the editor's sample, under a nicer name)
//   cp tools/render-parity/fixtures/scanned.pdf apps/web/dist/
//   (cd tools/render-parity && npm install)   # playwright-core + sharp
//
// Usage: node apps/site/scripts/capture-shots.mjs [shotName ...]
// Writes optimized WebP into apps/site/public/shots/.
import { createServer } from 'node:http';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join, normalize, extname, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { appMenuItem } from '../../../tools/render-parity/ui-helpers.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '../../..');
const require = createRequire(join(repo, 'tools/render-parity/package.json'));
const { chromium } = require('playwright-core');
const sharp = require('sharp');

const root = join(repo, 'apps/web/dist');
const outDir = join(repo, 'apps/site/public/shots');
const port = 8213;
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm',
  '.pdf': 'application/pdf', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.png': 'image/png',
};
const server = createServer(async (req, res) => {
  try {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p.endsWith('/')) p += 'index.html';
    const fp = join(root, normalize(p).replace(/^(\.\.[/\\])+/, ''));
    res.setHeader('Content-Type', MIME[extname(fp)] || 'application/octet-stream');
    res.end(await readFile(fp));
  } catch { res.statusCode = 404; res.end(); }
});
await new Promise((r) => server.listen(port, '127.0.0.1', r));
await mkdir(outDir, { recursive: true });

const VIEW = { width: 1440, height: 900 };
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || undefined });
const only = new Set(process.argv.slice(2));

async function open(src, { dark = false } = {}) {
  const ctx = await browser.newContext({ viewport: VIEW, deviceScaleFactor: 2, acceptDownloads: true, colorScheme: dark ? 'dark' : 'light' });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.log('pageerror', String(e).slice(0, 200)));
  await page.goto(`http://127.0.0.1:${port}/?src=${encodeURIComponent(src)}`, { waitUntil: 'networkidle', timeout: 60000 });
  await page.locator('.cpdf__viewport img').first().waitFor({ state: 'visible', timeout: 60000 });
  await page.waitForTimeout(800);
  if (dark) {
    // The OS preference (colorScheme) already opens dark; toggle only if not.
    const toDark = page.getByRole('button', { name: 'Switch to dark theme' });
    if (await toDark.count()) await toDark.click();
    await page.waitForTimeout(600);
  }
  return { ctx, page };
}

async function save(page, name, clip) {
  await page.mouse.move(2, VIEW.height - 2); // no stray hover states
  await page.waitForTimeout(400);
  const png = await page.screenshot(clip ? { clip } : {});
  const webp = await sharp(png).webp({ quality: 80, effort: 6 }).toBuffer();
  await writeFile(join(outDir, `${name}.webp`), webp);
  // 1× variant for the srcset (the page's default src).
  const small = await sharp(png).resize({ width: VIEW.width }).webp({ quality: 80, effort: 6 }).toBuffer();
  await writeFile(join(outDir, `${name}-1440.webp`), small);
  console.log(`${name}.webp  ${(webp.length / 1024).toFixed(0)} KB · ${name}-1440.webp ${(small.length / 1024).toFixed(0)} KB`);
}

/** Jump to the last page (rail → Page display → Last page). */
async function lastPage(page) {
  await page.getByRole('button', { name: 'Page display' }).click();
  await page.getByRole('menuitem', { name: /^Last page/ }).click().catch(() => {});
}

/** Drag-select text on a page between two fractional page points. */
async function selectText(page, pageEl, [x0, y0], [x1, y1]) {
  const b = await pageEl.boundingBox();
  await page.mouse.move(b.x + b.width * x0, b.y + b.height * y0);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width * x1, b.y + b.height * y1, { steps: 12 });
  await page.mouse.up();
  await page.waitForTimeout(400);
}

const shots = {
  // Hero: the editor with a highlight + an anchored comment thread.
  async editor() {
    const { ctx, page } = await open('/rental-agreement.pdf');
    await page.getByRole('radio', { name: 'Edit mode' }).click();
    await page.waitForTimeout(300);
    const pg = page.locator('.cpdf__page').first();
    // Highlight the deposit sentence.
    await selectText(page, pg, [0.1, 0.705], [0.862, 0.722]);
    await page.getByRole('button', { name: 'Highlight', exact: true }).first().click();
    await page.waitForTimeout(400);
    await page.keyboard.press('Escape');
    // A page comment with a reply.
    await page.getByRole('button', { name: 'Comments & annotations' }).click();
    await page.locator('[data-testid=comment-new-input]').fill('Can we make the deposit due 48 hours before pickup instead?');
    await page.locator('[data-testid=comment-submit]').click();
    await page.waitForTimeout(300);
    await page.locator('[data-testid=comment-reply-input]').first().fill('Fine by me. I’ll update section 2.');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(300);
    // The just-created highlight stays selected; hide its transient object bar
    // so the shot shows the document, not a floating colour picker.
    await page.addStyleTag({ content: '.cpdf__objbar{display:none!important}' });
    await save(page, 'editor');
    await ctx.close();
  },

  // Certified digital signature, then the built-in verifier's report.
  async sign() {
    const { ctx, page } = await open('/rental-agreement.pdf');
    await page.getByRole('radio', { name: 'Edit mode' }).click();
    await lastPage(page);
    await page.waitForTimeout(800);
    await appMenuItem(page, /Certify with digital ID/); // ☰ Menu ▸ … (tools/render-parity/ui-helpers.mjs)
    await page.waitForTimeout(400);
    await page.getByLabel('Your name').fill('Mara Ellison');
    const [dl] = await Promise.all([
      page.waitForEvent('download', { timeout: 30000 }),
      page.getByRole('button', { name: /Sign and download/ }).click(),
    ]);
    await dl.saveAs(join(root, 'rental-agreement-signed.pdf'));
    await ctx.close();

    const r = await open('/rental-agreement-signed.pdf');
    await lastPage(r.page);
    await r.page.waitForTimeout(800);
    await r.page.locator('.appbar__sigstatus').click();
    await r.page.waitForTimeout(1500);
    await save(r.page, 'sign');
    await r.ctx.close();
  },

  // Redaction marks over personal details, ready to apply.
  async redact() {
    const { ctx, page } = await open('/rental-agreement.pdf');
    await page.getByRole('radio', { name: 'Edit mode' }).click();
    await page.locator('.cpdf__tp-cat[data-cat="redact"]').click();
    await page.waitForTimeout(400);
    const pg = page.locator('.cpdf__page').first();
    const b = await pg.boundingBox();
    const mark = async (x0, y0, x1, y1) => {
      await page.mouse.move(b.x + b.width * x0, b.y + b.height * y0);
      await page.mouse.down();
      await page.mouse.move(b.x + b.width * x1, b.y + b.height * y1, { steps: 8 });
      await page.mouse.up();
      await page.waitForTimeout(200);
    };
    await mark(0.508, 0.298, 0.64, 0.316);  // renter address
    await mark(0.502, 0.711, 0.652, 0.727); // bank account
    await save(page, 'redact');
    await ctx.close();
  },

  // A scanned document: the editor notices and offers on-device OCR.
  async ocr() {
    const { ctx, page } = await open('/scanned.pdf');
    await page.getByRole('button', { name: 'Make searchable' }).waitFor({ timeout: 15000 });
    await save(page, 'ocr');
    await ctx.close();
  },

  // The Tools hub (Pages → All tools…): split, compress, convert, protect…
  async tools() {
    const { ctx, page } = await open('/rental-agreement.pdf');
    await page.getByRole('button', { name: /Open the tools hub/ }).click();
    await page.waitForTimeout(900);
    await save(page, 'tools');
    await ctx.close();
  },

  // The editor in its dark theme.
  async dark() {
    const { ctx, page } = await open('/rental-agreement.pdf', { dark: true });
    await save(page, 'dark');
    await ctx.close();
  },
};

for (const [name, fn] of Object.entries(shots)) {
  if (only.size && !only.has(name)) continue;
  try { await fn(); } catch (e) {
    console.log(`FAILED ${name}:`, e.message.split('\n').slice(0, 3).join(' | '));
    for (const c of browser.contexts()) for (const pg of c.pages()) await pg.screenshot({ path: join(tmpdir(), `casual-pdf-shot-fail-${name}.png`) }).catch(() => {});
  }
}
await browser.close();
server.close();
