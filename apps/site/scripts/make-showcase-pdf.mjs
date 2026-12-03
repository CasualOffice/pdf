// Generates the demo document: a short, plainly fictional rental agreement (no real
// people or companies) with a table, text to redact, a fillable form and signature
// lines. It is both the editor's "Try sample" file (apps/web/public/sample.pdf) and
// the document in the marketing screenshots, so `capture-shots.mjs` is reproducible.
//
// Usage: node apps/site/scripts/make-showcase-pdf.mjs <out.pdf>
//   (regenerate the sample: … make-showcase-pdf.mjs apps/web/public/sample.pdf)
import { writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';

const require = createRequire(new URL('../../../package.json', import.meta.url));
const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');

const out = process.argv[2] ?? 'showcase.pdf';
const doc = await PDFDocument.create();
doc.setTitle('Studio Equipment Rental Agreement (sample)');
doc.setAuthor('Casual PDF sample document');
doc.setSubject('A fictional agreement for trying out Casual PDF');
doc.setCreator('Casual PDF (apps/site/scripts/make-showcase-pdf.mjs)');
doc.setProducer('pdf-lib');
// Fixed dates: the same input always gives the same bytes.
doc.setCreationDate(new Date('2026-12-01T00:00:00Z'));
doc.setModificationDate(new Date('2026-12-01T00:00:00Z'));
const sans = await doc.embedFont(StandardFonts.Helvetica);
const bold = await doc.embedFont(StandardFonts.HelveticaBold);
const serif = await doc.embedFont(StandardFonts.TimesRoman);

const ink = rgb(0.11, 0.13, 0.17);
const grey = rgb(0.38, 0.41, 0.46);
const rule = rgb(0.85, 0.87, 0.9);
const W = 612;
const H = 792;
const M = 64;

function wrap(text, font, size, width) {
  const lines = [];
  let line = '';
  for (const word of text.split(' ')) {
    const next = line ? `${line} ${word}` : word;
    if (font.widthOfTextAtSize(next, size) > width) {
      lines.push(line);
      line = word;
    } else line = next;
  }
  if (line) lines.push(line);
  return lines;
}

function para(page, y, text, { font = serif, size = 11, lead = 16, color = ink } = {}) {
  for (const l of wrap(text, font, size, W - 2 * M)) {
    page.drawText(l, { x: M, y, font, size, color });
    y -= lead;
  }
  return y - 6;
}

function header(page, n, total) {
  page.drawText('HARBOR LANE STUDIO', { x: M, y: H - 48, font: bold, size: 8, color: grey });
  page.drawText(`Agreement HL-2026-118  ·  Page ${n} of ${total}`, {
    x: W - M - sans.widthOfTextAtSize(`Agreement HL-2026-118  ·  Page ${n} of ${total}`, 8),
    y: H - 48, font: sans, size: 8, color: grey,
  });
  page.drawLine({ start: { x: M, y: H - 56 }, end: { x: W - M, y: H - 56 }, thickness: 0.6, color: rule });
  const note = 'Sample document for trying Casual PDF. Names, addresses and account numbers are fictional.';
  page.drawText(note, { x: M, y: 36, font: sans, size: 7.5, color: grey });
}

const total = 3;

// ── Page 1 ────────────────────────────────────────────────────────────────
let p = doc.addPage([W, H]);
header(p, 1, total);
let y = H - 112;
p.drawText('Studio Equipment', { x: M, y, font: bold, size: 26, color: ink });
y -= 32;
p.drawText('Rental Agreement', { x: M, y, font: bold, size: 26, color: ink });
y -= 30;
p.drawText('Effective 4 January 2027', { x: M, y, font: sans, size: 11, color: grey });
y -= 40;

const parties = [
  ['Owner', 'Harbor Lane Studio', '12 Quay Street, Unit 4'],
  ['Renter', 'Mara Ellison', '88 Orchard Row'],
];
for (const [i, [role, name, addr]] of parties.entries()) {
  const x = M + i * 250;
  p.drawText(role.toUpperCase(), { x, y, font: bold, size: 8, color: grey });
  p.drawText(name, { x, y: y - 18, font: bold, size: 12, color: ink });
  p.drawText(addr, { x, y: y - 34, font: sans, size: 10, color: grey });
}
y -= 70;
p.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: 0.6, color: rule });
y -= 30;

p.drawText('1.  Equipment', { x: M, y, font: bold, size: 13, color: ink });
y -= 22;
y = para(p, y, 'The Owner rents to the Renter the equipment listed below, in working order, for the rental period stated in section 2. The Renter confirms the equipment was inspected at pickup.');

