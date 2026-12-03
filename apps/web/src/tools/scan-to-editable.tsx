// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * Convert scan → editable PDF (on device, PaddleOCR).
 *  - Recreate as digital document (recommended): pages straightened, turned
 *    upright, ordered, and re-typeset as a clean born-digital PDF (real text
 *    with proper wrapping, tables, signatures/logos as images). Review step:
 *    original vs recreated per page, rotate / remove / reorder pages, the words
 *    to double-check — then Open in editor / Download.
 *  - Keep original look: the scan stays as the background with the ink of the
 *    recognised words erased and redrawn as real, editable text.
 *  - Searchable image: the scan untouched + an invisible text layer.
 */
import { useEffect, useRef, useState } from 'react';
import type { AnalyzedPage, AnalyzeResult, ConvertResult } from '@casualoffice/pdf/ocr/convert';
import { parsePageRange } from '@casualoffice/pdf/tools/pageedit-util';
import type { ToolDef, ToolPanelProps } from './types';
import { ErrorBox, ResultBox, plainError } from './pageedit-ui';
import { CancellableProgress, plural, useToolRun, type RunProgress } from './run-ui';
import { TableActions, TablePreview, downloadText } from './table-actions';
import './scan-editable.css';

type Mode = 'recreate' | 'original' | 'searchable';
type Rot = 0 | 90 | 180 | 270;

const mb = (n: number) => `${(n / 1e6).toFixed(1)} MB`;
function downloadLabel(done: number, total: number) {
  return `Downloading the text-recognition model (first time only) — ${mb(done)}${total ? ` of ${mb(total)}` : ''}`;
}
const STEP: Record<string, string> = {
  render: 'reading',
  straighten: 'straightening',
  orient: 'finding which way up it is',
  recognize: 'recognizing text',
  layout: 'analyzing the layout',
  rebuild: 'rebuilding',
};

function Option({ name, value, current, onChange, label, hint, badge }: { name: string; value: Mode; current: Mode; onChange: (v: Mode) => void; label: string; hint: string; badge?: string }) {
  return (
    <label className="tool-option">
      <input type="radio" name={name} value={value} checked={current === value} onChange={() => onChange(value)} />
      <span>
        {label} {badge && <span className="tool-option__badge">{badge}</span>}
        <span className="tool-option__hint">{hint}</span>
      </span>
    </label>
  );
}

