// E2E: Convert scan → editable PDF (Tools hub "Convert scan to editable PDF").
//
// A. "Keep original look" on fixtures/photo-scan.pdf (a coloured, grainy scan
//    with a bold heading, a logo and a table rule) and fixtures/scanned.pdf:
//    the saved PDF has REAL visible text spans in our bundled faces (not the
//    invisible OCR layer), the words match the source, the heading is bold,
//    the page still looks like the original (pixel diff on text-free areas;
//    logo + rule preserved), the old ink is erased from the background image
//    (no doubled text), and Edit text can change a converted word and save.
// B. "Recreate as digital document" on fixtures/photo-doc.pdf (three phone
//    photos: perspective, one SIDEWAYS, one UPSIDE DOWN + skewed, given out of
//    order): the review shows each page turned upright and put in page order;
//    the saved PDF is a clean born-digital document — pages in order, text ≈ the
//    source, paragraphs re-flowed (hyphens joined, not one line per scan line),
//    headings bold, bullets, a two-column section, a ruled table with its cells,
//    and the logo + signature as images.
// Also: the scanned-document offer has "Convert to editable", which opens the tool.
// Downloads the PaddleOCR models (~21 MB) on first run, like verify-ocr.
//
// Usage: node tools/render-parity/verify-scan-editable.mjs   [SHOTS=dir]
import { createServer } from 'node:http';
import { readFile, mkdtemp } from 'node:fs/promises';
import { join, normalize, extname, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { chromium } from 'playwright-core';
import { appMenu, tool } from './ui-helpers.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../apps/web/dist');
const shots = process.env.SHOTS || null;
const port = 8481;
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.pdf': 'application/pdf', '.svg': 'image/svg+xml', '.ttf': 'font/ttf', '.png': 'image/png', '.json': 'application/json' };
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
const page = await browser.newPage({ viewport: { width: 1400, height: 1000 }, acceptDownloads: true });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error') console.log('CONSOLE', m.text().slice(0, 200)); });
const dir = await mkdtemp(join(tmpdir(), 'cpdf-scanedit-'));
const py = (code, ...args) => JSON.parse(execFileSync('python3', ['-c', code, ...args], { maxBuffer: 64 << 20 }).toString());

const open = async (fixture) => {
  await page.goto(`http://127.0.0.1:${port}/?src=${encodeURIComponent(`/fixtures/${fixture}`)}`, { waitUntil: 'networkidle', timeout: 60000 });
  await page.locator('.cpdf__viewport img').first().waitFor({ timeout: 60000 });
};
const openTool = async () => {
  await appMenu(page);
  await page.getByRole('menuitem', { name: 'All tools…' }).click();
  await page.locator('.tools-hub__card', { hasText: 'Convert scan to editable PDF' }).click();
  await page.locator('#tools-hub-title', { hasText: 'Convert scan to editable PDF' }).waitFor({ timeout: 5000 });
};
const download = async (button, name) => {
  const out = join(dir, name);
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 120000 }), button.click()]);
  await dl.saveAs(out);
  return out;
};

// Shared Python: text spans (visible vs invisible), fonts, images, drawings.
const DUMP = `
import fitz, json, sys
d = fitz.open(sys.argv[1])
out = []
for p in d:
    spans = []
    for b in p.get_text('rawdict')['blocks']:
        for l in b.get('lines', []):
            for s in l['spans']:
                t = ''.join(c['c'] for c in s['chars'])
                if t.strip(): spans.append(dict(text=t, font=s['font'], size=s['size'], bbox=s['bbox'], flags=s['flags']))
    invisible = sum(1 for t in p.get_texttrace() if t['type'] == 3)
    visible = sum(1 for t in p.get_texttrace() if t['type'] != 3)
    out.append(dict(w=p.rect.width, h=p.rect.height, text=p.get_text(), spans=spans,
        images=len(p.get_images()), drawings=len(p.get_drawings()), invisible=invisible, visible=visible,
        annots=[a.info.get('content', '') for a in (p.annots() or [])]))
print(json.dumps(out))`;
const LINES = `
import fitz, json, sys
d = fitz.open(sys.argv[1])
res = []
for p in d:
    lines = []
    for b in p.get_text('dict')['blocks']:
        for l in b.get('lines', []):
            t = ''.join(s['text'] for s in l['spans']).strip()
            if t: lines.append(dict(text=t, x=l['bbox'][0], y=l['bbox'][1]))
    res.append(lines)
print(json.dumps(res))`;
const norm = (s) => s.toLowerCase().replace(/[^a-z0-9%]+/g, ' ').trim();
/** Word-level similarity (LCS ratio) between two texts. */
const similarity = (a, b) => {
  const x = norm(a).split(' '), y = norm(b).split(' ');
  const dp = Array.from({ length: x.length + 1 }, () => new Array(y.length + 1).fill(0));
  for (let i = 1; i <= x.length; i++) for (let j = 1; j <= y.length; j++) dp[i][j] = x[i - 1] === y[j - 1] ? dp[i - 1][j - 1] + 1 : Math.max(dp[i - 1][j], dp[i][j - 1]);
  return (2 * dp[x.length][y.length]) / (x.length + y.length);
};
const OURS = /(Arimo|Tinos|Carlito|Cousine|Caladea|Noto)/;

