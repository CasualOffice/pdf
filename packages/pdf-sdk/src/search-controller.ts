// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * Fast, streaming full-text search over one open document.
 *
 * Replaces driving the EmbedPDF search plugin from the find bar. The plugin
 * dispatches one store action PER PAGE of results and re-emits its whole state
 * through a deep, order-insensitive equality check (`arePropsEqual` →
 * `arraysEqualUnordered`, O(n²) in the hit count) — on a 500-page document with
 * ~6k hits that is a multi-second main-thread freeze, and every mounted page's
 * SearchLayer re-filters the full hit list on each of those 500 dispatches.
 *
 * Here the same PDFium search (`engine.searchAllPages`, which runs in the
 * engine worker and streams per-page progress) feeds a small controller:
 *  - hits are kept per page (O(1) page lookup for the highlight layers);
 *  - listeners are notified at most once per animation frame, and a page's
 *    highlight snapshot only changes identity when THAT page changes, so a
 *    mounted page re-renders only when its own hits / active hit change;
 *  - a new query cancels the running one (task abort);
 *  - completed queries are cached (LRU), and a query that extends a completed
 *    one ("par" → "parity") only searches the pages that matched before;
 *  - a lazily-built per-document text index (page text via `extractText`, one
 *    page per call, built in the background at idle once the find bar has been
 *    used) prunes pages that cannot contain the query, so a rare word in a
 *    500-page document searches a handful of pages instead of all of them.
 *
 * Everything stays PDFium-exact: pruning only ever skips pages whose text
 * provably can't contain a match (a whitespace/hyphen/case-insensitive SUPERSET
 * test), and every reported hit + rect still comes from PDFium itself.
 */

export interface SearchRect {
  origin: { x: number; y: number };
  size: { width: number; height: number };
}
export interface SearchHit {
  pageIndex: number;
  charIndex: number;
  charCount: number;
  rects: SearchRect[];
  context?: unknown;
}
export interface SearchDocLike {
  id: string;
  pages: { index: number }[];
}
// Minimal shape of an EmbedPDF PdfTask.
export interface SearchTaskLike<T, P = unknown> {
  wait(ok: (v: T) => void, err: (e: unknown) => void): void;
  onProgress?(cb: (p: P) => void): void;
  abort?(reason?: unknown): void;
}
export interface SearchEngineLike {
  searchAllPages(
    doc: SearchDocLike,
    keyword: string,
    options?: { flags?: number[] },
  ): SearchTaskLike<{ results: SearchHit[]; total: number }, { page: number; results: SearchHit[] }>;
  extractText?(doc: SearchDocLike, pageIndexes: number[]): SearchTaskLike<string>;
}

export type SearchStatus = 'idle' | 'searching' | 'done' | 'error';
export interface SearchSnapshot {
  query: string;
  status: SearchStatus;
  /** Hits found so far (final once status = done). */
  total: number;
  /** 0-based index of the active hit in document order, -1 = none. */
  active: number;
  /** Pages searched so far / pages this query has to search. */
  pagesDone: number;
  pagesTotal: number;
}
export interface PageHighlights {
  hits: SearchHit[];
  /** Index (within `hits`) of the active hit on this page, -1 = not on this page. */
  activeOnPage: number;
}

const EMPTY_PAGE: PageHighlights = Object.freeze({ hits: [], activeOnPage: -1 }) as PageHighlights;
const IDLE: SearchSnapshot = Object.freeze({ query: '', status: 'idle', total: 0, active: -1, pagesDone: 0, pagesTotal: 0 }) as SearchSnapshot;

/** Strip what PDFium's matcher may treat as insignificant, then case-fold. */
export function normalizeForIndex(s: string): string {
  return s.replace(/[\s\u00ad\u2010-\u2015-]+/g, '').toLowerCase();
}
/** True when `pageText` cannot possibly contain a PDFium match of `query`. */
export function pageCannotMatch(normalizedPageText: string, hasLigatures: boolean, query: string): boolean {
  const nq = normalizeForIndex(query);
  // Only prune for plain-ASCII queries (unambiguous case folding) and never on
  // pages with presentation-form ligatures (PDFium may match "fi" in "ﬁ").
  if (!nq || !/^[\x20-\x7e]+$/.test(nq)) return false;
  if (hasLigatures) return false;
  return !normalizedPageText.includes(nq);
}