function ScanToEditablePanel({ ctx, signal, setBusy, input }: ToolPanelProps) {
  const [bytes, setBytes] = useState<Uint8Array | null>(input ?? null);
  const [pageCount, setPageCount] = useState(input ? 0 : ctx.pageCount);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>('recreate');
  const [scope, setScope] = useState<'all' | 'range'>('all');
  const [range, setRange] = useState('');
  const [markUnsure, setMarkUnsure] = useState(true);
  const run = useToolRun<{ kind: 'analysis'; value: AnalyzeResult } | { kind: 'convert'; value: ConvertResult }>(signal, setBusy, 'The conversion failed. Check your connection (the recognizer downloads once) and try again.');
  // Review state (Recreate).
  const [pages, setPages] = useState<AnalyzedPage[] | null>(null);
  const [previews, setPreviews] = useState<Record<string, string>>({});
  const [reworking, setReworking] = useState<string | null>(null);
  const [building, setBuilding] = useState<RunProgress | null>(null);
  const [buildError, setBuildError] = useState<string | null>(null);
  const urls = useRef<string[]>([]);
  useEffect(() => () => urls.current.forEach((u) => URL.revokeObjectURL(u)), []);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const b = input ?? (await ctx.getBytes());
        if (!alive) return;
        setBytes(b);
        if (input) {
          const { PDFDocument } = await import('pdf-lib');
          const d = await PDFDocument.load(b, { ignoreEncryption: true, updateMetadata: false });
          if (alive) setPageCount(d.getPageCount());
        }
      } catch (e) {
        if (alive) setLoadError(plainError(e, 'The document couldn’t be read.'));
      }
    })();
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Recreated previews, one page at a time, after analysis / any change.
  useEffect(() => {
    if (!pages) return;
    let alive = true;
    (async () => {
      const { buildDigitalPdf, renderPreview } = await import('@casualoffice/pdf/ocr/convert');
      for (const p of pages) {
        if (!alive) return;
        if (previews[p.id]) continue;
        try {
          const { bytes: one } = await buildDigitalPdf([p], { markUnsure: true });
          const blob = await renderPreview(one, 0, 360);
          const url = URL.createObjectURL(blob);
          urls.current.push(url);
          if (alive) setPreviews((cur) => ({ ...cur, [p.id]: url }));
        } catch (e) {
          console.error('[recreate preview]', e);
        }
      }
    })();
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pages]);

  const pageList = (): number[] | null => {
    if (scope === 'all') return Array.from({ length: pageCount }, (_, i) => i);
    try {
      return parsePageRange(range, pageCount).map((p) => p - 1);
    } catch (e) {
      run.setError(plainError(e, 'Check the page range, for example 1-3, 5.'));
      return null;
    }
  };

  const progressLabel = (p: { stage: string; done: number; total: number; page?: number; step?: string }, total: number): RunProgress => {
    if (p.stage === 'download') return { label: downloadLabel(p.done, p.total), value: p.total ? p.done / p.total : undefined };
    if (p.stage === 'save' || p.stage === 'build') return { label: 'Writing the PDF…', value: 1 };
    const label = p.page ? `Page ${p.page} — ${STEP[p.step ?? ''] ?? 'working'}… (${Math.min(p.done + 1, total)} of ${total})` : 'Finishing…';
    return { label, value: total ? p.done / total : undefined };
  };

  const start = () => {
    if (!bytes) return;
    const list = pageList();
    if (!list) return;
    if (!list.length) { run.setError('Choose at least one page.'); return; }
    if (mode === 'recreate') {
      setPages(null);
      void run.start('Preparing…', async (sig, report) => {
        const { analyzeScan } = await import('@casualoffice/pdf/ocr/convert');
        const value = await analyzeScan(bytes, { pages: list, signal: sig, onProgress: (p) => report(progressLabel(p, list.length)) });
        if (!value.pages.length) throw new Error('No text or pictures were found on these pages.');
        setPages(value.pages);
        setPreviews({});
        return { kind: 'analysis' as const, value };
      });
    } else {
      void run.start('Preparing…', async (sig, report) => {
        const { convertScannedPdf } = await import('@casualoffice/pdf/ocr/convert');
        const value = await convertScannedPdf(bytes, { mode: mode === 'original' ? 'editable' : 'searchable', pages: list, markUnsure, signal: sig, onProgress: (p) => report(progressLabel(p, list.length)) });
        if (!value.pages.length) throw new Error(value.skipped.length ? 'These pages already have real text — there is nothing to convert.' : 'No text was found on these pages.');
        return { kind: 'convert' as const, value };
      });
    }
  };

  const rotate = async (p: AnalyzedPage, delta: 90 | -90) => {
    if (!bytes || reworking) return;
    setReworking(p.id);
    setBuildError(null);
    try {
      const { analyzeScan } = await import('@casualoffice/pdf/ocr/convert');
      const rot = (((p.rotation + delta) % 360) + 360) % 360 as Rot;
      const r = await analyzeScan(bytes, { pages: [p.source], forceRotation: new Map([[p.source, rot]]), reorder: false, dropBlank: false, signal });
      setPages((cur) => {
        if (!cur) return cur;
        const i = cur.findIndex((x) => x.source === p.source);
        const rest = cur.filter((x) => x.source !== p.source);
        rest.splice(Math.max(0, i), 0, ...r.pages);
        return rest;
      });
    } catch (e) {
      setBuildError(plainError(e, 'That page couldn’t be turned. Try again.'));
    } finally {
      setReworking(null);
    }
  };
  // Table export helpers (loaded with the converter).
  const [exp, setExp] = useState<typeof import('@casualoffice/pdf/ocr/convert') | null>(null);
  useEffect(() => {
    if (pages && !exp) void import('@casualoffice/pdf/ocr/convert').then(setExp);
  }, [pages, exp]);
  const toggleGrid = (p: AnalyzedPage, ti: number, on: boolean) => setPages((cur) => cur && cur.map((x) => {
    if (x.id !== p.id) return x;
    let n = -1;
    const blocks = x.blocks.map((b) => (b.kind === 'table' && ++n === ti ? { ...b, grid: { ...b.grid, gridLines: on } } : b));
    // A new id re-renders its preview.
    return { ...x, blocks, id: `${x.id.replace(/~g\d+$/, '')}~g${Date.now()}` };
  }));
  const move = (i: number, d: -1 | 1) => setPages((cur) => {
    if (!cur) return cur;
    const j = i + d;
    if (j < 0 || j >= cur.length) return cur;
    const next = cur.slice();
    [next[i], next[j]] = [next[j], next[i]];
    return next;
  });
  const remove = (i: number) => setPages((cur) => (cur ? cur.filter((_, k) => k !== i) : cur));

  const create = async (then: 'open' | 'download') => {
    if (!pages?.length) return;
    setBuildError(null);
    setBuilding({ label: 'Typesetting the document…' });
    setBusy(true);
    try {
      const { buildDigitalPdf } = await import('@casualoffice/pdf/ocr/convert');
      const { bytes: out, report } = await buildDigitalPdf(pages, { markUnsure, onProgress: (p) => setBuilding({ label: `Typesetting page ${Math.min(p.done + 1, p.total)} of ${p.total}…`, value: p.done / Math.max(1, p.total) }) });
      const summary = `Recreated ${plural(report.pages, 'page')} as a digital document${report.flagged.length ? ` — ${plural(report.flagged.length, 'word')} to check (marked with notes)` : ''}.`;
      if (then === 'download') {
        ctx.download(out, `${ctx.baseName}-editable.pdf`);
        ctx.notify?.(summary);
      } else {
        ctx.replaceDocument(out);
        ctx.notify?.(summary, { kind: 'success' });
        setBusy(false); // the hub won't close while a tool reports busy
        ctx.close();
      }
    } catch (e) {
      setBuildError(plainError(e, 'The document couldn’t be created. Please try again.'));
    } finally {
      setBuilding(null);
      setBusy(false);
    }
  };

  if (loadError) return <div className="tool-panel"><ErrorBox message={loadError} /></div>;

  // ── Keep original look / Searchable: result.
  if (run.phase === 'done' && run.result?.kind === 'convert') {
    const r = run.result.value;
    const editable = r.mode === 'editable';
    return (
      <div className="tool-panel">
        <ResultBox ctx={ctx} bytes={r.bytes} fileName={`${ctx.baseName}-${editable ? 'editable' : 'searchable'}.pdf`} onReset={run.reset}>
          <span data-testid="scan-editable-result">
            {editable
              ? <>Converted {plural(r.pages.length, 'page')}: {plural(r.words, 'word')} are now real text you can edit{r.fonts.length ? ` (${r.fonts.join(', ')})` : ''}.</>
              : <>Made {plural(r.pages.length, 'page')} searchable ({plural(r.lines, 'line')} of text recognized).</>}
            {r.skipped.length > 0 && <> {plural(r.skipped.length, 'page')} already had real text and {r.skipped.length === 1 ? 'was' : 'were'} left as {r.skipped.length === 1 ? 'it is' : 'they are'}.</>}
          </span>
          {editable && r.unsure.length > 0 && (
            <details className="scanedit-review" data-testid="scan-editable-unsure">
              <summary>{plural(r.unsure.length, 'word')} kept as image because the recognizer was unsure{markUnsure ? ' (marked with a note)' : ''}</summary>
              <ul className="pe-list">{r.unsure.slice(0, 50).map((u, i) => <li key={i}>Page {u.pageIndex + 1}: “{u.text}” ({Math.round(u.score * 100)}%)</li>)}</ul>
            </details>
          )}
        </ResultBox>
      </div>
    );
  }

  // ── Recreate: review.
  if (pages && run.phase === 'done' && run.result?.kind === 'analysis') {
    const a = run.result.value;
    const flagged = pages.flatMap((p, i) => p.flagged.map((f) => ({ ...f, page: i + 1 })));
    const notes = [
      a.reordered ? 'Pages were put in order by their page numbers.' : '',
      a.dropped.length ? `${plural(a.dropped.length, 'blank page')} left out.` : '',
    ].filter(Boolean);
    return (
      <div className="tool-panel scanedit">
        <p className="pe-summary" data-testid="recreate-summary">
          {plural(pages.length, 'page')} ready. Check each page, then create the document. {notes.join(' ')}
        </p>
        <ol className="scanedit-pages" aria-label="Pages to recreate, in order">
          {pages.map((p, i) => {
            const badges = [
              p.rotation ? `Turned ${p.rotation}°` : '',
              p.perspective ? 'Straightened' : '',
              p.skew ? `Deskewed ${Math.abs(p.skew)}°` : '',
              p.half !== undefined ? (p.half ? 'Right half of a spread' : 'Left half of a spread') : '',
            ].filter(Boolean);
            return (
              <li key={p.id} className="scanedit-page" data-testid="recreate-page" data-rotation={p.rotation}>
                <div className="scanedit-pair">
                  <figure>
                    <img src={p.thumb} alt={`Page ${i + 1}, original`} />
                    <figcaption>Original</figcaption>
                  </figure>
                  <figure>
                    {previews[p.id] ? <img src={previews[p.id]} alt={`Page ${i + 1}, recreated`} data-testid="recreate-preview" /> : <div className="scanedit-wait" role="status">Preparing preview…</div>}
                    <figcaption>Recreated</figcaption>
                  </figure>
                </div>
                <div className="scanedit-side">
                  <strong>Page {i + 1}</strong>
                  {badges.length > 0 && <span className="pe-muted">{badges.join(' · ')}</span>}
                  <span className="pe-muted">{plural(p.words, 'word')}{p.figures.length ? `, ${plural(p.figures.length, 'picture')}` : ''}{p.flagged.length ? `, ${p.flagged.length} to check` : ''}</span>
                  <div className="pe-row">
                    <button type="button" className="signdlg__btn" disabled={!!reworking} onClick={() => void rotate(p, -90)} aria-label={`Turn page ${i + 1} left`}>↺</button>
                    <button type="button" className="signdlg__btn" disabled={!!reworking} onClick={() => void rotate(p, 90)} aria-label={`Turn page ${i + 1} right`}>↻</button>
                    <button type="button" className="signdlg__btn" disabled={i === 0} onClick={() => move(i, -1)} aria-label={`Move page ${i + 1} up`}>↑</button>
                    <button type="button" className="signdlg__btn" disabled={i === pages.length - 1} onClick={() => move(i, 1)} aria-label={`Move page ${i + 1} down`}>↓</button>
                    <button type="button" className="signdlg__btn" disabled={pages.length === 1} onClick={() => remove(i)} aria-label={`Remove page ${i + 1}`}>Remove</button>
                  </div>
                  {reworking === p.id && <span className="pe-muted" role="status">Turning the page…</span>}
                </div>
                {exp && exp.tablesOfPages([p]).map((t, ti) => {
                  const grid = p.blocks.filter((b) => b.kind === 'table')[ti] as Extract<AnalyzedPage['blocks'][number], { kind: 'table' }>;
                  const et = { ...t, page: i + 1 };
                  const label = `Page ${i + 1}, table ${t.index}`;
                  return (
                    <div key={ti} className="scanedit-table" data-testid="recreate-table" data-inferred={t.inferred}>
                      <strong>Table {t.index}</strong>{' '}
                      <span className="pe-muted">{t.rows.length} × {t.rows[0]?.length ?? 0}{t.inferred ? ' · found from the layout (no ruling lines)' : ' · ruled'}</span>
                      <TablePreview t={et} max={4} />
                      {t.inferred && (
                        <label className="pe-check">
                          <input type="checkbox" checked={grid.grid.gridLines !== false} onChange={(e) => toggleGrid(p, ti, e.target.checked)} aria-label={`Add grid lines to ${label}`} />
                          Add grid lines <span className="pe-muted">— off keeps the borderless look</span>
                        </label>
                      )}
                      <TableActions ctx={ctx} t={et} base={ctx.baseName} label={label} />
                    </div>
                  );
                })}
              </li>
            );
          })}
        </ol>
        {exp && (
          <div className="pe-row" role="group" aria-label="Export">
            <button type="button" className="signdlg__btn" disabled={!exp.tablesOfPages(pages).length} onClick={() => ctx.download(exp.tablesZip(ctx.baseName, exp.tablesOfPages(pages)), `${ctx.baseName}-tables.zip`)}>
              Export tables (.zip of CSV)
            </button>
            <button type="button" className="signdlg__btn" onClick={() => downloadText(ctx, exp.pagesToMarkdown(pages), `${ctx.baseName}.md`, 'text/markdown')}>
              Export as Markdown
            </button>
          </div>
        )}
        {flagged.length > 0 && (
          <details className="scanedit-review" data-testid="recreate-flagged">
            <summary>{plural(flagged.length, 'word')} to double-check — the recognizer wasn’t sure. They’re marked with a note in the document.</summary>
            <ul className="pe-list">{flagged.slice(0, 80).map((f, i) => <li key={i}>Page {f.page}: “{f.text}” ({Math.round(f.score * 100)}%)</li>)}</ul>
          </details>
        )}
        <label className="pe-check">
          <input type="checkbox" checked={markUnsure} onChange={(e) => setMarkUnsure(e.target.checked)} />
          Mark words to check with a note
        </label>
        {buildError && <ErrorBox message={buildError} />}
        {building && <CancellableProgress progress={building} onCancel={() => setBuilding(null)} />}
        <div className="tool-actions">
          <button type="button" className="signdlg__btn" onClick={() => { setPages(null); run.reset(); }} disabled={!!building}>Back</button>
          <button type="button" className="signdlg__btn" onClick={() => void create('download')} disabled={!!building || !!reworking}>Download</button>
          <button type="button" className="signdlg__btn signdlg__btn--primary" onClick={() => void create('open')} disabled={!!building || !!reworking} autoFocus>
            Open in editor
          </button>
        </div>
      </div>
    );
  }

  // ── Options.
  return (
    <div className="tool-panel">
      <fieldset className="pe-fieldset" disabled={run.phase === 'working'}>
        <legend className="pe-legend">Convert to</legend>
        <div className="tool-options scanedit-modes">
          <Option name="scanedit-mode" value="recreate" current={mode} onChange={setMode} label="Recreate as digital document" badge="Recommended" hint="Straightens and turns pages upright, then rebuilds them as a clean PDF: real text that wraps, tables, and signatures or logos as pictures." />
          <Option name="scanedit-mode" value="original" current={mode} onChange={setMode} label="Keep original look" hint="The scan stays as it is, but its words become real text you can select and edit." />
          <Option name="scanedit-mode" value="searchable" current={mode} onChange={setMode} label="Searchable image" hint="The scan isn’t changed; an invisible text layer makes it searchable." />
        </div>
      </fieldset>
      <fieldset className="pe-fieldset" disabled={run.phase === 'working'}>
        <legend className="pe-legend">Pages</legend>
        <div className="pe-radios">
          <label className="pe-radio"><input type="radio" name="scanedit-scope" checked={scope === 'all'} onChange={() => setScope('all')} /> All pages{pageCount ? ` (${pageCount})` : ''}</label>
          <label className="pe-radio"><input type="radio" name="scanedit-scope" checked={scope === 'range'} onChange={() => setScope('range')} /> Pages</label>
          <input className="pe-input pe-input--range" aria-label="Page range, for example 1-3, 5" placeholder="e.g. 1-3, 5" value={range} onChange={(e) => { setRange(e.target.value); setScope(e.target.value.trim() ? 'range' : 'all'); }} />
        </div>
      </fieldset>
      <p className="pe-muted">Languages: detected automatically. Everything runs on this device; the recognizer (about 21 MB) downloads the first time.</p>
      {mode !== 'searchable' && (
        <label className="pe-check">
          <input type="checkbox" checked={markUnsure} onChange={(e) => setMarkUnsure(e.target.checked)} disabled={run.phase === 'working'} />
          Mark words the recognizer isn’t sure of with a note
        </label>
      )}
      {mode !== 'searchable' && <p className="pe-muted">The converted file is rewritten, so any digital signatures in it won’t stay valid.</p>}
      {run.error && <ErrorBox message={run.error} onRetry={start} />}
      {run.phase === 'working' && run.progress && <CancellableProgress progress={run.progress} onCancel={run.cancel} />}
      <div className="tool-actions">
        <button type="button" className="signdlg__btn signdlg__btn--primary" onClick={start} disabled={!bytes || run.phase === 'working'} data-testid="scan-editable-start">
          {mode === 'recreate' ? 'Analyze pages' : 'Convert'}
        </button>
      </div>
    </div>
  );
}

export const tool: ToolDef = {
  id: 'scan-to-editable',
  title: 'Convert scan to editable PDF',
  description: 'Turn scans and photos of documents into real, editable text',
  icon: 'scan',
  category: 'convert',
  Panel: ScanToEditablePanel,
};
