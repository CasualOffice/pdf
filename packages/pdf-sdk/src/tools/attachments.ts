// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * Attachments — files embedded in the PDF (catalog /Names /EmbeddedFiles name
 * tree, ISO 32000-1 §7.11.4). List, add, extract, delete.
 *
 * The name tree may be split into /Kids (big documents); we read it whole and
 * always write it back as ONE sorted flat /Names array (valid for any size and
 * simplest for every reader). Removing a file also drops it from the catalog's
 * /AF (PDF/A-3 associated files) and garbage-collects the stream, so a deleted
 * attachment is really gone from the saved bytes.
 *
 * File-attachment ANNOTATIONS (paper-clip icons on a page) are listed read-only
 * with their page so the user knows they exist; they're managed in the editor.
 */
import type { PDFDict, PDFDocument, PDFObject, PDFRef } from 'pdf-lib';
import { loadPdf, savePdf, collectGarbage } from './pageedit-util.ts';

export interface AttachmentInfo {
  /** Name-tree key (unique). */
  key: string;
  /** Display file name (/UF, then /F, then the key). */
  name: string;
  /** Size in bytes (from /Params /Size, or the decoded stream). */
  size: number | null;
  mimeType: string | null;
  description: string | null;
  modified: Date | null;
  /** Set for page-level (annotation) attachments: 1-based page. Read-only. */
  page?: number;
}

type Lib = typeof import('pdf-lib');

interface Entry { key: string; spec: PDFObject }

function readTree(doc: PDFDocument, lib: Lib): Entry[] {
  const { PDFName, PDFDict, PDFArray, PDFString, PDFHexString } = lib;
  const root = doc.catalog.lookupMaybe(PDFName.of('Names'), PDFDict)?.lookupMaybe(PDFName.of('EmbeddedFiles'), PDFDict);
  const out: Entry[] = [];
  const seen = new Set<PDFDict>();
  const walk = (node: PDFDict | undefined, depth: number) => {
    if (!node || depth > 32 || seen.has(node)) return;
    seen.add(node);
    const names = node.lookupMaybe(PDFName.of('Names'), PDFArray);
    if (names) {
      for (let i = 0; i + 1 < names.size(); i += 2) {
        const k = names.lookup(i);
        const key = k instanceof PDFString || k instanceof PDFHexString ? k.decodeText() : null;
        if (key != null) out.push({ key, spec: names.get(i + 1) });
      }
    }
    const kids = node.lookupMaybe(PDFName.of('Kids'), PDFArray);
    if (kids) for (let i = 0; i < kids.size(); i++) walk(kids.lookupMaybe(i, PDFDict), depth + 1);
  };
  walk(root, 0);
  return out;
}

function writeTree(doc: PDFDocument, lib: Lib, entries: Entry[]): void {
  const { PDFName, PDFDict, PDFHexString } = lib;
  let names = doc.catalog.lookupMaybe(PDFName.of('Names'), PDFDict);
  if (!entries.length) {
    names?.delete(PDFName.of('EmbeddedFiles'));
    if (names && names.keys().length === 0) doc.catalog.delete(PDFName.of('Names'));
    return;
  }
  if (!names) { names = doc.context.obj({}); doc.catalog.set(PDFName.of('Names'), names); }
  // Name-tree keys are compared as byte strings; sort by UTF-16 code units of
  // the text form, which matches for the common (ASCII) case.
  const sorted = [...entries].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  const flat: PDFObject[] = [];
  for (const e of sorted) flat.push(PDFHexString.fromText(e.key), e.spec);
  names.set(PDFName.of('EmbeddedFiles'), doc.context.obj({ Names: doc.context.obj(flat) }));
}

