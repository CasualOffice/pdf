// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

import { useEffect, useMemo, useRef, useState } from 'react';
import { EmptyState, Guide, Icon, markGuideDone, useModalDialog, type DemoName, type IllustrationName } from '@casualoffice/pdf';
import { TOOLS, CATEGORY_LABEL } from './registry';
import type { ToolContext, ToolDef } from './types';

/**
 * "All tools" — a categorised grid (iLovePDF home) that opens a tool's panel in
 * place. The open document is the input; results replace it or download.
 * Badge: everything runs on this device.
 */
/** What to do first in each tool — one plain, active-voice line. Tools that
 *  need an input before anything happens also get a spot illustration. */
const TOOL_GUIDE: Record<string, { hint: string; illustration?: IllustrationName; demo?: DemoName }> = {
  split: { hint: 'Choose how to split, check the files listed, then click Split.' },
  'remove-blank': { hint: 'Check the blank pages found, then remove them.' },
  'alternate-mix': { hint: 'Pick the second PDF, choose the order, then mix the pages.', illustration: 'organize' },
  'n-up': { hint: 'Choose how many pages per sheet, then make the sheets.' },
  booklet: { hint: 'Choose the sheet size and binding, then make the booklet.' },
  resize: { hint: 'Choose a page size and how to fit the content, then resize.' },
  'pdf-to-images': { hint: 'Pick a format and quality, then convert.' },
  'images-to-pdf': { hint: 'Choose or drop images, put them in order, then click Create PDF.', illustration: 'images' },
  'scan-to-pdf': { hint: 'Use your camera or pick photos of the pages. Each photo becomes a page.', illustration: 'scan' },
  rotate: { hint: 'Pick the pages and a direction, then rotate.' },
  crop: { hint: 'Choose the area to keep on the page, then crop.' },
  'page-numbers': { hint: 'Choose where the numbers go and how they look, then number the pages.' },
  attachments: { hint: 'Add files to attach, or save the ones already inside this PDF.', illustration: 'attachments' },
  flatten: { hint: 'Choose what to flatten, then click Flatten.' },
  properties: { hint: 'Edit the title and author, or remove hidden data, then save.' },
  compress: { hint: 'Pick a level — Recommended suits most files — then compress.' },
  compare: { hint: 'Choose the other version of this PDF, then click Compare.', illustration: 'compare', demo: 'compare' },
  protect: { hint: 'Type a password twice, then protect and download.', illustration: 'protect' },
  unlock: { hint: 'Type the file’s password, then unlock it.', illustration: 'protect' },
};

/** Steps for a hub tool: options → run → result. Watches the panel for its
 *  result box (`.tool-result`) so the indicator advances on success. */
function HubToolGuide({ tool, busy, panelRef }: { tool: ToolDef; busy: boolean; panelRef: React.RefObject<HTMLDivElement> }) {
  const [hasResult, setHasResult] = useState(false);
  useEffect(() => {
    const el = panelRef.current;
    if (!el) return;
    const check = () => {
      const r = !!el.querySelector('.tool-result[role="status"]');
      setHasResult(r);
      if (r) markGuideDone(`hub-${tool.id}`);
    };
    check();
    const mo = new MutationObserver(check);
    mo.observe(el, { childList: true, subtree: true });
    return () => mo.disconnect();
  }, [panelRef, tool.id]);
  const g = TOOL_GUIDE[tool.id] ?? { hint: tool.description };
  return (
    <Guide
      id={`hub-${tool.id}`}
      steps={['Choose options', 'Run', 'Save the result']}
      current={hasResult ? 2 : busy ? 1 : 0}
      hint={hasResult ? undefined : g.hint}
      illustration={g.illustration}
      demo={g.demo}
    />
  );
}

export function ToolsHub({ ctx, hasDocument, initialTool, onClose }: { ctx: ToolContext; hasDocument: boolean; initialTool?: string; onClose: () => void }) {
  const [active, setActive] = useState<ToolDef | null>(() => TOOLS.find((t) => t.id === initialTool) ?? null);
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState('');
  const abortRef = useRef<AbortController>(new AbortController());
  const dialogRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const busyRef = useRef(busy);
  busyRef.current = busy;
  // Keep the ref in step immediately, so a tool that clears busy and then closes works.
  const setToolBusy = (b: boolean) => { busyRef.current = b; setBusy(b); };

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

  const [input, setInput] = useState<Uint8Array | undefined>(undefined);
  const openTool = (id: string, bytes?: Uint8Array) => {
    const t = TOOLS.find((x) => x.id === id);
    if (!t) return;
    leave();
    setInput(bytes);
    setActive(t);
  };
  const ctxWithClose: ToolContext = { ...ctx, close, openTool };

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
          {active?.runsOn === 'converter' ? (
            <span className="tools-hub__local" title="Runs in the desktop app or on your own conversion server — never a third party">
              <Icon name="shield" size={16} /> Your own converter
            </span>
          ) : (
            <span className="tools-hub__local" title="Files are processed in your browser and never uploaded">
              <Icon name="shield" size={16} /> Runs on this device
            </span>
          )}
          <button type="button" className="tools-hub__close" onClick={close} disabled={busy} aria-label="Close">
            <Icon name="close" size={20} />
          </button>
        </div>
        {active ? (
          <div className="tools-hub__panel" ref={panelRef}>
            <HubToolGuide key={active.id} tool={active} busy={busy} panelRef={panelRef} />
            <active.Panel key={active.id} ctx={ctxWithClose} signal={abortRef.current.signal} setBusy={setToolBusy} input={input} />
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
            {groups.length === 0 && (
              <EmptyState illustration="tools" testId="empty-tools" title={`No tool matches “${query}”`} hint="Try another word, like split, compress or sign." />
            )}
            {groups.map(({ c, tools }) => (
              <section key={c} className="tools-hub__group" aria-label={CATEGORY_LABEL[c]}>
                <h3 className="tools-hub__cat">{CATEGORY_LABEL[c]}</h3>
                <div className="tools-hub__grid">
                  {tools.map((t) => {
                    const disabled = !hasDocument && !t.noDocument;
                    return (
                      <button key={t.id} type="button" className="tools-hub__card" disabled={disabled} title={disabled ? 'Open a PDF first' : undefined} onClick={() => { setInput(undefined); setActive(t); }}>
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
