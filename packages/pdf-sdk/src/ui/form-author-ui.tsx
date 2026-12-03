// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * Prepare a form — the editor surface (Acrobat's "Prepare a form").
 *
 *  • `useFormAuthor`   — draft state: fields, selection, the armed field type,
 *                        auto-detect proposals, and a LOCAL undo/redo stack
 *                        (place / move / resize / rename / delete are all
 *                        undoable while authoring; Save writes them in one go,
 *                        which the host's version undo can revert as a whole).
 *  • `FormAuthorLayer` — per-page overlay: click/drag to place, drag to move,
 *                        8 handles to resize; existing fields shown locked.
 *  • `FormAuthorPanel` — the All-tools panel body: auto-detect, the selected
 *                        field's properties, tab order, Save / Discard.
 *
 * Drafts are fractional top-left rects in the page's native orientation (the
 * same space as redaction marks); the pdf-lib writer is lazy-loaded at Save.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  DEFAULT_OPTIONS, DEFAULT_SIZE_PT, FIELD_KINDS, KIND_LABEL, defaultName, hasFontSize, hasOptions, sanitizeName, uniqueName, validateDrafts,
  type DraftField, type FieldKind,
} from '../tools/form-fields.ts';
import type { ExistingWidget } from '../tools/form-author.ts';
import type { FieldProposal } from '../tools/form-detect.ts';
import { Icon, type IconName } from './icons';
import { IconButton } from './IconButton';

export const KIND_ICON: Record<FieldKind, IconName> = {
  text: 'text-tool',
  multiline: 'align-left',
  checkbox: 'check',
  radio: 'circle',
  dropdown: 'chevron-down',
  listbox: 'menu',
  date: 'note',
  signature: 'sign',
  button: 'refresh',
};

export type Proposal = FieldProposal & { id: string; pageIndex: number; name: string };
type Rect = { x: number; y: number; w: number; h: number };
type PageSize = (pageIndex: number) => { width: number; height: number } | null;

let seq = 0;
const newId = () => `ff${Date.now().toString(36)}${(seq++).toString(36)}`;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const HISTORY_CAP = 100;

