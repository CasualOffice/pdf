// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * Crash-recovery persistence (gate UX-I5) for the web surface.
 *
 * The architecture makes the host own file I/O: desktop uses the Tauri atomic
 * sidecar, web persists locally. This is the web half — IndexedDB snapshots of
 * the *edited* PDF bytes (annotations, signatures and comments baked in), so a
 * tab crash or accidental close can be recovered even for picker-opened files
 * whose object URLs don't survive a reload.
 *
 * One snapshot PER TAB PER DOCUMENT (key `tabId|docKey`), never one shared slot:
 * two tabs editing two files each keep their own, and a Download in one tab
 * clears only that tab's snapshot of that file. A tab's id lives in
 * sessionStorage (so a reload of the same tab finds its own snapshot) and the tab
 * holds a Web Lock named after it while open — so a starting tab can tell a
 * snapshot of a CRASHED/closed tab (offer it) from one that belongs to another
 * tab that's still open (leave it alone). The newest few snapshots are kept.
 *
 * It is deliberately a full-bytes snapshot rather than an overlay diff: it
 * captures everything (including image stamps a JSON overlay can't reconstruct)
 * and restores by simply reopening the bytes.
 */

const DB_NAME = 'casual-pdf';
const STORE = 'recovery';
/** Snapshots kept across all tabs/documents (oldest dropped first). */
export const MAX_SNAPSHOTS = 6;
const TAB_KEY = 'casualpdf.tab';
const LOCK_PREFIX = 'casualpdf-tab:';

export interface RecoverySnapshot {
  /** Document title at snapshot time (for the recovery prompt). */
  title: string;
  /** Edited PDF bytes (base + baked overlay). */
  bytes: ArrayBuffer;
  /** Epoch ms the snapshot was taken. */
  savedAt: number;
  /** Editor mode at snapshot time — restoring brings the user back to it. */
  mode?: 'view' | 'edit' | 'suggest';
  /** Which document this is (file name + size + modified time, or its URL). */
  docKey?: string;
  /** The tab that wrote it. */
  tabId?: string;
  /** Store key (filled in by {@link listSnapshots}). */
  key?: string;
}

/** The store key for one tab's snapshot of one document. */
export function snapshotKey(tabId: string, docKey: string): string {
  return `${tabId}|${docKey}`;
}

/** Identity of an opened file — stable across reloads, distinct per file. */
export function fileDocKey(f: { name: string; size: number; lastModified?: number }): string {
  return `file:${f.name}:${f.size}:${f.lastModified ?? 0}`;
}

/**
 * Which snapshot to offer on start-up: never one owned by ANOTHER tab that is
 * still open (it's that tab's live work, not lost work); this tab's own snapshot
 * first (a reload), else the newest from a closed/crashed tab. Pure.
 */
export function pickRecovery(
  snaps: RecoverySnapshot[],
  ctx: { tabId: string; liveTabIds: ReadonlySet<string> },
): RecoverySnapshot | null {
  const usable = snaps.filter((s) => s.bytes && s.bytes.byteLength > 0 && !(s.tabId && s.tabId !== ctx.tabId && ctx.liveTabIds.has(s.tabId)));
  if (!usable.length) return null;
  const newest = (list: RecoverySnapshot[]) => list.reduce((a, b) => (b.savedAt > a.savedAt ? b : a));
  const own = usable.filter((s) => s.tabId === ctx.tabId);
  return own.length ? newest(own) : newest(usable);
}

/** Keys to delete so at most `keep` snapshots remain (oldest go first). Pure. */
export function keysToPrune(snaps: RecoverySnapshot[], keep = MAX_SNAPSHOTS): string[] {
  return [...snaps]
    .sort((a, b) => b.savedAt - a.savedAt)
    .slice(keep)
    .map((s) => s.key)
    .filter((k): k is string => !!k);
}

function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDB();
  try {
    return await new Promise<T>((resolve, reject) => {
      const t = db.transaction(STORE, mode);
      const req = run(t.objectStore(STORE));
      let result: T;
      req.onsuccess = () => { result = req.result; };
      req.onerror = () => reject(req.error);
      // Resolve on COMMIT, not on the request: a quota error surfaces as a
      // transaction abort after the request "succeeded".
      t.oncomplete = () => resolve(result);
      t.onabort = () => reject(t.error ?? req.error ?? new Error('Storage transaction aborted'));
      t.onerror = () => reject(t.error ?? req.error);
    });
  } finally {
    db.close();
  }
}

