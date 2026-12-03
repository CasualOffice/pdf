// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0
//
// Unit tests for the bookmarks engine (packages/pdf-sdk/src/tools/outline.ts:
// tree edits + the pdf-lib /Outlines writer/reader) and the link-target helpers
// (packages/pdf-sdk/src/tools/links.ts). Deterministic, no browser.
//
//   node --experimental-transform-types --test tools/render-parity/verify-outline.test.ts
//
import test from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument, PDFName, PDFDict, PDFRef, PDFNumber } from 'pdf-lib';
import {
  type OutlineItem,
  findPath, insertAfter, insertAt, removeItem, renameItem, moveSibling, indentItem, outdentItem, moveItem,
  setDest, setOpen, visibleRows, countItems, fromEngineBookmarks, writeOutline, readOutline,
} from '../../packages/pdf-sdk/src/tools/outline.ts';
import {
  normalizeWebUrl, normalizeEmail, buildLinkTarget, specFromTarget, describeTarget, isSafeUri, uriLabel,
} from '../../packages/pdf-sdk/src/tools/links.ts';

const mk = (id: string, children: OutlineItem[] = [], page = 0): OutlineItem => ({ id, title: id.toUpperCase(), dest: { pageIndex: page }, children });
const ids = (items: OutlineItem[]): unknown => items.map((i) => (i.children.length ? [i.id, ids(i.children)] : i.id));
const tree = () => [mk('a', [mk('a1'), mk('a2')]), mk('b'), mk('c', [mk('c1')])];

async function pdf(pages = 4): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i++) doc.addPage([612, 792]).drawText(`Page ${i + 1}`, { x: 50, y: 700 });
  return doc.save();
}
const latin1 = (b: Uint8Array) => Buffer.from(b).toString('latin1');

// ── Tree edits ─────────────────────────────────────────────────────────────
test('findPath / insert / remove / rename', () => {
  const t = tree();
  assert.deepEqual(findPath(t, 'a2'), [0, 1]);
  assert.deepEqual(findPath(t, 'nope'), null);
  assert.deepEqual(ids(insertAfter(t, 'a1', mk('x'))), [['a', ['a1', 'x', 'a2']], 'b', ['c', ['c1']]]);
  assert.deepEqual(ids(insertAfter(t, null, mk('x'))), [['a', ['a1', 'a2']], 'b', ['c', ['c1']], 'x']);
  assert.deepEqual(ids(insertAt(t, [2], mk('x'), 0)), [['a', ['a1', 'a2']], 'b', ['c', ['x', 'c1']]]);
  assert.deepEqual(ids(removeItem(t, 'a')), ['b', ['c', ['c1']]]);
  assert.equal(countItems(t), 6);
  const r = renameItem(t, 'a2', '  Results   and  discussion ');
  assert.equal(r[0].children[1].title, 'Results and discussion');
  assert.equal(renameItem(t, 'a2', '   '), t, 'blank titles are refused');
  assert.equal(t[0].children[1].title, 'A2', 'edits are immutable');
});

test('move up/down, indent, outdent', () => {
  const t = tree();
  assert.deepEqual(ids(moveSibling(t, 'b', -1)), ['b', ['a', ['a1', 'a2']], ['c', ['c1']]]);
  assert.deepEqual(ids(moveSibling(t, 'a', -1)), ids(t), 'no-op at the top');
  assert.deepEqual(ids(moveSibling(t, 'a1', 1)), [['a', ['a2', 'a1']], 'b', ['c', ['c1']]]);
  assert.deepEqual(ids(indentItem(t, 'b')), [['a', ['a1', 'a2', 'b']], ['c', ['c1']]], 'indent → last child of previous sibling');
  assert.deepEqual(ids(indentItem(t, 'a')), ids(t), 'first item cannot indent');
  assert.deepEqual(ids(outdentItem(t, 'a1')), [['a', ['a2']], 'a1', 'b', ['c', ['c1']]], 'outdent → right after the parent');
  assert.deepEqual(ids(outdentItem(t, 'b')), ids(t), 'top level cannot outdent');
});

test('drag-and-drop moveItem (before / after / inside, no cycles)', () => {
  const t = tree();
  assert.deepEqual(ids(moveItem(t, 'c1', 'a', 'before')), ['c1', ['a', ['a1', 'a2']], 'b', 'c']);
  assert.deepEqual(ids(moveItem(t, 'b', 'a1', 'after')), [['a', ['a1', 'b', 'a2']], ['c', ['c1']]]);
  assert.deepEqual(ids(moveItem(t, 'b', 'c', 'inside')), [['a', ['a1', 'a2']], ['c', ['c1', 'b']]]);
  assert.equal(moveItem(t, 'a', 'a2', 'inside'), t, 'cannot drop into own descendant');
  assert.equal(moveItem(t, 'a', 'a', 'after'), t, 'cannot drop onto itself');
});