export function useFormAuthor(pageSize: PageSize) {
  const [active, setActive] = useState(false);
  const [fields, setFields] = useState<DraftField[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [placing, setPlacing] = useState<FieldKind | null>(null);
  const [proposals, setProposals] = useState<Proposal[]>([]);
  const [existing, setExisting] = useState<ExistingWidget[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const past = useRef<DraftField[][]>([]);
  const future = useRef<DraftField[][]>([]);
  const [, bump] = useState(0);
  const fieldsRef = useRef(fields);
  fieldsRef.current = fields;
  const pageSizeRef = useRef(pageSize);
  pageSizeRef.current = pageSize;

  const takenNames = useCallback(
    (exceptId?: string) => [...existing.map((e) => e.name), ...fieldsRef.current.filter((f) => f.id !== exceptId).map((f) => f.name)],
    [existing],
  );

  /** Replace the field list; `record` pushes an undo step (drags record once). */
  const commit = useCallback((next: DraftField[], record = true) => {
    if (record) {
      past.current.push(fieldsRef.current);
      if (past.current.length > HISTORY_CAP) past.current.shift();
      future.current = [];
    }
    fieldsRef.current = next;
    setFields(next);
    setError(null);
    bump((n) => n + 1);
  }, []);

  const sizeFrac = (kind: FieldKind, pageIndex: number) => {
    const ps = pageSizeRef.current(pageIndex) ?? { width: 612, height: 792 };
    const s = DEFAULT_SIZE_PT[kind];
    return { w: Math.min(0.95, s.w / ps.width), h: Math.min(0.95, s.h / ps.height) };
  };

  const add = useCallback((kind: FieldKind, pageIndex: number, rect: Partial<Rect> & { x: number; y: number }, extra: Partial<DraftField> = {}) => {
    const def = sizeFrac(kind, pageIndex);
    const w = rect.w ?? def.w;
    const h = rect.h ?? def.h;
    const f: DraftField = {
      id: newId(),
      kind,
      name: defaultName(kind, takenNames()),
      pageIndex,
      x: clamp(rect.x, 0, 1 - w),
      y: clamp(rect.y, 0, 1 - h),
      w,
      h,
      options: DEFAULT_OPTIONS[kind] ? [...DEFAULT_OPTIONS[kind]!] : undefined,
      ...extra,
    };
    if (extra.name) f.name = uniqueName(extra.name, takenNames());
    commit([...fieldsRef.current, f]);
    setSelectedId(f.id);
    return f;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [commit, takenNames]);

  const update = useCallback((id: string, patch: Partial<DraftField>, record = true) => {
    commit(fieldsRef.current.map((f) => (f.id === id ? { ...f, ...patch } : f)), record);
  }, [commit]);

  const remove = useCallback((id: string) => {
    const idx = fieldsRef.current.findIndex((f) => f.id === id);
    if (idx < 0) return;
    const next = fieldsRef.current.filter((f) => f.id !== id);
    commit(next);
    const after = next[Math.min(idx, next.length - 1)];
    setSelectedId(after ? after.id : null);
  }, [commit]);

  const duplicate = useCallback((id: string) => {
    const src = fieldsRef.current.find((f) => f.id === id);
    if (!src) return;
    const ps = pageSizeRef.current(src.pageIndex) ?? { width: 612, height: 792 };
    const dy = (src.h * ps.height + 8) / ps.height; // directly below, 8pt gap
    const copy: DraftField = {
      ...src,
      id: newId(),
      name: defaultName(src.kind, takenNames()),
      options: src.options ? [...src.options] : undefined,
      y: src.y + dy + src.h <= 1 ? src.y + dy : clamp(src.y + 0.02, 0, 1 - src.h),
      x: src.y + dy + src.h <= 1 ? src.x : clamp(src.x + 0.02, 0, 1 - src.w),
    };
    commit([...fieldsRef.current, copy]);
    setSelectedId(copy.id);
  }, [commit, takenNames]);

  /** Move a field one step in tab order (= write order). */
  const reorder = useCallback((id: string, dir: -1 | 1) => {
    const list = [...fieldsRef.current];
    const i = list.findIndex((f) => f.id === id);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= list.length) return;
    [list[i], list[j]] = [list[j], list[i]];
    commit(list);
  }, [commit]);

  /** Sort tab order by position: page, then rows top→bottom, left→right. */
  const autoOrder = useCallback(() => {
    const sorted = [...fieldsRef.current].sort((a, b) => a.pageIndex - b.pageIndex || (Math.abs(a.y - b.y) < 0.008 ? a.x - b.x : a.y - b.y));
    commit(sorted);
  }, [commit]);

  const undo = useCallback(() => {
    const prev = past.current.pop();
    if (!prev) return;
    future.current.push(fieldsRef.current);
    fieldsRef.current = prev;
    setFields(prev);
    setSelectedId((s) => (prev.some((f) => f.id === s) ? s : null));
    bump((n) => n + 1);
  }, []);
  const redo = useCallback(() => {
    const next = future.current.pop();
    if (!next) return;
    past.current.push(fieldsRef.current);
    fieldsRef.current = next;
    setFields(next);
    setSelectedId((s) => (next.some((f) => f.id === s) ? s : null));
    bump((n) => n + 1);
  }, []);

  const proposalsRef = useRef(proposals);
  proposalsRef.current = proposals;
  const toDraft = (p: Proposal, name: string): DraftField => ({
    id: newId(), kind: p.kind, name, pageIndex: p.pageIndex, x: p.x, y: p.y, w: p.w, h: p.h,
    options: DEFAULT_OPTIONS[p.kind] ? [...DEFAULT_OPTIONS[p.kind]!] : undefined,
    tooltip: p.label || undefined,
  });
  const acceptProposal = useCallback((id: string) => {
    const p = proposalsRef.current.find((x) => x.id === id);
    if (!p) return;
    const f = toDraft(p, uniqueName(p.name, takenNames()));
    commit([...fieldsRef.current, f]);
    setSelectedId(f.id);
    setProposals((ps) => ps.filter((x) => x.id !== id));
  }, [commit, takenNames]);
  const acceptAll = useCallback(() => {
    const taken = takenNames();
    const add = proposalsRef.current.map((p) => {
      const name = uniqueName(p.name, taken);
      taken.push(name);
      return toDraft(p, name);
    });
    if (add.length) commit([...fieldsRef.current, ...add]);
    setProposals([]);
  }, [commit, takenNames]);
  const rejectProposal = useCallback((id: string) => setProposals((ps) => ps.filter((x) => x.id !== id)), []);

  /** Start (or resume) authoring. */
  const start = useCallback(() => { setActive(true); setError(null); }, []);
  /** Hide the authoring layer, keeping drafts (another tool took over). */
  const pause = useCallback(() => { setActive(false); setPlacing(null); }, []);
  /** Throw everything away. */
  const reset = useCallback(() => {
    past.current = [];
    future.current = [];
    fieldsRef.current = [];
    setFields([]);
    setProposals([]);
    setSelectedId(null);
    setPlacing(null);
    setActive(false);
    setError(null);
    setBusy(null);
    bump((n) => n + 1);
  }, []);

  return {
    active, fields, selectedId, placing, proposals, existing, busy, error,
    canUndo: past.current.length > 0,
    canRedo: future.current.length > 0,
    setSelectedId, setPlacing, setProposals, setExisting, setBusy, setError,
    add, update, remove, duplicate, reorder, autoOrder, undo, redo, acceptProposal, acceptAll, rejectProposal,
    start, pause, reset, takenNames,
    selected: fields.find((f) => f.id === selectedId) ?? null,
    validate: (pageCount: number) => validateDrafts(fields, existing.map((e) => e.name), pageCount),
  };
}
export type FormAuthor = ReturnType<typeof useFormAuthor>;

/** Keyboard while authoring (window capture, so it wins over annotation keys):
 *  Delete removes · ⌘D duplicates · arrows move (Shift ×10) · Alt+arrows resize ·
 *  Esc cancels the armed type, then deselects. ⌘Z/⌘⇧Z go through the host undo
 *  (CasualPdfApi.undo routes to the form history while authoring). */
export function useFormAuthorKeys(fa: FormAuthor, enabled: boolean, pageSize: PageSize, isModalOpen: () => boolean) {
  const ref = useRef({ fa, pageSize });
  ref.current = { fa, pageSize };
  useEffect(() => {
    if (!enabled) return;
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable)) return;
      if (isModalOpen()) return;
      const { fa: f, pageSize: ps } = ref.current;
      const sel = f.selected;
      const stop = () => { e.preventDefault(); e.stopPropagation(); };
      if (e.key === 'Escape') {
        if (f.placing) { stop(); f.setPlacing(null); }
        else if (sel) { stop(); f.setSelectedId(null); }
        return;
      }
      if (!sel) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'd') { stop(); f.duplicate(sel.id); return; }
      if (e.metaKey || e.ctrlKey) return;
      if (e.key === 'Delete' || e.key === 'Backspace') { stop(); f.remove(sel.id); return; }
      const d: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
      const v = d[e.key];
      if (!v) return;
      stop();
      const size = ps(sel.pageIndex) ?? { width: 612, height: 792 };
      const step = e.shiftKey ? 10 : 1;
      const dx = (v[0] * step) / size.width;
      const dy = (v[1] * step) / size.height;
      if (e.altKey) f.update(sel.id, { w: clamp(sel.w + dx, 0.01, 1 - sel.x), h: clamp(sel.h + dy, 0.008, 1 - sel.y) });
      else f.update(sel.id, { x: clamp(sel.x + dx, 0, 1 - sel.w), y: clamp(sel.y + dy, 0, 1 - sel.h) });
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [enabled, isModalOpen]);
}

