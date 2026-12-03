// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0
//
// Unit tests for the data-loss / robustness fixes (audit BUG-3/9/11/13/14/15,
// SEC-5/7): the pure pieces behind them, no browser.
//
//   node --experimental-transform-types --test tools/render-parity/verify-data-safety.test.ts
//
import test from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument, PDFName, PDFArray, PDFDict, PDFString, PDFHexString, PDFRef } from 'pdf-lib';
import { specFromTarget, describeTarget, uriLabel, safeDecode } from '../../packages/pdf-sdk/src/tools/links.ts';
import { finalizeForSave } from '../../packages/pdf-sdk/src/export-final.ts';
import type { CommentThread } from '../../packages/pdf-sdk/src/comments.ts';
import { pickRecovery, keysToPrune, fileDocKey, snapshotKey, type RecoverySnapshot } from '../../apps/web/src/recovery.ts';
import { serialQueue } from '../../apps/web/src/versions.ts';
import { reResolveRun } from '../../packages/pdf-sdk/src/textedit-queue.ts';
import { decideCollabServer } from '../../apps/web/src/collab-allow.ts';
import { createCasualPdfDoc } from '../../packages/pdf-sdk/src/model.ts';
import { bindAnnotations, mergeOnJoin, Y, type AnnotationBridge, type BridgeEvent, type RawAnnotation } from '../../packages/pdf-sdk/src/collab-binding.ts';
import { PdfOpsBridge } from '../../packages/pdf-sdk/src/ai/bridge.ts';

// ── BUG-15: a malformed link never throws ───────────────────────────────────
test('BUG-15: malformed mailto / percent-escapes in a PDF link never throw', () => {
  const bad = { type: 'action', action: { type: 3, uri: 'mailto:%E0%A4%A?subject=%zz' } } as never;
  assert.doesNotThrow(() => specFromTarget(bad));
  assert.equal(specFromTarget(bad).kind, 'email');
  assert.equal(specFromTarget(bad).email, '%E0%A4%A', 'shown as written');
  assert.doesNotThrow(() => describeTarget(bad));
  assert.match(describeTarget(bad), /^Email /);
  assert.doesNotThrow(() => uriLabel('mailto:%E0%A4%A'));
  assert.equal(safeDecode('a%20b'), 'a b');
  assert.equal(safeDecode('%E0%A4%A'), '%E0%A4%A');
});

// ── BUG-3 / BUG-14: comments into the PDF, pending suggestions out ──────────
async function annotatedPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  const ctx = doc.context;
  const mk = (nm: string) => {
    const ref = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Highlight', Rect: [10, 10, 100, 30], NM: PDFString.of(nm) }));
    const popup = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Popup', Rect: [100, 10, 200, 60], Parent: ref }));
    page.node.addAnnot(ref);
    page.node.addAnnot(popup);
  };
  mk('keep-1');
  mk('sugg-1');
  return doc.save();
}
const annots = async (bytes: Uint8Array, page = 0) => {
  const doc = await PDFDocument.load(bytes);
  const arr = doc.getPages()[page].node.lookupMaybe(PDFName.of('Annots'), PDFArray);
  const out: PDFDict[] = [];
  for (let i = 0; i < (arr?.size() ?? 0); i++) out.push(doc.context.lookup(arr!.get(i), PDFDict));
  return { doc, list: out };
};
const str = (d: PDFDict, k: string) => {
  const v = d.get(PDFName.of(k));
  return v instanceof PDFString || v instanceof PDFHexString ? v.decodeText() : v?.toString();
};

test('BUG-14: pending suggestions are left out of the saved file (with their popups)', async () => {
  const res = await finalizeForSave(await annotatedPdf(), { dropIds: ['sugg-1'] });
  assert.equal(res.dropped, 1);
  const { list } = await annots(res.bytes);
  const nms = list.map((d) => str(d, 'NM')).filter(Boolean);
  assert.deepEqual(nms, ['keep-1'], 'only the accepted annotation remains');
  assert.equal(list.length, 2, 'the suggestion AND its popup are gone; the kept one keeps its popup');
});

