// Generates fixtures/flat-form.pdf: a FLAT (non-interactive) form — labels,
// fill-in lines, an underscore blank, boxes and a checkbox drawn as plain page
// content, NO AcroForm — used by verify-form-authoring.mjs (auto-detect +
// authoring). The bottom ~40% of the page is left empty for placing fields.
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const pdf = await PDFDocument.create();
const page = pdf.addPage([612, 792]);
const font = await pdf.embedFont(StandardFonts.Helvetica);
const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
const ink = rgb(0.1, 0.1, 0.1);
const text = (t, x, y, size = 11, f = font) => page.drawText(t, { x, y, size, font: f, color: ink });
const line = (x1, y, x2) => page.drawLine({ start: { x: x1, y }, end: { x: x2, y }, thickness: 1, color: ink });
const box = (x, y, w, h) => page.drawRectangle({ x, y, width: w, height: h, borderColor: ink, borderWidth: 1 });

text('Membership application', 60, 740, 18, bold);
line(60, 730, 552); // a rule right under the heading — NOT a field

text('Full name:', 60, 690);
line(130, 688, 400); // → text "Full name"

text('Email: ____________________________', 60, 655); // underscore blank → text "Email"

text('Date of birth', 60, 620);
box(150, 612, 140, 22); // → date "Date of birth"

box(60, 580, 12, 12); // → checkbox
text('I agree to the club rules', 80, 582);

text('Comments', 60, 555);
box(60, 480, 400, 68); // → multi-line "Comments"

text('Signature:', 60, 450);
line(130, 448, 330); // → signature "Signature"

await writeFile(join(here, 'fixtures/flat-form.pdf'), await pdf.save());
console.log('wrote fixtures/flat-form.pdf');