const pct = (r: Rect) => ({ left: `${r.x * 100}%`, top: `${r.y * 100}%`, width: `${r.w * 100}%`, height: `${r.h * 100}%` });
const HANDLES = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'] as const;
type Handle = (typeof HANDLES)[number];

/** The per-page authoring overlay. */
export function FormAuthorLayer({ fa, pageIndex }: { fa: FormAuthor; pageIndex: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const drag = useRef<
    | { kind: 'place'; x0: number; y0: number }
    | { kind: 'move' | Handle; id: string; cx: number; cy: number; orig: Rect; moved: boolean }
    | null
  >(null);
  const [draft, setDraft] = useState<Rect | null>(null);
  const frac = (cx: number, cy: number) => {
    const b = ref.current!.getBoundingClientRect();
    return { x: clamp((cx - b.left) / b.width, 0, 1), y: clamp((cy - b.top) / b.height, 0, 1) };
  };
  const mine = fa.fields.filter((f) => f.pageIndex === pageIndex);
  const props = fa.proposals.filter((p) => p.pageIndex === pageIndex);
  const locked = fa.existing.filter((e) => e.pageIndex === pageIndex);

  const beginField = (e: React.PointerEvent, id: string, kind: 'move' | Handle) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    const f = fa.fields.find((x) => x.id === id);
    if (!f) return;
    fa.setSelectedId(id);
    (e.currentTarget as HTMLElement).closest<HTMLElement>('.cpdf__ffield')?.focus({ preventScroll: true });
    ref.current?.setPointerCapture(e.pointerId);
    drag.current = { kind, id, cx: e.clientX, cy: e.clientY, orig: { x: f.x, y: f.y, w: f.w, h: f.h }, moved: false };
  };

  const onMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    if (d.kind === 'place') {
      const p = frac(e.clientX, e.clientY);
      setDraft({ x: Math.min(d.x0, p.x), y: Math.min(d.y0, p.y), w: Math.abs(p.x - d.x0), h: Math.abs(p.y - d.y0) });
      return;
    }
    const b = ref.current!.getBoundingClientRect();
    const dx = (e.clientX - d.cx) / b.width;
    const dy = (e.clientY - d.cy) / b.height;
    if (!d.moved && Math.abs(e.clientX - d.cx) + Math.abs(e.clientY - d.cy) < 3) return;
    const o = d.orig;
    let r: Rect;
    if (d.kind === 'move') {
      r = { ...o, x: clamp(o.x + dx, 0, 1 - o.w), y: clamp(o.y + dy, 0, 1 - o.h) };
    } else {
      const MIN = 0.008;
      let x0 = o.x, y0 = o.y, x1 = o.x + o.w, y1 = o.y + o.h;
      if (d.kind.includes('w')) x0 = clamp(o.x + dx, 0, x1 - MIN);
      if (d.kind.includes('e')) x1 = clamp(o.x + o.w + dx, x0 + MIN, 1);
      if (d.kind.includes('n')) y0 = clamp(o.y + dy, 0, y1 - MIN);
      if (d.kind.includes('s')) y1 = clamp(o.y + o.h + dy, y0 + MIN, 1);
      r = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
    }
    fa.update(d.id, r, !d.moved); // one undo step per drag
    d.moved = true;
  };

  const onUp = (e: React.PointerEvent) => {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    if (d.kind === 'place' && fa.placing) {
      const p = frac(e.clientX, e.clientY);
      const r = { x: Math.min(d.x0, p.x), y: Math.min(d.y0, p.y), w: Math.abs(p.x - d.x0), h: Math.abs(p.y - d.y0) };
      setDraft(null);
      // A real drag sizes the field; a click drops the default size at the pointer.
      const big = r.w > 0.01 && r.h > 0.006;
      fa.add(fa.placing, pageIndex, big ? r : { x: d.x0, y: d.y0 });
      fa.setPlacing(null);
    }
  };

  return (
    <div
      ref={ref}
      className="cpdf__formlayer"
      data-placing={fa.placing ?? undefined}
      data-testid="form-layer"
      tabIndex={-1}
      role="group"
      aria-label={`Form fields, page ${pageIndex + 1}`}
      onPointerDown={(e) => {
        if (e.target !== ref.current || e.button !== 0) return;
        if (!fa.placing) { fa.setSelectedId(null); return; }
        ref.current!.setPointerCapture(e.pointerId);
        const p = frac(e.clientX, e.clientY);
        drag.current = { kind: 'place', x0: p.x, y0: p.y };
        setDraft({ ...p, w: 0, h: 0 });
      }}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onPointerCancel={() => { drag.current = null; setDraft(null); }}
    >
      {locked.map((w, i) => (
        <div key={`x${i}`} className="cpdf__ffield cpdf__ffield--locked" style={pct(w)} title={`Existing field “${w.name}” (kept as is)`} aria-hidden="true">
          <span className="cpdf__ffield-tag">{w.name}</span>
        </div>
      ))}
      {props.map((p) => (
        <div key={p.id} className="cpdf__ffield cpdf__ffield--proposal" style={pct(p)} data-kind={p.kind} data-testid="form-proposal">
          <span className="cpdf__ffield-tag">{KIND_LABEL[p.kind]} · {p.name}</span>
          <span className="cpdf__ffield-acts">
            <button type="button" aria-label={`Add detected field ${p.name}`} title="Add this field" onPointerDown={(e) => e.stopPropagation()} onClick={() => fa.acceptProposal(p.id)}><Icon name="check" size={16} /></button>
            <button type="button" aria-label={`Dismiss detected field ${p.name}`} title="Dismiss" onPointerDown={(e) => e.stopPropagation()} onClick={() => fa.rejectProposal(p.id)}><Icon name="close" size={16} /></button>
          </span>
        </div>
      ))}
      {mine.map((f) => {
        const sel = f.id === fa.selectedId;
        return (
          <div
            key={f.id}
            className="cpdf__ffield"
            data-kind={f.kind}
            data-selected={sel ? 'true' : undefined}
            data-field-name={f.name}
            data-testid="form-field"
            style={pct(f)}
            tabIndex={0}
            role="button"
            aria-pressed={sel}
            aria-label={`${KIND_LABEL[f.kind]} “${f.name}”. Arrow keys move, Alt+arrows resize, Delete removes, ⌘D duplicates.`}
            onPointerDown={(e) => beginField(e, f.id, 'move')}
            onFocus={() => fa.setSelectedId(f.id)}
          >
            <FieldPreview f={f} />
            <span className="cpdf__ffield-tag">{f.name}{f.required ? ' *' : ''}</span>
            {sel && HANDLES.map((h) => (
              <span key={h} className="cpdf__ffield-h" data-h={h} aria-hidden="true" onPointerDown={(e) => beginField(e, f.id, h)} />
            ))}
          </div>
        );
      })}
      {draft && <div className="cpdf__ffield cpdf__ffield--draft" style={pct(draft)} />}
    </div>
  );
}

