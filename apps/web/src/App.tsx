// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { CasualPdf, Icon, Illustration, allowedModes, useModalDialog, notify, Toaster, keyLabel, type Mode, type Role, type CasualPdfApi, type TaskAction, type TaskId, type ViewState } from '@casualoffice/pdf';
import { boundVersions, serialQueue } from './versions';
import { decideCollabServer, type CollabDecision } from './collab-allow';
import { runtimeSetting } from './runtime-config';
// The AI panel (agent loop, RAG, 50-type PII, transport) and the signing stack
// (node-forge) are large and used ON DEMAND — load them lazily so they stay out of
// the initial bundle. `signPdf` is dynamically imported at its call site.
const AiPanel = lazy(() => import('@casualoffice/pdf/ai').then((m) => ({ default: m.AiPanel })));
import { MenuBar, menuItemsOf, type MenuDef, type MenuItemDef } from './Menu';
import { SignDialog } from './SignDialog';
import { SignatureInfoDialog } from './SignatureInfoDialog';
import { PageFurnitureDialog } from './PageFurnitureDialog';
import { ToolsHub } from './tools/ToolsHub';
import { resolveDeepLink, deepLinkWrites, type DeepLink } from './deeplink';
import { TOOLS } from './tools/registry';
import { toolSession } from './tools/session';
import { ChunkErrorBoundary } from './ChunkErrorBoundary';
import { RestrictDialog, type RestrictPermissions } from './RestrictDialog';
import { PrintDialog, type PrintChoice } from './PrintDialog';
import { ShareDialog } from './ShareDialog';
import { saveSnapshot, listSnapshots, clearSnapshot, claimTabId, pickRecovery, snapshotKey, fileDocKey, relativeTime, type RecoverySnapshot } from './recovery';
import { isDesktop } from './desk-bridge-bootstrap';

// "Try sample": our own fictional agreement (text to redact, a table, a fillable
// form, signature lines), served with the app. Regenerate with
// apps/site/scripts/make-showcase-pdf.mjs apps/web/public/sample.pdf.
// Absolute: the engine fetches it from a worker, where a relative URL would
// resolve against the worker script (desktop builds use base './').
const DEFAULT_PDF = typeof document === 'undefined' ? 'sample.pdf' : new URL(`${import.meta.env.BASE_URL}sample.pdf`, document.baseURI).href;
const SAMPLE_TITLE = 'Sample rental agreement';

// Every blob: URL the app mints, with its size — so the version history can be
// bounded by bytes, not just by count (a 60 MB scan × 20 versions is 1.2 GB).
const blobUrlBytes = new Map<string, number>();
function objectUrlFor(blob: Blob): string {
  const url = URL.createObjectURL(blob);
  blobUrlBytes.set(url, blob.size);
  return url;
}
function revokeObjectUrlFor(url: string): void {
  blobUrlBytes.delete(url);
  URL.revokeObjectURL(url);
}
// Collab mode: the AI connects to a collab server's /api/ai (the server env —
// LLM_ENDPOINT/LLM_API_KEY — picks the provider). Set at deploy time; when unset
// the AI runs in desktop mode (the shell's local model) only.
// A runtime value (config.js, e.g. the Docker image's env) wins over the build-time one.
const COLLAB_WS_URL = runtimeSetting('collabUrl', import.meta.env.VITE_COLLAB_WS_URL as string | undefined);

// Badge states come ONLY from a real, structurally-found signature dictionary
// (audit SEC-3): 'verified' = intact + identity chained to a trusted authority,
// 'unverified' = intact but identity not verified (self-signed / unknown issuer),
// 'modified' = signed part intact but content added afterwards, 'invalid' =
// does not verify. No signature dictionary → 'unsigned' → no badge.
type SignatureStatus = 'verified' | 'unverified' | 'modified' | 'invalid' | 'unsigned' | 'unknown';
const SIGNATURE_BADGE: Partial<Record<SignatureStatus, { label: string; title: string }>> = {
  verified: { label: 'Signed', title: 'Signed by a verified identity — view details' },
  unverified: { label: 'Signed · unverified', title: 'Signature intact, but the signer’s identity is not verified — view details' },
  modified: { label: 'Changed after signing', title: 'Content was added after the document was signed — view details' },
  invalid: { label: 'Signature invalid', title: 'A signature in this document does not verify — view details' },
};

function titleFromSrc(value: string | null): string {
  if (!value) return '';
  if (value.startsWith('blob:')) return 'Untitled document';
  try {
    const url = new URL(value, typeof window === 'undefined' ? 'http://localhost' : window.location.href);
    const last = decodeURIComponent(url.pathname.split('/').filter(Boolean).pop() || '');
    return (last || url.hostname || 'PDF document').replace(/\.pdf$/i, '') || 'PDF document';
  } catch {
    const last = value.split(/[\\/]/).filter(Boolean).pop() || value;
    return decodeURIComponent(last).replace(/\.pdf$/i, '') || 'PDF document';
  }
}

// Theme: the user's explicit choice is remembered; until they make one, follow
// the OS (prefers-color-scheme), live. Storage can throw (private mode, blocked
// site data) — then the OS preference simply applies every visit.
const THEME_KEY = 'casualpdf.theme';
function storedTheme(): 'dark' | 'light' | null {
  try {
    const v = window.localStorage.getItem(THEME_KEY);
    return v === 'dark' || v === 'light' ? v : null;
  } catch {
    return null;
  }
}
function osPrefersDark(): boolean {
  try {
    return window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
  } catch {
    return false;
  }
}

// Returns the URL from ?src= param, or null (welcome screen) when none is set.
function initialSrc(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return safeDocumentUrl(new URL(window.location.href).searchParams.get('src'));
  } catch {
    return null;
  }
}

/** `?src=` is attacker-controllable (a shared link): only http(s) — resolved
 *  against this page — or blob: URLs may load. `javascript:`, `data:`, `file:`
 *  and friends are refused so they can never reach fetch / window.open. */
export function safeDocumentUrl(raw: string | null): string | null {
  if (!raw) return null;
  try {
    const u = new URL(raw, window.location.href);
    return u.protocol === 'http:' || u.protocol === 'https:' || u.protocol === 'blob:' ? raw : null;
  } catch {
    return null;
  }
}


/** Welcome-screen shortcuts: pick a job, then the file opens straight into it. */
const WELCOME_TASKS: { task: TaskId; label: string; hint: string; icon: 'sign' | 'redact' | 'organize' | 'text-edit' | 'comments' | 'stamp' }[] = [
  { task: 'sign', label: 'Sign a PDF', hint: 'Signature, certify, request', icon: 'sign' },
  { task: 'comment', label: 'Review & comment', hint: 'Highlight, notes, threads', icon: 'comments' },
  { task: 'edit', label: 'Edit text', hint: 'Fix typos, names, numbers', icon: 'text-edit' },
  { task: 'redact', label: 'Redact', hint: 'Permanently remove content', icon: 'redact' },
  { task: 'pages', label: 'Organize pages', hint: 'Reorder, rotate, extract, merge', icon: 'organize' },
  { task: 'pages', label: 'Watermark & number', hint: 'Watermark, header, Bates', icon: 'stamp' },
];

/** Keyboard shortcut reference ("?" or Menu → Keyboard shortcuts). Kept next to
 *  the handlers' owners: app keys here, tool keys in the SDK's TOOLS table. */
const SHORTCUTS: { title: string; items: [string, string][] }[] = [
  { title: 'General', items: [['Open', '⌘O'], ['Save / Download', '⌘S'], ['Print', '⌘P'], ['Find', '⌘F'], ['Read aloud', '⌘⇧U'], ['Undo / Redo', '⌘Z / ⌘⇧Z'], ['Shortcuts', '?']] },
  { title: 'Annotations', items: [['Select', 'V'], ['Highlight · Underline', 'H · U'], ['Strike · Squiggly', 'K · G'], ['Pen · Text box · Note', 'D · T · N'], ['Rectangle · Ellipse · Arrow', 'R · O · A'], ['Line · Eraser · Measure distance', 'L · E · M'], ['Copy · Paste · Duplicate', '⌘C · ⌘V · ⌘D'], ['Select all', '⌘A'], ['Nudge (×10 with ⇧)', '← ↑ ↓ →'], ['Delete', '⌫'], ['Cancel / deselect', 'Esc']] },
  { title: 'Organize pages', items: [['Move focus', '← ↑ ↓ →'], ['Select · add · range', 'Space · ⌘-click · ⇧-click'], ['Move selected pages', '⌥ + arrows / drag'], ['Rotate right / left', 'R / ⇧R'], ['Delete selected', '⌫']] },
];

/** Print a PDF (blob URL) through a hidden frame: the browser's own PDF viewer
 *  loads it and opens the system print dialog. Rejects with a plain message if
 *  the frame never loads (no built-in PDF viewer). */
function printInFrame(url: string): Promise<void> {
  document.querySelectorAll('iframe[data-print-frame]').forEach((f) => f.remove());
  const frame = document.createElement('iframe');
  frame.dataset.printFrame = 'true';
  frame.title = 'Print preview';
  frame.setAttribute('aria-hidden', 'true');
  frame.style.cssText = 'position:fixed;right:0;bottom:0;width:1px;height:1px;border:0;opacity:0;pointer-events:none';
  return new Promise((resolve, reject) => {
    const fail = window.setTimeout(() => {
      frame.remove();
      URL.revokeObjectURL(url);
      reject(new Error('Your browser couldn’t open the print preview. Use Save as print-ready PDF and print it from your PDF reader.'));
    }, 15_000);
    frame.onload = () => {
      window.clearTimeout(fail);
      try {
        frame.contentWindow?.focus();
        frame.contentWindow?.print();
        resolve();
      } catch {
        reject(new Error('Your browser blocked printing from the page. Use Save as print-ready PDF and print it from your PDF reader.'));
      }
      // Keep the frame while the print dialog is open; tidy up later.
      window.setTimeout(() => { frame.remove(); URL.revokeObjectURL(url); }, 120_000);
    };
    frame.src = url;
    document.body.appendChild(frame);
  });
}

/**
 * Professional PDF-editor shell: with a document open, the app's bar merges into
 * the editor's single header (menu · title · tasks · actions); the tool row,
 * view bar and panels live inside the
 * @casualoffice/pdf viewer. Open/Download/Print + theme are host concerns here.
 */
/** `?tool=<id>` deep link (SEO landing-page CTAs), read once at start-up. */
function initialDeepLink(): DeepLink | null {
  if (typeof window === 'undefined') return null;
  try {
    const link = resolveDeepLink(new URL(window.location.href).searchParams.get('tool'));
    if (link?.preset) toolSession.preset = link.preset;
    return link;
  } catch {
    return null;
  }
}

