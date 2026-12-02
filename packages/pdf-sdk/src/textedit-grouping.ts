// Copyright (c) 2026 Casual Office. SPDX-License-Identifier: Apache-2.0
/**
 * Pure grouping of PDF text objects into editable runs for the Edit-text tool.
 *
 * PDFium gives us positioned text OBJECTS (one per show-text operator, which
 * can be a phrase, a word or a single glyph). The editor needs logical runs:
 * the words of one phrase together, but visually separate things on the same
 * baseline — table cells, columns, "Section 2 ········ Page 4", label/value
 * pairs, a right-aligned page number next to a heading — kept APART, because
 * an edit rewrites a run at its first object's position and suppresses the
 * rest. Merging two phrases into one run therefore collapses them into one
 * line on edit.
 *
 * The thresholds follow the two reference text extractors:
 *  - PDF.js (`src/core/evaluator.js`, getTextContent): a horizontal gap in
 *    [0.102, 0.6] × fontSize is an in-flow word space (`SPACE_IN_FLOW_MIN/
 *    MAX_FACTOR`); a wider gap breaks the flow into a new text item; a gap
 *    below 0.102 × fontSize is tracking, not a space (`TRACKING_SPACE_FACTOR`).
 *  - pdfminer.six (`layout.py`, LAParams): `line_overlap = 0.5` (same line when
 *    vertical overlap > 0.5 × the smaller height); `char_margin = 2.0` × the
 *    character width (≈ 1 em for average Latin glyphs, whose advance is ~0.5 em)
 *    as the largest gap still inside a line.
 *
 * Our rule, per pair of consecutive objects on one baseline, with `em` = the
 * larger of the two rendered font sizes:
 *  - gap ≤ 0.6 em (PDF.js in-flow space) → same run, always.
 *  - otherwise compare to the line's own word spacing: `medianWordGap` = the
 *    median of the line's gaps that are real spaces (> 0.102 em). Justified
 *    text stretches every word gap about equally, so a gap is only a column
 *    break when it is an OUTLIER: split when gap > clamp(2 × median, 0.8 em,
 *    2 em). With fewer than 3 word gaps there is no line evidence, so the
 *    pdfminer-style 1 em limit applies.
 *  - a font-size jump > 25 % on the same baseline (heading + page number, drop
 *    cap) splits.
 *  - a symbol / icon / emoji object (Symbol, ZapfDingbats, Wingdings, icon
 *    fonts, private-use codepoints, bullets, dingbats, pictographs) is its own
 *    run and is marked non-editable, so it is never rewritten (re-encoding a
 *    symbol font through a text font produces tofu or a different glyph).
 *
 * No PDFium / DOM imports: unit-tested in Node (tools/render-parity).
 */

/** Geometry + font facts for one PDFium text object. */
export interface TextObjGeom {
  /** PDFium page-object index. */
  index: number;
  text: string;
  /** Bounds in PDF user space. */
  left: number;
  bottom: number;
  right: number;
  top: number;
  /** Baseline y (text origin). Falls back to `bottom` when unknown. */
  baseline?: number;
  /** Rendered font size in points (design size × matrix scale). Falls back to the box height. */
  fontSize?: number;
  /** Base font name (subset tag allowed). */
  fontName?: string;
  /** Invisible text (render mode 3 — e.g. an OCR layer over a scan). Never
   *  grouped with visible text: editing one must not rewrite the other. */
  invisible?: boolean;
  /** Text origin x (matrix e) — where the first glyph's pen starts; `left` is
   *  the ink box, which is inset by the glyph's side bearing. */
  originX?: number;
}

export interface RunGroup {
  members: TextObjGeom[];
  /** True when the run is a symbol / icon / emoji glyph — kept but not editable. */
  symbol: boolean;
  /** The run's text, with a single space wherever a word gap separates two objects. */
  text: string;
}

