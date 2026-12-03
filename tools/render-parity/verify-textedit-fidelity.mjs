// E2E: editing text keeps EVERYTHING about it (fixtures/fidelity.pdf,
// make-fidelity-fixture.mjs). User report: "edit text … doesn't remember exact
// fonts as well as orientation and other". For each case, edit a word, save,
// and check the saved PDF with PyMuPDF (texttrace / fonts / bbox log /
// drawings) plus the inline editor's computed style (WYSIWYG):
//
//   exact font ...... Lora (embedded subset) stays Lora when the subset has the
//                     glyphs; the editor types in the extracted face; a missing
//                     glyph ("z") is named in the banner and only it changes face
//   orientation ..... 30° and 90° text stays at its angle; the editor is rotated
//   outline ......... render mode 1 + red stroke kept
//   Tc / Tw / Tz / Ts character + word spacing, horizontal scale and rise kept
//   opacity ......... ExtGState ca 0.45 kept
//   z-order ......... text on an image stays above it (image untouched); text
//                     under a later highlight stays under it
//   decorations ..... underline / strike-through stretch to the new text
//   /Rotate page .... page 2 (/Rotate 90) edits in place
//   CFF / Type 1 .... bare CFF + Type 1 programs: the editor types in the real face
//   kerning ......... TJ-kerned "AVATAR Wave": kept pairs keep offsets, new pairs kern
//   overlay ......... Overlay mode on 30° text: cover + retype at the angle
//   vertical ........ Identity-V Japanese: vertical-rl editor, column kept
//
// Usage: node tools/render-parity/verify-textedit-fidelity.mjs  [SHOTS=dir]
import { createServer } from 'node:http';
import { readFile, mkdtemp } from 'node:fs/promises';
import { join, normalize, extname, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { chromium } from 'playwright-core';
import { PNG } from 'pngjs';
import { tool } from './ui-helpers.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = process.env.DIST ? resolve(process.env.DIST) : resolve(here, '../../apps/web/dist');
const shots = process.env.SHOTS || null;
const port = Number(process.env.PORT || 8291);
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.pdf': 'application/pdf', '.svg': 'image/svg+xml', '.ttf': 'font/ttf', '.png': 'image/png' };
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
const page = await browser.newPage({ viewport: { width: 1280, height: 1100 }, acceptDownloads: true });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error') console.log('CONSOLE', m.text().slice(0, 200)); });
// Offline: no Google-Font fetches (Lora has no curated match anyway).
await page.route(/cdn\.jsdelivr\.net/, (r) => r.abort());

/** Everything PyMuPDF can tell about a saved page, as JSON. */
function inspect(file, pageNo = 0) {
  const py = `
import fitz, json, sys, hashlib
d = fitz.open(sys.argv[1]); p = d[int(sys.argv[2])]
lines = []
for t in p.get_texttrace():
    s = ''.join(chr(c[0]) for c in t['chars'])
    lines.append(dict(text=s, font=t['font'], size=t['size'], type=t['type'], opacity=t['opacity'], dir=t['dir'],
                      color=t['color'], lw=t['linewidth'], seqno=t['seqno'],
                      origins=[c[2] for c in t['chars']], bbox=t['bbox'],
                      wmode=t['wmode'],
                      chars=[dict(ch=chr(c[0]), x=c[2][0], ox=c[2][0], y=c[2][1], w=c[3][2]-c[3][0]) for c in t['chars']]))
draws = [dict(seqno=x['seqno'], rect=list(x['rect']), fill=x.get('fill'), color=x.get('color'), width=x.get('width'), type=x['type']) for x in p.get_drawings()]
log = [[k, list(b)] for k, b in p.get_bboxlog()]
imgs = []
for info in p.get_image_info(xrefs=True):
    imgs.append(dict(bbox=list(info['bbox']), digest=hashlib.md5(d.extract_image(info['xref'])['image']).hexdigest() if info['xref'] else None))
print(json.dumps(dict(lines=lines, draws=draws, log=log, imgs=imgs, fonts=[f[3] for f in p.get_fonts()], text=p.get_text(), rotation=p.rotation)))`;
  return JSON.parse(execFileSync('python3', ['-c', py, file, String(pageNo)], { maxBuffer: 64 << 20 }).toString());
}
const near = (a, b, t) => Math.abs(a - b) <= t;
/** Text-trace spans whose text contains `needle`, merged per line (same seqno block). */
const linesWith = (info, needle) => info.lines.filter((l) => l.text.includes(needle));
/** All spans on the same baseline region as the first span containing `needle`. */
function rowOf(info, needle) {
  const hit = linesWith(info, needle)[0];
  if (!hit) return [];
  const o = hit.origins[0];
  return info.lines.filter((l) => l.dir[0] === hit.dir[0] && l.dir[1] === hit.dir[1] && l.origins.some((q) => Math.abs((q[0] - o[0]) * hit.dir[1] + (q[1] - o[1]) * hit.dir[0]) < 1.5));
}

async function selectInEditor(word) {
  return page.evaluate((w) => {
    const ed = document.querySelector('.cpdf__textedit-input');
    const walker = document.createTreeWalker(ed, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const i = n.data.indexOf(w);
      if (i >= 0) {
        const r = document.createRange();
        r.setStart(n, i);
        r.setEnd(n, i + w.length);
        const s = getSelection();
        s.removeAllRanges();
        s.addRange(r);
        return true;
      }
    }
    return false;
  }, word);
}
const ed = page.locator('.cpdf__textedit-input');
async function openRun(label) {
  const btn = page.getByRole('button', { name: new RegExp(`^Edit text: ${label}`) }).first();
  await btn.waitFor({ timeout: 30000 }).catch(async (e) => {
    console.log('run labels:', JSON.stringify(await page.locator('.cpdf__textedit-run').evaluateAll((els) => els.map((x) => x.getAttribute('aria-label')))));
    throw e;
  });
  await btn.scrollIntoViewIfNeeded();
  await btn.hover();
  await page.waitForTimeout(300);
  await btn.click({ force: true });
  await ed.waitFor({ state: 'visible', timeout: 8000 });
  await page.waitForTimeout(400);
  return btn;
}
async function commit() {
  await page.keyboard.press('Enter');
  await page.locator('.cpdf__placebanner', { hasText: 'Applying edit' }).waitFor({ state: 'detached', timeout: 30000 }).catch(() => {});
  await page.waitForTimeout(1200);
}
async function replaceWord(label, word, next) {
  await openRun(label);
  const ok = await selectInEditor(word);
  assert(ok, `selected "${word}" in "${label}"`);
  await page.keyboard.type(next);
  await commit();
}
const editorState = () => page.evaluate(() => {
  const line = document.querySelector('.cpdf__textedit-line:not(.cpdf__textedit-line--static)');
  const spans = [...document.querySelectorAll('.cpdf__textedit-input [data-si]')].map((e) => {
    const cs = getComputedStyle(e);
    return { text: e.textContent, family: cs.fontFamily, stroke: cs.webkitTextStrokeWidth, strokeColor: cs.webkitTextStrokeColor, color: cs.color, opacity: cs.opacity, letter: cs.letterSpacing, word: cs.wordSpacing, deco: cs.textDecorationLine, decoColor: cs.textDecorationColor };
  });
  const m = /matrix\(([^)]+)\)/.exec(line ? getComputedStyle(line).transform : '');
  const v = m ? m[1].split(',').map(Number) : [1, 0, 0, 1, 0, 0];
  const fams = [...document.fonts].filter((f) => f.family.includes('cpdf-emb')).map((f) => [f.family, f.status]);
  return { spans, angle: (Math.atan2(v[1], v[0]) * 180) / Math.PI, scaleX: Math.hypot(v[0], v[1]), fams };
});
const pngOf = async (buf) => PNG.sync.read(buf);
function inkMatch(a, b, r = 2) {
  const W = a.width, H = a.height;
  const ink = (img) => { const m = new Uint8Array(W * H); for (let i = 0; i < W * H; i++) { const k = i * 4; m[i] = 0.3 * img.data[k] + 0.59 * img.data[k + 1] + 0.11 * img.data[k + 2] < 140 ? 1 : 0; } return m; };
  const A = ink(a), B = ink(b);
  const nearInk = (M, x, y) => { for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) { const X = x + dx, Y = y + dy; if (X >= 0 && Y >= 0 && X < W && Y < H && M[Y * W + X]) return true; } return false; };
  const share = (P, Q) => { let n = 0, ok = 0; for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (P[y * W + x]) { n++; if (nearInk(Q, x, y)) ok++; } return n ? ok / n : 1; };
  return Math.min(share(A, B), share(B, A));
}