test('visibleRows hides children of collapsed items', () => {
  const t = tree();
  assert.deepEqual(visibleRows(t, new Set()).map((r) => `${r.depth}:${r.item.id}`), ['0:a', '1:a1', '1:a2', '0:b', '0:c', '1:c1']);
  assert.deepEqual(visibleRows(t, new Set(['a'])).map((r) => r.item.id), ['a', 'b', 'c', 'c1']);
});

test('fromEngineBookmarks maps destinations, GoTo actions and URIs', () => {
  let n = 0;
  const out = fromEngineBookmarks([
    { title: 'One', target: { type: 'destination', destination: { pageIndex: 2, zoom: { mode: 1, params: { x: 10, y: 700, zoom: 0 } } } } },
    { title: 'Two', target: { type: 'action', action: { type: 1, destination: { pageIndex: 1, zoom: { mode: 3 }, view: [500] } } }, children: [{ title: 'Kid' }] },
    { title: 'Web', target: { type: 'action', action: { type: 3, uri: 'https://example.com/' } } },
  ], () => `id${n++}`);
  assert.deepEqual(out[0].dest, { pageIndex: 2, fit: 'xyz', left: 10, top: 700, zoom: null });
  assert.deepEqual(out[1].dest, { pageIndex: 1, fit: 'width', top: 500 });
  assert.equal(out[1].children[0].title, 'Kid');
  assert.equal(out[2].uri, 'https://example.com/');
  assert.equal(new Set([out[0].id, out[1].id, out[1].children[0].id, out[2].id]).size, 4, 'unique ids');
});

// ── pdf-lib writer / reader ────────────────────────────────────────────────
test('writeOutline builds a spec-correct /Outlines tree and reads back', async () => {
  const items: OutlineItem[] = [
    { id: '1', title: 'Chapter 1', dest: { pageIndex: 0, fit: 'page' }, children: [
      { id: '1.1', title: 'Section 1.1', dest: { pageIndex: 1, fit: 'xyz', fromTop: 100 }, children: [
        { id: '1.1.1', title: 'Détails — “quoted” ✓', dest: { pageIndex: 2, fit: 'width' }, children: [] },
      ] },
    ] },
    { id: '2', title: 'Appendix', dest: { pageIndex: 3 }, open: false, children: [{ id: '2.1', title: 'Hidden', dest: { pageIndex: 3 }, children: [] }] },
    { id: '3', title: 'Website', uri: 'https://example.com/', children: [] },
  ];
  const out = await writeOutline(await pdf(), items);
  const back = await readOutline(out);
  assert.deepEqual(back.map((b) => [b.title, b.pageIndex, b.fit]), [['Chapter 1', 0, 'page'], ['Appendix', 3, 'xyz'], ['Website', undefined, undefined]]);
  assert.equal(back[2].uri, 'https://example.com/');
  assert.equal(back[0].children[0].title, 'Section 1.1');
  assert.equal(back[0].children[0].pageIndex, 1);
  assert.equal(back[0].children[0].children[0].title, 'Détails — “quoted” ✓', 'Unicode titles survive');
  assert.equal(back[0].children[0].children[0].fit, 'width');
  // /Count: open items count visible descendants; closed ones are negative.
  assert.equal(back[0].count, 2);
  assert.equal(back[1].count, -1);

  // Structural links: /Parent, /Prev, /Next, /First, /Last, root /Count.
  const doc = await PDFDocument.load(out);
  const ctx = doc.context;
  const rootRef = doc.catalog.get(PDFName.of('Outlines')) as PDFRef;
  const root = ctx.lookup(rootRef, PDFDict);
  assert.equal((root.get(PDFName.of('Count')) as PDFNumber).asNumber(), 5, 'root count = visible items (Hidden is collapsed)');
  const first = root.get(PDFName.of('First')) as PDFRef;
  const last = root.get(PDFName.of('Last')) as PDFRef;
  const f = ctx.lookup(first, PDFDict);
  const l = ctx.lookup(last, PDFDict);
  assert.equal((f.get(PDFName.of('Parent')) as PDFRef).toString(), rootRef.toString());
  assert.equal(f.get(PDFName.of('Prev')), undefined);
  const mid = ctx.lookup(f.get(PDFName.of('Next')) as PDFRef, PDFDict);
  assert.equal((mid.get(PDFName.of('Prev')) as PDFRef).toString(), first.toString());
  assert.equal((mid.get(PDFName.of('Next')) as PDFRef).toString(), last.toString());
  assert.equal(l.get(PDFName.of('Next')), undefined);
  // XYZ fromTop → top = 792 - 100.
  const sec = ctx.lookup(f.get(PDFName.of('First')) as PDFRef, PDFDict);
  assert.match(sec.get(PDFName.of('Dest'))!.toString(), /\/XYZ null 692 null/);
});