try {
  // ── A. Keep original look ──────────────────────────────────────────────
  await open('photo-scan.pdf');
  // The scanned-document offer has the new choice and it opens the tool.
  const convertOffer = page.getByRole('button', { name: 'Convert to editable', exact: true });
  await convertOffer.waitFor({ timeout: 20000 });
  assert(await page.getByRole('button', { name: 'Make searchable', exact: true }).isVisible(), 'the scan offer still has "Make searchable"');
  if (shots) await page.screenshot({ path: `${shots}/keep-look-0-offer.png` });
  await convertOffer.click();
  await page.locator('#tools-hub-title', { hasText: 'Convert scan to editable PDF' }).waitFor({ timeout: 5000 });
  assert(true, '"Convert to editable" on the scan offer opens the conversion tool');
  await page.getByLabel(/Keep original look/).check();
  await page.getByTestId('scan-editable-start').click();
  await page.getByTestId('scan-editable-result').waitFor({ timeout: 400000 });
  const summary = await page.getByTestId('scan-editable-result').textContent();
  console.log('keep-look:', summary);
  assert(/Converted 1 page/.test(summary), 'conversion reports its result');
  const keepOut = await download(page.locator('.tools-hub').getByRole('button', { name: 'Download', exact: true }), 'photo-scan-editable.pdf');
  const src = JSON.parse(await readFile(join(here, 'fixtures/photo-scan.json'), 'utf8'));
  const [k] = py(DUMP, keepOut);
  console.log('spans:', JSON.stringify(k.spans.map((s) => [s.text, s.font, Math.round(s.size)])));
  assert(k.visible > 0 && k.invisible === 0, `text is REAL visible text, not an invisible layer (${k.visible} visible, ${k.invisible} invisible)`);
  assert(k.spans.length && k.spans.every((s) => OURS.test(s.font)), 'every span uses a bundled open face');
  const sim = similarity(k.text, src.lines.join(' '));
  assert(sim >= 0.95, `the words match the source (similarity ${sim.toFixed(3)})`);
  const head = k.spans.find((s) => /Service/.test(s.text));
  assert(head && /Bold/.test(head.font), `the bold heading is bold (${head?.font})`);
  const body = k.spans.find((s) => /agreement covers/.test(s.text));
  assert(body && !/Bold/.test(body.font) && head.size > body.size * 1.4, 'body text is regular and smaller than the heading');
  // Pixels: original vs converted (same dpi); background image ink erased under the text.
  const VIS = `
import fitz, json, sys
from PIL import Image
o = fitz.open(sys.argv[1])[0]; c = fitz.open(sys.argv[2])[0]
po = o.get_pixmap(dpi=72); pc = c.get_pixmap(dpi=72)
A = Image.frombytes('RGB', (po.width, po.height), po.samples).convert('L')
B = Image.frombytes('RGB', (pc.width, pc.height), pc.samples).convert('L')
W, H = A.size
mask = [[False]*W for _ in range(H)]
for b in c.get_text('dict')['blocks']:
    for l in b.get('lines', []):
        x0, y0, x1, y1 = l['bbox']
        for y in range(max(0, int(y0) - 4), min(H, int(y1) + 5)):
            for x in range(max(0, int(x0) - 4), min(W, int(x1) + 5)): mask[y][x] = True
a = A.load(); bb = B.load()
diff = n = 0
for y in range(H):
    for x in range(W):
        if mask[y][x]: continue
        diff += abs(a[x, y] - bb[x, y]); n += 1
# Logo (top right) and rule (y ≈ 270 pt) are preserved.
def region(img, x0, y0, x1, y1):
    p = img.load(); return sum(p[x, y] for y in range(y0, y1) for x in range(x0, x1)) / ((x1 - x0) * (y1 - y0))
logo = abs(region(A, 480, 43, 560, 125) - region(B, 480, 43, 560, 125))
rule_dark = sum(1 for x in range(70, 540) if bb[x, 270] < 110 or bb[x, 269] < 110 or bb[x, 271] < 110)
# The background image under each visible span: old ink erased?
img = c.get_images()[0]
pix = fitz.Pixmap(fitz.open(sys.argv[2]), img[0])
if pix.n > 3: pix = fitz.Pixmap(fitz.csRGB, pix)
I = Image.frombytes('RGB', (pix.width, pix.height), pix.samples).convert('L')
kx = pix.width / c.rect.width; ky = pix.height / c.rect.height
ip = I.load(); dark = tot = 0
for b in c.get_text('dict')['blocks']:
    for l in b.get('lines', []):
        x0, y0, x1, y1 = l['bbox']
        for y in range(int(y0 * ky), int(y1 * ky)):
            for x in range(int(x0 * kx), int(x1 * kx)):
                tot += 1
                if ip[x, y] < 120: dark += 1
print(json.dumps(dict(meanDiff=diff / max(1, n), logo=logo, ruleDark=rule_dark, inkLeft=dark / max(1, tot), imgW=pix.width)))`;
  const v = py(VIS, join(here, 'fixtures/photo-scan.pdf'), keepOut);
  console.log('visual:', JSON.stringify(v));
  assert(v.meanDiff < 4, `text-free areas look like the original (mean diff ${v.meanDiff.toFixed(2)} / 255)`);
  assert(v.logo < 6, `the logo is preserved (diff ${v.logo.toFixed(2)})`);
  assert(v.ruleDark > 400, `the table rule is preserved (${v.ruleDark} dark px along it)`);
  assert(v.inkLeft < 0.01, `the old ink is erased under the new text — no doubled text (${(v.inkLeft * 100).toFixed(2)} % dark)`);
  // Replace in the editor and edit a converted word with Edit text.
  await page.locator('.tools-hub').getByRole('button', { name: 'Replace in editor' }).click();
  await page.locator('.tools-hub').waitFor({ state: 'detached', timeout: 10000 });
  await page.waitForTimeout(1500);
  if (shots) await page.screenshot({ path: `${shots}/keep-look-1-after.png` });
  await page.getByRole('radio', { name: 'Edit mode' }).click();
  await tool(page, /^Quick text edits|^Edit text/);
  const run = page.getByRole('button', { name: /^Edit text: Monthly fee/ });
  await run.waitFor({ timeout: 30000 });
  await run.click();
  const ed = page.locator('.cpdf__textedit-input');
  await ed.waitFor({ state: 'visible', timeout: 15000 });
  await ed.fill('Monthly fee: 315 EUR');
  await page.keyboard.press('Enter');
  await page.locator('.cpdf__placebanner', { hasText: 'Applying edit' }).waitFor({ state: 'detached', timeout: 30000 }).catch(() => {});
  await page.waitForTimeout(1500);
  if (shots) await page.screenshot({ path: `${shots}/keep-look-2-edited.png` });
  await page.getByRole('button', { name: /^Done/ }).first().click().catch(() => {});
  await page.waitForTimeout(1200);
  const editedOut = join(dir, 'edited.pdf');
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 20000 }), page.keyboard.press('Control+s')]);
  await dl.saveAs(editedOut);
  const [e] = py(DUMP, editedOut);
  assert(/315/.test(e.text) && !/240/.test(e.text), 'Edit text changed a converted word and it saved (315 in, 240 out)');
  assert(/Service Agreement/.test(e.text) && /Contract number/.test(e.text), 'the other converted lines are untouched');

  // The original image-only fixture converts too.
  await open('scanned.pdf');
  await openTool();
  await page.getByLabel(/Keep original look/).check();
  await page.getByTestId('scan-editable-start').click();
  await page.getByTestId('scan-editable-result').waitFor({ timeout: 400000 });
  const scanOut = await download(page.locator('.tools-hub').getByRole('button', { name: 'Download', exact: true }), 'scanned-editable.pdf');
  const [s1] = py(DUMP, scanOut);
  assert(/INVOICE\s*4417/.test(s1.text) && /Northwind Traders/.test(s1.text) && s1.invisible === 0, 'scanned.pdf → real visible text with the right words');

  // ── B. Recreate as digital document ────────────────────────────────────
  await open('photo-doc.pdf');
  if (shots) await page.screenshot({ path: `${shots}/recreate-0-before.png` });
  await openTool();
  assert(await page.getByLabel(/Recreate as digital document/).isChecked(), '"Recreate as digital document" is the default');
  await page.getByTestId('scan-editable-start').click();
  await page.getByTestId('recreate-summary').waitFor({ timeout: 600000 });
  const sum = await page.getByTestId('recreate-summary').textContent();
  console.log('recreate:', sum);
  const rots = await page.getByTestId('recreate-page').evaluateAll((els) => els.map((e) => Number(e.getAttribute('data-rotation'))));
  assert(rots.length === 3, `three pages to review (${rots.length})`);
  // Input order is page 1, page 3 (upside down), page 2 (sideways); output is 1, 2, 3.
  assert(JSON.stringify(rots) === JSON.stringify([0, 270, 180]), `pages turned upright and put in page order (rotations ${rots})`);
  assert(/put in order/.test(sum), 'the review says the pages were re-ordered');
  await page.getByTestId('recreate-preview').nth(2).waitFor({ timeout: 120000 });
  if (shots) {
    await page.locator('.tools-hub').screenshot({ path: `${shots}/recreate-1-review.png` });
  }
  const recOut = await download(page.locator('.tools-hub').getByRole('button', { name: 'Download', exact: true }), 'photo-doc-editable.pdf');
  const truth = JSON.parse(await readFile(join(here, 'fixtures/photo-doc.json'), 'utf8'));
  const pages = py(DUMP, recOut);
  const lines = py(LINES, recOut);
  console.log('recreated lines:', JSON.stringify(lines.map((ls) => ls.map((l) => l.text))));
  assert(pages.length === 3, `three output pages (${pages.length})`);
  const heads = ['Quarterly Field Report', 'Regional Summary', 'Approval'];
  pages.forEach((p, i) => {
    const sim2 = similarity(p.text, truth.pages[i].paragraphs.join(' ') + ` Page ${i + 1} of 3`);
    assert(sim2 >= 0.9, `page ${i + 1}: text matches the source (similarity ${sim2.toFixed(3)})`);
    assert(norm(lines[i][0]?.text ?? '') === norm(heads[i]), `page ${i + 1} is upright and in order (first line "${lines[i][0]?.text}")`);
    const h = p.spans.find((s) => s.text.includes(heads[i]));
    assert(h && /Bold/.test(h.font) && OURS.test(h.font), `page ${i + 1}: heading is real bold text (${h?.font})`);
    assert(p.invisible === 0, `page ${i + 1}: all text is visible, real text`);
  });
  const p1 = lines[0].map((l) => l.text);
  assert(pages[0].text.includes('hundred') && !/hun-/.test(pages[0].text), 'a hyphenated line break is joined ("hun-" + "dred" → "hundred")');
  assert(p1.some((t) => /support\.\s+Most/.test(t)), 'paragraphs re-flow: an output line joins words from two scanned lines ("support. Most")');
  assert((pages[0].text.match(/•/g) || []).length === 3, 'the bulleted list has 3 real bullets');
  assert(pages[0].images >= 1, 'page 1: the logo is placed as an image');
  assert(pages[2].images >= 1, 'page 3: the signature is placed as an image');
  const north = lines[1].find((l) => /^The northern/.test(l.text));
  const south = lines[1].find((l) => /^The southern/.test(l.text));
  assert(north && south && south.x > north.x + 150 && Math.abs(south.y - north.y) < 6, 'the two-column section keeps its columns side by side');
  const cells = ['Region', 'Orders', 'Growth', 'North', '1240', 'South', '1580', '11%'];
  assert(cells.every((c) => lines[1].some((l) => l.text === c)), 'table cells are real text, one per cell');
  assert(pages[1].drawings >= 8, `the table is drawn with cell borders (${pages[1].drawings} drawings)`);
  assert(pages[1].text.indexOf('northern') < pages[1].text.indexOf('southern') && pages[1].text.indexOf('southern') < pages[1].text.indexOf('Orders'), 'reading order: left column, right column, then the table');
  // Open the recreated document in the editor.
  await page.locator('.tools-hub').getByRole('button', { name: 'Open in editor' }).click();
  await page.locator('.tools-hub').waitFor({ state: 'detached', timeout: 60000 });
  await page.waitForTimeout(2000);
  if (shots) await page.screenshot({ path: `${shots}/recreate-2-after.png` });
  assert(errors.length === 0, `no page errors (${errors.join(' | ')})`);
} catch (err) {
  console.log('DRIVER ERROR:', err.stack || err.message);
  if (shots) await page.screenshot({ path: `${shots}/scan-editable-error.png` }).catch(() => {});
  failed = true;
} finally {
  await browser.close();
  server.close();
}
console.log(`RESULT: ${failed ? 'FAIL' : 'PASS'}`);
process.exit(failed ? 1 : 0);
