// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * Scan to PDF (Adobe Scan / iLovePDF Scan, fully on device): capture pages with
 * the camera (rear camera on phones, any webcam on desktop) or pick photos →
 * each page's edges are found automatically (manual corner drag / keyboard to
 * fix) → perspective-corrected + enhanced in a worker → one PDF, optionally
 * made searchable with the PaddleOCR text layer. No camera / permission
 * denied → a plain explanation and the photo picker.
 */
import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent as RPointerEvent } from 'react';
import { Icon } from '@casualoffice/pdf';
import type { ToolDef, ToolPanelProps } from './types';
import { plainError } from './pageedit-ui';
import { formatBytes, plural } from './run-ui';
import './image-tools.css';
import './scan.css';

type Engine = typeof import('@casualoffice/pdf/tools/scan');
type Quad = import('@casualoffice/pdf/tools/scan').Quad;
type EnhanceMode = import('@casualoffice/pdf/tools/scan').EnhanceMode;
type Rotation = import('@casualoffice/pdf/tools/scan').ScanRotation;
type PageSize = import('@casualoffice/pdf/tools/scan').ScanPageSize;
type Processor = InstanceType<Engine['ScanProcessor']>;

const loadEngine = () => import('@casualoffice/pdf/tools/scan');

interface PageResult { blob: Blob; url: string; width: number; height: number; mime: 'image/jpeg' | 'image/png' }
interface ScanPage {
  id: number;
  name: string;
  source: Blob;
  sourceUrl: string;
  /** Corners as fractions of the photo. */
  quad: Quad;
  /** How the corners were set: found automatically, by hand, or not at all (whole photo). */
  edges: 'auto' | 'manual' | 'none';
  mode: EnhanceMode;
  rotation: Rotation;
  result: PageResult | null;
  status: 'working' | 'ready' | 'error';
  error?: string;
}

const FULL: Quad = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }];
const MODES: { value: EnhanceMode; label: string; hint: string }[] = [
  { value: 'document', label: 'Document', hint: 'Removes shadows, whitens paper' },
  { value: 'original', label: 'Original', hint: 'Colours as photographed' },
  { value: 'grayscale', label: 'Grayscale', hint: 'Neutral gray tones' },
  { value: 'bw', label: 'Black & white', hint: 'Crisp text, smallest file' },
];
const MODE_LABEL: Record<EnhanceMode, string> = { document: 'Document', original: 'Original', grayscale: 'Grayscale', bw: 'Black & white' };
const CORNER = ['Top-left', 'Top-right', 'Bottom-right', 'Bottom-left'];

let nextId = 1;

type CameraError = 'denied' | 'none' | 'busy' | 'insecure' | 'unsupported' | 'other';
const CAMERA_MSG: Record<CameraError, string> = {
  denied: 'Camera access is blocked. To scan with the camera, allow it in your browser’s site settings (the camera icon in the address bar), then try again.',
  none: 'No camera was found on this device.',
  busy: 'The camera is being used by another app. Close that app, then try again.',
  insecure: 'The camera only works on a secure (https) page.',
  unsupported: 'This browser can’t use the camera.',
  other: 'The camera couldn’t be started.',
};

function cameraError(e: unknown): CameraError {
  const n = (e as { name?: string })?.name ?? '';
  if (n === 'NotAllowedError' || n === 'SecurityError' || n === 'PermissionDeniedError') return 'denied';
  if (n === 'NotFoundError' || n === 'DevicesNotFoundError' || n === 'OverconstrainedError') return 'none';
  if (n === 'NotReadableError' || n === 'TrackStartError' || n === 'AbortError') return 'busy';
  if (n === 'NotSupportedError' || n === 'TypeError') return 'unsupported';
  return 'other';
}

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

// ── Corner editor ────────────────────────────────────────────────────────────

