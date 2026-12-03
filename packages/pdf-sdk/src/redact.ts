// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * Redaction assembly (rasterize + flatten). True byte-level redaction by
 * construction: a redacted page is rebuilt from a rendered image with opaque
 * black boxes already painted over the regions, so the underlying text / images
 * are simply not present in the output bytes — there is nothing to extract.
 *
 * This is the *secure* method (research-backed): rasterized pages are immune to
 * the de-redaction attacks — preserved glyph-advance widths, sub-pixel neighbour
 * shifts, obscured/overlapping objects — that defeat surgical text removal.
 *
 * Trade-off: a redacted page loses selectable / searchable text (it becomes an
 * image). Pages with no redactions are copied verbatim from the source, so they
 * keep their text.
 *
 * CRITICAL — geometry fidelity: the rebuilt page MUST inherit the source page's
 * MediaBox (including a non-zero origin), CropBox, and `/Rotate`. Synthesizing a
 * page from the rendered image's pixel dimensions (origin 0,0, no rotation)
 * silently rotates/repositions/resizes pages that aren't a plain unrotated
 * Letter — the root cause of the "horizontal became vertical / bled content
 * snapped inside" bug. We render in the page's NATIVE orientation, so the image
 * maps 1:1 onto the unrotated MediaBox and `/Rotate` handles display.
 *
 * @gate UX-S5 — text extracted from a redacted region must be empty.
 */
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFRawStream, PDFRef, PDFString, decodePDFRawStream } from 'pdf-lib';
import type { PDFObject, PDFPage } from 'pdf-lib';
import { collectGarbage } from './tools/pageedit-util.ts';
import { visualPlacer } from './page-furniture.ts';

