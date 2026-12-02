/**
 * View-state continuity — the user's zoom, position, rotation, spread and scroll
 * direction survive everything that isn't a deliberate view change.
 *
 * Why this exists: many edits swap the document IN PLACE (`openDocumentBuffer`
 * — text-edit exit, organize, redaction, form fill, OCR), which mints a NEW
 * EmbedPDF documentId whose per-document plugin state starts at defaults
 * (automatic zoom ≈ 100%, page 1, no rotation/spread, vertical). The host can
 * also remount the whole viewer with new bytes (onDocumentReplaced, version
 * undo/redo). Each of these used to throw the user's view away ("zoom keeps
 * going back to 100%").
 *
 * One mechanism handles all of them: `useViewStateContinuity` keeps a live
 * snapshot of the current view (updated from plugin events), and whenever the
 * Viewer sees a new documentId it re-applies that snapshot once the new
 * document's layout is ready. A host remount round-trips the same snapshot via
 * `CasualPdfApi.getViewState()` → `<CasualPdf initialViewState>`. The zoom the
 * user picks is also remembered across sessions (localStorage) and applied to
 * freshly opened documents.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useScrollCapability, ScrollStrategy, type ScrollMetrics } from '@embedpdf/plugin-scroll/react';
import { useZoomCapability, type ZoomLevel } from '@embedpdf/plugin-zoom/react';
import { useRotateCapability } from '@embedpdf/plugin-rotate/react';
import { useSpreadCapability, SpreadMode } from '@embedpdf/plugin-spread/react';
import { useViewportCapability } from '@embedpdf/plugin-viewport/react';
import type { Rotation } from '@embedpdf/models';
import type { ViewState } from '../modes';

const PREFS_KEY = 'cpdf:view-prefs';

/** The user's remembered zoom (a mode like 'fit-width' or a numeric level). */
export function readPreferredZoom(): ViewState['zoom'] | undefined {
  try {
    const raw = window.localStorage.getItem(PREFS_KEY);
    if (!raw) return undefined;
    const z = (JSON.parse(raw) as { zoom?: unknown }).zoom;
    if (typeof z === 'number' && Number.isFinite(z) && z > 0) return z;
    if (z === 'automatic' || z === 'fit-page' || z === 'fit-width') return z;
  } catch { /* storage blocked / corrupt — fall back to the default */ }
  return undefined;
}
function writePreferredZoom(zoom: ViewState['zoom']) {
  try {
    window.localStorage.setItem(PREFS_KEY, JSON.stringify({ zoom }));
  } catch { /* storage blocked — the in-session continuity still works */ }
}

const frames = (n: number) =>
  new Promise<void>((resolve) => {
    const step = (left: number) => (left <= 0 ? resolve() : requestAnimationFrame(() => step(left - 1)));
    step(n);
  });

/**
 * `useScroll`'s page state only refreshes on page-change events, so after an
 * in-place reload it read `totalPages: 0` until the user scrolled (the status
 * bar showed "/ 0" and Organize opened with no pages). This also refreshes on
 * the new document's layout-ready event.
 */
export function useScrollState(documentId: string) {
  const { provides: scrollCap } = useScrollCapability();
  const [state, setState] = useState({ currentPage: 1, totalPages: 0 });
  useEffect(() => {
    if (!scrollCap) return;
    // An in-place swap (OCR, redaction, text edit) can register the new document
    // a frame or two after this runs, and its layout-ready event may already have
    // fired — so keep re-reading for a moment until the page count is real
    // (otherwise the status bar is stuck at "1 / 0").
    let raf = 0;
    let tries = 0;
    const read = () => {
      let total = 0;
      try {
        const s = scrollCap.forDocument(documentId);
        total = s.getTotalPages();
        setState({ currentPage: s.getCurrentPage(), totalPages: total });
      } catch { /* document not registered yet */ }
      if (!total && tries++ < 120 && typeof requestAnimationFrame !== 'undefined') raf = requestAnimationFrame(read);
    };
    read();
    const offPage = scrollCap.onPageChange((e) => {
      if (e.documentId === documentId) setState({ currentPage: e.pageNumber, totalPages: e.totalPages });
    });
    const offReady = scrollCap.onLayoutReady((e) => {
      if (e.documentId === documentId) read();
    });
    return () => { offPage(); offReady(); if (raf) cancelAnimationFrame(raf); };
  }, [scrollCap, documentId]);
  return state;
}

type Snapshot = Omit<ViewState, 'leftPanel' | 'rightPanel'>;

/**
 * Keep the view across document swaps. `initial` is applied to the FIRST
 * document (host remount carry-over, or just the remembered zoom); afterwards
 * every new documentId gets the live snapshot of the previous one.
 */