const rows = [
  ['Item', 'Serial', 'Daily rate'],
  ['Cinema camera body, PL mount', 'HL-CAM-0291', '£180.00'],
  ['Prime lens set (25/35/50/85 mm)', 'HL-LNS-1140', '£95.00'],
  ['LED panel kit with stands (×3)', 'HL-LGT-0457', '£60.00'],
  ['Wireless audio kit, 2 channels', 'HL-AUD-0332', '£35.00'],
];
y -= 4;
for (const [i, r] of rows.entries()) {
  const f = i === 0 ? bold : sans;
  const c = i === 0 ? grey : ink;
  const s = i === 0 ? 8 : 10.5;
  p.drawText(i === 0 ? r[0].toUpperCase() : r[0], { x: M, y, font: f, size: s, color: c });
  p.drawText(i === 0 ? r[1].toUpperCase() : r[1], { x: M + 270, y, font: f, size: s, color: c });
  const t = i === 0 ? r[2].toUpperCase() : r[2];
  p.drawText(t, { x: W - M - f.widthOfTextAtSize(t, s), y, font: f, size: s, color: c });
  y -= 8;
  p.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: 0.5, color: rule });
  y -= 16;
}
p.drawText('Total per day', { x: M, y, font: bold, size: 10.5, color: ink });
p.drawText('£370.00', { x: W - M - bold.widthOfTextAtSize('£370.00', 10.5), y, font: bold, size: 10.5, color: ink });
y -= 36;

p.drawText('2.  Rental period and payment', { x: M, y, font: bold, size: 13, color: ink });
y -= 22;
y = para(p, y, 'The rental runs from 4 January 2027 to 15 January 2027 (twelve days). The Renter pays a refundable deposit of £1,500.00 by bank transfer before pickup to account 40-12-77 31926584. The balance is due on return.');
y = para(p, y, 'Late returns are charged at the daily rate for each additional day or part day, unless the Owner agrees an extension in writing before the end of the rental period.');

// ── Page 2 ────────────────────────────────────────────────────────────────
p = doc.addPage([W, H]);
header(p, 2, total);
y = H - 100;
const clauses = [
  ['3.  Care of the equipment', 'The Renter will use the equipment only for its intended purpose, keep it in the cases provided when not in use, and protect it from rain, sand and extreme heat. The equipment may not be lent or sub-let to anyone else.'],
  ['4.  Damage and loss', 'The Renter is responsible for loss of or damage to the equipment during the rental period, other than ordinary wear. Repairs are charged at cost, up to the replacement value listed in the Owner’s inventory. The Renter must report any fault within 24 hours.'],
  ['5.  Insurance', 'The Renter will hold insurance that covers the full replacement value of the equipment for the rental period and will provide a certificate of cover at pickup.'],
  ['6.  Cancellation', 'Bookings cancelled more than seven days before the start date are refunded in full. Cancellations within seven days forfeit one day’s rental.'],
  ['7.  Governing terms', 'This agreement is the entire understanding between the parties regarding the rental. Any change must be agreed in writing and signed by both parties.'],
];
for (const [h, t] of clauses) {
  p.drawText(h, { x: M, y, font: bold, size: 13, color: ink });
  y -= 22;
  y = para(p, y, t);
  y -= 10;
}

// ── Page 3 ────────────────────────────────────────────────────────────────
p = doc.addPage([W, H]);
header(p, 3, total);
y = H - 100;
p.drawText('8.  Signatures', { x: M, y, font: bold, size: 13, color: ink });
y -= 22;
y = para(p, y, 'By signing below, both parties agree to the terms of this rental agreement.');
y -= 40;
for (const [i, who] of ['Owner — Harbor Lane Studio', 'Renter — Mara Ellison'].entries()) {
  const x = M + i * 250;
  p.drawLine({ start: { x, y }, end: { x: x + 210, y }, thickness: 0.8, color: ink });
  p.drawText(who, { x, y: y - 16, font: sans, size: 10, color: grey });
  p.drawText('Date', { x, y: y - 64, font: sans, size: 10, color: grey });
  p.drawLine({ start: { x: x + 30, y: y - 64 }, end: { x: x + 210, y: y - 64 }, thickness: 0.5, color: rule });
}

// A small fillable form (AcroForm): try Fill & Sign on it.
y -= 120;
p.drawText('9.  Pickup checklist', { x: M, y, font: bold, size: 13, color: ink });
y -= 20;
y = para(p, y, 'Filled in by the Renter at pickup.', { font: sans, size: 10, color: grey });
const form = doc.getForm();
const field = (label, name, x, w) => {
  p.drawText(label, { x, y: y + 4, font: sans, size: 9, color: grey });
  const f = form.createTextField(name);
  f.addToPage(p, { x, y: y - 22, width: w, height: 20, font: sans, borderColor: rule, borderWidth: 0.8 });
  f.setFontSize(10);
};
field('Pickup date', 'pickup.date', M, 150);
field('Vehicle registration', 'pickup.vehicle', M + 180, 150);
y -= 50;
const box = (label, name) => {
  const c = form.createCheckBox(name);
  c.addToPage(p, { x: M, y: y - 2, width: 12, height: 12, borderColor: grey, borderWidth: 0.8 });
  p.drawText(label, { x: M + 20, y, font: sans, size: 10, color: ink });
  y -= 22;
};
box('Equipment inspected and in working order', 'pickup.inspected');
box('Certificate of insurance provided', 'pickup.insured');
form.updateFieldAppearances(sans);

await writeFile(out, await doc.save());
console.log(`wrote ${out}`);
