// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

import { useMemo, useRef, useState } from 'react';
import { Icon, useModalDialog } from '@casualoffice/pdf';
import { TOOLS, CATEGORY_LABEL } from './registry';
import type { ToolContext, ToolDef } from './types';

/**
 * "All tools" — a categorised grid (iLovePDF home) that opens a tool's panel in
 * place. The open document is the input; results replace it or download.
 * Badge: everything runs on this device.
 */
export function ToolsHub({ ctx, hasDocument, initialTool, onClose }: { ctx: ToolContext; hasDocument: boolean; initialTool?: string; onClose: () => void }) {
  const [active, setActive] = useState<ToolDef | null>(() => TOOLS.find((t) => t.id === initialTool) ?? null);
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState('');
  const abortRef = useRef<AbortController>(new AbortController());
  const dialogRef = useRef<HTMLDivElement>(null);
  const busyRef = useRef(busy);
  busyRef.current = busy;

  const leave = () => {
    abortRef.current.abort();
    abortRef.current = new AbortController();
    setBusy(false);
  };
  const close = () => { if (busyRef.current) return; leave(); onClose(); };
  const closeRef = useRef(close);
  closeRef.current = close;

  // Shared dialog behaviour; Esc inside a tool goes back to the grid first.
  useModalDialog(dialogRef, {
    onClose: () => closeRef.current(),
    onEscape: () => { if (activeRef.current && !initialTool) { leave(); setActive(null); } else closeRef.current(); },
    busy,
  });
  const activeRef = useRef(active);
  activeRef.current = active;

  const groups = useMemo(() => {
    const q = query.trim().toLowerCase();
    // Batch has its own banner above the grid; it shows as a card only in search results.
    const list = TOOLS.filter((t) => (q ? `${t.title} ${t.description}`.toLowerCase().includes(q) : t.id !== 'batch'));
    return (Object.keys(CATEGORY_LABEL) as ToolDef['category'][]).map((c) => ({ c, tools: list.filter((t) => t.category === c) })).filter((g) => g.tools.length);
  }, [query]);

  const ctxWithClose: ToolContext = { ...ctx, close };

  return (
    <div className="dialog__scrim" role="presentation" onClick={close}>
      <div ref={dialogRef} className={`dialog tools-hub${active?.id === 'batch' ? ' tools-hub--wide' : ''}`} role="dialog" aria-modal="true" aria-labelledby="tools-hub-title" onClick={(e) => e.stopPropagation()}>
        <div className="tools-hub__head">
          {active && !initialTool && (
            <button type="button" className="tools-hub__back" onClick={() => { if (!busy) { leave(); setActive(null); } }} disabled={busy} aria-label="All tools">
              <Icon name="chevron-left" size={20} />
            </button>
          )}
          <h2 id="tools-hub-title" className="dialog__title">{active ? active.title : 'All tools'}</h2>
          <span className="tools-hub__local" title="Files are processed in your browser and never uploaded">
            <Icon name="shield" size={16} /> Runs on this device
          </span>
          <button type="button" className="tools-hub__close" onClick={close} disabled={busy} aria-label="Close">
            <Icon name="close" size={20} />
          </button>
        </div>
        {active ? (
          <div className="tools-hub__panel">
            <active.Panel ctx={ctxWithClose} signal={abortRef.current.signal} setBusy={setBusy} />
          </div>
        ) : (
          <div className="tools-hub__body">
            {!query && (
              <button type="button" className="tools-hub__batch" onClick={() => setActive(TOOLS.find((t) => t.id === 'batch') ?? null)}>
                <span className="tools-hub__icon"><Icon name="layers" size={20} /></span>
                <span><strong>Batch: many files at once</strong> — run a tool or an Action (e.g. OCR → Compress → Page numbers) on a whole folder of PDFs.</span>
                <Icon name="chevron-right" size={20} />
              </button>
            )}
            <input className="tools-hub__search" type="search" placeholder="Search tools" aria-label="Search tools" value={query} onChange={(e) => setQuery(e.target.value)} />
            {groups.length === 0 && <p className="tools-hub__empty">No tool matches “{query}”.</p>}
            {groups.map(({ c, tools }) => (
              <section key={c} className="tools-hub__group" aria-label={CATEGORY_LABEL[c]}>
                <h3 className="tools-hub__cat">{CATEGORY_LABEL[c]}</h3>
                <div className="tools-hub__grid">
                  {tools.map((t) => {
                    const disabled = !hasDocument && !t.noDocument;
                    return (
                      <button key={t.id} type="button" className="tools-hub__card" disabled={disabled} title={disabled ? 'Open a PDF first' : undefined} onClick={() => setActive(t)}>
                        <span className="tools-hub__icon"><Icon name={t.icon as never} size={20} /></span>
                        <span className="tools-hub__name">{t.title}</span>
                        <span className="tools-hub__desc">{t.description}</span>
                      </button>
                    );
                  })}
                </div>
              </section>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