function FieldPreview({ f }: { f: DraftField }) {
  if (f.kind === 'checkbox') return <span className="cpdf__ffield-box" aria-hidden="true" />;
  if (f.kind === 'radio') {
    return (
      <span className="cpdf__ffield-radios" aria-hidden="true">
        {(f.options ?? []).map((o, i) => <span key={i}><i />{o}</span>)}
      </span>
    );
  }
  return (
    <span className="cpdf__ffield-kind" aria-hidden="true">
      <Icon name={KIND_ICON[f.kind]} size={16} />
      {f.kind === 'button' ? <span>{f.defaultValue || 'Reset form'}</span> : f.kind === 'signature' ? <span>Sign here</span> : null}
    </span>
  );
}

/** Field types as All-tools rows (the panel's "Add a field" section). */
export function fieldTypeItems(fa: FormAuthor, disabled: boolean, arm: (k: FieldKind) => void) {
  return FIELD_KINDS.map((k) => ({
    id: `ff-${k}`,
    label: KIND_LABEL[k],
    icon: KIND_ICON[k],
    active: fa.active && fa.placing === k,
    disabled,
    title: `${KIND_LABEL[k]} — click the page to place, or drag to size it`,
    onSelect: () => arm(k),
  }));
}

/** The panel body under the field types: detect · properties · tab order · save. */
export function FormAuthorPanel({
  fa,
  onDetect,
  currentPage,
}: {
  fa: FormAuthor;
  onDetect: (scope: 'page' | 'all') => void;
  currentPage: number;
}) {
  const sel = fa.selected;
  // Save / Discard live in the panel's sticky footer (chrome.tsx), so they
  // never scroll away; the selected field's properties come first.
  return (
    <div className="cpdf__fpanel">
      {fa.error && <p className="cpdf__fpanel-error" role="alert">{fa.error}</p>}
      {sel && <FieldProperties key={sel.id} fa={fa} f={sel} />}
      <section className="cpdf__tp-section" aria-label="Auto-detect">
        <h3 className="cpdf__tp-heading">Auto-detect</h3>
        <p className="cpdf__fpanel-hint">Finds blank lines, boxes and checkboxes and suggests named fields.</p>
        <div className="cpdf__fpanel-row">
          <button type="button" className="cpdf__btn" disabled={!!fa.busy} onClick={() => onDetect('page')}>Detect on page {currentPage}</button>
          <button type="button" className="cpdf__btn" disabled={!!fa.busy} onClick={() => onDetect('all')}>All pages</button>
        </div>
        {fa.proposals.length > 0 && (
          <div className="cpdf__fpanel-row" role="status">
            <span className="cpdf__fpanel-count">{fa.proposals.length} suggested</span>
            <button type="button" className="cpdf__btn cpdf__btn--primary" onClick={fa.acceptAll}>Add all</button>
            <button type="button" className="cpdf__btn" onClick={() => fa.setProposals([])}>Dismiss</button>
          </div>
        )}
      </section>
      <TabOrder fa={fa} />
    </div>
  );
}

