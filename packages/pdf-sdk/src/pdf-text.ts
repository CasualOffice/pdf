// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * Writing ANY user text into a PDF with pdf-lib, safely.
 *
 * pdf-lib's standard fonts (Helvetica…) only encode WinAnsi, so text with an
 * emoji (🟠), CJK, Devanagari, Arabic… throws `WinAnsi cannot encode`. Every
 * feature that writes user text (watermark, header/footer, Bates, certificate
 * page, text-edit overlay, form fill) goes through this module instead:
 *   - characters Helvetica can encode stay in Helvetica (small files, as before);
 *   - others fall back per character to Noto Sans → Noto Sans SC (CJK) → Noto
 *     Emoji (monochrome), each embedded subset only when the text needs it;
 *   - invisible joiners / variation selectors are dropped; a character no
 *     fallback covers is reported in `missing` (never a crash).
 * Mixed text is drawn as consecutive runs, honouring rotation.
 */
import type { PDFDocument, PDFFont, PDFPage, Color, RGB } from 'pdf-lib';
const GF = 'https://cdn.jsdelivr.net/gh/google/fonts@main/';
const gf = (p: string) => GF + p.replace(/\[/g, '%5B').replace(/\]/g, '%5D');
const FALLBACK = {
  sans: gf('ofl/notosans/NotoSans[wdth,wght].ttf'),
  cjk: gf('ofl/notosanssc/NotoSansSC[wght].ttf'),
  emoji: gf('ofl/notoemoji/NotoEmoji[wght].ttf'),
} as const;
const fontCache = new Map<string, Promise<Uint8Array>>();
/** Fallback faces (OFL-1.1, fetched once per session): broad scripts, CJK, emoji. */
function fetchFallbackFont(kind: keyof typeof FALLBACK): Promise<Uint8Array> {
  let p = fontCache.get(kind);
  if (!p) {
    p = fetch(FALLBACK[kind]).then(async (r) => {
      if (!r.ok) throw new Error(String(r.status));
      return new Uint8Array(await r.arrayBuffer());
    });
    p.catch(() => fontCache.delete(kind));
    fontCache.set(kind, p);
  }
  return p;
}

type Kind = 'base' | 'sans' | 'cjk' | 'emoji';
const ORDER: Kind[] = ['base', 'sans', 'cjk', 'emoji'];
const INVISIBLE = /[​-‍︀-️\u{E0020}-\u{E007F}]/u;

export interface TextRun { text: string; font: PDFFont }
export interface DrawOpts { x: number; y: number; size: number; color?: Color | RGB; opacity?: number; rotateDeg?: number }

export interface PdfTextWriter {
  /** Split text into same-font runs (call after `prepare`). */
  runs(text: string): TextRun[];
  width(text: string, size: number): number;
  draw(page: PDFPage, text: string, o: DrawOpts): void;
  /** Characters no available font could draw (they are skipped). */
  missing: Set<string>;
}

/**
 * Create a writer for `doc` that can draw every string in `texts`.
 * Fetches fallback fonts only when a string actually needs them; throws a
 * plain-language error if a needed font can't be downloaded (e.g. offline).
 */
