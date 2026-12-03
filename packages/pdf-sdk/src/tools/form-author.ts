// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * Prepare a form — the AcroForm WRITER behind the "Prepare a form" tool
 * (Acrobat's form authoring). Pure bytes in → bytes out over pdf-lib, so it is
 * unit-testable in Node and runs the same in the browser (lazy chunk).
 *
 * The editor keeps new fields as DRAFTS (fractional top-left rects, the same
 * space as redaction marks / extracted text — see extract.ts) while the user
 * places, names and tunes them; `applyFormFields` writes them all in ONE
 * document update, in tab order (a widget's position in the page's /Annots is
 * the order readers tab through when no /Tabs is set — we also set /Tabs /R
 * nowhere, keeping the authored order authoritative).
 *
 * Coordinates are the page's NATIVE orientation relative to its MediaBox (the
 * app viewer renders native — same convention as extract/redact/comments).
 *
 * Field types:
 *  text / multiline / date → /Tx  (date adds Acrobat's AFDate format actions)
 *  checkbox → /Btn            radio → /Btn radio group (one widget per option)
 *  dropdown → /Ch combo       listbox → /Ch list
 *  signature → /Sig (empty signature field, visible placeholder appearance)
 *  button → /Btn push button with a /ResetForm action ("Reset form")
 */
import {
  PDFDocument,
  PDFName,
  PDFHexString,
  PDFString,
  PDFNumber,
  PDFArray,
  PDFDict,
  PDFRef,
  rgb,
  type PDFPage,
  type PDFForm,
} from 'pdf-lib';

import {
  sanitizeName, uniqueName, fracToUser, userToFrac, radioLayout, validateDrafts,
  type DraftField, type Box,
} from './form-fields.ts';

export * from './form-fields.ts';
const BORDER = rgb(0.55, 0.6, 0.7);
const FILL = rgb(1, 1, 1);
const INK = rgb(0, 0, 0);

function setTooltip(dict: PDFDict, tip?: string) {
  if (tip && tip.trim()) dict.set(PDFName.of('TU'), PDFHexString.fromText(tip.trim()));
}

/** Acrobat-compatible date format/keystroke actions (yyyy-mm-dd). */
function addDateActions(doc: PDFDocument, dict: PDFDict) {
  const ctx = doc.context;
  const js = (s: string) => ctx.obj({ S: 'JavaScript', JS: PDFString.of(s) });
  dict.set(
    PDFName.of('AA'),
    ctx.obj({
      K: js('AFDate_KeystrokeEx("yyyy-mm-dd");'),
      F: js('AFDate_FormatEx("yyyy-mm-dd");'),
    }),
  );
}

/** An empty signature field (/FT /Sig) — merged field + widget dict with a
 *  visible placeholder appearance (pale box, border, a baseline + "Sign here"). */
function addSignatureField(doc: PDFDocument, form: PDFForm, page: PDFPage, name: string, box: Box, d: DraftField) {
  const ctx = doc.context;
  const { width: w, height: h } = box;
  const helv = ctx.obj({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica', Encoding: 'WinAnsiEncoding' });
  const fs = Math.max(6, Math.min(9, h * 0.22));
  const ops = [
    'q 0.96 0.97 1 rg 0 0 ' + `${w} ${h}` + ' re f Q',
    `q 0.55 0.6 0.7 RG 1 w 0.5 0.5 ${w - 1} ${h - 1} re S Q`,
    `q 0.55 0.6 0.7 RG 0.75 w 6 ${Math.min(h * 0.3, 10)} m ${w - 6} ${Math.min(h * 0.3, 10)} l S Q`,
    `BT /Helv ${fs.toFixed(2)} Tf 0.45 0.5 0.6 rg 7 ${(Math.min(h * 0.3, 10) + 3).toFixed(2)} Td (Sign here) Tj ET`,
  ].join('\n');
  const ap = ctx.register(ctx.stream(ops, { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, w, h], Resources: { Font: { Helv: helv } } }));
  const flags = (d.required ? 2 : 0) | (d.readOnly ? 1 : 0);
  const fieldDict = ctx.obj({
    Type: 'Annot',
    Subtype: 'Widget',
    FT: 'Sig',
    Rect: [box.x, box.y, box.x + w, box.y + h],
    F: 4,
    P: page.ref,
    AP: { N: ap },
    MK: { BC: [0.55, 0.6, 0.7], BG: [0.96, 0.97, 1] },
    ...(flags ? { Ff: flags } : {}),
  });
  fieldDict.set(PDFName.of('T'), PDFHexString.fromText(name));
  setTooltip(fieldDict, d.tooltip || 'Signature');
  const ref = ctx.register(fieldDict);
  page.node.addAnnot(ref);
  form.acroForm.addField(ref);
}

function drawLabel(page: PDFPage, text: string, x: number, y: number, size: number, font: import('pdf-lib').PDFFont) {
  try {
    font.encodeText(text); // WinAnsi only — skip labels it can't draw rather than fail the write
    page.drawText(text, { x, y, size, font, color: rgb(0.15, 0.15, 0.15) });
  } catch { /* unencodable label: the option still exists, it just isn't captioned */ }
}

export interface ApplyResult {
  bytes: Uint8Array;
  /** Final names written (after de-duplication against the document), in tab order. */
  names: string[];
  /** Drafts whose name had to change (collided with an existing field). */
  renamed: { from: string; to: string }[];
}

/**
 * Write the drafts as real AcroForm fields, in the given order (= tab order).
 * Existing fields are untouched. Names colliding with an existing field get a
 * numeric suffix (reported in `renamed`).
 */
export async function applyFormFields(src: Uint8Array, drafts: DraftField[]): Promise<ApplyResult> {
  const doc = await PDFDocument.load(src, { updateMetadata: false });
  const form = doc.getForm();
  const pages = doc.getPages();
  const taken = new Set(form.getFields().map((f) => f.getName()));
  const helv = await doc.embedFont('Helvetica');
  const names: string[] = [];
  const renamed: { from: string; to: string }[] = [];
  const errs = validateDrafts(drafts, [], pages.length);
  if (errs.length) throw new Error(errs[0]);

  for (const d of drafts) {
    const page = pages[d.pageIndex];
    const want = sanitizeName(d.name);
    const name = uniqueName(want, taken);
    if (name !== want) renamed.push({ from: want, to: name });
    taken.add(name);
    names.push(name);
    const box = fracToUser(page.getMediaBox(), d);
    // pdf-lib grows a widget's /Rect by half its border width on every side —
    // inset by that so the written field covers exactly the drafted rect.
    const look = { x: box.x + 0.5, y: box.y + 0.5, width: Math.max(1, box.width - 1), height: Math.max(1, box.height - 1), borderColor: BORDER, borderWidth: 1, backgroundColor: FILL, textColor: INK };
    const opts = (d.options ?? []).map((o) => o.trim()).filter(Boolean);
    const def = d.defaultValue?.trim() ?? '';

    switch (d.kind) {
      case 'text':
      case 'multiline':
      case 'date': {
        const f = form.createTextField(name);
        if (d.kind === 'multiline') f.enableMultiline();
        f.addToPage(page, look);
        // After addToPage: setText only marks the appearance dirty (it is built
        // at save, where an unencodable default falls back to NeedAppearances).
        if (def) f.setText(def);
        if (d.fontSize && d.fontSize > 0) f.setFontSize(d.fontSize);
        if (def) f.acroField.dict.set(PDFName.of('DV'), PDFHexString.fromText(def));
        if (d.kind === 'date') addDateActions(doc, f.acroField.dict);
        if (d.required) f.enableRequired();
        if (d.readOnly) f.enableReadOnly();
        setTooltip(f.acroField.dict, d.tooltip || (d.kind === 'date' ? 'Date (yyyy-mm-dd)' : ''));
        break;
      }
      case 'checkbox': {
        const f = form.createCheckBox(name);
        f.addToPage(page, look);
        const on = /^(checked|yes|true|on|1)$/i.test(def);
        if (on) {
          f.check();
          f.acroField.dict.set(PDFName.of('DV'), PDFName.of('Yes'));
        }
        if (d.required) f.enableRequired();
        if (d.readOnly) f.enableReadOnly();
        setTooltip(f.acroField.dict, d.tooltip);
        break;
      }
      case 'radio': {
        const f = form.createRadioGroup(name);
        const layout = radioLayout(box, opts.length);
        opts.forEach((o, i) => {
          const L = layout[i];
          f.addOptionToPage(o, page, { ...look, ...L.button });
          drawLabel(page, o, L.labelX, L.labelY, Math.min(10, Math.max(6, L.size * 0.8)), helv);
        });
        if (def && opts.includes(def)) {
          f.select(def);
          f.acroField.dict.set(PDFName.of('DV'), f.acroField.dict.get(PDFName.of('V')) ?? PDFName.of(def));
        }
        if (d.required) f.enableRequired();
        if (d.readOnly) f.enableReadOnly();
        setTooltip(f.acroField.dict, d.tooltip);
        break;
      }
      case 'dropdown':
      case 'listbox': {
        const f = d.kind === 'dropdown' ? form.createDropdown(name) : form.createOptionList(name);
        f.setOptions(opts);
        if (def && opts.includes(def)) {
          f.select(def);
          f.acroField.dict.set(PDFName.of('DV'), PDFHexString.fromText(def));
        }
        f.addToPage(page, look);
        if (d.fontSize && d.fontSize > 0) f.setFontSize(d.fontSize);
        if (d.required) f.enableRequired();
        if (d.readOnly) f.enableReadOnly();
        setTooltip(f.acroField.dict, d.tooltip);
        break;
      }
      case 'button': {
        const f = form.createButton(name);
        f.addToPage(def || 'Reset form', page, { ...look, backgroundColor: rgb(0.93, 0.94, 0.97) });
        if (d.fontSize && d.fontSize > 0) f.setFontSize(d.fontSize);
        // Push button → "Reset form" (clears every field to its default /DV).
        for (const w of f.acroField.getWidgets()) w.dict.set(PDFName.of('A'), doc.context.obj({ S: 'ResetForm' }));
        if (d.readOnly) f.enableReadOnly();
        setTooltip(f.acroField.dict, d.tooltip || 'Reset the form');
        break;
      }
      case 'signature':
        addSignatureField(doc, form, page, name, box, d);
        break;
    }
  }
  // Appearances: pdf-lib builds them with Helvetica (WinAnsi). A default value it
  // can't encode (CJK/emoji) must not fail the whole write — let the reader draw.
  let bytes: Uint8Array;
  try {
    bytes = await doc.save({ updateFieldAppearances: true });
  } catch {
    form.acroForm.dict.set(PDFName.of('NeedAppearances'), doc.context.obj(true));
    bytes = await doc.save({ updateFieldAppearances: false });
  }
  return { bytes, names, renamed };
}

/** An AcroForm widget already in the document (shown as a locked outline while
 *  authoring, and used to keep names unique / skip already-covered areas). */
export interface ExistingWidget {
  name: string;
  /** /FT-derived kind (best effort). */
  type: 'text' | 'checkbox' | 'radio' | 'choice' | 'button' | 'signature' | 'unknown';
  pageIndex: number;
  x: number;
  y: number;
  w: number;
  h: number;
}

function inheritable(dict: PDFDict, key: string): unknown {
  let d: PDFDict | undefined = dict;
  for (let i = 0; d && i < 16; i++) {
    const v = d.get(PDFName.of(key));
    if (v !== undefined) return v;
    const p: unknown = d.lookup(PDFName.of('Parent'));
    d = p instanceof PDFDict ? p : undefined;
  }
  return undefined;
}

/** List every widget of the document's AcroForm fields with its page + rect. */
export async function listFieldWidgets(src: Uint8Array): Promise<ExistingWidget[]> {
  const doc = await PDFDocument.load(src, { updateMetadata: false });
  const pages = doc.getPages();
  // annot ref → page index
  const pageOf = new Map<string, number>();
  pages.forEach((p, i) => {
    const annots = p.node.lookup(PDFName.of('Annots'));
    if (annots instanceof PDFArray) for (let k = 0; k < annots.size(); k++) {
      const r = annots.get(k);
      if (r instanceof PDFRef) pageOf.set(r.toString(), i);
    }
  });
  const out: ExistingWidget[] = [];
  for (const field of doc.getForm().getFields()) {
    const ft = inheritable(field.acroField.dict, 'FT');
    const ff = inheritable(field.acroField.dict, 'Ff');
    const flags = ff instanceof PDFNumber ? ff.asNumber() : 0;
    const ftName = ft instanceof PDFName ? ft.asString() : '';
    const type: ExistingWidget['type'] =
      ftName === '/Tx' ? 'text'
        : ftName === '/Ch' ? 'choice'
          : ftName === '/Sig' ? 'signature'
            : ftName === '/Btn' ? (flags & (1 << 16) ? 'button' : flags & (1 << 15) ? 'radio' : 'checkbox')
              : 'unknown';
    for (const w of field.acroField.getWidgets()) {
      const ref = doc.context.getObjectRef(w.dict);
      let pageIndex = ref ? pageOf.get(ref.toString()) : undefined;
      if (pageIndex === undefined) {
        const p = w.P();
        if (p) pageIndex = pages.findIndex((pg) => pg.ref === p || pg.ref.toString() === p.toString());
      }
      if (pageIndex === undefined || pageIndex < 0) continue;
      const r = w.getRectangle();
      const f = userToFrac(pages[pageIndex].getMediaBox(), r);
      out.push({ name: field.getName(), type, pageIndex, ...f });
    }
  }
  return out;
}
