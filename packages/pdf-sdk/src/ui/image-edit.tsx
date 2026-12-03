// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * Edit images — the per-page overlay (Acrobat "Edit a PDF" style). Active with
 * the Edit text & images tool. Every image object on the page gets a target
 * (outline on hover); the selected one gets a frame with corner handles:
 *
 *   drag = move · corner = resize (aspect kept; Shift = free) · arrows = nudge
 *   (Shift ×10) · +/− = scale · R / Shift+R = rotate · Delete · Esc · Shift+F10
 *
 * plus a floating bar (Replace · Crop · Rotate · Flip · Extract · Delete) and the
 * right-click menu (built by the Viewer from `actions`). Edits go through
 * `onEdit` → the Viewer commits them with PDFium (imageedit-pdfium.ts), repaints
 * the one page and pushes an undo step — the same in-place path as text edits.
 *
 * No page jump, no flicker: while dragging, the page is shown WITHOUT the image
 * (rendered once on selection) and the image itself moves on top, live; after
 * release that picture stays until the repainted page is in, so the old position
 * never flashes back.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { IconButton } from './IconButton';
import { useFloating, windowBox, type Box } from './floating';
import type { PdfImageObject } from '../imageedit-core';
import type { ImageEdit } from '../imageedit-pdfium';
import {
  type Handle,
  type PageBox,
  boxH,
  boxW,
  clampMove,
  cropToUV,
  flip,
  isRealCrop,
  placeInBox,
  resizeBox,
  rotate90,
  translate,
} from '../imageedit-geometry';

export const imageKey = (img: Pick<PdfImageObject, 'index' | 'formChild'>) => (img.formChild == null ? `${img.index}` : `${img.index}.${img.formChild}`);

/** What the context menu / bar can do with the selected image. */
export interface ImageActions {
  locked: string | undefined;
  replace(): void;
  crop(): void;
  rotate(clockwise: boolean): void;
  flip(axis: 'h' | 'v'): void;
  extract(): void;
  remove(): void;
}

interface Props {
  pageIndex: number;
  size: { width: number; height: number };
  bytes: Uint8Array;
  /** View rotation in quarter turns (pointer deltas are mapped back to the page). */
  rotation: number;
  busy: boolean;
  selectedKey: string | null;
  onSelect: (key: string | null) => void;
  /** Commit one edit; resolves true when it was applied. */
  onEdit: (edit: ImageEdit, done: string) => Promise<boolean>;
  onMenu: (x: number, y: number, label: string, actions: ImageActions, returnFocus: HTMLElement | null) => void;
  onNotice: (message: string, kind?: 'info' | 'error') => void;
}

const HANDLES: Handle[] = ['nw', 'ne', 'sw', 'se'];
const CROP_HANDLES: Handle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];

type Gesture = {
  kind: 'move' | 'resize' | 'crop';
  handle?: Handle;
  pointerId: number;
  x: number;
  y: number;
  start: PageBox;
  box: PageBox;
  moved: boolean;
};

/** A screen-space delta → page points (y up), undoing the view rotation. */
function toPagePts(dx: number, dy: number, rotation: number, pxPerPt: number): [number, number] {
  let lx = dx;
  let ly = dy;
  switch (((rotation % 4) + 4) % 4) {
    case 1: [lx, ly] = [dy, -dx]; break;
    case 2: [lx, ly] = [-dx, -dy]; break;
    case 3: [lx, ly] = [-dy, dx]; break;
  }
  return [lx / pxPerPt, -ly / pxPerPt];
}

