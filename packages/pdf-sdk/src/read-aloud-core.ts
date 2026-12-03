// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * Read aloud — the pure part (no DOM, no speech): split a page's extracted text
 * into sentences, and map a sentence's character range back to on-page
 * rectangles (fractional top-left, the same space as `extract.ts` runs) so the
 * spoken sentence can be highlighted.
 *
 * Input is `extract.ts` `PageText`: runs in reading order, joined by `\n`, each
 * with `charStart/charEnd` and a `frac` rect. A run covers one visual line
 * segment; a sentence that starts or ends mid-run is highlighted proportionally
 * (uniform advance — close enough for a reading cursor, never used for removal).
 */

export interface SentenceSpan {
  /** Inclusive-exclusive offsets into the page text. */
  start: number;
  end: number;
  /** The text to speak (whitespace collapsed, line-end hyphenation joined). */
  text: string;
}

export interface FracRect { x: number; y: number; w: number; h: number }
export interface RunLike { charStart: number; charEnd: number; frac: FracRect }

/** Text normalised for speech: line breaks become spaces, a word hyphenated
 *  across a line end ("exam-\nple") is joined, whitespace collapsed. */
export function speakable(s: string): string {
  return s.replace(/(\p{L})-\n(\p{Ll})/gu, '$1$2').replace(/\s+/g, ' ').trim();
}

const ABBREV = /\b(?:Mr|Mrs|Ms|Dr|Prof|Sr|Jr|St|vs|etc|e\.g|i\.e|Fig|No|Inc|Ltd|Co|cf|approx)\.$/i;

/**
 * Sentences of `text` with their offsets. Uses `Intl.Segmenter` when available
 * (locale-aware), else a punctuation rule. A run of text with no terminal
 * punctuation (headings, table cells) is split at blank-ish line structure so
 * one utterance never grows unboundedly (some engines cut long utterances off).
 */
export function splitSentences(text: string, locale?: string): SentenceSpan[] {
  const raw: { start: number; end: number }[] = [];
  const Seg = (Intl as unknown as { Segmenter?: new (l?: string, o?: { granularity: string }) => { segment(s: string): Iterable<{ segment: string; index: number }> } }).Segmenter;
  if (Seg) {
    for (const s of new Seg(locale, { granularity: 'sentence' }).segment(text)) raw.push({ start: s.index, end: s.index + s.segment.length });
  } else {
    const re = /[^.!?…。！？]+(?:[.!?…。！？]+["'”’)\]]*|$)\s*/gu;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) && m[0].length) raw.push({ start: m.index, end: m.index + m[0].length });
  }
  // Re-join splits after common abbreviations ("Dr. Smith").
  const merged: { start: number; end: number }[] = [];
  for (const r of raw) {
    const prev = merged[merged.length - 1];
    if (prev && ABBREV.test(text.slice(prev.start, prev.end).trimEnd())) prev.end = r.end;
    else merged.push({ ...r });
  }
  // Split over-long sentences (no punctuation: lists, tables) at line breaks.
  const MAX = 240;
  const out: SentenceSpan[] = [];
  const push = (start: number, end: number) => {
    const t = speakable(text.slice(start, end));
    if (!/[\p{L}\p{N}]/u.test(t)) return;
    // Trim offsets to the non-space content so highlights hug the words.
    while (start < end && /\s/.test(text[start]!)) start++;
    while (end > start && /\s/.test(text[end - 1]!)) end--;
    out.push({ start, end, text: t });
  };
  for (const r of merged) {
    if (r.end - r.start <= MAX) { push(r.start, r.end); continue; }
    let a = r.start;
    for (let i = r.start; i < r.end; i++) {
      if (text[i] === '\n' && i - a >= 40) { push(a, i); a = i + 1; }
    }
    if (a < r.end) push(a, r.end);
  }
  return out;
}

/** The sentence containing (or first after) `offset`. -1 when none. */
export function sentenceAt(spans: SentenceSpan[], offset: number): number {
  for (let i = 0; i < spans.length; i++) if (spans[i]!.end > offset) return i;
  return -1;
}

/**
 * Rectangles covering text offsets [start, end) — one per run touched, cut
 * proportionally where the range starts/ends inside a run.
 */
export function rangeRects(runs: RunLike[], start: number, end: number): FracRect[] {
  const out: FracRect[] = [];
  for (const r of runs) {
    if (r.charEnd <= start || r.charStart >= end) continue;
    const len = Math.max(1, r.charEnd - r.charStart);
    const a = (Math.max(start, r.charStart) - r.charStart) / len;
    const b = (Math.min(end, r.charEnd) - r.charStart) / len;
    out.push({ x: r.frac.x + r.frac.w * a, y: r.frac.y, w: r.frac.w * (b - a), h: r.frac.h });
  }
  return out;
}

/** Where to start reading inside `text` for a selected string: the offset of
 *  its first occurrence (whitespace-insensitive), or 0 when not found. */
export function offsetOfSelection(text: string, selected: string): number {
  const want = selected.replace(/\s+/g, ' ').trim().slice(0, 60);
  if (!want) return 0;
  // Build a whitespace-collapsed copy with a map back to original offsets.
  let flat = '';
  const map: number[] = [];
  let lastSpace = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (/\s/.test(ch)) { if (!lastSpace) { flat += ' '; map.push(i); } lastSpace = true; }
    else { flat += ch; map.push(i); lastSpace = false; }
  }
  const at = flat.indexOf(want);
  return at < 0 ? 0 : map[at]!;
}