const LIGATURES = /[\ufb00-\ufb06]/;
type Listener = () => void;
const raf: (cb: () => void) => unknown =
  typeof requestAnimationFrame === 'function' ? (cb) => requestAnimationFrame(cb) : (cb) => setTimeout(cb, 16);

export class SearchController {
  private engine: SearchEngineLike;
  private getDoc: () => SearchDocLike | null | undefined;
  private listeners = new Set<Listener>();
  private activeListeners = new Set<(hit: SearchHit) => void>();

  // Current query state.
  private query = '';
  private flags: number[] = [];
  private status: SearchStatus = 'idle';
  private byPage = new Map<number, SearchHit[]>();
  private flat: SearchHit[] | null = [];
  private activeKey: string | null = null;
  private pagesDone = 0;
  private pagesTotal = 0;
  private task: SearchTaskLike<{ results: SearchHit[]; total: number }, { page: number; results: SearchHit[] }> | null = null;
  private gen = 0;

  // Snapshots (identity-stable until something changes).
  private snap: SearchSnapshot = IDLE;
  private pageSnaps = new Map<number, PageHighlights>();
  private dirtyPages = new Set<number>();
  private notifyQueued = false;

  // Completed-query cache (per flags) + text index.
  private cache = new Map<string, Map<number, SearchHit[]>>();
  private static CACHE_MAX = 12;
  private lastDone: { query: string; flags: string; pages: number[] } | null = null;
  private index = new Map<number, { norm: string; lig: boolean }>();
  private indexing = false;
  private indexWanted = false;
  private indexChars = 0;
  private disposed = false;

  constructor(engine: SearchEngineLike, getDoc: () => SearchDocLike | null | undefined) {
    this.engine = engine;
    this.getDoc = getDoc;
  }

  // ── subscription ────────────────────────────────────────────────────────────
  subscribe = (l: Listener): (() => void) => {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  };
  /** Fires when the active hit changes (first hit found, next / previous). */
  onActiveChange(cb: (hit: SearchHit) => void): () => void {
    this.activeListeners.add(cb);
    return () => this.activeListeners.delete(cb);
  }
  getSnapshot = (): SearchSnapshot => this.snap;
  /** Identity-stable per page: changes only when that page's highlights change. */
  getPage(pageIndex: number): PageHighlights {
    return this.pageSnaps.get(pageIndex) ?? EMPTY_PAGE;
  }
  /** Every hit in document order (page, then position on the page). */
  results(): SearchHit[] {
    if (!this.flat) {
      const pages = [...this.byPage.keys()].sort((a, b) => a - b);
      const out: SearchHit[] = [];
      for (const p of pages) out.push(...(this.byPage.get(p) ?? []));
      this.flat = out;
    }
    return this.flat;
  }

