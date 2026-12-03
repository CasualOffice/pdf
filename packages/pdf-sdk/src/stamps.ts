// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * Stamps (Acrobat's Stamp tool): standard business stamps, dynamic stamps that
 * carry the signer's name + date/time, and custom stamps made from an image.
 *
 * Standard and dynamic stamps are drawn as true VECTOR appearances: a one-page
 * PDF (pdf-lib, lazy) holding a rounded border + bold text, handed to the
 * engine as the STAMP annotation's appearance (`EPDFAnnot_SetAppearanceFromPage`)
 * — so they stay crisp at any zoom and in print, and bake into the file on
 * Download like every other annotation. Custom stamps are images (PNG/JPEG, or
 * SVG rasterised) normalised to PNG and remembered per user in localStorage.
 */

export interface StampDef {
  id: string;
  /** Menu / screen-reader name. */
  label: string;
  /** Text drawn on the stamp. */
  text: string;
  color: string;
  /** PdfAnnotationName (/Name) when the stamp is one of the PDF standard names. */
  pdfName?: number;
  /** Dynamic stamps add "by <name> · <date time>" under the title. */
  dynamic?: boolean;
}

// PdfAnnotationName: Approved=13, Confidential=19, Final=20, ForComment=23, Draft=25, Void=28, Rejected=31.
const GREEN = '#1e7e34';
const RED = '#c5221f';
const BLUE = '#1a5fc8';
const AMBER = '#a35a00';
export const STANDARD_STAMPS: StampDef[] = [
  { id: 'approved', label: 'Approved', text: 'APPROVED', color: GREEN, pdfName: 13 },
  { id: 'rejected', label: 'Rejected', text: 'REJECTED', color: RED, pdfName: 31 },
  { id: 'draft', label: 'Draft', text: 'DRAFT', color: BLUE, pdfName: 25 },
  { id: 'final', label: 'Final', text: 'FINAL', color: GREEN, pdfName: 20 },
  { id: 'confidential', label: 'Confidential', text: 'CONFIDENTIAL', color: RED, pdfName: 19 },
  { id: 'for-comment', label: 'For comment', text: 'FOR COMMENT', color: BLUE, pdfName: 23 },
  { id: 'received', label: 'Received', text: 'RECEIVED', color: AMBER },
  { id: 'void', label: 'Void', text: 'VOID', color: RED, pdfName: 28 },
];
export const DYNAMIC_STAMPS: StampDef[] = [
  { id: 'dyn-approved', label: 'Approved (name & date)', text: 'APPROVED', color: GREEN, pdfName: 13, dynamic: true },
  { id: 'dyn-reviewed', label: 'Reviewed (name & date)', text: 'REVIEWED', color: BLUE, dynamic: true },
  { id: 'dyn-received', label: 'Received (name & date)', text: 'RECEIVED', color: AMBER, dynamic: true },
  { id: 'dyn-revised', label: 'Revised (name & date)', text: 'REVISED', color: RED, dynamic: true },
];
export const stampById = (id: string) => [...STANDARD_STAMPS, ...DYNAMIC_STAMPS].find((s) => s.id === id);

/** "by Alice · 2 Dec 2026, 15:04" — the dynamic stamp's second line. */
export function dynamicLine(name: string, when: Date): string {
  const date = when.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  const time = when.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  return `by ${name || 'Unknown'} · ${date}, ${time}`;
}

const hexRgb = (hex: string) => {
  const n = parseInt(hex.replace('#', ''), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255] as const;
};
const roundedRect = (x: number, y: number, w: number, h: number, r: number) =>
  `M ${x + r} ${y} H ${x + w - r} A ${r} ${r} 0 0 1 ${x + w} ${y + r} V ${y + h - r} A ${r} ${r} 0 0 1 ${x + w - r} ${y + h} H ${x + r} A ${r} ${r} 0 0 1 ${x} ${y + h - r} V ${y + r} A ${r} ${r} 0 0 1 ${x + r} ${y} Z`;

export interface BuiltStamp {
  /** One-page PDF whose page is the stamp's vector appearance. */
  bytes: Uint8Array;
  /** Natural size in PDF points (the default placed size). */
  width: number;
  height: number;
  /** /Contents for the annotation (what readers show + what search sees). */
  contents: string;
}

