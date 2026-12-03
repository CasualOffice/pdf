// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

// ── Visual-order geometry patch ──────────────────────────────────────────────
// PDFium enumerates text chars in content-stream order, which frequently
// doesn't match visual reading order (multi-column layouts, headers/footers
// rendered after body, bottom-up content streams from some PDF generators).
// The EmbedPDF selection plugin uses char indices as selection boundaries, so
// if the visual "top" of a page has a high PDFium char index and the "bottom"
// has a low one, drag selection spans everything in between.
//
// Fix: wrap getPageGeometry to sort runs top→bottom / left→right and remap
// charStart values to be sequential in that visual order.  Wrap getTextSlices
// to translate visual-order charIndex/charCount back to PDFium-native indices
// so clipboard text extraction still works correctly.

type Run = {
  rect: { x: number; y: number; width: number; height: number };
  charStart: number;
  glyphs: unknown[];
  [k: string]: unknown;
};
type RemappedRun = Run & { _origCharStart: number };
type PageGeo = { runs: RemappedRun[]; [k: string]: unknown };

function sortAndRemapGeo(geo: { runs: Run[]; [k: string]: unknown }): PageGeo {
  // Group runs into visual lines using a 5-pt floor bucket, then sort lines
  // top→bottom and runs within each line left→right.
  const SNAP = 5;
  const sorted = [...geo.runs].sort((a, b) => {
    const aY = Math.floor(a.rect.y / SNAP) * SNAP;
    const bY = Math.floor(b.rect.y / SNAP) * SNAP;
    return aY !== bY ? aY - bY : a.rect.x - b.rect.x;
  });
  let next = 0;
  const runs: RemappedRun[] = sorted.map(r => {
    const mapped = { ...r, charStart: next, _origCharStart: r.charStart };
    next += r.glyphs.length;
    return mapped;
  });
  return { ...geo, runs };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function makeVisualOrderEngine(engine: any): any {
  // Per-document, per-page cache of remapped geometry.
  const geoCache = new Map<string, Map<number, PageGeo>>();

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const wrapped = Object.create(engine) as any;

  wrapped.getPageGeometry = (doc: { id: string }, page: { index: number }) => {
    const task = engine.getPageGeometry(doc, page);
    const origWait = task.wait.bind(task);
    task.wait = (onOk: (g: PageGeo) => void, onErr: (e: unknown) => void) => {
      origWait((geo: { runs: Run[]; [k: string]: unknown }) => {
        const remapped = sortAndRemapGeo(geo);
        let docMap = geoCache.get(doc.id);
        if (!docMap) {
          // Bound the cache — each openDocumentBuffer/reload (text-edit commit,
          // redaction, organize) mints a fresh doc.id, so without eviction this
          // Map grows for the whole session. Drop the oldest documents' geometry
          // (never the one being cached now) when a new document appears.
          const MAX_DOCS = 4;
          while (geoCache.size >= MAX_DOCS) {
            const oldest = geoCache.keys().next().value;
            if (oldest === undefined || oldest === doc.id) break;
            geoCache.delete(oldest);
          }
          docMap = new Map();
          geoCache.set(doc.id, docMap);
        }
        docMap.set(page.index, remapped);
        onOk(remapped);
      }, onErr);
    };
    task.toPromise = () => new Promise((res, rej) => task.wait(res, rej));
    return task;
  };

  wrapped.getTextSlices = (
    doc: { id: string },
    slices: { pageIndex: number; charIndex: number; charCount: number }[],
  ) => {
    if (slices.length === 0) return engine.getTextSlices(doc, slices);

    const docMap = geoCache.get(doc.id);

    // For each original slice, expand to the PDFium-native slices it maps to.
    // Each group keeps visual order (sorted by visualStart) so concatenation
    // produces reading-order text.
    const groups: {
      slice: { pageIndex: number; charIndex: number; charCount: number };
      visualStart: number;
    }[][] = slices.map(() => []);

    for (let i = 0; i < slices.length; i++) {
      const s = slices[i];
      const geo = docMap?.get(s.pageIndex);
      if (!geo) {
        groups[i].push({ slice: s, visualStart: s.charIndex });
        continue;
      }
      const vFrom = s.charIndex;
      const vTo   = s.charIndex + s.charCount - 1;
      for (const run of geo.runs) {
        const rEnd = run.charStart + run.glyphs.length - 1;
        if (rEnd < vFrom || run.charStart > vTo) continue;
        const ovFrom = Math.max(vFrom, run.charStart);
        const ovTo   = Math.min(vTo, rEnd);
        const off    = ovFrom - run.charStart;
        groups[i].push({
          slice: {
            pageIndex: s.pageIndex,
            charIndex: run._origCharStart + off,
            charCount: ovTo - ovFrom + 1,
          },
          visualStart: ovFrom,
        });
      }
      groups[i].sort((a, b) => a.visualStart - b.visualStart);
    }

    const flat = groups.flat().map(e => e.slice);
    const origTask = engine.getTextSlices(doc, flat);
    return {
      wait(onOk: (texts: string[]) => void, onErr: (e: unknown) => void) {
        origTask.wait((texts: string[]) => {
          let j = 0;
          const result = groups.map(g => g.map(() => texts[j++] ?? '').join(''));
          onOk(result);
        }, onErr);
      },
      abort(r?: unknown) { return origTask.abort?.(r); },
      toPromise(): Promise<string[]> {
        return new Promise((res, rej) => this.wait(res, rej));
      },
    };
  };

  return wrapped;
}
import { createPluginRegistration, type DocumentState } from '@embedpdf/core';
import { PdfErrorCode } from '@embedpdf/models';
import { Illustration } from './ui/illustrations';
import { EmbedPDF } from '@embedpdf/core/react';
import { usePdfiumEngine } from '@embedpdf/engines/react';
import { ViewportPluginPackage } from '@embedpdf/plugin-viewport/react';
import { ScrollPluginPackage } from '@embedpdf/plugin-scroll/react';
import { DocumentManagerPluginPackage, DocumentContent, useDocumentManagerCapability } from '@embedpdf/plugin-document-manager/react';
import { RenderPluginPackage } from '@embedpdf/plugin-render/react';
import { InteractionManagerPluginPackage } from '@embedpdf/plugin-interaction-manager/react';
import { ZoomPluginPackage } from '@embedpdf/plugin-zoom/react';
import { RotatePluginPackage } from '@embedpdf/plugin-rotate/react';
import { SpreadPluginPackage } from '@embedpdf/plugin-spread/react';
import { FullscreenPluginPackage } from '@embedpdf/plugin-fullscreen/react';
import { PanPluginPackage } from '@embedpdf/plugin-pan/react';
import { SearchPluginPackage } from '@embedpdf/plugin-search/react';
import { SelectionPluginPackage } from '@embedpdf/plugin-selection/react';
import { ThumbnailPluginPackage } from '@embedpdf/plugin-thumbnail/react';
import { BookmarkPluginPackage } from '@embedpdf/plugin-bookmark/react';
import { AnnotationPluginPackage } from '@embedpdf/plugin-annotation/react';
import { FormPluginPackage } from '@embedpdf/plugin-form/react';
import { SignaturePluginPackage, SignatureMode } from '@embedpdf/plugin-signature/react';
import { HistoryPluginPackage } from '@embedpdf/plugin-history/react';
import { ExportPluginPackage } from '@embedpdf/plugin-export/react';
import { TilingPluginPackage } from '@embedpdf/plugin-tiling/react';
import { Viewer } from './ui/chrome';
import { EXTRA_TOOLS } from './annotation-tools';
// The engine's PDFium wasm is served from OUR bundle (hashed, HTTP-cached, offline
// in desktop) — the EmbedPDF default fetches 4.6 MB from jsdelivr on every cold
// load, which dominated time-to-first-page and failed offline. It's the same
// @embedpdf/pdfium build the text-edit path already loads, so one download serves both.
import pdfiumWasmUrl from '@embedpdf/pdfium/pdfium.wasm?url';
// Absolute: the engine runs in a worker, where a page-relative URL wouldn't resolve.
const ENGINE_CONFIG = {
  wasmUrl: typeof document !== 'undefined' ? new URL(pdfiumWasmUrl, document.baseURI).href : pdfiumWasmUrl,
};
import { Icon } from './ui/icons';
import { Toaster } from './ui/toast';
import { EditorErrorBoundary } from './ui/error-boundary';
import './ui/viewer.css';
import type { CasualPdfProps, Mode } from './modes';
import { allowedModes, clampMode } from './modes';

/**
 * The single embeddable surface for all of Casual PDF. The same component backs
 * the web app, the desktop shell, and third-party embeds; `mode` and `collab`
 * are runtime flags on this one core (docs/ARCHITECTURE.md §2b).
 *
 * Phase 1 layers the production viewer onto the PDFium-WASM engine: virtualized
 * scroll + tiling, zoom / fit modes, rotate, page nav, two-page spread, text
 * search + selection, thumbnails, pan, and fullscreen — all via EmbedPDF
 * plugins, driven by the floating toolbar in ./ui/chrome. The annotation
 * overlay, suggest-mode review, and collab binding layer on in Phases 2–3.
 */
/**
 * Keeps the Viewer mounted across in-session document swaps. A text-edit or
 * redact commit reloads the document via `openDocumentBuffer`, which mints a NEW
 * documentId and briefly flips `isLoaded` to false. Without this latch the
 * loading spinner would replace the Viewer and REMOUNT it — resetting its
 * text-edit session, per-commit undo stacks, and active tool. Once the first
 * document has loaded we always render the Viewer (React reuses the instance
 * across the changing documentId prop, preserving its state); the spinner shows
 * only on the very first load.
 */
/**
 * Why a document didn't open — and what the user can do about it. Password-
 * protected PDFs get an unlock form (retryDocument with the password) instead of
 * a dead end; other causes get their own plain-language message.
 */
/** Calls `onLoaded` once each time `loaded` turns true. */
function WhenLoaded({ loaded, onLoaded }: { loaded: boolean; onLoaded: () => void }) {
  const cb = useRef(onLoaded);
  cb.current = onLoaded;
  useEffect(() => { if (loaded) cb.current(); }, [loaded]);
  return null;
}

function OpenError({ documentId, state, src, onRequestOpen, onPasswordTried }: { documentId: string; state: DocumentState; src?: string; onRequestOpen?: () => void; onPasswordTried?: (password: string) => void }) {
  const { provides: docCap } = useDocumentManagerCapability();
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  // PDFium reports a missing/unreachable URL as a format error — ask the network.
  const [unreachable, setUnreachable] = useState(false);
  useEffect(() => {
    if (!src || src.startsWith('blob:') || src.startsWith('data:')) return;
    let off = false;
    fetch(src, { method: 'HEAD' }).then((r) => { if (!off && !r.ok) setUnreachable(true); }, () => { if (!off) setUnreachable(true); });
    return () => { off = true; };
  }, [src]);
  const needsPassword = state.errorCode === PdfErrorCode.Password;
  const wrong = needsPassword && !!state.passwordProvided;
  const msg = String(state.error ?? '');
  const copy = needsPassword
    ? { title: 'This PDF is password-protected', sub: wrong ? 'That password didn’t work. Check it and try again.' : 'Enter the password to open it. It stays on this device.' }
    : unreachable || state.errorCode === PdfErrorCode.NotFound || /404|not found|failed to fetch|network/i.test(msg)
      ? { title: 'We couldn’t load this file', sub: 'The link may be broken, the file moved, or the connection dropped.' }
      : state.errorCode === PdfErrorCode.WrongFormat
        ? { title: 'This file isn’t a readable PDF', sub: 'It may be damaged, incomplete, or a different file type.' }
        : { title: 'Couldn’t open this PDF', sub: 'It may be damaged or use a feature we don’t support yet.' };
  const unlock = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!password || !docCap) return;
    setBusy(true);
    try {
      onPasswordTried?.(password);
      await docCap.retryDocument(documentId, { password }).toPromise();
    } catch { /* the state's error explains it */ }
    setBusy(false);
  };
  return (
    <div className="cpdf__status" role="alert">
      <Illustration name={needsPassword ? 'protect' : unreachable || /failed to fetch|network/i.test(msg) ? 'offline' : 'error'} size={120} className="cpdf__status-illus" />
      <span className="cpdf__status-title">{copy.title}</span>
      <span className="cpdf__status-sub">{copy.sub}</span>
      {needsPassword && (
        <form className="cpdf__unlock" onSubmit={unlock}>
          <input
            type="password"
            className="cpdf__unlock-input"
            aria-label="Document password"
            aria-invalid={wrong}
            autoFocus
            autoComplete="off"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="Password"
          />
          <button type="submit" className="cpdf__btn cpdf__btn--primary" disabled={!password || busy}>{busy ? 'Opening…' : 'Open'}</button>
        </form>
      )}
      {onRequestOpen && (
        <button type="button" className="cpdf__btn" onClick={onRequestOpen}>Open another file</button>
      )}
    </div>
  );
}

