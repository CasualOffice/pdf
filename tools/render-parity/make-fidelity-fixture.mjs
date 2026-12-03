// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0
//
// Fixture for text-edit FIDELITY (verify-textedit-fidelity.mjs): every line is
// a property an edit used to lose. Raw content-stream operators so the text
// state is exactly what real generators emit.
//
//   L1  Lora, embedded SUBSET (pdf-lib subset) ......... "Garden party invitation"
//   L2  Lora, embedded FULL program ..................... "Quiet morning walk"
//   L3  rotated 90° (Lora subset) ....................... "Vertical label text"
//   L4  rotated 30° (Helvetica) ......................... "Tilted thirty degrees"
//   L5  outline text: Tr 1, red stroke, 0.8 pt .......... "Outline heading here"
//   L6  Tc 1.5, Tw 6, Tz 130, Ts 3 ...................... "Spaced scaled words"
//   L7  ExtGState ca 0.45, blue ........................ "Faded watermark note"
//   L8  white text ON a photo-like image ................ "Caption over photo"
//   L9  text UNDER a later translucent yellow highlight . "Marked passage below"
//   L10 blue link text + filled-rect underline ........ "Visit the website today"
//   L11 stroked strike-through line ..................... "Old price 45 EUR"
//   L12 mixed line, only the bold span underlined ....... "Read the **terms** carefully"
//   L13 bare CFF program (FontFile3 /Type1C, Lora CFF) .. "Bare CFF caption"
//   L14 Type 1 program (FontFile, Bitstream Charter) .... "Charter type one"
//   L15 TJ-kerned Helvetica-Bold (AFM pairs) ............. "AVATAR Wave"
//   p2  /Rotate 90 page, Helvetica ...................... "Rotated page line"
//   p3  vertical Japanese, Type0 /Identity-V ............. "縦書きの文章と文書です"
//
//   Font fixtures: make-fidelity-fonts.py (lora-cff-test.otf, notojp-vertical-test.ttf,
//   charter-type1-test.pfb + .afm).
//
//   (cd packages/pdf-sdk && node --experimental-transform-types ../../tools/render-parity/make-fidelity-fixture.mjs)   # Node 22
//
// fixtures/lora-latin-test.ttf (OFL-1.1) is Lora's wght=400 instance, Latin only:
//   fonttools varLib.instancer 'Lora[wght].ttf' wght=400 -o Lora-400.ttf
//   pyftsubset Lora-400.ttf --unicodes=U+0020-007E,U+00A0-00FF,U+2013-2014,U+2018-201D,U+2026,U+20AC \
//     --output-file=fixtures/lora-latin-test.ttf --no-hinting --drop-tables+=GSUB,GPOS --name-IDs='*'
import {
  PDFDocument, PDFDict, PDFHexString, PDFName, PDFNumber, PDFOperator, StandardFonts, degrees, rgb,
  beginText, endText, setFontAndSize, showText, setTextMatrix, setCharacterSpacing, setWordSpacing,
  setCharacterSqueeze, setTextRise, setTextRenderingMode, setFillingRgbColor, setStrokingRgbColor,
  setLineWidth, pushGraphicsState, popGraphicsState, setGraphicsState, TextRenderingMode,
} from 'pdf-lib';
import { PNG } from 'pngjs';
import { Font as StdFont, FontNames } from '@pdf-lib/standard-fonts';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const fontkit = (await import('../../packages/pdf-sdk/src/fontkit.ts')).default;
const lora = readFileSync(join(here, 'fixtures/lora-latin-test.ttf'));

const doc = await PDFDocument.create();
doc.registerFontkit(fontkit);
const loraSub = await doc.embedFont(lora, { subset: true });
const loraFull = await doc.embedFont(lora, { subset: false });
const helv = await doc.embedFont(StandardFonts.Helvetica);
const helvB = await doc.embedFont(StandardFonts.HelveticaBold);
const page = doc.addPage([612, 792]);