export function App() {
  // A deep link that hasn't been carried out yet; cleared once it has (so a
  // later remount / file open doesn't re-run it).
  const [deepLink, setDeepLink] = useState<DeepLink | null>(initialDeepLink);
  const [mode, setMode] = useState<Mode>(() => (deepLink && deepLinkWrites(deepLink) ? 'edit' : 'view'));
  const [src, setSrc] = useState<string | null>(initialSrc);
  // What the VIEWER is mounted from. Normally follows `src`; an in-place update
  // (the editor already shows the new bytes — e.g. leaving text editing) moves
  // `src` for history/recovery/signature checks but must not remount the viewer.
  const [viewerSrc, setViewerSrc] = useState<string | null>(initialSrc);
  const inPlaceRef = useRef(false);
  useEffect(() => {
    if (inPlaceRef.current) { inPlaceRef.current = false; return; }
    setViewerSrc(src);
  }, [src]);
  const [title, setTitle] = useState(() => titleFromSrc(initialSrc()));
  const [dark, setDark] = useState(() => (typeof window === 'undefined' ? false : (storedTheme() ?? (osPrefersDark() ? 'dark' : 'light')) === 'dark'));
  const toggleTheme = () => {
    const next = !dark;
    setDark(next);
    try { window.localStorage.setItem(THEME_KEY, next ? 'dark' : 'light'); } catch { /* not persisted — still applies now */ }
  };
  const [about, setAbout] = useState(false);
  const [sigInfo, setSigInfo] = useState(false);
  const [certSigning, setCertSigning] = useState(false);
  const [signBusy, setSignBusy] = useState(false);
  const [pendingVisibleSignature, setPendingVisibleSignature] = useState(false);
  const [pageFurniture, setPageFurniture] = useState(false);
  // Tools hub: null = closed, '' = the grid, '<id>' = that tool directly.
  // `?tool=<id>` deep links open it through `deepLink` (deeplink.ts): tools that
  // need no document right away, the others once the PDF has loaded — never
  // before (a tool that reads the document on mount would find none).
  const [toolsHub, setToolsHub] = useState<string | null>(null);
  const [restricting, setRestricting] = useState(false);
  const [restrictBusy, setRestrictBusy] = useState(false);
  // Transient status for file-picker-triggered long ops that have no button to
  // carry a busy state (e.g. Insert/merge PDF) → a small live-region toast.
  const [busyMsg, setBusyMsg] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  // Unsaved-changes guard: the action waiting on the in-app "Discard?" dialog.
  const [discardAsk, setDiscardAsk] = useState<null | { proceed: () => void }>(null);
  // Viewer-side undo availability (annotation history / text-edit steps); the
  // version stacks below add the document-level steps.
  const [viewerHist, setViewerHist] = useState({ canUndo: false, canRedo: false });
  // A certified document: edits would invalidate the signature, so editing is
  // an explicit choice ("Edit anyway") per document.
  const [signedEditOk, setSignedEditOk] = useState(false);
  const [signatureStatus, setSignatureStatus] = useState<SignatureStatus>('unknown');
  const [recovery, setRecovery] = useState<RecoverySnapshot | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const dragCounterRef = useRef(0);
  const fileRef = useRef<HTMLInputElement>(null);
  const insertFileRef = useRef<HTMLInputElement>(null);
  const objectUrl = useRef<string | null>(null);
  const api = useRef<CasualPdfApi | null>(null);
  const [shortcuts, setShortcuts] = useState(false);
  // Task a welcome-screen shortcut asked for; the next opened file starts in it.
  const [startTask, setStartTask] = useState<TaskId | undefined>(() => deepLink?.task);
  // Deep link → the editor command to run once the PDF is ready: an editor
  // tool, or a tools-hub tool that needs the document (the hub's host action).
  const startCommand = deepLink?.command ?? (deepLink?.hub && deepLink.needsDocument ? `host-tool-${deepLink.hub}` : undefined);
  const mergeFilesRef = useRef<HTMLInputElement>(null);
  // Live co-editing opt-in: enable when a collab server is configured AND the URL
  // carries a `?room=`. The share token (→ role, server-enforced) rides `?share=`.
  // The Yjs endpoint is `/yjs` on the collab server.
  // Collab is STATE (not a fixed memo) so a session can be started in-place from the
  // Share button without a page reload (which would risk unsaved edits). Initialised
  // from the URL: enabled when a collab server is configured AND there's a `?room=`.
  // `?collab=` is attacker-controllable (a shared link): it connects silently
  // only to the deploy's own server, an allow-listed origin or a loopback one;
  // any other server needs the user to confirm, with its host named (SEC-5).
  const collabDecision = useMemo<CollabDecision>(
    () => decideCollabServer(new URLSearchParams(window.location.search).get('collab'), COLLAB_WS_URL, runtimeSetting('collabAllowedOrigins', import.meta.env.VITE_COLLAB_ALLOWED_ORIGINS as string | undefined) ?? ''),
    [],
  );
  const [collabHostOk, setCollabHostOk] = useState(collabDecision.kind === 'allow');
  const collabServer = collabDecision.kind === 'allow' || (collabDecision.kind === 'confirm' && collabHostOk) ? collabDecision.url : null;
  const [collab, setCollab] = useState<{ url: string; room: string; token?: string } | undefined>(() => {
    const p = new URLSearchParams(window.location.search);
    const room = p.get('room');
    if (collabDecision.kind !== 'allow' || !room) return undefined;
    return { url: collabDecision.url, room, token: p.get('share') ?? undefined };
  });
  // A link to an unknown server waits here until the user says yes.
  const pendingRoom = collabDecision.kind === 'confirm' && !collabHostOk ? new URLSearchParams(window.location.search).get('room') : null;
  const confirmCollabHost = () => {
    if (collabDecision.kind !== 'confirm') return;
    setCollabHostOk(true);
    const p = new URLSearchParams(window.location.search);
    const room = p.get('room');
    if (room) setCollab({ url: collabDecision.url, room, token: p.get('share') ?? undefined });
  };
  const refuseCollabHost = () => {
    const u = new URL(window.location.href);
    for (const k of ['collab', 'room', 'share']) u.searchParams.delete(k);
    window.history.replaceState(null, '', u.toString());
    setCollabRefused(true);
  };
  const [collabRefused, setCollabRefused] = useState(false);
  const [sharing, setSharing] = useState(false);
  // A collab server is available (so co-editing can be offered) when the deploy sets
  // VITE_COLLAB_WS_URL, or the URL carries an explicit `?collab=` override.
  const collabAvailable = !!collabServer;
  // Start a co-editing session in place: mint a room, connect, and reflect it in the
  // URL (history.replaceState — no reload) so the link is shareable + refresh-safe.
  const startSharing = () => {
    if (collab) return; // already in a session
    if (!collabServer) return;
    const room = 'r-' + (crypto.randomUUID?.() ?? Math.random().toString(36).slice(2) + Date.now().toString(36));
    setCollab({ url: collabServer, room, token: undefined });
    const u = new URL(window.location.href);
    u.searchParams.set('room', room);
    window.history.replaceState(null, '', u.toString());
  };
  // Leave the session in place: disconnect (setCollab undefined tears down useCollab)
  // and drop the room/share params from the URL. Back to solo; what's on screen stays.
  const stopSharing = () => {
    if (!collab) { setSharing(false); return; }
    setCollab(undefined);
    const u = new URL(window.location.href);
    u.searchParams.delete('room');
    u.searchParams.delete('share');
    window.history.replaceState(null, '', u.toString());
    setSharing(false);
  };
  const identity = useMemo(
    () => (collab ? { name: `Guest ${Math.floor(Math.random() * 900 + 100)}`, color: `hsl(${Math.floor(Math.random() * 360)} 70% 50%)` } : undefined),
    [collab],
  );
  // Granted role (from `?role=`, accepting the collab server's short names too).
  // The collab server enforces the real gate; this only reflects it in the UI.
  const role = useMemo<Role | undefined>(() => {
    const raw = new URLSearchParams(window.location.search).get('role');
    if (!raw) return undefined;
    const m: Record<string, Role> = { view: 'viewer', viewer: 'viewer', comment: 'commenter', commenter: 'commenter', edit: 'editor', editor: 'editor', sign: 'signer', signer: 'signer' };
    return m[raw.toLowerCase()];
  }, []);
  const modeAllowed = useMemo(() => (role ? allowedModes(role) : null), [role]);
  // Keep the app's mode within the role's allowance (clamp to the highest allowed
  // if some action tried to enter a disallowed mode). The SDK also clamps.
  useEffect(() => {
    if (modeAllowed && !modeAllowed.includes(mode)) setMode(modeAllowed[modeAllowed.length - 1]);
  }, [modeAllowed, mode]);
  // True inside the Casual Office desktop shell (?desk=1). Routes Open/Save and
  // the initial document load through the native Tauri bridge instead of the
  // browser file picker / <a download>. A no-op in a plain browser.
  const desktop = isDesktop();
  const titleRef = useRef(title);
  titleRef.current = title;
  const srcRef = useRef(src);
  srcRef.current = src;
  const viewerSrcRef = useRef(viewerSrc);
  viewerSrcRef.current = viewerSrc;
  const modeRef = useRef(mode);
  modeRef.current = mode;
  // True when the viewer holds edits that aren't in `src` yet (annotations, form
  // values). Version-changing ops then snapshot the LIVE document for undo
  // instead of the stale src — so undo never wipes typed form values.
  const unbakedRef = useRef(false);
  // Password the user typed to open the current document (memory only): offers
  // "Remove password" right away, and Unlock PDF reuses it instead of asking twice.
  const [openedWithPassword, setOpenedWithPassword] = useState<{ src: string | null; password: string; dismissed?: boolean } | null>(null);
  const lockedPassword = openedWithPassword && openedWithPassword.src === src ? openedWithPassword.password : '';
  toolSession.openPassword = lockedPassword;
  const dismissPasswordBar = () => setOpenedWithPassword((o) => (o ? { ...o, dismissed: true } : o));
  const snapshotTimer = useRef<number | null>(null);
  // Which document this is (for per-document recovery) and the editing session
  // (solo comments survive version remounts within it). Both change only when a
  // different file is opened.
  const newSession = () => `s-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const [sessionId, setSessionId] = useState(newSession);
  const docKeyRef = useRef<string>(initialSrc() ? `url:${initialSrc()}` : '');
  // This tab's recovery identity (sessionStorage id + a Web Lock held while open).
  const tabRef = useRef<{ tabId: string; liveTabIds: Set<string> } | null>(null);
  const autosaveWarned = useRef(false);
  const beginDocument = (docKey: string) => {
    cancelSnapshot(); // a pending timer must never snapshot the NEW file as "unsaved"
    docKeyRef.current = docKey;
    setSessionId(newSession());
    autosaveWarned.current = false;
    // A different file never joins the previous co-editing room (SEC-5).
    if (collab) {
      stopSharing();
      notify('You left the co-editing session — the file you opened stays on this device.', { kind: 'info' });
    }
  };
  // Version undo/redo stack: blob URLs for doc-rebuild ops (redaction, organize,
  // text-edit). Annotation-level undo/redo is handled by EmbedPDF's history plugin.
  const undoStack = useRef<string[]>([]);
  const redoStack = useRef<string[]>([]);
  const revokeUrl = (url: string) => { if (url.startsWith('blob:')) revokeObjectUrlFor(url); };
  const clearStack = (stack: { current: string[] }) => {
    stack.current.forEach(revokeUrl);
    stack.current = [];
  };
  // Bound the version history so a long redact/organize/text-edit session can't
  // grow blob-URL memory without limit: at most MAX_VERSIONS entries per stack
  // AND at most MAX_VERSION_BYTES held by undo + redo together. Evicted (oldest)
  // URLs are revoked; the newest version is always kept, however large.
  const MAX_VERSIONS = 20;
  const MAX_VERSION_BYTES = 256 * 1024 * 1024;
  const pushVersion = (stack: { current: string[] }, url: string) => {
    stack.current.push(url);
    const sibling = stack === undoStack ? redoStack.current : undoStack.current;
    boundVersions(stack.current, sibling, (u) => blobUrlBytes.get(u) ?? 0, MAX_VERSIONS, MAX_VERSION_BYTES).forEach(revokeUrl);
  };

  // Crash recovery (UX-I5): on load, offer to restore the last unsaved session.
  // Skipped on desktop — there the native shell owns crash recovery (its sidecar);
  // wiring the web bytes-snapshot to __deskApp__ recovery is a follow-up.
  useEffect(() => {
    if (desktop) return;
    void (async () => {
      const tab = await claimTabId();
      tabRef.current = tab;
      const s = pickRecovery(await listSnapshots(), tab);
      if (s) setRecovery(s);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Desktop: load the file the shell bound to this window (?file=) via the native
  // bridge (chunked read), bypassing the welcome screen. Runs once on mount.
  useEffect(() => {
    if (!desktop) return;
    const bridge = window.__deskApp__;
    if (!bridge?.filePath) { bridge?.dismissBoot(); return; }
    let cancelled = false;
    void (async () => {
      try {
        const buf = await bridge.loadDocument();
        if (cancelled) return;
        const url = objectUrlFor(new Blob([buf], { type: 'application/pdf' }));
        objectUrl.current = url;
        docKeyRef.current = `desk:${bridge.filePath}`;
        setSrc(url);
        setTitle(bridge.filePath!.split(/[/\\]/).pop()!.replace(/\.pdf$/i, ''));
        setMode('view');
        setDirty(false);
      } catch (e) {
        console.error('desktop load failed', e);
      } finally {
        bridge.dismissBoot();
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Desktop: follow the shell's theme (initial ?theme= + live deskapp:theme events).
  useEffect(() => {
    if (!desktop) return;
    const initial = window.__deskApp__?.theme;
    if (initial) setDark(initial === 'dark');
    const onTheme = (e: Event) => {
      const resolved = (e as CustomEvent<{ resolved?: 'light' | 'dark' }>).detail?.resolved;
      if (resolved) setDark(resolved === 'dark');
    };
    window.addEventListener('deskapp:theme', onTheme);
    return () => window.removeEventListener('deskapp:theme', onTheme);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Autosave: debounce a full-bytes snapshot after edits settle (2.5s idle), so
  // a crash/close loses at most a couple of seconds of work.
  const cancelSnapshot = () => {
    if (snapshotTimer.current) {
      clearTimeout(snapshotTimer.current);
      snapshotTimer.current = null;
    }
  };
  const scheduleSnapshot = () => {
    if (desktop) return; // desktop recovery uses the native sidecar (follow-up), not IndexedDB
    cancelSnapshot();
    const docKey = docKeyRef.current;
    snapshotTimer.current = window.setTimeout(async () => {
      snapshotTimer.current = null;
      try {
        // Comments go into the snapshot as PDF comments, so a crash keeps them too.
        const bytes = await api.current?.getBytes({ comments: true });
        // The document changed while exporting → this snapshot isn't for it.
        if (!bytes?.byteLength || docKey !== docKeyRef.current || !docKey) return;
        const tab = tabRef.current ?? (tabRef.current = await claimTabId());
        const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
        const ok = await saveSnapshot({ title: titleRef.current, bytes: ab, savedAt: Date.now(), mode: modeRef.current, docKey, tabId: tab.tabId });
        if (!ok) throw new Error('storage');
      } catch {
        // Say it once per document: autosave is off, so Download matters.
        if (!autosaveWarned.current) {
          autosaveWarned.current = true;
          notify('Autosave isn’t working here (browser storage is full or blocked). Download to keep your changes.', { kind: 'error', testId: 'autosave-failed' });
        }
      }
    }, 2500);
  };
  const markEdited = () => {
    setDirty(true);
    if (desktop) window.__deskApp__?.setDirty(true);
    scheduleSnapshot();
  };
  // A new VERSION of the same document remounts the viewer (key={src}); hand
  // the user's view (zoom, page + offset, rotation, spread, panels) to the new
  // mount so the edit doesn't throw them back to 100% / page 1. Keyed by the
  // src it was taken for, so it can never leak into an unrelated file open.
  const carryView = useRef<{ src: string; view: Partial<ViewState> } | null>(null);
  const keepViewFor = (nextSrc: string) => {
    const view = api.current?.getViewState();
    carryView.current = view ? { src: nextSrc, view } : null;
  };

  // Routes bytes from destructive ops (redaction, organize, text-edit) through a
  // new Blob URL → `src` prop change. This forces EmbedPDF to fully reinitialize
  // (including text geometry), fixing selection/search after those operations.
  // `openDocumentBuffer` skips that re-index step so is avoided here.
  // The old src is pushed to the version undo stack (not revoked) so Ctrl+Z can
  // restore it. Any pending redo history is discarded (new branch).
  // Edits made in the viewer since `src` was loaded (annotations, form values).
  const onViewerEdited = () => {
    unbakedRef.current = true;
    markEdited();
  };
  const pdfBlobUrl = (b: Uint8Array) =>
    objectUrlFor(new Blob([b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer], { type: 'application/pdf' }));
  // Record the version being left on `stack`. `previous` = that version with the
  // viewer's edits baked in (supplied by the editor, or exported here); without
  // it, the last src is exact (nothing unbaked).
  const pushLeaving = (stack: { current: string[] }, previous?: Uint8Array | null) => {
    const cur = srcRef.current;
    if (previous?.byteLength) {
      pushVersion(stack, pdfBlobUrl(previous));
      // The superseded src is referenced by nothing else now (the mounted viewer
      // may still be on viewerSrc — keep that one).
      if (cur && cur.startsWith('blob:') && cur !== viewerSrcRef.current) revokeObjectUrlFor(cur);
    } else if (cur) {
      pushVersion(stack, cur);
    }
  };
  const bakeLive = async (): Promise<Uint8Array | null> => {
    if (!unbakedRef.current || !api.current) return null;
    try { return await api.current.getBytes(); } catch { return null; }
  };
  // `earlier`: states before `previous`, oldest first (the annotation steps a
  // reload would drop — UXD-7) → each becomes its own undo step.
  const pushEarlier = (earlier?: Uint8Array[]) => { for (const e of earlier ?? []) if (e.byteLength) pushVersion(undoStack, pdfBlobUrl(e)); };
  const onDocumentReplaced = (bytes: Uint8Array, previous?: Uint8Array, earlier?: Uint8Array[]) => versionSerial(async () => {
    pushEarlier(earlier);
    pushLeaving(undoStack, previous ?? (await bakeLive()));
    unbakedRef.current = false;
    clearStack(redoStack);
    const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    const blob = new Blob([buffer], { type: 'application/pdf' });
    const url = objectUrlFor(blob);
    objectUrl.current = url;
    keepViewFor(url);
    srcRef.current = url;
    setSrc(url);
    markEdited();
    return url;
  });

  const onDocumentUpdated = (bytes: Uint8Array, previous?: Uint8Array, earlier?: Uint8Array[]) => {
    // The viewer already shows `bytes` — only the editor can say what came
    // before (it passes `previous`, edits baked).
    pushEarlier(earlier);
    pushLeaving(undoStack, previous);
    unbakedRef.current = false;
    clearStack(redoStack);
    const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    const url = objectUrlFor(new Blob([buffer], { type: 'application/pdf' }));
    objectUrl.current = url;
    inPlaceRef.current = true;
    srcRef.current = url;
    setSrc(url);
    markEdited();
  };

  // Version steps run one at a time (key-repeat ⌘Z used to interleave two of
  // them: both popped, one version was orphaned — BUG-9).
  const versionSerial = useRef(serialQueue()).current;
  const versionUndo = () => versionSerial(async () => {
    if (!undoStack.current.length) return;
    const live = await bakeLive(); // keep form values typed since → redo restores them
    const prev = undoStack.current.pop();
    if (!prev) return;
    pushLeaving(redoStack, live);
    unbakedRef.current = false;
    objectUrl.current = prev.startsWith('blob:') ? prev : null;
    keepViewFor(prev);
    srcRef.current = prev; // the next queued step must see this version
    setSrc(prev);
    markEdited(); // marks dirty, propagates to the desktop shell, and snapshots (web)
  });

  const versionRedo = () => versionSerial(async () => {
    if (!redoStack.current.length) return;
    const live = await bakeLive();
    const next = redoStack.current.pop();
    if (!next) return;
    pushLeaving(undoStack, live);
    unbakedRef.current = false;
    objectUrl.current = next.startsWith('blob:') ? next : null;
    keepViewFor(next);
    srcRef.current = next;
    setSrc(next);
    markEdited(); // marks dirty, propagates to the desktop shell, and snapshots (web)
  });

  useEffect(() => cancelSnapshot, []);

  const restoreRecovery = (snap: RecoverySnapshot) => {
    beginDocument(snap.docKey ?? `recovered:${snap.savedAt}`);
    // Re-own it: from now on this tab's snapshots of it replace the old one.
    if (snap.key && snap.tabId !== tabRef.current?.tabId) void clearSnapshot(snap.key);
    revokeObjectUrl();
    clearStack(undoStack);
    clearStack(redoStack);
    const url = objectUrlFor(new Blob([snap.bytes], { type: 'application/pdf' }));
    objectUrl.current = url;
    unbakedRef.current = false;
    setSrc(url);
    setTitle(snap.title || 'Recovered document');
    setMode(snap.mode ?? 'view'); // back where they were (Edit stays Edit)
    setDirty(true); // recovered work isn't on disk yet — keep the unsaved guard
    setRecovery(null); // keep the snapshot itself until a clean Download
  };
  const discardRecovery = () => {
    if (recovery?.key) void clearSnapshot(recovery.key);
    setRecovery(null);
  };
  /** Clear THIS tab's snapshot of THIS document (after it was saved). */
  const clearOwnSnapshot = () => {
    const tab = tabRef.current;
    if (tab && docKeyRef.current) void clearSnapshot(snapshotKey(tab.tabId, docKeyRef.current));
  };

  useEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : '';
  }, [dark]);
  // No explicit choice yet → track the OS setting as it changes (web only; the
  // desktop shell drives the theme itself).
  useEffect(() => {
    if (desktop || storedTheme()) return;
    let mq: MediaQueryList | undefined;
    try { mq = window.matchMedia('(prefers-color-scheme: dark)'); } catch { return; }
    const on = (e: MediaQueryListEvent) => { if (!storedTheme()) setDark(e.matches); };
    mq.addEventListener?.('change', on);
    return () => mq?.removeEventListener?.('change', on);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const revokeObjectUrl = () => {
    if (objectUrl.current) {
      revokeObjectUrlFor(objectUrl.current);
      objectUrl.current = null;
    }
  };
  useEffect(() => () => {
    revokeObjectUrl();
    clearStack(undoStack);
    clearStack(redoStack);
  }, []);

  // Warn before discarding unsaved edits (Open, Open-sample, tab close).
  useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [dirty]);
  // Run `proceed` now, or — with unsaved changes — after the user confirms in
  // the in-app dialog (a native confirm() blocks the page and can't offer
  // "Download changes"). Tab close keeps the browser's beforeunload prompt.
  const guardDiscard = (proceed: () => void) => {
    if (!dirty) proceed();
    else setDiscardAsk({ proceed });
  };

  const openFromFile = (file: File) => {
    beginDocument(fileDocKey(file));
    revokeObjectUrl();
    unbakedRef.current = false;
    setSignedEditOk(false);
    clearStack(undoStack);
    clearStack(redoStack);
    setRecovery(null); // dismiss any stale recovery banner from the prior session
    const url = objectUrlFor(file);
    objectUrl.current = url;
    setSrc(url);
    setTitle(file.name.replace(/\.pdf$/i, ''));
    setDirty(false);
    // A pending start task / deep link opens the file straight into its tool.
    setMode((startTask && startTask !== 'read') || (deepLink && deepLinkWrites(deepLink)) ? 'edit' : 'view');
  };
  // Print with options: the dialog's choice → a print-ready PDF built on the
  // device (pdf-lib, `@casualoffice/pdf/tools/print`) → the browser's print
  // (a hidden frame) or, in the desktop shell, its native print command.
  const [printing, setPrinting] = useState(false);
  const [printBusy, setPrintBusy] = useState(false);
  const [printError, setPrintError] = useState<string | null>(null);
  const openPrint = () => { if (!src) return; setPrintError(null); setPrinting(true); };
  const buildPrint = async (c: PrintChoice): Promise<Uint8Array> => {
    // Pending (unaccepted) suggestions don't print as if accepted (BUG-14).
    let bytes = api.current ? await api.current.getBytes({ dropSuggestions: true }) : null;
    if (!bytes?.byteLength && src) bytes = new Uint8Array(await (await fetch(src)).arrayBuffer());
    if (!bytes?.byteLength) throw new Error('Couldn’t read the document to print.');
    const { buildPrintPdf } = await import('@casualoffice/pdf/tools/print');
    return (await buildPrintPdf(bytes, c)).bytes;
  };
  const printName = () => `${(title.trim() || 'document').replace(/\.pdf$/i, '').replace(/[\\/:*?"<>|]+/g, '-')}-print.pdf`;
  const runPrint = async (c: PrintChoice) => {
    // WebKit (Safari, every iOS browser) and Android can't print a PDF from a
    // frame: open a tab now, inside the click (pop-up blockers), and show the
    // PDF there — its own print / share sheet prints it.
    const ua = navigator.userAgent;
    const useTab = !desktop && (/iPad|iPhone|iPod|Android/i.test(ua) || (/Safari/i.test(ua) && !/Chrome|Chromium|CriOS|FxiOS|Edg/i.test(ua)));
    const tab = useTab ? window.open('', '_blank') : null;
    if (tab) tab.opener = null; // the print tab can't reach back into the editor
    setPrintBusy(true);
    setPrintError(null);
    try {
      const bytes = await buildPrint(c);
      const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
      if (desktop && window.__deskApp__) {
        const printed = await window.__deskApp__.printPdf(buf, title.trim() || undefined);
        if (printed) {
          // e.g. "opened in your PDF viewer — print it from there".
          if (printed.message) notify(printed.message);
          setPrinting(false);
          return;
        }
      }
      const url = URL.createObjectURL(new Blob([buf], { type: 'application/pdf' }));
      if (useTab) {
        if (!tab) throw new Error('Your browser blocked the print tab. Allow pop-ups for this site, or use Save as print-ready PDF.');
        tab.location.href = url;
        setTimeout(() => URL.revokeObjectURL(url), 120_000);
      } else {
        await printInFrame(url);
      }
      setPrinting(false);
    } catch (e) {
      tab?.close();
      setPrintError(e instanceof Error ? e.message : String(e));
    } finally {
      setPrintBusy(false);
    }
  };
  const savePrint = async (c: PrintChoice) => {
    setPrintBusy(true);
    setPrintError(null);
    try {
      const bytes = await buildPrint(c);
      downloadBlob(new Blob([bytes as BlobPart], { type: 'application/pdf' }), printName());
      notify('Saved a print-ready copy. The document open here is unchanged.');
      setPrinting(false);
    } catch (e) {
      setPrintError(e instanceof Error ? e.message : String(e));
    } finally {
      setPrintBusy(false);
    }
  };

  // On desktop, "downloading" a produced file (signed PDF, etc.) must not use a
  // browser <a download> (forbidden in the shell) — route it through the native
  // Save-As dialog instead. In a browser this is the normal anchor download.
  const downloadBlob = (blob: Blob, filename: string) => {
    if (desktop && window.__deskApp__) {
      void blob.arrayBuffer().then((buf) => window.__deskApp__!.saveAs(filename, buf)).catch((e) => {
        console.error('desktop saveAs failed', e);
      });
      return;
    }
    const url = objectUrlFor(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => revokeObjectUrlFor(url), 10000);
  };

  // The file name a download gets: the document's own name (the editable title),
  // with "-edited" when it carries changes — never a generic "document.pdf".
  const downloadName = () => {
    const base = (title.trim() || 'Untitled document').replace(/\.pdf$/i, '').replace(/[\\/:*?"<>|]+/g, '-');
    return dirty ? `${base}-edited.pdf` : `${base}.pdf`;
  };
  const download = async () => {
    if (!src) return;
    // ⌘S on the "couldn't open" / password screen: nothing loaded to download.
    if (document.querySelector('.cpdf--error')) return;
    // Desktop: Save writes the current bytes back to the bound file path (atomic,
    // chunked) via the native bridge — never a browser download.
    if (desktop && window.__deskApp__) {
      try {
        const bytes = await api.current?.getBytes();
        if (!bytes?.byteLength) throw new Error('Could not read the current document.');
        const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
        const saved = await window.__deskApp__.save(buf);
        if (saved) { setDirty(false); notify('Saved'); }
      } catch (e) {
        alert(e instanceof Error ? e.message : String(e));
      }
      return;
    }
    if (api.current) {
      // Clear the unsaved state and the recovery snapshot only AFTER the file
      // was exported and handed over — a failed export keeps both (BUG-1).
      const wasDirty = dirty;
      const docKey = docKeyRef.current;
      try {
        await api.current.download(downloadName());
      } catch (e) {
        console.error('Download failed', e);
        notify('Couldn’t create the PDF to download — your changes are still here.', {
          kind: 'error',
          testId: 'download-failed',
          duration: 0,
          action: { label: 'Retry', onClick: () => void download() },
        });
        return;
      }
      if (docKey === docKeyRef.current) {
        cancelSnapshot();
        clearOwnSnapshot();
        setDirty(false);
      }
      notify(wasDirty ? 'Downloaded — the file includes your changes.' : 'Downloaded.');
      return;
    }
    try {
      const res = await fetch(src);
      const blob = await res.blob();
      downloadBlob(blob, downloadName());
    } catch {
      if (safeDocumentUrl(src)) window.open(src, '_blank', 'noopener,noreferrer');
    }
  };

  // Open a document. On desktop this goes through the native picker and spawns a
  // new document window (the shell's one-window-per-file model); in a browser it
  // opens the hidden file input (after the unsaved-changes guard).
  const openDocument = () => {
    if (desktop && window.__deskApp__) {
      void window.__deskApp__.openFile();
      return;
    }
    guardDiscard(() => fileRef.current?.click());
  };

  // Sign the current PDF. With no argument → a self-signed identity (managed by
  // the SDK). With an own-cert p12 → sign with the user's CA-issued .p12/.pfx so
  // the signature carries a verified (not self-asserted) identity.
  const signDocument = async (ownCert?: { p12: Uint8Array; passphrase: string }, signerName?: string) => {
    if (!src) return;
    if (signBusy) return;
    setSignBusy(true);
    try {
      // Unchanged document → sign the ORIGINAL bytes. The editor's export is a
      // PDFium full rewrite, which would invalidate every signature already in
      // the file (countersigning must be an incremental update — gate UX-F2).
      let bytes: Uint8Array | null | undefined = dirty ? await api.current?.getBytes() : null;
      if (!bytes) {
        const res = await fetch(src);
        bytes = res.ok ? new Uint8Array(await res.arrayBuffer()) : await api.current?.getBytes();
      }
      if (!bytes) throw new Error('Could not read the current document.');
      const signMod = await import('@casualoffice/pdf/sign'); // lazy: node-forge
      // The signer is the person (typed name) or the certificate's CN — never the
      // document title (BUG-16). signPdfWithP12 reads the CN when no name is given.
      // Fail closed (audit FUN-22/23): besides the SDK's structural + signature
      // re-check, PDFium (the viewer's engine) must open the signed file and read
      // the same pages as before — otherwise nothing is downloaded.
      const source = bytes;
      const extraCheck = async (out: Uint8Array) => {
        const { assertSameDocument } = await import('@casualoffice/pdf/tools/render');
        await assertSameDocument(source, out, { maxPages: 50 });
      };
      const opts = { signerName: ownCert ? undefined : signerName?.trim() || undefined, reason: 'Signed in Casual PDF', extraCheck };
      if (!ownCert && !opts.signerName) throw new Error('Enter your name to sign.');
      const signed = ownCert
        ? await signMod.signPdfWithP12(bytes, ownCert.p12, ownCert.passphrase, opts)
        : await signMod.signPdf({ pdf: bytes, ...opts });
      cancelSnapshot();
      clearOwnSnapshot();
      const buffer = signed.buffer.slice(signed.byteOffset, signed.byteOffset + signed.byteLength) as ArrayBuffer;
      revokeObjectUrl();
      const blob = new Blob([buffer], { type: 'application/pdf' });
      const url = objectUrlFor(blob);
      objectUrl.current = url;
      keepViewFor(url);
      setSrc(url);
      setDirty(false);
      clearStack(undoStack);
      clearStack(redoStack);
      const signedName = /\.pdf$/i.test(title) ? title : `${title}.signed.pdf`;
      downloadBlob(blob, signedName);
      setCertSigning(false); // success → dismiss the dialog (kept open on error to retry)
      // Any further edit would break the signature: drop to View; editing again
      // is an explicit "Edit anyway" on the signed banner.
      setSignedEditOk(false);
      setMode('view');
      notify(`Signed and downloaded “${signedName}”.`);
    } catch (e) {
      console.error('Sign document failed', e);
      alert(e instanceof Error ? e.message : String(e));
    } finally {
      setSignBusy(false);
    }
  };

  // Restrict permissions: AES-256 encrypt with an empty open password + owner
  // password + permission flags. Downloads a protected copy (the editor keeps the
  // unencrypted original — we never reload the encrypted bytes into the viewer).
  const restrictDocument = async (ownerPassword: string, allow: RestrictPermissions) => {
    if (!src || restrictBusy) return;
    setRestrictBusy(true);
    try {
      let bytes = await api.current?.getBytes();
      if (!bytes) {
        const res = await fetch(src);
        bytes = new Uint8Array(await res.arrayBuffer());
      }
      if (!bytes) throw new Error('Could not read the current document.');
      const { restrictPdf } = await import('@casualoffice/pdf/restrict'); // lazy: wasm core
      const restricted = await restrictPdf(bytes, ownerPassword, allow);
      const buffer = restricted.buffer.slice(restricted.byteOffset, restricted.byteOffset + restricted.byteLength) as ArrayBuffer;
      const name = /\.pdf$/i.test(title) ? title.replace(/\.pdf$/i, '.protected.pdf') : `${title}.protected.pdf`;
      downloadBlob(new Blob([buffer], { type: 'application/pdf' }), name);
      setRestricting(false);
      notify(`Protected copy downloaded — “${name}”. The document open here is unchanged.`);
    } catch (e) {
      console.error('Restrict permissions failed', e);
      alert(e instanceof Error ? e.message : String(e));
    } finally {
      setRestrictBusy(false);
    }
  };

  // Merge deep link (`?tool=merge`), no document yet: pick several PDFs at once
  // and open them combined, in the order picked (Organize reorders pages after).
  const mergeFiles = async (files: File[]) => {
    const pdfs = files.filter((f) => f.type === 'application/pdf' || /\.pdf$/i.test(f.name));
    if (!pdfs.length) return;
    setDeepLink(null);
    if (pdfs.length === 1) {
      openFromFile(pdfs[0]);
      notify('Opened one PDF. Add more with Pages → Insert PDF…');
      return;
    }
    setBusyMsg(`Merging ${pdfs.length} PDFs…`);
    try {
      const { mergePdfsWithNotes, countPages } = await import('@casualoffice/pdf/merge');
      let out: Uint8Array = new Uint8Array(await pdfs[0].arrayBuffer());
      const notes = new Set<string>();
      for (const f of pdfs.slice(1)) {
        const r = await mergePdfsWithNotes(out, new Uint8Array(await f.arrayBuffer()));
        out = r.bytes;
        r.notes.forEach((n) => notes.add(n));
      }
      const pages = await countPages(out);
      const buffer = out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength) as ArrayBuffer;
      openFromFile(new File([buffer], 'merged.pdf', { type: 'application/pdf' }));
      setDirty(true); // not saved anywhere yet
      notify(`Merged ${pdfs.length} PDFs into one ${pages}-page document. Download to save it.${notes.size ? ` ${[...notes].join(' ')}` : ''}`, { testId: 'merge-done' });
    } catch {
      alert('Could not merge these PDFs. One of them may be damaged or password-protected — unlock it first.');
    } finally {
      setBusyMsg(null);
    }
  };
  // Deep links that act right away: tools that need no document open now; with a
  // document already open, "merge" asks for the PDF to add and "fill-form" says how.
  useEffect(() => {
    if (!deepLink) return;
    if (deepLink.hub && !deepLink.needsDocument) {
      setToolsHub(deepLink.hub);
      setDeepLink(null);
    } else if (deepLink.special === 'merge' && src) {
      setDeepLink(null);
      notify('Choose the PDF to add to this one.', { action: { label: 'Choose PDF…', onClick: () => insertFileRef.current?.click() } });
    } else if (deepLink.special === 'fill-form' && src) {
      setDeepLink(null);
      setStartTask(undefined);
      notify('Click a field on the page to fill it in. Download saves your answers into the PDF.', { testId: 'fill-form-hint' });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deepLink, src]);
  // Once the link has done its job, drop `?tool=` so a reload doesn't redo it.
  useEffect(() => {
    if (deepLink || startTask) return;
    const u = new URL(window.location.href);
    if (!u.searchParams.has('tool')) return;
    u.searchParams.delete('tool');
    window.history.replaceState(null, '', u.toString());
  }, [deepLink, startTask]);

  const insertPdf = async (file: File) => {
    if (!src) return;
    let primaryBytes: Uint8Array | null = null;
    let secondaryBytes: Uint8Array;
    try {
      secondaryBytes = new Uint8Array(await file.arrayBuffer());
    } catch {
      alert('Could not read the selected PDF file.');
      return;
    }
    try {
      primaryBytes = (await api.current?.getBytes()) ?? null;
    } catch { /* fall through — use src fetch below */ }
    if (!primaryBytes) {
      try {
        const res = await fetch(src);
        primaryBytes = new Uint8Array(await res.arrayBuffer());
      } catch {
        alert('Could not read the current document.');
        return;
      }
    }
    setBusyMsg('Inserting PDF…');
    try {
      const { mergePdfsWithNotes, countPages } = await import('@casualoffice/pdf/merge');
      const before = api.current?.pageCount() || (await countPages(primaryBytes));
      // Both files' forms, bookmarks, links, attachments… are kept (preserve.ts).
      const { bytes: merged, notes } = await mergePdfsWithNotes(primaryBytes, secondaryBytes);
      const added = (await countPages(merged)) - before;
      // primaryBytes IS the live document (annotations + form values baked) →
      // version undo returns to exactly what the user had.
      const stepUrl = await onDocumentReplaced(merged, primaryBytes);
      // Land on the first inserted page (not wherever the user was reading).
      if (carryView.current) carryView.current.view = { ...carryView.current.view, page: before + 1, pageX: 0, pageY: 0, viewportX: 0, viewportY: 0 };
      notify(`Inserted ${added} page${added === 1 ? '' : 's'} from “${file.name}” — now showing page ${before + 1}.${notes.length ? ` ${notes.join(' ')}` : ''}`, {
        action: versionUndoAction(stepUrl),
      });
    } catch {
      alert('Could not merge the PDF files. The inserted file may be corrupt or encrypted.');
    } finally {
      setBusyMsg(null);
    }
  };

  // Certified document: leaving View needs an explicit "Edit anyway" (an edit
  // changes the bytes the signature covers → it would show as invalid).
  const signedLock = (signatureStatus === 'verified' || signatureStatus === 'unverified') && !signedEditOk;
  const [signedNudge, setSignedNudge] = useState(0);
  const changeMode = (m: Mode) => {
    if (m !== 'view' && signedLock) { setSignedNudge((n) => n + 1); return; }
    setMode(m);
  };
  useEffect(() => {
    if (signedLock && mode !== 'view') setMode('view');
  }, [signedLock, mode]);

  const addVisibleSignature = () => {
    setPendingVisibleSignature(true);
    setMode('edit');
  };

  useEffect(() => {
    if (!pendingVisibleSignature) return;
    let cancelled = false;
    const tryOpen = (remaining: number) => {
      if (cancelled) return;
      if (mode === 'edit' && api.current) {
        api.current.openSignature();
        setPendingVisibleSignature(false);
        return;
      }
      if (remaining > 0) window.setTimeout(() => tryOpen(remaining - 1), 50);
    };
    tryOpen(40);
    return () => {
      cancelled = true;
    };
  }, [pendingVisibleSignature, mode]);

  useEffect(() => {
    if (!src) {
      setSignatureStatus('unknown');
      return;
    }
    let cancelled = false;
    setSignatureStatus('unsigned');
    const check = async () => {
      // The badge runs the SAME verifier on the SAME pristine fetch(src) bytes
      // the details dialog uses, and only counts signature dictionaries the
      // document structure points at — a stray "/ByteRange" in a comment or a
      // stamp annotation is not a signature (audit SEC-3).
      try {
        const res = await fetch(src);
        const pristine = new Uint8Array(await res.arrayBuffer());
        if (cancelled) return;
        const { verifyPdfSignatures } = await import('@casualoffice/pdf/verify');
        const sigs = (await verifyPdfSignatures(pristine)).filter((s) => s.verdict !== 'unreadable');
        if (cancelled) return;
        if (!sigs.length) return setSignatureStatus('unsigned');
        if (sigs.some((s) => s.verdict === 'invalid')) return setSignatureStatus('invalid');
        // The newest signature (last revision) decides "changed after signing".
        if (sigs.every((s) => s.verdict === 'modified')) return setSignatureStatus('modified');
        if (sigs.every((s) => s.verdict === 'trusted' || (s.verdict === 'modified' && s.laterChanges?.signatures))) {
          return setSignatureStatus('verified');
        }
        setSignatureStatus('unverified');
      } catch {
        if (!cancelled) setSignatureStatus('unsigned');
      }
    };
    void check();
    return () => {
      cancelled = true;
    };
  }, [src, dirty, mode]);

  // AI needs a model runtime: the desktop app or a collab server. On the plain
  // static web build there is none, so the entry point is hidden, not offered
  // and then refused.
  const aiAvailable = desktop || !!COLLAB_WS_URL || !!(window as { __casualPdfAiTransport__?: unknown }).__casualPdfAiTransport__;
  // App-owned commands. Each is ONE definition used by the menu bar AND the
  // editor's ⌘K palette (passed in as host actions), so the two never drift.
  const openSample = () => guardDiscard(() => { beginDocument(`url:${DEFAULT_PDF}`); revokeObjectUrl(); clearStack(undoStack); clearStack(redoStack); unbakedRef.current = false; setSignedEditOk(false); setSrc(DEFAULT_PDF); setTitle(SAMPLE_TITLE); setDirty(false); setMode('view'); });
  const hostCmd = {
    open: { id: 'open', label: 'Open…', group: 'File', keys: '⌘O', icon: 'open', onSelect: openDocument },
    download: { id: 'download', label: desktop ? 'Save' : dirty ? 'Download changes' : 'Download', group: 'File', keys: '⌘S', icon: 'download', disabled: !src, onSelect: () => void download() },
    print: { id: 'print', label: 'Print…', group: 'File', keys: '⌘P', icon: 'print', disabled: !src, onSelect: openPrint },
    theme: { id: 'theme', label: 'Dark theme', group: 'View', icon: dark ? 'sun' : 'moon', onSelect: toggleTheme },
    shortcuts: { id: 'shortcuts', label: 'Keyboard shortcuts', group: 'Help', keys: '?', icon: 'keyboard', onSelect: () => setShortcuts(true) },
    about: { id: 'about', label: 'About Casual PDF', group: 'Help', icon: 'info', onSelect: () => setAbout(true) },
    insertPdf: { id: 'insert-pdf', label: 'Insert PDF…', group: 'Pages', icon: 'file-plus', title: 'Append pages from another PDF', disabled: !src, onSelect: () => insertFileRef.current?.click() },
    furniture: { id: 'furniture', label: 'Watermark & numbering…', group: 'Pages', icon: 'stamp', title: 'Watermark, header & footer, Bates numbers', disabled: !src, onSelect: () => setPageFurniture(true) },
    allTools: { id: 'all-tools', label: 'All tools…', group: 'Tools', icon: 'organize', title: 'Split, compress, convert and more — runs on this device', onSelect: () => setToolsHub('') },
    certify: { id: 'certify', label: 'Certify with digital ID…', group: 'Sign & protect', icon: 'shield', title: 'Sign with a digital ID (PKCS#7) — any later change shows as tampered', disabled: !src, onSelect: () => setCertSigning(true) },
    restrict: { id: 'restrict', label: 'Restrict permissions…', group: 'Protect', icon: 'lock', title: 'Restrict printing, copying or editing (downloads a protected copy)', disabled: !src, onSelect: () => setRestricting(true) },
  } satisfies Record<string, Omit<TaskAction, 'task'>>;
  // Desktop native menu (apps/desktop, macOS menu bar): the shell dispatches a
  // DOM `deskapp:menu` { command } event; map it onto the same host commands /
  // editor commands the in-window menus use. Ref so the listener sees fresh state.
  const menuCommandRef = useRef<(command: string) => void>(() => {});
  menuCommandRef.current = (command) => {
    const host = (hostCmd as Record<string, { disabled?: boolean; onSelect: () => void }>)[command];
    if (host) { if (!host.disabled) host.onSelect(); return; }
    const el = document.activeElement as HTMLElement | null;
    const typing = !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable);
    if (command === 'undo' || command === 'redo') {
      // The native menu consumes ⌘Z, so text fields get their own undo here.
      if (typing) { document.execCommand(command); return; }
      if (command === 'undo') undoAny();
      else redoAny();
      return;
    }
    if (command === 'find') { api.current?.openSearch(); return; }
    api.current?.runCommand(command);
  };
  useEffect(() => {
    if (!desktop) return;
    const onMenu = (e: Event) => {
      const command = (e as CustomEvent<{ command?: string }>).detail?.command;
      if (command) menuCommandRef.current(command);
    };
    window.addEventListener('deskapp:menu', onMenu);
    return () => window.removeEventListener('deskapp:menu', onMenu);
  }, [desktop]);
  const taskActions: TaskAction[] = [
    { task: 'read', ...hostCmd.open },
    { task: 'read', ...hostCmd.download },
    { task: 'read', ...hostCmd.print },
    { task: 'read', ...hostCmd.theme },
    { task: 'read', ...hostCmd.shortcuts },
    { task: 'read', ...hostCmd.about },
    { task: 'pages', category: 'organize', ...hostCmd.insertPdf },
    { task: 'pages', category: 'edit', ...hostCmd.furniture },
    // Certify is a signature → it also sits in the Sign ▾ menu. Restrict is
    // protection, not signing: Protect menu + ⌘K + the tools hub own it.
    { task: 'sign', category: 'sign', ...hostCmd.certify, label: 'Certify with digital ID…' },
    { task: 'read', category: 'protect', ...hostCmd.restrict },
    { task: 'pages', category: 'hub', ...hostCmd.allTools, label: 'Open the tools hub…' },
    ...TOOLS.map((t): TaskAction => ({ task: 'pages', group: 'Tools', category: t.category === 'security' ? 'protect' : t.category, id: `tool-${t.id}`, label: `${t.title}…`, icon: t.icon as TaskAction['icon'], title: t.description, onSelect: () => setToolsHub(t.id) })),
  ];
  const item = (c: { label: string; keys?: string; disabled?: boolean; onSelect: () => void }, extra?: Partial<MenuItemDef>): MenuItemDef =>
    ({ label: c.label, shortcut: c.keys, disabled: c.disabled, onSelect: c.onSelect, ...extra });
  // Editor commands (zoom, panels, pages, redaction…) come from the editor's own
  // command list — the one the ⌘K palette shows — read when the menu opens so
  // checked/disabled state is current. Before a document loads they're disabled.
  const editorItem = (id: string, fallback: string): MenuItemDef => {
    const c = api.current?.getCommands().find((x) => x.id === id);
    if (!c) return { label: fallback, disabled: true };
    return { label: c.label, shortcut: c.keys, disabled: c.disabled, checked: c.checked, onSelect: () => api.current?.runCommand(id) };
  };

  // A real menu bar: every command has a menu home (Apple HIG: every toolbar
  // item is also in the menu bar; LibreOffice/Office "everything reachable").
  /** Undo: the viewer's own step first; a whole-document version step only when
   *  no tool session owns undo — falling through then would remount the viewer
   *  and silently throw the session's unsaved state away (BUG-7). */
  const undoAny = () => {
    if (api.current?.canUndo()) { api.current.undo(); return; }
    const owner = api.current?.undoOwner?.();
    if (owner) { notify(`Nothing more to undo in ${owner}.`, { kind: 'info', testId: 'undo-blocked' }); return; }
    if (undoStack.current.length > 0) void versionUndo();
  };
  const redoAny = () => {
    if (api.current?.canRedo()) { api.current.redo(); return; }
    const owner = api.current?.undoOwner?.();
    if (owner) { notify(`Nothing more to redo in ${owner}.`, { kind: 'info', testId: 'undo-blocked' }); return; }
    if (redoStack.current.length > 0) void versionRedo();
  };
  /** A toast "Undo" for one host version step: undoes exactly it, and is
   *  disabled once anything else has happened since (BUG-8). */
  const versionUndoAction = (stepUrl: string) => ({
    label: 'Undo',
    valid: () => srcRef.current === stepUrl && undoStack.current.length > 0 && !unbakedRef.current && !api.current?.canUndo() && !api.current?.undoOwner?.(),
    onClick: () => void versionUndo(),
  });
  const canUndoAny = viewerHist.canUndo || undoStack.current.length > 0;
  const canRedoAny = viewerHist.canRedo || redoStack.current.length > 0;
  const menus: MenuDef[] = [
    {
      label: 'File',
      items: [
        item(hostCmd.open),
        { label: 'Open sample', onSelect: openSample },
        { divider: true },
        item(hostCmd.download),
        item(hostCmd.print),
        ...(collabAvailable ? [{ divider: true } as const, { label: 'Share for co-editing…', disabled: !src, onSelect: () => setSharing(true) }] : []),
      ],
    },
    {
      label: 'Edit',
      items: [
        { label: 'Undo', shortcut: '⌘Z', disabled: !src || !canUndoAny, onSelect: undoAny },
        { label: 'Redo', shortcut: '⌘⇧Z', disabled: !src || !canRedoAny, onSelect: redoAny },
        { divider: true },
        { label: 'Find…', shortcut: '⌘F', disabled: !src, onSelect: () => api.current?.openSearch() },
      ],
    },
    {
      label: 'View',
      items: () => [
        editorItem('zoom-in', 'Zoom in'),
        editorItem('zoom-out', 'Zoom out'),
        editorItem('zoom-actual', 'Actual size'),
        editorItem('fit-width', 'Fit width'),
        editorItem('fit-page', 'Fit page'),
        { divider: true },
        editorItem('rotate-view', 'Rotate view clockwise'),
        editorItem('spread', 'Two-page spread'),
        editorItem('scroll-horizontal', 'Horizontal scrolling'),
        { divider: true },
        editorItem('thumbs', 'Page thumbnails'),
        editorItem('outline', 'Outline'),
        editorItem('comments', 'Comments panel'),
        { divider: true },
        editorItem('read-aloud', 'Read aloud'),
        editorItem('fullscreen', 'Full screen'),
        item(hostCmd.theme, { checked: dark }),
      ],
    },
    {
      label: 'Pages',
      items: () => [
        editorItem('organize', 'Organize pages'),
        // The one Rotate pages: the tool (all / odd / even / range), shown rotated in the editor.
        { label: 'Rotate pages…', disabled: !src, onSelect: () => setToolsHub('rotate') },
        editorItem('extract-pages', 'Extract pages'),
        editorItem('ocr', 'Recognize text (OCR)'),
        { divider: true },
        item(hostCmd.insertPdf),
        item(hostCmd.furniture),
        { divider: true },
        item(hostCmd.allTools),
      ],
    },
    {
      label: 'Protect',
      items: () => [
        editorItem('redact', 'Redact areas'),
        editorItem('apply-redactions', 'Apply redactions'),
        { divider: true },
        item(hostCmd.certify),
        item(hostCmd.restrict),
      ],
    },
    {
      label: 'Help',
      items: [item(hostCmd.shortcuts), item(hostCmd.about)],
    },
  ];

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      const isTyping = el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable;
      if ((e.key === '?' || e.key === '/') && !isTyping && !(e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        setShortcuts(true);
        return;
      }
      if (!(e.metaKey || e.ctrlKey)) return;
      const k = e.key.toLowerCase();
      if (k === 'o') { e.preventDefault(); openDocument(); }
      else if (k === 's') { e.preventDefault(); void download(); }
      else if (k === 'p') { e.preventDefault(); openPrint(); }
      else if (k === 'f' && (!isTyping || el.closest('.cpdf__search'))) { e.preventDefault(); api.current?.openSearch(); }
      else if (k === 'z' && !isTyping) {
        // Two-level undo: annotation history first, then document-version undo.
        e.preventDefault();
        if (e.shiftKey) redoAny();
        else undoAny();
      }
      else if (k === 'y' && !isTyping) {
        e.preventDefault();
        redoAny();
      }
      else if ((e.key === '?' || e.key === '/') && !isTyping) {
        e.preventDefault();
        setShortcuts(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [src, title, dirty]);

  // Narrow editors: the same commands under one "Menu" (Docs / Office pattern).
  const compactMenu: MenuDef[] = [
    {
      label: 'Menu',
      icon: <Icon name="menu" size={20} />,
      // Grouped under the menu-bar names so the long list stays scannable.
      // Grouped like Acrobat's menu: File ▸, Edit ▸, View ▸ … each opens its own short list.
      items: () => menus.map((m) => ({ label: m.label, submenu: () => menuItemsOf(m) })),
    },
  ];
  // Acrobat layout: Menu + logo at the start, the document name centred,
  // Share · Download · theme · account at the end.
  const headerStart = (
    <>
      <div className="appbar__menus"><MenuBar menus={compactMenu} /></div>
      <img className="appbar__logo" src={`${import.meta.env.BASE_URL}logo.svg`} alt="" width={24} height={24} />
    </>
  );
  const headerTitle = (
    <div className="appbar__doc">
      <Icon name="file" size={16} />
      <input
        className="appbar__title"
        value={title}
        placeholder={src ? 'Untitled document' : 'No document open'}
        spellCheck={false}
        aria-label="Document name"
        readOnly={!src}
        size={Math.max(8, Math.min(40, (title || 'Untitled document').length + 1))}
        onChange={(e) => { setTitle(e.target.value); if (src) markEdited(); }}
        onFocus={(e) => src && e.target.select()}
      />
      {dirty && <span className="appbar__dirty" aria-label="Unsaved changes" title="Unsaved changes" />}
      {src && SIGNATURE_BADGE[signatureStatus] && (
        <button
          type="button"
          className="appbar__sigstatus"
          data-state={signatureStatus}
          onClick={() => setSigInfo(true)}
          title={SIGNATURE_BADGE[signatureStatus]!.title}
        >
          {SIGNATURE_BADGE[signatureStatus]!.label}
        </button>
      )}
    </div>
  );
  const headerEnd = (
    <>
      {src && collabAvailable && (
        <button
          type="button"
          className="appbar__quick appbar__quick--dark"
          aria-label={collab ? 'Co-editing active — get the invite link' : 'Share for co-editing'}
          title={collab ? 'Co-editing active — get the invite link' : 'Share for co-editing'}
          data-testid="share-button"
          onClick={() => setSharing(true)}
        >
          <Icon name="share" size={16} />
          <span>{collab ? 'Sharing' : 'Share'}</span>
        </button>
      )}
      {!src && (
        <button type="button" className="appbar__quick" aria-label="Open PDF (⌘O)" title="Open PDF (⌘O)" onClick={openDocument}>
          <Icon name="open" size={16} />
          <span>Open</span>
        </button>
      )}
      {src && (
        <button
          type="button"
          className="appbar__quick appbar__quick--primary"
          aria-label={desktop ? 'Save (⌘S)' : dirty ? 'Download changes (⌘S)' : 'Download (⌘S)'}
          title={desktop ? 'Save (⌘S)' : dirty ? 'Download changes (⌘S)' : 'Download (⌘S)'}
          onClick={() => void download()}
        >
          <Icon name="download" size={16} />
          <span>{desktop ? 'Save' : 'Download'}</span>
        </button>
      )}
      <button type="button" className="appbar__icon appbar__theme" aria-label={dark ? 'Switch to light theme' : 'Switch to dark theme'} aria-pressed={dark} onClick={toggleTheme}>
        <Icon name={dark ? 'sun' : 'moon'} size={20} />
      </button>
      {/* No account avatar: there is no account (UXD-40) — collaborators show in the presence stack. */}
    </>
  );

  return (
    <div className="app">
      {/* No document → a plain app bar. With a document, the same pieces are
          handed to the editor so it renders ONE header (start · tasks · end). */}
      {!src && (
        <header className="cpdf__head appbar--welcome">
          <div className="cpdf__head-start">{headerStart}</div>
          <div className="cpdf__head-title">{headerTitle}</div>
          <div className="cpdf__head-end">{headerEnd}</div>
        </header>
      )}

      {busyMsg && (
        <div className="app-busy" role="status" aria-live="polite">
          <span className="app-busy__spinner" aria-hidden="true" />
          {busyMsg}
        </div>
      )}
      {src && signedLock && (
        <div className="recoverybar recoverybar--signed" role="status" data-testid="signed-banner" key={signedNudge} data-nudge={signedNudge > 0 ? 'true' : undefined}>
          <Icon name="shield" size={16} />
          <span className="recoverybar__text">
            <b>Signed</b> — further edits will invalidate the signature.
          </span>
          <button type="button" className="recoverybar__btn" onClick={() => setSigInfo(true)}>
            Details
          </button>
          <button type="button" className="recoverybar__btn recoverybar__btn--primary" onClick={() => { setSignedEditOk(true); setMode('edit'); }}>
            Edit anyway
          </button>
        </div>
      )}
      {pendingRoom && !collabRefused && collabDecision.kind === 'confirm' && (
        <div className="recoverybar" role="alertdialog" aria-label="Join co-editing session?" data-testid="collab-confirm">
          <Icon name="share" size={16} />
          <span className="recoverybar__text">
            This link wants to connect to the co-editing server <b data-testid="collab-host">{collabDecision.host}</b>. Everyone there can see the
            annotations, comments and form values of the document you open. Only join servers you trust.
          </span>
          <button type="button" className="recoverybar__btn recoverybar__btn--primary" onClick={confirmCollabHost}>
            Join
          </button>
          <button type="button" className="recoverybar__btn" onClick={refuseCollabHost}>
            Don’t join
          </button>
        </div>
      )}
      {collabDecision.kind === 'reject' && new URLSearchParams(window.location.search).get('collab') && !collabRefused && (
        <div className="recoverybar" role="status">
          <Icon name="warning" size={16} />
          <span className="recoverybar__text">{collabDecision.reason} You’re working on your own.</span>
          <button type="button" className="recoverybar__btn" onClick={refuseCollabHost}>OK</button>
        </div>
      )}
      {recovery && (
        <div className="recoverybar" role="status">
          <Icon name="refresh" size={16} />
          <span className="recoverybar__text">
            Unsaved changes to <b data-testid="recovery-file">“{recovery.title || 'Untitled document'}”</b> from a previous session —{' '}
            {relativeTime(recovery.savedAt, Date.now())}.
          </span>
          <button type="button" className="recoverybar__btn recoverybar__btn--primary" onClick={() => restoreRecovery(recovery)}>
            Restore
          </button>
          <button type="button" className="recoverybar__btn" onClick={discardRecovery}>
            Discard
          </button>
        </div>
      )}
      {lockedPassword && !openedWithPassword?.dismissed && (
        <div className="recoverybar" role="status">
          <Icon name="lock" size={16} />
          <span className="recoverybar__text">
            This PDF is password-protected. Remove the password if you don’t need it any more.
          </span>
          <button type="button" className="recoverybar__btn recoverybar__btn--primary" onClick={() => { dismissPasswordBar(); setToolsHub('unlock'); }}>
            Remove password
          </button>
          <button type="button" className="recoverybar__btn" onClick={dismissPasswordBar}>
            Keep it
          </button>
        </div>
      )}

      <input
        ref={fileRef}
        type="file"
        accept="application/pdf,.pdf"
        hidden
        data-testid="open-file-input"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) openFromFile(f);
          e.target.value = '';
        }}
      />
      <input
        ref={mergeFilesRef}
        type="file"
        accept="application/pdf,.pdf"
        multiple
        hidden
        data-testid="merge-files-input"
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          e.target.value = '';
          void mergeFiles(files);
        }}
      />
      <input
        ref={insertFileRef}
        type="file"
        accept="application/pdf,.pdf"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void insertPdf(f);
          e.target.value = '';
        }}
      />

      <main
        className="canvas"
        onDragEnter={(e) => {
          e.preventDefault();
          dragCounterRef.current += 1;
          if (e.dataTransfer.types.includes('Files')) setDragOver(true);
        }}
        onDragLeave={() => {
          dragCounterRef.current -= 1;
          if (dragCounterRef.current <= 0) { dragCounterRef.current = 0; setDragOver(false); }
        }}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          dragCounterRef.current = 0;
          setDragOver(false);
          const file = Array.from(e.dataTransfer.files).find(
            (f) => f.type === 'application/pdf' || f.name.toLowerCase().endsWith('.pdf'),
          );
          if (file) guardDiscard(() => openFromFile(file));
          else if (e.dataTransfer.files.length) {
            // Say why nothing happened, and where such a file CAN go (UXD-32).
            const f = e.dataTransfer.files[0];
            const isImage = /^image\//.test(f.type) || /\.(png|jpe?g|webp|gif|bmp|heic|avif)$/i.test(f.name);
            notify(
              isImage
                ? `“${f.name}” is an image. Only PDF files open here — turn images into a PDF with Images to PDF.`
                : `“${f.name}” isn’t a PDF. Only PDF files open here — Office files can be converted with Office to PDF.`,
              { kind: 'info', action: { label: isImage ? 'Images to PDF' : 'Office to PDF', onClick: () => setToolsHub(isImage ? 'images-to-pdf' : 'office-to-pdf') } },
            );
          }
        }}
      >
        {/* The viewer mounts its own toaster; the welcome screen needs one too. */}
        {!src && <Toaster />}
        {src ? (
          <>
            {dragOver && (
              <div className="canvas__dropzone" aria-hidden="true">
                <div className="canvas__dropzone-inner">
                  <Icon name="open" size={36} />
                  <span>Drop PDF to open</span>
                </div>
              </div>
            )}
            <CasualPdf
              key={viewerSrc ?? src}
              src={viewerSrc ?? src}
              sessionId={sessionId}
              initialViewState={carryView.current?.src === (viewerSrc ?? src) ? carryView.current.view : undefined}
              mode={mode}
              onModeChange={changeMode}
              apiRef={api}
              onEdited={onViewerEdited}
              onDocumentReplaced={(b, prev, earlier) => { void onDocumentReplaced(b, prev, earlier); }}
              onDocumentUpdated={onDocumentUpdated}
              onUndo={undoAny}
              onRedo={redoAny}
              hostHistory={{ canUndo: undoStack.current.length > 0, canRedo: redoStack.current.length > 0 }}
              onHistoryChange={setViewerHist}
              collab={collab}
              identity={identity}
              role={role}
              actions={taskActions}
              initialTask={startTask}
              initialCommand={startCommand}
              onStarted={() => { setStartTask(undefined); setDeepLink(null); }}
              headerStart={headerStart}
              headerTitle={headerTitle}
              headerEnd={headerEnd}
              onRequestOpen={openDocument}
              onPasswordAccepted={(password) => setOpenedWithPassword({ src: srcRef.current, password })}
              aiPanel={aiAvailable ? (
                <ChunkErrorBoundary label="The AI panel">
                  <Suspense fallback={<div style={{ padding: 'var(--space-4, 1rem)', color: 'var(--color-text-muted, #5d6573)' }}>Loading AI…</div>}>
                    <AiPanel
                      getApi={() => api.current}
                      provider={COLLAB_WS_URL ? { provider: 'auto', collabWsUrl: COLLAB_WS_URL } : undefined}
                    />
                  </Suspense>
                </ChunkErrorBoundary>
              ) : undefined}
              className="viewer"
            />
          </>
        ) : (
          <div className={`welcome${dragOver ? ' welcome--drag' : ''}`} aria-label="Welcome to Casual PDF">
            <img src={`${import.meta.env.BASE_URL}logo.svg`} alt="" className="welcome__logo" width={56} height={56} />
            <div className="welcome__hero">
              <h1 className="welcome__title">Casual PDF</h1>
              <p className="welcome__sub">High-fidelity PDF viewer &amp; editor</p>
            </div>
            {deepLink && (deepLink.needsDocument || deepLink.special === 'merge') && (
              <div className="welcome__deeplink" role="status" data-testid="deeplink-prompt">
                <span className="welcome__deeplink-text">
                  <strong>{deepLink.label}</strong>
                  {deepLink.special === 'merge'
                    ? ' — choose two or more PDFs. They are combined in the order you pick them, on this device.'
                    : ' — open a PDF to start. It opens straight in this tool, on this device.'}
                </span>
                {deepLink.special === 'merge' ? (
                  <button type="button" className="welcome__btn welcome__btn--primary" onClick={() => mergeFilesRef.current?.click()}>
                    Choose PDFs to merge
                  </button>
                ) : (
                  <button type="button" className="welcome__deeplink-dismiss" onClick={() => { setDeepLink(null); setStartTask(undefined); }}>
                    Not now
                  </button>
                )}
              </div>
            )}
            <div className="welcome__dropzone" role="button" tabIndex={0} aria-label="Open PDF — click or drop a file"
              onClick={() => fileRef.current?.click()}
              onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileRef.current?.click(); } }}>
              <Illustration name="document" size={112} />
              <span className="welcome__drop-label">Drop a PDF here</span>
              <span className="welcome__drop-hint">or click to browse</span>
            </div>
            <div className="welcome__actions">
              <button type="button" className="welcome__btn welcome__btn--primary" onClick={() => fileRef.current?.click()}>
                Open PDF
              </button>
              <button type="button" className="welcome__btn" onClick={() => { beginDocument(`url:${DEFAULT_PDF}`); setSrc(DEFAULT_PDF); setTitle(SAMPLE_TITLE); }}>
                Try sample
              </button>
              <button type="button" className="welcome__btn" onClick={() => setToolsHub('scan-to-pdf')}>
                <Icon name="camera" size={20} /> Scan a document
              </button>
            </div>
            <div className="welcome__tasks" role="group" aria-label="Start with a task">
              {WELCOME_TASKS.map((t) => (
                <button
                  key={t.label}
                  type="button"
                  className="welcome__task"
                  onClick={() => {
                    setDeepLink(null);
                    setStartTask(t.task);
                    if (t.task !== 'read') setMode('edit');
                    fileRef.current?.click();
                  }}
                >
                  <Icon name={t.icon} size={20} />
                  <span className="welcome__task-text">
                    <span className="welcome__task-label">{t.label}</span>
                    <span className="welcome__task-hint">{t.hint}</span>
                  </span>
                </button>
              ))}
            </div>
          </div>
        )}
      </main>

      {certSigning && (
        <SignDialog
          onClose={() => setCertSigning(false)}
          onAddVisibleSignature={addVisibleSignature}
          onSignDocument={(name) => signDocument(undefined, name)}
          onSignWithOwnCert={(p12, passphrase) => signDocument({ p12, passphrase })}
          busy={signBusy}
        />
      )}
      {printing && (
        <PrintDialog
          pageCount={Math.max(1, api.current?.pageCount() ?? 1)}
          currentPage={(api.current?.currentPageIndex() ?? 0) + 1}
          busy={printBusy}
          error={printError}
          onPrint={(c) => void runPrint(c)}
          onSave={(c) => void savePrint(c)}
          onClose={() => setPrinting(false)}
        />
      )}
      {restricting && (
        <RestrictDialog onRestrict={restrictDocument} onClose={() => setRestricting(false)} busy={restrictBusy} />
      )}
      {sharing && (
        <ShareDialog
          inSession={!!collab}
          isBlobDoc={!!src && src.startsWith('blob:')}
          onStart={startSharing}
          onLeave={stopSharing}
          onClose={() => setSharing(false)}
        />
      )}
      {toolsHub !== null && (
        <ToolsHub
          hasDocument={!!src}
          initialTool={toolsHub || undefined}
          onClose={() => setToolsHub(null)}
          ctx={{
            getBytes: async () => {
              // A deep link (`?tool=extract-tables&src=…`) can open a tool that reads the
              // document on mount while the viewer is still finishing its load (no export
              // yet): wait for it briefly instead of failing with "No document is open".
              for (let i = 0; ; i++) {
                const b = await api.current?.getBytes().catch(() => null);
                if (b) return b;
                if (!src || i >= 100) throw new Error('No document is open.');
                await new Promise((r) => setTimeout(r, 100));
              }
            },
            baseName: (title || 'document').replace(/\.pdf$/i, ''),
            pageCount: api.current?.pageCount() ?? 0,
            currentPage: api.current?.getViewState()?.page ?? 1,
            replaceDocument: (bytes) => { void onDocumentReplaced(bytes); },
            notify: (message, opts) => { notify(message, opts); },
            download: (data, fileName) => {
              const blob = data instanceof Blob ? data : new Blob([data.slice().buffer as ArrayBuffer], { type: fileName.endsWith('.pdf') ? 'application/pdf' : 'application/octet-stream' });
              const url = objectUrlFor(blob);
              const a = document.createElement('a');
              a.href = url;
              a.download = fileName;
              a.click();
              setTimeout(() => revokeObjectUrlFor(url), 30_000);
            },
            close: () => setToolsHub(null),
          }}
        />
      )}
      {pageFurniture && (
        <PageFurnitureDialog
          api={api.current}
          onDocumentReplaced={(bytes, previous, kind) => {
            void onDocumentReplaced(bytes, previous).then((stepUrl) => {
              notify(kind === 'bates' ? 'Bates numbers added.' : kind === 'headerfooter' ? 'Header and footer added.' : 'Watermark added to every page.', {
                action: versionUndoAction(stepUrl),
              });
            });
          }}
          onClose={() => setPageFurniture(false)}
        />
      )}
      {discardAsk && (
        <div className="dialog__scrim" role="presentation" onClick={() => setDiscardAsk(null)}>
          <div
            className="dialog dialog--form"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="discard-title"
            aria-describedby="discard-body"
            data-testid="discard-dialog"
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
              if (e.key === 'Escape') { e.preventDefault(); setDiscardAsk(null); }
              else if (e.key === 'Tab') {
                const f = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('button'));
                const i = f.indexOf(document.activeElement as HTMLElement);
                const to = e.shiftKey ? (i <= 0 ? f.length - 1 : i - 1) : (i + 1) % f.length;
                e.preventDefault();
                f[to]?.focus();
              }
            }}
          >
            <h2 id="discard-title" className="dialog__title">Discard unsaved changes?</h2>
            <p id="discard-body" className="dialog__body" style={{ textAlign: 'left' }}>
              Your changes to “{title || 'this document'}” haven’t been {desktop ? 'saved' : 'downloaded'} yet. They’ll be lost if you continue.
            </p>
            <div className="signdlg__actions">
              <button type="button" className="signdlg__btn signdlg__btn--primary" onClick={() => { setDiscardAsk(null); void download(); }}>
                {desktop ? 'Save changes' : 'Download changes'}
              </button>
              <button
                type="button"
                className="signdlg__btn"
                onClick={() => {
                  const go = discardAsk.proceed;
                  setDiscardAsk(null);
                  setDirty(false);
                  go();
                }}
              >
                Discard and continue
              </button>
              <button type="button" className="signdlg__btn" autoFocus onClick={() => setDiscardAsk(null)}>
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}
      {sigInfo && (
        <SignatureInfoDialog
          // Verify the PRISTINE loaded bytes, not api.getBytes() — a PDFium
          // re-export shifts byte offsets and breaks the byte-exact /ByteRange.
          getBytes={async () => {
            if (!src) return null;
            const r = await fetch(src);
            return new Uint8Array(await r.arrayBuffer());
          }}
          onClose={() => setSigInfo(false)}
        />
      )}

      {shortcuts && <ShortcutsDialog onClose={() => setShortcuts(false)} />}
      {about && <AboutDialog onClose={() => setAbout(false)} />}
    </div>
  );
}