try {
  const orig = inspect(join(here, 'fixtures/fidelity.pdf'));
  await page.goto(`http://127.0.0.1:${port}/?src=${encodeURIComponent('/fixtures/fidelity.pdf')}`, { waitUntil: 'networkidle', timeout: 60000 });
  await page.locator('.cpdf__viewport img').first().waitFor({ timeout: 60000 });
  if (shots) await page.screenshot({ path: `${shots}/${process.env.TAG || ''}fidelity-0-original.png` });
  await page.getByRole('radio', { name: 'Edit mode' }).click();
  await tool(page, /^Quick text edits|^Edit text/);
  await page.getByRole('button', { name: /^Edit text: Garden party invitation/ }).waitFor({ timeout: 30000 });
  await page.waitForTimeout(1500); // embedded faces register

  // ── WYSIWYG: the editor uses the extracted face, the run's angle, its paint.
  const loraBtn = page.getByRole('button', { name: /^Edit text: Garden party invitation/ });
  const box = await loraBtn.boundingBox();
  const clip = { x: box.x - 3, y: box.y - 4, width: box.width + 6, height: box.height + 8 };
  const before = await pngOf(await page.screenshot({ clip }));
  await openRun('Garden party invitation');
  await page.addStyleTag({ content: '.cpdf__textedit-input{caret-color:transparent!important;box-shadow:none!important;outline:none!important}.cpdf__textedit-fmt{display:none!important}' });
  await page.waitForTimeout(300);
  let st = await editorState();
  console.log('Lora editor:', JSON.stringify(st));
  assert(st.spans.length > 0 && /cpdf-emb-/.test(st.spans[0].family), `editor types in the document's own embedded Lora (font-family ${st.spans[0]?.family})`);
  assert(st.fams.length > 0 && st.fams.every(([, s]) => s === 'loaded'), `the extracted faces loaded as FontFaces (${JSON.stringify(st.fams)})`);
  const during = await pngOf(await page.screenshot({ clip }));
  const ink = inkMatch(before, during);
  assert(ink > 0.9, `WYSIWYG: editor glyphs land on the page's Lora glyphs (${(ink * 100).toFixed(1)}% ink agreement)`);
  if (shots) await page.screenshot({ path: `${shots}/${process.env.TAG || ''}fidelity-1-editing-lora.png` });
  assert(await selectInEditor('invitation'), 'selected "invitation"');
  await page.keyboard.type('invite');
  await commit();

  await openRun('Tilted thirty degrees');
  st = await editorState();
  console.log('30° editor:', JSON.stringify({ angle: st.angle }));
  assert(near(st.angle, -30, 0.5), `the inline editor is rotated with the run (CSS angle ${st.angle.toFixed(2)}° ≈ −30°)`);
  if (shots) await page.screenshot({ path: `${shots}/${process.env.TAG || ''}fidelity-2-editing-30deg.png` });
  assert(await selectInEditor('thirty'), 'selected "thirty"');
  await page.keyboard.type('forty');
  await commit();

  await openRun('Vertical label text');
  st = await editorState();
  assert(near(st.angle, -90, 0.5), `the inline editor is rotated 90° with the run (${st.angle.toFixed(2)}°)`);
  assert(/cpdf-emb-/.test(st.spans[0]?.family || ''), 'rotated Lora run also types in the extracted face');
  assert(await selectInEditor('text'), 'selected "text"');
  await page.keyboard.type('zone'); // "z" is not in the embedded subset
  await commit();
  const banner = await page.locator('.cpdf__placebanner, [role="status"]').allInnerTexts();
  console.log('banner:', JSON.stringify(banner));
  assert(banner.some((t) => /Lora/.test(t) && /“z”/.test(t)), 'banner names the exact missing glyph ("z") of the embedded Lora subset');

  await openRun('Outline heading here');
  st = await editorState();
  assert(parseFloat(st.spans[0]?.stroke) > 0 && /rgba?\(0, 0, 0, 0\)|transparent/.test(st.spans[0]?.color) && /204, 26, 26/.test(st.spans[0]?.strokeColor), `editor shows outline text (stroke ${st.spans[0]?.stroke} ${st.spans[0]?.strokeColor}, fill ${st.spans[0]?.color})`);
  assert(await selectInEditor('here'), 'selected "here"');
  await page.keyboard.type('there');
  await commit();

  await openRun('Spaced scaled words');
  st = await editorState();
  assert(parseFloat(st.spans[0]?.letter) > 0 && parseFloat(st.spans[0]?.word) > 0 && near(st.scaleX, 1.3, 0.01), `editor shows Tc / Tw / Tz (letter ${st.spans[0]?.letter}, word ${st.spans[0]?.word}, scaleX ${st.scaleX.toFixed(2)})`);
  assert(await selectInEditor('words'), 'selected "words"');
  await page.keyboard.type('terms');
  await commit();
  // Bold toggle → another face (new objects): Tc / Tw must be reproduced by placement.
  await openRun('Spaced scaled terms');
  st = await editorState();
  assert(st.spans.map((x) => x.text).join('') === 'Spaced scaled terms', `the re-opened run shows the committed text (${st.spans.map((x) => x.text).join('|')})`);
  assert(await selectInEditor('scaled'), 'selected "scaled"');
  await page.keyboard.press('Control+b');
  await page.waitForTimeout(150);
  await commit();

  await openRun('Faded watermark note');
  st = await editorState();
  assert(near(Number(st.spans[0]?.opacity), 0.45, 0.02), `editor shows the 45% opacity (${st.spans[0]?.opacity})`);
  assert(await selectInEditor('note'), 'selected "note"');
  await page.keyboard.type('memo');
  await commit();

  await replaceWord('Caption over photo', 'photo', 'image');
  await replaceWord('Marked passage below', 'below', 'above');

  await openRun('Visit the website today');
  st = await editorState();
  assert(/underline/.test(st.spans[0]?.deco || ''), `editor shows the underline (${st.spans[0]?.deco} ${st.spans[0]?.decoColor})`);
  if (shots) await page.screenshot({ path: `${shots}/${process.env.TAG || ''}fidelity-3-editing-underline.png` });
  assert(await selectInEditor('website'), 'selected "website"');
  await page.keyboard.type('homepage');
  await commit();

  await openRun('Old price 45 EUR');
  st = await editorState();
  assert(/line-through/.test(st.spans[0]?.deco || ''), `editor shows the strike-through (${st.spans[0]?.deco})`);
  assert(await selectInEditor('45'), 'selected "45"');
  await page.keyboard.type('125');
  await commit();

  await openRun('Read the terms carefully');
  st = await editorState();
  const termsSpan = st.spans.find((s) => s.text.includes('terms'));
  const readSpan = st.spans.find((s) => s.text.includes('Read'));
  assert(/underline/.test(termsSpan?.deco || '') && !/underline/.test(readSpan?.deco || ''), 'editor underlines only the decorated span');
  assert(await selectInEditor('terms'), 'selected "terms"');
  await page.keyboard.type('conditions');
  await commit();
  if (shots) await page.screenshot({ path: `${shots}/${process.env.TAG || ''}fidelity-4-after.png` });

  // ── Bare CFF (FontFile3 /Type1C) and Type 1 (FontFile) programs: the editor
  // types in the document's face rebuilt as OpenType-CFF from its outlines.
  for (const [label, word, next, shot] of [['Bare CFF caption', 'caption', 'option', 'cff'], ['Charter type one', 'one', 'ten', 'type1']]) {
    const b = page.getByRole('button', { name: new RegExp(`^Edit text: ${label}`) });
    await b.scrollIntoViewIfNeeded();
    const bb = await b.boundingBox();
    const clip2 = { x: bb.x - 3, y: bb.y - 4, width: bb.width + 6, height: bb.height + 8 };
    const pageInk = await pngOf(await page.screenshot({ clip: clip2 }));
    await openRun(label);
    await page.waitForTimeout(300);
    st = await editorState();
    const fam = st.spans[0]?.family || '';
    const faceOk = await page.evaluate((f) => { const m = /cpdf-emb-[A-Za-z0-9]+/.exec(f); return !!m && [...document.fonts].some((x) => x.family === m[0] && x.status === 'loaded'); }, fam);
    assert(/cpdf-emb-/.test(fam) && faceOk, `${shot}: the editor types in the document's own face rebuilt from the program (${fam.split(',')[0]})`);
    const edInk = await pngOf(await page.screenshot({ clip: clip2 }));
    const im = inkMatch(pageInk, edInk);
    assert(im > 0.85, `${shot}: editor glyphs land on the page's glyphs (${(im * 100).toFixed(1)}% ink agreement)`);
    if (shots) await page.screenshot({ path: `${shots}/${process.env.TAG || ''}fidelity-5-editing-${shot}.png` });
    assert(await selectInEditor(word), `selected "${word}"`);
    await page.keyboard.type(next);
    await commit();
  }

  // ── Kerning: a TJ-kerned line. Kept characters keep their offsets; new ones
  // get the face's own pair kerning.
  await replaceWord('AVATAR Wave', 'Wave', 'VAWA');

  // ── Overlay mode on rotated text: cover + retype under the run's matrix.
  await page.getByRole('button', { name: /Overlay/ }).first().click();
  await replaceWord('Tilted forty degrees', 'forty', 'fifty');
  await page.getByRole('button', { name: /Overlay/ }).first().click();
  if (shots) await page.screenshot({ path: `${shots}/${process.env.TAG || ''}fidelity-6-overlay-30deg.png` });

  // ── Vertical writing (page 3, /Identity-V).
  await openRun('縦書きの文章と文書です');
  const wm = await page.evaluate(() => {
    const l = document.querySelector('.cpdf__textedit-line:not(.cpdf__textedit-line--static)');
    return l ? getComputedStyle(l).writingMode : '';
  });
  assert(wm === 'vertical-rl', `the inline editor writes down the column (writing-mode ${wm})`);
  if (shots) await page.screenshot({ path: `${shots}/${process.env.TAG || ''}fidelity-7-editing-vertical.png` });
  assert(await selectInEditor('文章'), 'selected "文章"');
  await page.keyboard.type('文書');
  await commit();

  // Page 2 (/Rotate 90).
  await replaceWord('Rotated page line', 'line', 'text');

  const dir = await mkdtemp(join(tmpdir(), 'fidelity-'));
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 20000 }), page.keyboard.press('Control+s')]);
  const out = join(dir, 'out.pdf');
  await dl.saveAs(out);
  if (shots) execFileSync('python3', ['-c', `import fitz,sys\nd=fitz.open(sys.argv[1])\nd[0].get_pixmap(dpi=110).save(sys.argv[2]+'/' + (sys.argv[4] if len(sys.argv) > 4 else '') + 'fidelity-after-saved.png')\nfitz.open(sys.argv[3])[0].get_pixmap(dpi=110).save(sys.argv[2]+'/fidelity-original-saved.png')`, out, shots, join(here, 'fixtures/fidelity.pdf'), process.env.TAG || '']);
  const got = inspect(out);
  const one = (needle) => linesWith(got, needle)[0];
  const was = (needle) => linesWith(orig, needle)[0];

  // Exact font.
  const g = one('Garden party invite');
  assert(!!g && g.font === 'Lora-Regular' && !got.text.includes('invitation'), `exact font: "Garden party invite" is still the embedded Lora (${g?.font}), old word gone`);
  assert(got.fonts.includes('QZLORA+Lora-Regular') && !got.fonts.some((f) => /Tinos|Times/.test(f)), `the original subset font object is reused, no serif substitute (${got.fonts.join(', ')})`);
  // Orientation.
  const t30 = one('forty');
  assert(!!t30 && near(t30.dir[0], 0.866, 0.01) && near(t30.dir[1], -0.5, 0.01) && t30.font === 'Helvetica', `30° text stays at 30° in Helvetica (dir ${t30?.dir}, ${t30?.font})`);
  assert(!!t30 && near(t30.origins[0][0], was('Tilted').origins[0][0], 0.5) && near(t30.origins[0][1], was('Tilted').origins[0][1], 0.5), 'the 30° line starts where it did');
  const v = rowOf(got, 'Vertical');
  const vText = v.map((l) => l.text).join('');
  assert(v.length > 0 && v.every((l) => near(l.dir[0], 0, 0.01) && near(Math.abs(l.dir[1]), 1, 0.01)), `90° text stays vertical (${v.map((l) => `${l.text}:${l.dir}`).join(' | ')})`);
  assert(/Vertical label\s?zone/.test(vText.replace(/\s+/g, ' ')), `90° line reads "Vertical label zone" (${vText})`);
  const vLora = v.filter((l) => /Lora/.test(l.font));
  assert(vLora.some((l) => l.text.includes('one')) || vLora.some((l) => l.text.includes('Vertical')), `only the missing glyph changed face — the rest is still Lora (${v.map((l) => `${l.text}@${l.font}`).join(' | ')})`);
  // Outline.
  const o = one('Outline heading there');
  assert(!!o && o.type === 1 && near(o.color[0], 0.8, 0.02) && o.font === 'Helvetica-Bold', `outline text stays outline (render ${o?.type}, stroke ${o?.color}, ${o?.font})`);
  // Spacing / scale / rise.
  const spRow = rowOf(got, 'Spaced');
  const sw = was('Spaced scaled words');
  const sp = spRow.find((l) => l.text.includes('Spaced'));
  const gap = (l, i) => l.origins[i + 1][0] - l.origins[i][0];
  console.log('spaced row:', spRow.map((l) => `${l.text}@${l.font}`).join(' | '));
  assert(spRow.map((l) => l.text).join('').replace(/\s+/g, ' ').trim() === 'Spaced scaled terms', `spaced line reads "Spaced scaled terms" (${spRow.map((l) => l.text).join('|')})`);
  assert(spRow.filter((l) => /Bold/.test(l.font)).map((l) => l.text).join('').trim() === 'scaled', `only "scaled" became bold (a new face: ${spRow.filter((l) => /Bold/.test(l.font)).map((l) => l.font)[0]})`);
  assert(spRow.every((l) => near(l.size, sw.size, 0.05)), `Tz kept on every span, old face and new (sizes ${spRow.map((l) => l.size.toFixed(2)).join(', ')} ≈ ${sw.size.toFixed(2)})`);
  assert(spRow.every((l) => l.origins.every((o) => near(o[1], sw.origins[0][1], 0.05))), `Ts (rise) kept (baseline y ${sp?.origins[0][1].toFixed(2)})`);
  assert(!!sp && [0, 1, 2, 3, 4, 5].every((i) => near(gap(sp, i), gap(sw, i), 0.05)), 'Tc / Tz kept: unchanged characters keep their exact advances');
  // Every character gap = its advance + Tc·Tz (+ Tw·Tz after a space) — in the
  // reused Helvetica AND in the new bold face's emulated placement.
  const chars = spRow.flatMap((l) => l.chars).sort((a, b) => a.x - b.x);
  const extra = chars.slice(0, -1).map((c, i) => ({ ch: c.ch, d: chars[i + 1].x - c.x - c.w - (c.ch === ' ' ? 7.8 : 0) }));
  const bad = extra.filter((e) => !near(e.d, 1.95, 0.25));
  assert(chars.length >= 18 && bad.length === 0, `Tc 1.5 and Tw 6 (×Tz 1.3) between every character (${bad.map((e) => `${e.ch}:${e.d.toFixed(2)}`).join(' ') || 'all ≈ 1.95'})`);
  // Opacity.
  const f = one('Faded watermark memo');
  assert(!!f && near(f.opacity, 0.45, 0.01), `opacity kept (${f?.opacity})`);
  // Z-order: image below the caption, caption above it; image bytes unchanged.
  const cap = one('Caption over image');
  const imgIdx = got.log.findIndex(([k]) => k === 'fill-image');
  const capIdx = got.log.findIndex(([k, b]) => k === 'fill-text' && near(b[0], cap?.bbox[0] ?? -1, 1) && near(b[1], cap?.bbox[1] ?? -1, 1));
  assert(!!cap && imgIdx >= 0 && capIdx > imgIdx, `text on the image is still drawn ABOVE it (image #${imgIdx}, caption #${capIdx})`);
  assert(got.imgs.length === orig.imgs.length && got.imgs[0].digest === orig.imgs[0].digest && got.imgs[0].bbox.every((x, i) => near(x, orig.imgs[0].bbox[i], 0.01)), 'the image underneath is unchanged (same bytes, same placement)');
  const mk = one('Marked passage above');
  const hl = got.draws.find((d) => d.fill && near(d.fill[2], 0.1, 0.02) && near(d.fill[0], 1, 0.01));
  assert(!!mk && !!hl && mk.seqno < hl.seqno, `text under the highlight stays under it (text #${mk?.seqno}, highlight #${hl?.seqno})`);
  // Decorations.
  const link = one('homepage');
  const ul = got.draws.find((d) => d.fill && near(d.fill[2], 0.8, 0.02) && d.rect[3] - d.rect[1] < 2);
  const linkW = link.origins[link.origins.length - 1][0] - link.origins[0][0];
  console.log('link', link?.bbox, 'underline', ul?.rect);
  assert(!!link && !!ul && near(ul.rect[0], link.bbox[0], 1) && near(ul.rect[2], link.bbox[2], 1.5), `underline stretched to the new text (line ${ul?.rect[0].toFixed(1)}–${ul?.rect[2].toFixed(1)}, text ${link?.bbox[0].toFixed(1)}–${link?.bbox[2].toFixed(1)})`);
  assert(!!ul && ul.rect[1] > link.origins[0][1] && ul.rect[1] - link.origins[0][1] < 5, 'underline stays just under the baseline (PyMuPDF y-down)');
  assert(linkW > 0 && link.color[2] > 0.7, 'link text stays blue');
  const pr = one('Old price 125 EUR');
  const strike = got.draws.find((d) => d.color && d.type === 's' && d.rect[1] < 520 && d.rect[1] > 490);
  assert(!!pr && !!strike && near(strike.rect[0], pr.bbox[0], 1) && near(strike.rect[2], pr.bbox[2], 1.5), `strike-through stretched to the new text (line ${strike?.rect[0].toFixed(1)}–${strike?.rect[2].toFixed(1)}, text ${pr?.bbox[0].toFixed(1)}–${pr?.bbox[2].toFixed(1)})`);
  const row = rowOf(got, 'conditions');
  const cond = row.find((l) => l.text.includes('conditions'));
  const care = row.find((l) => l.text.includes('carefully'));
  const mixUl = got.draws.find((d) => d.fill && d.rect[1] > 540 && d.rect[1] < 546 && d.rect[3] - d.rect[1] < 2);
  console.log('mixed', cond?.bbox, care?.bbox, mixUl?.rect);
  assert(!!cond && cond.font === 'Helvetica-Bold' && !!mixUl && near(mixUl.rect[0], cond.bbox[0], 1) && near(mixUl.rect[2], cond.bbox[2], 1.5), 'mixed line: only the bold span\'s underline changed, matching "conditions"');
  assert(!!care && care.bbox[0] >= cond.bbox[2] - 0.5, '"carefully" moved right, not overlapped');
  // /Rotate page.
  // CFF / Type 1: the edit kept the document's own program font.
  const cffL = one('Bare CFF option');
  assert(!!cffL && /LoraCFF/.test(cffL.font), `bare-CFF line edited in its own font (${cffL?.font})`);
  const t1L = one('Charter type ten');
  assert(!!t1L && /CharterBT/.test(t1L.font), `Type 1 line edited in its own font (${t1L?.font})`);
  // Kerning.
  const ky = linesWith(orig, 'AVATAR')[0].chars[0].y;
  const onRow = (info) => info.lines.flatMap((l) => l.chars).filter((c) => near(c.y, ky, 0.5)).sort((a, b) => a.x - b.x);
  const kChars = onRow(got);
  const kWas = onRow(orig);
  assert(kChars.map((c) => c.ch).join('') === 'AVATAR VAWA', `kerned line reads "AVATAR VAWA" (${kChars.map((c) => c.ch).join('')})`);
  assert(kChars.slice(0, 7).every((c, i) => near(c.x, kWas[i].x, 0.02)), 'kept characters keep their exact TJ-kerned positions ("AVATAR " unchanged)');
  {
    const { Font, FontNames } = await import('@pdf-lib/standard-fonts');
    const hb = Font.load(FontNames.HelveticaBold);
    const exp = (a, b) => ((hb.getWidthOfGlyph(a) + (hb.getXAxisKerningForPair(a, b) ?? 0)) * 20) / 1000;
    const nw = kChars.slice(7);
    const pairs = [['V', 'A'], ['A', 'W'], ['W', 'A']];
    const bad = pairs.map(([a, b], i) => [a + b, nw[i + 1].x - nw[i].x, exp(a, b)]).filter(([, g, e]) => !near(g, e, 0.05));
    assert(nw.length === 4 && bad.length === 0, `new characters use the face's pair kerning (V A / A W / W A: ${pairs.map(([a, b], i) => `${a}${b} ${(nw[i + 1].x - nw[i].x).toFixed(2)}≈${exp(a, b).toFixed(2)}`).join(', ')})`);
  }
  // Overlay on rotated text.
  const ov = linesWith(got, 'fifty');
  assert(ov.length > 0 && ov.every((l) => near(l.dir[0], 0.866, 0.01) && near(l.dir[1], -0.5, 0.01)), `overlay retypes rotated text at its angle (dir ${ov.map((l) => l.dir.map((x) => x.toFixed(2)))})`);
  const cover = got.draws.find((d) => d.fill && d.type === 'f' && d.rect[0] > 300 && d.rect[0] < 460 && d.rect[1] > 200 && d.rect[3] < 380 && d.rect[3] - d.rect[1] > 40);
  assert(!!cover, `overlay cover box drawn ROTATED over the words (its bounds are a tilted box, not a flat line) (${cover ? cover.rect.map((x) => x.toFixed(0)) : 'none'})`);
  // Vertical writing.
  const p3 = inspect(out, 2);
  const vl = p3.lines.filter((l) => l.text.trim());
  const vchars = vl.flatMap((l) => l.chars).sort((a, b) => a.y - b.y);
  console.log('vertical:', vl.map((l) => `${l.text}@${l.font} wmode`).join(' | '));
  assert(p3.text.replace(/\s/g, '') === '縦書きの文書と文書です', `vertical line reads 縦書きの文書と文書です (${p3.text.trim()})`);
  assert(vl.every((l) => l.wmode === 1), 'still vertical writing (wmode 1)');
  assert(vchars.every((c) => near(c.ox, vchars[0].ox, 0.05)) && vchars.slice(1).every((c, i) => near(c.y - vchars[i].y, 24, 0.1)), `characters stay in the column, one vertical advance apart (${vchars.map((c) => c.y.toFixed(1)).join(' ')})`);
  const p2 = inspect(out, 1);
  assert(p2.rotation === 90 && p2.text.includes('Rotated page text') && !p2.text.includes('page line'), `/Rotate 90 page edited in place (${p2.text.trim()})`);
  assert(errors.length === 0, `no page errors (${errors.join(' | ')})`);
} catch (e) {
  console.log('DRIVER ERROR:', e.stack || e.message);
  failed = true;
} finally {
  await browser.close();
  server.close();
}
process.exit(failed ? 1 : 0);
