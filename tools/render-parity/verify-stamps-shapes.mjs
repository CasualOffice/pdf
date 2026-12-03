// E2E: Comment tools — stamps, more shapes, the ink eraser and measuring.
//
// Places two stamps (a vector standard stamp + a custom stamp made from an SVG
// image, which is remembered per user), draws a line / polygon / cloud /
// callout, draws an ink stroke and erases its middle (the stroke must SPLIT in
// two, not vanish), measures a distance at a 1 in = 10 ft scale, then downloads
// and checks the saved PDF with PyMuPDF: annotation types, rects, contents,
// intents, the cloudy border, and the measurement value.
//
// Usage: node tools/render-parity/verify-stamps-shapes.mjs  (after `pnpm build:web`)
import { createServer } from 'node:http';
import { readFile, writeFile, mkdtemp } from 'node:fs/promises';
import { join, normalize, extname, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { chromium } from 'playwright-core';
import { toolPanel } from './ui-helpers.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../apps/web/dist');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.pdf': 'application/pdf', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.ttf': 'font/ttf', '.woff2': 'font/woff2' };
const server = createServer(async (req, res) => {
  try {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p.startsWith('/fx/')) { res.setHeader('Content-Type', 'application/pdf'); return res.end(await readFile(join(here, 'fixtures', p.slice(4).replace(/[/\\]/g, '')))); }
    if (p.endsWith('/')) p += 'index.html';
    const fp = join(root, normalize(p).replace(/^(\.\.[/\\])+/, ''));
    res.setHeader('Content-Type', MIME[extname(fp)] || 'application/octet-stream');
    res.end(await readFile(fp));
  } catch { res.statusCode = 404; res.end(); }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;

const SHOTS = process.env.SHOTS_DIR || null;
const mac = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const browser = await chromium.launch({ ...(existsSync(mac) ? { executablePath: mac } : {}), headless: true });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 }, acceptDownloads: true });
const page = await ctx.newPage();
page.setDefaultTimeout(10000);
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));

let failed = false;
const assert = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'}: ${m}`); if (!c) failed = true; };
const shot = async (name) => { if (SHOTS) await page.screenshot({ path: join(SHOTS, `stamps-${name}.png`) }); };

const tmp = await mkdtemp(join(tmpdir(), 'cpdf-stamps-'));
const svgPath = join(tmp, 'Paid.svg');
await writeFile(svgPath, '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="80" viewBox="0 0 200 80"><rect x="4" y="4" width="192" height="72" rx="12" fill="none" stroke="#0a7" stroke-width="6"/><text x="100" y="52" font-family="Arial" font-weight="bold" font-size="34" text-anchor="middle" fill="#0a7">PAID</text></svg>');