/** Build the vector appearance for a standard or dynamic stamp. */
export async function buildStampAppearance(def: StampDef, opts: { name?: string; when?: Date } = {}): Promise<BuiltStamp> {
  const { PDFDocument, StandardFonts, rgb } = await import('pdf-lib');
  const doc = await PDFDocument.create();
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const reg = await doc.embedFont(StandardFonts.Helvetica);
  const titleSize = 22;
  const subSize = 8.5;
  const sub = def.dynamic ? dynamicLine(opts.name ?? '', opts.when ?? new Date()) : '';
  const titleW = bold.widthOfTextAtSize(def.text, titleSize);
  const subW = sub ? reg.widthOfTextAtSize(sub, subSize) : 0;
  const bw = 2.5;
  const padX = 14;
  const padY = 8;
  const capH = titleSize * 0.72;
  const width = Math.ceil(Math.max(titleW, subW) + 2 * padX);
  const height = Math.ceil(padY * 2 + capH + (sub ? subSize + 6 : 0));
  const page = doc.addPage([width, height]);
  const [r, g, b] = hexRgb(def.color);
  const ink = rgb(r, g, b);
  // Rounded border (+ a faint tint) — drawSvgPath's origin is top-left, y down.
  page.drawSvgPath(roundedRect(bw / 2, bw / 2, width - bw, height - bw, 6), {
    x: 0, y: height, borderColor: ink, borderWidth: bw, color: ink, opacity: 0.06, borderOpacity: 1,
  });
  const titleY = height - padY - capH;
  page.drawText(def.text, { x: (width - titleW) / 2, y: titleY, size: titleSize, font: bold, color: ink });
  if (sub) page.drawText(sub, { x: (width - subW) / 2, y: padY, size: subSize, font: reg, color: ink });
  const bytes = await doc.save();
  const contents = sub ? `${def.text} ${sub}` : def.text;
  return { bytes, width, height, contents };
}

/* ── Custom stamps (image), remembered per user ────────────────────────────── */

export interface CustomStamp {
  id: string;
  name: string;
  /** PNG data URL (normalised + downscaled). */
  dataUrl: string;
  w: number;
  h: number;
}

const storeKey = (user: string) => `casualpdf.customStamps:${user || 'default'}`;
const MAX_CUSTOM = 24;

export function loadCustomStamps(user: string): CustomStamp[] {
  try {
    const raw = localStorage.getItem(storeKey(user));
    const list = raw ? (JSON.parse(raw) as unknown) : [];
    if (!Array.isArray(list)) return [];
    return list.filter((s): s is CustomStamp =>
      !!s && typeof s.id === 'string' && typeof s.name === 'string' && typeof s.dataUrl === 'string' &&
      s.dataUrl.startsWith('data:image/png;base64,') && s.w > 0 && s.h > 0);
  } catch {
    return [];
  }
}

/** Persist; returns false when storage is unavailable or full (the stamp
 *  still works for this session). */
export function saveCustomStamps(user: string, list: CustomStamp[]): boolean {
  try {
    localStorage.setItem(storeKey(user), JSON.stringify(list.slice(0, MAX_CUSTOM)));
    return true;
  } catch {
    return false;
  }
}

/** Decode a PNG / JPEG / SVG file and re-encode it as a PNG no larger than
 *  `maxEdge` px (SVGs are rasterised here). Browser-only. */
export async function imageFileToPng(file: File, maxEdge = 640): Promise<{ dataUrl: string; w: number; h: number }> {
  const isSvg = file.type === 'image/svg+xml' || /\.svg$/i.test(file.name);
  if (!isSvg && file.type !== 'image/png' && file.type !== 'image/jpeg') throw new Error('Choose a PNG, JPEG or SVG image.');
  const url = URL.createObjectURL(isSvg ? new Blob([await file.text()], { type: 'image/svg+xml' }) : file);
  try {
    const img = new Image();
    img.decoding = 'async';
    img.src = url;
    await img.decode();
    let w = img.naturalWidth || 300;
    let h = img.naturalHeight || 150;
    // Vector art is rasterised AT maxEdge (crisp); bitmaps only ever shrink.
    const fit = maxEdge / Math.max(w, h);
    const k = isSvg ? fit : Math.min(1, fit);
    w = Math.max(1, Math.round(w * k));
    h = Math.max(1, Math.round(h * k));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas unavailable');
    ctx.drawImage(img, 0, 0, w, h);
    return { dataUrl: canvas.toDataURL('image/png'), w, h };
  } catch (e) {
    throw e instanceof Error && e.message.startsWith('Choose') ? e : new Error('That image could not be read.');
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function dataUrlBytes(dataUrl: string): ArrayBuffer {
  const b64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out.buffer;
}