  // ── search ─────────────────────────────────────────────────────────────────
  search(raw: string, flags: number[] = []): void {
    if (this.disposed) return;
    const query = raw.trim();
    const flagKey = flags.join(',');
    if (query === this.query && flagKey === this.flags.join(',') && this.status !== 'error' && this.status !== 'idle') return;
    const gen = ++this.gen; // before abort: a sync abort callback must see a stale gen
    this.cancelTask();
    this.resetResults();
    this.query = query;
    this.flags = flags;
    if (!query) {
      this.status = 'idle';
      this.flush(true);
      return;
    }
    const doc = this.getDoc();
    if (!doc?.pages?.length) {
      this.status = 'done';
      this.flush(true);
      return;
    }
    const key = `${flagKey}|${query}`;
    const cached = this.cache.get(key);
    if (cached) {
      // LRU touch.
      this.cache.delete(key);
      this.cache.set(key, cached);
      for (const [p, hits] of cached) this.setPageHits(p, hits);
      this.pagesDone = this.pagesTotal = doc.pages.length;
      this.status = 'done';
      this.selectFirst();
      this.flush(true);
      return;
    }

    // Candidate pages: refinement of a completed query, then index pruning.
    let pages = doc.pages;
    const wholeWord = flags.includes(2) || flags.includes(4); // MatchWholeWord (2) / MatchConsecutive (4)
    const caseSensitive = flags.includes(1);
    if (this.lastDone && this.lastDone.flags === flagKey && !wholeWord && /^[\x20-\x7e]+$/.test(this.lastDone.query)) {
      const prev = caseSensitive ? this.lastDone.query : this.lastDone.query.toLowerCase();
      const cur = caseSensitive ? query : query.toLowerCase();
      if (prev && cur.includes(prev)) {
        const allowed = new Set(this.lastDone.pages);
        pages = pages.filter((p) => allowed.has(p.index));
      }
    }
    if (this.index.size) {
      pages = pages.filter((p) => {
        const e = this.index.get(p.index);
        return !e || !pageCannotMatch(e.norm, e.lig, query);
      });
    }
    this.pagesTotal = pages.length;
    this.pagesDone = 0;
    this.status = 'searching';
    this.flush(true);
    if (!pages.length) {
      this.finish(gen, doc.pages.length);
      return;
    }

    let task: SearchController['task'];
    try {
      task = this.engine.searchAllPages({ ...doc, pages }, query, { flags });
    } catch {
      this.status = 'error';
      this.flush(true);
      return;
    }
    this.task = task;
    task.onProgress?.((p) => {
      if (gen !== this.gen) return;
      this.pagesDone++;
      if (p?.results?.length) {
        this.setPageHits(p.page ?? p.results[0].pageIndex, p.results);
        if (this.activeKey === null) this.selectFirst();
      }
      this.scheduleFlush();
    });
    task.wait(
      (res) => {
        if (gen !== this.gen) return;
        // The aggregate is authoritative (covers any progress we didn't see).
        const pagesSeen = new Map<number, SearchHit[]>();
        for (const h of res?.results ?? []) {
          let a = pagesSeen.get(h.pageIndex);
          if (!a) pagesSeen.set(h.pageIndex, (a = []));
          a.push(h);
        }
        for (const [p, hits] of pagesSeen) if ((this.byPage.get(p)?.length ?? 0) !== hits.length) this.setPageHits(p, hits);
        this.finish(gen, doc.pages.length);
      },
      (e) => {
        if (gen !== this.gen) return;
        const cancelled = (e as { reason?: { code?: unknown; message?: string } })?.reason?.message;
        this.task = null;
        this.status = cancelled === 'search cancelled' ? 'idle' : 'error';
        this.flush(true);
      },
    );
  }

  private finish(gen: number, docPages: number): void {
    if (gen !== this.gen) return;
    this.task = null;
    this.status = 'done';
    this.pagesDone = this.pagesTotal;
    const flagKey = this.flags.join(',');
    const key = `${flagKey}|${this.query}`;
    this.cache.set(key, new Map(this.byPage));
    while (this.cache.size > SearchController.CACHE_MAX) this.cache.delete(this.cache.keys().next().value as string);
    this.lastDone = { query: this.query, flags: flagKey, pages: [...this.byPage.keys()] };
    if (this.activeKey === null) this.selectFirst();
    this.flush(true);
    // The find bar is in use: make sure the text index is (being) built.
    if (docPages > 1) this.wantIndex();
  }

  /** Clear the query and highlights (find bar closed). Keeps cache + index. */
  clear(): void {
    this.gen++;
    this.cancelTask();
    this.resetResults();
    this.query = '';
    this.status = 'idle';
    this.flush(true);
  }

  dispose(): void {
    this.clear();
    this.disposed = true;
    this.listeners.clear();
    this.activeListeners.clear();
    this.cache.clear();
    this.index.clear();
  }

  // ── navigation ─────────────────────────────────────────────────────────────
  next(): void { this.step(1); }
  previous(): void { this.step(-1); }
  goTo(i: number): void {
    const all = this.results();
    if (!all.length) return;
    const n = ((i % all.length) + all.length) % all.length;
    this.setActive(all[n]);
  }
  private step(d: number): void {
    const all = this.results();
    if (!all.length) return;
    const cur = this.snap.active;
    this.goTo(cur < 0 ? (d > 0 ? 0 : all.length - 1) : cur + d);
  }
  private selectFirst(): void {
    const all = this.results();
    if (all.length) this.setActive(all[0]);
  }
  private setActive(hit: SearchHit): void {
    const prev = this.activeKey;
    const key = hitKey(hit);
    if (prev === key) {
      for (const l of this.activeListeners) l(hit);
      return;
    }
    if (prev) this.dirtyPages.add(Number(prev.split(':')[0]));
    this.dirtyPages.add(hit.pageIndex);
    this.activeKey = key;
    this.flush(true);
    for (const l of this.activeListeners) l(hit);
  }

