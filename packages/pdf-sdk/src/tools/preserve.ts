// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * Page assembly that keeps the DOCUMENT, not just the pages.
 *
 * pdf-lib's `copyPages` copies page objects only. Every tool that builds a new
 * file from pages (split, alternate & mix, batch merge, organize, insert PDF,
 * remove pages) used to lose everything that lives in the catalog: the form
 * stopped working (widgets without an /AcroForm), and bookmarks, named
 * destinations, page labels, attachments, layers, tags, /Lang and metadata
 * were gone. `assemblePdf` builds the new file from (source, page) picks and
 * carries all of that across:
 *
 *  - **AcroForm**: every field with a widget on a kept page (radio groups keep
 *    only their kept widgets), /DR, /DA, /Q, /NeedAppearances, /SigFlags, /CO.
 *    A field name that already exists in the result (merging two forms) is
 *    renamed ("name_2") so the two fields don't merge — reported in `notes`.
 *  - **Outline**: items pointing at kept pages are remapped to the new pages;
 *    items pointing at removed pages are dropped (their kept children move up);
 *    web/other actions are kept; colours, styles and open/closed state too.
 *  - **Named destinations**, **page labels** (the kept pages keep their labels),
 *    **attachments** (/EmbeddedFiles + /AF), **optional content** (/OCProperties),
 *    /Lang, /MarkInfo, /ViewerPreferences, **Info** + **XMP**.
 *  - **Tags** (/StructTreeRoot): the tree is pruned to the kept pages and its
 *    /ParentTree rebuilt (merged sources are renumbered). A page used twice
 *    keeps its tags on the first copy only (reported).
 *  - **Links** to pages that aren't in the result are removed instead of
 *    dragging the removed page into the file as an orphan object.
 *  - **PDF/A**: the result is a rewrite we can't certify, so a pdfaid claim in
 *    the XMP is removed and that is reported — never a false conformance claim.
 *
 * Implementation: one pdf-lib `PDFObjectCopier` per source, PRE-SEEDED so that
 * every removed page (and its annotations) maps to `null`. Anything that still
 * points at a removed page therefore copies as `null` instead of an orphan
 * page, and is cleaned up afterwards. Unreachable objects are garbage-collected
 * before returning, so removed content never ships in the bytes.
 *
 * Pure bytes/objects, no DOM: unit-tested in tools/render-parity/verify-preserve.test.ts.
 */
import type { PDFDocument, PDFDict, PDFObject, PDFRef, PDFPage } from 'pdf-lib';
import { collectGarbage } from './pageedit-util.ts';

type Lib = typeof import('pdf-lib');

/** One output page: page `page` (0-based) of `sources[source]`. */
export interface PagePick {
  source: number;
  page: number;
  /** Degrees added to the page's own /Rotate (multiple of 90). */
  rotate?: number;
}

export interface AssembleOptions {
  /** Copy embedded files (default true). */
  attachments?: boolean;
  /** Document Info + XMP come from this source (default 0). */
  metadataFrom?: number;
}

export interface AssembleResult {
  doc: PDFDocument;
  /** Plain-language notes about structure that could not be kept as-is. */
  notes: string[];
}

interface Src {
  i: number;
  /** Imposed output (N-up / booklet): destinations become [sheet /Fit]. */
  fitOnly?: boolean;
  doc: PDFDocument;
  copier: { copy: <T extends PDFObject>(o: T) => T };
  /** The copier's private ref → copy map (pre-seeded with removed pages → null). */
  seen: Map<PDFObject, PDFObject>;
  pageRefs: PDFRef[];
  /** "n g R" → 0-based source page index. */
  pageIndex: Map<string, number>;
  /** Source page index → out ref of its FIRST copy. */
  firstCopy: Map<number, PDFRef>;
  /** Named destination remap for this source (source name → name in result). */
  nameMap: Map<string, string>;
  tagged: boolean;
}

/**
 * Build a new document from `picks` (in output order), carrying document-level
 * structure from every source. Returns the pdf-lib document (unsaved) + notes.
 */