test('BUG-3: comment threads are written as /Text + /Popup with /IRT replies and a resolved state', async () => {
  const thread: CommentThread = {
    root: { id: 't1', threadId: 't1', page: 0, rect: [72, 600, 200, 620], author: 'Ada', body: 'Check this total', createdAt: Date.UTC(2026, 0, 2), resolved: true, mentions: [] },
    replies: [{ id: 'r1', threadId: 't1', page: 0, rect: null, author: 'Bob', body: 'Fixed — thanks', createdAt: Date.UTC(2026, 0, 3), resolved: false, mentions: [] }],
    resolved: true,
    page: 0,
    rect: [72, 600, 200, 620],
  };
  const pageLevel: CommentThread = {
    root: { id: 't2', threadId: 't2', page: 0, rect: null, author: 'Ada', body: 'Whole-page note', createdAt: 1, resolved: false, mentions: [] },
    replies: [], resolved: false, page: 0, rect: null,
  };
  const res = await finalizeForSave(await annotatedPdf(), { threads: [thread, pageLevel] });
  assert.equal(res.threads, 2);
  const { doc, list } = await annots(res.bytes);
  const texts = list.filter((d) => d.get(PDFName.of('Subtype'))?.toString() === '/Text');
  const root = texts.find((d) => str(d, 'Contents') === 'Check this total')!;
  assert.ok(root, 'the thread root is a /Text note');
  assert.equal(str(root, 'T'), 'Ada');
  const popupRef = root.get(PDFName.of('Popup'));
  assert.ok(popupRef instanceof PDFRef, 'root has a /Popup');
  assert.equal(doc.context.lookup(popupRef, PDFDict).get(PDFName.of('Subtype'))?.toString(), '/Popup');
  const reply = texts.find((d) => str(d, 'Contents') === 'Fixed — thanks')!;
  assert.ok(reply, 'the reply is a /Text annotation');
  assert.equal(str(reply, 'T'), 'Bob');
  const irt = reply.get(PDFName.of('IRT'));
  assert.ok(irt instanceof PDFRef && doc.context.lookup(irt, PDFDict) === root, 'reply → /IRT root');
  assert.equal(reply.get(PDFName.of('RT'))?.toString(), '/R');
  const state = texts.find((d) => str(d, 'State') === 'Completed');
  assert.ok(state, 'a resolved thread carries a Completed review state');
  const rect = root.get(PDFName.of('Rect')) as PDFArray;
  assert.deepEqual(rect.asArray().map((n) => Number(n.toString())), [72, 600, 92, 620], 'icon at the anchor’s top-left');
  assert.ok(texts.find((d) => str(d, 'Contents') === 'Whole-page note'), 'page-level thread written too');
  // Existing annotations survive.
  assert.ok(list.some((d) => str(d, 'NM') === 'sugg-1') && list.some((d) => str(d, 'NM') === 'keep-1'));
});

test('finalizeForSave leaves the bytes untouched when there is nothing to do', async () => {
  const bytes = await annotatedPdf();
  const res = await finalizeForSave(bytes, { threads: [], dropIds: [] });
  assert.equal(res.bytes, bytes);
});

// ── BUG-13: recovery per tab + per document ──────────────────────────────────
const snap = (tabId: string | undefined, docKey: string, savedAt: number): RecoverySnapshot => ({
  title: docKey, bytes: new ArrayBuffer(4), savedAt, tabId, docKey, key: tabId ? snapshotKey(tabId, docKey) : 'latest',
});

test('BUG-13: another OPEN tab’s snapshot is never offered; own tab first; else newest closed tab', () => {
  const list = [snap('A', 'file:a.pdf:1:1', 100), snap('B', 'file:b.pdf:2:2', 300), snap('C', 'file:c.pdf:3:3', 200)];
  // Tab A reloads while B is still open: A gets its own, never B's newer one.
  assert.equal(pickRecovery(list, { tabId: 'A', liveTabIds: new Set(['B']) })?.tabId, 'A');
  // A new tab D with B open: B is live work → skip; C's tab closed → offer C.
  assert.equal(pickRecovery(list, { tabId: 'D', liveTabIds: new Set(['B']) })?.tabId, 'C');
  // Nothing live: the newest.
  assert.equal(pickRecovery(list, { tabId: 'D', liveTabIds: new Set() })?.tabId, 'B');
  // A legacy single-slot snapshot (no tab) is still offered.
  assert.equal(pickRecovery([snap(undefined, 'x', 5)], { tabId: 'D', liveTabIds: new Set(['B']) })?.key, 'latest');
  assert.equal(pickRecovery([], { tabId: 'D', liveTabIds: new Set() }), null);
});