export const SPACE_IN_FLOW_MAX_EM = 0.6; // PDF.js SPACE_IN_FLOW_MAX_FACTOR
export const TRACKING_SPACE_EM = 0.102; // PDF.js TRACKING_SPACE_FACTOR / SPACE_IN_FLOW_MIN_FACTOR
export const NO_EVIDENCE_GAP_EM = 1.0; // ≈ pdfminer char_margin 2.0 × an average (~0.5 em) glyph
export const MIN_SPLIT_EM = 0.8;
/** Gap above which a joined run gets a space (Helvetica/Times spaces are ~0.25–0.28 em; tracking stays below). */
export const WORD_SPACE_EM = 0.15;
export const MAX_SPLIT_EM = 2.0;
export const SIZE_JUMP_RATIO = 1.25;

const SYMBOL_FONT = /symbol|dingbat|wingding|webding|marlett|fontawesome|font ?awesome|materialicons|material ?(icons|symbols)|glyphicon|icomoon|ionicons|feather|bootstrap-?icons|remixicon|octicons|codicon|segoe ?(ui )?(emoji|symbol)|emoji|mt ?extra/i;

/** True for a codepoint that is a pictograph / icon / bullet rather than text. */
export function isSymbolCodePoint(cp: number): boolean {
  return (
    (cp >= 0xe000 && cp <= 0xf8ff) || // BMP private use (icon fonts, Symbol/Wingdings mapped to F0xx)
    cp >= 0xf0000 || // supplementary private use
    cp === 0x2022 || cp === 0x2023 || cp === 0x2043 || cp === 0x25e6 || cp === 0x2219 || cp === 0x00b7 || // bullets
    (cp >= 0x2190 && cp <= 0x21ff) || // arrows
    (cp >= 0x2300 && cp <= 0x23ff) || // misc technical (⌘ ⏰ …)
    (cp >= 0x25a0 && cp <= 0x25ff) || // geometric shapes (■ ● ◆ …)
    (cp >= 0x2600 && cp <= 0x27bf) || // misc symbols + dingbats (☐ ✓ ✔ ❖ …)
    (cp >= 0x2b00 && cp <= 0x2bff) || // misc symbols and arrows
    (cp >= 0x1f000 && cp <= 0x1faff) || // emoji, pictographs, playing cards
    cp === 0xfe0f || cp === 0x200d // emoji presentation selector / ZWJ
  );
}

/** True when the object is a symbol/icon glyph rather than editable words: a
 *  symbol/icon font, or text made only of symbol codepoints (+ whitespace). */
export function isSymbolText(text: string, fontName = ''): boolean {
  const t = text.trim();
  if (!t) return false;
  if (SYMBOL_FONT.test(fontName.replace(/^[A-Z]{6}\+/, ''))) return true;
  for (const ch of t) {
    if (/\s/.test(ch)) continue;
    if (!isSymbolCodePoint(ch.codePointAt(0)!)) return false;
  }
  return true;
}

const em = (o: TextObjGeom) => {
  const s = o.fontSize && o.fontSize > 0 ? o.fontSize : o.top - o.bottom;
  return s > 0 ? s : 1;
};
const base = (o: TextObjGeom) => (o.baseline ?? o.bottom);

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** Cluster objects into lines (top of page first), each sorted left→right. */
export function clusterLines(objs: TextObjGeom[]): TextObjGeom[][] {
  const sorted = [...objs].sort((a, b) => base(b) - base(a) || a.left - b.left);
  const lines: TextObjGeom[][] = [];
  let line: TextObjGeom[] = [];
  let lineBase = 0;
  for (const o of sorted) {
    // Same line when the baselines agree within ~a third of the smaller em
    // (pdfminer line_overlap 0.5 on boxes ≈ baselines within half a line).
    if (line.length && Math.abs(lineBase - base(o)) <= Math.min(em(o), em(line[0])) * 0.35) {
      line.push(o);
      continue;
    }
    if (line.length) lines.push(line);
    line = [o];
    lineBase = base(o);
  }
  if (line.length) lines.push(line);
  for (const l of lines) l.sort((a, b) => a.left - b.left);
  return lines;
}