export async function assemblePdf(sources: PDFDocument[], picks: PagePick[], opts: AssembleOptions = {}): Promise<AssembleResult> {
  const lib = await import('pdf-lib');
  const { PDFDocument, PDFName, PDFPage, degrees } = lib;
  const out = await PDFDocument.create({ updateMetadata: false });
  const notes = new Set<string>();

  const used = new Map<number, Set<number>>();
  for (const p of picks) {
    const n = sources[p.source]?.getPageCount() ?? 0;
    if (p.page < 0 || p.page >= n) throw new Error(`Page ${p.page + 1} doesn't exist in that document.`);
    let s = used.get(p.source);
    if (!s) used.set(p.source, (s = new Set()));
    s.add(p.page);
  }

  // ── Per-source copiers, pre-seeded so removed pages copy as null ──────────
  const srcs: Src[] = sources.map((doc, i) => makeSrc(lib, doc, i, out, used.get(i) ?? new Set<number>()));

  // ── Pages ─────────────────────────────────────────────────────────────────
  const outPages: { page: PDFPage; src: Src; srcPage: number; dup: boolean }[] = [];
  for (const pick of picks) {
    const s = srcs[pick.source]!;
    const first = !s.firstCopy.has(pick.page);
    let ref: PDFRef;
    if (first) {
      ref = s.copier.copy(s.pageRefs[pick.page]!);
      s.firstCopy.set(pick.page, ref);
    } else {
      // A second copy of the same page: a new page dict; nested objects shared.
      const node = s.copier.copy(s.doc.getPage(pick.page).node);
      ref = out.context.register(node);
    }
    const node = out.context.lookup(ref) as PDFPage['node'];
    const page = PDFPage.of(node, ref, out);
    out.addPage(page);
    if (pick.rotate) page.setRotation(degrees((((page.getRotation().angle + pick.rotate) % 360) + 360) % 360));
    outPages.push({ page, src: s, srcPage: pick.page, dup: !first });
  }

  // ── Per page: annotations' /P, duplicate pages, threads ────────────────────
  for (const op of outPages) {
    const node = op.page.node;
    node.delete(PDFName.of('B')); // article beads point into the source's threads
    const annots = node.lookupMaybe(PDFName.of('Annots'), lib.PDFArray);
    if (!annots) continue;
    const keep: PDFObject[] = [];
    for (let k = 0; k < annots.size(); k++) {
      const raw = annots.get(k);
      let a = annots.lookupMaybe(k, lib.PDFDict);
      if (!a) continue;
      if (op.dup) {
        // Widgets belong to ONE page; a repeated page keeps its form fields on
        // the first copy only. Other annotations get their own dict.
        if (a.lookupMaybe(PDFName.of('Subtype'), PDFName)?.asString() === '/Widget') {
          notes.add('Form fields on a page used more than once are kept on its first copy only.');
          continue;
        }
        a = a.clone(out.context);
        a.delete(PDFName.of('Popup'));
        a.delete(PDFName.of('StructParent'));
        keep.push(out.context.register(a));
      } else keep.push(raw);
      a.set(PDFName.of('P'), op.page.ref);
    }
    if (keep.length) node.set(PDFName.of('Annots'), out.context.obj(keep));
    else node.delete(PDFName.of('Annots'));
    if (op.dup) node.delete(PDFName.of('StructParents'));
  }

  carryNamedDests(out, srcs, lib);

  // ── Links into removed pages are removed (not left pointing at nothing) ───
  for (const op of outPages) {
    const annots = op.page.node.lookupMaybe(PDFName.of('Annots'), lib.PDFArray);
    if (!annots) continue;
    const keep: PDFObject[] = [];
    for (let k = 0; k < annots.size(); k++) {
      const a = annots.lookupMaybe(k, lib.PDFDict);
      if (a && !fixLinkTarget(a, op.src, out, lib)) continue;
      keep.push(annots.get(k));
    }
    if (keep.length !== annots.size()) {
      if (keep.length) op.page.node.set(PDFName.of('Annots'), out.context.obj(keep));
      else op.page.node.delete(PDFName.of('Annots'));
    }
  }

  carryAcroForm(out, srcs, lib, notes);
  carryOutline(out, srcs, lib);
  carryPageLabels(out, outPages, lib);
  if (opts.attachments !== false) carryAttachments(out, srcs, lib);
  else if (srcs.some((s) => readNameTree(s.doc, 'EmbeddedFiles', lib).length)) notes.add('Attached files were not copied into the result.');
  carryOptionalContent(out, srcs, lib);
  const tagsKept = carryStructTree(out, srcs, outPages, lib, notes);
  carryCatalogAndMetadata(out, srcs, opts.metadataFrom ?? 0, tagsKept, lib, notes);

  await collectGarbage(out);
  return { doc: out, notes: [...notes] };
}

function makeSrc(lib: Lib, doc: PDFDocument, i: number, out: PDFDocument, keep: Set<number>): Src {
  const { PDFName, PDFNull, PDFRef } = lib;
  const copier = lib.PDFObjectCopier.for(doc.context, out.context) as unknown as Src['copier'] & { traversedObjects?: Map<PDFObject, PDFObject> };
  const seen = copier.traversedObjects;
  if (!(seen instanceof Map)) throw new Error('Unsupported pdf-lib version (PDFObjectCopier internals changed).');
  const pages = doc.getPages();
  const pageRefs = pages.map((p) => p.ref);
  const pageIndex = new Map(pageRefs.map((r, k) => [r.toString(), k]));
  // Never drag the source's page tree, tag tree or outline in through a
  // back-reference (/P of a struct element, /Parent …): those are rebuilt.
  for (const key of ['Pages', 'StructTreeRoot', 'Outlines']) {
    const r = doc.catalog.get(PDFName.of(key));
    if (r instanceof PDFRef) seen.set(r, PDFNull);
  }
  pages.forEach((p, k) => {
    if (keep.has(k)) return;
    seen.set(p.ref, PDFNull);
    const annots = p.node.lookupMaybe(PDFName.of('Annots'), lib.PDFArray);
    for (let a = 0; annots && a < annots.size(); a++) {
      const r = annots.get(a);
      if (r instanceof PDFRef) seen.set(r, PDFNull);
    }
  });
  return {
    i, doc, copier, seen, pageRefs, pageIndex, firstCopy: new Map(), nameMap: new Map(),
    tagged: !!doc.catalog.lookupMaybe(PDFName.of('StructTreeRoot'), lib.PDFDict),
  };
}

/**
 * Imposed output (N-up, booklet): `out` already holds the sheets; source page
 * `k` is drawn on sheet `sheetOf[k]`. Carries bookmarks + named destinations
 * (to the sheet, whole-page view), attachments, layers, /Lang, Info and XMP.
 * Form fields are expected to be flattened by the caller; tags and page labels
 * can't map onto sheets and are reported.
 */
export async function carryToImposed(out: PDFDocument, source: PDFDocument, sheetOf: (number | null)[]): Promise<string[]> {
  const lib = await import('pdf-lib');
  const notes = new Set<string>();
  const keep = new Set<number>();
  sheetOf.forEach((sh, k) => { if (sh != null) keep.add(k); });
  const s = makeSrc(lib, source, 0, out, keep);
  s.fitOnly = true;
  const sheets = out.getPages();
  sheetOf.forEach((sh, k) => {
    if (sh == null || !sheets[sh]) return;
    s.seen.set(s.pageRefs[k]!, sheets[sh]!.ref);
    s.firstCopy.set(k, sheets[sh]!.ref);
  });
  carryNamedDests(out, [s], lib);
  carryOutline(out, [s], lib);
  carryAttachments(out, [s], lib);
  carryOptionalContent(out, [s], lib);
  if (s.tagged) notes.add('Accessibility tags can’t be kept when pages are placed several to a sheet, so the result is not tagged.');
  if (readLabels(source, lib)) notes.add('Page labels (like i, ii, 1, 2) were not kept: the sheets are numbered 1, 2, 3…');
  carryCatalogAndMetadata(out, [s], 0, false, lib, notes);
  out.catalog.delete(lib.PDFName.of('MarkInfo'));
  out.catalog.delete(lib.PDFName.of('OpenAction'));
  await out.flush(); // embedded pages/fonts are only written on flush — before GC
  await collectGarbage(out);
  return [...notes];
}