function specInfo(doc: PDFDocument, lib: Lib, key: string, specObj: PDFObject): AttachmentInfo {
  const { PDFName, PDFDict, PDFString, PDFHexString, PDFNumber, PDFStream } = lib;
  const spec = doc.context.lookup(specObj);
  const text = (o: PDFObject | undefined) => (o instanceof PDFString || o instanceof PDFHexString ? o.decodeText() : null);
  const info: AttachmentInfo = { key, name: key, size: null, mimeType: null, description: null, modified: null };
  if (!(spec instanceof PDFDict)) return info;
  info.name = text(spec.lookup(PDFName.of('UF'))) || text(spec.lookup(PDFName.of('F'))) || key;
  info.description = text(spec.lookup(PDFName.of('Desc')));
  const ef = spec.lookupMaybe(PDFName.of('EF'), PDFDict);
  const stream = ef ? (ef.lookup(PDFName.of('UF')) ?? ef.lookup(PDFName.of('F'))) : undefined;
  if (stream instanceof PDFStream) {
    const st = stream.dict.lookupMaybe(PDFName.of('Subtype'), PDFName);
    info.mimeType = st ? st.decodeText().replace(/#2F/gi, '/') : null;
    const params = stream.dict.lookupMaybe(PDFName.of('Params'), PDFDict);
    const size = params?.lookupMaybe(PDFName.of('Size'), PDFNumber);
    info.size = size ? size.asNumber() : null;
    const mod = params ? text(params.lookup(PDFName.of('ModDate'))) : null;
    info.modified = mod ? parsePdfDate(mod) : null;
  }
  return info;
}

/** "D:20240102030405Z" → Date (lenient). */
export function parsePdfDate(s: string): Date | null {
  const m = /^D?:?(\d{4})(\d{2})?(\d{2})?(\d{2})?(\d{2})?(\d{2})?/.exec(s.trim());
  if (!m) return null;
  const d = new Date(Date.UTC(+m[1]!, (+(m[2] ?? 1)) - 1, +(m[3] ?? 1), +(m[4] ?? 0), +(m[5] ?? 0), +(m[6] ?? 0)));
  return Number.isNaN(d.getTime()) ? null : d;
}

/** List document-level attachments + page-level attachment annotations. */
export async function listAttachments(src: Uint8Array): Promise<AttachmentInfo[]> {
  const lib = await import('pdf-lib');
  const doc = await loadPdf(src);
  const out = readTree(doc, lib).map((e) => specInfo(doc, lib, e.key, e.spec));
  const { PDFName, PDFDict } = lib;
  doc.getPages().forEach((p, i) => {
    const annots = p.node.Annots();
    for (let k = 0; annots && k < annots.size(); k++) {
      const a = annots.lookupMaybe(k, PDFDict);
      if (a?.lookupMaybe(PDFName.of('Subtype'), PDFName)?.asString() !== '/FileAttachment') continue;
      const fs = a.get(PDFName.of('FS'));
      if (!fs) continue;
      out.push({ ...specInfo(doc, lib, `page-${i + 1}-${k}`, fs), page: i + 1 });
    }
  });
  return out;
}

/** Decoded bytes of an attachment (document-level `key`, or a page entry's key). */
export async function extractAttachment(src: Uint8Array, key: string): Promise<{ name: string; bytes: Uint8Array; mimeType: string | null }> {
  const lib = await import('pdf-lib');
  const { PDFName, PDFDict, PDFStream, PDFRawStream, decodePDFRawStream } = lib;
  const doc = await loadPdf(src);
  let specObj: PDFObject | undefined = readTree(doc, lib).find((e) => e.key === key)?.spec;
  const pm = /^page-(\d+)-(\d+)$/.exec(key);
  if (!specObj && pm) {
    const page = doc.getPages()[+pm[1]! - 1];
    specObj = page?.node.Annots()?.lookupMaybe(+pm[2]!, PDFDict)?.get(PDFName.of('FS'));
  }
  if (!specObj) throw new Error('That attachment is no longer in the document.');
  const info = specInfo(doc, lib, key, specObj);
  const spec = doc.context.lookup(specObj);
  const ef = spec instanceof PDFDict ? spec.lookupMaybe(PDFName.of('EF'), PDFDict) : undefined;
  const stream = ef ? (ef.lookup(PDFName.of('UF')) ?? ef.lookup(PDFName.of('F'))) : undefined;
  if (!(stream instanceof PDFStream)) throw new Error('This attachment is only a link to an outside file — there is nothing stored in the PDF to save.');
  let bytes: Uint8Array;
  try {
    bytes = stream instanceof PDFRawStream ? decodePDFRawStream(stream).decode() : stream.getContents();
  } catch {
    throw new Error(`“${info.name}” is stored in a format this app can’t unpack.`);
  }
  return { name: info.name, bytes, mimeType: info.mimeType };
}

export interface NewAttachment { name: string; bytes: Uint8Array; mimeType?: string; description?: string; modified?: Date }

/** Unique key: "a.txt" → "a (2).txt" when taken. */
export function uniqueName(name: string, taken: Set<string>): string {
  if (!taken.has(name)) return name;
  const m = /^(.*?)(\.[^.]*)?$/.exec(name)!;
  for (let k = 2; ; k++) {
    const c = `${m[1]} (${k})${m[2] ?? ''}`;
    if (!taken.has(c)) return c;
  }
}

const pdfDate = (d: Date) => `D:${d.toISOString().replace(/[-:T]/g, '').slice(0, 14)}Z`;

/** Add, and/or delete (by key), document-level attachments in one save. */
export async function updateAttachments(src: Uint8Array, change: { add?: NewAttachment[]; remove?: string[] }): Promise<{ bytes: Uint8Array; added: string[]; removed: number }> {
  const lib = await import('pdf-lib');
  const { PDFName, PDFArray, PDFHexString, PDFString } = lib;
  const doc = await loadPdf(src);
  let entries = readTree(doc, lib);
  const removeKeys = new Set(change.remove ?? []);
  const removedRefs = new Set<string>();
  const before = entries.length;
  entries = entries.filter((e) => {
    if (!removeKeys.has(e.key)) return true;
    if (e.spec instanceof lib.PDFRef) removedRefs.add(e.spec.toString());
    return false;
  });
  const removed = before - entries.length;
  const added: string[] = [];
  const taken = new Set(entries.map((e) => e.key));
  for (const f of change.add ?? []) {
    if (!f.bytes.length) throw new Error(`“${f.name}” is empty, so it wasn’t attached.`);
    const name = uniqueName(f.name.trim() || 'attachment', taken);
    taken.add(name);
    const now = f.modified ?? new Date();
    const streamDict: Record<string, PDFObject> = {
      Type: PDFName.of('EmbeddedFile'),
      Params: doc.context.obj({ Size: f.bytes.length, ModDate: PDFString.of(pdfDate(now)), CreationDate: PDFString.of(pdfDate(now)) }),
    };
    if (f.mimeType) streamDict.Subtype = PDFName.of(f.mimeType);
    const fileRef = doc.context.register(doc.context.flateStream(f.bytes, streamDict));
    const spec: Record<string, PDFObject> = {
      Type: PDFName.of('Filespec'),
      F: PDFHexString.fromText(name),
      UF: PDFHexString.fromText(name),
      EF: doc.context.obj({ F: fileRef, UF: fileRef }),
      AFRelationship: PDFName.of('Unspecified'),
    };
    if (f.description) spec.Desc = PDFHexString.fromText(f.description);
    const specRef = doc.context.register(doc.context.obj(spec));
    entries.push({ key: name, spec: specRef });
    added.push(name);
    const af = doc.catalog.lookupMaybe(PDFName.of('AF'), PDFArray);
    if (af) af.push(specRef);
    else doc.catalog.set(PDFName.of('AF'), doc.context.obj([specRef]));
  }
  // Drop removed specs from /AF too.
  const af = doc.catalog.lookupMaybe(PDFName.of('AF'), PDFArray);
  if (af && removedRefs.size) {
    const keep = af.asArray().filter((o) => !(o instanceof lib.PDFRef && removedRefs.has((o as PDFRef).toString())));
    if (keep.length) doc.catalog.set(PDFName.of('AF'), doc.context.obj(keep));
    else doc.catalog.delete(PDFName.of('AF'));
  }
  writeTree(doc, lib, entries);
  if (removed) await collectGarbage(doc);
  return { bytes: await savePdf(doc), added, removed };
}

