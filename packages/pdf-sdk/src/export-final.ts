// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * The last step before a document leaves the editor as a file (Download, Save,
 * Print, autosave recovery): things that live only in the editor's overlay are
 * written into — or kept out of — the PDF bytes the export plugin produced.
 *
 *  - Threaded comments (the Yjs overlay, comments.ts) are written as standard
 *    PDF comments: one `/Text` note per thread with a `/Popup`, each reply a
 *    `/Text` annotation pointing at it with `/IRT` (`/RT /R`), and a resolved
 *    thread gets a `/StateModel /Review /State /Completed` state annotation —
 *    ISO 32000-1 §12.5.6.4 / §12.5.6.10. Acrobat, Preview, Chrome and PyMuPDF
 *    all show them, so comments never silently vanish on save.
 *  - Pending Suggest-mode proposals (annotations still `state: 'suggested'`) are
 *    REMOVED by their `/NM` (EmbedPDF writes the annotation id there): a proposal
 *    nobody accepted must not ship as if it were part of the document.
 *
 * Pure (bytes in, bytes out) and lazy-loads pdf-lib, so it's unit-tested in Node
 * and stays out of the initial bundle.
 */
import type { CommentThread } from './comments';

export interface FinalizeOptions {
  /** Comment threads to write into the file as PDF comments. */
  threads?: CommentThread[];
  /** Annotation ids (`/NM`) to leave out — pending suggestions. */
  dropIds?: Iterable<string>;
}

export interface FinalizeResult {
  bytes: Uint8Array;
  /** Threads written as PDF comments. */
  threads: number;
  /** Annotations (+ their popups / replies) removed by id. */
  dropped: number;
}

function pdfDate(ms: number): string {
  const d = new Date(Number.isFinite(ms) && ms > 0 ? ms : Date.now());
  const p = (n: number) => String(n).padStart(2, '0');
  return `D:${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}Z`;
}

/** Write comment threads and drop pending suggestions. Returns the input bytes
 *  untouched when there is nothing to do (no needless rewrite). */
export async function finalizeForSave(input: Uint8Array, opts: FinalizeOptions): Promise<FinalizeResult> {
  const threads = (opts.threads ?? []).filter((t) => t.root && (t.root.body.trim() || t.replies.length));
  const drop = new Set(opts.dropIds ?? []);
  if (!threads.length && !drop.size) return { bytes: input, threads: 0, dropped: 0 };

  const { PDFDocument, PDFName, PDFArray, PDFDict, PDFRef, PDFString, PDFHexString } = await import('pdf-lib');
  const doc = await PDFDocument.load(input, { updateMetadata: false, ignoreEncryption: true });
  const ctx = doc.context;
  const pages = doc.getPages();

  // ── 1. Drop annotations by /NM (and anything that hangs off them). ─────────
  let dropped = 0;
  if (drop.size) {
    const textOf = (v: unknown): string | null =>
      v instanceof PDFString || v instanceof PDFHexString ? v.decodeText() : null;
    const removed = new Set<string>(); // ref tags
    for (const page of pages) {
      const annots = page.node.lookupMaybe(PDFName.of('Annots'), PDFArray);
      if (!annots) continue;
      for (let i = 0; i < annots.size(); i++) {
        const ref = annots.get(i);
        const dict = ctx.lookupMaybe(ref, PDFDict);
        const nm = dict ? textOf(dict.get(PDFName.of('NM'))) : null;
        if (nm && drop.has(nm) && ref instanceof PDFRef) removed.add(ref.tag);
      }
    }
    if (removed.size) {
      const hangsOff = (dict: { get: (k: ReturnType<typeof PDFName.of>) => unknown }) => {
        for (const key of ['Parent', 'IRT']) {
          const v = dict.get(PDFName.of(key));
          if (v instanceof PDFRef && removed.has(v.tag)) return true;
        }
        return false;
      };
      for (const page of pages) {
        const annots = page.node.lookupMaybe(PDFName.of('Annots'), PDFArray);
        if (!annots) continue;
        for (let i = annots.size() - 1; i >= 0; i--) {
          const ref = annots.get(i);
          const dict = ctx.lookupMaybe(ref, PDFDict);
          const gone = (ref instanceof PDFRef && removed.has(ref.tag)) || (dict && hangsOff(dict));
          if (!gone) continue;
          annots.remove(i);
          if (ref instanceof PDFRef) ctx.delete(ref);
        }
      }
      dropped = removed.size;
    }
  }

  // ── 2. Write comment threads as /Text + /Popup (+ /IRT replies). ──────────
  let written = 0;
  for (const t of threads) {
    const page = pages[t.page];
    if (!page) continue;
    const box = page.getCropBox();
    const ICON = 20;
    // Anchored threads sit at the top-left of their region (PDF user space,
    // bottom-left origin — the same space the comment anchor is stored in);
    // page-level ones at the page's top-left corner.
    let x = box.x + 12;
    let top = box.y + box.height - 12;
    if (t.rect) {
      x = Math.min(t.rect[0], t.rect[2]);
      top = Math.max(t.rect[1], t.rect[3]);
    }
    x = Math.min(Math.max(x, box.x), box.x + box.width - ICON);
    top = Math.min(Math.max(top, box.y + ICON), box.y + box.height);
    const rect = [x, top - ICON, x + ICON, top];
    const root = t.root;
    const rootRef = ctx.nextRef();
    const popupRef = ctx.nextRef();
    const pageRef = page.ref;
    const base = (c: { author: string; body: string; createdAt: number; id: string }) => ({
      Type: 'Annot',
      Subtype: 'Text',
      Rect: rect,
      Contents: PDFHexString.fromText(c.body),
      T: PDFHexString.fromText(c.author || 'Anonymous'),
      M: PDFString.of(pdfDate(c.createdAt)),
      CreationDate: PDFString.of(pdfDate(c.createdAt)),
      NM: PDFString.of(`cpdf-comment-${c.id}`),
      P: pageRef,
    });
    ctx.assign(rootRef, ctx.obj({ ...base(root), Name: 'Comment', F: 4, C: [1, 0.82, 0], Open: false, Popup: popupRef }));
    ctx.assign(
      popupRef,
      ctx.obj({
        Type: 'Annot',
        Subtype: 'Popup',
        Rect: [x + ICON, top - 120, Math.min(x + ICON + 220, box.x + box.width), top],
        Parent: rootRef,
        Open: false,
        F: 28,
        P: pageRef,
      }),
    );
    page.node.addAnnot(rootRef);
    page.node.addAnnot(popupRef);
    for (const r of t.replies) {
      const ref = ctx.register(ctx.obj({ ...base(r), Name: 'Comment', F: 28, IRT: rootRef, RT: 'R' }));
      page.node.addAnnot(ref);
    }
    if (t.resolved) {
      const ref = ctx.register(
        ctx.obj({
          ...base({ author: root.author, body: 'Completed', createdAt: root.createdAt, id: `${root.id}-state` }),
          F: 30,
          IRT: rootRef,
          StateModel: PDFString.of('Review'),
          State: PDFString.of('Completed'),
        }),
      );
      page.node.addAnnot(ref);
    }
    written += 1;
  }

  const out = await doc.save({ useObjectStreams: false });
  return { bytes: out, threads: written, dropped };
}