function carryNamedDests(out: PDFDocument, srcs: Src[], lib: Lib): void {
  const { PDFName } = lib;
  const namedDests: [string, PDFObject][] = [];
  const takenNames = new Set<string>();
  for (const s of srcs) {
    for (const [name, value] of readNamedDests(s.doc, lib)) {
      const page = destPage(s, value, lib, 0);
      if (page == null || !s.firstCopy.has(page)) continue;
      let outName = name;
      for (let k = 2; takenNames.has(outName); k++) outName = `${name}~${k}`;
      takenNames.add(outName);
      s.nameMap.set(name, outName);
      namedDests.push([outName, s.fitOnly ? fitDest(s, value, out, lib) : s.copier.copy(value)]);
    }
  }
  if (namedDests.length) {
    namedDests.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    namesDict(out, lib).set(PDFName.of('Dests'), out.context.obj({ Names: namedDests.flatMap(([n, v]) => [lib.PDFHexString.fromText(n), v]) }));
  }

}

/** [sheet /Fit] for a destination of an imposed source. */
function fitDest(s: Src, d: PDFObject, out: PDFDocument, lib: Lib): PDFObject {
  const page = destPage(s, d, lib, 0);
  const ref = page == null ? undefined : s.firstCopy.get(page);
  return out.context.obj([ref ?? lib.PDFNull, lib.PDFName.of('Fit')]);
}

/** `assembleBytes` from raw bytes (each source loaded once with pdf-lib). */
export async function assembleFromBytes(sources: Uint8Array[], picks: PagePick[], opts: AssembleOptions = {}): Promise<{ bytes: Uint8Array; notes: string[]; pageCount: number }> {
  const { PDFDocument } = await import('pdf-lib');
  const docs = await Promise.all(sources.map((b) => PDFDocument.load(b, { updateMetadata: false })));
  return assembleBytes(docs, picks, opts);
}

/** Load sources, assemble, save. Convenience for single-output tools. */
export async function assembleBytes(sources: PDFDocument[], picks: PagePick[], opts: AssembleOptions = {}): Promise<{ bytes: Uint8Array; notes: string[]; pageCount: number }> {
  const { doc, notes } = await assemblePdf(sources, picks, opts);
  const bytes = await doc.save({ useObjectStreams: true, updateFieldAppearances: false });
  return { bytes, notes, pageCount: doc.getPageCount() };
}

// ─── Destinations ────────────────────────────────────────────────────────────

function text(o: PDFObject | undefined, lib: Lib): string | null {
  if (o instanceof lib.PDFString || o instanceof lib.PDFHexString) return o.decodeText();
  if (o instanceof lib.PDFName) return o.decodeText();
  return null;
}

/** Every (name, value) in a catalog /Names subtree, flattened. */
function readNameTree(doc: PDFDocument, key: string, lib: Lib): [string, PDFObject][] {
  const { PDFName, PDFDict, PDFArray } = lib;
  const out: [string, PDFObject][] = [];
  const root = doc.catalog.lookupMaybe(PDFName.of('Names'), PDFDict)?.lookupMaybe(PDFName.of(key), PDFDict);
  const seen = new Set<PDFDict>();
  const walk = (node: PDFDict | undefined, depth: number) => {
    if (!node || depth > 32 || seen.has(node)) return;
    seen.add(node);
    const names = node.lookupMaybe(PDFName.of('Names'), PDFArray);
    for (let i = 0; names && i + 1 < names.size(); i += 2) {
      const k = text(names.lookup(i), lib);
      if (k != null) out.push([k, names.get(i + 1)]);
    }
    const kids = node.lookupMaybe(PDFName.of('Kids'), PDFArray);
    for (let i = 0; kids && i < kids.size(); i++) walk(kids.lookupMaybe(i, PDFDict), depth + 1);
  };
  walk(root, 0);
  return out;
}

/** Named destinations from the /Names /Dests tree and the PDF 1.1 /Dests dict. */
function readNamedDests(doc: PDFDocument, lib: Lib): [string, PDFObject][] {
  const out = readNameTree(doc, 'Dests', lib);
  const have = new Set(out.map(([n]) => n));
  const old = doc.catalog.lookupMaybe(lib.PDFName.of('Dests'), lib.PDFDict);
  if (old) for (const [k, v] of old.entries()) if (!have.has(k.decodeText())) out.push([k.decodeText(), v]);
  return out;
}

/** Source page index a destination (array, {/D}, or name) points at. */
function destPage(s: Src, d: PDFObject | undefined, lib: Lib, depth: number): number | null {
  if (!d || depth > 4) return null;
  const v = d instanceof lib.PDFRef ? s.doc.context.lookup(d) : d;
  if (v instanceof lib.PDFArray) {
    const t = v.get(0);
    return t instanceof lib.PDFRef ? s.pageIndex.get(t.toString()) ?? null : null;
  }
  if (v instanceof lib.PDFDict) return destPage(s, v.get(lib.PDFName.of('D')), lib, depth + 1);
  const name = text(v, lib);
  if (name == null) return null;
  const hit = readNamedDestsCached(s, lib).get(name);
  return hit ? destPage(s, hit, lib, depth + 1) : null;
}

const namedCache = new WeakMap<PDFDocument, Map<string, PDFObject>>();
function readNamedDestsCached(s: Src, lib: Lib): Map<string, PDFObject> {
  let m = namedCache.get(s.doc);
  if (!m) namedCache.set(s.doc, (m = new Map(readNamedDests(s.doc, lib))));
  return m;
}

function namesDict(out: PDFDocument, lib: Lib): PDFDict {
  const { PDFName, PDFDict } = lib;
  let names = out.catalog.lookupMaybe(PDFName.of('Names'), PDFDict);
  if (!names) {
    names = out.context.obj({}) as PDFDict;
    out.catalog.set(PDFName.of('Names'), out.context.register(names));
  }
  return names;
}

/** Is an out-side destination still valid? Renames named dests in place. */
function destOk(holder: PDFDict, key: string, s: Src, out: PDFDocument, lib: Lib): boolean {
  const { PDFName, PDFArray, PDFRef } = lib;
  const raw = holder.get(PDFName.of(key));
  if (!raw) return true;
  const v = raw instanceof PDFRef ? out.context.lookup(raw) : raw;
  if (v instanceof PDFArray) {
    return v.get(0) !== lib.PDFNull; // a removed page copied as null
  }
  const name = text(v, lib);
  if (name == null) return true;
  const to = s.nameMap.get(name);
  if (to == null) return false;
  if (to !== name) holder.set(PDFName.of(key), lib.PDFHexString.fromText(to));
  return true;
}