const key = (font) => page.node.newFontDictionary(font.name, font.ref);
const kSub = key(loraSub);
const kFull = key(loraFull);
const kHelv = key(helv);
const kHelvB = key(helvB);
const gsFaded = page.node.newExtGState('GS', doc.context.obj({ Type: 'ExtGState', ca: 0.45, CA: 0.45 }));
const gsMark = page.node.newExtGState('GS', doc.context.obj({ Type: 'ExtGState', ca: 0.4, CA: 0.4 }));

/** One text line with a full text-state prologue. */
const text = (fontKey, font, size, str, m, extra = [], color = [0.1, 0.1, 0.1]) =>
  page.pushOperators(
    pushGraphicsState(),
    setFillingRgbColor(...color),
    beginText(),
    setFontAndSize(fontKey, size),
    ...extra,
    setTextMatrix(...m),
    showText(font.encodeText(str)),
    endText(),
    popGraphicsState(),
  );
const rot = (deg, x, y) => {
  const r = (deg * Math.PI) / 180;
  return [Math.cos(r), Math.sin(r), -Math.sin(r), Math.cos(r), x, y];
};

text(kSub, loraSub, 18, 'Garden party invitation', [1, 0, 0, 1, 72, 720]);
text(kFull, loraFull, 18, 'Quiet morning walk', [1, 0, 0, 1, 72, 680]);
text(kSub, loraSub, 16, 'Vertical label text', rot(90, 560, 420));
text(kHelv, helv, 16, 'Tilted thirty degrees', rot(30, 330, 470));
text(kHelvB, helvB, 22, 'Outline heading here', [1, 0, 0, 1, 72, 630], [
  setTextRenderingMode(TextRenderingMode.Outline), setStrokingRgbColor(0.8, 0.1, 0.1), setLineWidth(0.8),
]);
text(kHelv, helv, 14, 'Spaced scaled words', [1, 0, 0, 1, 72, 585], [
  setCharacterSpacing(1.5), setWordSpacing(6), setCharacterSqueeze(130), setTextRise(3),
]);
text(kHelv, helv, 16, 'Faded watermark note', [1, 0, 0, 1, 72, 540], [setGraphicsState(gsFaded)], [0.1, 0.2, 0.85]);

// A photo-like image (smooth gradient + texture), then white text ON it.
const W = 240, H = 60;
const png = new PNG({ width: W, height: H });
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
  const i = (y * W + x) * 4;
  png.data[i] = 40 + Math.round((150 * x) / W) + ((x * 7 + y * 13) % 11);
  png.data[i + 1] = 70 + Math.round((80 * y) / H) + ((x * 5 + y * 3) % 9);
  png.data[i + 2] = 120 + ((x + y) % 13);
  png.data[i + 3] = 255;
}
const img = await doc.embedPng(PNG.sync.write(png));
page.drawImage(img, { x: 72, y: 430, width: W, height: H });
text(kHelvB, helvB, 18, 'Caption over photo', [1, 0, 0, 1, 84, 452], [], [1, 1, 1]);

// Text, THEN a translucent highlight drawn over it later in the stream: the
// edited text must stay beneath (z-order), not jump on top.
text(kHelv, helv, 16, 'Marked passage below', [1, 0, 0, 1, 72, 380]);
page.pushOperators(pushGraphicsState(), setGraphicsState(gsMark));
page.drawRectangle({ x: 68, y: 374, width: 200, height: 22, color: rgb(1, 0.92, 0.1) });
page.pushOperators(popGraphicsState());

