// Copyright (c) 2026 Casual Office. SPDX-License-Identifier: Apache-2.0
/**
 * The CSS face the inline text editor types in — the SAME face the commit will
 * embed (textedit-fonts.ts `matchFont`), so what you see while typing is what
 * lands on the page. A run whose font has no match is committed in a standard-14
 * font; Helvetica / Times / Courier are drawn here with their metric-compatible
 * bundled twins (Arimo / Tinos / Cousine).
 */
import { matchFont, type FontMatch } from './textedit-fonts';
import { isBold, type SpanStyle } from './textedit-spans';

const loaded = new Map<string, Promise<boolean>>();

/** The bundled / Google face the commit will use for `style`. */
export function editFace(style: SpanStyle): FontMatch | null {
  const bold = isBold(style);
  const m = matchFont(style.fontBaseName, bold ? 700 : 400, style.fontItalic);
  if (m) return m;
  const s = `${style.fontFamily} ${style.fontBaseName}`.toLowerCase();
  const generic = /courier|mono|consol/.test(s) ? 'Courier' : /serif|times|georgia|roman|garamond|minion/.test(s) && !/sans/.test(s) ? 'Times' : 'Helvetica';
  return matchFont(generic, bold ? 700 : 400, style.fontItalic);
}

/** Whether the committed face family has a bold / italic face for `style`
 *  (variable-only Google families may not — then ⌘B / ⌘I are disabled). */
export function faceAvailable(style: SpanStyle, want: { bold: boolean; italic: boolean }): boolean {
  const base = editFace({ ...style, fontWeight: 400, fontItalic: false });
  const f = editFace({ ...style, fontWeight: want.bold ? 700 : 400, fontItalic: want.italic });
  if (!base || !f) return true; // standard-14 fallback has every face
  if (!want.bold && !want.italic) return true;
  return f.url !== base.url;
}

/** CSS font-family for `style` (registers the matched face as a FontFace on
 *  first use) + a promise that settles when it is ready to measure. */
export function cssFace(style: SpanStyle): { family: string; ready: Promise<boolean> } {
  const m = editFace(style);
  if (!m || typeof FontFace === 'undefined') return { family: style.fontFamily, ready: Promise.resolve(false) };
  const fam = `cpdf ${m.name}`;
  const weight = isBold(style) ? '700' : '400';
  const key = `${m.url}|${weight}|${style.fontItalic}`;
  let ready = loaded.get(key);
  if (!ready) {
    const face = new FontFace(fam, `url("${m.url}")`, { weight, style: style.fontItalic ? 'italic' : 'normal' });
    ready = face.load().then((f) => { document.fonts.add(f); return true; }, () => false);
    loaded.set(key, ready);
  }
  return { family: `'${fam}', ${style.fontFamily}`, ready };
}