/** False when the annotation is a link into a page that isn't kept. */
function fixLinkTarget(a: PDFDict, s: Src, out: PDFDocument, lib: Lib): boolean {
  const { PDFName, PDFDict } = lib;
  if (!destOk(a, 'Dest', s, out, lib)) return false;
  const act = a.lookupMaybe(PDFName.of('A'), PDFDict);
  if (act && act.lookupMaybe(PDFName.of('S'), PDFName)?.asString() === '/GoTo' && !destOk(act, 'D', s, out, lib)) return false;
  return true;
}

// ─── AcroForm ────────────────────────────────────────────────────────────────

function carryAcroForm(out: PDFDocument, srcs: Src[], lib: Lib, notes: Set<string>): void {
  const { PDFName, PDFDict, PDFArray, PDFRef, PDFBool } = lib;
  let acro: PDFDict | null = null;
  const fields: PDFRef[] = [];
  const names = new Set<string>();
  for (const s of srcs) {
    const srcAcro = s.doc.catalog.lookupMaybe(PDFName.of('AcroForm'), PDFDict);
    const srcFields = srcAcro?.lookupMaybe(PDFName.of('Fields'), PDFArray);
    if (!srcAcro || !srcFields) continue;
    // Which source widgets landed on a kept page (first copies only)?
    const keptWidgets = new Set<string>();
    for (const k of s.firstCopy.keys()) {
      const annots = s.doc.getPage(k).node.lookupMaybe(PDFName.of('Annots'), PDFArray);
      for (let a = 0; annots && a < annots.size(); a++) {
        const r = annots.get(a);
        if (r instanceof PDFRef) keptWidgets.add(r.toString());
      }
    }
    const keptFields = new Set<string>();
    const visit = (ref: PDFObject, depth: number): boolean => {
      if (!(ref instanceof PDFRef) || depth > 32) return false;
      const f = s.doc.context.lookupMaybe(ref, PDFDict);
      if (!f) return false;
      let kept = keptWidgets.has(ref.toString());
      const kids = f.lookupMaybe(PDFName.of('Kids'), PDFArray);
      for (let k = 0; kids && k < kids.size(); k++) if (visit(kids.get(k), depth + 1)) kept = true;
      if (kept) keptFields.add(ref.toString());
      return kept;
    };
    const roots: PDFRef[] = [];
    for (let k = 0; k < srcFields.size(); k++) {
      const r = srcFields.get(k);
      if (visit(r, 0)) roots.push(r as PDFRef);
    }
    if (!roots.length) continue;

    if (!acro) {
      acro = out.context.obj({}) as PDFDict;
      for (const key of ['DA', 'Q', 'NeedAppearances', 'SigFlags', 'DR']) {
        const v = srcAcro.get(PDFName.of(key));
        if (v) acro.set(PDFName.of(key), s.copier.copy(v));
      }
      if (srcAcro.has(PDFName.of('XFA'))) notes.add('The XFA (dynamic form) data was dropped; the regular form fields are kept.');
    } else {
      // Merge resources: fonts etc. not already defined.
      const dr = srcAcro.lookupMaybe(PDFName.of('DR'), PDFDict);
      if (dr) {
        let outDr = acro.lookupMaybe(PDFName.of('DR'), PDFDict);
        if (!outDr) acro.set(PDFName.of('DR'), (outDr = out.context.obj({}) as PDFDict));
        for (const [cat, sub] of dr.entries()) {
          const subD = s.doc.context.lookupMaybe(sub, PDFDict);
          if (!subD) continue;
          let outSub = outDr.lookupMaybe(cat, PDFDict);
          if (!outSub) outDr.set(cat, (outSub = out.context.obj({}) as PDFDict));
          for (const [k, v] of subD.entries()) if (!outSub.has(k)) outSub.set(k, s.copier.copy(v));
        }
      }
      if (srcAcro.get(PDFName.of('NeedAppearances')) === PDFBool.True) acro.set(PDFName.of('NeedAppearances'), PDFBool.True);
    }
    for (const r of roots) {
      const ref = s.copier.copy(r);
      const f = out.context.lookupMaybe(ref, PDFDict);
      if (!f) continue;
      pruneKids(f, out, lib, 0);
      if (clearSignatures(f, lib, 0)) notes.add('Digital signatures can’t carry over to a new file: the signature fields are kept, empty, so they can be signed again.');
      const t = text(f.get(PDFName.of('T')), lib);
      if (t != null) {
        let n = t;
        for (let k = 2; names.has(n); k++) n = `${t}_${k}`;
        if (n !== t) {
          f.set(PDFName.of('T'), lib.PDFHexString.fromText(n));
          if (![...notes].some((x) => x.startsWith('Form fields with the same name'))) {
            notes.add(`Form fields with the same name in different files were renamed (for example “${t}” → “${n}”) so they stay separate.`);
          }
        }
        names.add(n);
      }
      fields.push(ref);
    }
    const co = srcAcro.lookupMaybe(PDFName.of('CO'), PDFArray);
    if (co) {
      const keptCo = co.asArray().filter((r) => r instanceof PDFRef && keptFields.has(r.toString())).map((r) => s.copier.copy(r));
      if (keptCo.length) {
        const prev = acro.lookupMaybe(PDFName.of('CO'), PDFArray);
        acro.set(PDFName.of('CO'), out.context.obj([...(prev?.asArray() ?? []), ...keptCo]));
      }
    }
  }
  if (!acro) return;
  acro.set(PDFName.of('Fields'), out.context.obj(fields));
  if ([...notes].some((x) => x.startsWith('Digital signatures'))) acro.delete(PDFName.of('SigFlags'));
  out.catalog.set(PDFName.of('AcroForm'), out.context.register(acro));
}

/** Empty every signed signature field under `f` (its /V covered the OLD file's
 *  bytes; in a rebuilt file it would show as signed-but-invalid). */
function clearSignatures(f: PDFDict, lib: Lib, depth: number, ft?: string): boolean {
  const { PDFName, PDFArray, PDFDict } = lib;
  if (depth > 32) return false;
  const type = f.lookupMaybe(PDFName.of('FT'), PDFName)?.asString() ?? ft;
  let changed = false;
  if (type === '/Sig') {
    if (f.has(PDFName.of('V'))) { f.delete(PDFName.of('V')); changed = true; }
    if (f.lookupMaybe(PDFName.of('Subtype'), PDFName)?.asString() === '/Widget') f.delete(PDFName.of('AP'));
  }
  const kids = f.lookupMaybe(PDFName.of('Kids'), PDFArray);
  for (let k = 0; kids && k < kids.size(); k++) {
    const kid = kids.lookupMaybe(k, PDFDict);
    if (kid && clearSignatures(kid, lib, depth + 1, type)) changed = true;
  }
  return changed;
}

