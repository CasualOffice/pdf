// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * The signature placeholder, written as a REAL incremental update (ISO 32000-1
 * §7.5.6) — the original bytes are never touched, and every object the update
 * changes is written out WHOLE as a new revision of that object:
 *
 *   • a new signature dictionary (`/Type /Sig`, `/ByteRange` + zero-filled
 *     `/Contents` placeholder that @signpdf/signpdf fills in);
 *   • a new signature field / widget (`/FT /Sig`, invisible, on page 1);
 *   • page 1 again, with the widget appended to `/Annots` (or its `/Annots`
 *     array object, when that is indirect);
 *   • the AcroForm again (or the catalog when the AcroForm is inline / absent),
 *     with the new field APPENDED to the existing `/Fields` (or its array object)
 *     and `/SigFlags 3`;
 *   • a cross-reference section of the same KIND as the file's last one (classic
 *     table or cross-reference stream), `/Prev` → the previous section.
 *
 * Objects are parsed by pdf-lib (classic xref, xref streams, object streams) and
 * re-serialised by pdf-lib's own object writer, so nothing is spliced into the
 * raw text of a dictionary. This replaces @signpdf/placeholder-plain, which
 * spliced text into the raw dictionary slice and wrote `/AcroForm` after the
 * catalog had already closed (LibreOffice / ReportLab / PDF/A files — audit
 * FUN-22) and `/Fields [EO 0 R …]` when a form already existed (FUN-23).
 *
 * Throws `PlaceholderError`: `code: 'damaged'` when the file's own
 * cross-reference chain can't be followed (the caller may normalise an UNSIGNED
 * file first), `'encrypted'` for password-protected files (new objects would
 * need to be encrypted with the file key — not supported).
 */
import type { PDFObject, PDFRef as PDFRefT, PDFDict as PDFDictT } from 'pdf-lib';

export type PlaceholderErrorCode = 'damaged' | 'encrypted' | 'no-pages';

export class PlaceholderError extends Error {
  constructor(public code: PlaceholderErrorCode, message: string) {
    super(message);
    this.name = 'PlaceholderError';
  }
}

export interface PlaceholderOptions {
  reason?: string;
  contactInfo?: string;
  name?: string;
  location?: string;
  /** Bytes reserved for the DER PKCS#7 (the hex placeholder is twice this). */
  signatureLength?: number;
  /** Signing time for `/M` (defaults to now). */
  date?: Date;
}

export interface PlaceholderResult {
  bytes: Uint8Array;
  /** The new field's partial name (`/T`). */
  fieldName: string;
  /** Object number of the new signature field / widget. */
  widgetObject: number;
  /** Object number of the new signature dictionary. */
  sigObject: number;
}

/** @signpdf/signpdf looks for exactly this ByteRange placeholder. */
export const BYTE_RANGE_PLACEHOLDER = '/ByteRange [0 /********** /********** /**********]';

const latin1 = (u8: Uint8Array, from = 0, to = u8.length): string => {
  let s = '';
  for (let i = from; i < to; i += 8192) s += String.fromCharCode(...u8.subarray(i, Math.min(to, i + 8192)));
  return s;
};
const fromLatin1 = (s: string): Uint8Array => {
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 0xff;
  return out;
};

/** The offset in the last `startxref`, or null. */
export function lastStartxref(pdf: Uint8Array): number | null {
  const tail = latin1(pdf, Math.max(0, pdf.length - 4096));
  const m = /startxref\s+(\d+)\s*(?:%%EOF)?[^]*$/.exec(tail);
  if (!m) return null;
  // The LAST occurrence wins.
  const all = [...tail.matchAll(/startxref\s+(\d+)/g)];
  return Number(all[all.length - 1][1]);
}

type XrefKind = 'table' | 'stream';