/** Write one tab's snapshot of one document. Resolves false when storage failed
 *  (quota, private mode) so the caller can tell the user autosave is off. */
export async function saveSnapshot(snap: RecoverySnapshot & { tabId: string; docKey: string }): Promise<boolean> {
  try {
    const key = snapshotKey(snap.tabId, snap.docKey);
    const { key: _k, ...value } = snap;
    void _k;
    await tx('readwrite', (s) => s.put(value, key));
    // Keep the store bounded (best-effort).
    try {
      for (const k of keysToPrune(await listSnapshots())) await tx('readwrite', (s) => s.delete(k));
    } catch { /* pruning is best-effort */ }
    return true;
  } catch {
    return false;
  }
}

/** Every stored snapshot (with its key). Empty when storage is unavailable. */
export async function listSnapshots(): Promise<RecoverySnapshot[]> {
  try {
    const [keys, values] = await Promise.all([
      tx<IDBValidKey[]>('readonly', (s) => s.getAllKeys()),
      tx<RecoverySnapshot[]>('readonly', (s) => s.getAll()),
    ]);
    return values
      .map((v, i) => ({ ...v, key: String(keys[i]) }))
      .filter((v) => v && v.bytes && v.bytes.byteLength > 0);
  } catch {
    return [];
  }
}

/** Drop one snapshot (after a clean Download of that document, or a discard). */
export async function clearSnapshot(key: string): Promise<void> {
  try {
    await tx('readwrite', (s) => s.delete(key));
  } catch {
    /* ignore */
  }
}

/** This tab's id: kept in sessionStorage so a reload finds its own snapshot.
 *  A duplicated tab (which copies sessionStorage) gets a fresh id when the
 *  original still holds the lock. */
export async function claimTabId(): Promise<{ tabId: string; liveTabIds: Set<string> }> {
  const mint = () => (globalThis.crypto?.randomUUID?.() ?? `t${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`);
  let tabId = '';
  try { tabId = window.sessionStorage.getItem(TAB_KEY) ?? ''; } catch { /* storage blocked */ }
  const live = new Set<string>();
  const locks = (navigator as Navigator & { locks?: LockManager }).locks;
  if (locks?.query) {
    try {
      const q = await locks.query();
      for (const l of q.held ?? []) if (l.name?.startsWith(LOCK_PREFIX)) live.add(l.name.slice(LOCK_PREFIX.length));
    } catch { /* no lock info — every other snapshot counts as recoverable */ }
  }
  if (!tabId || live.has(tabId)) tabId = mint();
  try { window.sessionStorage.setItem(TAB_KEY, tabId); } catch { /* not persisted */ }
  if (locks?.request) {
    // Hold the lock for the tab's lifetime: it's released when the tab closes
    // or crashes, which is exactly when its snapshot becomes "recoverable".
    void locks.request(LOCK_PREFIX + tabId, () => new Promise<void>(() => {})).catch(() => {});
  }
  live.delete(tabId);
  return { tabId, liveTabIds: live };
}

/** "3 minutes ago" / "just now" — for the recovery prompt. */
export function relativeTime(savedAt: number, now: number): string {
  const secs = Math.max(0, Math.round((now - savedAt) / 1000));
  if (secs < 45) return 'just now';
  const mins = Math.round(secs / 60);
  if (mins < 60) return `${mins} minute${mins === 1 ? '' : 's'} ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs} hour${hrs === 1 ? '' : 's'} ago`;
  const days = Math.round(hrs / 24);
  return `${days} day${days === 1 ? '' : 's'} ago`;
}
