// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0
//
// Fixture for Edit-text run grouping (verify-textedit-grouping.mjs): one page
// whose lines put visually separate things on the same baseline, plus a
// justified line that must stay ONE run. Every phrase / word is its own
// drawText call, i.e. its own text object — the shape real generators emit.
//
//   (cd packages/pdf-sdk && node ../../tools/render-parity/make-grouping-fixture.mjs)
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { writeFileSync } from 'node:fs';

const doc = await PDFDocument.create();
const helv = await doc.embedFont(StandardFonts.Helvetica);
const bold = await doc.embedFont(StandardFonts.HelveticaBold);
const zapf = await doc.embedFont(StandardFonts.ZapfDingbats);
const page = doc.addPage([612, 792]);
const black = rgb(0, 0, 0);
const t = (text, x, y, size = 12, font = helv) => page.drawText(text, { x, y, size, font, color: black });

// Gaps are deliberately tab-sized (4–8 em, < 120 pt) — the range the old
// "10 × line height" rule merged — not page-wide.
// L1 — two phrases separated by a tab-sized gap ("Section 2      Page 4").
t('Section 2', 72, 720);
t('Page 4', 200, 720);
// L2 — a 3-column table row.
t('Widget', 72, 690);
t('Qty 3', 160, 690);
t('$40.00', 240, 690);
// L3 — heading with a right-aligned page number of a different size.
t('Introduction', 72, 650, 18, bold);
const num = '17';
t(num, 300 - helv.widthOfTextAtSize(num, 10), 650, 10); // right-aligned at x=300
// L4/L5 — bulleted list with a symbol-font (ZapfDingbats) bullet.
t('●', 72, 610, 8, zapf);
t('First item', 88, 610);
t('●', 72, 590, 8, zapf);
t('Second item', 88, 590);
// L6 — justified line: per-word objects, every gap stretched to ~0.9 em.
{
  let x = 72;
  for (const w of ['The', 'justified', 'line', 'keeps', 'its', 'words', 'together']) {
    t(w, x, 550);
    x += helv.widthOfTextAtSize(w, 12) + 0.9 * 12;
  }
}
// L7 — different font sizes on one baseline (label + small value).
t('Total', 72, 510, 14, bold);
t('$1,234', 130, 510, 9);
// L8 — an ordinary sentence of per-word objects with normal spacing (one run).
{
  let x = 72;
  for (const w of ['Plain', 'words', 'stay', 'one', 'run']) {
    t(w, x, 470);
    x += helv.widthOfTextAtSize(`${w} `, 12);
  }
}

const bytes = await doc.save();
writeFileSync(new URL('./fixtures/grouping.pdf', import.meta.url), bytes);
console.log('wrote fixtures/grouping.pdf', bytes.length, 'bytes');