/** A redaction mark in fractional top-left page coordinates (as the viewer stores them). */
export interface CoverMark {
  pageIndex: number;
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Region-only redaction ("Keep text" mode, user decision 2026-07-06): draw an
 * OPAQUE black box over each marked region and leave the rest of the page's
 * content stream intact, so the page's other text stays selectable/editable.
 *
 * TRADE-OFF — this is a VISUAL cover, NOT secure removal: the text under a box
 * remains in the file bytes and could be extracted. It is deliberately weaker
 * than the flatten path (UX-S5); the UI must disclose this and offer the secure
 * flatten (`buildRedactedPdf`) for true removal. Boxes are placed in displayed
 * ("visual") space honoring `/Rotate` + MediaBox origin (reuses `visualPlacer`);
 * the mapped rectangle is axis-aligned for all quarter rotations, so we take the
 * page-space bounding box of the four mapped corners — no rectangle rotation.
 */
/** A redaction rectangle in PDF user space (bottom-left origin, points). */
export interface UserRect {
  left: number;
  bottom: number;
  right: number;
  top: number;
}

/** Map a fractional top-left mark to its PDF user-space rect on `page`, honoring
 *  `/Rotate` + MediaBox origin (via visualPlacer). The mapped rect is axis-aligned
 *  for all quarter rotations, so we take the bounding box of the four corners. */
export function markToUserRect(page: PdfLibPageLike, m: CoverMark): UserRect {
  const { vw, vh, toPage } = visualPlacer(page);
  const u0 = m.x * vw;
  const u1 = (m.x + m.w) * vw;
  const vBot = (1 - m.y - m.h) * vh;
  const vTop = (1 - m.y) * vh;
  const corners = [toPage(u0, vBot), toPage(u1, vBot), toPage(u0, vTop), toPage(u1, vTop)];
  const xs = corners.map((c) => c.x);
  const ys = corners.map((c) => c.y);
  return { left: Math.min(...xs), bottom: Math.min(...ys), right: Math.max(...xs), top: Math.max(...ys) };
}

type PdfLibPageLike = Parameters<typeof visualPlacer>[0];

/** Resolve every mark to a PDF user-space rect (with its page index) — used to
 *  find the text objects a surgical redaction must remove. */
export async function marksToUserRects(
  srcBytes: Uint8Array,
  marks: CoverMark[],
): Promise<{ pageIndex: number; left: number; bottom: number; right: number; top: number }[]> {
  const doc = await PDFDocument.load(srcBytes);
  const pages = doc.getPages();
  const out: { pageIndex: number; left: number; bottom: number; right: number; top: number }[] = [];
  for (const m of marks) {
    const page = pages[m.pageIndex];
    if (page) out.push({ pageIndex: m.pageIndex, ...markToUserRect(page, m) });
  }
  return out;
}

/** Draw opaque black boxes at PDF user-space rects (e.g. the bounds of text
 *  objects a surgical redaction removed, so removed text is always covered). */
export async function buildCoveredRects(
  srcBytes: Uint8Array,
  rects: { pageIndex: number; left: number; bottom: number; right: number; top: number }[],
): Promise<Uint8Array> {
  const { rgb } = await import('pdf-lib');
  const doc = await PDFDocument.load(srcBytes);
  const pages = doc.getPages();
  for (const r of rects) {
    const page = pages[r.pageIndex];
    if (!page) continue;
    page.drawRectangle({ x: r.left, y: r.bottom, width: r.right - r.left, height: r.top - r.bottom, color: rgb(0, 0, 0), opacity: 1 });
  }
  return doc.save();
}

export async function buildCoveredPdf(srcBytes: Uint8Array, marks: CoverMark[]): Promise<Uint8Array> {
  const { rgb } = await import('pdf-lib');
  const doc = await PDFDocument.load(srcBytes);
  const pages = doc.getPages();
  for (const m of marks) {
    const page = pages[m.pageIndex];
    if (!page) continue;
    const r = markToUserRect(page, m);
    page.drawRectangle({
      x: r.left,
      y: r.bottom,
      width: r.right - r.left,
      height: r.top - r.bottom,
      color: rgb(0, 0, 0),
      opacity: 1,
    });
  }
  return doc.save();
}

/** A page rebuilt from a flattened, black-boxed raster image (native orientation). */
export interface FlattenedPage {
  pageIndex: number;
  /** PNG of the page's visible box (CropBox ∩ MediaBox), native orientation,
   *  black boxes painted. Rendered WITHOUT annotations: the page's remaining
   *  annotations and form fields stay live on top of it. */
  png: Uint8Array;
}

/** The page's visible box (CropBox ∩ MediaBox) — what PDFium renders and what
 *  the viewer's fractional marks are relative to. */
export function visibleBox(page: PDFPage): { x: number; y: number; width: number; height: number } {
  const mb = page.getMediaBox();
  const cb = page.getCropBox();
  const x0 = Math.max(mb.x, cb.x);
  const y0 = Math.max(mb.y, cb.y);
  const x1 = Math.min(mb.x + mb.width, cb.x + cb.width);
  const y1 = Math.min(mb.y + mb.height, cb.y + cb.height);
  return x1 > x0 && y1 > y0 ? { x: x0, y: y0, width: x1 - x0, height: y1 - y0 } : mb;
}

/** A fractional top-left mark (native orientation, as the viewer stores them —
 *  redaction resets the view rotation) → PDF user space on its page. */
export function markToNativeUserRect(page: PDFPage, m: CoverMark): UserRect {
  const b = visibleBox(page);
  return {
    left: b.x + m.x * b.width,
    right: b.x + (m.x + m.w) * b.width,
    top: b.y + (1 - m.y) * b.height,
    bottom: b.y + (1 - m.y - m.h) * b.height,
  };
}

/** Marks → user-space rects with their page index (native orientation). */
export async function nativeUserRects(srcBytes: Uint8Array, marks: CoverMark[]): Promise<(UserRect & { pageIndex: number })[]> {
  const doc = await PDFDocument.load(srcBytes, { ignoreEncryption: true, updateMetadata: false });
  const pages = doc.getPages();
  return marks.filter((m) => pages[m.pageIndex]).map((m) => ({ pageIndex: m.pageIndex, ...markToNativeUserRect(pages[m.pageIndex], m) }));
}

/**
 * Build the redacted PDF IN PLACE (audit BUG-5 / FUN-41): the loaded document is
 * kept — AcroForm, outlines, named destinations, attachments, page labels, the
 * structure tree, optional-content layers, metadata — and only each flattened
 * page's /Contents and /Resources are replaced by its image, drawn over the
 * visible box (MediaBox, CropBox and /Rotate are untouched). The page's
 * remaining annotations and widgets stay live on top. Unreachable objects (the
 * old content streams, and fonts/images only those pages used) are then
 * garbage-collected so they are not in the output bytes.
 */
export async function buildRedactedPdf(srcBytes: Uint8Array, flattened: FlattenedPage[]): Promise<Uint8Array> {
  const doc = await PDFDocument.load(srcBytes, { updateMetadata: false });
  const ctx = doc.context;
  const pages = doc.getPages();
  for (const f of flattened) {
    const page = pages[f.pageIndex];
    if (!page) throw new Error(`Page ${f.pageIndex + 1} does not exist.`);
    const box = visibleBox(page);
    const img = await doc.embedPng(f.png);
    const name = 'CpdfRedacted';
    const content = ctx.flateStream(`q ${box.width} 0 0 ${box.height} ${box.x} ${box.y} cm /${name} Do Q`);
    page.node.set(PDFName.of('Contents'), ctx.register(content));
    page.node.set(PDFName.of('Resources'), ctx.obj({ XObject: { [name]: img.ref } }));
    page.node.delete(PDFName.of('Thumb'));
    page.node.delete(PDFName.of('PieceInfo'));
  }
  await collectGarbage(doc);
  return doc.save({ useObjectStreams: false });
}

/* ── Everything under a mark that is not page content (audit SEC-1 / FUN-25) ── */

export interface ScrubResult {
  bytes: Uint8Array;
  /** Annotations removed (under a mark, or showing redacted text) incl. links. */
  removedAnnotations: number;
  /** Form fields removed (value + every widget) because a widget is under a mark. */
  removedFields: number;
  /** Metadata / bookmark / structure / comment-text entries scrubbed. */
  scrubbedMetadata: number;
}

const N = (k: string) => PDFName.of(k);

function rectOf(d: PDFDict): UserRect | null {
  const r = d.lookup(N('Rect'));
  if (!(r instanceof PDFArray) || r.size() < 4) return null;
  const v = r.asArray().map((o) => (o instanceof PDFNumber ? o.asNumber() : NaN));
  if (v.some((n) => !Number.isFinite(n))) return null;
  return { left: Math.min(v[0], v[2]), right: Math.max(v[0], v[2]), bottom: Math.min(v[1], v[3]), top: Math.max(v[1], v[3]) };
}
const hits = (a: UserRect, b: UserRect) => a.left < b.right && a.right > b.left && a.bottom < b.top && a.top > b.bottom;

function textOf(o: PDFObject | undefined): string | null {
  return o instanceof PDFString || o instanceof PDFHexString ? o.decodeText() : null;
}
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Remove what a content-stream redaction can't reach:
 *   - every annotation whose /Rect intersects a mark (notes, free text,
 *     highlights, stamps and signature images, links, …) with its /Popup;
 *   - every form field with a widget under a mark — the WHOLE field (value /V,
 *     /DV and every widget on every page), so the value can't survive in the
 *     file or in the field's other widgets;
 *   - `terms` (the text that was under the marks) wherever it also appears:
 *     document Info, XMP metadata, bookmark titles, the structure tree's /Alt,
 *     /ActualText, /E, and annotation text anywhere in the document (comment
 *     /Contents and /RC are rewritten; annotations that DRAW the text — free
 *     text, stamps — and links whose URL holds it are removed).
 * Unreachable objects are garbage-collected so removed things leave the bytes.
 */
export async function scrubUnderMarks(
  srcBytes: Uint8Array,
  rects: (UserRect & { pageIndex: number })[],
  terms: string[] = [],
): Promise<ScrubResult> {
  const doc = await PDFDocument.load(srcBytes, { updateMetadata: false });
  const ctx = doc.context;
  const pages = doc.getPages();
  let removedAnnotations = 0;
  let removedFields = 0;
  let scrubbedMetadata = 0;
  const words = [...new Set(terms.map((t) => t.trim()).filter((t) => t.length >= 3))];
  const has = (s: string | null) => !!s && words.some((w) => s.toLowerCase().includes(w.toLowerCase()));
  const blank = (s: string) => words.reduce((acc, w) => acc.replace(new RegExp(escapeRe(w), 'gi'), '[redacted]'), s);
  const deref = (o: PDFObject | undefined) => (o instanceof PDFRef ? ctx.lookup(o) : o);

  // ── annotations + widgets under marks (or drawing / linking redacted text) ──
  const deadAnnots = new Set<PDFDict>();
  const deadFields = new Set<PDFDict>();
  const terminalField = (w: PDFDict): PDFDict => {
    let cur: PDFDict = w;
    for (let d = 0; d < 32; d++) {
      if (cur.has(N('T'))) return cur;
      const parent = cur.lookup(N('Parent'));
      if (!(parent instanceof PDFDict)) break;
      cur = parent;
    }
    return w;
  };
  for (const [pi, page] of pages.entries()) {
    const marks = rects.filter((r) => r.pageIndex === pi);
    const annots = page.node.lookup(N('Annots'));
    if (!(annots instanceof PDFArray)) continue;
    for (const a of annots.asArray()) {
      const d = deref(a);
      if (!(d instanceof PDFDict)) continue;
      const sub = d.lookup(N('Subtype'));
      const subName = sub instanceof PDFName ? sub.decodeText() : '';
      let dead = false;
      if (marks.length) {
        const r = rectOf(d);
        // No usable /Rect → can't prove it's clear of the mark → remove (fail closed).
        dead = !r || marks.some((m) => hits(r, m));
      }
      if (!dead && words.length) {
        const action = d.lookup(N('A'));
        const uri = action instanceof PDFDict ? textOf(action.lookup(N('URI'))) : null;
        const draws = subName === 'FreeText' || subName === 'Stamp' || subName === 'Widget';
        if (has(uri) || (draws && has(textOf(d.lookup(N('Contents')))))) dead = true;
      }
      if (!dead) continue;
      deadAnnots.add(d);
      const popup = d.lookup(N('Popup'));
      if (popup instanceof PDFDict) deadAnnots.add(popup);
      if (subName === 'Widget') deadFields.add(terminalField(d));
    }
  }
  const isDeadField = (d: PDFDict) => {
    let cur: PDFDict | undefined = d;
    for (let k = 0; cur && k < 32; k++) {
      if (deadFields.has(cur)) return true;
      const p: PDFObject | undefined = cur.lookup(N('Parent'));
      cur = p instanceof PDFDict ? p : undefined;
    }
    return false;
  };
  for (const page of pages) {
    const annots = page.node.lookup(N('Annots'));
    if (!(annots instanceof PDFArray)) continue;
    const keep: PDFObject[] = [];
    for (const a of annots.asArray()) {
      const d = deref(a);
      if (d instanceof PDFDict) {
        const sub = d.lookup(N('Subtype'));
        const subName = sub instanceof PDFName ? sub.decodeText() : '';
        const parent = d.lookup(N('Parent'));
        const dead =
          deadAnnots.has(d) ||
          (subName === 'Widget' && isDeadField(d)) ||
          (subName === 'Popup' && parent instanceof PDFDict && deadAnnots.has(parent));
        if (dead) {
          if (subName !== 'Popup') removedAnnotations++;
          continue;
        }
        // Surviving comment text that quotes the redacted words is rewritten.
        for (const k of ['Contents', 'RC', 'T', 'Subj']) {
          const t = textOf(d.lookup(N(k)));
          if (t && has(t)) {
            d.set(N(k), PDFHexString.fromText(blank(t)));
            scrubbedMetadata++;
          }
        }
      }
      keep.push(a);
    }
    if (keep.length !== annots.size()) page.node.set(N('Annots'), ctx.obj(keep));
  }
  // Detach dead fields from the AcroForm tree.
  const acro = doc.catalog.lookup(N('AcroForm'));
  if (acro instanceof PDFDict && deadFields.size) {
    const prune = (arr: PDFArray, depth: number): PDFArray => {
      const out: PDFObject[] = [];
      for (const k of arr.asArray()) {
        const d = deref(k);
        if (d instanceof PDFDict && deadFields.has(d)) {
          removedFields++;
          continue;
        }
        if (d instanceof PDFDict && depth < 32) {
          const kids = d.lookup(N('Kids'));
          if (kids instanceof PDFArray) d.set(N('Kids'), prune(kids, depth + 1));
        }
        out.push(k);
      }
      return ctx.obj(out);
    };
    const fields = acro.lookup(N('Fields'));
    if (fields instanceof PDFArray) acro.set(N('Fields'), prune(fields, 0));
  }

  // ── the same words in document-level text: Info, XMP, bookmarks, structure ──
  if (words.length) {
    const info = deref(ctx.trailerInfo.Info);
    if (info instanceof PDFDict) {
      for (const [k, v] of info.entries()) {
        if (has(textOf(deref(v)))) {
          info.delete(k);
          scrubbedMetadata++;
        }
      }
    }
    const meta = doc.catalog.lookup(N('Metadata'));
    if (meta instanceof PDFRawStream) {
      let xml = '';
      try {
        xml = new TextDecoder().decode(decodePDFRawStream(meta).decode());
      } catch {
        xml = '';
      }
      // XMP we can't decode can't be proven clean → drop it (fail closed).
      if (!xml || has(xml)) {
        doc.catalog.delete(N('Metadata'));
        scrubbedMetadata++;
      }
    }
    const seen = new Set<PDFDict>();
    const walk = (node: PDFObject | undefined, depth: number) => {
      let cur = node instanceof PDFDict ? node : undefined;
      for (let i = 0; cur && i < 100000 && depth < 64 && !seen.has(cur); i++) {
        seen.add(cur);
        const t = textOf(cur.lookup(N('Title')));
        if (t && has(t)) {
          cur.set(N('Title'), PDFHexString.fromText(blank(t)));
          scrubbedMetadata++;
        }
        walk(cur.lookup(N('First')), depth + 1);
        const next = cur.lookup(N('Next'));
        cur = next instanceof PDFDict ? next : undefined;
      }
    };
    const outlines = doc.catalog.lookup(N('Outlines'));
    if (outlines instanceof PDFDict) walk(outlines.lookup(N('First')), 0);
    const sseen = new Set<PDFDict>();
    const swalk = (o: PDFObject | undefined, depth: number) => {
      if (depth > 256) return;
      const d = deref(o);
      if (d instanceof PDFArray) {
        for (const x of d.asArray()) swalk(x, depth + 1);
        return;
      }
      if (!(d instanceof PDFDict) || sseen.has(d)) return;
      sseen.add(d);
      for (const k of ['Alt', 'ActualText', 'E', 'T']) {
        if (has(textOf(d.lookup(N(k))))) {
          d.delete(N(k));
          scrubbedMetadata++;
        }
      }
      swalk(d.get(N('K')), depth + 1);
    };
    const struct = doc.catalog.lookup(N('StructTreeRoot'));
    if (struct instanceof PDFDict) swalk(struct.get(N('K')), 0);
  }

  await addStandardFontWidths(doc);
  await collectGarbage(doc);
  return { bytes: await doc.save({ useObjectStreams: false }), removedAnnotations, removedFields, scrubbedMetadata };
}

const STANDARD_14: Record<string, string> = {
  Helvetica: 'Helvetica', 'Helvetica-Bold': 'Helvetica-Bold', 'Helvetica-Oblique': 'Helvetica-Oblique',
  'Helvetica-BoldOblique': 'Helvetica-BoldOblique', 'Times-Roman': 'Times-Roman', 'Times-Bold': 'Times-Bold',
  'Times-Italic': 'Times-Italic', 'Times-BoldItalic': 'Times-BoldItalic', Courier: 'Courier',
  'Courier-Bold': 'Courier-Bold', 'Courier-Oblique': 'Courier-Oblique', 'Courier-BoldOblique': 'Courier-BoldOblique',
  Arial: 'Helvetica', 'Arial,Bold': 'Helvetica-Bold', 'Arial,Italic': 'Helvetica-Oblique', 'Arial,BoldItalic': 'Helvetica-BoldOblique',
  TimesNewRoman: 'Times-Roman', 'TimesNewRoman,Bold': 'Times-Bold', 'TimesNewRoman,Italic': 'Times-Italic', 'TimesNewRoman,BoldItalic': 'Times-BoldItalic',
  CourierNew: 'Courier', 'CourierNew,Bold': 'Courier-Bold',
};

/**
 * Give non-embedded standard-14 fonts (WinAnsi or default encoding) an explicit
 * /Widths array from the standard metrics — what a conforming reader already
 * uses to place their glyphs, so rendering is unchanged. pdf-lib and many
 * generators omit it; without metrics the surgical core can't place glyphs and
 * must flatten the page (fail closed), so this keeps such pages as real text.
 */
async function addStandardFontWidths(doc: PDFDocument): Promise<void> {
  const { StandardFonts } = await import('pdf-lib');
  const ctx = doc.context;
  const cp1252 = new TextDecoder('windows-1252');
  let scratch: PDFDocument | null = null;
  const cache = new Map<string, number[] | null>();
  for (const [, obj] of ctx.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFDict)) continue;
    const type = obj.lookup(N('Type'));
    const sub = obj.lookup(N('Subtype'));
    if (!(type instanceof PDFName) || type.decodeText() !== 'Font') continue;
    if (!(sub instanceof PDFName) || sub.decodeText() !== 'Type1' || obj.has(N('Widths')) || obj.has(N('FontDescriptor'))) continue;
    const base = obj.lookup(N('BaseFont'));
    const std = base instanceof PDFName ? STANDARD_14[base.decodeText()] : undefined;
    if (!std) continue;
    const enc = obj.lookup(N('Encoding'));
    // WinAnsi only: the default (StandardEncoding) differs above 0x7F and at the quotes.
    if (!(enc instanceof PDFName && enc.decodeText() === 'WinAnsiEncoding')) continue;
    if (!cache.has(std)) {
      try {
        scratch ??= await PDFDocument.create();
        const f = await scratch.embedFont(std as (typeof StandardFonts)[keyof typeof StandardFonts]);
        const widths: number[] = [];
        for (let code = 32; code <= 255; code++) {
          const ch = cp1252.decode(new Uint8Array([code]));
          let w = 0;
          try {
            w = f.widthOfTextAtSize(ch, 1000);
          } catch {
            w = 0;
          }
          widths.push(Math.round(w));
        }
        cache.set(std, widths);
      } catch {
        cache.set(std, null);
      }
    }
    const widths = cache.get(std);
    if (!widths) continue;
    obj.set(N('FirstChar'), ctx.obj(32));
    obj.set(N('LastChar'), ctx.obj(255));
    obj.set(N('Widths'), ctx.obj(widths));
  }
}
