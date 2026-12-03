// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0
//
// Document-level structure survives page tools (FUN-3 / FUN-6 / FUN-27 / FUN-28).
// fixtures/structure.pdf (make-structure-fixture.mjs) carries a form, bookmarks,
// named destinations, links, page labels, an attachment, a layer, tags, /Lang
// and metadata; every page tool's output is read back with PyMuPDF
// (inspect-structure.py) and must still have them — remapped to the kept pages.
//
//   node --experimental-transform-types --test tools/render-parity/verify-preserve.test.ts
//
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFDocument } from 'pdf-lib';
import { splitPdf } from '../../packages/pdf-sdk/src/tools/split.ts';
import { alternateMix, removePages } from '../../packages/pdf-sdk/src/tools/pages-mix.ts';
import { mergePdfs } from '../../packages/pdf-sdk/src/merge.ts';
import { runCombineStep } from '../../packages/pdf-sdk/src/tools/batch-steps.ts';
import { assembleBytes, stripConformance } from '../../packages/pdf-sdk/src/tools/preserve.ts';
import { nUp, booklet } from '../../packages/pdf-sdk/src/tools/layout.ts';

const here = dirname(fileURLToPath(import.meta.url));
const FIXTURE = readFileSync(join(here, 'fixtures', 'structure.pdf'));
const tmp = mkdtempSync(join(tmpdir(), 'preserve-'));
let n = 0;

interface Info {
  pages: number; texts: string[]; is_form: boolean; acro_fields: number | null;
  fields: { name: string; type: string; page: number; value: string }[];
  toc: [number, string, number][]; links: { page: number; kind: number; to: number; name: string | null }[];
  labels: string[]; embfiles: string[]; layers: string[]; lang: string | null; markinfo: string | null;
  struct: boolean; parent_tree: boolean; elems: Record<string, number>;
  title: string; author: string; pdfa_claim: boolean; xmp: boolean; orphan_pages: number;
}
function inspect(bytes: Uint8Array): Info {
  const f = join(tmp, `o${n++}.pdf`);
  writeFileSync(f, bytes);
  return JSON.parse(execFileSync('python3', [join(here, 'inspect-structure.py'), f], { encoding: 'utf8' }));
}

/** Common document-level checks for any output that keeps the given 1-based fixture pages. */
function assertDocLevel(o: Info) {
  assert.deepEqual(o.embfiles, ['data.csv'], 'attachment kept');
  assert.equal(o.lang, 'en-US', '/Lang kept');
  assert.equal(o.title, 'Structure fixture', 'Info title kept');
  assert.equal(o.author, 'Casual PDF tests', 'Info author kept');
  assert.ok(o.xmp, 'XMP kept');
  assert.equal(o.pdfa_claim, false, 'PDF/A claim removed (rebuilt file is not certified)');
  assert.equal(o.orphan_pages, 0, 'no orphan page objects');
}

const load = () => PDFDocument.load(FIXTURE, { updateMetadata: false });

test('fixture has the structure we test for', () => {
  const o = inspect(FIXTURE);
  assert.equal(o.acro_fields, 4);
  assert.equal(o.toc.length, 5);
  assert.deepEqual(o.labels, ['i', 'ii', '1', '2']);
  assert.equal(o.elems['/H1'], 4);
  assert.ok(o.pdfa_claim);
});