/** Footer actions while authoring: Save N fields · Discard / Close. */
export function FormAuthorActions({ fa, onSave, onDiscard }: { fa: FormAuthor; onSave: () => void; onDiscard: () => void }) {
  return (
    <>
      <button type="button" className="cpdf__btn cpdf__btn--primary" disabled={!fa.fields.length || !!fa.busy} onClick={onSave} data-testid="form-save">
        {fa.busy === 'save' ? 'Saving…' : fa.fields.length ? `Save ${fa.fields.length} field${fa.fields.length === 1 ? '' : 's'}` : 'Save fields'}
      </button>
      <button type="button" className="cpdf__btn" disabled={!!fa.busy} onClick={onDiscard}>{fa.fields.length ? 'Discard' : 'Close'}</button>
    </>
  );
}

export { KIND_LABEL };

function Labeled({ label, children, htmlFor }: { label: string; children: ReactNode; htmlFor: string }) {
  return (
    <div className="cpdf__fprop">
      <label htmlFor={htmlFor}>{label}</label>
      {children}
    </div>
  );
}

/** Properties of the selected draft: name, required/read-only, default, options,
 *  font size, tooltip. Text inputs commit on blur/Enter (one undo step each). */
function FieldProperties({ fa, f }: { fa: FormAuthor; f: DraftField }) {
  const [name, setName] = useState(f.name);
  const [nameErr, setNameErr] = useState<string | null>(null);
  const [def, setDef] = useState(f.defaultValue ?? '');
  const [opts, setOpts] = useState((f.options ?? []).join('\n'));
  const [tip, setTip] = useState(f.tooltip ?? '');
  useEffect(() => setName(f.name), [f.name]);
  useEffect(() => setOpts((f.options ?? []).join('\n')), [f.options]);
  const id = (k: string) => `ffp-${f.id}-${k}`;
  const commitName = () => {
    const clean = sanitizeName(name);
    if (!clean) { setNameErr('A field needs a name.'); setName(f.name); return; }
    if (clean === f.name) { setNameErr(null); return; }
    const taken = fa.takenNames(f.id).map((n) => n.toLowerCase());
    if (taken.includes(clean.toLowerCase())) { setNameErr(`“${clean}” is already used — names must be unique.`); return; }
    setNameErr(null);
    fa.update(f.id, { name: clean });
  };
  const options = useMemo(() => (f.options ?? []).filter((o) => o.trim()), [f.options]);
  const enter = (fn: () => void) => (e: React.KeyboardEvent) => { if (e.key === 'Enter' && !(e.target instanceof HTMLTextAreaElement)) { e.preventDefault(); fn(); } };
  return (
    <section className="cpdf__tp-section cpdf__fprops" aria-label="Field properties">
      <h3 className="cpdf__tp-heading">
        <Icon name={KIND_ICON[f.kind]} size={16} /> {KIND_LABEL[f.kind]} properties
      </h3>
      <Labeled label="Name" htmlFor={id('name')}>
        <input id={id('name')} className="cpdf__input" value={name} aria-invalid={!!nameErr} aria-describedby={nameErr ? id('nameerr') : undefined} onChange={(e) => setName(e.target.value)} onBlur={commitName} onKeyDown={enter(commitName)} data-testid="form-prop-name" />
      </Labeled>
      {nameErr && <p id={id('nameerr')} className="cpdf__fpanel-error" role="alert">{nameErr}</p>}
      {f.kind !== 'button' && (
        <div className="cpdf__fprop-checks">
          <label><input type="checkbox" checked={!!f.required} onChange={(e) => fa.update(f.id, { required: e.target.checked })} /> Required</label>
          <label><input type="checkbox" checked={!!f.readOnly} onChange={(e) => fa.update(f.id, { readOnly: e.target.checked })} /> Read-only</label>
        </div>
      )}
      {hasOptions(f.kind) && (
        <Labeled label="Options (one per line)" htmlFor={id('opts')}>
          <textarea
            id={id('opts')}
            className="cpdf__input"
            rows={Math.min(6, Math.max(3, (f.options ?? []).length))}
            value={opts}
            onChange={(e) => setOpts(e.target.value)}
            onBlur={() => {
              const next = opts.split('\n').map((o) => o.trim()).filter(Boolean);
              const uniq = [...new Set(next)];
              if (uniq.join('\n') !== (f.options ?? []).join('\n')) {
                const keepDef = f.defaultValue && uniq.includes(f.defaultValue) ? f.defaultValue : undefined;
                fa.update(f.id, { options: uniq, defaultValue: keepDef });
              }
              setOpts(uniq.join('\n'));
            }}
            data-testid="form-prop-options"
          />
        </Labeled>
      )}
      {f.kind === 'checkbox' ? (
        <div className="cpdf__fprop-checks">
          <label><input type="checkbox" checked={f.defaultValue === 'checked'} onChange={(e) => fa.update(f.id, { defaultValue: e.target.checked ? 'checked' : undefined })} /> Checked by default</label>
        </div>
      ) : hasOptions(f.kind) ? (
        <Labeled label="Default" htmlFor={id('def')}>
          <select id={id('def')} className="cpdf__input" value={f.defaultValue ?? ''} onChange={(e) => fa.update(f.id, { defaultValue: e.target.value || undefined })}>
            <option value="">(none)</option>
            {options.map((o) => <option key={o} value={o}>{o}</option>)}
          </select>
        </Labeled>
      ) : f.kind !== 'signature' ? (
        <Labeled label={f.kind === 'button' ? 'Caption' : f.kind === 'date' ? 'Default (yyyy-mm-dd)' : 'Default value'} htmlFor={id('def')}>
          <input id={id('def')} className="cpdf__input" value={def} placeholder={f.kind === 'button' ? 'Reset form' : ''} onChange={(e) => setDef(e.target.value)} onBlur={() => def !== (f.defaultValue ?? '') && fa.update(f.id, { defaultValue: def || undefined })} onKeyDown={enter(() => def !== (f.defaultValue ?? '') && fa.update(f.id, { defaultValue: def || undefined }))} />
        </Labeled>
      ) : null}
      <details className="cpdf__tp-more cpdf__fprop-more">
      <summary>More options</summary>
      {hasFontSize(f.kind) && (
        <Labeled label="Font size" htmlFor={id('fs')}>
          <select id={id('fs')} className="cpdf__input" value={f.fontSize ?? 0} onChange={(e) => fa.update(f.id, { fontSize: Number(e.target.value) || undefined })}>
            <option value={0}>Auto</option>
            {[8, 9, 10, 11, 12, 14, 16, 18, 24].map((n) => <option key={n} value={n}>{n} pt</option>)}
          </select>
        </Labeled>
      )}
      <Labeled label="Tooltip" htmlFor={id('tip')}>
        <input id={id('tip')} className="cpdf__input" value={tip} placeholder="Shown on hover and read by screen readers" onChange={(e) => setTip(e.target.value)} onBlur={() => tip !== (f.tooltip ?? '') && fa.update(f.id, { tooltip: tip || undefined })} onKeyDown={enter(() => tip !== (f.tooltip ?? '') && fa.update(f.id, { tooltip: tip || undefined }))} />
      </Labeled>
      </details>
      <div className="cpdf__fpanel-row">
        <button type="button" className="cpdf__btn" onClick={() => fa.duplicate(f.id)} title="Duplicate (⌘D)"><Icon name="copy" size={16} />Duplicate</button>
        <button type="button" className="cpdf__btn" onClick={() => fa.remove(f.id)} title="Delete (Del) — ⌘Z brings it back"><Icon name="trash" size={16} />Delete</button>
      </div>
    </section>
  );
}