function CornerEditor({ page, quad, setQuad, label }: { page: ScanPage; quad: Quad; setQuad: (q: Quad) => void; label: string }) {
  const stageRef = useRef<HTMLDivElement>(null);
  const drag = useRef<number | null>(null);
  const clamp = (v: number) => Math.max(0, Math.min(1, v));
  const moveTo = (i: number, x: number, y: number) => setQuad(quad.map((p, k) => (k === i ? { x: clamp(x), y: clamp(y) } : p)) as Quad);
  const onPointer = (e: RPointerEvent) => {
    if (drag.current === null) return;
    const r = stageRef.current!.getBoundingClientRect();
    moveTo(drag.current, (e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height);
  };
  const onKey = (e: KeyboardEvent<HTMLButtonElement>, i: number) => {
    const step = e.shiftKey ? 0.05 : 0.005;
    const d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
    if (!d) return;
    e.preventDefault();
    moveTo(i, quad[i].x + d[0], quad[i].y + d[1]);
  };
  const pts = quad.map((p) => `${p.x},${p.y}`).join(' ');
  return (
    <div className="scan-stage" ref={stageRef} onPointerMove={onPointer} onPointerUp={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }}>
      <img src={page.sourceUrl} alt={label} draggable={false} />
      <svg className="scan-stage__overlay" viewBox="0 0 1 1" preserveAspectRatio="none" aria-hidden="true">
        <path d={`M0,0H1V1H0Z M${pts.split(' ').join(' L')} Z`} fillRule="evenodd" className="scan-stage__shade" />
        <polygon points={pts} className="scan-stage__quad" vectorEffect="non-scaling-stroke" />
      </svg>
      {quad.map((p, i) => (
        <button
          key={i}
          type="button"
          className="scan-handle"
          style={{ left: `${p.x * 100}%`, top: `${p.y * 100}%` }}
          aria-label={`${CORNER[i]} corner, ${Math.round(p.x * 100)}% across, ${Math.round(p.y * 100)}% down. Arrow keys move it; Shift moves faster.`}
          data-corner={i}
          onPointerDown={(e) => { e.preventDefault(); (e.currentTarget as HTMLElement).focus(); stageRef.current?.setPointerCapture(e.pointerId); drag.current = i; }}
          onKeyDown={(e) => onKey(e, i)}
        />
      ))}
    </div>
  );
}

// ── Panel ────────────────────────────────────────────────────────────────────