/** Remove null (removed-page) kids; drop non-widget fields left with no kids. */
function pruneKids(f: PDFDict, out: PDFDocument, lib: Lib, depth: number): boolean {
  const { PDFName, PDFArray, PDFDict } = lib;
  const kids = f.lookupMaybe(PDFName.of('Kids'), PDFArray);
  const isWidget = f.lookupMaybe(PDFName.of('Subtype'), PDFName)?.asString() === '/Widget';
  if (!kids) return isWidget || f.has(PDFName.of('FT')) || f.has(PDFName.of('T'));
  if (depth > 32) return true;
  const keep: PDFObject[] = [];
  for (let k = 0; k < kids.size(); k++) {
    const kid = kids.lookupMaybe(k, PDFDict);
    if (kid && pruneKids(kid, out, lib, depth + 1)) keep.push(kids.get(k));
  }
  if (keep.length) f.set(PDFName.of('Kids'), out.context.obj(keep));
  else f.delete(PDFName.of('Kids'));
  return keep.length > 0 || isWidget;
}

// ─── Outline ─────────────────────────────────────────────────────────────────

interface OutNode { dict: PDFDict; open: boolean; children: OutNode[]; /** It or a descendant points at a kept page. */ paged: boolean }

function carryOutline(out: PDFDocument, srcs: Src[], lib: Lib): void {
  const { PDFName, PDFDict, PDFRef, PDFNumber } = lib;
  const all: OutNode[] = [];
  for (const s of srcs) {
    if (!s.firstCopy.size) continue;
    const root = s.doc.catalog.lookupMaybe(PDFName.of('Outlines'), PDFDict);
    if (!root) continue;
    const seen = new Set<string>();
    const walk = (first: PDFObject | undefined, depth: number): OutNode[] => {
      const list: OutNode[] = [];
      let cur = first;
      while (cur instanceof PDFRef && !seen.has(cur.toString()) && depth < 64 && seen.size < 50000) {
        seen.add(cur.toString());
        const it = s.doc.context.lookupMaybe(cur, PDFDict);
        if (!it) break;
        const kids = walk(it.get(PDFName.of('First')), depth + 1);
        const count = it.lookupMaybe(PDFName.of('Count'), PDFNumber)?.asNumber() ?? 0;
        const node = outlineItem(it, s, out, lib);
        if (node) list.push({ dict: node.dict, open: count >= 0, children: kids, paged: node.paged || kids.some((k) => k.paged) });
        // Target page removed: children that lead to kept pages move up; web
        // links etc. that only made sense under the removed section go with it.
        else list.push(...kids.filter((k) => k.paged));
        cur = it.get(PDFName.of('Next'));
      }
      return list;
    };
    all.push(...walk(root.get(PDFName.of('First')), 0));
  }
  if (!all.length) return;
  const ctx = out.context;
  const rootRef = ctx.nextRef();
  const visible = (n: OutNode): number => n.children.reduce((k, c) => k + 1 + (c.open ? visible(c) : 0), 0);
  const link = (list: OutNode[], parent: PDFRef): PDFRef[] => {
    const refs = list.map(() => ctx.nextRef());
    list.forEach((n, i) => {
      const d = n.dict;
      d.set(PDFName.of('Parent'), parent);
      if (i > 0) d.set(PDFName.of('Prev'), refs[i - 1]!);
      if (i < list.length - 1) d.set(PDFName.of('Next'), refs[i + 1]!);
      if (n.children.length) {
        const kids = link(n.children, refs[i]!);
        d.set(PDFName.of('First'), kids[0]!);
        d.set(PDFName.of('Last'), kids[kids.length - 1]!);
        const v = visible(n);
        d.set(PDFName.of('Count'), PDFNumber.of(n.open ? v : -v));
      }
      ctx.assign(refs[i]!, d);
    });
    return refs;
  };
  const top = link(all, rootRef);
  const total = all.reduce((k, n) => k + 1 + (n.open ? visible(n) : 0), 0);
  ctx.assign(rootRef, ctx.obj({ Type: 'Outlines', First: top[0]!, Last: top[top.length - 1]!, Count: total }));
  out.catalog.set(PDFName.of('Outlines'), rootRef);
}

/** Copy of one outline item for the result, or null when its page is gone. */
function outlineItem(it: PDFDict, s: Src, out: PDFDocument, lib: Lib): { dict: PDFDict; paged: boolean } | null {
  const { PDFName, PDFDict } = lib;
  const d = out.context.obj({}) as PDFDict;
  for (const key of ['Title', 'C', 'F']) {
    const v = it.get(PDFName.of(key));
    if (v) d.set(PDFName.of(key), s.copier.copy(v));
  }
  const dest = it.get(PDFName.of('Dest'));
  const act = it.lookupMaybe(PDFName.of('A'), PDFDict);
  const gotoDest = act && act.lookupMaybe(PDFName.of('S'), PDFName)?.asString() === '/GoTo' ? act.get(PDFName.of('D')) : undefined;
  const target = dest ?? gotoDest;
  if (target) {
    const page = destPage(s, target, lib, 0);
    if (page == null || !s.firstCopy.has(page)) return null;
    const name = text(s.doc.context.lookup(target) ?? target, lib);
    if (name != null && s.nameMap.has(name)) d.set(PDFName.of('Dest'), lib.PDFHexString.fromText(s.nameMap.get(name)!));
    else {
      // Resolve to an explicit destination on the new page.
      let v: PDFObject | undefined = target;
      for (let k = 0; k < 4 && v && !(v instanceof lib.PDFArray); k++) {
        v = v instanceof lib.PDFRef ? s.doc.context.lookup(v) : v;
        if (v instanceof PDFDict) v = v.get(PDFName.of('D'));
        else if (!(v instanceof lib.PDFArray)) {
          const n = text(v, lib);
          v = n != null ? readNamedDestsCached(s, lib).get(n) : undefined;
        }
      }
      if (!(v instanceof lib.PDFArray)) return null;
      d.set(PDFName.of('Dest'), s.fitOnly ? fitDest(s, v, out, lib) : s.copier.copy(v));
    }
    return { dict: d, paged: true };
  }
  if (act) d.set(PDFName.of('A'), s.copier.copy(act));
  return { dict: d, paged: false };
}