/** What sits at the startxref offset: a classic table, an xref stream, or junk. */
export function xrefKindAt(pdf: Uint8Array, offset: number): XrefKind | null {
  if (!Number.isInteger(offset) || offset < 0 || offset >= pdf.length) return null;
  const head = latin1(pdf, offset, Math.min(pdf.length, offset + 1024));
  if (/^xref\b/.test(head)) return 'table';
  if (/^\d+\s+\d+\s+obj\b[^]*?\/Type\s*\/XRef\b/.test(head)) return 'stream';
  return null;
}

/** `/Size` of the last cross-reference section (trailer or xref stream dict). */
function lastSize(pdf: Uint8Array, offset: number, kind: XrefKind): number {
  const s = latin1(pdf, offset, pdf.length);
  const region = kind === 'table' ? s.slice(s.indexOf('trailer')) : s;
  const m = /\/Size\s+(\d+)/.exec(region);
  return m ? Number(m[1]) : 0;
}

/** PDF text string: literal for printable ASCII, UTF-16BE hex otherwise. */
function pdfText(s: string): string {
  if (/^[\x20-\x7e]*$/.test(s)) return `(${s.replace(/[\\()]/g, (c) => `\\${c}`)})`;
  let hex = 'FEFF';
  for (let i = 0; i < s.length; i++) hex += s.charCodeAt(i).toString(16).padStart(4, '0');
  return `<${hex.toUpperCase()}>`;
}

function pdfDate(d: Date): string {
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  return `(D:${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}Z)`;
}

function serialize(obj: PDFObject): string {
  const buf = new Uint8Array(obj.sizeInBytes());
  obj.copyBytesInto(buf, 0);
  return latin1(buf);
}

interface OutObject {
  num: number;
  gen: number;
  body: string;
}

/**
 * Append an invisible signature field + placeholder to `pdf` as an incremental
 * update. See the module comment.
 */
