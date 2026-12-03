// E2E: "Prepare a form" (form authoring) on a FLAT form.
//  1. Auto-detect on the flat fixture proposes the expected fields (lines,
//     underscore blank, date box, checkbox, comments box, signature line) and
//     NOT the rule under the heading; "Add all" turns them into drafts.
//  2. Author one field of EVERY type by click, one more by drag; move + resize
//     with the handles; rename + required + dropdown options in the panel;
//     ⌘D duplicate → Delete → ⌘Z / ⌘⇧Z undo/redo; tab order lists them all.
//  3. Save → the downloaded PDF carries those AcroForm fields with the right
//     names and types (PyMuPDF widgets).
//  4. The existing fill flow fills the NEW fields (text, dropdown, checkbox,
//     radio) and the values land in the saved PDF.
//
// Usage: node tools/render-parity/verify-form-authoring.mjs
// (needs apps/web/dist; fixture from make-flatform-fixture.mjs)
import { createServer } from 'node:http';
import { readFile, mkdtemp, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, normalize, extname, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { chromium } from 'playwright-core';
import { toolPanel, tool } from './ui-helpers.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../apps/web/dist');
const port = Number(process.env.FA_PORT || 8193);
const SHOTS = process.env.SHOTS_DIR || '';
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
const mac = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const browser = await chromium.launch({ ...(existsSync(mac) ? { executablePath: mac } : {}), headless: true });
const page = await browser.newPage({ viewport: { width: 1400, height: 1000 }, acceptDownloads: true });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error') console.log('CONSOLE', m.text().slice(0, 200)); });
const shot = async (name) => { if (SHOTS) { await mkdir(SHOTS, { recursive: true }); await page.screenshot({ path: join(SHOTS, `forms-${name}.png`) }); } };

const layer = () => page.locator('.cpdf__page[data-page-index="0"] [data-testid=form-layer]');
const fields = () => page.locator('[data-testid=form-field]');
/** Absolute page coords of a fractional point on page 1. */
async function at(fx, fy) {
  const b = await page.locator('.cpdf__page[data-page-index="0"]').boundingBox();
  return { x: b.x + fx * b.width, y: b.y + fy * b.height };
}
async function clickAt(fx, fy) {
  const p = await at(fx, fy);
  await page.mouse.click(p.x, p.y);
}
const panel = () => page.locator('#cpdf-tools-panel');
async function arm(label) {
  await panel().locator('.cpdf__tp-row', { hasText: new RegExp(`^${label}$`) }).click();
}
async function download(name) {
  const dir = await mkdtemp(join(tmpdir(), 'cpdf-form-'));
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: /^Download/ }).first().click()]);
  const out = join(dir, name);
  await dl.saveAs(out);
  return out;
}
const widgets = (file) => JSON.parse(execFileSync('python3', ['-c', `
import fitz,sys,json
d=fitz.open(sys.argv[1])
out=[]
for p in d:
  for w in p.widgets():
    out.append({'name':w.field_name,'type':w.field_type_string,'value':w.field_value,'flags':w.field_flags,'on':w.on_state() if w.field_type in (2,5) else None,'rect':[round(v,1) for v in w.rect]})
print(json.dumps(out))
`, file]).toString());

