// Copyright (c) 2026 Casual Office. SPDX-License-Identifier: Apache-2.0
/**
 * Styled spans for the Edit-text tool — pure model, no PDFium / DOM imports
 * (unit-tested in Node, tools/render-parity/verify-textedit-spans.test.ts).
 *
 * A line of PDF text is often several styles: "Total: **1,280.00 EUR** due
 * *now*" is four show-text operators in three fonts. Editing it as one plain
 * string with one style flattens that (bold words lose bold, or everything
 * turns bold). So a run is modelled as SPANS — consecutive text with one font /
 * weight / italic / size / colour each — and an edit is diffed span-by-span:
 *
 *   prefix  — leading spans whose text AND style are unchanged → left untouched
 *             (their glyphs never move, never change font);
 *   middle  — what the user actually changed → rewritten, each output span in
 *             its own matched face;
 *   suffix  — trailing unchanged spans → kept, only shifted horizontally by the
 *             width difference of the middle so nothing overlaps.
 */

/** The visual style of one span. */
export interface SpanStyle {
  /** Base font name, subset tag stripped ("Arial-BoldMT", "Helvetica"). */
  fontBaseName: string;
  /** CSS font-family fallback stack (serif / sans / mono). */
  fontFamily: string;
  /** CSS weight 100–900. */
  fontWeight: number;
  fontItalic: boolean;
  /** Rendered size in PDF points. */
  fontSizePt: number;
  /** CSS colour, "rgb(r, g, b)". */
  color: string;
  // ── Text state carried with the style (read from the page; all optional) ──
  /** Text render mode 0–7 (0 fill, 1 stroke/outline, 2 fill+stroke, 3 invisible …). */
  renderMode?: number;
  /** Stroke colour (CSS) and width (points) — outline text. */
  stroke?: string;
  strokeWidth?: number;
  /** Fill opacity 0–1 (ExtGState /ca). */
  opacity?: number;
  /** Character / word spacing (Tc / Tw), unscaled text-space units. */
  tc?: number;
  tw?: number;
  /** Id of the document's own embedded face registered for the inline editor
   *  (textedit-fontface.ts). Not part of the style identity. */
  faceId?: string;
}

/** A span of a run as found on the page. */
export interface PdfTextSpan extends SpanStyle {
  text: string;
  /** PDFium page-object indices drawing this span. */
  indices: number[];
  /** Horizontal extent in PDF user space. */
  left: number;
  right: number;
  /** True when the span's font is an embedded subset ("ABCDEF+Name"). */
  subsetted: boolean;
  /** Extent along the run's baseline (run frame, see textedit-geom.ts); for
   *  upright text u = x − run origin x. */
  u0?: number;
  u1?: number;
  /** Identity of the PDF font object (base name + embedded program size). */
  fontKey?: string;
}

/** A span of the edited text (what the editor produces). */
export interface EditSpan {
  text: string;
  style: SpanStyle;
}

export const isBold = (s: Pick<SpanStyle, 'fontWeight'>) => s.fontWeight >= 600;

/** Identity of a style for diffing / merging: the face (family + bold + italic),
 *  size to 0.1 pt and colour. */
export function styleKey(s: SpanStyle): string {
  return [
    s.fontBaseName.toLowerCase(), isBold(s) ? 'b' : 'r', s.fontItalic ? 'i' : 'n', Math.round(s.fontSizePt * 10), s.color.replace(/\s+/g, ''),
    (s.renderMode ?? 0) % 4, Math.round((s.opacity ?? 1) * 100), (s.stroke ?? '').replace(/\s+/g, ''),
  ].join('|');
}
export const sameStyle = (a: SpanStyle, b: SpanStyle) => styleKey(a) === styleKey(b);

/** Merge adjacent same-style spans and drop empty ones. */
export function normalizeSpans(spans: EditSpan[]): EditSpan[] {
  const out: EditSpan[] = [];
  for (const s of spans) {
    if (!s.text) continue;
    const last = out[out.length - 1];
    if (last && sameStyle(last.style, s.style)) last.text += s.text;
    else out.push({ text: s.text, style: s.style });
  }
  return out;
}

