// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * Bookmarks panel (Acrobat "Bookmarks"): the document outline as an editable
 * tree. Click a bookmark to go there; with write access you can add one at the
 * current view, rename it inline (double-click / F2), delete it, drag it to
 * reorder or nest it, indent/outdent it (Alt+→ / Alt+←), move it (Alt+↑ / ↓)
 * and point it at the current view.
 *
 * Every committed change goes through `onCommit` (the viewer writes /Outlines
 * with pdf-lib and swaps the document in place → one undo step). The tree
 * model + writer live in tools/outline.ts (pure, unit-tested).
 *
 * Keyboard (WAI-ARIA tree): ↑/↓ move, →/← expand/collapse or step in/out,
 * Home/End, Enter = go, F2 = rename, Delete = remove, Shift+F10 = menu.
 */
import { useEffect, useRef, useState, type DragEvent, type KeyboardEvent } from 'react';
import { useBookmarkCapability } from '@embedpdf/plugin-bookmark/react';
import { Icon } from './icons';
import { IconButton } from './IconButton';
import type { IconName } from './icons';
import type { MenuEntry } from './chrome';
import {
  type DropPosition, type OutlineDest, type OutlineItem,
  findItem, findPath, fromEngineBookmarks, indentItem, insertAfter, insertAt, isWithin, moveItem, moveSibling,
  newOutlineId, outdentItem, parentOf, removeItem, siblingsOf, renameItem, setDest, visibleRows,
} from '../tools/outline';

export interface BookmarksPanelProps {
  documentId: string;
  /** The role may write (Edit/Suggest granted). Editing in View switches mode via `beforeEdit`. */
  canWrite: boolean;
  beforeEdit: () => void;
  /** Write the new outline into the document. Resolves false on failure (the
   *  panel then restores the previous tree). */
  onCommit: (items: OutlineItem[]) => Promise<boolean>;
  /** Where "Add bookmark" / "Set destination" point: the current page + view. */
  currentDest: () => OutlineDest;
  /** Title for a new bookmark (selected text, else "Page N"). */
  defaultTitle: () => string;
  /** Follow a bookmark. */
  onGo: (item: OutlineItem) => void;
  openMenu: (x: number, y: number, label: string, entries: MenuEntry[], returnFocus: HTMLElement | null) => void;
}

