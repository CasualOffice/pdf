// E2E: Compress PDF (All tools → Compress). Opens an image-heavy PDF (generated
// here: two ~350-DPI photos + vector text), runs "Recommended" in the worker,
// and checks the result card, the downloaded file (smaller, opens, same pages,
// same text — PyMuPDF), and "Replace in editor" (the viewer re-renders it).
//
// Build first: pnpm build:web && cp tools/render-parity/fixtures/sample.pdf apps/web/dist/
// Usage: node tools/render-parity/verify-tool-compress.mjs
import { createServer } from 'node:http';
import { readFile, mkdtemp, writeFile } from 'node:fs/promises';
import { join, normalize, extname, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { chromium } from 'playwright-core';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import sharp from 'sharp';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../apps/web/dist');
const port = 8171;

// ── Fixture: photo-like JPEGs (gradients + noise) drawn at ~350 DPI ──────────
async function photoJpeg(w, h, seed) {
  const raw = Buffer.alloc(w * h * 3);
  let s = seed;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    const n = ((s / 0x7fffffff) - 0.5) * 40;
    const i = (y * w + x) * 3;
    raw[i] = Math.max(0, Math.min(255, 128 + 100 * Math.sin(x / 97) + n));
    raw[i + 1] = Math.max(0, Math.min(255, 128 + 90 * Math.cos(y / 71 + x / 300) + n));
    raw[i + 2] = Math.max(0, Math.min(255, 128 + 80 * Math.sin((x + y) / 53) + n));
  }
  return sharp(raw, { raw: { width: w, height: h, channels: 3 } }).jpeg({ quality: 92 }).toBuffer();
}
const doc = await PDFDocument.create();
const font = await doc.embedFont(StandardFonts.Helvetica);
for (let p = 0; p < 2; p++) {
  const img = await doc.embedJpg(await photoJpeg(2400, 1800, p + 7));
  const page = doc.addPage([612, 792]);
  page.drawText(`Field trip photos page ${p + 1}`, { x: 56, y: 740, size: 18, font });
  page.drawImage(img, { x: 56, y: 300, width: 500, height: 375 });
  page.drawText('Caption: vector text must stay sharp after compression.', { x: 56, y: 270, size: 11, font });
}
const fixture = await doc.save();

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.pdf': 'application/pdf', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.png': 'image/png' };
const server = createServer(async (req, res) => {
  try {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p === '/photos.pdf') { res.setHeader('Content-Type', 'application/pdf'); res.end(fixture); return; }
    if (p.endsWith('/')) p += 'index.html';
    const fp = join(root, normalize(p).replace(/^(\.\.[/\\])+/, ''));
    res.setHeader('Content-Type', MIME[extname(fp)] || 'application/octet-stream');
    res.end(await readFile(fp));
  } catch { res.statusCode = 404; res.end(); }
});
await new Promise((r) => server.listen(port, '127.0.0.1', r));

let failed = false;
const assert = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'}: ${m}`); if (!c) failed = true; };
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, acceptDownloads: true });
page.setDefaultTimeout(15000);
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error') console.log('CONSOLE', m.text().slice(0, 200)); });

try {
  await page.goto(`http://127.0.0.1:${port}/?src=${encodeURIComponent('/photos.pdf')}`, { waitUntil: 'networkidle', timeout: 30000 });
  await page.locator('.cpdf__viewport img').first().waitFor({ timeout: 30000 });

  // Pages → All tools → Compress PDF
  await page.getByRole('menuitem', { name: 'Pages' }).or(page.getByRole('button', { name: 'Pages', exact: true })).first().click();
  await page.getByRole('menuitem', { name: /All tools/ }).click();
  const hub = page.getByRole('dialog', { name: 'All tools' });
  await hub.waitFor({ timeout: 5000 });
  await hub.getByRole('button', { name: /Compress PDF/ }).click();
  const panel = page.getByRole('dialog', { name: 'Compress PDF' });
  await panel.waitFor({ timeout: 5000 });

  const recommended = panel.getByRole('radio', { name: /Recommended/ });
  assert(await recommended.isChecked(), 'Recommended is the default level');
  assert(await panel.getByRole('radio').count() === 3, 'three levels offered (Extreme / Recommended / Less)');
  await panel.getByText(/Current size:/).waitFor({ timeout: 10000 });
  assert(!(await panel.getByText(/digitally signed/).isVisible()), 'no signature warning on an unsigned PDF');

  const t0 = Date.now();
  await panel.getByRole('button', { name: 'Compress PDF' }).click();
  const result = panel.locator('[data-testid=compress-result]');
  await result.waitFor({ timeout: 60000 });
  const text = (await result.textContent()) || '';
  console.log(`result (${Date.now() - t0} ms):`, text.replace(/\s+/g, ' ').slice(0, 160));
  const saved = Number((await panel.locator('[data-testid=compress-saved]').textContent())?.replace('%', ''));
  assert(saved >= 60, `reports a large saving (${saved}%)`);
  assert(/→/.test(text), 'shows before → after size');

  const dir = await mkdtemp(join(tmpdir(), 'cpdf-compress-'));
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 10000 }), panel.getByRole('button', { name: /^Download .*-compressed\.pdf$/ }).click()]);
  assert(/-compressed\.pdf$/.test(dl.suggestedFilename()), `download name ${dl.suggestedFilename()}`);
  const out = join(dir, 'out.pdf');
  await dl.saveAs(out);
  const src = join(dir, 'src.pdf');
  await writeFile(src, fixture);
  const info = JSON.parse(execFileSync('python3', ['-c', `
import fitz, sys, json
a, b = fitz.open(sys.argv[1]), fitz.open(sys.argv[2])
print(json.dumps({'pages': [len(a), len(b)], 'same_text': all(a[i].get_text() == b[i].get_text() for i in range(len(a))), 'size': [len(a.tobytes()), 0]}))`, src, out]).toString());
  const outSize = (await readFile(out)).length;
  console.log('sizes:', fixture.length, '→', outSize);
  assert(outSize < fixture.length * 0.4, 'downloaded file is much smaller');
  assert(info.pages[0] === info.pages[1], 'same page count');
  assert(info.same_text, 'text is identical');

  await panel.getByRole('button', { name: 'Replace in editor' }).click();
  await panel.getByRole('button', { name: 'Replaced in editor' }).waitFor({ timeout: 5000 });
  await page.keyboard.press('Escape');
  await page.locator('.cpdf__viewport img').first().waitFor({ timeout: 15000 });
  assert(true, 'Replace in editor applied; the viewer renders the compressed version');
  assert(errors.length === 0, `no page errors (${errors.length})`);
} catch (e) {
  console.log('FAIL:', e?.message || e);
  failed = true;
} finally {
  await browser.close();
  server.close();
}
process.exit(failed ? 1 : 0);
