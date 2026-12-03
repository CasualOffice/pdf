// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * Images → PDF: pick or drop JPG / PNG / WebP (anything the browser decodes),
 * reorder by drag or keyboard (Alt+←/→, or Alt+↑/↓), rotate per image, choose
 * page size / orientation / margin, then one PDF or one PDF per image. Works with
 * no document open. JPEG/PNG embed without re-encoding.
 */
import { useEffect, useRef, useState, type DragEvent, type KeyboardEvent } from 'react';
import { Icon } from '@casualoffice/pdf';
import type { ToolDef, ToolPanelProps } from './types';
import './image-tools.css';

type Engine = typeof import('@casualoffice/pdf/tools/images-to-pdf');
type Prepared = import('@casualoffice/pdf/tools/images-to-pdf').PreparedImage;
type Rotation = 0 | 90 | 180 | 270;
type PageSize = 'fit' | 'a4' | 'letter';
type Orientation = 'portrait' | 'landscape' | 'auto';
type Margin = 'none' | 'small' | 'big';

const loadEngine = () => import('@casualoffice/pdf/tools/images-to-pdf');
const ACCEPT = 'image/jpeg,image/png,image/webp,image/gif,image/bmp,image/avif,.jpg,.jpeg,.png,.webp,.gif,.bmp,.avif';
const BIG_TOTAL = 300 * 1024 * 1024;

interface Item {
  id: number;
  name: string;
  size: number;
  url: string;
  rotation: Rotation;
  prepared: Prepared | null;
  error: string | null;
}

let nextId = 1;

function Radio<T extends string>({ name, value, current, onChange, label, hint, badge, disabled }: { name: string; value: T; current: T; onChange: (v: T) => void; label: string; hint?: string; badge?: string; disabled?: boolean }) {
  return (
    <label className="tool-option">
      <input type="radio" name={name} value={value} checked={current === value} onChange={() => onChange(value)} disabled={disabled} />
      <span>
        {label} {badge && <span className="tool-option__badge">{badge}</span>}
        {hint && <span className="tool-option__hint">{hint}</span>}
      </span>
    </label>
  );
}

const fmt = (n: number) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

