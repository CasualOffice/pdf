// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * Fonts a tool can write text with (page numbers, …): the PDF standard faces
 * (no embedding) and the bundled OFL-1.1 metric-compatible families (shipped
 * with the app — work offline). Non-Latin characters fall back to Noto via
 * `pdf-text.ts` either way.
 */
import carlitoUrl from '../fonts/Carlito-Regular.ttf?url';
import caladeaUrl from '../fonts/Caladea-Regular.ttf?url';
import cousineUrl from '../fonts/Cousine-Regular.ttf?url';
import tinosUrl from '../fonts/Tinos-Regular.ttf?url';

export interface ToolFont {
  id: string;
  label: string;
  /** CSS family for previews. */
  css: string;
  /** pdf-lib StandardFonts value, when it's a standard face. */
  standard?: string;
  url?: string;
}

export const TOOL_FONTS: ToolFont[] = [
  { id: 'helvetica', label: 'Helvetica (Arial-like)', css: 'Helvetica, Arial, sans-serif', standard: 'Helvetica' },
  { id: 'helvetica-bold', label: 'Helvetica Bold', css: 'Helvetica, Arial, sans-serif', standard: 'Helvetica-Bold' },
  { id: 'times', label: 'Times', css: '"Times New Roman", Times, serif', standard: 'Times-Roman' },
  { id: 'courier', label: 'Courier', css: '"Courier New", Courier, monospace', standard: 'Courier' },
  { id: 'carlito', label: 'Carlito (Calibri-like)', css: 'Carlito, Calibri, sans-serif', url: carlitoUrl },
  { id: 'caladea', label: 'Caladea (Cambria-like)', css: 'Caladea, Cambria, serif', url: caladeaUrl },
  { id: 'tinos', label: 'Tinos (Times New Roman-like)', css: 'Tinos, "Times New Roman", serif', url: tinosUrl },
  { id: 'cousine', label: 'Cousine (Courier New-like)', css: 'Cousine, "Courier New", monospace', url: cousineUrl },
];

const cache = new Map<string, Promise<Uint8Array>>();

/** Options for `textWriter`/page numbers: `{ standardFont }` or `{ fontBytes }`. */
export async function fontOption(id: string): Promise<{ standardFont?: string; fontBytes?: Uint8Array }> {
  const f = TOOL_FONTS.find((x) => x.id === id) ?? TOOL_FONTS[0]!;
  if (f.standard) return { standardFont: f.standard };
  let p = cache.get(f.id);
  if (!p) {
    p = fetch(f.url!).then(async (r) => {
      if (!r.ok) throw new Error(`The ${f.label} font couldn’t be loaded.`);
      return new Uint8Array(await r.arrayBuffer());
    });
    p.catch(() => cache.delete(f.id));
    cache.set(f.id, p);
  }
  return { fontBytes: await p };
}
