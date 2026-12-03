// Social cards (1200×630) for the tool pages, one per category: the category name and
// blurb on the left, a crop of the real editor screenshot (public/og.png) on the right.
// Written to apps/site/public/og/<category>.png; prerender.mjs points each tool page's
// og:image at its category's card (falls back to og.png when one is missing).
//
// Usage: node apps/site/scripts/make-og.mjs   (needs sharp: cd tools/render-parity && npm install)
import { mkdir, readFile } from 'node:fs/promises';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '../../..');
const sharp = createRequire(join(repo, 'tools/render-parity/package.json'))('sharp');
const pub = join(repo, 'apps/site/public');

// Kept in step with CATEGORIES in src/tool-pages.ts (labels + blurbs).
const src = await readFile(join(repo, 'apps/site/src/tool-pages.ts'), 'utf8');
const block = src.slice(src.indexOf('export const CATEGORIES'), src.indexOf('];', src.indexOf('export const CATEGORIES')));
const cats = [...block.matchAll(/\{ id: '([a-z]+)', label: '([^']+)', blurb: '([^']+)' \}/g)].map(([, id, label, blurb]) => ({ id, label, blurb }));
if (!cats.length) throw new Error('no categories found in tool-pages.ts');

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
function wrap(text, max) {
  const out = [];
  let line = '';
  for (const w of text.split(' ')) {
    if ((line + ' ' + w).trim().length > max) { out.push(line); line = w; } else line = (line + ' ' + w).trim();
  }
  if (line) out.push(line);
  return out;
}

await mkdir(join(pub, 'og'), { recursive: true });
const shot = await sharp(join(pub, 'og.png')).resize({ width: 500, height: 520, fit: 'cover', position: 'left top' }).png().toBuffer();
const logo = await sharp(join(pub, 'logo.svg')).resize(56, 56).png().toBuffer();
for (const c of cats) {
  const blurb = wrap(c.blurb, 30).map((l, i) => `<text x="72" y="${380 + i * 40}" font-size="28" fill="#52525b">${esc(l)}</text>`).join('');
  const title = wrap(c.label, 15).map((l, i) => `<text x="72" y="${256 + i * 64}" font-size="56" font-weight="700" fill="#18181b">${esc(l)}</text>`).join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" font-family="Geist, Inter, 'Helvetica Neue', Arial, sans-serif">
    <rect width="1200" height="630" fill="#f4f3f0"/>
    <rect x="660" y="55" width="520" height="540" rx="20" fill="#ffffff" stroke="#e4e4e7"/>
    <text x="144" y="122" font-size="34" font-weight="600" fill="#18181b">Casual PDF</text>
    <text x="72" y="182" font-size="24" fill="#2563eb" font-weight="600">PDF TOOLS</text>
    ${title}${blurb}
    <text x="72" y="574" font-size="22" fill="#52525b">Free and open source · pdf.casualoffice.org</text>
  </svg>`;
  await sharp(Buffer.from(svg))
    .composite([{ input: logo, left: 72, top: 82 }, { input: shot, left: 670, top: 65 }])
    .png({ compressionLevel: 9, palette: true, quality: 90 })
    .toFile(join(pub, 'og', `${c.id}.png`));
  console.log(`og/${c.id}.png`);
}
