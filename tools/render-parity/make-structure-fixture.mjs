// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0
//
// Generates fixtures/structure.pdf — a 4-page document carrying every piece of
// document-level structure that page tools must not throw away:
//
//   - AcroForm: text field (p1), checkbox (p2), radio group with widgets on p2
//     AND p3 (partially kept by a split), text field (p4); /DA + /DR.
//   - Outline: "Part A" → p1 { "A.1" → p2, "A.2 named" → named dest sec3 (p3) },
//     "Part B" → GoTo p4 { "B web" → URI }.
//   - Named destinations (/Names /Dests): sec3 → p3, sec4 → p4.
//   - Links: p1 GoTo p3 (explicit, tagged via OBJR), p2 → named dest sec4.
//   - Embedded file data.csv (/Names /EmbeddedFiles).
//   - Optional content: one OCG "Draft layer" used on p1.
//   - Page labels i, ii, 1, 2.
//   - Tagged: /StructTreeRoot (Document → H1 + P per page, Link with OBJR),
//     /ParentTree, /MarkInfo /Marked true, /Lang en-US.
//   - Info (Title/Author/Subject) + XMP claiming PDF/A-2B.
//
//   node tools/render-parity/make-structure-fixture.mjs [out.pdf]
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { PDFDocument, PDFName, PDFString, PDFHexString, PDFNumber, StandardFonts } from 'pdf-lib';

const here = dirname(fileURLToPath(import.meta.url));
const outPath = process.argv[2] ?? join(here, 'fixtures', 'structure.pdf');

const doc = await PDFDocument.create({ updateMetadata: false });
const ctx = doc.context;
const font = await doc.embedFont(StandardFonts.Helvetica);
const ocg = ctx.register(ctx.obj({ Type: 'OCG', Name: PDFString.of('Draft layer') }));

const pages = [];
for (let i = 1; i <= 4; i++) {
  const page = doc.addPage([400, 500]);
  pages.push(page);
  let ops = '';
  if (i === 1) ops += '/OC /L1 BDC BT /F1 30 Tf 1 0 0 rg 120 250 Td (DRAFT) Tj ET EMC\n';
  ops += `/H1 <</MCID 0>> BDC BT /F1 20 Tf 40 440 Td (Heading of page ${i}) Tj ET EMC\n`;
  ops += `/P <</MCID 1>> BDC BT /F1 12 Tf 40 410 Td (Body text on page ${i}.) Tj ET EMC\n`;
  const content = ctx.register(ctx.flateStream(new TextEncoder().encode(ops)));
  page.node.set(PDFName.of('Contents'), content);
  const res = { Font: { F1: font.ref } };
  if (i === 1) res.Properties = { L1: ocg };
  page.node.set(PDFName.of('Resources'), ctx.obj(res));
  page.node.set(PDFName.of('StructParents'), PDFNumber.of(i - 1));
}
const [p1, p2, p3, p4] = pages;

// ── Form fields ──────────────────────────────────────────────────────────────
const form = doc.getForm();
const name = form.createTextField('applicant.name');
name.setText('Alice');
name.addToPage(p1, { x: 40, y: 340, width: 200, height: 22, font });
const agree = form.createCheckBox('agree');
agree.addToPage(p2, { x: 40, y: 340, width: 16, height: 16 });
agree.check();
const choice = form.createRadioGroup('choice');
choice.addOptionToPage('left', p2, { x: 40, y: 300, width: 16, height: 16 });
choice.addOptionToPage('right', p3, { x: 40, y: 300, width: 16, height: 16 });
choice.select('right');
const last = form.createTextField('summary');
last.setText('Done');
last.addToPage(p4, { x: 40, y: 340, width: 200, height: 22, font });
form.updateFieldAppearances(font);

// ── Named destinations + links ───────────────────────────────────────────────
const dest3 = ctx.register(ctx.obj([p3.ref, PDFName.of('Fit')]));
const dest4 = ctx.register(ctx.obj([p4.ref, PDFName.of('Fit')]));
const destsTree = ctx.register(ctx.obj({ Names: [PDFString.of('sec3'), dest3, PDFString.of('sec4'), dest4] }));

const link1 = ctx.register(ctx.obj({
  Type: 'Annot', Subtype: 'Link', Rect: [40, 380, 200, 400], Border: [0, 0, 0],
  A: { S: 'GoTo', D: [p3.ref, PDFName.of('XYZ'), 0, 500, 0] }, StructParent: 10, P: p1.ref,
}));
const link2 = ctx.register(ctx.obj({
  Type: 'Annot', Subtype: 'Link', Rect: [40, 380, 200, 400], Border: [0, 0, 0], Dest: PDFString.of('sec4'), P: p2.ref,
}));
const addAnnot = (page, ref) => {
  const a = page.node.Annots();
  if (a) a.push(ref);
  else page.node.set(PDFName.of('Annots'), ctx.obj([ref]));
};
addAnnot(p1, link1);
addAnnot(p2, link2);