try {
  await page.goto(`http://127.0.0.1:${port}/?src=${encodeURIComponent('/fixtures/flat-form.pdf')}`, { waitUntil: 'networkidle', timeout: 60000 });
  await page.locator('.cpdf__viewport img').first().waitFor({ timeout: 60000 });
  await tool(page, 'Fit page');
  await page.waitForTimeout(500);

  // ── Open Prepare a form ────────────────────────────────────────────────────
  await toolPanel(page, 'forms');
  await layer().waitFor({ state: 'visible', timeout: 10000 });
  assert(await page.locator('[data-mode="edit"][aria-checked="true"]').count() === 1, 'opening Prepare a form switches to Edit');
  assert(await panel().locator('.cpdf__tp-row').count() >= 9, 'the panel lists the nine field types');

  // ── 1. Auto-detect ─────────────────────────────────────────────────────────
  await panel().getByRole('button', { name: 'Detect on page 1' }).click();
  await page.locator('[data-testid=form-detect-done]').waitFor({ timeout: 30000 });
  const props = await page.locator('[data-testid=form-proposal]').evaluateAll((els) => els.map((e) => ({ kind: e.dataset.kind, tag: e.querySelector('.cpdf__ffield-tag')?.textContent ?? '' })));
  console.log('proposals:', JSON.stringify(props));
  const want = [
    ['text', 'Full name'], ['text', 'Email'], ['date', 'Date of birth'], ['checkbox', 'I agree to the club rules'], ['multiline', 'Comments'], ['signature', 'Signature'],
  ];
  for (const [k, n] of want) assert(props.some((p) => p.kind === k && p.tag.endsWith(`· ${n}`)), `auto-detect proposes ${k} "${n}"`);
  assert(props.length === want.length, `no extra proposals (the rule under the heading is not a field) — got ${props.length}`);
  await shot('detect');
  await panel().getByRole('button', { name: 'Add all' }).click();
  assert(await fields().count() === 6, 'Add all turns the proposals into fields');

  // ── 2. Author one of every type ────────────────────────────────────────────
  const place = [
    ['Text field', 0.08, 0.47], ['Multi-line text', 0.08, 0.53], ['Checkbox', 0.08, 0.64], ['Radio group', 0.08, 0.68], ['Reset button', 0.08, 0.78],
    ['Dropdown', 0.55, 0.47], ['List box', 0.55, 0.53], ['Date field', 0.55, 0.64], ['Signature field', 0.55, 0.70],
  ];
  for (const [label, fx, fy] of place) {
    await arm(label);
    await clickAt(fx, fy);
    await page.waitForTimeout(80);
  }
  assert(await fields().count() === 15, 'nine fields placed by click');
  const names = await fields().evaluateAll((els) => els.map((e) => e.dataset.fieldName));
  console.log('names:', names.join(', '));
  for (const n of ['Text1', 'Check Box1', 'Group1', 'Reset1', 'Dropdown1', 'List Box1', 'Signature1', 'Date1']) assert(names.includes(n), `auto-unique name ${n}`);

  // Rename the text field + make it required (select it first).
  await page.locator('[data-field-name="Text1"]').click();
  await page.getByTestId('form-prop-name').fill('Customer');
  await page.getByTestId('form-prop-name').press('Enter');
  await panel().getByRole('checkbox', { name: 'Required' }).check();
  assert(await page.locator('[data-field-name="Customer"]').count() === 1, 'rename from the properties panel');
  // Name clash is refused.
  await page.getByTestId('form-prop-name').fill('Email');
  await page.getByTestId('form-prop-name').press('Enter');
  assert(await panel().getByText(/already used/).count() === 1, 'duplicate names are refused with a message');
  await page.getByTestId('form-prop-name').fill('Customer');
  await page.getByTestId('form-prop-name').press('Enter');
  // Dropdown options.
  await page.locator('[data-field-name="Dropdown1"]').click();
  await page.getByTestId('form-prop-options').fill('Red\nGreen\nBlue');
  await page.getByTestId('form-prop-options').press('Tab');
  await shot('author');

  // Drag-to-size a field, move it, resize it.
  await arm('Text field');
  const a = await at(0.55, 0.84), b = await at(0.85, 0.875);
  await page.mouse.move(a.x, a.y); await page.mouse.down(); await page.mouse.move(b.x, b.y, { steps: 6 }); await page.mouse.up();
  const dragged = page.locator('.cpdf__ffield[data-selected]');
  const bb0 = await dragged.boundingBox();
  assert(Math.abs(bb0.width - (b.x - a.x)) < 4 && Math.abs(bb0.height - (b.y - a.y)) < 4, 'drag sizes the new field');
  await page.mouse.move(bb0.x + bb0.width / 2, bb0.y + bb0.height / 2); await page.mouse.down();
  await page.mouse.move(bb0.x + bb0.width / 2 - 30, bb0.y + bb0.height / 2 + 12, { steps: 5 }); await page.mouse.up();
  const bb1 = await dragged.boundingBox();
  assert(Math.abs(bb1.x - (bb0.x - 30)) < 3 && Math.abs(bb1.y - (bb0.y + 12)) < 3, 'drag moves the field');
  const se = dragged.locator('[data-h="se"]').first();
  const hb = await se.boundingBox();
  await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2); await page.mouse.down();
  await page.mouse.move(hb.x + hb.width / 2 + 40, hb.y + hb.height / 2 + 10, { steps: 5 }); await page.mouse.up();
  const bb2 = await dragged.boundingBox();
  assert(Math.abs(bb2.width - (bb1.width + 40)) < 3 && Math.abs(bb2.height - (bb1.height + 10)) < 3, 'the corner handle resizes the field');
  const n16 = await fields().count();
  assert(n16 === 16, 'drag-created field added');

  // Duplicate / delete / undo / redo.
  await dragged.focus();
  await page.keyboard.press('ControlOrMeta+d');
  assert(await fields().count() === 17, '⌘D duplicates the field');
  await page.keyboard.press('Delete');
  assert(await fields().count() === 16, 'Delete removes it');
  await page.keyboard.press('ControlOrMeta+z');
  assert(await fields().count() === 17, '⌘Z brings the deleted field back');
  await page.keyboard.press('ControlOrMeta+z');
  assert(await fields().count() === 16, '⌘Z again undoes the duplicate');
  await page.keyboard.press('ControlOrMeta+Shift+z');
  assert(await fields().count() === 17, '⌘⇧Z redoes it');
  await page.keyboard.press('Delete');
  assert(await fields().count() === 16, 'and it can be deleted again');
  assert(await page.locator('[data-testid=form-taborder] li').count() === 16, 'tab order lists every new field');

  // ── 3. Save → real AcroForm fields ─────────────────────────────────────────
  await page.getByTestId('form-save').click();
  await page.locator('[data-testid=form-saved]').waitFor({ timeout: 20000 });
  assert(await page.locator('[data-testid=form-layer]').count() === 0, 'authoring layer closes after Save');
  const saved = widgets(await download('authored.pdf'));
  const typeOf = (n) => [...new Set(saved.filter((w) => w.name === n).map((w) => w.type))].join('|');
  console.log('widgets:', JSON.stringify(saved.map((w) => `${w.name}:${w.type}`)));
  const expectTypes = {
    Customer: 'Text', Text2: 'Text', 'Check Box1': 'CheckBox', Group1: 'RadioButton', Reset1: 'Button', Dropdown1: 'ComboBox', 'List Box1': 'ListBox', Signature1: 'Signature', Date1: 'Text',
    'Full name': 'Text', Email: 'Text', 'Date of birth': 'Text', 'I agree to the club rules': 'CheckBox', Comments: 'Text', Signature: 'Signature',
  };
  for (const [n, t] of Object.entries(expectTypes)) if (t) assert(typeOf(n) === t, `saved PDF has ${t} field "${n}" (got ${typeOf(n) || 'none'})`);
  assert(saved.filter((w) => w.name === 'Group1').length === 3, 'radio group has one widget per option');
  assert(new Set(saved.map((w) => w.name)).size === 16, `16 distinct fields in the PDF (got ${new Set(saved.map((w) => w.name)).size})`);
  const cust = saved.find((w) => w.name === 'Customer');
  assert(!!(cust.flags & 2), 'required flag written');
  const dd = saved.find((w) => w.name === 'Dropdown1');
  console.log('dropdown:', JSON.stringify(dd));

  // ── 4. Fill the new fields with the existing fill flow ─────────────────────
  await page.locator('[data-mode="view"]').click();
  await page.waitForTimeout(600);
  const fill = async (name, v) => {
    const el = page.getByLabel(name, { exact: true }).first();
    await el.waitFor({ state: 'visible', timeout: 10000 });
    await el.click();
    await el.fill(v);
    await el.press('Tab');
  };
  await fill('Customer', 'Ada Lovelace');
  await fill('Full name', 'Grace Hopper');
  await page.locator('select[aria-label="Dropdown1"]').selectOption('Green');
  await page.waitForTimeout(200);
  // Checkbox + radio: click the widget on the page (centre of the drafted box / option 2 row).
  await clickAt(0.08 + 7 / 612, 0.64 + 7 / 792);
  await page.waitForTimeout(200);
  await clickAt(0.08 + 5 / 612, 0.68 + 27 / 792);
  await page.waitForTimeout(400);
  await shot('filled');
  const filled = widgets(await download('filled.pdf'));
  const val = (n) => filled.filter((w) => w.name === n).map((w) => w.value);
  console.log('values:', JSON.stringify(filled.filter((w) => ['Customer', 'Full name', 'Dropdown1', 'Check Box1', 'Group1'].includes(w.name)).map((w) => [w.name, w.value])));
  assert(val('Customer')[0] === 'Ada Lovelace', 'new text field filled');
  assert(val('Full name')[0] === 'Grace Hopper', 'auto-detected field filled');
  assert(val('Dropdown1')[0] === 'Green', 'new dropdown filled with an authored option');
  assert(['Yes', 'On', true].includes(val('Check Box1')[0]) || (typeof val('Check Box1')[0] === 'string' && val('Check Box1')[0] !== 'Off' && val('Check Box1')[0] !== ''), 'new checkbox checked');
  assert(val('Group1').some((v) => v && v !== 'Off'), 'new radio group has a selection');
  assert(errors.length === 0, `no page errors (${errors.join(' | ')})`);
} catch (e) {
  failed = true;
  console.log('FAIL: threw', e);
  await shot('error').catch(() => {});
} finally {
  await browser.close();
  server.close();
}
console.log(`RESULT: ${failed ? 'FAIL' : 'PASS'}`);
process.exit(failed ? 1 : 0);