/** The editable form of a run's spans (style only — positions dropped). */
export function toEditSpans(spans: PdfTextSpan[]): EditSpan[] {
  return normalizeSpans(spans.map((s) => ({ text: s.text, style: pickStyle(s) })));
}

export function pickStyle(s: SpanStyle): SpanStyle {
  const out: SpanStyle = { fontBaseName: s.fontBaseName, fontFamily: s.fontFamily, fontWeight: s.fontWeight, fontItalic: s.fontItalic, fontSizePt: s.fontSizePt, color: s.color };
  for (const k of ['renderMode', 'stroke', 'strokeWidth', 'opacity', 'tc', 'tw', 'faceId'] as const) {
    if (s[k] !== undefined) (out as unknown as Record<string, unknown>)[k] = s[k];
  }
  return out;
}

export const spansText = (spans: { text: string }[]) => spans.map((s) => s.text).join('');

export interface SpanDiff {
  /** Number of leading original spans kept untouched (= leading output spans). */
  prefix: number;
  /** Number of trailing spans kept (same count in original and output). */
  suffix: number;
  /** Original spans being replaced: orig.slice(prefix, orig.length - suffix). */
  oldMiddle: number[];
  /** Output spans to write: out.slice(prefix, out.length - suffix). */
  newMiddle: EditSpan[];
}

const spanEq = (a: { text: string; style: SpanStyle }, b: EditSpan) => a.text === b.text && sameStyle(a.style, b.style);

/**
 * Diff original spans against edited spans. Spans are compared whole (text +
 * style), so an edit inside one span touches only that span, and a ⌘B over a
 * word splits only the span it sits in.
 */
export function diffSpans(orig: { text: string; style: SpanStyle }[], out: EditSpan[]): SpanDiff {
  const o = orig;
  const n = normalizeSpans(out);
  let prefix = 0;
  while (prefix < o.length && prefix < n.length && spanEq(o[prefix], n[prefix])) prefix++;
  let suffix = 0;
  while (
    suffix < o.length - prefix &&
    suffix < n.length - prefix &&
    spanEq(o[o.length - 1 - suffix], n[n.length - 1 - suffix])
  ) suffix++;
  const oldMiddle: number[] = [];
  for (let i = prefix; i < o.length - suffix; i++) oldMiddle.push(i);
  return { prefix, suffix, oldMiddle, newMiddle: n.slice(prefix, n.length - suffix) };
}

/** Group a run's objects (left→right, with their per-object style and text
 *  piece) into spans: adjacent objects with the same style merge. */
export function buildSpans(
  members: { index: number; piece: string; left: number; right: number; style: SpanStyle; subsetted: boolean; u0?: number; u1?: number; fontKey?: string }[],
): PdfTextSpan[] {
  const out: PdfTextSpan[] = [];
  for (const m of members) {
    const last = out[out.length - 1];
    // One space between words: PDFium reports a generated space after an object
    // followed by a gap, while the next object may start with its own (real)
    // space — keep the real one (it is part of that object's advance).
    if (last && /\s$/.test(last.text) && /^\s/.test(m.piece)) last.text = last.text.replace(/\s+$/, '');
    if (last && sameStyle(last, m.style) && last.subsetted === m.subsetted && last.fontKey === m.fontKey) {
      last.text += m.piece;
      last.indices.push(m.index);
      last.right = Math.max(last.right, m.right);
      if (m.u1 !== undefined) last.u1 = Math.max(last.u1 ?? m.u1, m.u1);
    } else {
      const sp: PdfTextSpan = { ...pickStyle(m.style), text: m.piece, indices: [m.index], left: m.left, right: m.right, subsetted: m.subsetted };
      if (m.u0 !== undefined) { sp.u0 = m.u0; sp.u1 = m.u1; }
      if (m.fontKey !== undefined) sp.fontKey = m.fontKey;
      out.push(sp);
    }
  }
  // The run's text is trimmed (PDFium appends a generated space after an object
  // followed by a gap — layout, not content); keep the spans consistent with it.
  if (out.length) {
    out[0].text = out[0].text.replace(/^\s+/, '');
    out[out.length - 1].text = out[out.length - 1].text.replace(/\s+$/, '');
  }
  return out.filter((s) => s.text.length > 0);
}