test('BUG-13: snapshots are keyed per tab per document, and bounded', () => {
  assert.notEqual(snapshotKey('A', fileDocKey({ name: 'a.pdf', size: 1, lastModified: 1 })), snapshotKey('B', fileDocKey({ name: 'a.pdf', size: 1, lastModified: 1 })));
  assert.notEqual(fileDocKey({ name: 'a.pdf', size: 1, lastModified: 1 }), fileDocKey({ name: 'a.pdf', size: 2, lastModified: 1 }));
  const many = Array.from({ length: 9 }, (_, i) => snap(`T${i}`, 'd', i));
  assert.deepEqual(keysToPrune(many, 6), ['T2|d', 'T1|d', 'T0|d']);
});

// ── BUG-9: version steps never interleave ────────────────────────────────────
test('BUG-9: serialQueue runs async version steps one at a time, in order', async () => {
  const q = serialQueue();
  const stack = ['v1', 'v2', 'v3'];
  const popped: string[] = [];
  const step = () => q(async () => {
    await new Promise((r) => setTimeout(r, 5)); // the async bake before the pop
    popped.push(stack.pop()!);
  });
  await Promise.all([step(), step()]);
  assert.deepEqual(popped, ['v3', 'v2'], 'two quick undos pop two different versions');
  // A failing step doesn't wedge the queue.
  await q(async () => { throw new Error('x'); }).catch(() => {});
  assert.equal(await q(async () => 7), 7);
});

// ── BUG-11: a queued text commit is re-found in the new bytes ────────────────
test('BUG-11: reResolveRun finds the queued run by text + position, or reports it gone', () => {
  const run = { index: 4, text: 'Total: 10', left: 100, bottom: 500, right: 160, top: 512 };
  const after = [
    { index: 2, text: 'Total: 10', left: 100.5, bottom: 500, right: 160.5, top: 512 },
    { index: 3, text: 'Total: 10', left: 300, bottom: 500, right: 360, top: 512 },
    { index: 9, text: 'Name', left: 100, bottom: 520, right: 140, top: 532 },
  ];
  assert.equal(reResolveRun(after, run)?.index, 2, 'the same run, new object index');
  assert.equal(reResolveRun(after.slice(1), run), null, 'moved / changed → not applied blindly');
});

// ── SEC-5: which co-editing server a link may join ───────────────────────────
test('SEC-5: ?collab= connects silently only to the configured / allowed / loopback server', () => {
  assert.deepEqual(decideCollabServer(null, undefined), { kind: 'none' });
  assert.deepEqual(decideCollabServer(null, 'wss://collab.example.org'), { kind: 'allow', url: 'wss://collab.example.org/yjs' });
  assert.equal(decideCollabServer('wss://collab.example.org/yjs', 'wss://collab.example.org').kind, 'allow');
  assert.equal(decideCollabServer('ws://127.0.0.1:4321', undefined).kind, 'allow', 'loopback = the user’s own machine');
  assert.equal(decideCollabServer('wss://other.example.net', 'wss://collab.example.org', 'wss://other.example.net').kind, 'allow');
  const evil = decideCollabServer('wss://evil.example.com/x', 'wss://collab.example.org');
  assert.equal(evil.kind, 'confirm');
  assert.equal((evil as { host: string }).host, 'evil.example.com');
  assert.equal(decideCollabServer('javascript:alert(1)', undefined).kind, 'reject');
  assert.equal(decideCollabServer('https://x.example', undefined).kind, 'reject');
});

