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

/** The document's own embedded faces registered for the editor (faceId → family). */
const embedded = new Map<string, { family: string; ready: Promise<boolean> }>();

/**
 * Register a document's embedded font (rebuilt as a web font by
 * `pageWebFonts`, textedit-pdfium.ts) so the inline editor types in the REAL
 * face. Resolves to the faceId to put on spans (`SpanStyle.faceId`), or null if
 * the browser rejected the font.
 */
export function registerEmbeddedFace(fontKey: string, bytes: Uint8Array, weight: number, italic: boolean): Promise<string | null> {
  if (typeof FontFace === 'undefined') return Promise.resolve(null);
  const id = `e${hash(fontKey)}`;
  let e = embedded.get(id);
  if (!e) {
    const family = `cpdf-emb-${id}`;
    const face = new FontFace(family, bytes.slice().buffer as ArrayBuffer, { weight: String(weight >= 600 ? 700 : 400), style: italic ? 'italic' : 'normal' });
    const ready = face.load().then((f) => { document.fonts.add(f); return true; }, () => false);
    e = { family, ready };
    embedded.set(id, e);
  }
  return e.ready.then((ok) => (ok ? id : null));
}

function hash(s: string): string {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0).toString(36);
}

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
  // The document's own face first; characters it lacks fall back (per glyph, as
  // the browser does) to the matched face — exactly what the commit embeds.
  const own = style.faceId ? embedded.get(style.faceId) : undefined;
  if (own) {
    const rest = cssFace({ ...style, faceId: undefined });
    return { family: `'${own.family}', ${rest.family}`, ready: Promise.all([own.ready, rest.ready]).then(([a]) => a) };
  }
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