// ── Outline ──────────────────────────────────────────────────────────────────
const outRoot = ctx.nextRef();
const [iA, iA1, iA2, iB, iBw] = [ctx.nextRef(), ctx.nextRef(), ctx.nextRef(), ctx.nextRef(), ctx.nextRef()];
const title = (t) => PDFHexString.fromText(t);
ctx.assign(iA, ctx.obj({ Title: title('Part A'), Parent: outRoot, Next: iB, First: iA1, Last: iA2, Count: 2, Dest: [p1.ref, PDFName.of('XYZ'), 0, 500, 0], C: [0, 0, 1], F: 2 }));
ctx.assign(iA1, ctx.obj({ Title: title('A.1'), Parent: iA, Next: iA2, Dest: [p2.ref, PDFName.of('Fit')] }));
ctx.assign(iA2, ctx.obj({ Title: title('A.2 named'), Parent: iA, Prev: iA1, Dest: PDFString.of('sec3') }));
ctx.assign(iB, ctx.obj({ Title: title('Part B'), Parent: outRoot, Prev: iA, First: iBw, Last: iBw, Count: -1, A: { S: 'GoTo', D: [p4.ref, PDFName.of('Fit')] } }));
ctx.assign(iBw, ctx.obj({ Title: title('B web'), Parent: iB, A: { S: 'URI', URI: PDFString.of('https://example.org/') } }));
ctx.assign(outRoot, ctx.obj({ Type: 'Outlines', First: iA, Last: iB, Count: 3 }));

// ── Structure tree ───────────────────────────────────────────────────────────
const stRoot = ctx.nextRef();
const docElem = ctx.nextRef();
const kids = [];
const parentNums = [];
pages.forEach((page, i) => {
  const h = ctx.nextRef(), p = ctx.nextRef();
  ctx.assign(h, ctx.obj({ Type: 'StructElem', S: 'H1', P: docElem, Pg: page.ref, K: 0 }));
  ctx.assign(p, ctx.obj({ Type: 'StructElem', S: 'P', P: docElem, Pg: page.ref, K: 1, Lang: PDFString.of('en-GB') }));
  kids.push(h, p);
  parentNums.push(PDFNumber.of(i), ctx.obj([h, p]));
  if (i === 0) {
    const l = ctx.nextRef();
    ctx.assign(l, ctx.obj({ Type: 'StructElem', S: 'Link', P: docElem, Pg: page.ref, K: { Type: 'OBJR', Obj: link1 } }));
    kids.push(l);
    parentNums.push(PDFNumber.of(10), l);
  }
});
// Number tree keys must be ascending: 0,1,2,3,10.
const nums = [];
const pairs = [];
for (let i = 0; i < parentNums.length; i += 2) pairs.push([parentNums[i].asNumber(), parentNums[i + 1]]);
pairs.sort((a, b) => a[0] - b[0]).forEach(([k, v]) => nums.push(PDFNumber.of(k), v));
ctx.assign(docElem, ctx.obj({ Type: 'StructElem', S: 'Document', P: stRoot, K: kids }));
ctx.assign(stRoot, ctx.obj({ Type: 'StructTreeRoot', K: docElem, ParentTree: ctx.obj({ Nums: nums }), ParentTreeNextKey: 11, RoleMap: { Heading: PDFName.of('H1') } }));

// ── Catalog-level bits ───────────────────────────────────────────────────────
await doc.attach(new TextEncoder().encode('a,b\n1,2\n'), 'data.csv', { mimeType: 'text/csv', description: 'Sample data' });
doc.setTitle('Structure fixture');
doc.setAuthor('Casual PDF tests');
doc.setSubject('Document-level structure');
const cat = doc.catalog;
cat.set(PDFName.of('Outlines'), outRoot);
cat.set(PDFName.of('StructTreeRoot'), stRoot);
cat.set(PDFName.of('MarkInfo'), ctx.obj({ Marked: true }));
cat.set(PDFName.of('Lang'), PDFString.of('en-US'));
cat.set(PDFName.of('ViewerPreferences'), ctx.obj({ DisplayDocTitle: true }));
cat.set(PDFName.of('PageLabels'), ctx.obj({ Nums: [0, { S: 'r' }, 2, { S: 'D', St: 1 }] }));
cat.set(PDFName.of('OCProperties'), ctx.obj({ OCGs: [ocg], D: { Order: [ocg], ON: [ocg] } }));
const xmp = `<?xpacket begin="﻿" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
<rdf:Description rdf:about="" xmlns:pdfaid="http://www.aiim.org/pdfa/ns/id/" pdfaid:part="2" pdfaid:conformance="B"/>
<rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title><rdf:Alt><rdf:li xml:lang="x-default">Structure fixture</rdf:li></rdf:Alt></dc:title></rdf:Description>
</rdf:RDF></x:xmpmeta>
<?xpacket end="w"?>`;
cat.set(PDFName.of('Metadata'), ctx.register(ctx.stream(new TextEncoder().encode(xmp), { Type: 'Metadata', Subtype: 'XML' })));
// Attach adds /Names /EmbeddedFiles; add /Dests next to it.
await doc.flush();
const names = cat.lookup(PDFName.of('Names'));
names.set(PDFName.of('Dests'), destsTree);

writeFileSync(outPath, await doc.save({ useObjectStreams: false, updateFieldAppearances: false }));
console.log('wrote', outPath);