// ─── Page labels ─────────────────────────────────────────────────────────────

interface Label { S?: string; P?: string; n: number }

function readLabels(doc: PDFDocument, lib: Lib): [number, PDFDict][] | null {
  const { PDFName, PDFDict, PDFArray, PDFNumber } = lib;
  const root = doc.catalog.lookupMaybe(PDFName.of('PageLabels'), PDFDict);
  if (!root) return null;
  const out: [number, PDFDict][] = [];
  const walk = (node: PDFDict | undefined, depth: number) => {
    if (!node || depth > 32) return;
    const nums = node.lookupMaybe(PDFName.of('Nums'), PDFArray);
    for (let i = 0; nums && i + 1 < nums.size(); i += 2) {
      const k = nums.lookup(i);
      const v = nums.lookupMaybe(i + 1, PDFDict);
      if (k instanceof PDFNumber && v) out.push([k.asNumber(), v]);
    }
    const kids = node.lookupMaybe(PDFName.of('Kids'), PDFArray);
    for (let i = 0; kids && i < kids.size(); i++) walk(kids.lookupMaybe(i, PDFDict), depth + 1);
  };
  walk(root, 0);
  return out.sort((a, b) => a[0] - b[0]);
}

function labelOf(ranges: [number, PDFDict][] | null, page: number, lib: Lib): Label {
  if (!ranges) return { S: 'D', n: page + 1 };
  let hit: [number, PDFDict] | undefined;
  for (const r of ranges) if (r[0] <= page) hit = r; else break;
  if (!hit) return { S: 'D', n: page + 1 };
  const d = hit[1];
  const s = d.lookupMaybe(lib.PDFName.of('S'), lib.PDFName)?.decodeText();
  const p = text(d.lookup(lib.PDFName.of('P')), lib) ?? undefined;
  const st = d.lookupMaybe(lib.PDFName.of('St'), lib.PDFNumber)?.asNumber() ?? 1;
  return { S: s, P: p, n: st + (page - hit[0]) };
}

function carryPageLabels(out: PDFDocument, outPages: { src: Src; srcPage: number }[], lib: Lib): void {
  const cache = new Map<Src, [number, PDFDict][] | null>();
  let any = false;
  for (const op of outPages) {
    if (!cache.has(op.src)) {
      const l = readLabels(op.src.doc, lib);
      cache.set(op.src, l);
      if (l) any = true;
    }
  }
  if (!any) return;
  const nums: PDFObject[] = [];
  let prev: Label | null = null;
  outPages.forEach((op, i) => {
    const l = labelOf(cache.get(op.src)!, op.srcPage, lib);
    if (!prev || prev.S !== l.S || prev.P !== l.P || l.n !== prev.n + 1) {
      const d: Record<string, PDFObject> = {};
      if (l.S) d.S = lib.PDFName.of(l.S);
      if (l.P) d.P = lib.PDFHexString.fromText(l.P);
      if (l.n !== 1) d.St = lib.PDFNumber.of(l.n);
      nums.push(lib.PDFNumber.of(i), out.context.obj(d));
    }
    prev = l;
  });
  out.catalog.set(lib.PDFName.of('PageLabels'), out.context.obj({ Nums: nums }));
}

// ─── Attachments, layers ─────────────────────────────────────────────────────

function carryAttachments(out: PDFDocument, srcs: Src[], lib: Lib): void {
  const { PDFName, PDFArray } = lib;
  const entries: [string, PDFObject][] = [];
  const taken = new Set<string>();
  const af: PDFObject[] = [];
  for (const s of srcs) {
    if (!s.firstCopy.size) continue;
    for (const [name, spec] of readNameTree(s.doc, 'EmbeddedFiles', lib)) {
      let n = name;
      const dot = name.lastIndexOf('.');
      for (let k = 2; taken.has(n); k++) n = dot > 0 ? `${name.slice(0, dot)} (${k})${name.slice(dot)}` : `${name} (${k})`;
      taken.add(n);
      entries.push([n, s.copier.copy(spec)]);
    }
    const srcAf = s.doc.catalog.lookupMaybe(PDFName.of('AF'), PDFArray);
    if (srcAf) af.push(...srcAf.asArray().map((v) => s.copier.copy(v)));
  }
  if (entries.length) {
    entries.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    namesDict(out, lib).set(PDFName.of('EmbeddedFiles'), out.context.obj({ Names: entries.flatMap(([n, v]) => [lib.PDFHexString.fromText(n), v]) }));
  }
  if (af.length) out.catalog.set(PDFName.of('AF'), out.context.obj(af));
}

function carryOptionalContent(out: PDFDocument, srcs: Src[], lib: Lib): void {
  const { PDFName, PDFDict, PDFArray } = lib;
  let oc: PDFDict | null = null;
  for (const s of srcs) {
    if (!s.firstCopy.size) continue;
    const src = s.doc.catalog.lookupMaybe(PDFName.of('OCProperties'), PDFDict);
    if (!src) continue;
    const copy = s.copier.copy(src);
    if (!oc) { oc = copy; continue; }
    const cat = (a: PDFDict, b: PDFDict, key: string) => {
      const x = a.lookupMaybe(PDFName.of(key), PDFArray), y = b.lookupMaybe(PDFName.of(key), PDFArray);
      if (y) a.set(PDFName.of(key), out.context.obj([...(x?.asArray() ?? []), ...y.asArray()]));
    };
    cat(oc, copy, 'OCGs');
    const d = oc.lookupMaybe(PDFName.of('D'), PDFDict), d2 = copy.lookupMaybe(PDFName.of('D'), PDFDict);
    if (d && d2) for (const k of ['Order', 'ON', 'OFF', 'Locked', 'RBGroups', 'AS']) cat(d, d2, k);
  }
  if (oc) out.catalog.set(PDFName.of('OCProperties'), out.context.register(oc));
}

// ─── Tags (structure tree) ───────────────────────────────────────────────────

