// Generates the "scanned / photographed document" fixtures for the
// scan → editable PDF conversion (verify-scan-editable.mjs):
//
//  - fixtures/photo-scan.pdf  — ONE page, "Keep original look" mode: a scan with
//    a coloured, uneven, grainy background, a bold heading, a logo (no text), a
//    table rule and body text. Embedded as JPEG (like a phone / scanner photo).
//  - fixtures/photo-doc.pdf   — THREE camera photos of a printed document,
//    "Recreate as digital document" mode: page 1 upright with perspective,
//    page 2 photographed SIDEWAYS (90°), page 3 UPSIDE DOWN and skewed 3°, and
//    given in the order 1, 3, 2 (the footers say "Page N of 3"). Content: a
//    logo, headings, a hyphenated paragraph, a bulleted list, a two-column
//    section, a ruled 3×3 table and a handwritten signature.
//  - fixtures/photo-doc.json  — the source text per page (ground truth).
//
// Text is rasterised by sharp (librsvg), the photo warp is a plain inverse
// homography with bilinear sampling, wrapped into PDFs by pdf-lib.
import sharp from 'sharp';
import { PDFDocument } from 'pdf-lib';
import { writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
const SANS = 'Arial, Liberation Sans, DejaVu Sans, sans-serif';
const logo = (x, y, s) => `
  <g transform="translate(${x},${y})">
    <circle cx="${s * 0.38}" cy="${s * 0.38}" r="${s * 0.36}" fill="#e4572e"/>
    <rect x="${s * 0.34}" y="${s * 0.34}" width="${s * 0.62}" height="${s * 0.62}" rx="${s * 0.1}" fill="#2e86ab" fill-opacity="0.92"/>
    <path d="M ${s * 0.48} ${s * 0.8} L ${s * 0.66} ${s * 0.5} L ${s * 0.84} ${s * 0.8} Z" fill="#f6f5ae"/>
  </g>`;
const text = (x, y, size, t, { bold = false, anchor = 'start', fill = '#1a1a1a' } = {}) =>
  `<text x="${x}" y="${y}" font-family="${SANS}" font-size="${size}" font-weight="${bold ? 700 : 400}" text-anchor="${anchor}" fill="${fill}">${esc(t)}</text>`;

// ── Deterministic noise.
let seed = 12345;
const rnd = () => { seed = (seed * 1103515245 + 12345) >>> 0; return seed / 4294967296; };
const gauss = () => (rnd() + rnd() + rnd() + rnd() - 2) * 1.7;

// ── 1. photo-scan.pdf (Keep original look).
{
  const W = 1275, H = 1650;
  const body = [
    'This agreement covers the yearly maintenance of all',
    'printers and scanners at the main office. The vendor',
    'answers service calls within one business day.',
  ];
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">
    <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#e9f0f7"/><stop offset="1" stop-color="#dfe8f1"/></linearGradient></defs>
    <rect width="100%" height="100%" fill="url(#g)"/>
    ${logo(1000, 90, 170)}
    ${text(120, 200, 64, 'Service Agreement', { bold: true, fill: '#14213d' })}
    ${body.map((t, i) => text(120, 330 + i * 64, 38, t)).join('\n')}
    <rect x="120" y="560" width="1035" height="4" fill="#333"/>
    ${text(120, 660, 38, 'Monthly fee: 240 EUR')}
    ${text(120, 724, 38, 'Contract number: 5521')}
  </svg>`;
  const raw = await sharp(Buffer.from(svg)).removeAlpha().raw().toBuffer();
  for (let i = 0; i < raw.length; i++) raw[i] = Math.max(0, Math.min(255, raw[i] + gauss() * 3));
  const jpg = await sharp(raw, { raw: { width: W, height: H, channels: 3 } }).jpeg({ quality: 88 }).toBuffer();
  const pdf = await PDFDocument.create();
  const img = await pdf.embedJpg(jpg);
  pdf.addPage([612, 792]).drawImage(img, { x: 0, y: 0, width: 612, height: 792 });
  await writeFile(join(here, 'fixtures/photo-scan.pdf'), await pdf.save());
  await writeFile(join(here, 'fixtures/photo-scan.json'), JSON.stringify({ heading: 'Service Agreement', lines: ['Service Agreement', ...body, 'Monthly fee: 240 EUR', 'Contract number: 5521'] }, null, 2));
  console.log('wrote fixtures/photo-scan.pdf');
}

// ── 2. photo-doc.pdf (Recreate as digital document).
const PW = 1240, PH = 1754; // A4 at 150 dpi
const pages = [
  {
    svg: () => `
      ${logo(1010, 80, 140)}
      ${text(110, 200, 56, 'Quarterly Field Report', { bold: true })}
      ${['Our survey teams visited twelve regional offices during the', 'spring season and collected feedback from more than four hun-', 'dred customers about delivery times, pricing and support.', 'Most offices reported steady demand and fewer complaints.'].map((t, i) => text(110, 320 + i * 48, 31, t)).join('')}
      ${text(110, 600, 40, 'Key findings', { bold: true })}
      ${['Delivery times improved by nine percent', 'Support tickets fell for the third quarter', 'Two offices need new storage space'].map((t, i) => `<circle cx="128" cy="${680 + i * 56 - 10}" r="7" fill="#1a1a1a"/>${text(160, 680 + i * 56, 31, t)}`).join('')}
      ${text(PW / 2, PH - 90, 26, 'Page 1 of 3', { anchor: 'middle', fill: '#444' })}`,
    paragraphs: [
      'Quarterly Field Report',
      'Our survey teams visited twelve regional offices during the spring season and collected feedback from more than four hundred customers about delivery times, pricing and support. Most offices reported steady demand and fewer complaints.',
      'Key findings',
      'Delivery times improved by nine percent',
      'Support tickets fell for the third quarter',
      'Two offices need new storage space',
    ],
  },
  {
    svg: () => `
      ${text(110, 190, 48, 'Regional Summary', { bold: true })}
      ${['The northern offices handled', 'most of the winter orders and', 'kept their stock levels high', 'through careful planning and', 'weekly reviews with suppliers.'].map((t, i) => text(110, 300 + i * 46, 29, t)).join('')}
      ${['The southern offices grew', 'faster than expected thanks', 'to new partners in the port', 'cities and a better delivery', 'schedule for small shops.'].map((t, i) => text(660, 300 + i * 46, 29, t)).join('')}
      ${(() => {
        const x0 = 110, y0 = 640, cw = [360, 300, 300], rh = 64;
        const xs = [x0, x0 + cw[0], x0 + cw[0] + cw[1], x0 + cw[0] + cw[1] + cw[2]];
        const rows = [['Region', 'Orders', 'Growth'], ['North', '1240', '4%'], ['South', '1580', '11%']];
        let s = '';
        for (let r = 0; r <= 3; r++) s += `<rect x="${x0}" y="${y0 + r * rh - 1.5}" width="${xs[3] - x0}" height="3" fill="#222"/>`;
        for (const x of xs) s += `<rect x="${x - 1.5}" y="${y0}" width="3" height="${3 * rh}" fill="#222"/>`;
        rows.forEach((row, r) => row.forEach((c, i) => { s += text(xs[i] + 20, y0 + r * rh + 44, 29, c, { bold: r === 0 }); }));
        return s;
      })()}
      ${text(PW / 2, PH - 90, 26, 'Page 2 of 3', { anchor: 'middle', fill: '#444' })}`,
    paragraphs: [
      'Regional Summary',
      'The northern offices handled most of the winter orders and kept their stock levels high through careful planning and weekly reviews with suppliers.',
      'The southern offices grew faster than expected thanks to new partners in the port cities and a better delivery schedule for small shops.',
      'Region', 'Orders', 'Growth', 'North', '1240', '4%', 'South', '1580', '11%',
    ],
    table: [['Region', 'Orders', 'Growth'], ['North', '1240', '4%'], ['South', '1580', '11%']],
  },
  {
    svg: () => `
      ${text(110, 190, 48, 'Approval', { bold: true })}
      ${['The board approved the plan for the coming year and asked', 'each office to report its progress every month.'].map((t, i) => text(110, 300 + i * 48, 31, t)).join('')}
      <path d="M 140 560 C 180 470, 230 470, 220 560 S 260 640, 310 540 C 340 480, 360 600, 400 560 C 430 530, 470 520, 520 570 C 560 600, 600 560, 640 545" fill="none" stroke="#1d2b6b" stroke-width="6" stroke-linecap="round"/>
      <path d="M 300 600 C 380 590, 520 588, 610 596" fill="none" stroke="#1d2b6b" stroke-width="4" stroke-linecap="round"/>
      ${text(110, 700, 31, 'Signed by Maria Lopez, Director')}
      ${text(PW / 2, PH - 90, 26, 'Page 3 of 3', { anchor: 'middle', fill: '#444' })}`,
    paragraphs: [
      'Approval',
      'The board approved the plan for the coming year and asked each office to report its progress every month.',
      'Signed by Maria Lopez, Director',
    ],
  },
];

async function pagePixels(p) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${PW}" height="${PH}"><rect width="100%" height="100%" fill="#fbfaf6"/>${p.svg()}</svg>`;
  return sharp(Buffer.from(svg)).removeAlpha().raw().toBuffer();
}

/** 3×3 homography mapping 4 src points → 4 dst points (DLT, Gaussian elimination). */
function homography(src, dst) {
  const A = [], b = [];
  for (let i = 0; i < 4; i++) {
    const { x, y } = src[i], { x: u, y: v } = dst[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
  }
  for (let c = 0; c < 8; c++) {
    let p = c;
    for (let r = c + 1; r < 8; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    [A[c], A[p]] = [A[p], A[c]]; [b[c], b[p]] = [b[p], b[c]];
    for (let r = 0; r < 8; r++) {
      if (r === c) continue;
      const f = A[r][c] / A[c][c];
      for (let k = c; k < 8; k++) A[r][k] -= f * A[c][k];
      b[r] -= f * b[c];
    }
  }
  return [...b.map((v, i) => v / A[i][i]), 1];
}

/** Photograph a page: `quad` = where the page's TL, TR, BR, BL corners land in the photo. */
async function photograph(pix, PWW, PHH, photoW, photoH, quad) {
  const Hm = homography(quad, [{ x: 0, y: 0 }, { x: PWW, y: 0 }, { x: PWW, y: PHH }, { x: 0, y: PHH }]);
  const out = Buffer.alloc(photoW * photoH * 3);
  for (let y = 0; y < photoH; y++) for (let x = 0; x < photoW; x++) {
    const d = Hm[6] * x + Hm[7] * y + Hm[8];
    const u = (Hm[0] * x + Hm[1] * y + Hm[2]) / d;
    const v = (Hm[3] * x + Hm[4] * y + Hm[5]) / d;
    const o = (y * photoW + x) * 3;
    // Table: a dark, grainy wood-ish brown with a slight gradient.
    let c = [92 + (x / photoW) * 14, 70 + (y / photoH) * 10, 52];
    if (u >= 0 && v >= 0 && u < PWW - 1 && v < PHH - 1) {
      const x0 = Math.floor(u), y0 = Math.floor(v), fx = u - x0, fy = v - y0;
      c = [0, 1, 2].map((k) => {
        const a = pix[(y0 * PWW + x0) * 3 + k], bb = pix[(y0 * PWW + x0 + 1) * 3 + k];
        const cc = pix[((y0 + 1) * PWW + x0) * 3 + k], dd = pix[((y0 + 1) * PWW + x0 + 1) * 3 + k];
        return (a * (1 - fx) + bb * fx) * (1 - fy) + (cc * (1 - fx) + dd * fx) * fy;
      });
      // Uneven room light across the page.
      const shade = 0.9 + 0.1 * (1 - Math.hypot(x / photoW - 0.35, y / photoH - 0.3));
      c = c.map((v2) => v2 * shade);
    }
    for (let k = 0; k < 3; k++) out[o + k] = Math.max(0, Math.min(255, c[k] + gauss() * 2.5));
  }
  return sharp(out, { raw: { width: photoW, height: photoH, channels: 3 } }).jpeg({ quality: 88 }).toBuffer();
}

const rot = (pts, deg, cx, cy) => pts.map(({ x, y }) => {
  const a = (deg * Math.PI) / 180;
  return { x: cx + (x - cx) * Math.cos(a) - (y - cy) * Math.sin(a), y: cy + (x - cx) * Math.sin(a) + (y - cy) * Math.cos(a) };
});

const photos = [];
// Page 1: upright, perspective (top edge narrower — shot from below).
photos[0] = { w: 1700, h: 2300, quad: [{ x: 230, y: 170 }, { x: 1480, y: 200 }, { x: 1580, y: 2130 }, { x: 120, y: 2110 }] };
// Page 2: sideways — the page's top edge is on the photo's RIGHT (rotated 90° clockwise), slight perspective.
photos[1] = { w: 2300, h: 1700, quad: [{ x: 2140, y: 160 }, { x: 2170, y: 1560 }, { x: 170, y: 1600 }, { x: 200, y: 110 }] };
// Page 3: upside down and skewed 3°.
{
  const base = [{ x: 1550, y: 2140 }, { x: 150, y: 2140 }, { x: 150, y: 160 }, { x: 1550, y: 160 }];
  photos[2] = { w: 1700, h: 2300, quad: rot(base, 3, 850, 1150) };
}
const order = [0, 2, 1]; // the photos arrive out of order
const pdf = await PDFDocument.create();
for (const i of order) {
  const pix = await pagePixels(pages[i]);
  const ph = photos[i];
  const jpg = await photograph(pix, PW, PH, ph.w, ph.h, ph.quad);
  const img = await pdf.embedJpg(jpg);
  const k = 72 / 220; // a 220-dpi-ish photo
  pdf.addPage([ph.w * k, ph.h * k]).drawImage(img, { x: 0, y: 0, width: ph.w * k, height: ph.h * k });
}
await writeFile(join(here, 'fixtures/photo-doc.pdf'), await pdf.save());
await writeFile(join(here, 'fixtures/photo-doc.json'), JSON.stringify({ order, pages: pages.map((p) => ({ paragraphs: p.paragraphs, table: p.table ?? null })) }, null, 2));
console.log('wrote fixtures/photo-doc.pdf');