export function ImageEditLayer({ pageIndex, size, bytes, rotation, busy, selectedKey, onSelect, onEdit, onMenu, onNotice }: Props) {
  const layerRef = useRef<HTMLDivElement>(null);
  const [images, setImages] = useState<PdfImageObject[] | null>(null);
  const [gesture, setGesture] = useState<Gesture | null>(null);
  const gestureRef = useRef<Gesture | null>(null);
  gestureRef.current = gesture;
  // Optimistic result of a committed move/resize/delete, until the new bytes land.
  const [pending, setPending] = useState<{ key: string; box: PageBox | null; bg?: string; ghost?: string } | null>(null);
  const [cropping, setCropping] = useState<PageBox | null>(null);
  const [assets, setAssets] = useState<{ key: string; bytes: Uint8Array; background: string; image: string } | null>(null);
  const [live, setLive] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);
  const nudgeRef = useRef<{ dx: number; dy: number; timer: number } | null>(null);
  const [nudge, setNudge] = useState<{ dx: number; dy: number } | null>(null);

  // List the page's images (keep the previous list while re-reading: no flash).
  useEffect(() => {
    let cancelled = false;
    import('../imageedit-pdfium')
      .then(({ listImages }) => listImages(bytes, pageIndex))
      .then((list) => {
        if (cancelled) return;
        setImages(list);
        setPending(null);
        setNudge(null);
      })
      .catch(() => !cancelled && setImages([]));
    return () => { cancelled = true; };
  }, [bytes, pageIndex]);

  const selected = images?.find((i) => imageKey(i) === selectedKey) ?? null;
  // The selection vanished (deleted / undone) → clear it.
  useEffect(() => {
    if (images && selectedKey && !selected) onSelect(null);
  }, [images, selectedKey, selected, onSelect]);
  useEffect(() => { if (!selected) setCropping(null); }, [selected]);

  // Drag assets for the selected image (page without it + the image as placed).
  useEffect(() => {
    if (!selected || selected.locked || busy) return;
    const key = imageKey(selected);
    if (assets && assets.key === key && assets.bytes === bytes) return;
    let cancelled = false;
    const el = layerRef.current;
    const dpr = typeof window !== 'undefined' ? Math.min(window.devicePixelRatio || 1, 2) : 1;
    const widthPx = Math.min(2400, Math.max(300, (el?.offsetWidth || size.width) * dpr));
    import('../imageedit-pdfium')
      .then(({ renderDragAssets }) => renderDragAssets(bytes, pageIndex, selected.index, widthPx))
      .then((a) => {
        if (cancelled) { URL.revokeObjectURL(a.background); URL.revokeObjectURL(a.image); return; }
        setAssets((old) => {
          // Keep the old URLs alive if an optimistic pending view still shows them.
          if (old) window.setTimeout(() => { URL.revokeObjectURL(old.background); URL.revokeObjectURL(old.image); }, 2000);
          return { key, bytes, ...a };
        });
      })
      .catch(() => { /* preview only — the edit still works without it */ });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected?.index, selected?.formChild, bytes, busy, pageIndex]);
  const assetsRef = useRef(assets);
  assetsRef.current = assets;
  useEffect(() => () => { const a = assetsRef.current; if (a) { URL.revokeObjectURL(a.background); URL.revokeObjectURL(a.image); } }, []);

  // A press anywhere else on the pages deselects (the page itself is handled by
  // EmbedPDF's pointer layer, which this overlay doesn't sit on).
  useEffect(() => {
    if (!selectedKey) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target as HTMLElement | null;
      if (!t?.closest('.cpdf__viewport')) return;
      if (t.closest('.cpdf__imgedit-obj, .cpdf__imgbar, .cpdf__ctxmenu')) return;
      onSelect(null);
    };
    document.addEventListener('pointerdown', onDown, true);
    return () => document.removeEventListener('pointerdown', onDown, true);
  }, [selectedKey, onSelect]);

  const pxPerPt = () => (layerRef.current?.offsetWidth || size.width) / size.width;
  const pageBox: PageBox = { left: 0, bottom: 0, right: size.width, top: size.height };
  const say = (m: string) => setLive(m);

  const commit = useCallback(async (edit: ImageEdit, done: string, optimistic?: { box: PageBox | null }) => {
    const a = assetsRef.current;
    const usable = a && selectedKey && a.key === selectedKey && a.bytes === bytes;
    if (optimistic && selectedKey) setPending({ key: selectedKey, box: optimistic.box, bg: usable ? a.background : undefined, ghost: usable ? a.image : undefined });
    const ok = await onEdit(edit, done);
    if (!ok) setPending(null);
    else say(done);
    return ok;
  }, [onEdit, selectedKey, bytes]);

  /* ── Actions (bar, menu, keyboard) ───────────────────────────────────── */
  const actionsFor = (img: PdfImageObject): ImageActions => ({
    locked: img.locked,
    replace: () => { if (img.locked) return onNotice(img.locked); onSelect(imageKey(img)); fileRef.current?.click(); },
    crop: () => {
      if (img.locked) return onNotice(img.locked);
      onSelect(imageKey(img));
      setCropping({ left: img.left, bottom: img.bottom, right: img.right, top: img.top });
      say('Crop: drag the handles, then press Enter to apply or Escape to cancel.');
    },
    rotate: (cw) => { if (img.locked) return onNotice(img.locked); void commit({ kind: 'matrix', index: img.index, matrix: rotate90(img.matrix, cw) }, cw ? 'Image rotated clockwise.' : 'Image rotated counter-clockwise.'); },
    flip: (axis) => { if (img.locked) return onNotice(img.locked); void commit({ kind: 'matrix', index: img.index, matrix: flip(img.matrix, axis) }, axis === 'h' ? 'Image flipped horizontally.' : 'Image flipped vertically.'); },
    extract: () => void extract(img),
    remove: () => {
      if (img.locked) return onNotice(img.locked);
      onSelect(null);
      void commit({ kind: 'delete', index: img.index }, 'Image deleted.', { box: null });
    },
  });

  const extract = async (img: PdfImageObject) => {
    try {
      const { extractImageFile } = await import('../imageedit-pdfium');
      const { blob, ext } = await extractImageFile(bytes, pageIndex, img);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `page-${pageIndex + 1}-image-${(images?.indexOf(img) ?? 0) + 1}.${ext}`;
      a.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
      onNotice(ext === 'jpg' ? 'Image extracted — the original JPEG, unchanged.' : `Image extracted as ${ext.toUpperCase()}.`, 'info');
    } catch (e) {
      onNotice(e instanceof Error ? e.message : 'The image couldn’t be extracted.', 'error');
    }
  };

  const onFile = async (file: File | undefined) => {
    if (!file || !selected) return;
    try {
      const { preparePicture } = await import('../imageedit-pdfium');
      const picture = await preparePicture(file);
      await commit({ kind: 'replace', index: selected.index, picture }, 'Image replaced — the new picture fits the old frame.');
    } catch (e) {
      onNotice(e instanceof Error ? e.message : 'That picture couldn’t be used.', 'error');
    }
  };

  const applyCrop = () => {
    if (!selected || !cropping) return;
    const uv = cropToUV(selected.matrix, cropping);
    setCropping(null);
    if (!isRealCrop(uv)) return;
    void commit({ kind: 'crop', index: selected.index, uv }, 'Image cropped.');
  };

  /* ── Pointer gestures ─────────────────────────────────────────────────── */
  const begin = (e: React.PointerEvent, img: PdfImageObject, kind: Gesture['kind'], handle?: Handle) => {
    if (e.button !== 0 || busy) return;
    e.stopPropagation();
    if (img.locked) { onSelect(imageKey(img)); return; }
    if (imageKey(img) !== selectedKey) onSelect(imageKey(img));
    const start = kind === 'crop' && cropping ? cropping : { left: img.left, bottom: img.bottom, right: img.right, top: img.top };
    (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
    ((e.currentTarget as HTMLElement).closest('.cpdf__imgedit-obj') as HTMLElement | null)?.focus({ preventScroll: true });
    setGesture({ kind, handle, pointerId: e.pointerId, x: e.clientX, y: e.clientY, start, box: start, moved: false });
  };
  const onMove = (e: React.PointerEvent) => {
    const g = gestureRef.current;
    if (!g || e.pointerId !== g.pointerId || !selected) return;
    const [dx, dy] = toPagePts(e.clientX - g.x, e.clientY - g.y, rotation, pxPerPt());
    const moved = g.moved || Math.hypot(e.clientX - g.x, e.clientY - g.y) > 3;
    let box = g.start;
    if (g.kind === 'move') {
      const [cx, cy] = clampMove(g.start, dx, dy, pageBox);
      box = { left: g.start.left + cx, right: g.start.right + cx, bottom: g.start.bottom + cy, top: g.start.top + cy };
    } else if (g.kind === 'resize' && g.handle) {
      box = resizeBox(g.start, g.handle, dx, dy, e.shiftKey, 4);
    } else if (g.kind === 'crop' && g.handle) {
      const r = resizeBox(g.start, g.handle, dx, dy, true, 4);
      // The crop never extends past the image.
      box = { left: Math.max(selected.left, r.left), bottom: Math.max(selected.bottom, r.bottom), right: Math.min(selected.right, r.right), top: Math.min(selected.top, r.top) };
      setCropping(box);
    }
    setGesture({ ...g, box, moved });
  };
  const end = (e: React.PointerEvent) => {
    const g = gestureRef.current;
    if (!g || e.pointerId !== g.pointerId) return;
    setGesture(null);
    if (!g.moved || !selected || g.kind === 'crop') return;
    const b = g.box;
    if (g.kind === 'move') {
      void commit({ kind: 'matrix', index: selected.index, matrix: translate(selected.matrix, b.left - selected.left, b.bottom - selected.bottom) }, 'Image moved.', { box: b });
    } else {
      void commit({ kind: 'matrix', index: selected.index, matrix: placeInBox(selected.matrix, b) }, 'Image resized.', { box: b });
    }
  };

  /* ── Keyboard ─────────────────────────────────────────────────────────── */
  const flushNudge = () => {
    const n = nudgeRef.current;
    nudgeRef.current = null;
    if (!n || !selected) return;
    window.clearTimeout(n.timer);
    const [dx, dy] = clampMove(selected, n.dx, n.dy, pageBox);
    if (Math.abs(dx) < 0.01 && Math.abs(dy) < 0.01) { setNudge(null); return; }
    const box = { left: selected.left + dx, right: selected.right + dx, bottom: selected.bottom + dy, top: selected.top + dy };
    void commit({ kind: 'matrix', index: selected.index, matrix: translate(selected.matrix, dx, dy) }, 'Image moved.', { box });
  };
  const onKey = (e: React.KeyboardEvent, img: PdfImageObject) => {
    const isSel = imageKey(img) === selectedKey;
    const k = e.key;
    const handled = () => { e.preventDefault(); e.stopPropagation(); };
    if (e.metaKey || e.ctrlKey || e.altKey) return; // ⌘Z, ⌘+ zoom … stay global
    if ((e.shiftKey && k === 'F10') || k === 'ContextMenu') {
      handled();
      onSelect(imageKey(img));
      const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
      onMenu(r.left + Math.min(24, r.width / 2), r.top + Math.min(24, r.height / 2), 'Image', actionsFor(img), e.currentTarget as HTMLElement);
      return;
    }
    if (!isSel) {
      if (k === 'Enter' || k === ' ') { handled(); onSelect(imageKey(img)); if (img.locked) onNotice(img.locked); }
      return;
    }
    if (busy) { if (k.startsWith('Arrow') || k === 'Delete' || k === 'Backspace') handled(); return; }
    if (cropping) {
      if (k === 'Enter') { handled(); applyCrop(); }
      else if (k === 'Escape') { handled(); setCropping(null); say('Crop cancelled.'); }
      return;
    }
    if (k === 'Escape') { handled(); onSelect(null); return; }
    if (img.locked) return;
    const a = actionsFor(img);
    if (k === 'Delete' || k === 'Backspace') { handled(); a.remove(); return; }
    if (k === 'r' || k === 'R') { handled(); a.rotate(!e.shiftKey); return; }
    if (k === '+' || k === '=' || k === '-' || k === '_') {
      handled();
      const s = k === '-' || k === '_' ? 1 / 1.1 : 1.1;
      const cx = (img.left + img.right) / 2;
      const cy = (img.bottom + img.top) / 2;
      const w = boxW(img) * s;
      const h = boxH(img) * s;
      if (w < 4 || h < 4) return;
      const box = { left: cx - w / 2, right: cx + w / 2, bottom: cy - h / 2, top: cy + h / 2 };
      void commit({ kind: 'matrix', index: img.index, matrix: placeInBox(img.matrix, box) }, 'Image resized.', { box });
      return;
    }
    const step = e.shiftKey ? 10 : 1;
    const d = k === 'ArrowLeft' ? [-step, 0] : k === 'ArrowRight' ? [step, 0] : k === 'ArrowUp' ? [0, step] : k === 'ArrowDown' ? [0, -step] : null;
    if (d) {
      handled();
      const n = nudgeRef.current ?? { dx: 0, dy: 0, timer: 0 };
      window.clearTimeout(n.timer);
      n.dx += d[0];
      n.dy += d[1];
      n.timer = window.setTimeout(flushNudge, 450);
      nudgeRef.current = n;
      setNudge({ dx: n.dx, dy: n.dy });
    }
  };

  if (!images) return null;

  const pct = (b: PageBox): React.CSSProperties => ({
    left: `${(b.left / size.width) * 100}%`,
    top: `${((size.height - b.top) / size.height) * 100}%`,
    width: `${(boxW(b) / size.width) * 100}%`,
    height: `${(boxH(b) / size.height) * 100}%`,
  });
  const within = (outer: PageBox, inner: PageBox): React.CSSProperties => ({
    left: `${((inner.left - outer.left) / boxW(outer)) * 100}%`,
    top: `${((outer.top - inner.top) / boxH(outer)) * 100}%`,
    width: `${(boxW(inner) / boxW(outer)) * 100}%`,
    height: `${(boxH(inner) / boxH(outer)) * 100}%`,
  });

  const showBg = (gesture && gesture.kind !== 'crop' && gesture.moved) || nudge || pending;
  const bgUrl = pending?.bg ?? (assets && assets.key === selectedKey && assets.bytes === bytes ? assets.background : undefined);
  const ghostUrl = pending?.ghost ?? (assets && assets.key === selectedKey && assets.bytes === bytes ? assets.image : undefined);
  const count = images.length;

  return (
    <div ref={layerRef} className="cpdf__imgedit" data-testid="image-edit-layer" onPointerMove={onMove} onPointerUp={end} onPointerCancel={end}>
      {showBg && bgUrl && <img className="cpdf__imgedit-bg" src={bgUrl} alt="" aria-hidden="true" draggable={false} />}
      {images.map((img, i) => {
        const key = imageKey(img);
        const isSel = key === selectedKey;
        let box: PageBox = img;
        if (isSel && gesture && gesture.kind !== 'crop' && gesture.moved) box = gesture.box;
        else if (isSel && nudge) {
          const [dx, dy] = clampMove(img, nudge.dx, nudge.dy, pageBox);
          box = { left: img.left + dx, right: img.right + dx, bottom: img.bottom + dy, top: img.top + dy };
        } else if (isSel && pending?.key === key) box = pending.box ?? img;
        if (pending?.key === key && !pending.box) return null; // deleted (optimistic)
        const moving = isSel && (box !== img);
        const w = Math.round(boxW(img));
        const h = Math.round(boxH(img));
        return (
          <div
            key={key}
            role="button"
            tabIndex={0}
            className="cpdf__imgedit-obj"
            data-testid="image-object"
            data-selected={isSel ? 'true' : undefined}
            data-locked={img.locked ? 'true' : undefined}
            data-cropping={isSel && cropping ? 'true' : undefined}
            aria-pressed={isSel}
            aria-label={`Image ${i + 1} of ${count}, ${w} by ${h} points${img.locked ? ' — locked, part of a grouped graphic' : ''}`}
            aria-describedby={isSel ? `cpdf-imgedit-help-${pageIndex}` : undefined}
            aria-keyshortcuts={isSel && !img.locked ? 'ArrowLeft ArrowRight ArrowUp ArrowDown Delete R Shift+R + - Escape Shift+F10' : undefined}
            style={pct(box)}
            onPointerDown={(e) => { if (!(isSel && cropping)) begin(e, img, 'move'); else e.stopPropagation(); }}
            onClick={(e) => { e.stopPropagation(); if (img.locked) onNotice(img.locked); }}
            onKeyDown={(e) => onKey(e, img)}
            onBlur={() => { if (isSel) flushNudge(); }}
            onContextMenu={(e) => {
              e.preventDefault();
              e.stopPropagation();
              onSelect(key);
              onMenu(e.clientX, e.clientY, 'Image', actionsFor(img), e.currentTarget);
            }}
          >
            {moving && ghostUrl && <img className="cpdf__imgedit-ghost" src={ghostUrl} alt="" aria-hidden="true" draggable={false} />}
            {isSel && !img.locked && !cropping && !busy && HANDLES.map((hd) => (
              <span
                key={hd}
                className="cpdf__imgedit-handle"
                data-h={hd}
                data-testid={`image-handle-${hd}`}
                aria-hidden="true"
                onPointerDown={(e) => begin(e, img, 'resize', hd)}
              />
            ))}
            {isSel && cropping && (() => {
              // Dim what the crop cuts off (four bands around the kept area).
              const l = (cropping.left - img.left) / boxW(img);
              const r = (img.right - cropping.right) / boxW(img);
              const t = (img.top - cropping.top) / boxH(img);
              const b = (cropping.bottom - img.bottom) / boxH(img);
              const P = (n: number) => `${n * 100}%`;
              return (
                <>
                  <span className="cpdf__imgedit-dim" style={{ left: 0, right: 0, top: 0, height: P(t) }} />
                  <span className="cpdf__imgedit-dim" style={{ left: 0, right: 0, bottom: 0, height: P(b) }} />
                  <span className="cpdf__imgedit-dim" style={{ left: 0, width: P(l), top: P(t), bottom: P(b) }} />
                  <span className="cpdf__imgedit-dim" style={{ right: 0, width: P(r), top: P(t), bottom: P(b) }} />
                </>
              );
            })()}
            {isSel && cropping && (
              <div className="cpdf__imgedit-crop" style={within(img, cropping)} data-testid="image-crop">
                {CROP_HANDLES.map((hd) => (
                  <span key={hd} className="cpdf__imgedit-handle cpdf__imgedit-handle--crop" data-h={hd} data-testid={`crop-handle-${hd}`} aria-hidden="true" onPointerDown={(e) => begin(e, img, 'crop', hd)} />
                ))}
              </div>
            )}
          </div>
        );
      })}
      <span id={`cpdf-imgedit-help-${pageIndex}`} className="cpdf__imgedit-sr">
        Drag to move, drag a corner to resize (Shift for free resize). Arrow keys move, Shift plus arrows move further, plus and minus resize, R rotates, Delete removes, Escape deselects, Shift F10 opens more actions.
      </span>
      <span className="cpdf__imgedit-sr" role="status" aria-live="polite">{live}</span>
      <input
        ref={fileRef}
        type="file"
        accept="image/png,image/jpeg"
        hidden
        data-testid="image-replace-input"
        onChange={(e) => { const f = e.currentTarget.files?.[0]; e.currentTarget.value = ''; void onFile(f); }}
      />
      {selected && !gesture && !pending && (
        <ImageBar
          anchor={() => layerRef.current?.querySelector('.cpdf__imgedit-obj[data-selected="true"]') ?? null}
          img={selected}
          cropping={!!cropping}
          busy={busy}
          actions={actionsFor(selected)}
          onApplyCrop={applyCrop}
          onCancelCrop={() => { setCropping(null); say('Crop cancelled.'); }}
        />
      )}
    </div>
  );
}