function readNums(root: PDFDict | undefined, lib: Lib): Map<number, PDFObject> {
  const { PDFName, PDFDict, PDFArray, PDFNumber } = lib;
  const m = new Map<number, PDFObject>();
  const walk = (node: PDFDict | undefined, depth: number) => {
    if (!node || depth > 32) return;
    const nums = node.lookupMaybe(PDFName.of('Nums'), PDFArray);
    for (let i = 0; nums && i + 1 < nums.size(); i += 2) {
      const k = nums.lookup(i);
      if (k instanceof PDFNumber) m.set(k.asNumber(), nums.get(i + 1));
    }
    const kids = node.lookupMaybe(PDFName.of('Kids'), PDFArray);
    for (let i = 0; kids && i < kids.size(); i++) walk(kids.lookupMaybe(i, PDFDict), depth + 1);
  };
  walk(root, 0);
  return m;
}

/** Returns true when every page in the result kept its tags (or nothing was tagged). */
function carryStructTree(out: PDFDocument, srcs: Src[], outPages: { page: PDFPage; src: Src; srcPage: number; dup: boolean }[], lib: Lib, notes: Set<string>): boolean {
  const { PDFName, PDFDict, PDFArray, PDFRef, PDFNumber } = lib;
  const tagged = srcs.filter((s) => s.tagged && s.firstCopy.size);
  if (!tagged.length) return true;
  let complete = true;
  const ctx = out.context;
  const rootRef = ctx.nextRef();
  const topKids: PDFObject[] = [];
  const nums: [number, PDFObject][] = [];
  let nextKey = 0;
  const roleMap = ctx.obj({}) as PDFDict;
  const classMap = ctx.obj({}) as PDFDict;

  for (const s of tagged) {
    const root = s.doc.catalog.lookup(PDFName.of('StructTreeRoot'), PDFDict);
    const keptPages = new Set([...s.firstCopy.keys()].map((k) => s.pageRefs[k]!.toString()));
    const elemMap = new Map<string, PDFRef>();
    const visiting = new Set<string>();

    // Build a kept copy of element `ref` (null when it has nothing on a kept page).
    const copyElem = (ref: PDFRef, pg: PDFObject | undefined, parent: PDFRef, depth: number): PDFRef | null => {
      const key = ref.toString();
      if (elemMap.has(key)) return elemMap.get(key)!;
      if (visiting.has(key) || depth > 128) return null;
      visiting.add(key);
      const e = s.doc.context.lookupMaybe(ref, PDFDict);
      if (!e) return null;
      const myPg = e.get(PDFName.of('Pg')) ?? pg;
      const newRef = ctx.nextRef();
      const kidsOut: PDFObject[] = [];
      const pageKept = (p: PDFObject | undefined) => p instanceof PDFRef && keptPages.has(p.toString());
      const take = (k: PDFObject) => {
        if (k instanceof PDFNumber) { if (pageKept(myPg)) kidsOut.push(k); return; }
        const kv = k instanceof PDFRef ? s.doc.context.lookup(k) : k;
        if (kv instanceof PDFDict) {
          const type = kv.lookupMaybe(PDFName.of('Type'), PDFName)?.asString();
          if (type === '/MCR' || type === '/OBJR') {
            if (pageKept(kv.get(PDFName.of('Pg')) ?? myPg)) kidsOut.push(s.copier.copy(k));
            return;
          }
          if (k instanceof PDFRef) { const c = copyElem(k, myPg, newRef, depth + 1); if (c) kidsOut.push(c); }
        }
      };
      const K = e.get(PDFName.of('K'));
      const Kv = K instanceof PDFRef && s.doc.context.lookup(K) instanceof PDFArray ? s.doc.context.lookup(K) : K;
      if (Kv instanceof PDFArray) for (let i = 0; i < Kv.size(); i++) take(Kv.get(i));
      else if (Kv) take(Kv);
      const empty = !kidsOut.length && !(Kv == null && (myPg == null || pageKept(myPg)));
      if (empty) return null;
      const d = ctx.obj({}) as PDFDict;
      for (const [k, v] of e.entries()) {
        const n = k.asString();
        // /Ref points at other elements — copying it would drag their subtrees in.
        if (n === '/K' || n === '/P' || n === '/Ref') continue;
        const c = s.copier.copy(v);
        if (c !== lib.PDFNull) d.set(k, c);
      }
      d.set(PDFName.of('P'), parent);
      if (kidsOut.length === 1) d.set(PDFName.of('K'), kidsOut[0]!);
      else if (kidsOut.length) d.set(PDFName.of('K'), ctx.obj(kidsOut));
      ctx.assign(newRef, d);
      elemMap.set(key, newRef);
      return newRef;
    };

    const K = root.get(PDFName.of('K'));
    const Kv = K instanceof PDFRef ? s.doc.context.lookup(K) : K;
    const tops = Kv instanceof PDFArray ? Kv.asArray() : Kv ? [K!] : [];
    for (const t of tops) if (t instanceof PDFRef) { const c = copyElem(t, undefined, rootRef, 0); if (c) topKids.push(c); }

    // ParentTree, renumbered for this source.
    const pt = readNums(root.lookupMaybe(PDFName.of('ParentTree'), PDFDict), lib);
    const offset = nextKey;
    let maxKey = -1;
    const mapVal = (v: PDFObject): PDFObject => {
      const vv = v instanceof PDFRef ? s.doc.context.lookup(v) : v;
      if (vv instanceof PDFArray) return ctx.obj(vv.asArray().map((r) => (r instanceof PDFRef ? elemMap.get(r.toString()) ?? lib.PDFNull : lib.PDFNull)));
      return v instanceof PDFRef ? elemMap.get(v.toString()) ?? lib.PDFNull : lib.PDFNull;
    };
    for (const op of outPages) {
      if (op.src !== s || op.dup) continue;
      const node = op.page.node;
      const sp = node.lookupMaybe(PDFName.of('StructParents'), PDFNumber)?.asNumber();
      if (sp != null && pt.has(sp)) {
        node.set(PDFName.of('StructParents'), PDFNumber.of(sp + offset));
        nums.push([sp + offset, mapVal(pt.get(sp)!)]);
        maxKey = Math.max(maxKey, sp);
      }
      const annots = node.lookupMaybe(PDFName.of('Annots'), PDFArray);
      for (let a = 0; annots && a < annots.size(); a++) {
        const ad = annots.lookupMaybe(a, PDFDict);
        const asp = ad?.lookupMaybe(PDFName.of('StructParent'), PDFNumber)?.asNumber();
        if (ad && asp != null && pt.has(asp)) {
          ad.set(PDFName.of('StructParent'), PDFNumber.of(asp + offset));
          nums.push([asp + offset, mapVal(pt.get(asp)!)]);
          maxKey = Math.max(maxKey, asp);
        }
      }
    }
    const declared = root.lookupMaybe(PDFName.of('ParentTreeNextKey'), PDFNumber)?.asNumber() ?? 0;
    nextKey = offset + Math.max(maxKey + 1, declared, pt.size ? Math.max(...pt.keys()) + 1 : 0);
    for (const [key, target] of [['RoleMap', roleMap], ['ClassMap', classMap]] as const) {
      const m = root.lookupMaybe(PDFName.of(key), PDFDict);
      if (m) for (const [k, v] of m.entries()) if (!target.has(k)) target.set(k, s.copier.copy(v));
    }
    if (outPages.some((op) => op.src === s && op.dup)) {
      complete = false;
      notes.add('A page used more than once keeps its accessibility tags on its first copy only.');
    }
  }
  if (outPages.some((op) => !op.src.tagged)) {
    complete = false;
    notes.add('Some pages came from an untagged PDF, so the result is only partly tagged for screen readers.');
  }
  nums.sort((a, b) => a[0] - b[0]);
  const rootDict = ctx.obj({ Type: 'StructTreeRoot' }) as PDFDict;
  if (topKids.length) rootDict.set(PDFName.of('K'), topKids.length === 1 ? topKids[0]! : ctx.obj(topKids));
  rootDict.set(PDFName.of('ParentTree'), ctx.register(ctx.obj({ Nums: nums.flatMap(([k, v]) => [PDFNumber.of(k), v]) })));
  rootDict.set(PDFName.of('ParentTreeNextKey'), PDFNumber.of(nextKey));
  if (roleMap.entries().length) rootDict.set(PDFName.of('RoleMap'), roleMap);
  if (classMap.entries().length) rootDict.set(PDFName.of('ClassMap'), classMap);
  ctx.assign(rootRef, rootDict);
  out.catalog.set(PDFName.of('StructTreeRoot'), rootRef);
  return complete;
}

