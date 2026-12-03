// Copyright (c) 2026 Casual Office. SPDX-License-Identifier: Apache-2.0
/**
 * Direct (default) Edit-text commit — the edited text keeps the run's full text
 * state. The new text is written by PDFium (`applyRunEdit`, textedit-pdfium.ts)
 * into objects that carry the original's matrix (rotation / skew / Tz / rise),
 * colours + opacity, render mode (outline stays outline), stroke and Tc / Tw,
 * at the original's spot in the content stream (z-order: text on an image
 * stays on it; text under a later highlight stays under it).
 *
 * Fonts, per CHARACTER: the run's OWN font object whenever it has the glyph and
 * maps it back to the same character (embedded subsets included — most edits
 * reuse letters the subset already has); only characters it lacks are drawn in
 * another face — the document's own FULL font program when it is embedded, else
 * the installed / metric-compatible / Unicode face, else a standard font. Every
 * such fallback is reported (which characters, which face) for the banner.
 */
import type { PdfTextSpan, SpanDiff, SpanStyle } from './textedit-spans';
import { isBold } from './textedit-spans.ts';
import { matrixInfo } from './textedit-geom.ts';
import type { PlacedChunk } from './textedit-pdfium';
import type { FontFallback, ResolvedFace, RunEditRequest, RunEditResult } from './textedit-commit';

function parseRgb(css: string): [number, number, number] {
  const m = /rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i.exec(css);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : [0, 0, 0];
}

/** PDFium standard-14 name for a style. */
export function pdfiumStandardName(style: SpanStyle): string {
  const base = style.fontBaseName.toLowerCase();
  // The generic family at the end of the CSS stack ("…, sans-serif" / "…, serif" / "…, monospace").
  const generic = /(sans-serif|serif|monospace)\s*$/.exec(style.fontFamily.toLowerCase())?.[1] ?? '';
  const mono = /courier|mono|consol/.test(base) || generic === 'monospace';
  const serif = !mono && ((/times|serif|georgia|roman|garamond|minion|tinos|cambria|caladea/.test(base) && !/sans/.test(base)) || generic === 'serif');
  const b = isBold(style);
  const it = style.fontItalic;
  if (mono) return b ? (it ? 'Courier-BoldOblique' : 'Courier-Bold') : it ? 'Courier-Oblique' : 'Courier';
  if (serif) return b ? (it ? 'Times-BoldItalic' : 'Times-Bold') : it ? 'Times-Italic' : 'Times-Roman';
  return b ? (it ? 'Helvetica-BoldOblique' : 'Helvetica-Bold') : it ? 'Helvetica-Oblique' : 'Helvetica';
}

/** Same typeface (family + bold + italic): the font object itself can be reused. */
export const sameFace = (a: SpanStyle, b: SpanStyle) =>
  a.fontBaseName.toLowerCase() === b.fontBaseName.toLowerCase() && isBold(a) === isBold(b) && a.fontItalic === b.fontItalic;

const PRINTABLE = /[^!-~]/g;

/**
 * A small TrueType subset of `bytes` holding `text`'s glyphs, completed with a
 * Unicode cmap + name table so PDFium can load it (FPDFText_LoadFont builds the
 * PDF font's widths, ToUnicode and BaseFont from them). Null when the font
 * isn't glyf-based or lacks a glyph for a non-space character.
 */
export async function subsetForPdfium(bytes: Uint8Array, text: string): Promise<Uint8Array | null> {
  const [{ default: fontkit }, { withUnicodeCmap }] = await Promise.all([import('./fontkit.ts'), import('./textedit-sfnt.ts')]);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let f: any;
  try { f = fontkit.create(bytes as never); } catch { return null; }
  if (!f || !f.directory?.tables?.glyf || typeof f.createSubset !== 'function') return null;
  const sub = f.createSubset();
  const map = new Map<number, number>();
  for (const ch of new Set([...text, ' '])) {
    const cp = ch.codePointAt(0)!;
    const g = f.glyphForCodePoint(cp);
    if (!g || !g.id) {
      if (/\S/.test(ch)) return null;
      continue;
    }
    map.set(cp, sub.includeGlyph(g));
  }
  const raw: Uint8Array = await new Promise((resolve, reject) => {
    const parts: Uint8Array[] = [];
    sub.encodeStream()
      .on('data', (b: Uint8Array) => parts.push(b))
      .on('end', () => {
        const out = new Uint8Array(parts.reduce((n, b) => n + b.length, 0));
        let o = 0;
        for (const b of parts) { out.set(b, o); o += b.length; }
        resolve(out);
      })
      .on('error', reject);
  });
  const ps = String(f.postscriptName || f.familyName || 'CasualPdfFont').replace(PRINTABLE, '');
  const weight = f['OS/2']?.usWeightClass ?? 400;
  const italic = !!f['OS/2']?.fsSelection?.italic || /italic|oblique/i.test(ps);
  return withUnicodeCmap(raw, map, { family: String(f.familyName || ps), postscript: ps, weight, italic }, { replaceName: true });
}