/** Whether `o` should NOT continue the run ending with `prev`, given the line's word-gap median. */
export function isBreak(prev: TextObjGeom, o: TextObjGeom, medianWordGap: number | null): boolean {
  const e = Math.max(em(prev), em(o));
  const gap = o.left - prev.right;
  // Heavy overlap (glyphs drawn on top of each other — e.g. a fake-bold double
  // print is fine, but a different element overprinting is not): keep pdfminer-ish tolerance.
  if (gap < -e * 0.5) return true;
  const ratio = em(prev) > em(o) ? em(prev) / em(o) : em(o) / em(prev);
  if (ratio > SIZE_JUMP_RATIO) return true;
  if (gap <= SPACE_IN_FLOW_MAX_EM * e) return false;
  const limit =
    medianWordGap == null
      ? NO_EVIDENCE_GAP_EM * e
      : Math.min(Math.max(2 * medianWordGap, MIN_SPLIT_EM * e), MAX_SPLIT_EM * e);
  return gap > limit;
}

/** Each member's text, with ONE trailing space appended where a word gap
 *  separates it from the next member (the gap belongs to the left piece, so a
 *  styled span keeps the space that follows it). `pieces.join('')` is the run text. */
export function joinPieces(members: TextObjGeom[]): string[] {
  return members.map((o, i) => {
    const next = members[i + 1];
    if (!next) return o.text;
    const gap = next.left - o.right;
    const needsSpace =
      gap > Math.max(em(o), em(next)) * WORD_SPACE_EM && !/\s$/.test(o.text) && !/^\s/.test(next.text);
    return needsSpace ? `${o.text} ` : o.text;
  });
}

/** Join a run's objects' text, inserting one space where a word gap separates them. */
export function joinRunText(members: TextObjGeom[]): string {
  return joinPieces(members).join('');
}

/** Group text objects into editable runs (see the module doc for the rule). */
export function groupTextRuns(objs: TextObjGeom[]): RunGroup[] {
  const out: RunGroup[] = [];
  for (const line of clusterLines(objs.filter((o) => o.text.length > 0))) {
    // Word gaps of the line, measured only between non-symbol objects.
    const wordGaps: number[] = [];
    for (let i = 1; i < line.length; i++) {
      const g = line[i].left - line[i - 1].right;
      const e = Math.max(em(line[i]), em(line[i - 1]));
      if (g > TRACKING_SPACE_EM * e) wordGaps.push(g);
    }
    const med = wordGaps.length >= 3 ? median(wordGaps) : null;

    let cur: TextObjGeom[] = [];
    let curSymbol = false;
    const flush = () => {
      // Trim: PDFium's text page appends a generated space to an object that is
      // followed by a gap, which is layout, not content.
      if (cur.length) out.push({ members: cur, symbol: curSymbol, text: joinRunText(cur).trim() });
      cur = [];
    };
    for (const o of line) {
      const sym = isSymbolText(o.text, o.fontName);
      if (!cur.length) {
        cur = [o];
        curSymbol = sym;
        continue;
      }
      const prev = cur[cur.length - 1];
      // A symbol never joins words (and words never join a symbol); whitespace-
      // only objects ride along with whatever they sit in.
      const wsOnly = !o.text.trim();
      if (!wsOnly && sym !== curSymbol) { flush(); cur = [o]; curSymbol = sym; continue; }
      if (curSymbol && sym) { flush(); cur = [o]; curSymbol = true; continue; } // each icon is its own run
      if (!!prev.invisible !== !!o.invisible) { flush(); cur = [o]; curSymbol = sym; continue; }
      if (isBreak(prev, o, med)) { flush(); cur = [o]; curSymbol = sym; continue; }
      cur.push(o);
    }
    flush();
  }
  // Drop runs that are only whitespace — nothing to edit.
  return out.filter((g) => g.text.trim().length > 0);
}