// ─── Catalog extras + metadata ───────────────────────────────────────────────

/** Catalog keys handled above (or deliberately not carried). */
const HANDLED = new Set([
  '/Type', '/Pages', '/AcroForm', '/Outlines', '/Names', '/Dests', '/StructTreeRoot', '/PageLabels', '/OCProperties',
  '/Metadata', '/AF', '/MarkInfo', '/Lang',
  // Signature-only data: a rebuilt file can't keep a signature valid.
  '/Perms', '/DSS', '/Legal',
  // Article threads point at beads on specific pages.
  '/Threads',
]);

function carryCatalogAndMetadata(out: PDFDocument, srcs: Src[], metaFrom: number, tagsKept: boolean, lib: Lib, notes: Set<string>): void {
  const { PDFName, PDFRef, PDFArray } = lib;
  const base = srcs[metaFrom] ?? srcs[0];
  if (!base) return;
  const cat = base.doc.catalog;
  for (const [k, v] of cat.entries()) {
    if (HANDLED.has(k.asString())) continue;
    const c = base.copier.copy(v);
    // An /OpenAction into a removed page copied as [null …]: drop it.
    if (k.asString() === '/OpenAction') {
      const cv = c instanceof PDFRef ? out.context.lookup(c) : c;
      if (cv instanceof PDFArray && !(cv.get(0) instanceof PDFRef)) continue;
    }
    out.catalog.set(k, c);
  }
  // /Lang and /MarkInfo from the first source that has them.
  for (const key of ['Lang', 'MarkInfo']) {
    const s = [base, ...srcs].find((x) => x.doc.catalog.has(PDFName.of(key)));
    if (s) out.catalog.set(PDFName.of(key), s.copier.copy(s.doc.catalog.get(PDFName.of(key))!));
  }
  if (!out.catalog.has(PDFName.of('StructTreeRoot'))) out.catalog.delete(PDFName.of('MarkInfo'));

  // Document Info.
  const info = base.doc.context.trailerInfo.Info;
  if (info) {
    const copied = base.copier.copy(info);
    out.context.trailerInfo.Info = copied instanceof PDFRef ? copied : out.context.register(copied);
  }
  // XMP: kept, minus a PDF/A (or PDF/UA when tags are lost) claim we can't vouch for.
  const meta = cat.lookupMaybe(PDFName.of('Metadata'), lib.PDFStream);
  if (meta) {
    let xml: string | null = null;
    try {
      xml = new TextDecoder().decode(lib.decodePDFRawStream(meta as never).decode());
    } catch { xml = null; }
    if (xml != null) {
      const stripped = stripConformance(xml, !tagsKept);
      if (stripped.pdfa) notes.add('The original was a PDF/A (archival) file. The result is a rebuilt file, so it is no longer marked as PDF/A.');
      if (stripped.pdfua) notes.add('The result is no longer marked as PDF/UA (accessible) because some tags could not be kept.');
      const stream = out.context.stream(new TextEncoder().encode(stripped.xml), { Type: 'Metadata', Subtype: 'XML' });
      out.catalog.set(PDFName.of('Metadata'), out.context.register(stream));
    }
  }
}

/** Remove pdfaid (and optionally pdfuaid) properties from an XMP packet. */
export function stripConformance(xml: string, alsoUa: boolean): { xml: string; pdfa: boolean; pdfua: boolean } {
  const prefixes = alsoUa ? ['pdfaid', 'pdfuaid'] : ['pdfaid'];
  let pdfa = false, pdfua = false;
  let out = xml;
  for (const p of prefixes) {
    const before = out;
    // Attribute form: pdfaid:part="2"
    out = out.replace(new RegExp(`\\s${p}:[A-Za-z]+\\s*=\\s*(["'])[^"']*\\1`, 'g'), '');
    // Element form: <pdfaid:part>2</pdfaid:part>
    out = out.replace(new RegExp(`<${p}:([A-Za-z]+)>[^<]*</${p}:\\1>`, 'g'), '');
    if (out !== before) { if (p === 'pdfaid') pdfa = true; else pdfua = true; }
  }
  return { xml: out, pdfa, pdfua };
}