type KernSource = { bytes?: Uint8Array; std?: string; exact?: string };
const STD14 = /^(Helvetica|Helvetica-Bold|Helvetica-Oblique|Helvetica-BoldOblique|Times-Roman|Times-Bold|Times-Italic|Times-BoldItalic|Courier|Courier-Bold|Courier-Oblique|Courier-BoldOblique)$/;

/**
 * Pair kerning before each character of `text`, in 1/1000 em: from the face's
 * kern / GPOS tables (fontkit) for an embedded or fallback program, or from the
 * standard-14 AFM metrics (pdf-lib) for a standard font.
 */
export async function kernsFor(text: string, src: KernSource): Promise<number[]> {
  const cs = [...text];
  const out = cs.map(() => 0);
  if (cs.length < 2) return out;
  try {
    if (src.bytes) {
      const { default: fontkit } = await import('./fontkit.ts');
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const f: any = fontkit.create(src.bytes as never);
      const upm = f.unitsPerEm || 1000;
      for (let i = 1; i < cs.length; i++) {
        const run = f.layout(cs[i - 1] + cs[i], { liga: false, clig: false, calt: false, rlig: false, kern: true });
        if (run.glyphs.length !== 2) continue;
        out[i] = Math.round(((run.positions[0].xAdvance - run.glyphs[0].advanceWidth) * 1000) / upm);
      }
      return out;
    }
    const name = src.exact && STD14.test(src.exact) ? src.exact : src.std;
    if (name && STD14.test(name)) {
      const { PDFDocument } = await import('pdf-lib');
      const doc = await PDFDocument.create();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const font: any = await doc.embedFont(name);
      const emb = font.embedder;
      const glyph = (ch: string) => emb.encoding.encodeUnicodeCodePoint(ch.codePointAt(0)).name as string;
      for (let i = 1; i < cs.length; i++) {
        try { out[i] = emb.font.getXAxisKerningForPair(glyph(cs[i - 1]), glyph(cs[i])) ?? 0; } catch { /* unencodable */ }
      }
    }
  } catch { /* no kerning data */ }
  return out;
}