function ViewerHost({ isLoaded, loading, children }: { isLoaded: boolean; loading: ReactNode; children: ReactNode }) {
  const everLoaded = useRef(false);
  if (isLoaded) everLoaded.current = true;
  return <>{everLoaded.current ? children : loading}</>;
}

export function CasualPdf({ src, sessionId: sessionIdProp, initialViewState, mode = 'view', onModeChange, apiRef, onEdited, onDocumentReplaced, onDocumentUpdated, onUndo, onRedo, hostHistory, onHistoryChange, collab, identity, role, actions, headerStart, headerTitle, headerEnd, initialTask, initialCommand, onStarted, aiPanel, onRequestOpen, onPasswordAccepted, className, style }: CasualPdfProps) {
  const { engine, isLoading, error } = usePdfiumEngine(ENGINE_CONFIG);
  const triedPasswordRef = useRef<string | null>(null);
  // One editing session per mount unless the host names it (so it can survive
  // the host's version remounts too). Solo comments are kept per session.
  const [ownSessionId] = useState(() => `s-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`);
  const sessionId = sessionIdProp ?? ownSessionId;
  // Suggest = proposals someone ELSE accepts or rejects; its review surface rides
  // the shared session. Solo there is no reviewer, so Suggest is offered only
  // with collab on (the switch explains why when it's off) — never a mode that
  // silently does the same as Edit.
  const roleModes: readonly Mode[] = role ? allowedModes(role) : ['view', 'suggest', 'edit'];
  const granted: readonly Mode[] = collab ? roleModes : roleModes.filter((m) => m !== 'suggest');
  // Clamp the requested mode to what the role permits (defense-in-depth — the
  // collab server is the real enforcer). A viewer asked to `edit` renders `view`.
  const roleMode = role ? clampMode(mode, role) : mode;
  const effectiveMode: Mode = granted.includes(roleMode) ? roleMode : granted.includes('edit') ? 'edit' : 'view';
  // The mode a tool pick in View switches to (edit if granted, else suggest);
  // null = read-only role, so the editing tasks are hidden.
  const writeMode = granted.includes('edit') ? 'edit' : granted.includes('suggest') ? 'suggest' : null;

  // Wrap the engine so geometry runs are sorted in visual reading order.
  // This fixes drag-selection on PDFs whose content stream order ≠ visual order.
  const patchedEngine = useMemo(
    () => (engine ? makeVisualOrderEngine(engine) : null),
    [engine],
  );

  const plugins = useMemo(
    () => [
      createPluginRegistration(DocumentManagerPluginPackage, {
        initialDocuments: [{ url: src }],
      }),
      createPluginRegistration(ViewportPluginPackage),
      createPluginRegistration(ScrollPluginPackage),
      createPluginRegistration(RenderPluginPackage),
      createPluginRegistration(TilingPluginPackage),
      createPluginRegistration(InteractionManagerPluginPackage),
      createPluginRegistration(ZoomPluginPackage),
      createPluginRegistration(RotatePluginPackage),
      createPluginRegistration(SpreadPluginPackage),
      createPluginRegistration(FullscreenPluginPackage),
      createPluginRegistration(PanPluginPackage),
      createPluginRegistration(SearchPluginPackage),
      createPluginRegistration(SelectionPluginPackage),
      // width drives the virtualized row geometry; keep it in sync with the CSS
      // so thumbnails keep page aspect (not square) and rows don't overlap.
      createPluginRegistration(ThumbnailPluginPackage, { width: 132, gap: 6, labelHeight: 18, imagePadding: 3, paddingY: 4 }),
      createPluginRegistration(BookmarkPluginPackage),
      createPluginRegistration(HistoryPluginPackage),
      // Text box: starts empty, a usable size, in the text colour (EmbedPDF's
      // default is a red 100×20pt "Insert text" box). It grows as you type (chrome.tsx).
      createPluginRegistration(AnnotationPluginPackage, {
        tools: [
          { id: 'freeText', defaults: { contents: '', fontColor: '#1f2430' }, clickBehavior: { enabled: true, defaultSize: { width: 180, height: 24 }, defaultContent: '' } },
          // Links: drag a rectangle (or click for a 120×20 pt area); the viewer
          // then asks where it goes (LinkDialog). Thin blue underline.
          { id: 'link', defaults: { strokeColor: '#1a5fd6', strokeWidth: 1 }, clickBehavior: { enabled: true, defaultSize: { width: 120, height: 20 } } },
          // Callout: same text colour as a text box; stays a one-shot tool.
          { id: 'freeTextCallout', defaults: { contents: '', fontColor: '#1f2430' } },
          // Cloud, measure (distance/perimeter/area) and the ink eraser's mode.
          ...EXTRA_TOOLS,
        ],
        // Link clicks are routed through the viewer (chrome.tsx): page links
        // jump; web/email links ask first and only http(s)/mailto ever open.
        autoOpenLinks: false,
      }),
      createPluginRegistration(FormPluginPackage),
      // E-signature: draw/type a signature, then place it as a stamp/ink
      // annotation (the plugin registers signatureStamp/signatureInk tools into
      // the annotation plugin, so placements render via the AnnotationLayer).
      // A placed signature lands at a usable size (the plugin default fits a
      // wide typed signature into 150×50 → ~15pt tall).
      createPluginRegistration(SignaturePluginPackage, { mode: SignatureMode.SignatureOnly, defaultSize: { width: 240, height: 80 } }),
      createPluginRegistration(ExportPluginPackage),
    ],
    [src],
  );

  if (error) {
    return (
      <div className={className} style={style} data-casual-pdf-mode={effectiveMode}>
        <div className="cpdf__status" role="alert">
          <span className="cpdf__status-icon cpdf__status-icon--error">
            <Icon name="warning" size={40} />
          </span>
          <span className="cpdf__status-title">Couldn’t load the PDF engine</span>
          <span className="cpdf__status-sub">Check your connection and reload the page.</span>
        </div>
      </div>
    );
  }

  if (isLoading || !engine || !patchedEngine) {
    return (
      <div className={className} style={style} data-casual-pdf-mode={effectiveMode}>
        <div className="cpdf__status">
          <span className="cpdf__spinner" aria-hidden="true" />
          <span className="cpdf__status-title">Loading PDF engine…</span>
        </div>
      </div>
    );
  }

  return (
    <div className={className} style={style} data-casual-pdf-mode={effectiveMode}>
      <Toaster />
      <EmbedPDF engine={patchedEngine} plugins={plugins}>
        {({ activeDocumentId }) =>
          activeDocumentId ? (
            <DocumentContent documentId={activeDocumentId}>
              {({ isLoaded, isError, documentState }) =>
                isError ? (
                  // Keep the app chrome (menus, Open, theme…) — a file that won't
                  // open must never strand the user on a bare error screen.
                  <div className="cpdf cpdf--error">
                    {(headerStart || headerEnd) && (
                      <header className="cpdf__head">
                        <div className="cpdf__head-start">{headerStart}</div>
                        <div className="cpdf__head-title">{headerTitle}</div>
                        <div className="cpdf__head-end">{headerEnd}</div>
                      </header>
                    )}
                    <OpenError documentId={activeDocumentId} state={documentState} src={src} onRequestOpen={onRequestOpen} onPasswordTried={(p) => { triedPasswordRef.current = p; }} />
                  </div>
                ) : (
                  <ViewerHost
                    isLoaded={isLoaded}
                    loading={
                      <div className="cpdf__status">
                        <span className="cpdf__spinner" aria-hidden="true" />
                        <span className="cpdf__status-title">Loading document…</span>
                      </div>
                    }
                  >
                    <EditorErrorBoundary variant="view" label="The viewer">
                    <WhenLoaded loaded={isLoaded} onLoaded={() => {
                      // Only a password that actually OPENED the file is reported
                      // (a wrong one used to raise "Remove password" — UXD-16).
                      const p = triedPasswordRef.current;
                      triedPasswordRef.current = null;
                      if (p) onPasswordAccepted?.(p);
                    }} />
                    <Viewer sessionId={sessionId} documentId={activeDocumentId} mode={effectiveMode} onModeChange={onModeChange} apiRef={apiRef} onEdited={onEdited} onDocumentReplaced={onDocumentReplaced} onDocumentUpdated={onDocumentUpdated} onUndo={onUndo} onRedo={onRedo} hostHistory={hostHistory} onHistoryChange={onHistoryChange} collab={collab} identity={identity} engine={patchedEngine} actions={actions} writeMode={writeMode} modes={granted} headerStart={headerStart} headerTitle={headerTitle} headerEnd={headerEnd} initialTask={initialTask} initialCommand={initialCommand} onStarted={onStarted} aiPanel={aiPanel} initialViewState={initialViewState} />
                    </EditorErrorBoundary>
                  </ViewerHost>
                )
              }
            </DocumentContent>
          ) : (
            <div className="cpdf__status">No document</div>
          )
        }
      </EmbedPDF>
    </div>
  );
}
