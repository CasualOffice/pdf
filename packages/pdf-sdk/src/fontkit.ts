// Copyright (c) 2026 Casual Office. SPDX-License-Identifier: Apache-2.0
/**
 * `@pdf-lib/fontkit`, with its TrueType SUBSETTER fixed. Import fontkit from here.
 *
 * The bug: the subsetter copies each glyph's `glyf` record verbatim and, when the
 * subset is small (< 128 KB), writes the SHORT `loca` format — which stores
 * offset / 2 and therefore needs every glyph record to have an EVEN length. Fonts
 * built without glyph padding (Arimo, Carlito and many Google Fonts) have
 * odd-length records, so every glyph after the first odd one points one byte off:
 * text embedded with `{ subset: true }` rendered as scattered or missing letters
 * in every viewer (seen as "Paid by Contoso" → "  by Co oso"). Padding each
 * record to an even length (zero bytes after the glyph data are ignored by the
 * TrueType format) makes the offsets exact.
 */
// fontkit's complex-script shapers (Indic, Arabic, Hangul…) are transpiled
// generators that call a GLOBAL `regeneratorRuntime`; without it, laying out
// Devanagari or Arabic throws "regeneratorRuntime is not defined" (FUN-29).
import 'regenerator-runtime/runtime.js';
import fontkitLib from '@pdf-lib/fontkit';

type Subset = { glyf: Uint8Array[]; offset: number; _addGlyph(gid: number): number };
let patched = false;

function patch(fk: typeof fontkitLib): void {
  if (patched) return;
  patched = true;
  // Reach the TTFSubset prototype through a tiny real font is not possible
  // without one, so patch lazily on the first created font instead.
  const create = fk.create.bind(fk);
  (fk as { create: typeof fk.create }).create = ((...args: Parameters<typeof fk.create>) => {
    const font = create(...args) as unknown as { createSubset?: () => Subset };
    if (typeof font.createSubset === 'function') {
      try {
        const proto = Object.getPrototypeOf(font.createSubset()) as Subset & { __cpdfPadded?: boolean };
        if (proto && !proto.__cpdfPadded && typeof proto._addGlyph === 'function') {
          const orig = proto._addGlyph;
          proto._addGlyph = function (this: Subset, gid: number) {
            const before = this.glyf.length;
            const r = orig.call(this, gid);
            if (this.glyf.length === before + 1) {
              const buf = this.glyf[before];
              if (buf.length % 2 === 1) {
                // Same Buffer class fontkit uses (its encoder rejects plain Uint8Arrays).
                const B = buf.constructor as unknown as { alloc?(n: number): Uint8Array; concat?(l: Uint8Array[]): Uint8Array; new (n: number): Uint8Array };
                let padded: Uint8Array;
                if (typeof B.concat === 'function' && typeof B.alloc === 'function') padded = B.concat([buf, B.alloc(1)]);
                else { padded = new B(buf.length + 1); padded.set(buf); }
                this.glyf[before] = padded;
                this.offset += 1;
              }
            }
            return r;
          };
          proto.__cpdfPadded = true;
        }
      } catch { /* CFF / other font kinds: nothing to patch */ }
    }
    return font as unknown as ReturnType<typeof fk.create>;
  }) as typeof fk.create;
}

patch(fontkitLib);
export default fontkitLib;