try {
  await page.goto(`http://127.0.0.1:${port}/?src=/fx/multi.pdf`, { waitUntil: 'networkidle', timeout: 30000 });
  await page.locator('.cpdf__viewport img').first().waitFor({ state: 'visible', timeout: 30000 });
  await page.getByRole('radio', { name: 'Edit mode' }).click();
  await page.waitForTimeout(400);
  const pg = page.locator('.cpdf__page[data-page-index="0"]');
  await pg.scrollIntoViewIfNeeded();
  // Page-relative screen point (fractions of the first page). Re-measured each
  // time: a tool's hint bar docks above the pages and shifts them down.
  const at = async (fx, fy) => { const b = await pg.boundingBox(); return [b.x + b.width * fx, b.y + b.height * fy]; };
  const panelTool = async (name) => {
    const panel = await toolPanel(page, 'comment');
    await panel.locator('.cpdf__tp-row', { hasText: new RegExp(`^${name}`) }).first().click();
  };

  // ── 1. Stamps ──────────────────────────────────────────────────────────
  const panel = await toolPanel(page, 'comment');
  assert(await panel.locator('#cpdf-stamps .cpdf__stamp').count() >= 12, 'Comment panel lists standard + dynamic stamps');
  await shot('panel');
  await panel.getByRole('button', { name: 'Approved stamp', exact: true }).click();
  await page.locator('.cpdf__placebanner', { hasText: 'Approved' }).waitFor();
  await page.mouse.click(...await at(0.3, 0.12));
  await page.waitForTimeout(900);
  assert(!(await page.locator('.cpdf__placebanner', { hasText: 'Approved' }).count()), 'Approved stamp placed (banner cleared)');
  // The placed stamp is selected → resize/rotate handles are on screen.
  assert(await page.locator('[data-testid="objbar"]').count() > 0, 'placed stamp is selected (object bar shown)');
  await page.keyboard.press('Escape');

  // Custom stamp from an SVG → rasterised, saved per user, placed.
  await page.locator('[data-testid="custom-stamp-input"]').setInputFiles(svgPath);
  await page.locator('.cpdf__placebanner', { hasText: 'Paid' }).waitFor();
  await page.mouse.click(...await at(0.72, 0.12));
  await page.waitForTimeout(900);
  await page.keyboard.press('Escape');
  const saved = await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('casualpdf.customStamps')).map((k) => JSON.parse(localStorage.getItem(k)).length));
  assert(saved.length === 1 && saved[0] === 1, 'custom stamp saved to localStorage for this user');
  assert(await panel.getByRole('button', { name: 'Paid stamp' }).count() === 1, 'custom stamp listed in the panel');
  await shot('placed');

  // ── 2. Shapes ──────────────────────────────────────────────────────────
  const drag = async (pa, pb) => {
    const a = await pa;
    const b = await pb;
    await page.mouse.move(...a); await page.mouse.down();
    await page.mouse.move(...b, { steps: 8 }); await page.mouse.up();
    await page.waitForTimeout(500);
  };
  await panelTool('Line');
  await drag(at(0.1, 0.3), at(0.4, 0.34));
  await page.keyboard.press('Escape');

  const clickPts = async (ptsP) => {
    const pts = [];
    for (const p of ptsP) pts.push(await p);
    for (const p of pts) { await page.mouse.click(...p); await page.waitForTimeout(120); }
    const last = pts[pts.length - 1];
    await page.mouse.dblclick(last[0], last[1]);
    await page.waitForTimeout(600);
  };
  await panelTool('Polygon');
  assert(await page.locator('[data-testid="tool-hint"]').count() === 1, 'vertex tools show a how-to-finish hint');
  await clickPts([at(0.55, 0.3), at(0.7, 0.3), at(0.65, 0.42)]);
  await page.keyboard.press('Escape');
  await panelTool('Cloud');
  await clickPts([at(0.1, 0.45), at(0.35, 0.45), at(0.35, 0.58), at(0.1, 0.58)]);
  await page.keyboard.press('Escape');

  // Callout: tip → bend → text box.
  await panelTool('Callout');
  await page.mouse.click(...await at(0.6, 0.55)); await page.waitForTimeout(150);
  await page.mouse.click(...await at(0.7, 0.5)); await page.waitForTimeout(150);
  await page.mouse.click(...await at(0.78, 0.5)); await page.waitForTimeout(500);
  await page.keyboard.type('Check this');
  await page.waitForTimeout(200);
  await page.mouse.click(...await at(0.5, 0.95));
  await page.keyboard.press('Escape');
  await shot('shapes');

  // ── 3. Ink + eraser (partial: the stroke splits in two) ────────────────
  await panelTool('Pen');
  await drag(at(0.1, 0.68), at(0.5, 0.68));
  await page.waitForTimeout(1200); // ink commit delay
  await page.keyboard.press('Escape');
  await panelTool('Eraser');
  await drag(at(0.3, 0.64), at(0.3, 0.72));
  await page.waitForTimeout(600);
  await page.keyboard.press('Escape');

  // ── 4. Measure a distance at 1 in = 10 ft ──────────────────────────────
  await panelTool('Distance');
  const scale = page.locator('.cpdf__scale');
  await scale.getByLabel('Real-world length').fill('10');
  await scale.getByLabel('Real-world unit').selectOption('ft');
  await drag(at(0.1, 0.8), at(0.5, 0.8));
  await page.waitForTimeout(800);
  await page.keyboard.press('Escape');
  await shot('measure');

  // ── Download + verify with PyMuPDF ─────────────────────────────────────
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: /^Download/ }).first().click()]);
  const out = join(tmp, 'out.pdf');
  await dl.saveAs(out);
  const py = `
import fitz, json, sys
d = fitz.open(sys.argv[1])
res = []
for a in d[0].annots():
    info = a.info
    x = d.xref_get_key(a.xref, "IT")[1]
    be = d.xref_get_key(a.xref, "BE")[1]
    ink = a.vertices if a.type[1] == 'Ink' else None
    res.append({"type": a.type[1], "rect": list(a.rect), "contents": info.get("content", ""), "subject": info.get("subject", ""), "it": x, "be": be, "strokes": len(ink) if ink else 0, "w": a.rect.width, "h": a.rect.height})
print(json.dumps(res))
`;
  const list = JSON.parse(execFileSync('python3', ['-c', py, out]).toString());
  // What another reader shows: render the saved page with MuPDF (appearance streams).
  if (SHOTS) execFileSync('python3', ['-c', 'import fitz,sys\nd=fitz.open(sys.argv[1])\nd[0].get_pixmap(dpi=110).save(sys.argv[2])', out, join(SHOTS, 'stamps-saved-mupdf.png')]);
  const of = (t) => list.filter((a) => a.type === t);
  console.log(list.map((a) => `${a.type}${a.it !== 'null' ? `/${a.it}` : ''} ${JSON.stringify(a.contents)}`).join(' · '));
  const stamps = of('Stamp');
  assert(stamps.length === 2, `2 stamps in the saved PDF (got ${stamps.length})`);
  assert(stamps.some((s) => s.contents === 'APPROVED' && s.subject === 'Approved' && s.w > 60 && s.h > 20), 'Approved stamp: /Contents + /Subj + a real size');
  assert(stamps.some((s) => s.contents === 'Paid'), 'custom stamp saved with its name');
  assert(of('Line').some((l) => l.it === 'null' || !/Dimension/.test(l.it)), 'Line annotation saved');
  const polys = of('Polygon');
  assert(polys.length === 2, `polygon + cloud saved (got ${polys.length})`);
  assert(polys.some((p) => /\/S\s*\/C/.test(p.be)), 'cloud polygon carries a cloudy border effect (/BE /S /C)');
  assert(of('FreeText').some((f) => /Check this/.test(f.contents)) , 'callout text saved');
  assert(list.some((f) => f.type === 'FreeText' && /Callout/.test(f.it)), 'callout saved with the FreeTextCallout intent');
  const inks = of('Ink');
  assert(inks.length === 1 && inks[0].strokes === 2, `erased ink split into 2 strokes (got ${inks.map((i) => i.strokes)})`);
  const meas = list.find((a) => a.type === 'Line' && /LineDimension/.test(a.it));
  // 40% of the page width (612pt) = 244.8pt = 3.4in → 34 ft at 1 in = 10 ft.
  const val = meas ? parseFloat(meas.contents) : NaN;
  assert(!!meas && /ft$/.test(meas.contents) && Math.abs(val - 34) < 1.5, `distance measured ≈34 ft (got ${meas?.contents})`);
  assert(of('FreeText').some((f) => meas && f.contents === meas.contents), 'measurement label rendered on the page (FreeText)');
  assert(!errors.length, `no page errors (${errors.join(' | ')})`);
} catch (e) {
  console.error(e);
  failed = true;
} finally {
  await browser.close();
  server.close();
}
console.log(failed ? 'verify-stamps-shapes: FAILED' : 'verify-stamps-shapes: OK');
process.exit(failed ? 1 : 0);
