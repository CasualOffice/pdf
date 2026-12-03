// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * Flatten — draw form fields and/or annotations INTO the page content so they
 * can no longer be changed (or removed by a reader). Permanent in the saved
 * file; any existing digital signature is invalidated (full rewrite).
 *
 * - Forms: pdf-lib `form.flatten()` (each widget's appearance is drawn into the
 *   page, the field is removed); the empty /AcroForm (+ /XFA) is then dropped.
 * - Annotations: each visible markup annotation's normal appearance stream
 *   (/AP /N, honouring /AS for state dictionaries) is drawn as a Form XObject at
 *   its /Rect per ISO 32000-1 §12.5.5 (BBox transformed by /Matrix, then fitted
 *   to /Rect), and the annotation is removed. Links are KEPT (they're
 *   navigation, not content). Annotations without an appearance stream can't be
 *   drawn faithfully and are left in place (reported as `kept`).
 */
import type { PDFDocument, PDFArray as PDFArrayT, PDFDict as PDFDictT, PDFRef as PDFRefT } from 'pdf-lib';
import { loadPdf, savePdf, countSignatures, collectGarbage } from './pageedit-util.ts';

export interface FlattenReport {
  fields: number;
  annotations: number;
  /** Annotations that can't be flattened (no appearance) — kept as-is. */
  noAppearance: number;
  signatures: number;
}

export interface FlattenOptions { forms: boolean; annotations: boolean }

export interface FlattenResult {
  bytes: Uint8Array;
  fields: number;
  annotations: number;
  kept: number;
}

const SKIP = new Set(['Link', 'Popup', 'Widget']);
const HIDDEN = 2 | 32; // /F Hidden | NoView

type Lib = typeof import('pdf-lib');

interface AnnotInfo { ref: PDFRefT | null; dict: PDFDictT; subtype: string; hidden: boolean; ap: PDFRefT | null }

function annotsOf(lib: Lib, doc: PDFDocument, pageIdx: number): AnnotInfo[] {
  const { PDFName, PDFDict, PDFArray, PDFRef, PDFStream, PDFNumber } = lib;
  const page = doc.getPages()[pageIdx];
  const arr = page.node.lookupMaybe(PDFName.of('Annots'), PDFArray);
  if (!arr) return [];
  const out: AnnotInfo[] = [];
  for (let i = 0; i < arr.size(); i++) {
    const raw = arr.get(i);
    const dict = arr.lookupMaybe(i, PDFDict);
    if (!dict) continue;
    const subtype = dict.lookupMaybe(PDFName.of('Subtype'), PDFName)?.decodeText() ?? '';
    const flags = dict.lookupMaybe(PDFName.of('F'), PDFNumber)?.asNumber() ?? 0;
    let ap: PDFRefT | null = null;
    const apDict = dict.lookupMaybe(PDFName.of('AP'), PDFDict);
    if (apDict) {
      let n = apDict.get(PDFName.of('N'));
      const nResolved = apDict.lookup(PDFName.of('N'));
      if (nResolved instanceof PDFDict && !(nResolved instanceof PDFStream)) {
        const as = dict.lookupMaybe(PDFName.of('AS'), PDFName);
        n = as ? nResolved.get(as) : undefined;
      }
      if (n instanceof PDFRef && doc.context.lookup(n) instanceof PDFStream) ap = n;
      else if (n instanceof PDFStream) ap = doc.context.register(n);
    }
    out.push({ ref: raw instanceof PDFRef ? raw : null, dict, subtype, hidden: (flags & HIDDEN) !== 0, ap });
  }
  return out;
}

export async function inspectFlatten(src: Uint8Array): Promise<FlattenReport> {
  const lib = await import('pdf-lib');
  const doc = await loadPdf(src);
  let fields = 0;
  try { fields = doc.getForm().getFields().length; } catch { fields = 0; }
  let annotations = 0, noAppearance = 0;
  doc.getPages().forEach((_, i) => {
    for (const a of annotsOf(lib, doc, i)) {
      if (SKIP.has(a.subtype) || a.hidden) continue;
      if (a.ap) annotations++; else noAppearance++;
    }
  });
  return { fields, annotations, noAppearance, signatures: await countSignatures(doc) };
}