// Decorations are separate vector paths next to the text, as Word / browsers emit them.
//   L10 link-style: blue text + a thin FILLED rect underline
const blue = [0.05, 0.3, 0.8];
const link = 'Visit the website today';
text(kHelv, helv, 16, link, [1, 0, 0, 1, 72, 330], [], blue);
page.drawRectangle({ x: 72, y: 330 - 2.6, width: helv.widthOfTextAtSize(link, 16), height: 1.1, color: rgb(...blue) });
//   L11 struck-through: a STROKED line through the x-height middle
const struck = 'Old price 45 EUR';
text(kHelv, helv, 16, struck, [1, 0, 0, 1, 72, 290]);
page.drawLine({ start: { x: 72, y: 290 + 4.3 }, end: { x: 72 + helv.widthOfTextAtSize(struck, 16), y: 290 + 4.3 }, thickness: 1, color: rgb(0.1, 0.1, 0.1) });
//   L12 mixed line: only "terms" is underlined
let x = 72;
for (const [t, f] of [['Read the ', helv], ['terms', helvB], [' carefully', helv]]) {
  text(f === helv ? kHelv : kHelvB, f, 16, t, [1, 0, 0, 1, x, 250]);
  if (t === 'terms') page.drawRectangle({ x, y: 250 - 2.6, width: f.widthOfTextAtSize(t, 16), height: 1.1, color: rgb(0.1, 0.1, 0.1) });
  x += f.widthOfTextAtSize(t, 16);
}

// ── Embedded programs a browser can't load as-is ────────────────────────────
// A simple font whose program is bare CFF (FontFile3 /Type1C) or Type 1 (FontFile).
const simpleFont = (base, widths, fontFile, fontFileKey, flags) => {
  const desc = doc.context.register(doc.context.obj({
    Type: 'FontDescriptor', FontName: base, Flags: flags, FontBBox: [-200, -300, 1200, 1000], ItalicAngle: 0,
    Ascent: 900, Descent: -250, CapHeight: 700, StemV: 80, [fontFileKey]: fontFile,
  }));
  const ref = doc.context.register(doc.context.obj({
    Type: 'Font', Subtype: 'Type1', BaseFont: base, FirstChar: 32, LastChar: 126, Widths: widths,
    Encoding: 'WinAnsiEncoding', FontDescriptor: desc,
  }));
  return page.node.newFontDictionary(base, ref);
};
const ascii = (s) => PDFHexString.of([...s].map((c) => c.charCodeAt(0).toString(16).padStart(2, '0')).join(''));
const rawLine = (key, size, str, x, y) => page.pushOperators(
  pushGraphicsState(), setFillingRgbColor(0.1, 0.1, 0.1), beginText(), setFontAndSize(key, size), setTextMatrix(1, 0, 0, 1, x, y),
  PDFOperator.of('Tj', [ascii(str)]), endText(), popGraphicsState(),
);
//   L13 bare CFF (Lora outlines, CFF flavour)
{
  const otf = readFileSync(join(here, 'fixtures/lora-cff-test.otf'));
  const { readSfnt } = await import('../../packages/pdf-sdk/src/textedit-sfnt.ts');
  const cff = readSfnt(new Uint8Array(otf)).tables.get('CFF ');
  const f = fontkit.create(otf);
  const widths = []; for (let c = 32; c <= 126; c++) widths.push(f.glyphForCodePoint(c).advanceWidth);
  const ff = doc.context.register(doc.context.flateStream(cff, { Subtype: 'Type1C' }));
  rawLine(simpleFont('QZLCFF+LoraCFF-Regular', widths, ff, 'FontFile3', 34), 18, 'Bare CFF caption', 72, 210);
}
//   L14 Type 1 (Bitstream Charter, PFB → FontFile with Length1/2/3)
{
  const pfb = readFileSync(join(here, 'fixtures/charter-type1-test.pfb'));
  const segs = [];
  for (let o = 0; o < pfb.length && pfb[o] === 0x80 && pfb[o + 1] !== 3;) {
    const len = pfb.readUInt32LE(o + 2);
    segs.push(pfb.subarray(o + 6, o + 6 + len));
    o += 6 + len;
  }
  const afm = readFileSync(join(here, 'fixtures/charter-type1-test.afm'), 'utf8');
  const wx = new Map([...afm.matchAll(/^C +(\d+) ; WX +(\d+)/gm)].map((m) => [Number(m[1]), Number(m[2])]));
  const widths = []; for (let c = 32; c <= 126; c++) widths.push(wx.get(c) ?? 500);
  const body = Buffer.concat(segs);
  const ff = doc.context.register(doc.context.flateStream(body, { Length1: segs[0].length, Length2: segs[1].length, Length3: segs[2]?.length ?? 0 }));
  rawLine(simpleFont('CharterBT-Roman', widths, ff, 'FontFile', 34), 18, 'Charter type one', 72, 170);
}
//   L15 kerned with TJ (Helvetica-Bold AFM kerning pairs, as a typesetter emits)
{
  const afm = StdFont.load(FontNames.HelveticaBold);
  const name = (c) => (c === ' ' ? 'space' : c);
  const str = 'AVATAR Wave';
  const arr = [];
  for (let i = 0; i < str.length; i++) {
    arr.push(ascii(str[i]));
    const k = i + 1 < str.length ? afm.getXAxisKerningForPair(name(str[i]), name(str[i + 1])) : 0;
    if (k) arr.push(PDFNumber.of(-k));
  }
  page.pushOperators(
    pushGraphicsState(), setFillingRgbColor(0.1, 0.1, 0.1), beginText(), setFontAndSize(kHelvB, 20), setTextMatrix(1, 0, 0, 1, 72, 130),
    PDFOperator.of('TJ', [doc.context.obj(arr)]), endText(), popGraphicsState(),
  );
}