// ── SEC-5: joining a non-empty room merges, never deletes the file's own ─────
class FakeBridge implements AnnotationBridge {
  store = new Map<string, { pageIndex: number; annotation: RawAnnotation }>();
  private listeners: ((ev: BridgeEvent) => void)[] = [];
  onAnnotationEvent(cb: (ev: BridgeEvent) => void) { this.listeners.push(cb); return () => { this.listeners = this.listeners.filter((l) => l !== cb); }; }
  listAnnotations() { return [...this.store.values()]; }
  createAnnotation(pageIndex: number, annotation: RawAnnotation) { this.store.set(annotation.id, { pageIndex, annotation }); this.emit({ type: 'create', committed: true, pageIndex, annotation }); }
  updateAnnotation(pageIndex: number, id: string, annotation: RawAnnotation) { this.store.set(id, { pageIndex, annotation }); this.emit({ type: 'update', committed: true, pageIndex, annotation }); }
  deleteAnnotation(pageIndex: number, id: string) { this.store.delete(id); this.emit({ type: 'delete', committed: true, pageIndex, annotation: { id } }); }
  private emit(ev: BridgeEvent) { for (const l of [...this.listeners]) l(ev); }
}
const anno = (id: string): RawAnnotation => ({ id, type: 'highlight', rect: { origin: { x: 1, y: 2 }, size: { width: 3, height: 4 } } });

function roomWith(ids: string[]) {
  const room = createCasualPdfDoc('r', new Y.Doc());
  const peer = new FakeBridge();
  const off = bindAnnotations(peer, room, { author: 'peer' });
  for (const id of ids) { peer.store.set(id, { pageIndex: 0, annotation: anno(id) }); peer['emit']({ type: 'create', committed: true, pageIndex: 0, annotation: anno(id) }); }
  return { room, peer, off };
}

test('SEC-5: joining a room that has content keeps the opened file’s annotations and adds them to the room', () => {
  const { room, peer } = roomWith(['room-1']);
  const me = createCasualPdfDoc('r', new Y.Doc());
  const mine = new FakeBridge();
  mine.store.set('file-1', { pageIndex: 0, annotation: anno('file-1') });
  const join = mergeOnJoin(mine, me, 'me');
  bindAnnotations(mine, me, { author: 'me', protectIds: join.protectIds, onLoaded: join.onLoaded });
  // The provider's initial sync applies the room's state (remote origin)…
  Y.applyUpdate(me.doc, Y.encodeStateAsUpdate(room.doc), 'remote');
  assert.ok(mine.store.has('file-1'), 'the file’s own annotation was NOT deleted by the reconcile');
  assert.ok(mine.store.has('room-1'), 'the room’s annotation arrived');
  // …then "synced": the file's annotation is published into the room.
  join.onSynced();
  Y.applyUpdate(room.doc, Y.encodeStateAsUpdate(me.doc), 'remote');
  assert.ok(peer.store.has('file-1'), 'the peer now has the file’s annotation (merge)');
  assert.equal(me.annotations.toArray().filter((m) => m.get('id') === 'file-1').length, 1);
  // Joining again with the same file doesn't duplicate it.
  join.onSynced();
  assert.equal(me.annotations.length, 2);
});

test('SEC-5 (before the fix): an unprotected join wiped the file’s annotations', () => {
  const { room } = roomWith(['room-1']);
  const me = createCasualPdfDoc('r', new Y.Doc());
  const mine = new FakeBridge();
  mine.store.set('file-1', { pageIndex: 0, annotation: anno('file-1') });
  bindAnnotations(mine, me, { author: 'me' });
  Y.applyUpdate(me.doc, Y.encodeStateAsUpdate(room.doc), 'remote');
  assert.ok(!mine.store.has('file-1'), 'documents the old data-loss path the merge now prevents');
});

// ── SEC-7: AI form fill must be approved, and is refused in View ─────────────
test('SEC-7: fill_form reports a refusal or a user decline as a failed tool call', async () => {
  const mk = (res: object) => new PdfOpsBridge(() => ({ fillForm: async () => res, pageCount: () => 1 }) as never);
  const refused = await mk({ filled: [], skipped: ['a'], refused: 'The document is open in View mode.' }).callTool('fill_form', { fields: [{ name: 'a', value: 'x' }] });
  assert.equal(refused.ok, false);
  assert.equal((refused as { code: string }).code, 'NOT_ALLOWED');
  const declined = await mk({ filled: [], skipped: ['a'], declined: true }).callTool('fill_form', { fields: [{ name: 'a', value: 'x' }] });
  assert.equal((declined as { code: string }).code, 'DECLINED');
  const ok = await mk({ filled: ['a'], skipped: [] }).callTool('fill_form', { fields: [{ name: 'a', value: 'x' }] });
  assert.deepEqual(ok, { ok: true, data: { filled: ['a'], skipped: [] } });
});
