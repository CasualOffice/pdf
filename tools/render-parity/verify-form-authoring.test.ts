// Unit tests for "Prepare a form": the AcroForm writer
// (packages/pdf-sdk/src/tools/form-author.ts) and the flat-form field detector
// (packages/pdf-sdk/src/tools/form-detect.ts).
// Run: node --experimental-transform-types --test tools/render-parity/verify-form-authoring.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  PDFDocument, PDFName, PDFTextField, PDFCheckBox, PDFRadioGroup, PDFDropdown, PDFOptionList, PDFButton, PDFSignature, PDFDict,
} from 'pdf-lib';
import {
  applyFormFields, listFieldWidgets, uniqueName, defaultName, sanitizeName, fracToUser, userToFrac, radioLayout, validateDrafts,
  FIELD_KINDS, DEFAULT_OPTIONS, type DraftField, type FieldKind,
} from '../../packages/pdf-sdk/src/tools/form-author.ts';
import { detectFields, textPieces, cleanLabel, kindFromLabel, rgbaToGray } from '../../packages/pdf-sdk/src/tools/form-detect.ts';

const near = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} ≈ ${b}`);

async function blankPdf(pages = 1, box?: [number, number, number, number]): Promise<Uint8Array> {
  const d = await PDFDocument.create();
  for (let i = 0; i < pages; i++) {
    const p = d.addPage([612, 792]);
    if (box) p.setMediaBox(...box);
  }
  return d.save();
}

// ── names ────────────────────────────────────────────────────────────────────
test('sanitizeName / uniqueName / defaultName', () => {
  assert.equal(sanitizeName('  First.Name  '), 'First Name', 'dots would create hierarchy → removed');
  assert.equal(sanitizeName('a\u0001b'), 'a b');
  assert.equal(uniqueName('Name', ['name', 'Name 2']), 'Name 3', 'case-insensitive');
  assert.equal(uniqueName('Email', []), 'Email');
  assert.equal(defaultName('text', ['Text1', 'text2']), 'Text3');
  assert.equal(defaultName('checkbox', []), 'Check Box1');
  assert.equal(defaultName('signature', ['Signature1']), 'Signature2');
});

// ── geometry ─────────────────────────────────────────────────────────────────
test('fracToUser / userToFrac round-trip on an origin-shifted MediaBox', () => {
  const mb = { x: 36, y: 18, width: 600, height: 800 };
  const r = { x: 0.25, y: 0.1, w: 0.5, h: 0.05 };
  const u = fracToUser(mb, r);
  near(u.x, 36 + 150);
  near(u.y, 18 + (1 - 0.1 - 0.05) * 800, 1e-9);
  near(u.width, 300);
  near(u.height, 40);
  const back = userToFrac(mb, u);
  for (const k of ['x', 'y', 'w', 'h'] as const) near(back[k], r[k], 1e-9);
});

test('radioLayout stacks one button per option, top to bottom', () => {
  const L = radioLayout({ x: 100, y: 100, width: 120, height: 60 }, 3);
  assert.equal(L.length, 3);
  assert.ok(L[0].button.y > L[1].button.y && L[1].button.y > L[2].button.y, 'first option on top');
  for (const l of L) {
    assert.ok(l.button.y >= 100 && l.button.y + l.button.height <= 160, 'inside the rect');
    assert.ok(l.labelX > l.button.x + l.button.width);
  }
});

test('validateDrafts: duplicate names, missing options, bad page', () => {
  const base = { x: 0.1, y: 0.1, w: 0.2, h: 0.03, pageIndex: 0 };
  const errs = validateDrafts([
    { id: '1', kind: 'text', name: 'A', ...base },
    { id: '2', kind: 'text', name: 'a', ...base },
    { id: '3', kind: 'dropdown', name: 'D', options: [' '], ...base },
    { id: '4', kind: 'text', name: 'P', ...base, pageIndex: 3 },
  ], ['Existing'], 1);
  assert.equal(errs.length, 3);
  assert.match(errs[0], /unique/);
  assert.match(errs[1], /option/);
  assert.match(errs[2], /page/);
  assert.deepEqual(validateDrafts([{ id: '1', kind: 'text', name: 'Existing', ...base }], ['existing']).length, 1);
});

// ── writer ───────────────────────────────────────────────────────────────────
function draftsAll(): DraftField[] {
  return FIELD_KINDS.map((kind: FieldKind, i) => ({
    id: String(i), kind, name: `F_${kind}`, pageIndex: 0, x: 0.1, y: 0.05 + i * 0.1, w: kind === 'checkbox' ? 0.025 : 0.3, h: kind === 'radio' || kind === 'listbox' || kind === 'multiline' ? 0.08 : 0.03,
    options: DEFAULT_OPTIONS[kind], tooltip: `tip ${kind}`,
  }));
}

test('applyFormFields writes one AcroForm field of every type, in tab order', async () => {
  const src = await blankPdf();
  const drafts = draftsAll();
  drafts[0].required = true;
  drafts[0].defaultValue = 'hello';
  drafts[0].fontSize = 11;
  drafts[2].defaultValue = 'checked';
  drafts[4].defaultValue = 'Option 2';
  drafts[5].readOnly = true;
  const { bytes, names, renamed } = await applyFormFields(src, drafts);
  assert.deepEqual(renamed, []);
  assert.deepEqual(names, drafts.map((d) => d.name));
  const doc = await PDFDocument.load(bytes);
  const form = doc.getForm();
  const by = (n: string) => form.getField(n);
  assert.ok(by('F_text') instanceof PDFTextField);
  assert.ok(by('F_multiline') instanceof PDFTextField && (by('F_multiline') as PDFTextField).isMultiline());
  assert.ok(by('F_checkbox') instanceof PDFCheckBox && (by('F_checkbox') as PDFCheckBox).isChecked());
  assert.ok(by('F_radio') instanceof PDFRadioGroup);
  assert.deepEqual((by('F_radio') as PDFRadioGroup).getOptions(), ['Option 1', 'Option 2', 'Option 3']);
  assert.equal((by('F_radio') as PDFRadioGroup).acroField.getWidgets().length, 3, 'one widget per option');
  assert.ok(by('F_dropdown') instanceof PDFDropdown);
  assert.deepEqual((by('F_dropdown') as PDFDropdown).getSelected(), ['Option 2']);
  assert.ok(by('F_listbox') instanceof PDFOptionList && (by('F_listbox') as PDFOptionList).isReadOnly());
  assert.ok(by('F_date') instanceof PDFTextField);
  assert.ok(by('F_signature') instanceof PDFSignature);
  assert.ok(by('F_button') instanceof PDFButton);
  // flags / defaults / tooltips
  const t = by('F_text') as PDFTextField;
  assert.ok(t.isRequired());
  assert.equal(t.getText(), 'hello');
  assert.ok(t.acroField.dict.get(PDFName.of('DV')), 'default value stored as /DV');
  assert.ok(String(t.acroField.dict.get(PDFName.of('TU'))).length > 0, 'tooltip /TU');
  // date has the Acrobat format action
  const aa = (by('F_date') as PDFTextField).acroField.dict.lookup(PDFName.of('AA'), PDFDict);
  assert.match(String(aa.lookup(PDFName.of('F'), PDFDict).get(PDFName.of('JS'))), /AFDate_FormatEx/);
  // reset button action
  const bw = (by('F_button') as PDFButton).acroField.getWidgets()[0];
  assert.equal(String(bw.dict.lookup(PDFName.of('A'), PDFDict).get(PDFName.of('S'))), '/ResetForm');
  // tab order = /Annots order
  const annots = doc.getPages()[0].node.Annots()!;
  const order: string[] = [];
  for (let i = 0; i < annots.size(); i++) {
    const w = doc.context.lookup(annots.get(i), PDFDict);
    let d: PDFDict | undefined = w;
    let name = '';
    while (d && !name) {
      const T = d.get(PDFName.of('T'));
      if (T) name = (T as unknown as { decodeText(): string }).decodeText();
      d = d.lookupMaybe(PDFName.of('Parent'), PDFDict);
    }
    if (!order.includes(name)) order.push(name);
  }
  assert.deepEqual(order, names, 'widgets are in the authored tab order');
});

test('applyFormFields keeps existing fields and de-duplicates colliding names', async () => {
  const d = await PDFDocument.create();
  const p = d.addPage([612, 792]);
  const f = d.getForm().createTextField('Name');
  f.addToPage(p, { x: 50, y: 700, width: 100, height: 20 });
  const src = await d.save();
  const { bytes, renamed, names } = await applyFormFields(src, [{ id: 'a', kind: 'text', name: 'Name', pageIndex: 0, x: 0.1, y: 0.5, w: 0.2, h: 0.03 }]);
  assert.deepEqual(renamed, [{ from: 'Name', to: 'Name 2' }]);
  assert.deepEqual(names, ['Name 2']);
  const out = await PDFDocument.load(bytes);
  assert.deepEqual(out.getForm().getFields().map((x) => x.getName()).sort(), ['Name', 'Name 2']);
});

test('applyFormFields places widgets at the drafted rect (origin-shifted page)', async () => {
  const src = await blankPdf(2, [20, 40, 600, 800]);
  const { bytes } = await applyFormFields(src, [{ id: 'a', kind: 'text', name: 'Here', pageIndex: 1, x: 0.5, y: 0.25, w: 0.25, h: 0.05 }]);
  const widgets = await listFieldWidgets(bytes);
  assert.equal(widgets.length, 1);
  const w = widgets[0];
  assert.equal(w.pageIndex, 1);
  assert.equal(w.type, 'text');
  near(w.x, 0.5, 1e-3); near(w.y, 0.25, 1e-3); near(w.w, 0.25, 1e-3); near(w.h, 0.05, 1e-3);
});

test('listFieldWidgets types every authored kind', async () => {
  const { bytes } = await applyFormFields(await blankPdf(), draftsAll());
  const types = new Map((await listFieldWidgets(bytes)).map((w) => [w.name, w.type]));
  assert.equal(types.get('F_text'), 'text');
  assert.equal(types.get('F_checkbox'), 'checkbox');
  assert.equal(types.get('F_radio'), 'radio');
  assert.equal(types.get('F_dropdown'), 'choice');
  assert.equal(types.get('F_button'), 'button');
  assert.equal(types.get('F_signature'), 'signature');
});

test('the written fields are fillable (pdf-lib round trip)', async () => {
  const { bytes } = await applyFormFields(await blankPdf(), draftsAll());
  const doc = await PDFDocument.load(bytes);
  const form = doc.getForm();
  form.getTextField('F_text').setText('Ada');
  form.getCheckBox('F_checkbox').check();
  form.getRadioGroup('F_radio').select('Option 3');
  form.getDropdown('F_dropdown').select('Option 1');
  const again = await PDFDocument.load(await doc.save());
  assert.equal(again.getForm().getTextField('F_text').getText(), 'Ada');
  assert.equal(again.getForm().getRadioGroup('F_radio').getSelected(), 'Option 3');
});

test('a default value Helvetica cannot draw does not fail the write', async () => {
  const { bytes } = await applyFormFields(await blankPdf(), [{ id: 'a', kind: 'text', name: 'CJK', pageIndex: 0, x: 0.1, y: 0.1, w: 0.3, h: 0.04, defaultValue: '你好' }]);
  const doc = await PDFDocument.load(bytes);
  assert.equal(doc.getForm().getTextField('CJK').getText(), '你好');
});

// ── detector ─────────────────────────────────────────────────────────────────
const PW = 612, PH = 792;
function canvas() {
  const g = new Uint8Array(PW * PH).fill(255);
  const rect = (x: number, y: number, w: number, h: number) => { for (let yy = y; yy < y + h; yy++) for (let xx = x; xx < x + w; xx++) g[yy * PW + xx] = 0; };
  const box = (x: number, y: number, w: number, h: number, t = 1) => { rect(x, y, w, t); rect(x, y + h - t, w, t); rect(x, y, t, h); rect(x + w - t, y, t, h); };
  return { g, rect, box };
}
const fr = (x: number, y: number, w: number, h: number) => ({ x: x / PW, y: y / PH, w: w / PW, h: h / PH });

test('detectFields finds lines, boxes and checkboxes with their labels', () => {
  const { g, rect, box } = canvas();
  rect(150, 110, 220, 1); // "Full name: ________"
  box(100, 200, 12, 12); // ☐ I agree
  box(150, 300, 200, 24); // [ Date of birth ]
  box(100, 420, 300, 80); // Address (label above)
  rect(60, 600, 300, 1); // a rule right under a heading → not a field
  rect(60, 700, 80, 1); // underlined word "Important" → not a field
  const runs = [
    { text: 'Full name:', frac: fr(80, 98, 66, 12) },
    { text: 'I agree to the terms', frac: fr(118, 201, 110, 10) },
    { text: 'Date of birth', frac: fr(70, 306, 74, 12) },
    { text: 'Address', frac: fr(100, 402, 50, 12) },
    { text: 'Section heading', frac: fr(60, 586, 120, 13) },
    { text: 'Important', frac: fr(60, 688, 80, 11) },
  ];
  const out = detectFields({ gray: g, width: PW, height: PH, pageWidthPt: PW, pageHeightPt: PH, runs });
  const summary = out.map((p) => `${p.kind}:${p.label}`);
  assert.deepEqual(summary, ['text:Full name', 'checkbox:I agree to the terms', 'date:Date of birth', 'multiline:Address'], JSON.stringify(summary));
  const line = out[0];
  near(line.x, 150 / PW, 1e-9);
  assert.ok(line.y + line.h <= 110 / PH + 1e-9 && line.h > 0.01, 'line field sits just above the line');
  const cb = out[1];
  near(cb.w * PW, 10, 1e-6); // inside the 1px border
});

test('detectFields: underscores in the label run, scaled render, existing fields', () => {
  const S = 1.5;
  const W = Math.round(PW * S), H = Math.round(PH * S);
  const g = new Uint8Array(W * H).fill(255);
  for (let x = Math.round(200 * S); x < Math.round(400 * S); x++) for (let y = Math.round(150 * S); y < Math.round(150 * S) + 2; y++) g[y * W + x] = 0;
  for (let x = Math.round(200 * S); x < Math.round(400 * S); x++) for (let y = Math.round(250 * S); y < Math.round(250 * S) + 2; y++) g[y * W + x] = 0;
  const runs = [
    { text: 'Email: ______________________', frac: fr(150, 140, 250, 12) },
    { text: 'Phone ____________', frac: fr(150, 240, 250, 12) },
  ];
  const existing = [fr(200, 235, 200, 15)];
  const out = detectFields({ gray: g, width: W, height: H, pageWidthPt: PW, pageHeightPt: PH, runs, existing });
  assert.equal(out.length, 1, 'the phone line is already a field');
  assert.equal(out[0].label, 'Email');
  assert.equal(out[0].kind, 'text');
});

test('detectFields ignores tables (grids) and big frames', () => {
  const { g, rect, box } = canvas();
  box(5, 5, PW - 10, PH - 10, 2); // page frame
  box(100, 100, 300, 120); // table: outline + inner rules
  rect(100, 140, 300, 1);
  rect(100, 180, 300, 1);
  rect(250, 100, 1, 120);
  assert.deepEqual(detectFields({ gray: g, width: PW, height: PH, pageWidthPt: PW, pageHeightPt: PH, runs: [] }), []);
});

test('label helpers', () => {
  assert.equal(cleanLabel('  Name:  '), 'Name');
  assert.equal(cleanLabel('Phone *'), 'Phone');
  assert.equal(kindFromLabel('Signature of applicant', 'text'), 'signature');
  assert.equal(kindFromLabel('D.O.B', 'text'), 'date');
  assert.equal(kindFromLabel('Date', 'checkbox'), 'checkbox');
  const p = textPieces([{ text: 'Name ____ Date ____', frac: { x: 0, y: 0, w: 1, h: 0.1 } }]);
  assert.deepEqual(p.map((x) => x.text.trim()), ['Name', 'Date']);
  assert.ok(p[1].frac.x > 0.4 && p[1].frac.x < 0.6);
  const gray = rgbaToGray(new Uint8Array([0, 0, 0, 255, 255, 255, 255, 255, 0, 0, 0, 0]), 3, 1);
  assert.deepEqual([...gray], [0, 255, 255], 'transparent = paper');
});