  // ── internals ──────────────────────────────────────────────────────────────
  private setPageHits(p: number, hits: SearchHit[]): void {
    this.byPage.set(p, hits);
    this.flat = null;
    this.dirtyPages.add(p);
  }
  private resetResults(): void {
    for (const p of this.byPage.keys()) this.dirtyPages.add(p);
    this.byPage = new Map();
    this.flat = [];
    this.activeKey = null;
    this.pagesDone = 0;
    this.pagesTotal = 0;
  }
  private cancelTask(): void {
    const t = this.task;
    this.task = null;
    if (t) {
      try {
        t.abort?.({ code: 'Cancelled', message: 'search cancelled' });
      } catch {
        /* already settled */
      }
    }
  }
  private scheduleFlush(): void {
    if (this.notifyQueued) return;
    this.notifyQueued = true;
    raf(() => {
      this.notifyQueued = false;
      this.flush(false);
    });
  }
  private flush(_sync: boolean): void {
    if (this.disposed) return;
    const all = this.results();
    let active = -1;
    if (this.activeKey) {
      const [pg, ci] = this.activeKey.split(':').map(Number);
      // Find the active hit's position in document order (binary search by page, then scan).
      let before = 0;
      for (const [p, hits] of this.byPage) if (p < pg) before += hits.length;
      const onPage = this.byPage.get(pg) ?? [];
      const j = onPage.findIndex((h) => h.charIndex === ci);
      active = j < 0 ? -1 : before + j;
    }
    const next: SearchSnapshot = {
      query: this.query,
      status: this.status,
      total: all.length,
      active,
      pagesDone: Math.min(this.pagesDone, this.pagesTotal),
      pagesTotal: this.pagesTotal,
    };
    const s = this.snap;
    if (s.query !== next.query || s.status !== next.status || s.total !== next.total || s.active !== next.active || s.pagesDone !== next.pagesDone || s.pagesTotal !== next.pagesTotal) this.snap = next;
    for (const p of this.dirtyPages) {
      const hits = this.byPage.get(p);
      if (!hits?.length) {
        this.pageSnaps.delete(p);
        continue;
      }
      const ak = this.activeKey;
      const activeOnPage = ak && Number(ak.split(':')[0]) === p ? hits.findIndex((h) => hitKey(h) === ak) : -1;
      this.pageSnaps.set(p, { hits, activeOnPage });
    }
    this.dirtyPages.clear();
    for (const l of this.listeners) l();
  }

  // ── text index (lazy, background) ──────────────────────────────────────────
  /** Start building the text index in the background (find bar opened). */
  prepareIndex(): void {
    this.wantIndex();
  }
  private wantIndex(): void {
    if (this.indexWanted || this.disposed || !this.engine.extractText) return;
    if ((this.getDoc()?.pages?.length ?? 0) < 2) return;
    this.indexWanted = true;
    const idle: (cb: () => void) => void =
      typeof (globalThis as { requestIdleCallback?: unknown }).requestIdleCallback === 'function'
        ? (cb) => (globalThis as unknown as { requestIdleCallback: (c: () => void, o?: unknown) => void }).requestIdleCallback(cb, { timeout: 2000 })
        : (cb) => setTimeout(cb, 200);
    idle(() => void this.buildIndex());
  }
  /** Whether the background text index covers every page (for tests / diagnostics). */
  indexedPages(): number {
    return this.index.size;
  }
  private async buildIndex(): Promise<void> {
    if (this.indexing || this.disposed) return;
    this.indexing = true;
    const MAX_CHARS = 40_000_000; // ~80 MB of UTF-16 — beyond that, don't index.
    try {
      const doc = this.getDoc();
      if (!doc?.pages?.length) return;
      for (const page of doc.pages) {
        if (this.disposed || this.getDoc()?.id !== doc.id) return;
        if (this.index.has(page.index)) continue;
        // Never compete with a running search (both use the one engine worker).
        while (this.task && !this.disposed) await new Promise((r) => setTimeout(r, 100));
        const raw = await new Promise<string | null>((res) => {
          try {
            this.engine.extractText!({ id: doc.id, pages: [page] }, [page.index]).wait(res, () => res(null));
          } catch {
            res(null);
          }
        });
        if (raw == null) return; // document closed / engine error: stop quietly
        this.indexChars += raw.length;
        if (this.indexChars > MAX_CHARS) {
          this.index.clear();
          return;
        }
        this.index.set(page.index, { norm: normalizeForIndex(raw), lig: LIGATURES.test(raw) });
      }
    } finally {
      this.indexing = false;
    }
  }
}

function hitKey(h: SearchHit): string {
  return `${h.pageIndex}:${h.charIndex}`;
}
