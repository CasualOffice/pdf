// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0
//
// Fixture for mixed-style text editing (verify-textedit-mixed.mjs): lines whose
// words change style mid-line. Each styled piece is its own show-text operator,
// as real generators (Word, Docs, LaTeX) emit them.
//   L1 (standard-14, not embedded): "Total: **1,280.00 EUR** due *now*"
//   L2 (embedded SUBSET Arimo faces — the common real-world case):
//       "Paid by **Contoso** on *Friday* in full"
//
//   (cd packages/pdf-sdk && node --experimental-transform-types ../../tools/render-parity/make-mixed-fixture.mjs)   # Node 22
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
// The SDK's fontkit (with its subsetter fix — see packages/pdf-sdk/src/fontkit.ts).
const fontkit = (await import('../../packages/pdf-sdk/src/fontkit.ts')).default;
const fonts = join(here, '../../packages/pdf-sdk/src/fonts');
const doc = await PDFDocument.create();
doc.registerFontkit(fontkit);
const helv = await doc.embedFont(StandardFonts.Helvetica);
const helvB = await doc.embedFont(StandardFonts.HelveticaBold);
const helvI = await doc.embedFont(StandardFonts.HelveticaOblique);
const ari = await doc.embedFont(readFileSync(join(fonts, 'Arimo.ttf')), { subset: true });
const ariB = await doc.embedFont(readFileSync(join(fonts, 'Arimo-Bold.ttf')), { subset: true });
const ariI = await doc.embedFont(readFileSync(join(fonts, 'Arimo-Italic.ttf')), { subset: true });
const page = doc.addPage([612, 792]);
const ink = rgb(0.1, 0.1, 0.1);
const accent = rgb(0.75, 0.1, 0.1);

const line = (pieces, x, y, size) => {
  for (const [text, font, color = ink] of pieces) {
    page.drawText(text, { x, y, size, font, color });
    x += font.widthOfTextAtSize(text, size);
  }
};
line([['Total: ', helv], ['1,280.00 EUR', helvB], [' due ', helv], ['now', helvI, accent]], 72, 700, 16);
line([['Paid by ', ari], ['Contoso', ariB], [' on ', ari], ['Friday', ariI], [' in full', ari]], 72, 650, 16);
page.drawText('Plain reference line for comparison', { x: 72, y: 600, size: 16, font: helv, color: ink });
writeFileSync(join(here, 'fixtures/mixed.pdf'), await doc.save());
console.log('wrote fixtures/mixed.pdf');
