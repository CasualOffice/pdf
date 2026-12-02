// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * Shared helpers for the page-edit tools (crop / rotate / flatten / clean-up).
 * pdf-lib is imported lazily by every caller so it stays off the initial bundle.
 *
 * Every tool here rewrites the file with pdf-lib `save()` (a full rewrite), so a
 * pre-existing cryptographic signature is invalidated — the panels warn when
 * `countSignatures` > 0.
 */
import type { PDFArray, PDFDocument, PDFObject } from 'pdf-lib';

/** Load bytes with pdf-lib, mapping failures to plain-language errors. Never
 *  touches /Producer or /ModDate (`updateMetadata: false`). */
export async function loadPdf(src: Uint8Array): Promise<PDFDocument> {
  const { PDFDocument } = await import('pdf-lib');
  try {
    return await PDFDocument.load(src, { updateMetadata: false });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (/encrypt/i.test(msg)) throw new Error('This PDF is password-protected or encrypted, so it can’t be changed here.');
    throw new Error('This file couldn’t be read as a PDF. It may be damaged.');
  }
}

/** Save without object streams' surprises: plain rewrite, metadata untouched. */
export async function savePdf(doc: PDFDocument): Promise<Uint8Array> {
  return doc.save({ updateFieldAppearances: false });
}

/**
 * Parse a 1-based page list like "1-3, 5, 8-" (open-ended ranges run to the
 * last page). Returns sorted unique page numbers; throws a plain error message.
 */
export function parsePageRange(text: string, pageCount: number): number[] {
  const out = new Set<number>();
  const parts = text.split(/[,;]+/).map((s) => s.trim()).filter(Boolean);
  if (!parts.length) throw new Error('Enter the pages to use, for example 1-3, 5.');
  for (const part of parts) {
    const m = /^(\d+)?\s*(?:(-|–|to)\s*(\d+)?)?$/i.exec(part);
    if (!m || (!m[1] && !m[3])) throw new Error(`“${part}” isn’t a page or range. Use numbers like 2 or 4-7.`);
    const a = m[1] ? parseInt(m[1], 10) : 1;
    const b = m[2] ? (m[3] ? parseInt(m[3], 10) : pageCount) : a;
    if (a < 1 || b < 1 || a > pageCount || b > pageCount) throw new Error(`Page ${Math.max(a, b) > pageCount ? Math.max(a, b) : Math.min(a, b)} doesn’t exist — this document has ${pageCount} page${pageCount === 1 ? '' : 's'}.`);
    if (a > b) throw new Error(`“${part}” runs backwards. Write it as ${b}-${a}.`);
    for (let p = a; p <= b; p++) out.add(p);
  }
  return [...out].sort((x, y) => x - y);
}

/** Number of signature fields that actually carry a signature value (/V). */
export async function countSignatures(doc: PDFDocument): Promise<number> {
  const lib = await import('pdf-lib');
  const { PDFName } = lib;
  const acro = doc.catalog.lookupMaybe(PDFName.of('AcroForm'), lib.PDFDict);
  if (!acro) return 0;
  let n = 0;
  const walk = (arr: PDFArray | undefined, depth: number) => {
    if (!arr || depth > 32) return;
    for (let i = 0; i < arr.size(); i++) {
      const f = arr.lookupMaybe(i, lib.PDFDict);
      if (!f) continue;
      const ft = f.lookupMaybe(PDFName.of('FT'), PDFName);
      if (ft?.asString() === '/Sig' && f.has(PDFName.of('V'))) n++;
      walk(f.lookupMaybe(PDFName.of('Kids'), lib.PDFArray), depth + 1);
    }
  };
  walk(acro.lookupMaybe(PDFName.of('Fields'), lib.PDFArray), 0);
  return n;
}

/**
 * Drop every indirect object no longer reachable from the trailer. pdf-lib's
 * `save()` writes EVERY object in its context, so without this an "removed"
 * embedded file / script / thumbnail would still ship in the bytes.
 * Returns the number of objects removed.
 */
export async function collectGarbage(doc: PDFDocument): Promise<number> {
  const { PDFRef, PDFDict, PDFArray, PDFStream } = await import('pdf-lib');
  const ctx = doc.context;
  const seen = new Set<string>();
  const stack: PDFObject[] = [];
  const t = ctx.trailerInfo;
  for (const o of [t.Root, t.Info, t.Encrypt, t.ID]) if (o) stack.push(o);
  while (stack.length) {
    const o = stack.pop()!;
    if (o instanceof PDFRef) {
      const key = o.toString();
      if (seen.has(key)) continue;
      seen.add(key);
      const v = ctx.lookup(o);
      if (v) stack.push(v);
    } else if (o instanceof PDFDict) {
      for (const [, v] of o.entries()) stack.push(v);
    } else if (o instanceof PDFArray) {
      for (const v of o.asArray()) stack.push(v);
    } else if (o instanceof PDFStream) {
      stack.push(o.dict);
    }
  }
  let removed = 0;
  for (const [ref] of ctx.enumerateIndirectObjects()) {
    if (!seen.has(ref.toString())) {
      ctx.delete(ref);
      removed++;
    }
  }
  return removed;
}