function TabOrder({ fa }: { fa: FormAuthor }) {
  if (!fa.fields.length) return null;
  return (
    <details className="cpdf__tp-section cpdf__tp-more" aria-label="Tab order">
      <summary>Tab order ({fa.fields.length})</summary>
      <ol className="cpdf__ftab" data-testid="form-taborder">
        {fa.fields.map((f, i) => (
          <li key={f.id} data-selected={f.id === fa.selectedId ? 'true' : undefined}>
            <button type="button" className="cpdf__ftab-name" onClick={() => fa.setSelectedId(f.id)} title={`Select ${f.name} (page ${f.pageIndex + 1})`}>
              <Icon name={KIND_ICON[f.kind]} size={16} />
              <span>{f.name}</span>
              <small>p{f.pageIndex + 1}</small>
            </button>
            <IconButton icon="chevron-up" label={`Move ${f.name} earlier`} disabled={i === 0} onClick={() => fa.reorder(f.id, -1)} />
            <IconButton icon="chevron-down" label={`Move ${f.name} later`} disabled={i === fa.fields.length - 1} onClick={() => fa.reorder(f.id, 1)} />
          </li>
        ))}
      </ol>
      <button type="button" className="cpdf__btn cpdf__ftab-auto" onClick={fa.autoOrder}>Order by position</button>
    </details>
  );
}

/** Render one page at low DPI → grayscale for the detector. */
export async function pageGray(blob: Blob): Promise<{ gray: Uint8Array; width: number; height: number }> {
  const img = await createImageBitmap(blob);
  const canvas = document.createElement('canvas');
  canvas.width = img.width;
  canvas.height = img.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) { img.close(); throw new Error('No 2D canvas available.'); }
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0);
  img.close();
  const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const { rgbaToGray } = await import('../tools/form-detect.ts');
  return { gray: rgbaToGray(data, canvas.width, canvas.height), width: canvas.width, height: canvas.height };
}

export { newId as newFormFieldId };