function ImagesToPdfPanel({ ctx, signal, setBusy }: ToolPanelProps) {
  const [items, setItems] = useState<Item[]>([]);
  const [pageSize, setPageSize] = useState<PageSize>('a4');
  const [orientation, setOrientation] = useState<Orientation>('auto');
  const [margin, setMargin] = useState<Margin>('none');
  const [output, setOutput] = useState<'one' | 'each'>('one');
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [result, setResult] = useState<{ blob: Blob; fileName: string; pdf: Uint8Array | null; pages: number } | null>(null);
  const [dropOver, setDropOver] = useState(false);
  const [dragId, setDragId] = useState<number | null>(null);
  const [overId, setOverId] = useState<number | null>(null);
  const [announce, setAnnounce] = useState('');
  const engineRef = useRef<Promise<Engine> | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLOListElement>(null);
  const runRef = useRef<AbortController | null>(null);
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const engine = () => (engineRef.current ??= loadEngine());

  // Any option change invalidates a finished result (the user re-creates).
  useEffect(() => { setResult(null); }, [pageSize, orientation, margin, output]);

  useEffect(() => {
    void engine();
    return () => {
      runRef.current?.abort();
      for (const it of itemsRef.current) URL.revokeObjectURL(it.url);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const addFiles = async (files: FileList | File[]) => {
    const list = Array.from(files);
    if (!list.length) return;
    setResult(null);
    setError(null);
    const added: Item[] = list.map((f) => ({ id: nextId++, name: f.name || 'image', size: f.size, url: URL.createObjectURL(f), rotation: 0, prepared: null, error: null }));
    setItems((cur) => [...cur, ...added]);
    setAnnounce(`Added ${added.length} image${added.length === 1 ? '' : 's'}.`);
    const eng = await engine();
    // Read sequentially: a batch of 50 phone photos shouldn't decode all at once.
    for (let k = 0; k < added.length; k++) {
      const it = added[k];
      let patch: Partial<Item>;
      try {
        patch = { prepared: await eng.prepareImage(list[k], it.name) };
      } catch (e) {
        patch = { error: e instanceof eng.ImageReadError ? e.message : 'This file isn’t an image your browser can read.' };
      }
      setItems((cur) => cur.map((x) => (x.id === it.id ? { ...x, ...patch } : x)));
    }
  };

  const move = (id: number, to: number, focus = false) => {
    setItems((cur) => {
      const from = cur.findIndex((x) => x.id === id);
      const t = Math.max(0, Math.min(cur.length - 1, to));
      if (from < 0 || from === t) return cur;
      const next = cur.slice();
      const [it] = next.splice(from, 1);
      next.splice(t, 0, it);
      setAnnounce(`${it.name} moved to position ${t + 1} of ${next.length}.`);
      return next;
    });
    setResult(null);
    if (focus) setTimeout(() => listRef.current?.querySelector<HTMLElement>(`[data-id="${id}"]`)?.focus(), 0);
  };
  const rotate = (id: number, dir: 1 | -1) => {
    setItems((cur) => cur.map((x) => (x.id === id ? { ...x, rotation: (((x.rotation + dir * 90) % 360) + 360) % 360 as Rotation } : x)));
    setResult(null);
  };
  const remove = (id: number) => {
    const idx = itemsRef.current.findIndex((x) => x.id === id);
    const it = itemsRef.current[idx];
    if (it) URL.revokeObjectURL(it.url);
    setItems((cur) => cur.filter((x) => x.id !== id));
    setResult(null);
    setAnnounce(`${it?.name ?? 'Image'} removed.`);
    setTimeout(() => {
      const els = listRef.current?.querySelectorAll<HTMLElement>('[data-id]');
      if (els && els.length) els[Math.min(idx, els.length - 1)].focus();
      else fileInput.current?.parentElement?.querySelector<HTMLElement>('button')?.focus();
    }, 0);
  };

  const onItemKey = (e: KeyboardEvent<HTMLLIElement>, id: number, index: number) => {
    if (e.target !== e.currentTarget) return;
    const back = e.key === 'ArrowLeft' || e.key === 'ArrowUp';
    const fwd = e.key === 'ArrowRight' || e.key === 'ArrowDown';
    if ((back || fwd) && e.altKey) { e.preventDefault(); move(id, index + (fwd ? 1 : -1), true); return; }
    if (back || fwd) {
      e.preventDefault();
      const els = listRef.current?.querySelectorAll<HTMLElement>('[data-id]');
      els?.[Math.max(0, Math.min(els.length - 1, index + (fwd ? 1 : -1)))]?.focus();
      return;
    }
    if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); remove(id); return; }
    if (e.key === 'r' || e.key === 'R') { e.preventDefault(); rotate(id, e.shiftKey ? -1 : 1); }
  };

  const ready = items.filter((x) => x.prepared);
  const pending = items.some((x) => !x.prepared && !x.error);
  const failed = items.filter((x) => x.error).length;
  const totalBytes = items.reduce((a, x) => a + x.size, 0);
  const running = progress !== null;

  const build = async () => {
    if (!ready.length || running || pending) return;
    setError(null);
    setNotice(null);
    setResult(null);
    const ac = new AbortController();
    runRef.current = ac;
    const onHubAbort = () => ac.abort();
    signal.addEventListener('abort', onHubAbort);
    setProgress({ done: 0, total: ready.length });
    try {
      const eng = await engine();
      const entries = ready.map((x) => ({ image: x.prepared!, rotation: x.rotation }));
      const opts = { pageSize, orientation, margin };
      const run = { signal: ac.signal, onProgress: (done: number, total: number) => setProgress({ done, total }) };
      const stem = ready.length === 1 ? ready[0].name.replace(/\.[^.]+$/, '') || 'image' : 'images';
      if (output === 'one' || ready.length === 1) {
        const pdf = await eng.imagesToPdf(entries, opts, run);
        if (ac.signal.aborted) throw Object.assign(new Error(), { name: 'AbortError' });
        setResult({ blob: new Blob([pdf.slice().buffer], { type: 'application/pdf' }), fileName: `${stem}.pdf`, pdf, pages: entries.length });
      } else {
        const zip = await eng.imagesToPdfEach(entries, opts, run);
        if (ac.signal.aborted) throw Object.assign(new Error(), { name: 'AbortError' });
        setResult({ blob: zip, fileName: 'images-pdfs.zip', pdf: null, pages: entries.length });
      }
    } catch (e) {
      if ((e as Error)?.name === 'AbortError') setNotice('Cancelled — nothing was created.');
      else if (e instanceof RangeError || /memory|allocat/i.test((e as Error)?.message ?? '')) setError('Your browser ran out of memory. Try fewer or smaller images at a time.');
      else setError((e as Error)?.message && !/undefined|null|is not a/.test((e as Error).message) ? (e as Error).message : 'Something went wrong while creating the PDF. Please try again.');
    } finally {
      signal.removeEventListener('abort', onHubAbort);
      runRef.current = null;
      setProgress(null);
    }
  };

  const openInEditor = () => {
    if (!result?.pdf) return;
    setBusy(true);
    try {
      ctx.replaceDocument(result.pdf);
    } finally {
      setBusy(false);
    }
    ctx.close();
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDropOver(false);
    if (e.dataTransfer.files?.length) void addFiles(e.dataTransfer.files);
  };

  const pct = progress && progress.total ? Math.round((progress.done / progress.total) * 100) : 0;

  return (
    <div
      className="tool-panel"
      onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setDropOver(true); } }}
      onDragLeave={(e) => { if (e.currentTarget === e.target) setDropOver(false); }}
      onDrop={onDrop}
    >
      <input
        ref={fileInput}
        type="file"
        accept={ACCEPT}
        multiple
        hidden
        aria-hidden="true"
        tabIndex={-1}
        onChange={(e) => { if (e.target.files) void addFiles(e.target.files); e.target.value = ''; }}
      />
      <div className={`imgtool-drop${dropOver ? ' imgtool-drop--over' : ''}`}>
        <Icon name="image" size={24} />
        <span>{items.length ? 'Drop more images here, or' : 'Drop JPG, PNG or WebP images here, or'}</span>
        <button type="button" className="signdlg__btn signdlg__btn--primary" onClick={() => fileInput.current?.click()} disabled={running}>
          {items.length ? 'Add more images' : 'Choose images'}
        </button>
      </div>

      {items.length > 0 && (
        <>
          <p className="imgtool-note" id="i2p-help">
            {items.length} image{items.length === 1 ? '' : 's'} · {fmt(totalBytes)}. Drag to reorder, or focus an image and press Alt + arrow keys. R rotates, Delete removes.
          </p>
          <ol ref={listRef} className="imgtool-list" aria-label="Images, in page order" aria-describedby="i2p-help">
            {items.map((it, i) => (
              <li
                key={it.id}
                data-id={it.id}
                tabIndex={0}
                draggable={!running}
                aria-label={`${i + 1}. ${it.name}${it.rotation ? `, rotated ${it.rotation}°` : ''}${it.error ? `, error: ${it.error}` : ''}`}
                className={`imgtool-item${dragId === it.id ? ' imgtool-item--dragging' : ''}${overId === it.id && dragId !== it.id ? ' imgtool-item--over' : ''}${it.error ? ' imgtool-item--error' : ''}`}
                onKeyDown={(e) => onItemKey(e, it.id, i)}
                onDragStart={(e) => { setDragId(it.id); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', String(it.id)); }}
                onDragEnd={() => { setDragId(null); setOverId(null); }}
                onDragOver={(e) => { if (dragId !== null) { e.preventDefault(); e.stopPropagation(); setOverId(it.id); } }}
                onDrop={(e) => { if (dragId !== null) { e.preventDefault(); e.stopPropagation(); move(dragId, i); setDragId(null); setOverId(null); } }}
              >
                <span className="imgtool-num" aria-hidden="true">{i + 1}</span>
                <div className="imgtool-thumb">
                  <img src={it.url} alt="" draggable={false} style={{ transform: `rotate(${it.rotation}deg)` }} onError={(e) => { (e.target as HTMLImageElement).style.visibility = 'hidden'; }} />
                </div>
                <span className="imgtool-name" title={it.name}>{it.name}</span>
                <span className="imgtool-status">{it.error ?? (it.prepared ? `${it.prepared.width} × ${it.prepared.height}` : 'Reading…')}</span>
                <div className="imgtool-btns">
                  <button type="button" tabIndex={-1} aria-label={`Rotate ${it.name} left`} title="Rotate left" onClick={() => rotate(it.id, -1)} disabled={running || !!it.error}><Icon name="rotate-left" size={16} /></button>
                  <button type="button" tabIndex={-1} aria-label={`Rotate ${it.name} right`} title="Rotate right" onClick={() => rotate(it.id, 1)} disabled={running || !!it.error}><Icon name="rotate" size={16} /></button>
                  <button type="button" tabIndex={-1} aria-label={`Remove ${it.name}`} title="Remove" onClick={() => remove(it.id)} disabled={running}><Icon name="trash" size={16} /></button>
                </div>
              </li>
            ))}
          </ol>
          {failed > 0 && <p className="imgtool-fielderr">{failed} file{failed === 1 ? '' : 's'} can’t be used and will be skipped.</p>}
          {totalBytes > BIG_TOTAL && <p className="imgtool-warn">These images add up to {fmt(totalBytes)}. The PDF will be large and creating it may be slow.</p>}
        </>
      )}

      <div className="imgtool-row">
        <fieldset className="imgtool-group" disabled={running}>
          <legend>Page size</legend>
          <div className="imgtool-seg">
            <Radio name="i2p-size" value="a4" current={pageSize} onChange={setPageSize} label="A4" badge="Recommended" />
            <Radio name="i2p-size" value="letter" current={pageSize} onChange={setPageSize} label="US Letter" />
            <Radio name="i2p-size" value="fit" current={pageSize} onChange={setPageSize} label="Fit to image" hint="Page matches each image" />
          </div>
        </fieldset>
        <fieldset className="imgtool-group" disabled={running || pageSize === 'fit'}>
          <legend>Orientation</legend>
          <div className="imgtool-seg">
            <Radio name="i2p-orient" value="auto" current={orientation} onChange={setOrientation} label="Auto" hint="Follows each image" badge="Recommended" />
            <Radio name="i2p-orient" value="portrait" current={orientation} onChange={setOrientation} label="Portrait" />
            <Radio name="i2p-orient" value="landscape" current={orientation} onChange={setOrientation} label="Landscape" />
          </div>
        </fieldset>
        <fieldset className="imgtool-group" disabled={running}>
          <legend>Margin</legend>
          <div className="imgtool-seg">
            <Radio name="i2p-margin" value="none" current={margin} onChange={setMargin} label="None" />
            <Radio name="i2p-margin" value="small" current={margin} onChange={setMargin} label="Small" />
            <Radio name="i2p-margin" value="big" current={margin} onChange={setMargin} label="Big" />
          </div>
        </fieldset>
        <fieldset className="imgtool-group" disabled={running}>
          <legend>Output</legend>
          <div className="imgtool-seg">
            <Radio name="i2p-output" value="one" current={output} onChange={setOutput} label="One PDF" hint="All images, one per page" badge="Recommended" />
            <Radio name="i2p-output" value="each" current={output} onChange={setOutput} label="One PDF per image" hint="Saved together in a ZIP" />
          </div>
        </fieldset>
      </div>

      {running && (
        <div className="tool-progress" role="status" aria-live="polite">
          <span>Adding image {Math.min(progress!.done + 1, progress!.total)} of {progress!.total}…</span>
          <div className="tool-progress__track" role="progressbar" aria-label="Progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}><span style={{ width: `${pct}%` }} /></div>
        </div>
      )}
      {error && <div className="tool-error" role="alert">{error}</div>}
      {notice && <p className="imgtool-note" role="status">{notice}</p>}
      {result && (
        <div className="tool-result" role="status">
          <strong>{result.pdf ? `Created a ${result.pages}-page PDF` : `Created ${result.pages} PDFs`}</strong> — {result.fileName} ({fmt(result.blob.size)}).
          {result.pdf && ctx.pageCount > 0 && ' Opening it in the editor replaces the current document (you can undo).'}
        </div>
      )}
      <div className="imgtool-sr" aria-live="polite">{announce}</div>

      <div className="tool-actions">
        {running ? (
          <button type="button" className="signdlg__btn" onClick={() => runRef.current?.abort()}>Cancel</button>
        ) : result ? (
          <>
            <button type="button" className={`signdlg__btn${result.pdf ? '' : ' signdlg__btn--primary'}`} onClick={() => ctx.download(result.blob, result.fileName)} autoFocus={!result.pdf}>Download</button>
            {result.pdf && <button type="button" className="signdlg__btn signdlg__btn--primary" onClick={openInEditor} autoFocus>Open in editor</button>}
          </>
        ) : (
          <button type="button" className="signdlg__btn signdlg__btn--primary" onClick={() => void build()} disabled={!ready.length || pending}>
            {pending ? 'Reading images…' : ready.length ? `Create PDF${output === 'each' && ready.length > 1 ? 's' : ''} from ${ready.length} image${ready.length === 1 ? '' : 's'}` : 'Create PDF'}
          </button>
        )}
      </div>
    </div>
  );
}