test('rewriting replaces the old tree; removed titles leave the bytes; empty removes /Outlines', async () => {
  const base = await pdf(2);
  const once = await writeOutline(base, [mk('secret-title', [], 0), mk('keep', [], 1)]);
  assert.ok((await readOutline(once)).some((b) => b.title === 'SECRET-TITLE'));
  const twice = await writeOutline(once, [{ ...mk('keep', [], 1) }]);
  const back = await readOutline(twice);
  assert.deepEqual(back.map((b) => b.title), ['KEEP']);
  // Titles are written as UTF-16 hex strings; the old one must not survive in any form.
  const hex = (s: string) => ('FEFF' + [...s].map((c) => c.charCodeAt(0).toString(16).padStart(4, '0')).join('')).toUpperCase();
  // Objects may sit in compressed object streams, so look at every parsed object.
  const holds = async (b: Uint8Array) => (await PDFDocument.load(b)).context.enumerateIndirectObjects().some(([, o]) => o.toString().toUpperCase().includes(hex('SECRET-TITLE')));
  assert.ok(await holds(once), 'control: the title is in the first file');
  assert.ok(!(await holds(twice)), 'deleted bookmark title is gone from the file');
  const none = await writeOutline(twice, []);
  const d = await PDFDocument.load(none);
  assert.equal(d.catalog.get(PDFName.of('Outlines')), undefined);
  assert.deepEqual(await readOutline(none), []);
});

test('setDest / setOpen round-trip through the writer', async () => {
  let t: OutlineItem[] = [mk('a', [mk('a1')])];
  t = setDest(t, 'a1', { pageIndex: 2, fit: 'page' });
  t = setOpen(t, 'a', false);
  const back = await readOutline(await writeOutline(await pdf(3), t));
  assert.equal(back[0].children[0].pageIndex, 2);
  assert.equal(back[0].count, -1);
});

// ── Link targets ───────────────────────────────────────────────────────────
test('normalizeWebUrl: https default, validation, unsafe schemes refused', () => {
  assert.deepEqual(normalizeWebUrl('example.com'), { ok: true, value: 'https://example.com/' });
  assert.deepEqual(normalizeWebUrl(' http://a.example.org/x?y=1 '), { ok: true, value: 'http://a.example.org/x?y=1' });
  assert.deepEqual(normalizeWebUrl('localhost:3000/a'), { ok: true, value: 'https://localhost:3000/a' });
  assert.equal(normalizeWebUrl('').ok, false);
  assert.equal(normalizeWebUrl('not a url').ok, false);
  assert.equal(normalizeWebUrl('javascript:alert(1)').ok, false);
  assert.equal(normalizeWebUrl('file:///etc/passwd').ok, false);
  assert.equal(normalizeWebUrl('intranet').ok, false);
});

test('buildLinkTarget / specFromTarget / describeTarget round-trip', () => {
  const web = buildLinkTarget({ kind: 'web', url: 'example.com/docs' }, 5);
  assert.ok(web.ok);
  assert.deepEqual(web.ok && web.value, { type: 'action', action: { type: 3, uri: 'https://example.com/docs' } });
  assert.deepEqual(specFromTarget(web.ok ? web.value : undefined), { kind: 'web', url: 'https://example.com/docs' });

  const page = buildLinkTarget({ kind: 'page', page: 3, fit: 'width' }, 5, () => 700);
  assert.ok(page.ok);
  assert.deepEqual(page.ok && page.value, { type: 'action', action: { type: 1, destination: { pageIndex: 2, zoom: { mode: 3 }, view: [700] } } });
  assert.deepEqual(specFromTarget(page.ok ? page.value : undefined), { kind: 'page', page: 3, fit: 'width' });
  assert.equal(describeTarget(page.ok ? page.value : undefined), 'Go to page 3');
  assert.equal(buildLinkTarget({ kind: 'page', page: 9 }, 5).ok, false);
  assert.equal(buildLinkTarget({ kind: 'page', page: 0 }, 5).ok, false);

  const mail = buildLinkTarget({ kind: 'email', email: 'ana@example.com', subject: 'Hi & bye' }, 5);
  assert.ok(mail.ok);
  assert.equal(mail.ok && mail.value.type === 'action' && mail.value.action.uri, 'mailto:ana@example.com?subject=Hi%20%26%20bye');
  assert.deepEqual(specFromTarget(mail.ok ? mail.value : undefined), { kind: 'email', email: 'ana@example.com', subject: 'Hi & bye' });
  assert.equal(describeTarget(mail.ok ? mail.value : undefined), 'Email ana@example.com');
  assert.equal(normalizeEmail('nope').ok, false);
  assert.equal(describeTarget(undefined), 'No destination set');
});

test('isSafeUri / uriLabel', () => {
  assert.ok(isSafeUri('https://example.com'));
  assert.ok(isSafeUri('mailto:a@b.co'));
  assert.ok(!isSafeUri('javascript:alert(1)'));
  assert.ok(!isSafeUri('file:///c:/x.exe'));
  assert.ok(!isSafeUri('garbage'));
  assert.equal(uriLabel('https://example.com/a/b?c'), 'example.com/a/b');
  assert.equal(uriLabel('mailto:a@b.co'), 'a@b.co');
});