/** The selected image's floating bar (portaled to the editor root; placed with
 *  the shared floating mechanism, like the annotation object bar). */
function ImageBar({
  anchor,
  img,
  cropping,
  busy,
  actions,
  onApplyCrop,
  onCancelCrop,
}: {
  anchor: () => Element | null;
  img: PdfImageObject;
  cropping: boolean;
  busy: boolean;
  actions: ImageActions;
  onApplyCrop: () => void;
  onCancelCrop: () => void;
}) {
  const barRef = useRef<HTMLDivElement>(null);
  const [host, setHost] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    setHost((anchor()?.closest('.cpdf') as HTMLElement | null) ?? document.body);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const boundary = (): Box => {
    const vp = anchor()?.closest('.cpdf__viewport');
    const r = vp?.getBoundingClientRect();
    return r ? { left: r.left, top: r.top, width: r.width, height: r.height } : windowBox();
  };
  useFloating(!!host, barRef, anchor, boundary, { prefer: 'above', align: 'center', gap: 12 });
  if (!host) return null;
  return createPortal(
    <div
      ref={barRef}
      className="cpdf__objbar cpdf__imgbar"
      role="toolbar"
      aria-label="Selected image"
      data-testid="image-bar"
      onMouseDown={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
    >
      {img.locked ? (
        <>
          <span className="cpdf__imgbar-note">Locked: inside a grouped graphic</span>
          <IconButton icon="export" label="Extract image" onClick={actions.extract} />
        </>
      ) : cropping ? (
        <>
          <span className="cpdf__imgbar-note">Drag the handles to crop</span>
          <button type="button" className="cpdf__btn" onClick={onCancelCrop}>Cancel</button>
          <button type="button" className="cpdf__btn cpdf__btn--primary" data-testid="apply-crop" onClick={onApplyCrop}>Apply crop</button>
        </>
      ) : (
        <>
          <IconButton icon="image" label="Replace image…" disabled={busy} onClick={actions.replace} />
          <IconButton icon="crop" label="Crop image" disabled={busy} onClick={actions.crop} />
          <span className="cpdf__tools-sep" aria-hidden="true" />
          <IconButton icon="rotate-left" label="Rotate counter-clockwise" disabled={busy} onClick={() => actions.rotate(false)} />
          <IconButton icon="rotate" label="Rotate clockwise" disabled={busy} onClick={() => actions.rotate(true)} />
          <IconButton icon="flip-h" label="Flip horizontally" disabled={busy} onClick={() => actions.flip('h')} />
          <IconButton icon="flip-v" label="Flip vertically" disabled={busy} onClick={() => actions.flip('v')} />
          <span className="cpdf__tools-sep" aria-hidden="true" />
          <IconButton icon="export" label="Extract image" onClick={actions.extract} />
          <IconButton icon="trash" label="Delete image" disabled={busy} onClick={actions.remove} />
        </>
      )}
    </div>,
    host,
  );
}