export function useViewStateContinuity({
  documentId,
  initial,
  scrollDir,
}: {
  documentId: string;
  initial?: Partial<ViewState>;
  scrollDir: 'vertical' | 'horizontal';
}) {
  const { provides: scrollCap } = useScrollCapability();
  const { provides: zoomCap } = useZoomCapability();
  const { provides: rotateCap } = useRotateCapability();
  const { provides: spreadCap } = useSpreadCapability();
  const { provides: viewportCap } = useViewportCapability();

  const scrollDirRef = useRef(scrollDir);
  scrollDirRef.current = scrollDir;
  // The live snapshot of the document currently shown.
  const snapRef = useRef<Partial<Snapshot> | null>(
    initial ? { ...initial } : (() => { const z = readPreferredZoom(); return z !== undefined ? { zoom: z } : null; })(),
  );
  // Restoring: plugin events of the NEW document (its defaults) must not
  // overwrite the snapshot we are about to apply. Set synchronously during the
  // render that first sees a new documentId, so no event slips in before.
  const restoringRef = useRef<string | null>(snapRef.current ? documentId : null);
  // The user navigated during a restore → their move wins over the snapshot.
  const userMovedRef = useRef(false);
  const lastDocRef = useRef(documentId);
  if (lastDocRef.current !== documentId) {
    lastDocRef.current = documentId;
    if (snapRef.current) restoringRef.current = documentId;
  }

  const capture = useCallback((committed?: ScrollMetrics): Snapshot | null => {
    if (!scrollCap || !zoomCap) return null;
    try {
      const zoom = zoomCap.forDocument(documentId).getState().zoomLevel;
      const metrics = committed ?? scrollCap.forDocument(documentId).getMetrics();
      const horizontal = scrollDirRef.current === 'horizontal';
      // The page under the viewport's top-left reading point.
      const vis = [...metrics.pageVisibilityMetrics].sort((a, b) =>
        horizontal ? a.viewportX - b.viewportX || a.viewportY - b.viewportY : a.viewportY - b.viewportY || a.viewportX - b.viewportX,
      )[0];
      return {
        zoom: zoom as ViewState['zoom'],
        page: vis?.pageNumber ?? metrics.currentPage ?? 1,
        pageX: vis?.original.pageX ?? 0,
        pageY: vis?.original.pageY ?? 0,
        viewportX: vis?.viewportX ?? 0,
        viewportY: vis?.viewportY ?? 0,
        rotation: (rotateCap?.forDocument(documentId).getRotation() ?? 0) as ViewState['rotation'],
        spread: (spreadCap?.forDocument(documentId).getSpreadMode() ?? SpreadMode.None) as ViewState['spread'],
        scroll: scrollDirRef.current,
      };
    } catch {
      return null; // document not ready / already closed
    }
  }, [scrollCap, zoomCap, rotateCap, spreadCap, documentId]);

  // Track the live view of the current document (skipped while restoring).
  useEffect(() => {
    if (!scrollCap || !zoomCap) return;
    const update = (committed?: ScrollMetrics) => {
      if (restoringRef.current === documentId) return;
      const s = capture(committed);
      if (s) snapRef.current = s;
    };
    const offs = [
      scrollCap.onScroll((e) => { if (e.documentId === documentId) update(e.metrics); }),
      zoomCap.onStateChange((e) => {
        if (e.documentId !== documentId || restoringRef.current === documentId) return;
        const prev = snapRef.current?.zoom;
        update();
        // A deliberate zoom pick becomes the remembered default for new documents.
        if (e.state.zoomLevel !== prev) writePreferredZoom(e.state.zoomLevel as ViewState['zoom']);
      }),
      rotateCap?.onRotateChange((e) => { if (e.documentId === documentId) keepReadingPage(); }),
      spreadCap?.onSpreadChange((e) => { if (e.documentId === documentId) keepReadingPage(); }),
    ];
    // Rotate / spread re-lay the whole document (pages change size and rows), so
    // the old scroll offset points somewhere else — often a blank gap. Bring the
    // page the user was reading back into view, then re-capture.
    let keepToken = 0;
    function keepReadingPage() {
      if (restoringRef.current === documentId) return;
      const page = snapRef.current?.page;
      const token = ++keepToken;
      void (async () => {
        await frames(2);
        if (token !== keepToken || !scrollCap) return;
        try {
          if (page) scrollCap.forDocument(documentId).scrollToPage({ pageNumber: page, behavior: 'instant' });
        } catch { /* document closed */ }
        await frames(2);
        if (token === keepToken) update();
      })();
    }
    return () => { keepToken++; offs.forEach((off) => off?.()); };
  }, [scrollCap, zoomCap, rotateCap, spreadCap, documentId, capture]);
  // Scroll direction is Viewer state — fold it into the snapshot when it changes.
  useEffect(() => {
    if (snapRef.current && restoringRef.current !== documentId) snapRef.current = { ...snapRef.current, scroll: scrollDir };
  }, [scrollDir, documentId]);

  // Re-apply the snapshot to a new document once its layout is ready.
  useEffect(() => {
    if (restoringRef.current !== documentId) return;
    if (!scrollCap || !zoomCap || !viewportCap) return;
    const snap = snapRef.current;
    let cancelled = false;
    let off: (() => void) | undefined;
    userMovedRef.current = false;
    const markUser = () => { userMovedRef.current = true; };
    const vp = document.querySelector('.cpdf__viewport');
    vp?.addEventListener('wheel', markUser, { passive: true });
    vp?.addEventListener('touchstart', markUser, { passive: true });
    vp?.addEventListener('keydown', markUser);
    document.addEventListener('cpdf:navigate', markUser);
    const unlisten = () => {
      vp?.removeEventListener('wheel', markUser);
      vp?.removeEventListener('touchstart', markUser);
      vp?.removeEventListener('keydown', markUser);
      document.removeEventListener('cpdf:navigate', markUser);
    };
    const finish = () => {
      unlisten();
      if (restoringRef.current === documentId) restoringRef.current = null;
      const s = capture();
      if (s && !cancelled) snapRef.current = s;
    };
    const apply = async () => {
      if (!snap) return finish();
      const scroll = scrollCap.forDocument(documentId);
      const viewport = viewportCap.forDocument(documentId);
      // Layout-affecting settings first: they each re-fit an automatic zoom.
      if (snap.scroll && snap.scroll !== 'vertical') scrollCap.setScrollStrategy(ScrollStrategy.Horizontal, documentId);
      if (snap.spread && snap.spread !== SpreadMode.None) spreadCap?.forDocument(documentId).setSpreadMode(snap.spread as SpreadMode);
      if (snap.rotation) rotateCap?.forDocument(documentId).setRotation(snap.rotation as Rotation);
      if (snap.zoom !== undefined) zoomCap.forDocument(documentId).requestZoom(snap.zoom as ZoomLevel);
      await frames(2);
      if (cancelled) return;
      // A fresh open only carries the remembered zoom: never move the view —
      // the user may already be navigating (e.g. pressed Last page while the
      // document was still laying out).
      const total = scroll.getTotalPages();
      if (snap.page && total > 0 && !userMovedRef.current) {
        const pageNumber = Math.min(Math.max(1, snap.page), total);
        // Put the page's top-left at the viewport's top-left, then shift by the
        // remembered in-page offset (page units × the new scale) so the same
        // line of the page is back at the same place on screen.
        scroll.scrollToPage({ pageNumber, behavior: 'instant' });
        await frames(2);
        if (cancelled) return;
        // Measure where the page actually landed with the SAME metrics model
        // the snapshot came from (robust to rotation / spread / centering),
        // then move by the difference.
        const scale = zoomCap.forDocument(documentId).getState().currentZoomLevel || 1;
        const m = viewport.getMetrics();
        const vis = scroll.getMetrics().pageVisibilityMetrics.find((v) => v.pageNumber === pageNumber);
        if (vis && pageNumber === snap.page) {
          const pageTop = m.scrollTop + vis.viewportY - vis.original.pageY * scale;
          const pageLeft = m.scrollLeft + vis.viewportX - vis.original.pageX * scale;
          const y = pageTop + (snap.pageY ?? 0) * scale - (snap.viewportY ?? 0);
          const x = pageLeft + (snap.pageX ?? 0) * scale - (snap.viewportX ?? 0);
          viewport.scrollTo({ x: Math.max(0, x), y: Math.max(0, y), behavior: 'instant' });
        }
        await frames(2);
      }
      if (!cancelled) finish();
    };
    off = scrollCap.onLayoutReady((e) => {
      if (e.documentId !== documentId) return;
      queueMicrotask(() => { off?.(); off = undefined; });
      void apply();
    });
    return () => { cancelled = true; off?.(); unlisten(); };
  }, [scrollCap, zoomCap, viewportCap, rotateCap, spreadCap, documentId, capture]);

  /** The current view (for a host remount to hand back via initialViewState). */
  const getViewState = useCallback((): Partial<Snapshot> | null => {
    if (restoringRef.current === documentId) return snapRef.current;
    return capture() ?? snapRef.current;
  }, [capture, documentId]);

  return { getViewState };
}