test('split pages 2-3: form, bookmarks, labels, tags, links remapped; removed pages gone', async () => {
  const [f] = await splitPdf(FIXTURE, [{ name: 'a.pdf', pages: [1, 2] }]);
  const o = inspect(f!.bytes);
  assert.equal(o.pages, 2);
  assert.deepEqual(o.texts, ['Heading of page 2', 'Heading of page 3']);
  assert.ok(o.is_form, 'still a form');
  // agree (p2) + choice (widgets on p2 + p3) — applicant (p1) and summary (p4) dropped.
  assert.equal(o.acro_fields, 2);
  assert.deepEqual(o.fields.map((x) => [x.name, x.page]).sort(), [['agree', 0], ['choice', 0], ['choice', 1]]);
  // "Part A" → p1 is gone; its children move up; A.2 named → named dest on new page 2.
  assert.deepEqual(o.toc, [[1, 'A.1', 1], [1, 'A.2 named', 2]]);
  assert.deepEqual(o.labels, ['ii', '1']);
  assert.deepEqual(o.layers, ['Draft layer']);
  assert.ok(o.struct && o.parent_tree, 'tag tree kept');
  assert.equal(o.elems['/H1'], 2, 'only the kept pages’ tags');
  assert.equal(o.elems['/Link'], undefined, 'tag of the removed link page dropped');
  // p2's link → named dest sec4 (p4, removed) is dropped rather than dangling.
  assert.equal(o.links.length, 0);
  assert.equal(o.markinfo, '<</Marked true>>');
  assertDocLevel(o);
  assert.ok(f!.notes!.some((x) => /PDF\/A/.test(x)), 'PDF/A loss is reported');
});

test('split page 1 + 3: the GoTo link to page 3 is remapped, not an orphan (FUN-6)', async () => {
  const [f] = await splitPdf(FIXTURE, [{ name: 'a.pdf', pages: [0, 2] }]);
  const o = inspect(f!.bytes);
  assert.deepEqual(o.links.map((l) => [l.page, l.to]), [[0, 1]]);
  assert.equal(o.elems['/Link'], 1);
  assertDocLevel(o);
});

test('split page 1 only: link into a removed page is removed, no orphan page', async () => {
  const [f] = await splitPdf(FIXTURE, [{ name: 'a.pdf', pages: [0] }]);
  const o = inspect(f!.bytes);
  assert.equal(o.links.length, 0);
  assert.deepEqual(o.toc, [[1, 'Part A', 1]]);
  assertDocLevel(o);
});

test('remove pages keeps structure and drops bookmarks into removed pages', async () => {
  const r = await removePages(FIXTURE, [2]);
  const o = inspect(r.bytes);
  assert.equal(o.pages, 3);
  assert.deepEqual(o.texts, ['Heading of page 1', 'Heading of page 3', 'Heading of page 4']);
  assert.deepEqual(o.toc.map((t) => t[1]), ['Part A', 'A.2 named', 'Part B', 'B web']);
  assert.deepEqual(o.labels, ['i', '1', '2']);
  assert.equal(o.acro_fields, 3);
  assertDocLevel(o);
});

test('organize-style reorder + rotate keeps everything (assemble from one source)', async () => {
  const r = await assembleBytes([await load()], [3, 2, 1, 0].map((page) => ({ source: 0, page, rotate: page === 0 ? 90 : 0 })));
  const o = inspect(r.bytes);
  assert.deepEqual(o.texts, ['Heading of page 4', 'Heading of page 3', 'Heading of page 2', 'Heading of page 1']);
  assert.equal(o.acro_fields, 4);
  assert.deepEqual(o.toc.map((t) => [t[1], t[2]]), [['Part A', 4], ['A.1', 3], ['A.2 named', 2], ['Part B', 1], ['B web', -1]]);
  assert.deepEqual(o.labels, ['2', '1', 'ii', 'i']);
  assert.equal(o.elems['/H1'], 4);
  assertDocLevel(o);
  const doc = await PDFDocument.load(r.bytes);
  assert.equal(doc.getPage(3).getRotation().angle, 90);
  // The form still fills: pdf-lib reads every field back.
  const form = doc.getForm();
  assert.equal(form.getTextField('applicant.name').getText(), 'Alice');
  form.getTextField('summary').setText('Changed');
  assert.equal(form.getRadioGroup('choice').getSelected(), 'right');
});