/** Number list of an array entry (BBox / Matrix / Rect), or null. */
function nums(lib: Lib, d: PDFDictT, key: string): number[] | null {
  const a = d.lookupMaybe(lib.PDFName.of(key), lib.PDFArray);
  if (!a) return null;
  const out: number[] = [];
  for (let i = 0; i < a.size(); i++) {
    const n = a.lookupMaybe(i, lib.PDFNumber);
    if (!n) return null;
    out.push(n.asNumber());
  }
  return out;
}

/** Pure: the `cm` that places a form XObject (BBox, Matrix) onto `rect` (§12.5.5). */
export function appearanceMatrix(bbox: number[], matrix: number[] | null, rect: number[]): [number, number, number, number, number, number] | null {
  const [a, b, c, d, e, f] = matrix && matrix.length === 6 ? matrix : [1, 0, 0, 1, 0, 0];
  const corners = [[bbox[0], bbox[1]], [bbox[2], bbox[1]], [bbox[0], bbox[3]], [bbox[2], bbox[3]]].map(([x, y]) => [a * x + c * y + e, b * x + d * y + f]);
  const tx0 = Math.min(...corners.map((p) => p[0])), tx1 = Math.max(...corners.map((p) => p[0]));
  const ty0 = Math.min(...corners.map((p) => p[1])), ty1 = Math.max(...corners.map((p) => p[1]));
  const rx0 = Math.min(rect[0], rect[2]), rx1 = Math.max(rect[0], rect[2]);
  const ry0 = Math.min(rect[1], rect[3]), ry1 = Math.max(rect[1], rect[3]);
  if (tx1 - tx0 < 1e-6 || ty1 - ty0 < 1e-6) return null;
  const sx = (rx1 - rx0) / (tx1 - tx0), sy = (ry1 - ry0) / (ty1 - ty0);
  return [sx, 0, 0, sy, rx0 - tx0 * sx, ry0 - ty0 * sy];
}

function flattenAnnotations(lib: Lib, doc: PDFDocument, what: { markup: boolean; widgets: boolean }): { drawn: number; kept: number } {
  const { PDFName, PDFStream, pushGraphicsState, popGraphicsState, concatTransformationMatrix, drawObject } = lib;
  let drawn = 0, kept = 0;
  doc.getPages().forEach((page, i) => {
    const list = annotsOf(lib, doc, i);
    if (!page.node.has(PDFName.of('Annots'))) return; // (list may be empty yet Annots hold dangling refs)
    const keep: AnnotInfo[] = [];
    for (const a of list) {
      const isWidget = a.subtype === 'Widget';
      if (a.subtype === 'Link' || (isWidget ? !what.widgets : !what.markup)) { keep.push(a); continue; }
      if (a.subtype === 'Popup') continue; // dropped with their parent markup
      if (a.hidden) continue; // invisible: nothing to draw, just remove
      const stream = a.ap ? doc.context.lookup(a.ap) : undefined;
      const rect = nums(lib, a.dict, 'Rect');
      if (!(stream instanceof PDFStream) || !rect) { keep.push(a); kept++; continue; }
      const sd = stream.dict;
      const bbox = nums(lib, sd, 'BBox');
      const cm = bbox ? appearanceMatrix(bbox, nums(lib, sd, 'Matrix'), rect) : null;
      if (!cm) continue; // degenerate appearance: draws nothing
      sd.set(PDFName.of('Type'), PDFName.of('XObject'));
      sd.set(PDFName.of('Subtype'), PDFName.of('Form'));
      const name = page.node.newXObject('Flat', a.ap!);
      page.pushOperators(pushGraphicsState(), concatTransformationMatrix(...cm), drawObject(name), popGraphicsState());
      drawn++;
    }
    const next = doc.context.obj([]) as PDFArrayT;
    for (const k of keep) next.push(k.ref ?? k.dict);
    if (keep.length) page.node.set(PDFName.of('Annots'), next);
    else page.node.delete(PDFName.of('Annots'));
  });
  return { drawn, kept };
}

