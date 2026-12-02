// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * Document properties & clean-up ("remove hidden data").
 *
 * `inspectDocument` reports the editable properties and what hidden data the
 * file carries; `cleanDocument` writes new properties and removes the chosen
 * categories:
 *  - metadata:      the /Info dictionary (producer, dates, …) + XMP streams;
 *  - javascript:    document-level scripts (/Names /JavaScript), every
 *                   JavaScript action reached via /OpenAction, /A, /AA or /Next,
 *                   and XFA (which carries scripts);
 *  - embeddedFiles: /Names /EmbeddedFiles, catalog /AF, FileAttachment annots;
 *  - thumbnails:    page /Thumb images;
 *  - comments:      markup annotations (notes, highlights, drawings, stamps…);
 *                   links and form fields are kept.
 * Unreachable objects are then garbage-collected, so removed data is really
 * gone from the bytes (pdf-lib otherwise writes every object it parsed).
 */
import type { PDFDict, PDFDocument, PDFObject } from 'pdf-lib';
import { loadPdf, savePdf, collectGarbage } from './pageedit-util.ts';

export interface DocProperties { title: string; author: string; subject: string; keywords: string }

export interface HiddenData {
  /** Number of /Info entries (Producer, Creator, dates, …) + XMP streams. */
  metadata: number;
  javascript: number;
  embeddedFiles: number;
  thumbnails: number;
  comments: number;
}

export type HiddenKind = keyof HiddenData;

export interface Inspection { properties: DocProperties; hidden: HiddenData }

const MARKUP = new Set([
  'Text', 'FreeText', 'Line', 'Square', 'Circle', 'Polygon', 'PolyLine', 'Highlight', 'Underline', 'Squiggly',
  'StrikeOut', 'Stamp', 'Caret', 'Ink', 'Popup', 'Sound', 'Redact',
]);

type Lib = typeof import('pdf-lib');

function infoText(lib: Lib, doc: PDFDocument, key: string): string {
  const info = doc.context.lookupMaybe(doc.context.trailerInfo.Info, lib.PDFDict);
  const v = info?.lookup(lib.PDFName.of(key));
  if (v instanceof lib.PDFString || v instanceof lib.PDFHexString) return v.decodeText();
  return '';
}

function isJsAction(lib: Lib, doc: PDFDocument, o: PDFObject | undefined): boolean {
  const d = o instanceof lib.PDFRef ? doc.context.lookup(o) : o;
  if (!(d instanceof lib.PDFDict)) return false;
  return d.lookupMaybe(lib.PDFName.of('S'), lib.PDFName)?.decodeText() === 'JavaScript';
}

/** Visit every dict reachable as an indirect object or nested inside one. */
function forEachDict(lib: Lib, doc: PDFDocument, fn: (d: PDFDict) => void): void {
  const seen = new Set<unknown>();
  const visit = (o: PDFObject | undefined, depth: number) => {
    if (!o || depth > 64 || seen.has(o)) return;
    if (o instanceof lib.PDFStream) { visit(o.dict, depth + 1); return; }
    if (o instanceof lib.PDFDict) {
      seen.add(o);
      fn(o);
      for (const [, v] of o.entries()) if (!(v instanceof lib.PDFRef)) visit(v, depth + 1);
    } else if (o instanceof lib.PDFArray) {
      seen.add(o);
      for (const v of o.asArray()) if (!(v instanceof lib.PDFRef)) visit(v, depth + 1);
    }
  };
  for (const [, obj] of doc.context.enumerateIndirectObjects()) visit(obj, 0);
}

function namesDict(lib: Lib, doc: PDFDocument) {
  return doc.catalog.lookupMaybe(lib.PDFName.of('Names'), lib.PDFDict);
}

/** Count leaf entries of a name tree. */
function nameTreeCount(lib: Lib, node: PDFDict | undefined, depth = 0): number {
  if (!node || depth > 32) return 0;
  const names = node.lookupMaybe(lib.PDFName.of('Names'), lib.PDFArray);
  let n = names ? Math.floor(names.size() / 2) : 0;
  const kids = node.lookupMaybe(lib.PDFName.of('Kids'), lib.PDFArray);
  if (kids) for (let i = 0; i < kids.size(); i++) n += nameTreeCount(lib, kids.lookupMaybe(i, lib.PDFDict), depth + 1);
  return n;
}

const ACTION_KEYS = ['OpenAction', 'A', 'Next'];