// Page 2: /Rotate 90 (readers show it landscape).
const p2 = doc.addPage([612, 792]);
p2.setRotation(degrees(90));
p2.drawText('Rotated page line', { x: 72, y: 700, size: 18, font: helv, color: rgb(0.1, 0.1, 0.1) });

// Page 3: vertical Japanese (Type0 /Identity-V, Noto Sans JP subset).
const p3 = doc.addPage([612, 792]);
const jp = await doc.embedFont(readFileSync(join(here, 'fixtures/notojp-vertical-test.ttf')), { subset: true });
const kJp = p3.node.newFontDictionary(jp.name, jp.ref);
p3.pushOperators(
  pushGraphicsState(), setFillingRgbColor(0.1, 0.1, 0.1), beginText(), setFontAndSize(kJp, 24), setTextMatrix(1, 0, 0, 1, 300, 700),
  showText(jp.encodeText('縦書きの文章と文書です')), endText(), popGraphicsState(),
);

// Real generators tag subset fonts "ABCDEF+Name" (ISO 32000 §9.6.4) and name a
// full embed plainly; pdf-lib appends a random suffix instead — normalize.
const out = await PDFDocument.load(await doc.save({ useObjectStreams: false }));
for (const [font, name] of [[loraSub, 'QZLORA+Lora-Regular'], [loraFull, 'Lora-Regular']]) {
  const t0 = out.context.lookup(font.ref, PDFDict);
  const cid = out.context.lookup(t0.lookup(PDFName.of('DescendantFonts')).get(0), PDFDict);
  const desc = cid.lookup(PDFName.of('FontDescriptor'), PDFDict);
  t0.set(PDFName.of('BaseFont'), PDFName.of(name));
  cid.set(PDFName.of('BaseFont'), PDFName.of(name));
  desc.set(PDFName.of('FontName'), PDFName.of(name));
}
// Vertical writing: the same CIDs through the vertical identity CMap.
out.context.lookup(jp.ref, PDFDict).set(PDFName.of('Encoding'), PDFName.of('Identity-V'));
writeFileSync(join(here, 'fixtures/fidelity.pdf'), await out.save({ useObjectStreams: false }));
console.log('wrote fixtures/fidelity.pdf');