function ShortcutsDialog({ onClose }: { onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useModalDialog(ref, { onClose });
  return (
    <div className="dialog__scrim" role="presentation" onClick={onClose}>
      <div ref={ref} className="dialog dialog--wide" role="dialog" aria-modal="true" aria-labelledby="kbd-title" onClick={(e) => e.stopPropagation()}>
        <h2 id="kbd-title" className="dialog__title">Keyboard shortcuts</h2>
        <div className="kbd-groups">
          {SHORTCUTS.map((g) => (
            <section key={g.title} className="kbd-group">
              <h3 className="kbd-group__title">{g.title}</h3>
              <dl className="dialog__shortcuts">
                {g.items.map(([what, keys]) => (
                  <div key={what}><dt>{keyLabel(what)}</dt><dd>{keyLabel(keys)}</dd></div>
                ))}
              </dl>
            </section>
          ))}
        </div>
        <button type="button" className="dialog__close" onClick={onClose}>
          Close
        </button>
      </div>
    </div>
  );
}

function AboutDialog({ onClose }: { onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useModalDialog(ref, { onClose });
  return (
    <div className="dialog__scrim" role="presentation" onClick={onClose}>
      <div ref={ref} className="dialog" role="dialog" aria-modal="true" aria-label="About Casual PDF" onClick={(e) => e.stopPropagation()}>
        <img src={`${import.meta.env.BASE_URL}logo.svg`} alt="" width={48} height={48} />
        <h2 className="dialog__title">Casual PDF</h2>
        <p className="dialog__body">
          A high-fidelity PDF viewer &amp; editor — one PDFium engine across web and desktop, with annotation,
          e-signing, and granular rights.
        </p>
        <button type="button" className="dialog__close" onClick={onClose}>
          Close
        </button>
      </div>
    </div>
  );
}