function scanAndRemove(lib: Lib, doc: PDFDocument, remove: Partial<Record<HiddenKind, boolean>>): HiddenData {
  const { PDFName, PDFDict, PDFArray } = lib;
  const ctx = doc.context;
  const found: HiddenData = { metadata: 0, javascript: 0, embeddedFiles: 0, thumbnails: 0, comments: 0 };

  // ── Metadata ──
  const info = ctx.lookupMaybe(ctx.trailerInfo.Info, PDFDict);
  if (info) found.metadata += info.keys().length;
  if (remove.metadata && info) for (const k of info.keys()) info.delete(k);

  // ── Names tree: document JavaScript + embedded files ──
  const names = namesDict(lib, doc);
  const jsTree = names?.lookupMaybe(PDFName.of('JavaScript'), PDFDict);
  found.javascript += nameTreeCount(lib, jsTree);
  if (remove.javascript && jsTree) names!.delete(PDFName.of('JavaScript'));
  const efTree = names?.lookupMaybe(PDFName.of('EmbeddedFiles'), PDFDict);
  found.embeddedFiles += nameTreeCount(lib, efTree);
  if (remove.embeddedFiles && efTree) names!.delete(PDFName.of('EmbeddedFiles'));
  if (remove.embeddedFiles) doc.catalog.delete(PDFName.of('AF'));

  // ── XFA (scripted forms) ──
  const acro = doc.catalog.lookupMaybe(PDFName.of('AcroForm'), PDFDict);
  if (acro?.has(PDFName.of('XFA'))) {
    found.javascript++;
    if (remove.javascript) acro.delete(PDFName.of('XFA'));
  }

  // ── Every dict: XMP, JS actions, additional-actions, thumbnails ──
  forEachDict(lib, doc, (d) => {
    const type = d.lookupMaybe(PDFName.of('Type'), PDFName)?.decodeText();
    if (d.has(PDFName.of('Metadata'))) {
      found.metadata++;
      if (remove.metadata) d.delete(PDFName.of('Metadata'));
    }
    for (const k of ACTION_KEYS) {
      if (isJsAction(lib, doc, d.get(PDFName.of(k)))) {
        found.javascript++;
        if (remove.javascript) d.delete(PDFName.of(k));
      }
    }
    const aa = d.lookupMaybe(PDFName.of('AA'), PDFDict);
    if (aa) {
      for (const k of aa.keys()) {
        if (isJsAction(lib, doc, aa.get(k))) {
          found.javascript++;
          if (remove.javascript) aa.delete(k);
        }
      }
      if (remove.javascript && aa.keys().length === 0) d.delete(PDFName.of('AA'));
    }
    if (type === 'Page' && d.has(PDFName.of('Thumb'))) {
      found.thumbnails++;
      if (remove.thumbnails) d.delete(PDFName.of('Thumb'));
    }
  });

  // ── Annotations: comments + file attachments ──
  for (const page of doc.getPages()) {
    const arr = page.node.lookupMaybe(PDFName.of('Annots'), PDFArray);
    if (!arr) continue;
    const keep: PDFObject[] = [];
    for (let i = 0; i < arr.size(); i++) {
      const raw = arr.get(i);
      const a = arr.lookupMaybe(i, PDFDict);
      const sub = a?.lookupMaybe(PDFName.of('Subtype'), PDFName)?.decodeText() ?? '';
      if (sub === 'FileAttachment') {
        found.embeddedFiles++;
        if (remove.embeddedFiles) continue;
      } else if (MARKUP.has(sub)) {
        if (sub !== 'Popup') found.comments++;
        if (remove.comments) continue;
      }
      keep.push(raw);
    }
    if (keep.length !== arr.size()) {
      if (keep.length) page.node.set(PDFName.of('Annots'), ctx.obj(keep));
      else page.node.delete(PDFName.of('Annots'));
    }
  }
  return found;
}

export async function inspectDocument(src: Uint8Array): Promise<Inspection> {
  const lib = await import('pdf-lib');
  const doc = await loadPdf(src);
  const properties: DocProperties = {
    title: infoText(lib, doc, 'Title'),
    author: infoText(lib, doc, 'Author'),
    subject: infoText(lib, doc, 'Subject'),
    keywords: infoText(lib, doc, 'Keywords'),
  };
  return { properties, hidden: scanAndRemove(lib, doc, {}) };
}

export interface CleanOptions {
  /** New properties; an empty string clears that field. Omit to leave as-is. */
  properties?: DocProperties;
  remove: Partial<Record<HiddenKind, boolean>>;
}

export interface CleanResult { bytes: Uint8Array; removed: HiddenData; propertiesChanged: boolean }

export async function cleanDocument(src: Uint8Array, opts: CleanOptions): Promise<CleanResult> {
  const lib = await import('pdf-lib');
  const { PDFName, PDFDict, PDFHexString } = lib;
  const doc = await loadPdf(src);
  const before: DocProperties = {
    title: infoText(lib, doc, 'Title'),
    author: infoText(lib, doc, 'Author'),
    subject: infoText(lib, doc, 'Subject'),
    keywords: infoText(lib, doc, 'Keywords'),
  };
  const found = scanAndRemove(lib, doc, opts.remove);
  const removed: HiddenData = { metadata: 0, javascript: 0, embeddedFiles: 0, thumbnails: 0, comments: 0 };
  for (const k of Object.keys(found) as HiddenKind[]) if (opts.remove[k]) removed[k] = found[k];

  let propertiesChanged = false;
  const props = opts.properties;
  if (props) {
    // The Info dict may have just been emptied (metadata removal) — rewrite the
    // user-visible fields the user kept/typed. pdf-lib creates /Info if absent.
    const info = doc.context.lookupMaybe(doc.context.trailerInfo.Info, PDFDict) ?? (() => {
      const d = doc.context.obj({});
      doc.context.trailerInfo.Info = doc.context.register(d);
      return d;
    })();
    const set = (key: string, value: string) => {
      const v = value.trim();
      if (v) info.set(PDFName.of(key), PDFHexString.fromText(v));
      else info.delete(PDFName.of(key));
    };
    set('Title', props.title);
    set('Author', props.author);
    set('Subject', props.subject);
    set('Keywords', props.keywords);
    propertiesChanged = (['title', 'author', 'subject', 'keywords'] as const).some((k) => props[k].trim() !== before[k].trim());
    // XMP would contradict the new Info values (readers prefer XMP) — drop the
    // document-level XMP when the user changed properties.
    if (propertiesChanged && doc.catalog.has(PDFName.of('Metadata'))) {
      doc.catalog.delete(PDFName.of('Metadata'));
    }
  }

  await collectGarbage(doc);
  return { bytes: await savePdf(doc), removed, propertiesChanged };
}