export async function commitDirect(src: Uint8Array, req: RunEditRequest, d: SpanDiff): Promise<RunEditResult> {
  const { run, pageIndex } = req;
  const pdfium = await import('./textedit-pdfium');
  const oldMid = d.oldMiddle.map((i) => run.spans[i]);
  const prefix = run.spans.slice(0, d.prefix);
  const suffix = run.spans.slice(run.spans.length - d.suffix);
  const dir: [number, number] = run.dir ?? (run.upright ? [1, 0] : matrixInfo(run.matrix).dir);
  const origin: [number, number] = [run.matrix[4], run.matrix[5]];
  const lastPrefix = prefix[prefix.length - 1];
  const lastPrefixObj = lastPrefix ? lastPrefix.indices[lastPrefix.indices.length - 1] : undefined;
  // The span whose state a new span copies: the one it replaces, else its neighbour.
  const tmplSpan = (i: number): PdfTextSpan => (oldMid.length ? oldMid[Math.min(i, oldMid.length - 1)] : (lastPrefix ?? suffix[0]));
  const tmplObj = (i: number): number => (oldMid.length ? tmplSpan(i).indices[0] : lastPrefixObj ?? suffix[0].indices[0]);
  const items = d.newMiddle.map((s, i) => ({ template: tmplObj(i), text: s.text }));
  const plans = items.length ? await pdfium.planRunFonts(src, pageIndex, items) : [];

  // 1. Split each new span into runs of characters its own font can / can't draw.
  interface Seg { text: string; own: boolean; span: number }
  const segs: Seg[] = [];
  d.newMiddle.forEach((s, i) => {
    const same = sameFace(s.style, tmplSpan(i));
    [...s.text].forEach((ch, k) => {
      const own = same && plans[i].covered[k];
      const last = segs[segs.length - 1];
      if (last && last.span === i && last.own === own) last.text += ch;
      else segs.push({ text: ch, own, span: i });
    });
  });

  // 2. One face per span for the characters drawn in another font.
  const fallbacks: FontFallback[] = [];
  const faces = new Map<number, PlacedChunk['font']>();
  const pendingBySpan = new Map<number, string>();
  const kernSrc = new Map<number, KernSource>();
  for (const sg of segs) if (!sg.own) pendingBySpan.set(sg.span, (pendingBySpan.get(sg.span) ?? '') + sg.text);
  for (const [i, text] of pendingBySpan) {
    const s = d.newMiddle[i];
    const t = tmplSpan(i);
    const plan = plans[i];
    const same = sameFace(s.style, t);
    const missing = same ? [...new Set([...text].filter((ch) => /\S/.test(ch)))] : [];
    let chosen: PlacedChunk['font'] | null = null;
    let used = '';
    let quality: FontFallback['quality'] = 'substitute';
    let resolvedBytes: Uint8Array | null = null;
    // (a) The document's own FULL font program (a subset can't have new glyphs).
    if (same && plan.program && !plan.subsetted) {
      const sub = await subsetForPdfium(plan.program, text).catch(() => null);
      if (sub) { chosen = { kind: 'bytes', key: `prog:${i}`, bytes: sub }; used = t.fontBaseName; quality = 'same'; }
    }
    // (b) Installed / metric-compatible / Unicode face.
    if (!chosen) {
      let resolved: ResolvedFace | null = null;
      try { resolved = await req.resolveFont(s.style, text); } catch { resolved = null; }
      const sub = resolved ? await subsetForPdfium(resolved.bytes, text).catch(() => null) : null;
      if (sub && resolved) {
        resolvedBytes = resolved.bytes;
        chosen = { kind: 'bytes', key: `res:${i}`, bytes: sub };
        used = resolved.name ?? 'a matching font';
        quality = resolved.preserved ? 'match' : 'substitute';
      }
    }
    // (c) Standard-14 (WinAnsi only — fail closed rather than draw tofu).
    if (!chosen) {
      const bad = pdfium.firstUnencodable(text);
      if (bad) throw new Error(`"${bad}" can't be drawn: the text's font has no glyph for it and no fallback font covers it. The edit was not applied.`);
      const name = pdfiumStandardName(s.style);
      chosen = { kind: 'standard', name };
      used = name;
    }
    faces.set(i, chosen);
    kernSrc.set(i, chosen.kind === 'standard' ? { std: chosen.name } : { bytes: quality === 'same' ? plan.program! : (resolvedBytes ?? undefined) });
    if (missing.length || !same) fallbacks.push({ font: t.fontBaseName, missing, used, quality });
  }

  // 3. Chunks, laid out along the baseline from the replaced text's start.
  const reused = new Set<number>();
  const chunks: PlacedChunk[] = segs.map((sg) => {
    const s = d.newMiddle[sg.span];
    const t = tmplSpan(sg.span);
    const template = items[sg.span].template;
    const reuse = sg.own && sg.span < oldMid.length && !reused.has(template);
    if (reuse) reused.add(template);
    const colorChanged = s.style.color.replace(/\s+/g, '') !== t.color.replace(/\s+/g, '');
    return {
      text: sg.text,
      template,
      font: sg.own ? { kind: 'own' as const } : faces.get(sg.span)!,
      reuse,
      color: colorChanged ? parseRgb(s.style.color) : undefined,
      tc: t.tc ?? 0,
      tw: t.tw ?? 0,
      span: sg.span,
    };
  });
  // The face's own pair kerning for the new characters (kept characters keep
  // their original — TJ — positions; see applyRunEdit).
  if (!run.vertical) {
    await Promise.all(chunks.map(async (c, ci) => {
      const sg = segs[ci];
      const t = tmplSpan(sg.span);
      const plan = plans[sg.span];
      const srcK: KernSource = sg.own
        ? plan.embedded ? { bytes: plan.program ?? undefined } : { std: pdfiumStandardName({ ...t, fontBaseName: t.fontBaseName }) , exact: t.fontBaseName }
        : kernSrc.get(sg.span) ?? {};
      c.kern = await kernsFor(c.text, srcK);
    }));
  }

  const res = await pdfium.applyRunEdit(src, pageIndex, {
    origin,
    dir,
    startU: oldMid.length ? (oldMid[0].u0 ?? 0) : lastPrefixObj == null ? (suffix[0]?.u0 ?? 0) : null,
    startAfter: oldMid.length ? undefined : lastPrefixObj,
    oldEndU: oldMid.length ? Math.max(...oldMid.map((s) => s.u1 ?? 0)) : null,
    blank: oldMid.flatMap((s) => s.indices),
    shift: suffix.flatMap((s) => s.indices),
    chunks,
    decorations: (run.decorations ?? []).map((x) => ({ index: x.index, u0: x.u0, u1: x.u1 })),
    spanOld: d.newMiddle.map((_, i) => (i < oldMid.length ? oldMid[i].indices : [])),
    vertical: !!run.vertical,
  });
  return { bytes: res.bytes, substituted: fallbacks.some((f) => f.quality === 'substitute'), residual: false, unchanged: false, fallbacks };
}