test('alternate & mix two files: both forms kept, clashing names renamed, both outlines', async () => {
  const r = await alternateMix(FIXTURE, FIXTURE);
  const o = inspect(r.bytes);
  assert.equal(o.pages, 8);
  assert.equal(o.acro_fields, 8);
  const names = new Set(o.fields.map((f) => f.name));
  for (const x of ['agree', 'agree_2', 'summary', 'summary_2', 'choice', 'choice_2']) assert.ok(names.has(x), `field ${x}`);
  assert.equal(o.toc.filter((t) => t[1] === 'Part A').length, 2);
  assert.equal(o.embfiles.length, 2, 'both attachments kept (second renamed)');
  assert.equal(o.elems['/H1'], 8);
  assert.equal(o.orphan_pages, 0);
  // Mixed order: A1 B1 A2 B2 … — the second source's GoTo link (B p1 → B p3) lands on B p3 = out page 6.
  const b1 = o.links.filter((l) => l.page === 1);
  assert.deepEqual(b1.map((l) => l.to), [5]);
});

test('Insert PDF (mergePdfs): the inserted form works and its links are remapped (FUN-28)', async () => {
  const merged = await mergePdfs(FIXTURE, FIXTURE);
  const o = inspect(merged);
  assert.equal(o.pages, 8);
  assert.equal(o.acro_fields, 8);
  const inserted = o.links.filter((l) => l.page === 4);
  assert.deepEqual(inserted.map((l) => l.to), [6], 'inserted p1 → inserted p3 (out page 7)');
  assert.equal(o.toc.length, 10);
  assertDocLevel({ ...o, embfiles: o.embfiles.filter((x) => x === 'data.csv') });
  assert.deepEqual(o.embfiles.sort(), ['data (2).csv', 'data.csv']);
  const doc = await PDFDocument.load(merged);
  assert.equal(doc.getForm().getFields().length >= 8, true);
});

test('batch "Merge all into one" keeps forms, bookmarks, attachments, tags', async () => {
  const ctx = { signal: new AbortController().signal, onProgress: () => {}, name: 'merged' };
  const r = await runCombineStep([{ name: 'a.pdf', bytes: FIXTURE }, { name: 'b.pdf', bytes: FIXTURE }] as never, { id: 'merge', options: {} } as never, ctx as never);
  const o = inspect(r.outputs[0]!.bytes);
  assert.equal(o.pages, 8);
  assert.equal(o.acro_fields, 8);
  assert.equal(o.toc.length, 10);
  assert.equal(o.embfiles.length, 2);
  assert.ok(o.struct);
  assert.equal(o.lang, 'en-US');
});

test('N-up and booklet keep bookmarks (to the sheet), attachments, /Lang; report lost tags', async () => {
  const up = await nUp(FIXTURE, { perSheet: 2 });
  const o = inspect(up.bytes);
  assert.equal(o.pages, 2);
  assert.deepEqual(o.toc.map((t) => [t[1], t[2]]), [['Part A', 1], ['A.1', 1], ['A.2 named', 2], ['Part B', 2], ['B web', -1]]);
  assert.deepEqual(o.embfiles, ['data.csv']);
  assert.equal(o.lang, 'en-US');
  assert.equal(o.pdfa_claim, false);
  assert.ok(up.notes.some((x) => /tag/i.test(x)), 'lost tags are reported');
  const b = await booklet(FIXTURE, {});
  const ob = inspect(b.bytes);
  assert.equal(ob.toc.length, 5);
  assert.deepEqual(ob.embfiles, ['data.csv']);
});

test('stripConformance removes attribute + element pdfaid forms only', () => {
  const a = stripConformance('<rdf:Description pdfaid:part="2" pdfaid:conformance="B" dc:x="1"/>', false);
  assert.equal(a.xml, '<rdf:Description dc:x="1"/>');
  assert.ok(a.pdfa);
  const b = stripConformance('<x><pdfaid:part>1</pdfaid:part><pdfuaid:part>1</pdfuaid:part></x>', false);
  assert.equal(b.xml, '<x><pdfuaid:part>1</pdfuaid:part></x>');
  const c = stripConformance('<x><pdfuaid:part>1</pdfuaid:part></x>', true);
  assert.ok(c.pdfua && !c.pdfa);
});
