// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * Prepare a form — the pure, dependency-free half (types, names, sizes,
 * geometry, validation). Kept apart from the pdf-lib writer (form-author.ts)
 * so the editor UI can use it without pulling pdf-lib into the main bundle.
 */
export type FieldKind =
  | 'text'
  | 'multiline'
  | 'checkbox'
  | 'radio'
  | 'dropdown'
  | 'listbox'
  | 'date'
  | 'signature'
  | 'button';

/** A field being authored. Rect is fractional, top-left origin, native MediaBox. */
export interface DraftField {
  id: string;
  kind: FieldKind;
  name: string;
  pageIndex: number;
  x: number;
  y: number;
  w: number;
  h: number;
  required?: boolean;
  readOnly?: boolean;
  /** Text default (text/multiline/date), selected option (radio/dropdown/listbox),
   *  'checked' for a checkbox, or the caption of a button. */
  defaultValue?: string;
  /** Options for radio / dropdown / listbox. */
  options?: string[];
  /** Font size in points; 0 / undefined = auto. */
  fontSize?: number;
  /** Hover help (/TU) — also what screen readers announce. */
  tooltip?: string;
}

export const FIELD_KINDS: FieldKind[] = ['text', 'multiline', 'checkbox', 'radio', 'dropdown', 'listbox', 'date', 'signature', 'button'];

export const KIND_LABEL: Record<FieldKind, string> = {
  text: 'Text field',
  multiline: 'Multi-line text',
  checkbox: 'Checkbox',
  radio: 'Radio group',
  dropdown: 'Dropdown',
  listbox: 'List box',
  date: 'Date field',
  signature: 'Signature field',
  button: 'Reset button',
};

/** Base for auto names (Acrobat style: "Text1", "Check Box2"…). */
const NAME_BASE: Record<FieldKind, string> = {
  text: 'Text',
  multiline: 'Text',
  checkbox: 'Check Box',
  radio: 'Group',
  dropdown: 'Dropdown',
  listbox: 'List Box',
  date: 'Date',
  signature: 'Signature',
  button: 'Reset',
};

/** Default placed size in points (a click places one of these). */
export const DEFAULT_SIZE_PT: Record<FieldKind, { w: number; h: number }> = {
  text: { w: 160, h: 22 },
  multiline: { w: 220, h: 66 },
  checkbox: { w: 14, h: 14 },
  radio: { w: 110, h: 54 },
  dropdown: { w: 140, h: 22 },
  listbox: { w: 140, h: 66 },
  date: { w: 110, h: 22 },
  signature: { w: 180, h: 44 },
  button: { w: 84, h: 24 },
};

export const DEFAULT_OPTIONS: Partial<Record<FieldKind, string[]>> = {
  radio: ['Option 1', 'Option 2', 'Option 3'],
  dropdown: ['Option 1', 'Option 2', 'Option 3'],
  listbox: ['Option 1', 'Option 2', 'Option 3'],
};

export const hasOptions = (k: FieldKind) => k === 'radio' || k === 'dropdown' || k === 'listbox';
export const hasFontSize = (k: FieldKind) => k === 'text' || k === 'multiline' || k === 'date' || k === 'dropdown' || k === 'listbox' || k === 'button';

/** Clean a user/label-derived name into a valid, flat AcroForm field name:
 *  '.' is the hierarchy separator (would create parent fields) → removed;
 *  whitespace collapsed; capped at 60 chars. */
export function sanitizeName(raw: string): string {
  return raw
    .replace(/[.\u0000-\u001f]/g, ' ')
    .replace(/[_]{2,}/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60)
    .trim();
}

/** `base` if free, else `base 2`, `base 3`… (case-insensitive, like readers). */
export function uniqueName(base: string, taken: Iterable<string>): string {
  const set = new Set([...taken].map((n) => n.toLowerCase()));
  const clean = sanitizeName(base) || 'Field';
  if (!set.has(clean.toLowerCase())) return clean;
  for (let i = 2; ; i++) {
    const cand = `${clean} ${i}`;
    if (!set.has(cand.toLowerCase())) return cand;
  }
}

/** Next auto name for a kind: Text1, Text2… skipping any taken name. */
export function defaultName(kind: FieldKind, taken: Iterable<string>): string {
  const set = new Set([...taken].map((n) => n.toLowerCase()));
  const base = NAME_BASE[kind];
  for (let i = 1; ; i++) {
    const cand = `${base}${i}`;
    if (!set.has(cand.toLowerCase())) return cand;
  }
}

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Fractional top-left rect → PDF user-space box on a page's (origin-aware) MediaBox. */
export function fracToUser(mediaBox: Box, r: { x: number; y: number; w: number; h: number }): Box {
  const width = r.w * mediaBox.width;
  const height = r.h * mediaBox.height;
  return {
    x: mediaBox.x + r.x * mediaBox.width,
    y: mediaBox.y + (1 - r.y - r.h) * mediaBox.height,
    width,
    height,
  };
}

/** PDF user-space box → fractional top-left (inverse of fracToUser). */
export function userToFrac(mediaBox: Box, b: Box): { x: number; y: number; w: number; h: number } {
  return {
    x: (b.x - mediaBox.x) / mediaBox.width,
    y: 1 - (b.y - mediaBox.y + b.height) / mediaBox.height,
    w: b.width / mediaBox.width,
    h: b.height / mediaBox.height,
  };
}

/** Lay out a radio group's option buttons inside its rect: one row per option,
 *  a square button at the left of each row (label drawn to its right). */
export function radioLayout(box: Box, n: number): { button: Box; labelX: number; labelY: number; size: number }[] {
  const rows = Math.max(1, n);
  const rowH = box.height / rows;
  const size = Math.max(6, Math.min(14, rowH - 2));
  const out = [];
  for (let i = 0; i < rows; i++) {
    const rowTop = box.y + box.height - i * rowH;
    const cy = rowTop - rowH / 2;
    out.push({
      button: { x: box.x, y: cy - size / 2, width: size, height: size },
      labelX: box.x + size + 4,
      labelY: cy - Math.min(10, size) * 0.35,
      size,
    });
  }
  return out;
}

/** Check a draft list before writing: names unique (vs. each other + existing),
 *  options present where needed, rects on-page. Returns human messages. */
export function validateDrafts(drafts: DraftField[], existingNames: Iterable<string> = [], pageCount = Infinity): string[] {
  const errs: string[] = [];
  const seen = new Set([...existingNames].map((n) => n.toLowerCase()));
  for (const d of drafts) {
    const n = sanitizeName(d.name);
    if (!n) errs.push(`A ${KIND_LABEL[d.kind].toLowerCase()} has no name.`);
    else if (seen.has(n.toLowerCase())) errs.push(`Two fields are named “${n}”. Field names must be unique.`);
    seen.add(n.toLowerCase());
    if (hasOptions(d.kind) && !(d.options ?? []).some((o) => o.trim())) errs.push(`“${n}” needs at least one option.`);
    if (d.pageIndex < 0 || d.pageIndex >= pageCount) errs.push(`“${n}” is on a page that no longer exists.`);
    if (!(d.w > 0 && d.h > 0)) errs.push(`“${n}” has no size.`);
  }
  return errs;
}