export const tool: ToolDef = {
  id: 'images-to-pdf',
  title: 'Images to PDF',
  description: 'Turn JPG, PNG or WebP images into a PDF',
  icon: 'file-plus',
  category: 'convert',
  noDocument: true,
  Panel: ImagesToPdfPanel,
  batch: {
    suffix: 'images',
    kind: 'combine',
    accepts: 'image',
    defaults: { pageSize: 'fit', orientation: 'auto', margin: 'none', onePerImage: false },
    fields: [
      { key: 'pageSize', label: 'Page size', type: 'select', options: [{ value: 'fit', label: 'Same as image' }, { value: 'a4', label: 'A4' }, { value: 'letter', label: 'US Letter' }] },
      { key: 'orientation', label: 'Orientation', type: 'select', options: [{ value: 'auto', label: 'Automatic' }, { value: 'portrait', label: 'Portrait' }, { value: 'landscape', label: 'Landscape' }] },
      { key: 'margin', label: 'Margin', type: 'select', options: [{ value: 'none', label: 'None' }, { value: 'small', label: 'Small' }, { value: 'big', label: 'Big' }] },
      { key: 'onePerImage', label: 'One PDF per image', type: 'checkbox' },
    ],
    summary: (o) => (o.onePerImage ? 'one PDF per image' : 'all images in one PDF'),
  },
};
