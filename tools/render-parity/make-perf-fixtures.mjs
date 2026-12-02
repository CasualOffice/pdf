// Large-document fixtures for the perf budget (verify-perf.mjs). Generated on
// demand (never committed — the scan doc alone is tens of MB):
//   text-500.pdf   — 500 pages of real paragraph text (selectable/searchable)
//   scan-50.pdf    — 50 image-only pages of noisy "scan" JPEGs (~1.2 MB/page)
//   annots-2000.pdf— 50 text pages carrying 2,000 annotations (highlights,
//                    squares, sticky notes) — stresses the annotation layer.
// Usage: node make-perf-fixtures.mjs <outDir> [--scan-pages N]
import sharp from 'sharp';
import { PDFDocument, StandardFonts, PDFName, PDFString, rgb } from 'pdf-lib';
import { writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const WORDS = ('lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor incididunt ut labore et dolore magna aliqua ' +
  'contract party agreement payment schedule invoice delivery warranty liability parity clause section term notice renewal ' +
  'confidential information disclosure obligations remedies jurisdiction governing law amendment waiver severability').split(' ');

function rand(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32); }

async function textDoc(pages, seed = 1) {
  const r = rand(seed);
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  for (let p = 0; p < pages; p++) {
    const page = pdf.addPage([612, 792]);
    page.drawText(`Section ${p + 1}: Terms and conditions`, { x: 56, y: 740, size: 16, font: bold });
    let y = 712;
    while (y > 60) {
      let line = '';
      while (line.length < 88) line += WORDS[Math.floor(r() * WORDS.length)] + ' ';
      page.drawText(line.trim(), { x: 56, y, size: 10, font, color: rgb(0.1, 0.1, 0.1) });
      y -= 14;
    }
    page.drawText(`Page ${p + 1} of ${pages}`, { x: 280, y: 30, size: 9, font });
  }
  return pdf;
}

export async function makeTextDoc(out, pages = 500) {
  const pdf = await textDoc(pages);
  await writeFile(out, await pdf.save());
}

export async function makeScanDoc(out, pages = 50) {
  const pdf = await PDFDocument.create();
  const W = 1700, H = 2200; // 8.5x11in at 200 dpi
  for (let p = 0; p < pages; p++) {
    // Noise defeats JPEG compression → realistic ~1 MB "scanned" page.
    const raw = Buffer.alloc(W * H * 3);
    const r = rand(p + 7);
    for (let i = 0; i < raw.length; i += 3) { const v = 200 + Math.floor(r() * 55); raw[i] = v; raw[i + 1] = v; raw[i + 2] = v - 8; }
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">${Array.from({ length: 40 }, (_, i) =>
      `<text x="140" y="${200 + i * 48}" font-family="DejaVu Sans, Arial" font-size="30" fill="#222">Scanned page ${p + 1} line ${i + 1} — the quick brown fox</text>`).join('')}</svg>`;
    const jpg = await sharp(raw, { raw: { width: W, height: H, channels: 3 } })
      .composite([{ input: Buffer.from(svg) }]).jpeg({ quality: 80 }).toBuffer();
    const img = await pdf.embedJpg(jpg);
    const page = pdf.addPage([612, 792]);
    page.drawImage(img, { x: 0, y: 0, width: 612, height: 792 });
  }
  await writeFile(out, await pdf.save());
}

export async function makeAnnotDoc(out, total = 2000, pages = 50) {
  const pdf = await textDoc(pages, 3);
  const ctx = pdf.context;
  const per = Math.ceil(total / pages);
  let n = 0;
  for (let p = 0; p < pages && n < total; p++) {
    const page = pdf.getPage(p);
    const annots = [];
    for (let i = 0; i < per && n < total; i++, n++) {
      const y = 700 - (i % 45) * 14;
      const x = 56 + (i % 3) * 170;
      const kind = n % 3;
      const rect = [x, y - 2, x + 150, y + 10];
      const base = { Type: 'Annot', Rect: rect, C: kind === 1 ? [0, 0.4, 1] : [1, 0.85, 0], F: 4, NM: PDFString.of(`a${n}`), T: PDFString.of('Perf'), Contents: PDFString.of(`annotation ${n}`) };
      let dict;
      if (kind === 0) dict = ctx.obj({ ...base, Subtype: 'Highlight', QuadPoints: [x, y + 10, x + 150, y + 10, x, y - 2, x + 150, y - 2] });
      else if (kind === 1) dict = ctx.obj({ ...base, Subtype: 'Square', BS: { W: 1 } });
      else dict = ctx.obj({ ...base, Subtype: 'Text', Rect: [x, y - 2, x + 18, y + 16], Name: 'Comment' });
      annots.push(ctx.register(dict));
    }
    page.node.set(PDFName.of('Annots'), ctx.obj(annots));
  }
  await writeFile(out, await pdf.save());
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const outDir = process.argv[2];
  if (!outDir) { console.error('usage: node make-perf-fixtures.mjs <outDir> [--scan-pages N]'); process.exit(2); }
  const si = process.argv.indexOf('--scan-pages');
  const scanPages = si > 0 ? Number(process.argv[si + 1]) : 50;
  await mkdir(outDir, { recursive: true });
  const t0 = Date.now();
  if (!existsSync(join(outDir, 'text-500.pdf'))) await makeTextDoc(join(outDir, 'text-500.pdf'));
  if (!existsSync(join(outDir, 'annots-2000.pdf'))) await makeAnnotDoc(join(outDir, 'annots-2000.pdf'));
  if (!existsSync(join(outDir, `scan-${scanPages}.pdf`))) await makeScanDoc(join(outDir, `scan-${scanPages}.pdf`), scanPages);
  console.log(`fixtures in ${outDir} (${Date.now() - t0} ms)`);
}