export function BookmarksPanel({ documentId, canWrite, beforeEdit, onCommit, currentDest, defaultTitle, onGo, openMenu }: BookmarksPanelProps) {
  const { provides } = useBookmarkCapability();
  const [items, setItems] = useState<OutlineItem[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [draftNew, setDraftNew] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [busy, setBusy] = useState(false);
  const [drop, setDrop] = useState<{ id: string; pos: DropPosition } | null>(null);
  const dragId = useRef<string | null>(null);
  const treeRef = useRef<HTMLDivElement>(null);
  // Our own commit swaps the document (new documentId) — keep the tree we just
  // wrote (ids, selection, expansion) instead of re-reading it.
  const selfCommit = useRef(false);
  const itemsRef = useRef(items);
  itemsRef.current = items;

  useEffect(() => {
    if (selfCommit.current) {
      selfCommit.current = false;
      return;
    }
    let cancelled = false;
    const scope = provides?.forDocument(documentId);
    if (!scope) {
      setLoaded(true);
      return;
    }
    scope
      .getBookmarks()
      .toPromise()
      .then((res) => {
        if (cancelled) return;
        setItems(fromEngineBookmarks((res?.bookmarks ?? []) as never));
        setSelected(null);
        setRenaming(null);
        setDraftNew(null);
        setLoaded(true);
      })
      .catch(() => !cancelled && setLoaded(true));
    return () => {
      cancelled = true;
    };
  }, [provides, documentId]);

  const focusRow = (id: string | null) => {
    if (!id) return;
    requestAnimationFrame(() => treeRef.current?.querySelector<HTMLElement>(`[data-bm-id="${CSS.escape(id)}"]`)?.focus());
  };

  const commit = async (next: OutlineItem[], focus?: string | null) => {
    if (busy) return;
    const prev = itemsRef.current;
    setItems(next);
    setBusy(true);
    selfCommit.current = true;
    let ok = false;
    try {
      ok = await onCommit(next);
    } catch {
      ok = false;
    }
    setBusy(false);
    if (!ok) {
      selfCommit.current = false;
      setItems(prev);
    }
    if (focus !== undefined) focusRow(focus);
  };

  const edit = (fn: () => void) => {
    if (!canWrite || busy) return;
    beforeEdit();
    fn();
  };

  // ── Actions ──────────────────────────────────────────────────────────────
  const addBookmark = (asChildOf?: string) =>
    edit(() => {
      const node: OutlineItem = { id: newOutlineId(), title: defaultTitle(), dest: currentDest(), open: true, children: [] };
      let next: OutlineItem[];
      if (asChildOf) {
        const p = findPath(items, asChildOf);
        next = p ? insertAt(items, p, node) : insertAfter(items, null, node);
        setCollapsed((c) => { const s = new Set(c); s.delete(asChildOf); return s; });
      } else next = insertAfter(items, selected, node);
      // Name it first (Acrobat): the new row opens in rename mode and is written
      // once the name is confirmed (Enter / leaving the field / Escape keeps
      // the suggested name).
      setItems(next);
      setSelected(node.id);
      setRenaming(node.id);
      setDraftNew(node.id);
    });
  const finishRename = (id: string, title: string | null) => {
    const isNew = draftNew === id;
    setRenaming(null);
    setDraftNew(null);
    if (title == null) {
      // Escape: a new bookmark keeps its suggested name; an existing one is unchanged.
      if (isNew) void commit(items, id);
      else focusRow(id);
      return;
    }
    const cur = findItem(items, id);
    const next = renameItem(items, id, title);
    if (!isNew && (next === items || cur?.title === title.trim())) { focusRow(id); return; }
    void commit(next, id);
  };
  const remove = (id: string) =>
    edit(() => {
      const rows = visibleRows(items, collapsed);
      const i = rows.findIndex((r) => r.item.id === id);
      const after = rows.slice(i + 1).find((r) => !isWithin(items, id, r.item.id))?.item.id ?? rows[i - 1]?.item.id ?? null;
      setSelected(after);
      void commit(removeItem(items, id), after);
    });
  const run = (fn: (t: OutlineItem[], id: string) => OutlineItem[], id: string) =>
    edit(() => {
      const next = fn(items, id);
      if (next === items || JSON.stringify(next) === JSON.stringify(items)) return;
      // Indenting under a collapsed item reveals it.
      const parent = parentOf(next, id);
      if (parent) setCollapsed((c) => { if (!c.has(parent.id)) return c; const s = new Set(c); s.delete(parent.id); return s; });
      void commit(next, id);
    });
  const setHere = (id: string) => edit(() => void commit(setDest(items, id, currentDest()), id));
  const startRename = (id: string) => edit(() => { setSelected(id); setRenaming(id); });

  // ── Keyboard (tree pattern) ──────────────────────────────────────────────
  const rows = visibleRows(items, collapsed);
  const onTreeKey = (e: KeyboardEvent) => {
    if (renaming) return;
    // The tree owns plain keys (Delete must not delete a selected annotation,
    // letters must not pick tools); ⌘/Ctrl shortcuts still reach the editor.
    if (!e.metaKey && !e.ctrlKey) e.stopPropagation();
    const idx = rows.findIndex((r) => r.item.id === selected);
    const cur = rows[idx]?.item;
    const move = (to: number) => {
      const r = rows[Math.max(0, Math.min(rows.length - 1, to))];
      if (r) { setSelected(r.item.id); focusRow(r.item.id); }
    };
    if (e.altKey && cur && ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) {
      e.preventDefault();
      if (e.key === 'ArrowUp') run((t, id) => moveSibling(t, id, -1), cur.id);
      else if (e.key === 'ArrowDown') run((t, id) => moveSibling(t, id, 1), cur.id);
      else if (e.key === 'ArrowRight') run(indentItem, cur.id);
      else run(outdentItem, cur.id);
      return;
    }
    switch (e.key) {
      case 'ArrowDown': e.preventDefault(); move(idx + 1); break;
      case 'ArrowUp': e.preventDefault(); move(idx < 0 ? 0 : idx - 1); break;
      case 'Home': e.preventDefault(); move(0); break;
      case 'End': e.preventDefault(); move(rows.length - 1); break;
      case 'ArrowRight':
        if (!cur) break;
        e.preventDefault();
        if (cur.children.length && collapsed.has(cur.id)) setCollapsed((c) => { const s = new Set(c); s.delete(cur.id); return s; });
        else if (cur.children.length) move(idx + 1);
        break;
      case 'ArrowLeft': {
        if (!cur) break;
        e.preventDefault();
        if (cur.children.length && !collapsed.has(cur.id)) setCollapsed((c) => new Set(c).add(cur.id));
        else {
          const parent = parentOf(items, cur.id);
          if (parent) { setSelected(parent.id); focusRow(parent.id); }
        }
        break;
      }
      case 'Enter':
        if (cur) { e.preventDefault(); onGo(cur); }
        break;
      case 'F2':
        if (cur) { e.preventDefault(); startRename(cur.id); }
        break;
      case 'Delete':
      case 'Backspace':
        if (cur) { e.preventDefault(); remove(cur.id); }
        break;
      default:
        if (cur && ((e.shiftKey && e.key === 'F10') || e.key === 'ContextMenu')) {
          e.preventDefault();
          const el = treeRef.current?.querySelector<HTMLElement>(`[data-bm-id="${CSS.escape(cur.id)}"]`);
          const r = el?.getBoundingClientRect();
          if (r) openRowMenu(cur, r.left + 24, r.bottom, el ?? null);
        }
    }
  };

  // ── Context menu ─────────────────────────────────────────────────────────
  const why = canWrite ? '' : ' — your access is view-only';
  const openRowMenu = (it: OutlineItem, x: number, y: number, returnFocus: HTMLElement | null) => {
    const p = findPath(items, it.id) ?? [];
    const first = p[p.length - 1] === 0;
    const last = p[p.length - 1] === siblingsOf(items, it.id).length - 1;
    const w = (id: string, label: string, icon: IconName, onSelect: () => void, disabled = false): MenuEntry =>
      ({ kind: 'item', id, label: `${label}${why}`, icon, disabled: !canWrite || busy || disabled, onSelect });
    openMenu(x, y, 'Bookmark', [
      { kind: 'item', id: 'go', label: it.uri ? 'Open link' : 'Go to bookmark', icon: 'outline', onSelect: () => onGo(it) },
      { kind: 'sep', id: 's0' },
      w('add', 'Add bookmark after', 'bookmark-add', () => addBookmark()),
      w('child', 'Add child bookmark', 'bookmark-add', () => addBookmark(it.id)),
      w('rename', 'Rename', 'pencil', () => startRename(it.id)),
      w('dest', 'Set destination to current view', 'fit-page', () => setHere(it.id)),
      { kind: 'sep', id: 's1' },
      w('up', 'Move up', 'chevron-up', () => run((t, id) => moveSibling(t, id, -1), it.id), first),
      w('down', 'Move down', 'chevron-down', () => run((t, id) => moveSibling(t, id, 1), it.id), last),
      w('indent', 'Indent', 'chevron-right', () => run(indentItem, it.id), first),
      w('outdent', 'Outdent', 'chevron-left', () => run(outdentItem, it.id), p.length < 2),
      { kind: 'sep', id: 's2' },
      w('delete', 'Delete', 'trash', () => remove(it.id)),
    ], returnFocus);
  };

  // ── Drag and drop ────────────────────────────────────────────────────────
  const dropPos = (e: DragEvent<HTMLElement>): DropPosition => {
    const r = e.currentTarget.getBoundingClientRect();
    const f = (e.clientY - r.top) / Math.max(1, r.height);
    return f < 0.28 ? 'before' : f > 0.72 ? 'after' : 'inside';
  };
  const onDragOver = (e: DragEvent<HTMLElement>, id: string) => {
    const from = dragId.current;
    if (!from || from === id || isWithin(items, from, id)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    const pos = dropPos(e);
    if (drop?.id !== id || drop.pos !== pos) setDrop({ id, pos });
  };
  const onDrop = (e: DragEvent<HTMLElement>, id: string) => {
    e.preventDefault();
    const from = dragId.current;
    dragId.current = null;
    setDrop(null);
    if (!from) return;
    const pos = dropPos(e);
    edit(() => {
      const next = moveItem(items, from, id, pos);
      if (next === items) return;
      if (pos === 'inside') setCollapsed((c) => { if (!c.has(id)) return c; const s = new Set(c); s.delete(id); return s; });
      setSelected(from);
      void commit(next, from);
    });
  };

  const sel = selected ? findItem(items, selected) : null;
  return (
    <aside className="cpdf__panel cpdf__bm" aria-label="Bookmarks">
      <div className="cpdf__panel-head">
        <span>Bookmarks</span>
      </div>
      <div className="cpdf__bm-bar" role="toolbar" aria-label="Bookmark actions">
        <button type="button" className="cpdf__btn cpdf__bm-add" disabled={!canWrite || busy} title={canWrite ? 'Add a bookmark at the current view' : 'Your access is view-only'} onClick={() => addBookmark()}>
          <Icon name="bookmark-add" size={16} />
          <span>Add bookmark</span>
        </button>
        <span className="cpdf__bm-spacer" />
        <IconButton icon="pencil" label="Rename bookmark (F2)" disabled={!canWrite || busy || !sel} onClick={() => sel && startRename(sel.id)} />
        <IconButton icon="trash" label="Delete bookmark (Del)" disabled={!canWrite || busy || !sel} onClick={() => sel && remove(sel.id)} />
        <IconButton
          icon="more"
          label="More bookmark actions"
          disabled={!sel}
          onClick={() => {
            if (!sel) return;
            const btn = document.activeElement as HTMLElement | null;
            const r = btn?.getBoundingClientRect();
            openRowMenu(sel, r ? r.left : 0, r ? r.bottom : 0, btn);
          }}
        />
      </div>
      <div className="cpdf__panel-body cpdf__bm-body">
        {!loaded ? (
          <div className="cpdf__empty">
            <span className="cpdf__spinner" aria-hidden="true" />
            <span className="cpdf__empty-title">Loading bookmarks…</span>
          </div>
        ) : items.length ? (
          <div ref={treeRef} role="tree" aria-label="Bookmarks" aria-busy={busy || undefined} className="cpdf__bm-tree" onKeyDown={onTreeKey}>
            {rows.map(({ item, depth }) => {
              const isSel = item.id === selected;
              const hasKids = item.children.length > 0;
              const isOpen = hasKids && !collapsed.has(item.id);
              const target = item.uri ? item.uri : item.dest ? `Page ${item.dest.pageIndex + 1}` : 'No destination';
              return (
                <div
                  key={item.id}
                  role="treeitem"
                  aria-level={depth + 1}
                  aria-selected={isSel}
                  aria-expanded={hasKids ? isOpen : undefined}
                  tabIndex={isSel || (!selected && rows[0]?.item.id === item.id) ? 0 : -1}
                  data-bm-id={item.id}
                  data-drop={drop?.id === item.id ? drop.pos : undefined}
                  className="cpdf__bm-row"
                  style={{ paddingLeft: `${0.25 + depth * 1}rem` }}
                  draggable={canWrite && !busy && renaming !== item.id}
                  title={`${item.title} — ${target}`}
                  onDragStart={(e) => { dragId.current = item.id; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', item.title); }}
                  onDragEnd={() => { dragId.current = null; setDrop(null); }}
                  onDragOver={(e) => onDragOver(e, item.id)}
                  onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDrop((d) => (d?.id === item.id ? null : d)); }}
                  onDrop={(e) => onDrop(e, item.id)}
                  onFocus={(e) => { if (e.target === e.currentTarget && selected !== item.id) setSelected(item.id); }}
                  onClick={() => { setSelected(item.id); if (renaming !== item.id) onGo(item); }}
                  onDoubleClick={() => startRename(item.id)}
                  onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); setSelected(item.id); openRowMenu(item, e.clientX, e.clientY, e.currentTarget); }}
                >
                  <span
                    className="cpdf__bm-twisty"
                    aria-hidden="true"
                    data-open={isOpen ? 'true' : undefined}
                    onClick={(e) => {
                      if (!hasKids) return;
                      e.stopPropagation();
                      setCollapsed((c) => { const s = new Set(c); if (s.has(item.id)) s.delete(item.id); else s.add(item.id); return s; });
                    }}
                  >
                    {hasKids && <Icon name="chevron-right" size={16} />}
                  </span>
                  {renaming === item.id ? (
                    <RenameInput initial={item.title} onDone={(t) => finishRename(item.id, t)} />
                  ) : (
                    <span className="cpdf__bm-title">{item.title}</span>
                  )}
                  {item.dest && renaming !== item.id && <span className="cpdf__bm-page" aria-hidden="true">{item.dest.pageIndex + 1}</span>}
                </div>
              );
            })}
          </div>
        ) : (
          <div className="cpdf__empty">
            <span className="cpdf__empty-icon">
              <Icon name="outline" size={28} />
            </span>
            <span className="cpdf__empty-title">No bookmarks</span>
            <span className="cpdf__empty-hint">
              {canWrite ? 'Add a bookmark to jump back to this page — drag bookmarks to reorder or nest them.' : 'This document has no bookmarks.'}
            </span>
          </div>
        )}
        {busy && <span className="cpdf__sr" role="status">Saving bookmarks…</span>}
      </div>
    </aside>
  );
}

function RenameInput({ initial, onDone }: { initial: string; onDone: (title: string | null) => void }) {
  const ref = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);
  const finish = (v: string | null) => {
    if (done.current) return;
    done.current = true;
    onDone(v);
  };
  return (
    <input
      ref={ref}
      className="cpdf__bm-input"
      aria-label="Bookmark name"
      defaultValue={initial}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter') { e.preventDefault(); finish(e.currentTarget.value.trim() ? e.currentTarget.value : null); }
        else if (e.key === 'Escape') { e.preventDefault(); finish(null); }
      }}
      onBlur={(e) => finish(e.currentTarget.value.trim() ? e.currentTarget.value : null)}
    />
  );
}