function ScanPanel({ ctx, signal, setBusy }: ToolPanelProps) {
  const [pages, setPages] = useState<ScanPage[]>([]);
  const [view, setView] = useState<'pages' | 'camera' | 'adjust'>('pages');
  const [adjust, setAdjust] = useState<{ id: number; quad: Quad; mode: EnhanceMode; rotation: Rotation; detecting?: boolean } | null>(null);
  const [retakeId, setRetakeId] = useState<number | null>(null);
  const [filter, setFilter] = useState<EnhanceMode>('document');
  const [pageSize, setPageSize] = useState<PageSize>('auto');
  const [searchable, setSearchable] = useState(false);
  const [camError, setCamError] = useState<CameraError | null>(null);
  const [camReady, setCamReady] = useState(false);
  const [liveQuad, setLiveQuad] = useState<Quad | null>(null);
  const [videoSize, setVideoSize] = useState<{ w: number; h: number } | null>(null);
  const [flash, setFlash] = useState(false);
  const [cams, setCams] = useState<MediaDeviceInfo[]>([]);
  const [camIndex, setCamIndex] = useState(-1);
  const [progress, setProgress] = useState<{ label: string; value?: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [result, setResult] = useState<{ blob: Blob; pdf: Uint8Array; fileName: string; pages: number; ocrLines: number | null } | null>(null);
  const [announce, setAnnounce] = useState('');
  const [dragId, setDragId] = useState<number | null>(null);

  const engineRef = useRef<Promise<Engine> | null>(null);
  const procRef = useRef<Processor | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLOListElement>(null);
  const runRef = useRef<AbortController | null>(null);
  const pagesRef = useRef(pages);
  pagesRef.current = pages;
  const engine = () => (engineRef.current ??= loadEngine());
  const processor = async () => {
    const eng = await engine();
    return (procRef.current ??= new eng.ScanProcessor());
  };

  const [stream, setStream] = useState<MediaStream | null>(null);
  const stopCamera = () => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    setStream(null);
    if (videoRef.current) videoRef.current.srcObject = null;
    setCamReady(false);
    setLiveQuad(null);
  };

  useEffect(() => {
    void engine();
    const onAbort = () => { stopCamera(); runRef.current?.abort(); };
    signal.addEventListener('abort', onAbort);
    return () => {
      signal.removeEventListener('abort', onAbort);
      stopCamera();
      runRef.current?.abort();
      procRef.current?.terminate();
      for (const p of pagesRef.current) { URL.revokeObjectURL(p.sourceUrl); if (p.result) URL.revokeObjectURL(p.result.url); }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const patchPage = (id: number, patch: Partial<ScanPage> | ((p: ScanPage) => Partial<ScanPage>)) =>
    setPages((cur) => cur.map((p) => (p.id === id ? { ...p, ...(typeof patch === 'function' ? patch(p) : patch) } : p)));

  /** (Re)process one page with its current corners / filter / rotation. */
  const processPage = async (id: number, over: Partial<Pick<ScanPage, 'quad' | 'mode' | 'rotation'>> = {}) => {
    const page = pagesRef.current.find((p) => p.id === id);
    if (!page) return;
    const job = { quad: over.quad ?? page.quad, mode: over.mode ?? page.mode, rotation: over.rotation ?? page.rotation };
    patchPage(id, { ...job, status: 'working', error: undefined });
    setResult(null);
    try {
      const r = await (await processor()).process(page.source, job);
      const still = pagesRef.current.find((p) => p.id === id);
      // Superseded (deleted, or re-processed with other settings meanwhile)?
      if (!still || still.quad !== job.quad || still.mode !== job.mode || still.rotation !== job.rotation) return;
      const url = URL.createObjectURL(r.blob);
      patchPage(id, (p) => { if (p.result) URL.revokeObjectURL(p.result.url); return { status: 'ready', result: { ...r, url } }; });
    } catch (e) {
      console.error('[scan]', e);
      patchPage(id, { status: 'error', error: plainError(e, 'This page couldn’t be processed. Try adjusting its corners or retaking it.') });
    }
  };

  /** Add a photo / capture as a new page (or replace `replaceId` for a retake). */
  const addSource = async (blob: Blob, name: string, replaceId: number | null = null) => {
    setResult(null);
    setError(null);
    const id = replaceId ?? nextId++;
    const sourceUrl = URL.createObjectURL(blob);
    const fresh: ScanPage = { id, name, source: blob, sourceUrl, quad: FULL, edges: 'none', mode: filter, rotation: 0, result: null, status: 'working' };
    setPages((cur) => {
      if (replaceId === null) return [...cur, fresh];
      return cur.map((p) => {
        if (p.id !== replaceId) return p;
        URL.revokeObjectURL(p.sourceUrl);
        if (p.result) URL.revokeObjectURL(p.result.url);
        return { ...fresh, mode: p.mode };
      });
    });
    pagesRef.current = replaceId === null ? [...pagesRef.current, fresh] : pagesRef.current.map((p) => (p.id === replaceId ? { ...fresh, mode: p.mode } : p));
    try {
      const det = await (await processor()).detect(blob);
      if (!pagesRef.current.some((p) => p.id === id && p.source === blob)) return;
      const quad = det.quad ?? FULL;
      const edges = det.quad ? 'auto' as const : 'none' as const;
      patchPage(id, { quad, edges });
      pagesRef.current = pagesRef.current.map((p) => (p.id === id ? { ...p, quad, edges } : p));
      await processPage(id, { quad });
    } catch (e) {
      patchPage(id, { status: 'error', error: plainError(e, 'This photo couldn’t be read.') });
    }
  };

  const addFiles = async (files: FileList | File[]) => {
    const list = Array.from(files);
    if (!list.length) return;
    setAnnounce(`Adding ${plural(list.length, 'photo')}.`);
    for (const f of list) {
      if (/heic|heif/i.test(f.type) || /\.hei[cf]$/i.test(f.name)) {
        setError('HEIC photos aren’t supported yet. Export them as JPG first (on iPhone: Settings → Camera → Formats → Most Compatible).');
        continue;
      }
      await addSource(f, f.name || 'Photo');
    }
  };

  // ── camera ────────────────────────────────────────────────────────────────

  const startCamera = async (replaceId: number | null = null, deviceIndex = camIndex) => {
    setRetakeId(replaceId);
    setView('camera');
    setCamError(null);
    setNotice(null);
    stopCamera();
    if (!window.isSecureContext) { setCamError('insecure'); return; }
    if (!navigator.mediaDevices?.getUserMedia) { setCamError('unsupported'); return; }
    try {
      const deviceId = deviceIndex >= 0 ? cams[deviceIndex]?.deviceId : undefined;
      const video: MediaTrackConstraints = deviceId
        ? { deviceId: { exact: deviceId }, width: { ideal: 1920 }, height: { ideal: 1080 } }
        : { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } };
      const stream = await navigator.mediaDevices.getUserMedia({ video, audio: false });
      if (signal.aborted) { stream.getTracks().forEach((t) => t.stop()); return; }
      streamRef.current = stream;
      setStream(stream);
      navigator.mediaDevices.enumerateDevices().then((d) => setCams(d.filter((x) => x.kind === 'videoinput')), () => {});
    } catch (e) {
      setCamError(cameraError(e));
    }
  };

  const leaveCamera = () => {
    stopCamera();
    setRetakeId(null);
    setView('pages');
  };

  // Attach the stream once the <video> is on screen.
  useEffect(() => {
    const v = videoRef.current;
    if (view !== 'camera' || !stream || !v || v.srcObject === stream) return;
    v.srcObject = stream;
    void v.play().catch(() => {});
  }, [view, stream, camError]);

  // A page deleted while its corner editor is open → back to the list.
  useEffect(() => {
    if (view === 'adjust' && (!adjust || !pages.some((p) => p.id === adjust.id))) setView('pages');
  }, [view, adjust, pages]);

  // Live edge preview: detect on a small frame twice a second.
  useEffect(() => {
    if (view !== 'camera' || !camReady) return;
    let alive = true;
    let busy = false;
    const tick = async () => {
      const v = videoRef.current;
      if (!alive || busy || !v || v.readyState < 2 || !v.videoWidth) return;
      busy = true;
      try {
        const k = Math.min(1, 480 / Math.max(v.videoWidth, v.videoHeight));
        const bm = await createImageBitmap(v, { resizeWidth: Math.round(v.videoWidth * k), resizeHeight: Math.round(v.videoHeight * k) });
        const r = await (await processor()).detect(bm, 480);
        if (alive) setLiveQuad(r.quad);
      } catch { /* a dropped frame — try the next one */ } finally { busy = false; }
    };
    const t = window.setInterval(() => void tick(), 500);
    return () => { alive = false; window.clearInterval(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, camReady]);

  const capture = async () => {
    const v = videoRef.current;
    if (!v || !v.videoWidth) return;
    const c = document.createElement('canvas');
    c.width = v.videoWidth;
    c.height = v.videoHeight;
    c.getContext('2d')!.drawImage(v, 0, 0);
    const blob = await new Promise<Blob | null>((r) => c.toBlob(r, 'image/jpeg', 0.92));
    if (!blob) { setError('The photo couldn’t be taken. Please try again.'); return; }
    setFlash(true);
    window.setTimeout(() => setFlash(false), 180);
    const replacing = retakeId;
    const n = replacing === null ? pagesRef.current.length + 1 : pagesRef.current.findIndex((p) => p.id === replacing) + 1;
    setAnnounce(replacing === null ? `Page ${n} captured.` : `Page ${n} retaken.`);
    void addSource(blob, `Scan ${n}`, replacing);
    if (replacing !== null) leaveCamera();
  };

  // ── page list ─────────────────────────────────────────────────────────────

  const move = (id: number, to: number, focus = false) => {
    setPages((cur) => {
      const from = cur.findIndex((x) => x.id === id);
      const t = Math.max(0, Math.min(cur.length - 1, to));
      if (from < 0 || from === t) return cur;
      const next = cur.slice();
      const [it] = next.splice(from, 1);
      next.splice(t, 0, it);
      setAnnounce(`Page moved to position ${t + 1} of ${next.length}.`);
      return next;
    });
    setResult(null);
    if (focus) setTimeout(() => listRef.current?.querySelector<HTMLElement>(`[data-id="${id}"]`)?.focus(), 0);
  };
  const remove = (id: number) => {
    const idx = pagesRef.current.findIndex((x) => x.id === id);
    const p = pagesRef.current[idx];
    if (p) { URL.revokeObjectURL(p.sourceUrl); if (p.result) URL.revokeObjectURL(p.result.url); }
    setPages((cur) => cur.filter((x) => x.id !== id));
    pagesRef.current = pagesRef.current.filter((x) => x.id !== id);
    setResult(null);
    setAnnounce(`Page ${idx + 1} deleted.`);
    setTimeout(() => {
      const els = listRef.current?.querySelectorAll<HTMLElement>('[data-id]');
      if (els && els.length) els[Math.min(idx, els.length - 1)].focus();
    }, 0);
  };
  const rotate = (id: number, dir: 1 | -1) => {
    const p = pagesRef.current.find((x) => x.id === id);
    if (!p) return;
    void processPage(id, { rotation: ((((p.rotation + dir * 90) % 360) + 360) % 360) as Rotation });
  };
  const openAdjust = (id: number) => {
    const p = pagesRef.current.find((x) => x.id === id);
    if (!p) return;
    setAdjust({ id, quad: p.quad, mode: p.mode, rotation: p.rotation });
    setView('adjust');
  };
  const applyAll = (mode: EnhanceMode) => {
    setFilter(mode);
    for (const p of pagesRef.current) if (p.mode !== mode) void processPage(p.id, { mode });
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
    if (e.key === 'Enter') { e.preventDefault(); openAdjust(id); return; }
    if (e.key === 'r' || e.key === 'R') { e.preventDefault(); rotate(id, e.shiftKey ? -1 : 1); }
  };

  // ── build ─────────────────────────────────────────────────────────────────

  const ready = pages.filter((p) => p.status === 'ready' && p.result);
  const working = pages.some((p) => p.status === 'working');
  const failed = pages.filter((p) => p.status === 'error').length;
  const running = progress !== null;

  const build = async () => {
    if (!ready.length || working || running) return;
    setError(null);
    setNotice(null);
    setResult(null);
    const ac = new AbortController();
    runRef.current = ac;
    const onHubAbort = () => ac.abort();
    signal.addEventListener('abort', onHubAbort);
    setBusy(true);
    setProgress({ label: 'Creating the PDF…', value: 0 });
    try {
      const eng = await engine();
      const r = await eng.buildScanPdf(ready.map((p) => p.result!), {
        pageSize,
        searchable,
        signal: ac.signal,
        onProgress: (p) => {
          if (ac.signal.aborted) return;
          if (p.stage === 'pdf') setProgress({ label: `Adding page ${Math.min(p.done + 1, p.total)} of ${p.total}…`, value: p.total ? (p.done / p.total) * (searchable ? 0.15 : 1) : 0 });
          else if (p.stage === 'download') setProgress({ label: `Downloading text recognition (${formatBytes(p.done)}${p.total ? ` of ${formatBytes(p.total)}` : ''}, first time only)…`, value: p.total ? 0.15 + 0.25 * (p.done / p.total) : undefined });
          else if (p.stage === 'recognize') setProgress({ label: `Recognizing text on page ${Math.min(p.done + 1, p.total)} of ${p.total}…`, value: 0.4 + 0.55 * (p.done / Math.max(1, p.total)) });
          else setProgress({ label: 'Adding the searchable text layer…', value: 0.97 });
        },
      });
      if (ac.signal.aborted) throw Object.assign(new Error(), { name: 'AbortError' });
      const d = new Date();
      const stamp = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      setResult({ blob: new Blob([r.bytes.slice().buffer as ArrayBuffer], { type: 'application/pdf' }), pdf: r.bytes, fileName: `Scan ${stamp}.pdf`, pages: r.pages, ocrLines: searchable ? r.ocrLines : null });
    } catch (e) {
      if ((e as Error)?.name === 'AbortError' || /cancel/i.test((e as Error)?.message ?? '')) setNotice('Cancelled — nothing was created.');
      else if (e instanceof RangeError || /memory|allocat/i.test((e as Error)?.message ?? '')) setError('Your browser ran out of memory. Try fewer pages at a time.');
      else { console.error('[scan]', e); setError(plainError(e, searchable ? 'Text recognition failed. Check your connection (the recognizer downloads once), or create the PDF without “Make searchable”.' : 'Something went wrong while creating the PDF. Please try again.')); }
    } finally {
      signal.removeEventListener('abort', onHubAbort);
      runRef.current = null;
      setBusy(false);
      setProgress(null);
    }
  };

  const openInEditor = () => {
    if (!result) return;
    ctx.replaceDocument(result.pdf);
    ctx.close();
  };

  // ── views ─────────────────────────────────────────────────────────────────

  const hiddenInput = (
    <input
      ref={fileInput}
      type="file"
      accept="image/*"
      multiple
      hidden
      aria-hidden="true"
      tabIndex={-1}
      data-testid="scan-file-input"
      onChange={(e) => { if (e.target.files) void addFiles(e.target.files); e.target.value = ''; if (view === 'camera') leaveCamera(); }}
    />
  );

  if (view === 'camera') {
    const vs = videoSize;
    return (
      <div className="tool-panel scan-panel">
        {hiddenInput}
        {camError ? (
          <div className="scan-camerr" role="alert" data-testid="scan-camera-error">
            <Icon name="camera" size={24} />
            <p><strong>{CAMERA_MSG[camError]}</strong></p>
            <p className="imgtool-note">You can still scan: take the photos with your camera app, then choose them here.</p>
            <div className="tool-actions">
              <button type="button" className="signdlg__btn" onClick={leaveCamera}>Back</button>
              {(camError === 'denied' || camError === 'busy' || camError === 'other') && <button type="button" className="signdlg__btn" onClick={() => void startCamera(retakeId)}>Try again</button>}
              <button type="button" className="signdlg__btn signdlg__btn--primary" onClick={() => fileInput.current?.click()} autoFocus>Choose photos</button>
            </div>
          </div>
        ) : (
          <>
            <div className={`scan-camera${flash ? ' scan-camera--flash' : ''}`} style={vs ? { aspectRatio: `${vs.w} / ${vs.h}` } : undefined}>
              <video
                ref={videoRef}
                playsInline
                muted
                autoPlay
                aria-label="Camera preview"
                onLoadedMetadata={(e) => { const v = e.currentTarget; setVideoSize({ w: v.videoWidth, h: v.videoHeight }); setCamReady(true); }}
              />
              {vs && liveQuad && (
                <svg className="scan-camera__overlay" viewBox={`0 0 ${vs.w} ${vs.h}`} aria-hidden="true">
                  <polygon points={liveQuad.map((p) => `${p.x * vs.w},${p.y * vs.h}`).join(' ')} />
                </svg>
              )}
              {!camReady && <span className="scan-camera__wait" role="status">Starting the camera…</span>}
            </div>
            <p className="imgtool-note" role="status" aria-live="polite">
              {retakeId !== null ? 'Retaking this page. ' : `${plural(pages.length, 'page')} scanned. `}
              {liveQuad ? 'Page edges found — hold steady and capture.' : 'Fit the whole page in view, on a darker surface if you can.'}
            </p>
            <div className="tool-actions scan-camera__actions">
              <button type="button" className="signdlg__btn" onClick={leaveCamera}>{retakeId !== null ? 'Cancel' : pages.length ? `Done (${pages.length})` : 'Back'}</button>
              {cams.length > 1 && (
                <button type="button" className="signdlg__btn" onClick={() => { const i = (camIndex + 1) % cams.length; setCamIndex(i); void startCamera(retakeId, i); }}>Switch camera</button>
              )}
              <button type="button" className="signdlg__btn signdlg__btn--primary scan-shutter" onClick={() => void capture()} disabled={!camReady} autoFocus>
                <Icon name="camera" size={20} /> {retakeId !== null ? 'Retake page' : 'Capture page'}
              </button>
            </div>
          </>
        )}
        <div className="imgtool-sr" aria-live="polite">{announce}</div>
      </div>
    );
  }

  const adjustPage = adjust ? pages.find((p) => p.id === adjust.id) : undefined;
  if (view === 'adjust' && adjust && adjustPage) {
    const page = adjustPage;
    const index = pages.indexOf(page) + 1;
    const apply = () => {
      const { quad, mode, rotation } = adjust;
      setAdjust(null);
      setView('pages');
      if (quad !== page.quad) patchPage(page.id, { edges: 'manual' });
      void processPage(page.id, { quad, mode, rotation });
      setTimeout(() => listRef.current?.querySelector<HTMLElement>(`[data-id="${page.id}"]`)?.focus(), 0);
    };
    const redetect = async () => {
      setAdjust((a) => a && { ...a, detecting: true });
      try {
        const det = await (await processor()).detect(page.source);
        setAdjust((a) => a && { ...a, detecting: false, quad: det.quad ?? a.quad });
        setAnnounce(det.quad ? 'Page edges found.' : 'No page edges found — drag the corners instead.');
      } catch {
        setAdjust((a) => a && { ...a, detecting: false });
      }
    };
    return (
      <div className="tool-panel scan-panel">
        <p className="imgtool-note" id="scan-adjust-help">Drag the four corners onto the page’s corners — or focus a corner and use the arrow keys (Shift for bigger steps).</p>
        <CornerEditor page={page} quad={adjust.quad} setQuad={(quad) => setAdjust((a) => a && { ...a, quad })} label={`Original photo of page ${index}`} />
        <div className="scan-adjust__tools">
          <button type="button" className="signdlg__btn" onClick={() => void redetect()} disabled={adjust.detecting}>{adjust.detecting ? 'Finding edges…' : 'Auto-detect edges'}</button>
          <button type="button" className="signdlg__btn" onClick={() => setAdjust((a) => a && { ...a, quad: FULL })}>Use whole photo</button>
          <button type="button" className="signdlg__btn" aria-label="Rotate left" onClick={() => setAdjust((a) => a && { ...a, rotation: (((a.rotation + 270) % 360) as Rotation) })}><Icon name="rotate-left" size={16} /></button>
          <button type="button" className="signdlg__btn" aria-label="Rotate right" onClick={() => setAdjust((a) => a && { ...a, rotation: (((a.rotation + 90) % 360) as Rotation) })}><Icon name="rotate" size={16} /></button>
          {adjust.rotation !== 0 && <span className="imgtool-note">Turned {adjust.rotation}° clockwise</span>}
        </div>
        <fieldset className="imgtool-group">
          <legend>Filter for this page</legend>
          <div className="imgtool-seg">
            {MODES.map((m) => <Radio key={m.value} name="scan-adjust-mode" value={m.value} current={adjust.mode} onChange={(mode) => setAdjust((a) => a && { ...a, mode })} label={m.label} hint={m.hint} />)}
          </div>
        </fieldset>
        <div className="imgtool-sr" aria-live="polite">{announce}</div>
        <div className="tool-actions">
          <button type="button" className="signdlg__btn" onClick={() => { setAdjust(null); setView('pages'); }}>Cancel</button>
          <button type="button" className="signdlg__btn signdlg__btn--primary" onClick={apply}>Apply</button>
        </div>
      </div>
    );
  }

  const pct = progress?.value;
  return (
    <div
      className="tool-panel scan-panel"
      onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) e.preventDefault(); }}
      onDrop={(e) => { e.preventDefault(); if (e.dataTransfer.files?.length) void addFiles(e.dataTransfer.files); }}
    >
      {hiddenInput}
      {pages.length === 0 ? (
        <div className="scan-start">
          <Icon name="scan" size={32} />
          <p className="scan-start__lead">Photograph paper documents and turn them into a clean, straightened PDF.</p>
          <div className="scan-start__btns">
            <button type="button" className="signdlg__btn signdlg__btn--primary" onClick={() => void startCamera()} autoFocus>
              <Icon name="camera" size={20} /> Use camera
            </button>
            <button type="button" className="signdlg__btn" onClick={() => fileInput.current?.click()}>
              <Icon name="image" size={20} /> Choose photos
            </button>
          </div>
          <p className="imgtool-note">Page edges are found automatically; you can fix the corners. Photos stay on this device.</p>
        </div>
      ) : (
        <>
          <p className="imgtool-note" id="scan-help">
            {plural(pages.length, 'page')}. Drag to reorder, or focus a page and press Alt + arrow keys. Enter adjusts corners, R rotates, Delete removes.
          </p>
          <ol ref={listRef} className="imgtool-list scan-list" aria-label="Scanned pages, in order" aria-describedby="scan-help">
            {pages.map((p, i) => (
              <li
                key={p.id}
                data-id={p.id}
                tabIndex={0}
                draggable={!running}
                className={`imgtool-item scan-page${p.status === 'error' ? ' imgtool-item--error' : ''}${dragId === p.id ? ' imgtool-item--dragging' : ''}`}
                aria-label={`Page ${i + 1}${p.status === 'working' ? ', processing' : p.status === 'error' ? `, error: ${p.error}` : `, ${MODE_LABEL[p.mode]}${p.rotation ? `, rotated ${p.rotation}°` : ''}`}`}
                data-status={p.status}
                onKeyDown={(e) => onItemKey(e, p.id, i)}
                onDragStart={(e) => { setDragId(p.id); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', String(p.id)); }}
                onDragEnd={() => setDragId(null)}
                onDragOver={(e) => { if (dragId !== null) { e.preventDefault(); e.stopPropagation(); } }}
                onDrop={(e) => { if (dragId !== null) { e.preventDefault(); e.stopPropagation(); move(dragId, i); setDragId(null); } }}
              >
                <span className="imgtool-num" aria-hidden="true">{i + 1}</span>
                <div className="imgtool-thumb scan-thumb">
                  {p.result ? <img src={p.result.url} alt="" draggable={false} /> : <span className="scan-spinner" aria-hidden="true" />}
                </div>
                <span className="imgtool-status" data-testid="scan-page-status">
                  {p.status === 'working' ? 'Straightening…' : p.status === 'error' ? p.error : `${p.edges === 'auto' ? 'Edges found' : p.edges === 'manual' ? 'Corners set' : 'Whole photo'} · ${MODE_LABEL[p.mode]}`}
                </span>
                <div className="imgtool-btns">
                  <button type="button" tabIndex={-1} aria-label={`Adjust corners of page ${i + 1}`} title="Adjust corners & filter" onClick={() => openAdjust(p.id)} disabled={running}><Icon name="crop" size={16} /></button>
                  <button type="button" tabIndex={-1} aria-label={`Retake page ${i + 1}`} title="Retake" onClick={() => void startCamera(p.id)} disabled={running}><Icon name="camera" size={16} /></button>
                  <button type="button" tabIndex={-1} aria-label={`Rotate page ${i + 1} right`} title="Rotate" onClick={() => rotate(p.id, 1)} disabled={running || p.status === 'error'}><Icon name="rotate" size={16} /></button>
                  <button type="button" tabIndex={-1} aria-label={`Delete page ${i + 1}`} title="Delete" onClick={() => remove(p.id)} disabled={running}><Icon name="trash" size={16} /></button>
                </div>
              </li>
            ))}
          </ol>
          {pages.some((p) => p.status === 'ready' && p.edges === 'none') && <p className="imgtool-warn">On pages marked “Whole photo” the edges weren’t found — use Adjust corners to crop to the page.</p>}
          {failed > 0 && <p className="imgtool-fielderr">{plural(failed, 'page')} can’t be used and will be skipped.</p>}
          <div className="scan-add">
            <button type="button" className="signdlg__btn" onClick={() => void startCamera()} disabled={running}><Icon name="camera" size={16} /> Scan more</button>
            <button type="button" className="signdlg__btn" onClick={() => fileInput.current?.click()} disabled={running}><Icon name="image" size={16} /> Add photos</button>
          </div>

          <div className="imgtool-row">
            <fieldset className="imgtool-group" disabled={running}>
              <legend>Filter (all pages)</legend>
              <div className="imgtool-seg">
                {MODES.map((m) => <Radio key={m.value} name="scan-mode" value={m.value} current={filter} onChange={applyAll} label={m.label} hint={m.hint} badge={m.value === 'document' ? 'Recommended' : undefined} />)}
              </div>
            </fieldset>
            <fieldset className="imgtool-group" disabled={running}>
              <legend>Page size</legend>
              <div className="imgtool-seg">
                <Radio name="scan-size" value="auto" current={pageSize} onChange={(v) => { setPageSize(v); setResult(null); }} label="Auto" hint="Follows the scanned page" badge="Recommended" />
                <Radio name="scan-size" value="a4" current={pageSize} onChange={(v) => { setPageSize(v); setResult(null); }} label="A4" />
                <Radio name="scan-size" value="letter" current={pageSize} onChange={(v) => { setPageSize(v); setResult(null); }} label="US Letter" />
              </div>
            </fieldset>
          </div>
          <label className="scan-check">
            <input type="checkbox" checked={searchable} onChange={(e) => { setSearchable(e.target.checked); setResult(null); }} disabled={running} />
            <span>
              Make searchable (recognize text)
              <span className="tool-option__hint">Lets you search, select and copy the text. Runs on this device; downloads the recognizer (about 21 MB) the first time.</span>
            </span>
          </label>
        </>
      )}

      {running && (
        <div className="tool-progress" data-testid="tool-progress">
          <span className="tool-progress__track" role="progressbar" aria-label={progress!.label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct == null ? undefined : Math.round(pct * 100)}>
            <span style={{ width: pct == null ? '35%' : `${Math.round(pct * 100)}%` }} className={pct == null ? 'pe-indeterminate' : undefined} />
          </span>
          <span aria-live="polite">{progress!.label}</span>
        </div>
      )}
      {error && <div className="tool-error" role="alert">{error}</div>}
      {notice && <p className="imgtool-note" role="status">{notice}</p>}
      {result && (
        <div className="tool-result" role="status" data-testid="scan-result">
          <strong>Created a {result.pages}-page PDF</strong> — {formatBytes(result.blob.size)}
          {result.ocrLines !== null && (result.ocrLines > 0 ? `, searchable (${plural(result.ocrLines, 'line')} of text recognized)` : '. No text was recognized, so it isn’t searchable')}.
          {ctx.pageCount > 0 && ' Opening it in the editor replaces the current document (you can undo).'}
        </div>
      )}
      <div className="imgtool-sr" aria-live="polite">{announce}</div>

      {pages.length > 0 && (
        <div className="tool-actions">
          {running ? (
            <button type="button" className="signdlg__btn" onClick={() => runRef.current?.abort()}>Cancel</button>
          ) : result ? (
            <>
              <button type="button" className="signdlg__btn" onClick={() => ctx.download(result.blob, result.fileName)}>Download</button>
              {ctx.openTool && (
                <button type="button" className="signdlg__btn" onClick={() => ctx.openTool?.('scan-to-editable', result.pdf)} title="Straighten the pages and rebuild them as a real, editable document">
                  Recreate as digital document
                </button>
              )}
              <button type="button" className="signdlg__btn signdlg__btn--primary" onClick={openInEditor} autoFocus>Open in editor</button>
            </>
          ) : (
            <button type="button" className="signdlg__btn signdlg__btn--primary" onClick={() => void build()} disabled={!ready.length || working}>
              {working ? 'Processing pages…' : `Create PDF (${plural(ready.length, 'page')})`}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export const tool: ToolDef = {
  id: 'scan-to-pdf',
  title: 'Scan to PDF',
  description: 'Use your camera or photos to scan paper into a clean PDF',
  icon: 'scan',
  category: 'convert',
  noDocument: true,
  Panel: ScanPanel,
};