export async function textWriter(
  doc: PDFDocument,
  texts: string[],
  opts: {
    bold?: boolean;
    /** A standard-14 base face (pdf-lib `StandardFonts` value, e.g. 'Times-Roman'); default Helvetica. */
    standardFont?: string;
    /** A TrueType/OpenType base face (e.g. a bundled OFL font); overrides `standardFont`. */
    fontBytes?: Uint8Array;
  } = {},
): Promise<PdfTextWriter> {
  const lib = await import('pdf-lib');
  const fonts = new Map<Kind, PDFFont>();
  let baseOk: (ch: string) => boolean;
  if (opts.fontBytes) {
    const fontkit = (await import('./fontkit.ts')).default;
    doc.registerFontkit(fontkit);
    const face = fontkit.create(opts.fontBytes) as unknown as { hasGlyphForCodePoint(cp: number): boolean };
    let f: PDFFont;
    try { f = await doc.embedFont(opts.fontBytes, { subset: true }); } catch { f = await doc.embedFont(opts.fontBytes, { subset: false }); }
    fonts.set('base', f);
    baseOk = (ch: string) => face.hasGlyphForCodePoint(ch.codePointAt(0)!);
  } else {
    const std = opts.standardFont ?? (opts.bold ? lib.StandardFonts.HelveticaBold : lib.StandardFonts.Helvetica);
    fonts.set('base', await doc.embedFont(std as (typeof lib.StandardFonts)[keyof typeof lib.StandardFonts]));
    const base = fonts.get('base')!;
    baseOk = (ch: string) => { try { base.encodeText(ch); return true; } catch { return false; } };
  }

  // Which fallbacks are needed? Load lazily, in priority order.
  const need = new Set<string>();
  for (const t of texts) for (const ch of Array.from(t)) if (!INVISIBLE.test(ch) && !baseOk(ch)) need.add(ch);
  const cover = new Map<Kind, (cp: number) => boolean>();
  const missing = new Set<string>();
  if (need.size) {
    const fontkit = (await import('./fontkit.ts')).default;
    doc.registerFontkit(fontkit);
    let left = [...need];
    for (const kind of ['sans', 'cjk', 'emoji'] as const) {
      if (!left.length) break;
      let bytes: Uint8Array;
      try {
        bytes = await fetchFallbackFont(kind);
      } catch {
        throw new Error(`This text uses characters (${left.slice(0, 3).join(' ')}) that need a font download, which failed. Check your connection and try again.`);
      }
      const face = fontkit.create(bytes) as unknown as { hasGlyphForCodePoint(cp: number): boolean };
      const has = (cp: number) => face.hasGlyphForCodePoint(cp);
      const mine = left.filter((ch) => has(ch.codePointAt(0)!));
      if (!mine.length) continue;
      let f: PDFFont;
      try { f = await doc.embedFont(bytes, { subset: true }); } catch { f = await doc.embedFont(bytes, { subset: false }); }
      fonts.set(kind, f);
      cover.set(kind, has);
      left = left.filter((ch) => !mine.includes(ch));
    }
    left.forEach((ch) => missing.add(ch));
  }

  const kindOf = (ch: string): Kind | null => {
    if (INVISIBLE.test(ch)) return null;
    if (baseOk(ch)) return 'base';
    const cp = ch.codePointAt(0)!;
    for (const k of ORDER) if (k !== 'base' && cover.get(k)?.(cp)) return k;
    return null;
  };
  const runs = (text: string): TextRun[] => {
    const out: { text: string; kind: Kind }[] = [];
    for (const ch of Array.from(text)) {
      const k = kindOf(ch);
      if (!k) { if (!INVISIBLE.test(ch)) missing.add(ch); continue; }
      const last = out[out.length - 1];
      if (last && last.kind === k) last.text += ch;
      else out.push({ text: ch, kind: k });
    }
    return out.map((r) => ({ text: r.text, font: fonts.get(r.kind)! }));
  };
  const width = (text: string, size: number) => runs(text).reduce((w, r) => w + r.font.widthOfTextAtSize(r.text, size), 0);
  const draw = (page: PDFPage, text: string, o: DrawOpts) => {
    const th = ((o.rotateDeg ?? 0) * Math.PI) / 180;
    let { x, y } = o;
    for (const r of runs(text)) {
      page.drawText(r.text, { x, y, size: o.size, font: r.font, color: o.color as RGB, opacity: o.opacity, rotate: lib.degrees(o.rotateDeg ?? 0) });
      const w = r.font.widthOfTextAtSize(r.text, o.size);
      x += w * Math.cos(th);
      y += w * Math.sin(th);
    }
  };
  return { runs, width, draw, missing };
}