function dropEmptyAcroForm(lib: Lib, doc: PDFDocument): void {
  const { PDFName, PDFDict, PDFArray } = lib;
  const acro = doc.catalog.lookupMaybe(PDFName.of('AcroForm'), PDFDict);
  if (!acro) return;
  acro.delete(PDFName.of('XFA'));
  acro.delete(PDFName.of('NeedAppearances'));
  const fields = acro.lookupMaybe(PDFName.of('Fields'), PDFArray);
  if (!fields || fields.size() === 0) doc.catalog.delete(PDFName.of('AcroForm'));
}

async function flattenForms(lib: Lib, doc: PDFDocument, repair: boolean): Promise<number> {
  const form = doc.getForm();
  // An INVISIBLE signature (no /AP — the usual approval signature) draws nothing,
  // yet pdf-lib's flatten throws on it, so every signed PDF failed to flatten
  // (compat corpus). Flattening rewrites the file — the signature can't survive
  // it anyway — so such fields are simply removed; visible ones are drawn.
  // (pdf-lib's own removeField also demands an appearance, so unlink by hand.)
  const drop = new Set<string>();
  for (const f of form.getFields()) {
    if (!(f instanceof lib.PDFSignature) || f.acroField.getWidgets().some((w) => w.getAppearances()?.normal)) continue;
    drop.add(f.ref.toString());
    const kids = f.acroField.Kids();
    for (let i = 0; kids && i < kids.size(); i++) drop.add(String(kids.get(i)));
  }
  if (drop.size) {
    const { PDFName, PDFArray } = lib;
    const prune = (arr: import('pdf-lib').PDFArray | undefined) => {
      for (let i = arr ? arr.size() - 1 : -1; i >= 0; i--) if (drop.has(String(arr!.get(i)))) arr!.remove(i);
    };
    prune(form.acroForm.dict.lookupMaybe(PDFName.of('Fields'), PDFArray));
    for (const page of doc.getPages()) prune(page.node.lookupMaybe(PDFName.of('Annots'), PDFArray));
  }
  const fields = form.getFields();
  if (!fields.length) return 0;
  if (repair) {
    // Some producers ship fields without appearances; build defaults first.
    const font = await doc.embedFont(lib.StandardFonts.Helvetica);
    for (const f of fields) {
      try { (f as unknown as { defaultUpdateAppearances?: (font: unknown) => void }).defaultUpdateAppearances?.(font); } catch { /* best effort */ }
    }
  }
  form.flatten({ updateFieldAppearances: !repair });
  return fields.length;
}

export async function flattenPdf(src: Uint8Array, opts: FlattenOptions): Promise<FlattenResult> {
  if (!opts.forms && !opts.annotations) throw new Error('Choose what to flatten: form fields, annotations, or both.');
  const lib = await import('pdf-lib');
  const run = async (repair: boolean): Promise<FlattenResult> => {
    const doc = await loadPdf(src);
    let fields = 0;
    if (opts.forms) {
      fields = await flattenForms(lib, doc, repair);
      dropEmptyAcroForm(lib, doc);
    }
    // Orphan widgets (no field) are part of "forms"; markup is "annotations".
    const { drawn, kept } = flattenAnnotations(lib, doc, { markup: opts.annotations, widgets: opts.forms });
    await collectGarbage(doc);
    return { bytes: await savePdf(doc), fields, annotations: drawn, kept };
  };
  try {
    return await run(false);
  } catch {
    try {
      return await run(true);
    } catch {
      throw new Error('Some form fields in this PDF have no usable appearance, so they couldn’t be flattened. Try filling them in first.');
    }
  }
}