export async function addSignaturePlaceholder(pdf: Uint8Array, opts: PlaceholderOptions = {}): Promise<PlaceholderResult> {
  const startxref = lastStartxref(pdf);
  const kind = startxref == null ? null : xrefKindAt(pdf, startxref);
  if (startxref == null || !kind) {
    throw new PlaceholderError('damaged', 'The file’s cross-reference table is damaged.');
  }
  const { PDFDocument, PDFName, PDFDict, PDFArray, PDFRef, PDFString, PDFHexString } = await import('pdf-lib');
  let doc;
  try {
    doc = await PDFDocument.load(pdf, { ignoreEncryption: true, updateMetadata: false });
  } catch {
    throw new PlaceholderError('damaged', 'The file couldn’t be read as a PDF.');
  }
  const ctx = doc.context;
  const N = (k: string) => PDFName.of(k);
  if (ctx.trailerInfo.Encrypt) {
    throw new PlaceholderError('encrypted', 'This PDF is password-protected. Remove the password (Tools → Unlock PDF) before signing it.');
  }
  const rootRef = ctx.trailerInfo.Root;
  if (!(rootRef instanceof PDFRef)) throw new PlaceholderError('damaged', 'The file has no document catalog.');
  const catalog = ctx.lookup(rootRef);
  if (!(catalog instanceof PDFDict)) throw new PlaceholderError('damaged', 'The file has no document catalog.');
  const pages = doc.getPages();
  if (!pages.length) throw new PlaceholderError('no-pages', 'The file has no pages to sign.');
  const page = pages[0];

  // ── object numbers ────────────────────────────────────────────────────────
  let next = Math.max(lastSize(pdf, startxref, kind), ctx.largestObjectNumber + 1);
  const sigNum = next++;
  const widgetNum = next++;
  const changed: OutObject[] = [];
  const touch = (ref: PDFRefT, obj: PDFObject) => {
    changed.push({ num: ref.objectNumber, gen: ref.generationNumber, body: serialize(obj) });
  };

  // ── field name: unique among the top-level fields ─────────────────────────
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const resolve = (o: any) => (o instanceof PDFRef ? ctx.lookup(o) : o);
  const acroRaw = catalog.get(N('AcroForm'));
  const acro = resolve(acroRaw);
  const fieldsRaw = acro instanceof PDFDict ? acro.get(N('Fields')) : undefined;
  const fields = resolve(fieldsRaw);
  const names = new Set<string>();
  if (fields instanceof PDFArray) {
    for (const f of fields.asArray()) {
      const t = resolve(f) instanceof PDFDict ? resolve((resolve(f) as PDFDictT).get(N('T'))) : null;
      if (t instanceof PDFString || t instanceof PDFHexString) names.add(t.decodeText());
    }
  }
  let k = 1;
  while (names.has(`Signature${k}`)) k++;
  const fieldName = `Signature${k}`;

  // ── the signature dictionary + the field/widget ───────────────────────────
  const sigLen = opts.signatureLength ?? 8192;
  const sigBody =
    `<< /Type /Sig /Filter /Adobe.PPKLite /SubFilter /adbe.pkcs7.detached ${BYTE_RANGE_PLACEHOLDER} ` +
    `/Contents <${'0'.repeat(sigLen * 2)}> ` +
    `/Reason ${pdfText(opts.reason ?? '')} /M ${pdfDate(opts.date ?? new Date())} ` +
    `/ContactInfo ${pdfText(opts.contactInfo ?? '')} /Name ${pdfText(opts.name ?? '')} /Location ${pdfText(opts.location ?? '')} >>`;
  const widgetRef = PDFRef.of(widgetNum, 0);
  const widgetBody =
    `<< /Type /Annot /Subtype /Widget /FT /Sig /Rect [0 0 0 0] /F 132 /T ${pdfText(fieldName)} ` +
    `/V ${sigNum} 0 R /P ${page.ref.objectNumber} ${page.ref.generationNumber} R >>`;

  // ── page: append the widget to /Annots ────────────────────────────────────
  const annotsRaw = page.node.get(N('Annots'));
  if (annotsRaw instanceof PDFRef) {
    const arr = ctx.lookup(annotsRaw);
    if (!(arr instanceof PDFArray)) throw new PlaceholderError('damaged', 'Page 1 has a broken annotation list.');
    arr.push(widgetRef);
    touch(annotsRaw, arr);
  } else {
    if (annotsRaw instanceof PDFArray) annotsRaw.push(widgetRef);
    else page.node.set(N('Annots'), ctx.obj([widgetRef]));
    touch(page.ref, page.node);
  }

  // ── AcroForm: APPEND to /Fields, set /SigFlags ────────────────────────────
  const sigFlags = ctx.obj(3);
  if (acro instanceof PDFDict) {
    if (fieldsRaw instanceof PDFRef) {
      if (!(fields instanceof PDFArray)) throw new PlaceholderError('damaged', 'The form’s field list is broken.');
      fields.push(widgetRef);
      touch(fieldsRaw, fields);
    } else if (fields instanceof PDFArray) {
      fields.push(widgetRef);
    } else {
      acro.set(N('Fields'), ctx.obj([widgetRef]));
    }
    const flags = resolve(acro.get(N('SigFlags')));
    const cur = flags && typeof (flags as { asNumber?: () => number }).asNumber === 'function' ? (flags as { asNumber(): number }).asNumber() : 0;
    acro.set(N('SigFlags'), ctx.obj(cur | 3));
    if (acroRaw instanceof PDFRef) {
      // Fields may have been written as its own object above; the AcroForm dict
      // itself changed only if /Fields was inline or /SigFlags changed — write it
      // again either way (cheap, and keeps the update self-contained).
      touch(acroRaw, acro);
    } else {
      touch(rootRef, catalog);
    }
  } else {
    const afNum = next++;
    const afRef = PDFRef.of(afNum, 0);
    const af = ctx.obj({ Fields: [widgetRef], SigFlags: sigFlags });
    changed.push({ num: afNum, gen: 0, body: serialize(af) });
    catalog.set(N('AcroForm'), afRef);
    touch(rootRef, catalog);
  }

  const objects: OutObject[] = [
    { num: sigNum, gen: 0, body: sigBody },
    { num: widgetNum, gen: 0, body: widgetBody },
    ...dedupe(changed),
  ];

  // ── write: original bytes, then the new revision ──────────────────────────
  let out = latin1(pdf);
  const lastByte = pdf[pdf.length - 1];
  if (lastByte !== 0x0a && lastByte !== 0x0d) out += '\n';
  const offsets = new Map<number, { off: number; gen: number }>();
  for (const o of objects) {
    offsets.set(o.num, { off: out.length, gen: o.gen });
    out += `${o.num} ${o.gen} obj\n${o.body}\nendobj\n`;
  }

  const trailerExtras = [`/Root ${rootRef.objectNumber} ${rootRef.generationNumber} R`];
  const info = ctx.trailerInfo.Info;
  if (info instanceof PDFRef) trailerExtras.push(`/Info ${info.objectNumber} ${info.generationNumber} R`);
  const id = ctx.trailerInfo.ID;
  trailerExtras.push(`/ID ${id instanceof PDFArray ? serialize(id) : randomId()}`);

  const xrefOff = out.length;
  if (kind === 'table') {
    const size = next;
    out += 'xref\n';
    for (const [start, run] of subsections([...offsets.keys()])) {
      out += `${start} ${run.length}\n`;
      for (const n of run) {
        const e = offsets.get(n)!;
        out += `${String(e.off).padStart(10, '0')} ${String(e.gen).padStart(5, '0')} n \n`;
      }
    }
    out += `trailer\n<< /Size ${size} ${trailerExtras.join(' ')} /Prev ${startxref} >>\n`;
  } else {
    // Cross-reference stream (the file already uses them; a classic table after
    // an xref stream is legal only in hybrid files, so match the file's kind).
    const xNum = next++;
    offsets.set(xNum, { off: xrefOff, gen: 0 });
    const size = next;
    const nums = [...offsets.keys()];
    const index: number[] = [];
    let data = '';
    for (const [start, run] of subsections(nums)) {
      index.push(start, run.length);
      for (const n of run) {
        const e = offsets.get(n)!;
        data += String.fromCharCode(1, (e.off >>> 24) & 0xff, (e.off >>> 16) & 0xff, (e.off >>> 8) & 0xff, e.off & 0xff, (e.gen >>> 8) & 0xff, e.gen & 0xff);
      }
    }
    out +=
      `${xNum} 0 obj\n<< /Type /XRef /Size ${size} /Index [${index.join(' ')}] /W [1 4 2] ${trailerExtras.join(' ')} ` +
      `/Prev ${startxref} /Length ${data.length} >>\nstream\n${data}\nendstream\nendobj\n`;
  }
  out += `startxref\n${xrefOff}\n%%EOF\n`;

  const bytes = fromLatin1(out);
  // Self-check: every entry we wrote points at its own "N G obj".
  for (const [num, e] of offsets) {
    const at = latin1(bytes, e.off, Math.min(bytes.length, e.off + 24));
    if (!at.startsWith(`${num} ${e.gen} obj`)) throw new PlaceholderError('damaged', 'Internal error writing the signature (cross-reference mismatch).');
  }
  return { bytes, fieldName, widgetObject: widgetNum, sigObject: sigNum };
}

/** The last write of an object wins (the same object may be touched twice). */
function dedupe(objs: OutObject[]): OutObject[] {
  const m = new Map<number, OutObject>();
  for (const o of objs) m.set(o.num, o);
  return [...m.values()];
}

/** Group sorted object numbers into contiguous runs → [start, numbers]. */
function subsections(nums: number[]): [number, number[]][] {
  const sorted = [...nums].sort((a, b) => a - b);
  const out: [number, number[]][] = [];
  for (const n of sorted) {
    const last = out[out.length - 1];
    if (last && last[1][last[1].length - 1] === n - 1) last[1].push(n);
    else out.push([n, [n]]);
  }
  return out;
}

function randomId(): string {
  const r = new Uint8Array(16);
  crypto.getRandomValues(r);
  const h = Array.from(r, (b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();
  return `[<${h}> <${h}>]`;
}
