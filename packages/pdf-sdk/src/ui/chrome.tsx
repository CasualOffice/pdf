// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * Viewer chrome — a professional PDF-editor layout (Acrobat/Nutrient-style):
 *   • left tool rail (navigation toggles + annotation tools + undo/redo)
 *   • max document canvas in the center
 *   • right contextual properties panel (color / width / opacity / delete)
 *   • a floating bottom bar for page nav + zoom + fit + view options
 *
 * Mode is owned by the host (app top bar) and passed in; tools + properties show
 * only in Edit/Suggest. Every control is wired to a verified EmbedPDF plugin
 * hook and renders inside the <EmbedPDF> provider (see CasualPdf.tsx).
 */
import { Fragment, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode, type MutableRefObject } from 'react';
import { createPortal } from 'react-dom';
import { useFloating, windowBox, placeFloating, type Box } from './floating';
import { Viewport } from '@embedpdf/plugin-viewport/react';
import { Scroller } from '@embedpdf/plugin-scroll/react';
import { RenderLayer } from '@embedpdf/plugin-render/react';
import { useZoom, ZoomMode, ZoomGestureWrapper } from '@embedpdf/plugin-zoom/react';
import { useScroll, useScrollCapability, ScrollStrategy } from '@embedpdf/plugin-scroll/react';
import { Rotate, useRotate } from '@embedpdf/plugin-rotate/react';
import { useSpread, SpreadMode } from '@embedpdf/plugin-spread/react';
import { useFullscreen } from '@embedpdf/plugin-fullscreen/react';
import { usePan } from '@embedpdf/plugin-pan/react';
import { SelectionLayer, useSelectionCapability, useSelectionPlugin } from '@embedpdf/plugin-selection/react';
import { ThumbnailsPane, ThumbImg } from '@embedpdf/plugin-thumbnail/react';
import { useBookmarkCapability } from '@embedpdf/plugin-bookmark/react';
import { useDocumentManagerCapability } from '@embedpdf/plugin-document-manager/react';
import { PagePointerProvider, usePointerHandlers, useInteractionManagerCapability } from '@embedpdf/plugin-interaction-manager/react';
import {
  useAnnotation,
  useAnnotationCapability,
  AnnotationLayer,
  AnnotationRendererProvider,
} from '@embedpdf/plugin-annotation/react';
import { LockModeType } from '@embedpdf/plugin-annotation';
import { Rotation } from '@embedpdf/models';
import { FormRendererRegistration, formRenderers, useFormCapability } from '@embedpdf/plugin-form/react';
import {
  SignatureDrawPad,
  SignatureTypePad,
  useSignatureUpload,
  useSignatureCapability,
  useActivePlacement,
  type SignatureDrawPadHandle,
  type SignatureTypePadHandle,
  type SignatureInkFieldDefinition,
  type SignatureStampFieldDefinition,
} from '@embedpdf/plugin-signature/react';
import { useHistoryCapability } from '@embedpdf/plugin-history/react';
import { useExportCapability } from '@embedpdf/plugin-export/react';
import { useRenderCapability } from '@embedpdf/plugin-render/react';
import { useReadAloud, ReadAloudBar, ReadAloudHighlight } from './read-aloud';
import { IconButton } from './IconButton';
import { loadSavedSignature, saveSignature, forgetSignature } from './saved-signature';
import { keyLabel } from './platform';
import { Icon, type IconName } from './icons';
import type { Mode, CasualPdfApi, OutlineNode, CollabConfig, Identity, TaskId, TaskAction, ViewState, EditorCommand } from '../modes';
import { useModalDialog, setFocusReturn, isModalOpen } from './use-dialog';
import { ConfirmDialog } from './ConfirmDialog';
import { useCollab } from '../use-collab';
import { SearchController, type SearchEngineLike } from '../search-controller';
import { useComments, type CommentsState } from '../use-comments';
import { useSigning, type SigningState, type NewRecipient } from '../use-signing';
import { canSign, type SigningEnvelope, type EnvelopeStatus, type Signer } from '../signing';
import type { CommentThread } from '../comments';
import type { AnnotationCapabilityLike } from '../collab-binding';
import type { FormCapabilityLike } from '../form-binding';
import { initials, type Peer } from '../presence';
import type { AnnotationData } from '../model';
import type { PdfTextRun } from '../textedit-pdfium';
import type { RunAnalysis } from '../textedit-analyze';
import { isBold, normalizeSpans, sameStyle, spansText, styleKey, toEditSpans, type EditSpan, type SpanStyle } from '../textedit-spans';
import { cssFace, faceAvailable } from '../textedit-fontface';
import { decorationCss, editorTransform, matrixInfo, type Decoration } from '../textedit-geom';
import { useScrollState, useViewStateContinuity } from './view-state';
import { notify, dismissToast, type ToastAction } from './toast';
import { EditorErrorBoundary } from './error-boundary';
import { LinkDialog } from './LinkDialog';
import { BookmarksPanel } from './BookmarksPanel';
import { describeTarget, isSafeUri, specFromTarget, uriLabel, type LinkSpec, type LinkTarget } from '../tools/links';
import { writeOutline, type OutlineDest, type OutlineItem } from '../tools/outline';
import { loadPdf, countSignatures } from '../tools/pageedit-util';
import { useFormAuthor, useFormAuthorKeys, FormAuthorLayer, FormAuthorPanel, FormAuthorActions, KIND_LABEL, fieldTypeItems, pageGray, newFormFieldId, type Proposal } from './form-author-ui';
import { Guide, EmptyState, markGuideDone } from './guide';
import { Illustration } from './illustrations';
import { uniqueName, defaultName, type FieldKind } from '../tools/form-fields.ts';
import { eraseInk, inkBounds, type EraseMode, type InkStroke } from '../ink-erase';
import { measure, kindForIntent, labelRect, labelSize, coerceScale, formatScale, PAPER_UNITS, REAL_UNITS, type MeasureScale, type Pt, type PaperUnit, type RealUnit } from '../measure';
import { cloudGeometry, CLOUD_INTENSITY } from '../shapes';
import { STANDARD_STAMPS, DYNAMIC_STAMPS, dynamicLine, buildStampAppearance, loadCustomStamps, saveCustomStamps, imageFileToPng, dataUrlBytes, type StampDef, type CustomStamp } from '../stamps';
import { ImageEditLayer, type ImageActions } from './image-edit';
import type { ImageEdit } from '../imageedit-pdfium';
import './viewer.css';

const ROOT_ID = 'cpdf-root';
const TOOLS_PANEL_KEY = 'casualpdf.toolsPanel';

type LeftPanel = 'thumbs' | 'outline' | 'comments' | 'signatures' | null;

interface Bookmark {
  title: string;
  target?: { type: string; destination?: { pageIndex: number } };
  children?: Bookmark[];
}

/** Annotation tools (EmbedPDF tool ids) + a one-key shortcut. */
const TOOLS: { id: string; icon: IconName; label: string; key: string }[] = [
  { id: 'highlight', icon: 'marker', label: 'Highlight', key: 'h' },
  { id: 'underline', icon: 'underline', label: 'Underline', key: 'u' },
  { id: 'strikeout', icon: 'strikeout', label: 'Strikethrough', key: 'k' },
  { id: 'squiggly', icon: 'squiggly', label: 'Squiggly', key: 'g' },
  { id: 'ink', icon: 'ink', label: 'Pen', key: 'd' },
  { id: 'freeText', icon: 'text-tool', label: 'Text box', key: 't' },
  { id: 'textComment', icon: 'note', label: 'Add comment', key: 'n' },
  { id: 'square', icon: 'square', label: 'Rectangle', key: 'r' },
  { id: 'circle', icon: 'circle', label: 'Ellipse', key: 'o' },
  { id: 'lineArrow', icon: 'arrow', label: 'Arrow', key: 'a' },
  { id: 'line', icon: 'line', label: 'Line', key: 'l' },
  { id: 'polyline', icon: 'polyline', label: 'Polyline', key: '' },
  { id: 'polygon', icon: 'polygon', label: 'Polygon', key: '' },
  { id: 'cloud', icon: 'cloud', label: 'Cloud', key: '' },
  { id: 'freeTextCallout', icon: 'callout', label: 'Callout', key: '' },
  { id: 'eraser', icon: 'eraser', label: 'Eraser', key: 'e' },
  { id: 'measureDistance', icon: 'ruler', label: 'Distance', key: 'm' },
  { id: 'measurePerimeter', icon: 'perimeter', label: 'Perimeter', key: '' },
  { id: 'measureArea', icon: 'area', label: 'Area', key: '' },
];
/** Draw ▸ flyout: freehand, shapes, then measuring (Acrobat groups them). */
const DRAW_TOOLS = ['ink', 'eraser', 'line', 'lineArrow', 'square', 'circle', 'polyline', 'polygon', 'cloud', 'freeTextCallout'];
const SHAPE_TOOLS = ['line', 'lineArrow', 'square', 'circle', 'polyline', 'polygon', 'cloud', 'freeTextCallout'];
const MEASURE_TOOLS = ['measureDistance', 'measurePerimeter', 'measureArea'];
/** Click-by-click tools: a hint tells the user how to finish the shape. */
const VERTEX_TOOLS = new Set(['polyline', 'polygon', 'cloud', 'measurePerimeter', 'measureArea']);
/** Shapes with an interior (fill colour) and the ones that take a line style. */
const FILL_TOOLS = new Set(['square', 'circle', 'polygon', 'cloud', 'measureArea']);
const CLOUDABLE_TOOLS = new Set(['polygon', 'cloud']);
const ERASER_SIZES: { label: string; r: number }[] = [{ label: 'Small', r: 3 }, { label: 'Medium', r: 8 }, { label: 'Large', r: 16 }];
const SCALE_KEY = 'casualpdf.measureScale';

const PALETTE = ['#1f2430', '#e8453c', '#f5a623', '#2bb673', '#2d8cff', '#8b5cf6'];
/** Human names for palette swatches (menus + screen readers never read hex). */
const COLOR_NAME: Record<string, string> = { '#1f2430': 'Black', '#e8453c': 'Red', '#f5a623': 'Orange', '#2bb673': 'Green', '#2d8cff': 'Blue', '#8b5cf6': 'Purple' };
const colorName = (c: string) => COLOR_NAME[c.toLowerCase()] ?? 'Custom colour';
const STROKE_WIDTHS = [1, 2, 4, 6];
const OPACITIES = [1, 0.75, 0.5, 0.25];
const FONT_SIZES = [12, 16, 24, 32];
// PdfStandardFont enum values: Helvetica=4, Times_Roman=8, Courier=0.
const FONT_FAMILIES: { label: string; value: number }[] = [
  { label: 'Sans', value: 4 },
  { label: 'Serif', value: 8 },
  { label: 'Mono', value: 0 },
];
// PdfTextAlignment: Left=0, Center=1, Right=2.
const TEXT_ALIGNS: { icon: IconName; value: number; label: string }[] = [
  { icon: 'align-left', value: 0, label: 'Align left' },
  { icon: 'align-center', value: 1, label: 'Align center' },
  { icon: 'align-right', value: 2, label: 'Align right' },
];
const STROKE_TOOLS = new Set(['ink', 'inkHighlighter', 'line', 'lineArrow', 'square', 'circle', 'polygon', 'polyline', 'cloud', 'measureDistance', 'measurePerimeter', 'measureArea']);
const TEXT_TOOLS = new Set(['freeText', 'freeTextCallout']);
// Text-markup annotations render their color from `strokeColor`, not `color`.
const MARKUP_TOOLS = new Set(['highlight', 'underline', 'strikeout', 'squiggly']);
// One-shot tools: revert to Select after placing one (so it's immediately
// selected/adjustable). Ink + text-markup stay active for repeated use.
const REVERT_AFTER_CREATE = new Set(['square', 'circle', 'line', 'lineArrow', 'polygon', 'polyline', 'cloud', 'freeText', 'freeTextCallout', 'textComment', 'stamp']);
const patchFor = (toolId: string | undefined, color: string) =>
  toolId && (STROKE_TOOLS.has(toolId) || MARKUP_TOOLS.has(toolId))
    ? { strokeColor: color }
    : toolId && TEXT_TOOLS.has(toolId)
      ? { fontColor: color }
      : { color };
const norm = (c?: string) => (c ?? '').toLowerCase();
const genId = () =>
  typeof crypto !== 'undefined' && crypto.randomUUID
    ? crypto.randomUUID()
    : `cpdf-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
// PdfAnnotationSubtype values for text markups (HIGHLIGHT=9, UNDERLINE=10, SQUIGGLY=11, STRIKEOUT=12).
const MARKUP_SUBTYPE: Record<string, number> = { highlight: 9, underline: 10, squiggly: 11, strikeout: 12 };

type AnnoRect = { origin: { x: number; y: number }; size: { width: number; height: number } };
const ptInRect = (p: { x: number; y: number }, r?: AnnoRect) =>
  !!r && p.x >= r.origin.x && p.x <= r.origin.x + r.size.width && p.y >= r.origin.y && p.y <= r.origin.y + r.size.height;
const boxFromPts = (a: { x: number; y: number }, b: { x: number; y: number }) => ({
  x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y),
});
const boxHitsRect = (r: { x: number; y: number; w: number; h: number }, o?: AnnoRect) =>
  !!o && r.x < o.origin.x + o.size.width && r.x + r.w > o.origin.x && r.y < o.origin.y + o.size.height && r.y + r.h > o.origin.y;

/** Select-tool pointer behaviour on a page:
 *   • click empty space → deselect (EmbedPDF selects on click but never
 *     deselects on a background click);
 *   • drag empty space → rubber-band marquee: select every annotation the box
 *     touches (feeds the existing multi-select / bulk-style/-delete machinery).
 *
 *  A drag that begins on a glyph is a *text* selection, not a marquee — we watch
 *  for a text selection forming (getFormattedSelection becomes non-empty) and
 *  bow out, so marquee and the select-text→highlight/copy/redact flow coexist.
 *  Registered on the default 'pointerMode' (Select tool); drawing tools are
 *  unaffected. */
function MarqueeSelect({ documentId, pageIndex }: { documentId: string; pageIndex: number }) {
  const { provides: annoApi } = useAnnotation(documentId);
  const { provides: selectionCap } = useSelectionCapability();
  const { provides: docCap } = useDocumentManagerCapability();
  const { register } = usePointerHandlers({ modeId: 'pointerMode', pageIndex, documentId });
  const start = useRef<{ x: number; y: number } | null>(null);
  const textDrag = useRef(false);
  const moved = useRef(false);
  const [draft, setDraft] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const annsHere = () => (annoApi?.getAnnotations() ?? []).filter((a) => a.object.pageIndex === pageIndex);

  useEffect(() => {
    return register({
      onPointerDown: (pos) => {
        if (!annoApi) return;
        // Press on an existing annotation → let the plugin move/select it.
        if (annsHere().some((a) => ptInRect(pos, a.object.rect))) {
          start.current = null;
          return;
        }
        annoApi.deselectAnnotation();
        start.current = { x: pos.x, y: pos.y };
        textDrag.current = false;
        moved.current = false;
        setDraft(null);
      },
      onPointerMove: (pos) => {
        if (!start.current || textDrag.current) return;
        // A text selection forming means the drag began on glyphs — yield to it.
        if ((selectionCap?.getFormattedSelection(documentId)?.length ?? 0) > 0) {
          textDrag.current = true;
          setDraft(null);
          return;
        }
        const r = boxFromPts(start.current, pos);
        if (r.w > 1 || r.h > 1) moved.current = true;
        setDraft(r);
      },
      onPointerUp: (pos) => {
        if (start.current && moved.current && !textDrag.current && annoApi) {
          const r = boxFromPts(start.current, pos);
          const ids = annsHere().filter((a) => boxHitsRect(r, a.object.rect)).map((a) => a.object.id);
          if (ids.length) annoApi.setSelection(ids);
        }
        start.current = null;
        moved.current = false;
        textDrag.current = false;
        setDraft(null);
      },
    });
  }, [register, annoApi, selectionCap, documentId, pageIndex]);

  const size = docCap?.getDocument(documentId)?.pages?.[pageIndex]?.size as { width: number; height: number } | undefined;
  if (!draft || !size) return null;
  return (
    <div
      className="cpdf__marquee"
      style={{
        left: `${(draft.x / size.width) * 100}%`,
        top: `${(draft.y / size.height) * 100}%`,
        width: `${(draft.w / size.width) * 100}%`,
        height: `${(draft.h / size.height) * 100}%`,
      }}
    />
  );
}

/** A picked image awaiting placement: raw bytes + mime + natural aspect. */
interface PendingImage {
  data: ArrayBuffer;
  /** application/pdf = a vector stamp appearance (one-page PDF). */
  mimeType: 'image/png' | 'image/jpeg' | 'application/pdf';
  w: number;
  h: number;
  /** A stamp (vs. a plain image): placed centred on the click at `width` pt,
   *  with its /Contents, /Subj and standard /Name, then selected for resizing. */
  stamp?: { label: string; width: number; contents: string; pdfName?: number };
}

/** While an image is pending, the next click on a page drops it as a STAMP
 *  annotation (image baked into the appearance stream → persists on Download).
 *  Registered on the default Select mode so a plain click places it. */
function ImagePlacer({
  documentId,
  pageIndex,
  image,
  onPlaced,
}: {
  documentId: string;
  pageIndex: number;
  image: PendingImage;
  onPlaced: () => void;
}) {
  const { provides: annoApi } = useAnnotation(documentId);
  const { register } = usePointerHandlers({ modeId: 'pointerMode', pageIndex, documentId });
  useEffect(() => {
    return register({
      onPointerDown: (pos) => {
        if (!annoApi) return;
        // Default display width ~220pt (a stamp: its natural size), height by
        // the image's natural aspect.
        const st = image.stamp;
        const width = st ? st.width : 220;
        const height = st ? Math.max(8, width * (image.h / image.w)) : Math.max(24, Math.round(width * (image.h / image.w)));
        const id = genId();
        const stamp = {
          type: 13, // PdfAnnotationSubtype.STAMP
          id,
          pageIndex,
          rect: { origin: st ? { x: Math.max(0, pos.x - width / 2), y: Math.max(0, pos.y - height / 2) } : { x: pos.x, y: pos.y }, size: { width, height } },
          ...(st ? { contents: st.contents, subject: st.label, ...(st.pdfName != null ? { name: st.pdfName } : {}), created: new Date() } : {}),
        };
        // The stamp ctx ({ data, mimeType }) resolves to `undefined` on the base
        // annotation union (the plugin's own type carries it only on the stamp
        // member), so call through a loosened signature — same pattern the SDK
        // uses elsewhere for these union-typed plugin calls.
        (annoApi.createAnnotation as unknown as (p: number, a: unknown, c: unknown) => void)(
          pageIndex,
          stamp,
          { data: image.data, mimeType: image.mimeType },
        );
        // Stamps land selected, so the resize / rotate handles are right there.
        if (st) setTimeout(() => annoApi.selectAnnotation(pageIndex, id), 0);
        onPlaced();
      },
    });
  }, [register, annoApi, pageIndex, image, onPlaced]);
  return null;
}

/** Ink eraser (Draw ▸ Eraser). Registered on the `eraser` interaction mode
 *  (annotation-tools.ts). Dragging shows a page-coloured wipe trail; on release
 *  the touched ink is erased in ONE undoable step: `partial` cuts strokes where
 *  the eraser passed (a stroke can split in two), `stroke` removes every stroke
 *  it touched. An ink annotation left with no strokes is deleted. */
function InkEraser({ documentId, pageIndex, radius, mode }: { documentId: string; pageIndex: number; radius: number; mode: EraseMode }) {
  const { provides: annoApi } = useAnnotation(documentId);
  const { provides: docCap } = useDocumentManagerCapability();
  const { register } = usePointerHandlers({ modeId: 'eraser', pageIndex, documentId });
  const trail = useRef<Pt[] | null>(null);
  const [path, setPath] = useState<Pt[] | null>(null);
  const [hover, setHover] = useState<Pt | null>(null);
  useEffect(() => {
    const apply = (pts: Pt[]) => {
      if (!annoApi || !pts.length) return;
      // Walk the trail in sub-radius steps so a fast swipe still erases between samples.
      const centres: Pt[] = [pts[0]];
      for (let i = 1; i < pts.length; i++) {
        const a = pts[i - 1];
        const b = pts[i];
        const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / (radius / 2)));
        for (let k = 1; k <= n; k++) centres.push({ x: a.x + ((b.x - a.x) * k) / n, y: a.y + ((b.y - a.y) * k) / n });
      }
      const updates: { pageIndex: number; id: string; patch: Record<string, unknown> }[] = [];
      const deletes: { pageIndex: number; id: string }[] = [];
      for (const t of annoApi.getAnnotations() ?? []) {
        const o = t.object as { type?: number; pageIndex: number; id: string; inkList?: InkStroke[]; strokeWidth?: number };
        if (o.pageIndex !== pageIndex || o.type !== 15 || !o.inkList?.length) continue;
        let strokes = o.inkList;
        let changed = false;
        // The eraser reaches as far as the visible ink: radius + half the pen width.
        const reach = radius + (o.strokeWidth ?? 1) / 2;
        for (const c of centres) {
          const r = eraseInk(strokes, c, reach, mode);
          if (r.changed) { strokes = r.strokes; changed = true; }
          if (!strokes.length) break;
        }
        if (!changed) continue;
        const rect = inkBounds(strokes, o.strokeWidth ?? 1);
        if (!strokes.length || !rect) deletes.push({ pageIndex, id: o.id });
        else updates.push({ pageIndex, id: o.id, patch: { inkList: strokes, rect } });
      }
      if (updates.length) annoApi.updateAnnotations(updates as never);
      if (deletes.length) annoApi.deleteAnnotations(deletes);
    };
    return register({
      onPointerDown: (pos) => {
        trail.current = [{ x: pos.x, y: pos.y }];
        setPath(trail.current.slice());
      },
      onPointerMove: (pos) => {
        setHover({ x: pos.x, y: pos.y });
        if (!trail.current) return;
        trail.current.push({ x: pos.x, y: pos.y });
        setPath(trail.current.slice());
      },
      onPointerUp: () => {
        const pts = trail.current;
        trail.current = null;
        setPath(null);
        if (pts) apply(pts);
      },
      onPointerLeave: () => setHover(null),
      onPointerCancel: () => { trail.current = null; setPath(null); },
    });
  }, [register, annoApi, pageIndex, radius, mode]);
  const size = docCap?.getDocument(documentId)?.pages?.[pageIndex]?.size as { width: number; height: number } | undefined;
  if (!size || (!path && !hover)) return null;
  return (
    <svg className="cpdf__eraser" viewBox={`0 0 ${size.width} ${size.height}`} preserveAspectRatio="none" aria-hidden="true">
      {path && (
        <polyline
          className="cpdf__eraser-trail"
          points={path.map((p) => `${p.x},${p.y}`).join(' ')}
          strokeWidth={radius * 2}
        />
      )}
      {hover && <circle className="cpdf__eraser-cursor" cx={hover.x} cy={hover.y} r={radius} />}
    </svg>
  );
}

/** A marked redaction region in fractional page coordinates (0..1, top-left
 *  origin) — zoom-independent, so the same mark maps cleanly to the rendered
 *  image at any scale. */
interface RedactRect {
  id: number;
  pageIndex: number;
  x: number;
  y: number;
  w: number;
  h: number;
}
const clamp01 = (n: number) => Math.min(1, Math.max(0, n));
const pctStyle = (r: { x: number; y: number; w: number; h: number }) => ({
  left: `${r.x * 100}%`,
  top: `${r.y * 100}%`,
  width: `${r.w * 100}%`,
  height: `${r.h * 100}%`,
});

/** Drag-to-mark redaction regions on a page. Captures fractional rects from its
 *  own bounding box (independent of EmbedPDF's pointer/coord system) and draws
 *  the committed + in-progress marks as red boxes. Each mark has an ✕ button
 *  (visible on hover/focus) to remove it individually. Applying the marks
 *  rasterizes + flattens the page (see redact.ts).
 *
 *  Fully keyboard-operable (WCAG 2.2): the layer is focusable — Enter/Space adds
 *  a centered mark and focuses it; a focused mark moves with the arrow keys
 *  (Shift = larger step), resizes with +/−, and deletes with Delete/Backspace. */
function RedactionLayer({
  pageIndex,
  redactions,
  onAdd,
  onUpdate,
  onRemove,
}: {
  pageIndex: number;
  redactions: RedactRect[];
  onAdd: (r: Omit<RedactRect, 'id'>) => number;
  onUpdate: (mark: RedactRect) => void;
  onRemove: (mark: RedactRect) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const start = useRef<{ x: number; y: number } | null>(null);
  const [draft, setDraft] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  // Id of a just-created mark to move keyboard focus onto after it renders.
  const [focusId, setFocusId] = useState<number | null>(null);
  const frac = (clientX: number, clientY: number) => {
    const b = ref.current!.getBoundingClientRect();
    return { x: clamp01((clientX - b.left) / b.width), y: clamp01((clientY - b.top) / b.height) };
  };
  const rectFrom = (a: { x: number; y: number }, b: { x: number; y: number }) => ({
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    w: Math.abs(a.x - b.x),
    h: Math.abs(a.y - b.y),
  });
  const mine = redactions.filter((r) => r.pageIndex === pageIndex);

  useEffect(() => {
    if (focusId == null) return;
    ref.current?.querySelector<HTMLElement>(`[data-mark-id="${focusId}"]`)?.focus();
    setFocusId(null);
  }, [focusId, mine.length]);

  // Keep a mark inside the page and above a minimum size (fractional coords).
  const clampPos = (p: number, size: number) => Math.min(Math.max(0, p), Math.max(0, 1 - size));
  const moveMark = (r: RedactRect, dx: number, dy: number): RedactRect => ({
    ...r, x: clampPos(r.x + dx, r.w), y: clampPos(r.y + dy, r.h),
  });
  const resizeMark = (r: RedactRect, d: number): RedactRect => ({
    ...r,
    w: Math.min(Math.max(0.01, r.w + d), 1 - r.x),
    h: Math.min(Math.max(0.01, r.h + d), 1 - r.y),
  });
  const onMarkKey = (e: React.KeyboardEvent, r: RedactRect) => {
    const step = e.shiftKey ? 0.1 : 0.01;
    switch (e.key) {
      case 'ArrowLeft': e.preventDefault(); onUpdate(moveMark(r, -step, 0)); break;
      case 'ArrowRight': e.preventDefault(); onUpdate(moveMark(r, step, 0)); break;
      case 'ArrowUp': e.preventDefault(); onUpdate(moveMark(r, 0, -step)); break;
      case 'ArrowDown': e.preventDefault(); onUpdate(moveMark(r, 0, step)); break;
      case '+': case '=': e.preventDefault(); onUpdate(resizeMark(r, 0.02)); break;
      case '-': case '_': e.preventDefault(); onUpdate(resizeMark(r, -0.02)); break;
      case 'Delete': case 'Backspace': e.preventDefault(); onRemove(r); break;
    }
  };

  return (
    <div
      ref={ref}
      className="cpdf__redactlayer"
      tabIndex={0}
      role="group"
      aria-label={`Redaction marks, page ${pageIndex + 1}. Press Enter to add a mark. With a mark focused, use arrow keys to move, plus and minus to resize, and Delete to remove.`}
      onKeyDown={(e) => {
        // Only the layer itself (not a focused child mark) creates a new mark.
        if (e.target === ref.current && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault();
          setFocusId(onAdd({ pageIndex, x: 0.3, y: 0.425, w: 0.4, h: 0.15 }));
        }
      }}
      onPointerDown={(e) => {
        if (e.target !== ref.current) return; // clicking a mark shouldn't start a new draft
        (e.target as HTMLElement).setPointerCapture(e.pointerId);
        start.current = frac(e.clientX, e.clientY);
        setDraft({ ...start.current, w: 0, h: 0 });
      }}
      onPointerMove={(e) => {
        if (!start.current) return;
        setDraft(rectFrom(start.current, frac(e.clientX, e.clientY)));
      }}
      onPointerUp={(e) => {
        if (start.current) {
          const r = rectFrom(start.current, frac(e.clientX, e.clientY));
          // Ignore stray clicks (require a minimum marked area).
          if (r.w > 0.005 && r.h > 0.005) onAdd({ pageIndex, ...r });
        }
        start.current = null;
        setDraft(null);
      }}
    >
      {mine.map((r) => (
        <div
          key={r.id}
          data-mark-id={r.id}
          className="cpdf__redactrect"
          style={pctStyle(r)}
          tabIndex={0}
          role="button"
          aria-label={`Redaction mark. Arrow keys move, plus and minus resize, Delete removes.`}
          onKeyDown={(e) => onMarkKey(e, r)}
        >
          <button
            type="button"
            className="cpdf__redactrect-remove"
            aria-label="Remove redaction mark"
            title="Remove this mark"
            tabIndex={-1}
            // Stop the pointer from starting a new drag on the parent layer.
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => { e.stopPropagation(); onRemove(r); }}
          >✕</button>
        </div>
      ))}
      {draft && <div className="cpdf__redactrect cpdf__redactrect--draft" style={pctStyle(draft)} />}
    </div>
  );
}

/** Render a page Blob to a canvas, paint opaque black over the fractional
 *  redaction rects (top-left fractional coords map directly to canvas pixels),
 *  and return PNG bytes. The output page geometry is taken from the source page
 *  (buildRedactedPdf), not the image, so a `/Rotate`d or offset page isn't
 *  distorted. Throws if the bitmap can't be decoded or the canvas can't encode —
 *  callers must treat that as a hard failure (never silently skip a page). */
async function flattenPage(blob: Blob, rects: { x: number; y: number; w: number; h: number }[]): Promise<Uint8Array> {
  const img = await createImageBitmap(blob);
  const canvas = document.createElement('canvas');
  canvas.width = img.width;
  canvas.height = img.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    img.close();
    throw new Error('redaction: no 2D canvas context');
  }
  ctx.drawImage(img, 0, 0);
  img.close();
  ctx.fillStyle = '#000';
  for (const r of rects) {
    ctx.fillRect(r.x * canvas.width, r.y * canvas.height, r.w * canvas.width, r.h * canvas.height);
  }
  const out: Blob | null = await new Promise((res) => canvas.toBlob((b) => res(b), 'image/png'));
  if (!out) throw new Error('redaction: canvas encode failed (page too large?)');
  return new Uint8Array(await out.arrayBuffer());
}

/** Sample the page background just OUTSIDE a box (fractional, top-left) so an
 *  overlay cover box blends with the page. Reads a ring of points around the box
 *  and returns the per-channel median (robust to stray glyph pixels in the ring),
 *  or null if sampling isn't possible. */
function sampleBg(
  ctx: CanvasRenderingContext2D,
  box: { x: number; y: number; w: number; h: number },
  W: number,
  H: number,
): [number, number, number] | null {
  const bx = box.x * W, by = box.y * H, bw = box.w * W, bh = box.h * H;
  const m = Math.max(2, Math.round(bh * 0.4)); // ring margin outside the box
  const cx = (x: number) => Math.min(W - 1, Math.max(0, Math.round(x)));
  const cy = (y: number) => Math.min(H - 1, Math.max(0, Math.round(y)));
  const pts: [number, number][] = [];
  for (let i = 0; i <= 12; i++) { const fx = bx + (bw * i) / 12; pts.push([fx, by - m], [fx, by + bh + m]); }
  for (let i = 0; i <= 8; i++) { const fy = by + (bh * i) / 8; pts.push([bx - m, fy], [bx + bw + m, fy]); }
  const rs: number[] = [], gs: number[] = [], bs: number[] = [];
  for (const [x, y] of pts) {
    let d: Uint8ClampedArray;
    try { d = ctx.getImageData(cx(x), cy(y), 1, 1).data; } catch { return null; }
    if (d[3] === 0) continue;
    rs.push(d[0]); gs.push(d[1]); bs.push(d[2]);
  }
  if (rs.length < 4) return null;
  const med = (a: number[]) => { const s = [...a].sort((p, q) => p - q); return s[s.length >> 1]; };
  return [med(rs), med(gs), med(bs)];
}

/** Bake an overlay edit onto a rendered page: paint an opaque cover box over the
 *  old run, then draw the new text on top, and return PNG bytes. Used by the
 *  overlay "Secure (flatten)" path — the flattened page (built by buildRedactedPdf)
 *  is an image, so the original glyphs are truly removed (not just covered).
 *  All geometry is fractional (0–1, top-left origin), so it's resolution-agnostic. */
async function flattenPageWithOverlay(
  blob: Blob,
  edit: {
    x: number; y: number; w: number; h: number; // cover box (fractional, top-left)
    originX: number; // first span's left (fractional)
    baselineY: number; // text baseline y (fractional, top-left)
    pageHeightPt: number;
    spans: EditSpan[];
    bg: string; // CSS cover-box color (fallback when sampling fails)
    /** The run's matrix (rotation / skew / Tz), applied about the origin. */
    matrix?: [number, number, number, number, number, number];
    /** The run's extent in its own frame (points, from the pen origin): the
     *  cover box is drawn there, under the matrix, instead of axis-aligned. */
    frame?: { u0: number; u1: number; v0: number; v1: number; pad: number };
  },
): Promise<Uint8Array> {
  const img = await createImageBitmap(blob);
  const canvas = document.createElement('canvas');
  canvas.width = img.width;
  canvas.height = img.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    img.close();
    throw new Error('overlay: no 2D canvas context');
  }
  const W = canvas.width;
  const H = canvas.height;
  ctx.drawImage(img, 0, 0);
  img.close();
  // Sample the surrounding background so the cover box blends (fall back to the
  // caller's `bg`). Sample BEFORE painting the box.
  const sampled = sampleBg(ctx, edit, W, H);
  ctx.fillStyle = sampled ? `rgb(${sampled[0]}, ${sampled[1]}, ${sampled[2]})` : edit.bg;
  if (!edit.frame) ctx.fillRect(edit.x * W, edit.y * H, edit.w * W, edit.h * H);
  // Each span in its own face (the same one the inline editor showed).
  const k = H / edit.pageHeightPt;
  ctx.save();
  ctx.translate(edit.originX * W, edit.baselineY * H);
  if (edit.matrix) {
    const [a, b, c, d] = edit.matrix;
    const vs = Math.hypot(c, d) || 1;
    ctx.transform(a / vs, -b / vs, -c / vs, d / vs, 0, 0);
  }
  if (edit.frame) {
    // Cover in the run's frame (rotated / skewed with it), in page points × k.
    const [a, b] = edit.matrix ?? [1, 0];
    const vs = edit.matrix ? Math.hypot(edit.matrix[2], edit.matrix[3]) || 1 : 1;
    const hsr = (Math.hypot(a, b) || 1) / vs;
    const { u0, u1, v0, v1, pad } = edit.frame;
    ctx.fillRect((u0 / hsr - pad) * k, (-v1 - pad) * k, ((u1 - u0) / hsr + 2 * pad) * k, (v1 - v0 + 2 * pad) * k);
  }
  let x = 0;
  for (const s of edit.spans) {
    const f = cssFace(s.style);
    await f.ready;
    ctx.font = `${s.style.fontItalic ? 'italic ' : ''}${isBold(s.style) ? 'bold ' : ''}${s.style.fontSizePt * k}px ${f.family}`;
    ctx.fillStyle = s.style.color;
    ctx.globalAlpha = s.style.opacity ?? 1;
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(s.text, x, 0);
    x += ctx.measureText(s.text).width;
  }
  ctx.restore();
  const out: Blob | null = await new Promise((res) => canvas.toBlob((b) => res(b), 'image/png'));
  if (!out) throw new Error('overlay: canvas encode failed (page too large?)');
  return new Uint8Array(await out.arrayBuffer());
}

/** One analysed run being edited: its (possibly restyled) run + the page read-back. */
interface ActiveRun {
  run: PdfTextRun;
  analysis: RunAnalysis | null;
  /** Client point of the click that opened it (caret goes there). */
  point?: { x: number; y: number };
  /** True once the editor may show (analysis landed, or timed out). */
  ready: boolean;
}

/** Text nodes of `root`, in order. */
function textNodesOf(root: Node): Text[] {
  const out: Text[] = [];
  const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = w.nextNode(); n; n = w.nextNode()) out.push(n as Text);
  return out;
}
/** Character offsets of the current selection inside `root`, or null. */
function selectionOffsets(root: HTMLElement): [number, number] | null {
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount) return null;
  const r = sel.getRangeAt(0);
  if (!root.contains(r.startContainer) || !root.contains(r.endContainer)) return null;
  const at = (node: Node, off: number) => {
    const q = document.createRange();
    q.setStart(root, 0);
    q.setEnd(node, off);
    return q.toString().length;
  };
  return [at(r.startContainer, r.startOffset), at(r.endContainer, r.endOffset)];
}
function setSelectionOffsets(root: HTMLElement, a: number, b: number) {
  const nodes = textNodesOf(root);
  const find = (n: number): [Node, number] => {
    let acc = 0;
    for (const t of nodes) {
      const len = t.data.length;
      if (n <= acc + len) return [t, n - acc];
      acc += len;
    }
    const last = nodes[nodes.length - 1];
    return last ? [last, last.data.length] : [root, 0];
  };
  const [sn, so] = find(a);
  const [en, eo] = find(b);
  const r = document.createRange();
  r.setStart(sn, so);
  r.setEnd(en, eo);
  const sel = window.getSelection();
  sel?.removeAllRanges();
  sel?.addRange(r);
}

/** A segment of the editor's content: text in one style (index into the style table). */
interface Seg { text: string; si: number }

/**
 * The WYSIWYG inline editor for one run: a contenteditable line whose spans
 * render in the run's own styles (same face the commit embeds, size = PDF size ×
 * zoom, weight, italic, colour), sitting exactly on the run's baseline, over an
 * ERASED copy of the page behind it — so the old words never show through and
 * nothing jumps on commit. Typed characters inherit the span at the caret; ⌘B /
 * ⌘I toggle bold / italic on the selection (or the next typed text) when the
 * face exists. `readOnly` renders the same thing statically (the optimistic
 * view of a just-committed edit until the page repaint lands).
 */
function RunEditor({
  run,
  analysis,
  spans,
  scale,
  page,
  point,
  readOnly,
  onCommit,
  onCancel,
  onTab,
  onBlurCommit,
}: {
  run: PdfTextRun;
  analysis: RunAnalysis | null;
  /** Content to show (defaults to the run's own spans). */
  spans?: EditSpan[];
  /** CSS px per PDF point. */
  scale: number;
  page: { width: number; height: number };
  point?: { x: number; y: number };
  readOnly?: boolean;
  onCommit?: (spans: EditSpan[]) => void;
  onCancel?: () => void;
  onTab?: (spans: EditSpan[], back: boolean) => void;
  onBlurCommit?: (spans: EditSpan[], related: HTMLElement | null) => void;
}) {
  const boxRef = useRef<HTMLDivElement>(null);
  const editRef = useRef<HTMLSpanElement>(null);
  const probeRef = useRef<HTMLSpanElement>(null);
  const initial = spans ?? toEditSpans(run.spans);
  const stylesRef = useRef<SpanStyle[]>([]);
  const pendingStyleRef = useRef<number | null>(null);
  const [top, setTop] = useState<number | null>(null);
  const [fmt, setFmt] = useState<{ bold: boolean; italic: boolean; canBold: boolean; canItalic: boolean }>({ bold: false, italic: false, canBold: true, canItalic: true });
  const [fmtNote, setFmtNote] = useState<string | null>(null);
  const doneRef = useRef(false);
  const wantFocusRef = useRef(false);

  const styleIndex = (s: SpanStyle) => {
    const i = stylesRef.current.findIndex((x) => sameStyle(x, s));
    if (i >= 0) return i;
    stylesRef.current.push(s);
    return stylesRef.current.length - 1;
  };
  // Decorations (underline / strike / highlight) of each original span, by style:
  // typed text inherits the span's decoration, as the commit stretches it.
  const decoByStyle = useMemo(() => {
    const out = new Map<string, Decoration[]>();
    for (const sp of run.spans) {
      const lo = sp.u0 ?? 0, hi = sp.u1 ?? 0;
      const ds = (run.decorations ?? []).filter((d) => Math.min(d.u1, hi) - Math.max(d.u0, lo) > 0.5 * Math.min(hi - lo, d.u1 - d.u0));
      if (ds.length) out.set(styleKey(sp), ds);
    }
    return out;
  }, [run]);
  const vscale = matrixInfo(run.matrix ?? [1, 0, 0, 1, 0, 0]).vscale;
  const cssOf = (s: SpanStyle) => {
    const f = cssFace(s);
    const mode = (s.renderMode ?? 0) % 4;
    let paint = `color:${s.color};`;
    if (mode === 1 || mode === 2) {
      const w = Math.max(0.5, (s.strokeWidth ?? 1) * scale);
      paint = `color:${mode === 1 ? 'transparent' : s.color};-webkit-text-stroke:${w.toFixed(2)}px ${s.stroke ?? s.color};`;
    }
    const extra: string[] = [];
    if (s.opacity != null && s.opacity < 1) extra.push(`opacity:${s.opacity}`);
    if (s.tc) extra.push(`letter-spacing:${(s.tc * vscale * scale).toFixed(2)}px`);
    if (s.tw) extra.push(`word-spacing:${(s.tw * vscale * scale).toFixed(2)}px`);
    for (const [k, v] of Object.entries(decorationCss(decoByStyle.get(styleKey(s)) ?? [], scale))) extra.push(`${k}:${v}`);
    return {
      family: f.family,
      ready: f.ready,
      css: `font-family:${f.family.replace(/"/g, "'")};font-weight:${isBold(s) ? 700 : 400};font-style:${s.fontItalic ? 'italic' : 'normal'};font-size:${(s.fontSizePt * scale).toFixed(2)}px;${paint}${extra.join(';')}`,
    };
  };
  const render = (segs: Seg[]) => {
    const el = editRef.current;
    if (!el) return [] as Promise<boolean>[];
    el.textContent = '';
    const readies: Promise<boolean>[] = [];
    for (const g of segs) {
      if (!g.text) continue;
      const sp = document.createElement('span');
      sp.dataset.si = String(g.si);
      const c = cssOf(stylesRef.current[g.si]);
      sp.setAttribute('style', c.css);
      readies.push(c.ready);
      sp.textContent = g.text;
      el.appendChild(sp);
    }
    return readies;
  };
  /** DOM → segments (style from the nearest span; a browser-inserted <b>/<i>
   *  or style span is folded into that style). */
  const serialize = (): Seg[] => {
    const el = editRef.current;
    if (!el) return [];
    const segs: Seg[] = [];
    let lastSi = 0;
    for (const t of textNodesOf(el)) {
      if (!t.data) continue;
      const host = t.parentElement?.closest('[data-si]') as HTMLElement | null;
      let si = host && el.contains(host) ? Number(host.dataset.si) : lastSi;
      const base = stylesRef.current[si];
      const cs = t.parentElement ? getComputedStyle(t.parentElement) : null;
      if (base && cs) {
        const b = Number(cs.fontWeight) >= 600;
        const it = cs.fontStyle === 'italic' || cs.fontStyle === 'oblique';
        if (b !== isBold(base) || it !== base.fontItalic) si = styleIndex({ ...base, fontWeight: b ? 700 : 400, fontItalic: it });
      }
      lastSi = si;
      const prev = segs[segs.length - 1];
      if (prev && prev.si === si) prev.text += t.data;
      else segs.push({ text: t.data.replace(/\n/g, ' '), si });
    }
    return segs;
  };
  const toSpans = (segs: Seg[]): EditSpan[] => normalizeSpans(segs.map((g) => ({ text: g.text, style: stylesRef.current[g.si] })));

  // Baseline: the zero-size inline-block probe sits on the line's baseline; put
  // that exactly on the run's baseline (y-flipped PDF → CSS px).
  const [probeTop, setProbeTop] = useState(0);
  const place = useCallback(() => {
    const probe = probeRef.current;
    if (!probe) return;
    if (run.vertical) {
      // Vertical writing: the column's top (the pen origin) is the line's top.
      setProbeTop(0);
      setTop((page.height - run.matrix[5]) * scale);
      return;
    }
    // Upright: the run's baseline; rotated / skewed: its pen origin (the line is
    // then turned about that point by the run's matrix).
    const baselinePx = (page.height - (run.upright === false ? run.matrix[5] : run.baseline)) * scale;
    setProbeTop(probe.offsetTop);
    setTop(baselinePx - probe.offsetTop);
  }, [page.height, run.baseline, run.upright, run.vertical, run.matrix, scale]);

  // Zoom changed: re-size the spans in place (keeps what's been typed + the caret).
  const firstScaleRef = useRef(scale);
  useLayoutEffect(() => {
    if (firstScaleRef.current === scale) return;
    firstScaleRef.current = scale;
    editRef.current?.querySelectorAll<HTMLElement>('[data-si]').forEach((sp) => {
      const st = stylesRef.current[Number(sp.dataset.si)];
      if (st) sp.style.fontSize = `${(st.fontSizePt * scale).toFixed(2)}px`;
    });
    place();
  }, [scale, place]);

  useLayoutEffect(() => {
    stylesRef.current = [];
    const segs = initial.map((s) => ({ text: s.text, si: styleIndex(s.style) }));
    const readies = render(segs);
    place();
    let alive = true;
    void Promise.all(readies).then(() => { if (alive) place(); });
    // Focus waits for the line to be placed: until then it is visibility:hidden,
    // and focus() on a hidden element is a silent no-op (the first click used to
    // leave focus on <body> — typing was lost, Home/End scrolled the document).
    if (!readOnly) wantFocusRef.current = true;
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [run, readOnly, spans]);

  useLayoutEffect(() => {
    if (readOnly || top == null || !wantFocusRef.current) return;
    wantFocusRef.current = false;
    {
      const el = editRef.current!;
      el.focus({ preventScroll: true });
      let placed = false;
      if (point) {
        // Caret at the character boundary nearest the click (like a word processor).
        let best = -1, bestD = Infinity, pos = 0;
        const q = document.createRange();
        for (const t of textNodesOf(el)) {
          for (let i = 0; i <= t.data.length; i++) {
            q.setStart(t, Math.max(0, i - (i === t.data.length ? 1 : 0)));
            q.setEnd(t, Math.min(t.data.length, Math.max(1, i + (i === t.data.length ? 0 : 1))));
            const rc = q.getBoundingClientRect();
            const x = i === t.data.length ? rc.right : rc.left;
            const d = Math.abs(x - point.x) + (point.y < rc.top || point.y > rc.bottom ? 1000 : 0);
            if (d < bestD) { bestD = d; best = pos + i; }
          }
          pos += t.data.length;
        }
        if (best >= 0) { setSelectionOffsets(el, best, best); placed = true; }
      }
      if (!placed) {
        const r = document.createRange();
        r.selectNodeContents(el);
        const sel = window.getSelection();
        sel?.removeAllRanges();
        sel?.addRange(r);
      }
      syncFmt();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [top, readOnly]);

  /** Style at the caret / selection start (what typing would use). */
  const caretStyle = (): SpanStyle | null => {
    if (pendingStyleRef.current != null) return stylesRef.current[pendingStyleRef.current];
    const el = editRef.current;
    if (!el) return null;
    const segs = serialize();
    const off = selectionOffsets(el);
    if (!segs.length) return stylesRef.current[0] ?? null;
    let acc = 0;
    const at = off ? off[0] : 0;
    for (const g of segs) {
      if (at < acc + g.text.length || (at === acc + g.text.length && g === segs[segs.length - 1])) return stylesRef.current[g.si];
      acc += g.text.length;
    }
    return stylesRef.current[segs[segs.length - 1].si];
  };
  const syncFmt = () => {
    const s = caretStyle();
    if (!s) return;
    setFmt({
      bold: isBold(s),
      italic: s.fontItalic,
      canBold: faceAvailable(s, { bold: !isBold(s), italic: s.fontItalic }),
      canItalic: faceAvailable(s, { bold: isBold(s), italic: !s.fontItalic }),
    });
  };
  useEffect(() => {
    if (readOnly) return;
    const on = () => { if (editRef.current && document.activeElement === editRef.current) syncFmt(); };
    document.addEventListener('selectionchange', on);
    return () => document.removeEventListener('selectionchange', on);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [readOnly]);

  const toggle = (kind: 'bold' | 'italic') => {
    const el = editRef.current;
    if (!el) return;
    const off = selectionOffsets(el) ?? [0, 0];
    const segs = serialize();
    // A toggled face is no longer the document's embedded face (faceId) — unless
    // it toggles back, when styleIndex finds the original style again.
    const flip = (s: SpanStyle, on: boolean): SpanStyle => {
      const { faceId: _drop, ...rest } = s;
      return kind === 'bold' ? { ...rest, fontWeight: on ? 700 : 400 } : { ...rest, fontItalic: on };
    };
    const has = (s: SpanStyle) => (kind === 'bold' ? isBold(s) : s.fontItalic);
    if (off[0] === off[1]) {
      // No selection: the NEXT typed text takes the toggled style.
      const s = caretStyle();
      if (!s) return;
      const t = flip(s, !has(s));
      if (!faceAvailable(s, { bold: isBold(t), italic: t.fontItalic })) { setFmtNote(`No ${kind} face for this font`); return; }
      pendingStyleRef.current = styleIndex(t);
      setFmtNote(null);
      syncFmt();
      return;
    }
    // Per character, so a selection across spans keeps each span's other traits.
    const chars: Seg[] = [];
    for (const g of segs) for (const ch of g.text) chars.push({ text: ch, si: g.si });
    let pos = 0;
    const sel: Seg[] = [];
    const flat: { ch: string; si: number; pos: number }[] = [];
    for (const c of chars) { flat.push({ ch: c.text, si: c.si, pos }); pos += c.text.length; }
    for (const c of flat) if (c.pos >= off[0] && c.pos < off[1]) sel.push({ text: c.ch, si: c.si });
    const on = !sel.every((c) => has(stylesRef.current[c.si]));
    for (const c of flat) {
      if (c.pos < off[0] || c.pos >= off[1]) continue;
      const s = stylesRef.current[c.si];
      const t = flip(s, on);
      if (!faceAvailable(s, { bold: isBold(t), italic: t.fontItalic })) { setFmtNote(`No ${kind} face for this font`); return; }
      c.si = styleIndex(t);
    }
    const merged: Seg[] = [];
    for (const c of flat) {
      const last = merged[merged.length - 1];
      if (last && last.si === c.si) last.text += c.ch;
      else merged.push({ text: c.ch, si: c.si });
    }
    void Promise.all(render(merged)).then(place);
    setSelectionOffsets(el, off[0], off[1]);
    setFmtNote(null);
    syncFmt();
  };

  const finish = (fn: () => void) => {
    if (doneRef.current) return;
    doneRef.current = true;
    fn();
  };

  const cover = analysis ? (
    <img
      className="cpdf__textedit-cover"
      src={analysis.patch.url}
      alt=""
      aria-hidden="true"
      draggable={false}
      style={{
        left: `${(analysis.patch.rect.left / page.width) * 100}%`,
        top: `${((page.height - analysis.patch.rect.top) / page.height) * 100}%`,
        width: `${((analysis.patch.rect.right - analysis.patch.rect.left) / page.width) * 100}%`,
        height: `${((analysis.patch.rect.top - analysis.patch.rect.bottom) / page.height) * 100}%`,
      }}
    />
  ) : (
    <div
      className="cpdf__textedit-cover"
      aria-hidden="true"
      style={{
        left: `${((run.left - 1) / page.width) * 100}%`,
        top: `${((page.height - run.top - 1) / page.height) * 100}%`,
        width: `${((run.right - run.left + 2) / page.width) * 100}%`,
        height: `${((run.top - run.bottom + 2) / page.height) * 100}%`,
        background: '#fff',
      }}
    />
  );
  const x0 = run.vertical ? run.matrix[4] - run.fontSizePt / 2 : run.upright === false ? run.matrix[4] : (run.spans[0]?.left ?? run.left);
  const xf = run.matrix ? editorTransform(run.matrix) : null;
  return (
    <>
      {cover}
      <div
        ref={boxRef}
        className={readOnly ? 'cpdf__textedit-line cpdf__textedit-line--static' : 'cpdf__textedit-line'}
        data-testid={readOnly ? 'textedit-pending' : undefined}
        aria-hidden={readOnly ? true : undefined}
        data-transform={xf ?? undefined}
        style={{
          left: x0 * scale,
          top: top ?? (page.height - run.top) * scale,
          visibility: top == null ? 'hidden' : undefined,
          // Rotation / skew / horizontal scaling of the run, about its baseline origin.
          ...(xf ? { transform: xf, transformOrigin: `0px ${probeTop}px` } : {}),
          // Vertical writing: type down the column, CJK upright.
          ...(run.vertical ? { writingMode: 'vertical-rl' as const, textOrientation: 'upright' as const } : {}),
        }}
      >
        <span ref={probeRef} className="cpdf__textedit-probe" aria-hidden="true" />
        <span
          ref={editRef}
          className={readOnly ? undefined : 'cpdf__textedit-input'}
          contentEditable={readOnly ? undefined : 'plaintext-only' as unknown as boolean}
          suppressContentEditableWarning
          role={readOnly ? undefined : 'textbox'}
          aria-label={readOnly ? undefined : 'Edit text'}
          aria-multiline={readOnly ? undefined : false}
          spellCheck={false}
          onBeforeInput={(e) => {
            const ne = e.nativeEvent as InputEvent;
            if (ne.inputType === 'insertParagraph' || ne.inputType === 'insertLineBreak') { e.preventDefault(); return; }
            if (pendingStyleRef.current != null && ne.inputType === 'insertText' && ne.data) {
              // ⌘B / ⌘I with no selection: this text starts a span in the toggled style.
              e.preventDefault();
              const el = editRef.current!;
              const off = selectionOffsets(el) ?? [0, 0];
              const segs = serialize();
              const si = pendingStyleRef.current;
              pendingStyleRef.current = null;
              const out: Seg[] = [];
              let acc = 0;
              let inserted = false;
              for (const g of segs) {
                const end = acc + g.text.length;
                if (!inserted && off[0] >= acc && off[0] <= end) {
                  const a = off[0] - acc, b = Math.min(g.text.length, off[1] - acc);
                  if (a > 0) out.push({ text: g.text.slice(0, a), si: g.si });
                  out.push({ text: ne.data, si });
                  if (b < g.text.length) out.push({ text: g.text.slice(b), si: g.si });
                  inserted = true;
                } else out.push(g);
                acc = end;
              }
              if (!inserted) out.push({ text: ne.data, si });
              void Promise.all(render(out)).then(place);
              const c = off[0] + ne.data.length;
              setSelectionOffsets(el, c, c);
              syncFmt();
            }
          }}
          onPaste={(e) => {
            e.preventDefault();
            const t = e.clipboardData.getData('text/plain').replace(/\s*\n\s*/g, ' ');
            document.execCommand('insertText', false, t);
          }}
          onKeyDown={(e) => {
            const mod = e.metaKey || e.ctrlKey;
            if (mod && (e.key === 'b' || e.key === 'B' || e.key === 'i' || e.key === 'I')) {
              e.preventDefault();
              e.stopPropagation();
              toggle(e.key.toLowerCase() === 'b' ? 'bold' : 'italic');
              return;
            }
            if (e.key === 'Enter') {
              e.preventDefault();
              finish(() => onCommit?.(toSpans(serialize())));
            } else if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              finish(() => onCancel?.());
            } else if (e.key === 'Tab') {
              e.preventDefault();
              finish(() => onTab?.(toSpans(serialize()), e.shiftKey));
            }
            e.stopPropagation(); // the viewer's shortcuts must not see typing
          }}
          onBlur={(e) => {
            const rel = e.relatedTarget as HTMLElement | null;
            if (rel && boxRef.current?.contains(rel)) return; // B / I buttons
            finish(() => onBlurCommit?.(toSpans(serialize()), rel));
          }}
        />
        {!readOnly && (
          <span className="cpdf__textedit-fmt" role="toolbar" aria-label="Text style" onMouseDown={(e) => e.preventDefault()}>
            <button
              type="button"
              className="cpdf__textedit-fmtbtn"
              aria-pressed={fmt.bold}
              disabled={!fmt.canBold}
              title={fmt.canBold ? 'Bold (⌘B)' : 'This font has no bold face here'}
              onClick={() => toggle('bold')}
              style={{ fontWeight: 700 }}
            >
              B
            </button>
            <button
              type="button"
              className="cpdf__textedit-fmtbtn"
              aria-pressed={fmt.italic}
              disabled={!fmt.canItalic}
              title={fmt.canItalic ? 'Italic (⌘I)' : 'This font has no italic face here'}
              onClick={() => toggle('italic')}
              style={{ fontStyle: 'italic' }}
            >
              I
            </button>
            {fmtNote && <span className="cpdf__textedit-fmtnote" role="status">{fmtNote}</span>}
          </span>
        )}
      </div>
    </>
  );
}

/** Edit-text overlay (one per page). Lists the page's text runs from the current
 *  document bytes (PDFium), draws a click target over each, and on click opens
 *  the WYSIWYG RunEditor, which commits on Enter / Tab / click-outside. Run
 *  bounds are PDF user space (bottom-left origin), mapped with a y-flip. */
function TextEditLayer({
  documentId,
  pageIndex,
  bytes,
  onCommit,
  onReady,
  editBusy,
}: {
  documentId: string;
  pageIndex: number;
  bytes: Uint8Array;
  onCommit: (pageIndex: number, run: PdfTextRun, spans: EditSpan[], analysis: RunAnalysis | null) => void;
  onReady?: () => void;
  editBusy?: boolean;
}) {
  const { provides: docCap } = useDocumentManagerCapability();
  // Keep previous runs while re-fetching so there's no loading flash on each commit.
  const [runs, setRuns] = useState<PdfTextRun[] | null>(null);
  const [active, setActive] = useState<ActiveRun | null>(null);
  const activeKeyRef = useRef<number | null>(null);
  const size = docCap?.getDocument(documentId)?.pages?.[pageIndex]?.size as { width: number; height: number } | undefined;
  const layerRef = useRef<HTMLDivElement>(null);
  const [pagePxH, setPagePxH] = useState(0);
  const firstRunsDoneRef = useRef(false);
  useEffect(() => {
    const el = layerRef.current;
    if (!el) return;
    const update = () => setPagePxH(el.offsetHeight);
    const ro = new ResizeObserver(update);
    ro.observe(el);
    update();
    return () => ro.disconnect();
  }, [runs === null]);
  const onCommitRef = useRef(onCommit);
  onCommitRef.current = onCommit;
  // Optimistic display: a committed-but-not-yet-repainted edit is drawn in
  // place (same editor, static) the instant the user commits, until the page
  // repaint lands — the old text never flashes back.
  const [pending, setPending] = useState<Record<number, { run: PdfTextRun; spans: EditSpan[]; analysis: RunAnalysis | null }>>({});
  const sawBusyRef = useRef(false);
  useEffect(() => {
    if (editBusy) { sawBusyRef.current = true; return; }
    if (sawBusyRef.current) { sawBusyRef.current = false; setPending({}); }
  }, [editBusy]);

  // Read-back cache (per run, per bytes): erased background, colours, scan style.
  // Keyed by the run OBJECT: a run index survives a commit, its look (text,
  // erased patch) does not — each listing makes new run objects.
  const analysisRef = useRef(new WeakMap<PdfTextRun, Promise<RunAnalysis | null>>());
  const analyze = (r: PdfTextRun): Promise<RunAnalysis | null> => {
    let p = analysisRef.current.get(r);
    if (!p && size) {
      const sz = size;
      p = detailOf(r).then((dr) => import('../textedit-analyze').then(({ analyzeRun }) => analyzeRun(bytes, pageIndex, dr, sz))).catch(() => null);
      analysisRef.current.set(r, p);
    }
    return p ?? Promise.resolve(null);
  };
  // The opened run's text state (Tc / Tw) and decorations — read per run on
  // demand, not for the whole page (dense pages would make listing slow).
  const detailRef = useRef(new WeakMap<PdfTextRun, Promise<PdfTextRun>>());
  const detailOf = (r: PdfTextRun): Promise<PdfTextRun> => {
    if (r.invisible) return Promise.resolve(r);
    let p = detailRef.current.get(r);
    if (!p) {
      p = import('../textedit-pdfium').then(({ readRunDetail }) => readRunDetail(bytes, pageIndex, r)).catch(() => r);
      detailRef.current.set(r, p);
    }
    return p;
  };

  const open = (r: PdfTextRun, point?: { x: number; y: number }) => {
    activeKeyRef.current = r.index;
    setActive({ run: r, analysis: null, point, ready: false });
    let settled = false;
    const show = (a: RunAnalysis | null, run: PdfTextRun = r) => {
      if (settled || activeKeyRef.current !== r.index) return;
      settled = true;
      setActive({ run: a?.run ?? run, analysis: a, point, ready: true });
    };
    void analyze(r).then((a) => show(a));
    // A scanned line needs its read-back (its style IS the pixels); a normal run
    // can open with a plain cover if the read-back is slow.
    if (!r.invisible) window.setTimeout(() => void detailOf(r).then((dr) => show(null, dr)), 1200);
  };
  const close = () => { activeKeyRef.current = null; setActive(null); };

  const commitNow = (run: PdfTextRun, spans: EditSpan[], analysis: RunAnalysis | null) => {
    setPending((cur) => ({ ...cur, [run.index]: { run, spans, analysis } }));
    // Always hand it to the parent: it queues commits FIFO while one is running
    // (a single slot here used to drop the middle one of three quick edits).
    onCommitRef.current(pageIndex, run, spans, analysis);
  };

  useEffect(() => {
    let cancelled = false;
    import('../textedit-pdfium')
      .then(({ listTextRuns }) => listTextRuns(bytes, pageIndex))
      .then((r) => {
        if (!cancelled) {
          // Symbol / icon / emoji runs are left untouched (never rewritten).
          const editable = r.filter((x) => x.editable);
          setRuns(editable);
          if (!firstRunsDoneRef.current) {
            firstRunsDoneRef.current = true;
            onReady?.();
          }
          // The document's own embedded faces, rebuilt as web fonts, so the
          // editor types in the REAL typeface (spans gain a faceId once loaded).
          void (async () => {
            const [{ pageWebFonts }, { registerEmbeddedFace }] = await Promise.all([import('../textedit-pdfium'), import('../textedit-fontface')]);
            const faces = await pageWebFonts(bytes, pageIndex);
            const ids: Record<string, string> = {};
            for (const [key, f] of Object.entries(faces)) {
              const id = await registerEmbeddedFace(f.id, f.bytes, f.weight, f.italic);
              if (id) ids[key] = id;
            }
            if (cancelled || !Object.keys(ids).length) return;
            setRuns(editable.map((x) => ({ ...x, spans: x.spans.map((sp) => (sp.fontKey && ids[sp.fontKey] ? { ...sp, faceId: ids[sp.fontKey] } : sp)) })));
          })().catch(() => { /* the matched face is the fallback */ });
        }
      })
      .catch(() => !cancelled && setRuns([]));
    return () => { cancelled = true; };
  }, [bytes, pageIndex]);

  if (!size) return null;
  if (!runs) {
    return (
      <div ref={layerRef} className="cpdf__textedit" aria-live="polite" aria-label="Analyzing text…">
        <div className="cpdf__textedit-loading">Analyzing text…</div>
      </div>
    );
  }

  const scale = pagePxH && size.height ? pagePxH / size.height : 0;
  const boxStyle = (r: PdfTextRun): React.CSSProperties =>
    r.upright === false && scale > 0
      ? {
          // Rotated / skewed run: its own frame, turned about the pen origin.
          left: r.matrix[4] * scale,
          top: (size.height - r.matrix[5]) * scale,
          width: (r.u1 - r.u0) * scale,
          height: (r.v1 - r.v0) * scale,
          transformOrigin: '0 0',
          transform: `rotate(${-matrixInfo(r.matrix).angle}deg) translate(${r.u0 * scale}px, ${-r.v1 * scale}px)`,
        }
      : {
          left: `${(r.left / size.width) * 100}%`,
          top: `${((size.height - r.top) / size.height) * 100}%`,
          width: `${((r.right - r.left) / size.width) * 100}%`,
          height: `${((r.top - r.bottom) / size.height) * 100}%`,
        };

  // Tab order: top-to-bottom, then left-to-right (reading order).
  const sortedRuns = [...runs].sort((a, b) => {
    const dy = Math.round((b.top - a.top) * 10);
    return dy !== 0 ? dy : a.left - b.left;
  });
  const changed = (r: PdfTextRun, spans: EditSpan[]) => {
    const o = toEditSpans(r.spans);
    return spansText(o) !== spansText(spans) || o.length !== spans.length || o.some((s, i) => !sameStyle(s.style, spans[i].style));
  };

  return (
    <div ref={layerRef} className="cpdf__textedit">
      {scale > 0 && Object.entries(pending)
        .filter(([k]) => Number(k) !== active?.run.index)
        .map(([k, p]) => (
          <RunEditor key={`pending-${k}`} run={p.run} analysis={p.analysis} spans={p.spans} scale={scale} page={size} readOnly />
        ))}
      {runs.map((r) =>
        active?.run.index === r.index ? null : pending[r.index] ? null : (
          <button
            key={r.index}
            type="button"
            className="cpdf__textedit-run"
            style={boxStyle(r)}
            title={r.invisible ? 'Scanned text — editing replaces what you see' : undefined}
            aria-label={`Edit text: ${r.text}`}
            disabled={editBusy}
            onPointerEnter={() => void analyze(r)}
            onClick={(e) => open(r, { x: e.clientX, y: e.clientY })}
          />
        ),
      )}
      {active && scale > 0 && active.ready && (
        <RunEditor
          key={`edit-${active.run.index}`}
          run={active.run}
          analysis={active.analysis}
          scale={scale}
          page={size}
          point={active.point}
          onCommit={(spans) => {
            if (changed(active.run, spans)) commitNow(active.run, spans, active.analysis);
            close();
          }}
          onCancel={close}
          onTab={(spans, back) => {
            if (changed(active.run, spans)) commitNow(active.run, spans, active.analysis);
            const ci = sortedRuns.findIndex((x) => x.index === active.run.index);
            const next = back ? (ci > 0 ? sortedRuns[ci - 1] : null) : (ci < sortedRuns.length - 1 ? sortedRuns[ci + 1] : null);
            if (next) open(next);
            else close();
          }}
          onBlurCommit={(spans, rel) => {
            if (changed(active.run, spans)) commitNow(active.run, spans, active.analysis);
            // Clicking another run: its onClick opens it next — don't flash closed.
            if (!rel?.classList.contains('cpdf__textedit-run')) close();
          }}
        />
      )}
      {active && !active.ready && (
        <div className="cpdf__textedit-reading" style={boxStyle(active.run)} aria-live="polite" aria-label="Reading the text style…" />
      )}
    </div>
  );
}

// Selection chrome in the theme accent (EmbedPDF defaults to #007ACC). Inline
// styles accept CSS variables, so light/dark follow the theme automatically.
const ACCENT = 'var(--color-accent, #7c3aed)';
const SELECTION_OUTLINE = { color: ACCENT, width: 1.5, offset: 2 };
const GROUP_OUTLINE = { color: ACCENT, style: 'dashed' as const, width: 1.5, offset: 3 };
const RESIZE_UI = { size: 10, color: ACCENT };
const ROTATION_UI = { color: 'var(--color-surface, #fff)', connectorColor: ACCENT, iconColor: ACCENT, border: { color: ACCENT, width: 1.5 } };

function ToolBtn({
  icon,
  label,
  title,
  active,
  disabled,
  danger,
  labelled,
  ovf,
  onClick,
}: {
  icon: IconName;
  label: string;
  title?: string;
  active?: boolean;
  disabled?: boolean;
  danger?: boolean;
  /** Overflow key: this tool may collapse into the strip's "More ▾" menu. */
  ovf?: string;
  /** Show the text label. Universal glyphs (shapes, markup) are icon-only with a
   *  tooltip (Acrobat / Docs pattern); actions whose icon isn't self-evident
   *  keep their words. */
  labelled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className="cpdf__tool"
      data-ovf={ovf}
      data-labelled={labelled ? 'true' : undefined}
      data-active={active ? 'true' : undefined}
      data-danger={danger ? 'true' : undefined}
      aria-label={title ?? label}
      aria-pressed={active === undefined ? undefined : !!active}
      title={title ?? label}
      disabled={disabled}
      onClick={onClick}
    >
      <Icon name={icon} filled={!!active} size={18} />
      <span className="cpdf__tool-label">{label}</span>
    </button>
  );
}

/* ── Annotation object bar ───────────────────────────────────────────────────
   EmbedPDF hands us an invisible, pointer-events:none wrapper over the selected
   object (counter-rotated). The bar itself is PORTALED to the editor root and
   placed with the shared floating mechanism (floating.ts): below the object, or
   above when there's no room, always inside the visible page area — never under
   the status bar, never clipped by the page, and clickable. */
function AnnotationObjectBar({
  wrapperProps,
  children,
  className = 'cpdf__objbar',
  label = 'Selected annotation',
  testId = 'objbar',
}: {
  wrapperProps: { style: React.CSSProperties; ref: (el: HTMLDivElement | null) => void };
  children: ReactNode;
  className?: string;
  label?: string;
  testId?: string;
}) {
  const anchorRef = useRef<HTMLDivElement | null>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const [host, setHost] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    setHost((anchorRef.current?.closest('.cpdf') as HTMLElement | null) ?? document.body);
  }, []);
  const boundary = (): Box => {
    const vp = anchorRef.current?.closest('.cpdf__viewport') ?? anchorRef.current?.closest('.cpdf');
    const r = vp?.getBoundingClientRect();
    return r ? { left: r.left, top: r.top, width: r.width, height: r.height } : windowBox();
  };
  useFloating(!!host, barRef, () => anchorRef.current, boundary, { prefer: 'below', align: 'center', gap: 12 });
  return (
    <div
      ref={(el) => {
        anchorRef.current = el;
        wrapperProps.ref(el);
      }}
      style={{ ...wrapperProps.style, zIndex: 50 }}
    >
      {host &&
        createPortal(
          <div
            ref={barRef}
            className={className}
            role="toolbar"
            aria-label={label}
            data-testid={testId}
            // Clicks on the bar must not reach the page (which would deselect).
            onMouseDown={(e) => e.stopPropagation()}
            onPointerDown={(e) => e.stopPropagation()}
          >
            {children}
          </div>,
          host,
        )}
    </div>
  );
}

/* ── Menu entries (flyouts, rail menus, palette) ─────────────────────────── */
export type MenuEntry =
  | { kind: 'item'; id: string; label: string; icon?: IconName; swatch?: string; keys?: string; checked?: boolean; disabled?: boolean; onSelect: () => void }
  | { kind: 'sep'; id: string }
  | { kind: 'heading'; id: string; label: string };


function MenuEntries({ entries, onPicked }: { entries: MenuEntry[]; onPicked: () => void }) {
  return (
    <>
      {entries.map((en) =>
        en.kind === 'sep' ? (
          <div key={en.id} className="cpdf__menu-sep" role="separator" />
        ) : en.kind === 'heading' ? (
          <div key={en.id} className="cpdf__menu-heading">{en.label}</div>
        ) : (
          <button
            key={en.id}
            type="button"
            role={en.checked === undefined ? 'menuitem' : 'menuitemradio'}
            aria-checked={en.checked === undefined ? undefined : en.checked}
            className="cpdf__menu-item"
            disabled={en.disabled}
            onClick={() => { onPicked(); en.onSelect(); }}
          >
            <span className="cpdf__menu-icon">{en.swatch ? <span className="cpdf__menu-swatch" style={{ background: en.swatch }} /> : en.icon && <Icon name={en.icon} size={16} />}{en.checked && !en.icon && !en.swatch && <Icon name="check" size={16} />}</span>
            <span className="cpdf__menu-label">{en.label}</span>
            {en.keys && <kbd className="cpdf__menu-keys">{keyLabel(en.keys)}</kbd>}
          </button>
        ),
      )}
    </>
  );
}

/* ── Pop-up menu button (quick-tool flyouts, rail view options, ⋯ More) ─────
   One button + a fixed-position menu placed from the button's rect: to the
   RIGHT of a quick tool (Acrobat flyout), to the LEFT of the right rail, or
   below a top-bar button — always kept inside the viewport. */
function PopMenu({
  label,
  icon,
  entries,
  placement = 'below',
  className = 'cpdf-iconbtn',
  disabled,
  title,
  showLabel,
}: {
  label: string;
  icon?: IconName;
  entries: MenuEntry[];
  placement?: 'below' | 'right' | 'left' | 'above';
  className?: string;
  disabled?: boolean;
  title?: string;
  showLabel?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  useLayoutEffect(() => {
    if (!open) { setPos(null); return; }
    const r = btnRef.current?.getBoundingClientRect();
    const m = menuRef.current?.getBoundingClientRect();
    if (!r || !m) return;
    const W = window.innerWidth;
    const H = window.innerHeight;
    let left: number;
    let top: number;
    if (placement === 'right') { left = r.right + 6; top = r.top; }
    else if (placement === 'above') { left = r.right - m.width; top = r.top - m.height - 6; }
    else if (placement === 'left') { left = r.left - m.width - 6; top = r.bottom - m.height; }
    else { left = r.right - m.width; top = r.bottom + 4; }
    if (left + m.width > W - 8) left = placement === 'right' ? r.left - m.width - 6 : W - 8 - m.width;
    left = Math.max(8, left);
    top = Math.max(8, Math.min(top, H - 8 - m.height));
    setPos({ top, left });
  }, [open, placement]);
  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => { const t = e.target as Node; if (!wrapRef.current?.contains(t) && !menuRef.current?.contains(t)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { setOpen(false); btnRef.current?.focus(); } };
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDoc); document.removeEventListener('keydown', onKey); };
  }, [open]);
  useEffect(() => {
    if (open && pos) menuRef.current?.querySelector<HTMLElement>('[role^="menuitem"]:not([disabled])')?.focus();
  }, [open, pos]);
  const onMenuKey = (e: React.KeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    e.stopPropagation();
    const items = Array.from(menuRef.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]:not([disabled])') ?? []);
    const i = items.indexOf(document.activeElement as HTMLElement);
    items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
  };
  return (
    <div className="cpdf__pop" ref={wrapRef}>
      <button
        ref={btnRef}
        type="button"
        className={className}
        aria-label={label}
        title={title ?? label}
        aria-haspopup="menu"
        aria-expanded={open}
        data-active={open ? 'true' : undefined}
        disabled={disabled}
        onClick={() => setOpen((v) => !v)}
      >
        {icon && <Icon name={icon} size={20} />}
        {showLabel && <span>{label}</span>}
      </button>
      {open && createPortal(
        <div
          ref={menuRef}
          className="cpdf__menu cpdf__popmenu"
          role="menu"
          aria-label={label}
          onKeyDown={onMenuKey}
          style={{ top: pos?.top ?? -9999, left: pos?.left ?? -9999, visibility: pos ? 'visible' : 'hidden' }}
        >
          <MenuEntries
            entries={entries}
            onPicked={() => { setOpen(false); btnRef.current?.focus(); setFocusReturn(btnRef.current); }}
          />
        </div>,
        document.body,
      )}
    </div>
  );
}

/* ── Mode: a VISIBLE segmented control (View / Suggest / Edit) ───────────────
   One labelled control in the header (not a hidden menu). The canvas edge also
   tints by mode — two indicators, per NN/g's guidance on modes. */
const MODE_META: Record<Mode, { label: string; hint: string; icon: IconName }> = {
  view: { label: 'View', hint: 'Read, search and copy only', icon: 'eye' },
  suggest: { label: 'Suggest', hint: 'Edits become proposals to accept or reject', icon: 'suggest' },
  edit: { label: 'Edit', hint: 'Change the document directly', icon: 'pencil' },
};
const MODE_ORDER: Mode[] = ['view', 'suggest', 'edit'];
const SOLO_REASONS: Partial<Record<Mode, string>> = {
  suggest: 'proposals need a reviewer. Share the document for co-editing to suggest changes',
};
function ModeSwitch({ mode, modes, onModeChange, reasons = {} }: { mode: Mode; modes: readonly Mode[]; onModeChange?: (m: Mode) => void; reasons?: Partial<Record<Mode, string>> }) {
  // WAI-ARIA radio group: ONE Tab stop (the checked radio); arrows move AND
  // select, skipping modes the role doesn't allow; Home/End jump to the ends.
  const groupRef = useRef<HTMLDivElement>(null);
  const allowed = MODE_ORDER.filter((m) => modes.includes(m) && !!onModeChange);
  const onKey = (e: React.KeyboardEvent) => {
    if (!allowed.length) return;
    const i = Math.max(0, allowed.indexOf(mode));
    const to =
      e.key === 'ArrowRight' || e.key === 'ArrowDown' ? (i + 1) % allowed.length
        : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? (i - 1 + allowed.length) % allowed.length
          : e.key === 'Home' ? 0 : e.key === 'End' ? allowed.length - 1 : -1;
    if (to < 0) return;
    e.preventDefault();
    e.stopPropagation();
    const next = allowed[to];
    onModeChange?.(next);
    groupRef.current?.querySelector<HTMLElement>(`[data-mode="${next}"]`)?.focus();
  };
  // The checked radio is the tab stop (or the first allowed one).
  const tabStop = allowed.includes(mode) ? mode : allowed[0];
  return (
    <div className="cpdf__modeswitch" role="radiogroup" aria-label="Mode" ref={groupRef} onKeyDown={onKey}>
      {MODE_ORDER.map((m) => {
        const ok = allowed.includes(m);
        return (
          <button
            key={m}
            type="button"
            role="radio"
            data-mode={m}
            aria-checked={mode === m}
            aria-label={`${MODE_META[m].label} mode`}
            title={ok ? `${MODE_META[m].label} — ${MODE_META[m].hint}` : `${MODE_META[m].label} — ${reasons[m] ?? 'not permitted by your access'}`}
            className="cpdf__modeswitch-btn"
            tabIndex={m === tabStop ? 0 : -1}
            disabled={!ok}
            onClick={() => onModeChange?.(m)}
          >
            <Icon name={MODE_META[m].icon} size={16} />
            <span>{MODE_META[m].label}</span>
          </button>
        );
      })}
    </div>
  );
}

/* ── Command palette (⌘K): every command, searchable — the long tail ───────── */
type Command = Omit<EditorCommand, 'icon'> & { icon?: IconName };
function CommandPalette({ commands, onClose, onFindText }: { commands: Command[]; onClose: () => void; onFindText?: (q: string) => void }) {
  const [q, setQ] = useState('');
  const [sel, setSel] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  useModalDialog(dialogRef, { onClose, initialFocus: inputRef });
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  // Disabled commands stay listed (greyed) so they can be FOUND — e.g. "Apply
  // redactions" before anything is marked — but never run.
  const matches = commands.filter((c) => words.every((w) => `${c.label} ${c.group}`.toLowerCase().includes(w)));
  // "Find text or tools": a typed query can always be searched for IN the
  // document too (Acrobat) — last, so a tool match stays the Enter default.
  const query = q.trim();
  const list: Command[] = query && onFindText
    ? [...matches, { id: 'find-text-in-document', label: `Search document for “${query}”`, group: 'Find text', icon: 'search', run: () => onFindText(query) }]
    : matches;
  useEffect(() => setSel(0), [q]);
  // Whatever had focus before ⌘K: a dialog the command opens returns focus there.
  const [opener] = useState(() => (typeof document !== 'undefined' ? (document.activeElement as HTMLElement | null) : null));
  const run = (c?: Command) => {
    if (!c || c.disabled) return;
    onClose();
    setTimeout(() => {
      setFocusReturn(opener && opener !== document.body ? opener : null);
      c.run();
    }, 0);
  };
  let lastGroup = '';
  return (
    <div className="cpdf__palette-scrim" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={dialogRef} className="cpdf__palette" role="dialog" aria-modal="true" aria-label="Find text or tools">
        <div className="cpdf__palette-input">
          <Icon name="search" size={20} />
          <input
            ref={inputRef}
            value={q}
            placeholder="Find text or tools…"
            aria-label="Find text or tools"
            role="combobox"
            aria-expanded="true"
            aria-controls="cpdf-palette-list"
            aria-activedescendant={list[sel] ? `cpdf-cmd-${list[sel].id}` : undefined}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') { e.preventDefault(); setSel((s) => Math.min(list.length - 1, s + 1)); }
              else if (e.key === 'ArrowUp') { e.preventDefault(); setSel((s) => Math.max(0, s - 1)); }
              else if (e.key === 'Enter') { e.preventDefault(); run(list[sel]); }
            }}
          />
          <kbd className="cpdf__menu-keys">Esc</kbd>
        </div>
        <div id="cpdf-palette-list" className="cpdf__palette-list" role="listbox" aria-label="Commands">
          {list.length === 0 && <div className="cpdf__palette-empty">No matching commands</div>}
          {list.map((c, i) => {
            const head = c.group !== lastGroup ? c.group : null;
            lastGroup = c.group;
            return (
              <Fragment key={c.id}>
                {head && <div className="cpdf__menu-heading">{head}</div>}
                <div
                  id={`cpdf-cmd-${c.id}`}
                  role="option"
                  aria-selected={i === sel}
                  aria-disabled={c.disabled || undefined}
                  className="cpdf__palette-item"
                  onMouseMove={() => setSel(i)}
                  onClick={() => run(c)}
                >
                  <span className="cpdf__menu-icon">{c.icon && <Icon name={c.icon} size={16} />}</span>
                  <span className="cpdf__menu-label">{c.label}</span>
                  {c.checked && <span className="cpdf__palette-on" aria-label="(on)"><Icon name="check" size={16} /></span>}
                  {c.keys && <kbd className="cpdf__menu-keys">{keyLabel(c.keys)}</kbd>}
                </div>
              </Fragment>
            );
          })}
        </div>
      </div>
    </div>
  );
}


type RightPanel = 'props' | 'comments' | 'ai' | null;


/* ═══ Acrobat-style workspace ═══════════════════════════════════════════════
   Mirrors the current Acrobat web/desktop editor (HelpX "Workspace basics" +
   the live acrobat.adobe.com editor):
     · ONE top bar — tool-set tabs (All tools · Edit · Comment · Sign) on the
       left, the document name in the middle, find/mode/share/download right;
     · a left "All tools" panel that swaps to a tool's contextual panel
       (‹ back · title · ×, sectioned tool list + options);
     · a floating vertical quick-action toolbar beside the page (Select,
       Comment, Highlight▸, Draw▸, Text, Sign▸, ⋯);
     · a right rail of panel icons with page navigation + zoom docked at its
       bottom; the chosen panel docks to the rail's left. */

type ToolItem = {
  id: string;
  label: string;
  icon: IconName;
  keys?: string;
  title?: string;
  active?: boolean;
  disabled?: boolean;
  onSelect: () => void;
};
/** `grid` lays the rows out two-up (compact); `more` folds the section behind a
 *  "More …" disclosure so the panel's main actions stay above the fold. */
type ToolSection = { heading?: string; items: ToolItem[]; grid?: boolean; more?: boolean };
type ToolCategory = {
  id: string;
  label: string;
  icon: IconName;
  /** Category colour token (icon tint in the All tools list). */
  hue: string;
  sections: ToolSection[];
  /** Runs when the category is picked (e.g. Organize opens the page grid). */
  onOpen?: () => void;
  /** Picking runs `onOpen` only — no contextual panel (Ask AI). */
  direct?: boolean;
  extra?: ReactNode;
  /** Steps / next action / first-use hint, pinned above the sections. */
  guide?: ReactNode;
  /** Primary + secondary actions, in a footer that never scrolls away. */
  actions?: ReactNode;
};
/** Panels whose tools are used ON the page: on a phone their sheet "peeks"
 *  (shorter, no scrim) so the page stays reachable above it. */
const PAGE_TOOL_PANELS = new Set(['edit', 'comment', 'sign', 'forms', 'redact']);
/** The top-bar tabs (Acrobat: All tools · Edit · Convert · E-Sign). */
const TOOL_TABS: { id: string; label: string }[] = [
  { id: 'all', label: 'All tools' },
  { id: 'edit', label: 'Edit' },
  { id: 'comment', label: 'Comment' },
  { id: 'sign', label: 'Sign' },
];

function TopBar({
  headerStart,
  headerTitle,
  headerEnd,
  toolsPanel,
  onTab,
  presence,
  modeSwitch,
  onOpenPalette,
  aiButton,
}: {
  headerStart?: ReactNode;
  headerTitle?: ReactNode;
  headerEnd?: ReactNode;
  toolsPanel: string | null;
  onTab: (id: string) => void;
  presence?: ReactNode;
  modeSwitch: ReactNode;
  onOpenPalette: () => void;
  aiButton?: ReactNode;
}) {
  return (
    <header className="cpdf__head">
      <div className="cpdf__head-start">{headerStart}</div>
      <nav className="cpdf__tabs" aria-label="Tool sets">
        {TOOL_TABS.map((t) => {
          const on = t.id === 'all' ? toolsPanel === 'all' : toolsPanel === t.id;
          return (
            <button
              key={t.id}
              type="button"
              className="cpdf__tab"
              data-tab={t.id}
              aria-pressed={on}
              aria-controls="cpdf-tools-panel"
              onClick={() => onTab(t.id)}
            >
              {t.label}
            </button>
          );
        })}
      </nav>
      <div className="cpdf__head-title">{headerTitle}</div>
      <div className="cpdf__head-end">
        {presence}
        <button type="button" className="cpdf__findtools" aria-label="Find text or tools (⌘K)" title="Find text or tools (⌘K)" onClick={onOpenPalette}>
          <span className="cpdf__findtools-label">Find text or tools</span>
          <Icon name="search" size={20} />
        </button>
        {modeSwitch}
        {aiButton}
        {headerEnd}
      </div>
    </header>
  );
}

/* ── Quick-action toolbar: floating, vertical, beside the page ─────────────── */
type QuickTool = {
  id: string;
  label: string;
  title: string;
  icon: IconName;
  active?: boolean;
  disabled?: boolean;
  onMain: () => void;
  /** Sub-tools flyout (Acrobat's corner triangle). */
  flyout?: { label: string; entries: MenuEntry[] };
};
function QuickTools({ tools, after, phone, phoneMore }: { tools: QuickTool[]; after?: QuickTool[]; phone?: boolean; phoneMore?: MenuEntry[] }) {
  const barRef = useRef<HTMLDivElement>(null);
  const rovingRef = useRef(0);
  const items = () => Array.from(barRef.current?.querySelectorAll<HTMLButtonElement>('.cpdf__qt-main:not([disabled])') ?? []);
  useEffect(() => {
    const list = items();
    if (!list.length) return;
    rovingRef.current = Math.min(rovingRef.current, list.length - 1);
    list.forEach((b, i) => { b.tabIndex = i === rovingRef.current ? 0 : -1; });
    // Flyout triggers are reached with → (or Alt+↓) from their tool — not extra
    // Tab stops (UXD-26).
    barRef.current?.querySelectorAll<HTMLElement>('.cpdf__qt-chev').forEach((c) => { c.tabIndex = -1; });
  });
  // Vertical bar: ↑/↓ between tools, → to a tool's flyout. Phone bar: ←/→.
  const next = phone ? 'ArrowRight' : 'ArrowDown';
  const prev = phone ? 'ArrowLeft' : 'ArrowUp';
  const onKey = (e: React.KeyboardEvent) => {
    if ((e.target as HTMLElement).closest('[role="menu"]')) return;
    const list = items();
    const i = list.indexOf(document.activeElement as HTMLButtonElement);
    if (i < 0) {
      // On a flyout trigger: ← goes back to its tool.
      if (!phone && e.key === 'ArrowLeft') (e.target as HTMLElement).closest('.cpdf__qt')?.querySelector<HTMLElement>('.cpdf__qt-main')?.focus();
      return;
    }
    if (!phone && (e.key === 'ArrowRight' || (e.altKey && e.key === 'ArrowDown'))) {
      const chev = list[i].closest('.cpdf__qt')?.querySelector<HTMLElement>('.cpdf__qt-chev');
      if (chev) { e.preventDefault(); chev.focus(); if (e.altKey) chev.click(); }
      return;
    }
    const to = e.key === next ? (i + 1) % list.length : e.key === prev ? (i - 1 + list.length) % list.length : e.key === 'Home' ? 0 : e.key === 'End' ? list.length - 1 : -1;
    if (to < 0) return;
    e.preventDefault();
    rovingRef.current = to;
    list[to].focus();
  };
  const render = (t: QuickTool) => {
    // Phone: ⋯ opens one menu with every sub-tool, all panels and All tools
    // (no tiny corner triangles on touch).
    if (phone && t.id === 'more' && phoneMore) {
      return (
        <div className="cpdf__qt" key={t.id}>
          <PopMenu label="More tools and panels" icon="more" entries={phoneMore} placement="above" className="cpdf__qt-main" />
        </div>
      );
    }
    return (
      <div className="cpdf__qt" key={t.id} data-active={t.active ? 'true' : undefined}>
        <button
          type="button"
          className="cpdf__qt-main"
          aria-label={t.title}
          title={t.title}
          aria-pressed={t.active === undefined ? undefined : !!t.active}
          data-active={t.active ? 'true' : undefined}
          disabled={t.disabled}
          onClick={t.onMain}
          onFocus={() => { const i = items().indexOf(document.activeElement as HTMLButtonElement); if (i >= 0) rovingRef.current = i; }}
        >
          <Icon name={t.icon} size={phone ? 24 : 20} />
        </button>
        {t.flyout && !phone && (
          <PopMenu
            label={`${t.flyout.label} options`}
            entries={t.flyout.entries}
            placement="right"
            className="cpdf__qt-chev"
            disabled={t.disabled}
          />
        )}
      </div>
    );
  };
  return (
    <div
      className={phone ? 'cpdf__qtools cpdf__qtools--phone' : 'cpdf__qtools'}
      role="toolbar"
      aria-orientation={phone ? 'horizontal' : 'vertical'}
      aria-label="Quick tools"
      ref={barRef}
      onKeyDown={onKey}
    >
      {tools.map(render)}
      {after && after.length > 0 && <span className="cpdf__qt-sep" aria-hidden="true" />}
      {after?.map(render)}
    </div>
  );
}

/* ── Phone: bottom sheet chrome (drag handle → close) ───────────────────────── */
function SheetHandle({ onClose }: { onClose: () => void }) {
  const start = useRef<number | null>(null);
  return (
    <div
      className="cpdf__sheet-handle"
      aria-hidden="true"
      onPointerDown={(e) => { start.current = e.clientY; (e.target as HTMLElement).setPointerCapture?.(e.pointerId); }}
      onPointerUp={(e) => { if (start.current != null && e.clientY - start.current > 60) onClose(); start.current = null; }}
      onPointerCancel={() => { start.current = null; }}
    >
      <span />
    </div>
  );
}

/** True when the editor itself (not the window) is phone-narrow (≤ 40rem). */
function usePhone(ref: React.RefObject<HTMLElement>): boolean {
  const limit = () => 40 * (parseFloat(getComputedStyle(document.documentElement).fontSize) || 16);
  const [phone, setPhone] = useState(() => typeof window !== 'undefined' && window.innerWidth <= limit());
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(([e]) => setPhone(e.contentRect.width <= limit()));
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return phone;
}

/** Phone page indicator: a small "1 / 3" pill above the bottom toolbar. */
function PagePill({ documentId }: { documentId: string }) {
  const scroll = useScrollState(documentId);
  const page = scroll?.currentPage ?? 1;
  const total = scroll?.totalPages ?? 0;
  if (!total) return null;
  return <div className="cpdf__pagepill" aria-label={`Page ${page} of ${total}`}>{page} / {total}</div>;
}

/** Ctrl/⌘ + wheel zoom, tamed: EmbedPDF scales by `1 - deltaY × 0.01` per
 *  event, so one mouse-wheel notch (deltaY ≈ 100) doubles — or collapses to the
 *  minimum. Trackpad pinches send small deltas and are fine. In the capture
 *  phase (before the gesture listener on the viewport) a large delta is
 *  swallowed and re-sent clamped to ±10 (≈ 10 % per notch). */
const tamedWheel = new WeakSet<Event>();
function useTamedCtrlWheel(ref: React.RefObject<HTMLElement | null>) {
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey) || tamedWheel.has(e)) return;
      const target = e.target as Element | null;
      if (!target?.closest?.('.cpdf__viewport')) return;
      const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaMode === 2 ? e.deltaY * 400 : e.deltaY;
      if (Math.abs(dy) <= 10 && e.deltaMode === 0) return;
      e.preventDefault();
      e.stopPropagation();
      const clamped = Math.sign(dy) * Math.min(10, Math.abs(dy));
      const ev = new WheelEvent('wheel', {
        deltaY: clamped, deltaMode: 0, ctrlKey: e.ctrlKey, metaKey: e.metaKey,
        clientX: e.clientX, clientY: e.clientY, screenX: e.screenX, screenY: e.screenY,
        bubbles: true, cancelable: true,
      });
      tamedWheel.add(ev);
      target.dispatchEvent(ev);
    };
    el.addEventListener('wheel', onWheel, { capture: true, passive: false });
    return () => el.removeEventListener('wheel', onWheel, { capture: true });
  }, [ref]);
}

/** Phone: a visible zoom control (pinch also works) — − · % · +. Tapping the
 *  percentage goes back to fit width. */
function PhoneZoom({ documentId }: { documentId: string }) {
  const { state: zoom, provides: zoomApi } = useZoom(documentId);
  const pct = Math.round((zoom?.currentZoomLevel ?? 1) * 100);
  const fitW = zoom?.zoomLevel === ZoomMode.FitWidth;
  return (
    <div className="cpdf__phonezoom" role="group" aria-label="Zoom" data-testid="phone-zoom">
      <button type="button" className="cpdf__phonezoom-btn" aria-label="Zoom out" onClick={() => zoomApi?.zoomOut()}>
        <Icon name="zoom-out" size={18} />
      </button>
      <button
        type="button"
        className="cpdf__phonezoom-pct"
        aria-label={fitW ? `Zoom level ${pct}%, fit to width` : `Zoom level ${pct}%. Tap to fit the page width`}
        onClick={() => zoomApi?.requestZoom(ZoomMode.FitWidth)}
      >
        {pct}%
      </button>
      <button type="button" className="cpdf__phonezoom-btn" aria-label="Zoom in" onClick={() => zoomApi?.zoomIn()}>
        <Icon name="zoom-in" size={18} />
      </button>
    </div>
  );
}

/* ── Left panel: All tools ⇄ a tool's contextual panel ──────────────────────── */
function AllToolsPanel({
  categories,
  current,
  onPick,
  onClose,
  footer,
  phone,
  peek,
}: {
  categories: ToolCategory[];
  current: string;
  onPick: (id: string) => void;
  onClose: () => void;
  footer?: ReactNode;
  phone?: boolean;
  /** Phone: a shorter sheet with no scrim, so the page above stays tappable
   *  (for tools you use ON the page — place a field, mark, draw, edit). */
  peek?: boolean;
}) {
  const cat = current === 'all' ? null : categories.find((c) => c.id === current) ?? null;
  const bodyRef = useRef<HTMLDivElement>(null);
  // Moving between the list and a tool panel keeps keyboard users in place.
  const lastCat = useRef(current);
  useEffect(() => {
    const prev = lastCat.current;
    if (prev === current) return;
    lastCat.current = current;
    const panel = bodyRef.current?.parentElement;
    if (!panel || !(document.activeElement && panel.contains(document.activeElement)) && document.activeElement !== document.body) return;
    const target = current === 'all'
      ? panel.querySelector<HTMLElement>(`[data-cat="${prev}"]`)
      : panel.querySelector<HTMLElement>('.cpdf__tp-back');
    target?.focus();
  }, [current]);
  return (
    <aside className="cpdf__toolpanel" id="cpdf-tools-panel" aria-label={cat ? `${cat.label} tools` : 'All tools'} data-cat={cat?.id ?? 'all'} data-peek={phone && peek ? 'true' : undefined}>
      {phone && <SheetHandle onClose={onClose} />}
      <div className="cpdf__tp-head">
        {cat && (
          <button type="button" className="cpdf-iconbtn cpdf__tp-back" aria-label="Back to all tools" title="Back to all tools" onClick={() => onPick('all')}>
            <Icon name="chevron-left" size={20} />
          </button>
        )}
        <h2 className="cpdf__tp-title">{cat ? cat.label : 'All tools'}</h2>
        <IconButton icon="close" label="Close tools panel" onClick={onClose} />
      </div>
      <div className="cpdf__tp-body" ref={bodyRef}>
        {!cat && (
          <ul className="cpdf__tp-list" role="list">
            {categories.map((c) => (
              <li key={c.id}>
                <button
                  type="button"
                  className="cpdf__tp-row cpdf__tp-cat"
                  data-cat={c.id}
                  style={{ ['--hue' as string]: c.hue }}
                  onClick={() => onPick(c.id)}
                >
                  <span className="cpdf__tp-icon"><Icon name={c.icon} size={20} /></span>
                  <span className="cpdf__tp-label">{c.label}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
        {cat?.guide}
        {cat &&
          cat.sections.map((s, si) => {
            if (s.items.length === 0) return null;
            const list = (
                <ul className={`cpdf__tp-list${s.grid ? ' cpdf__tp-list--grid' : ''}`} role="list">
                  {s.items.map((it) => (
                    <li key={it.id}>
                      <button
                        type="button"
                        className="cpdf__tp-row"
                        data-active={it.active ? 'true' : undefined}
                        aria-pressed={it.active === undefined ? undefined : !!it.active}
                        title={it.title}
                        disabled={it.disabled}
                        onClick={it.onSelect}
                      >
                        <span className="cpdf__tp-icon"><Icon name={it.icon} size={20} /></span>
                        <span className="cpdf__tp-label">{it.label}</span>
                        {it.keys && <kbd className="cpdf__menu-keys">{keyLabel(it.keys)}</kbd>}
                      </button>
                    </li>
                  ))}
                </ul>
            );
            return s.more ? (
              <details key={si} className="cpdf__tp-section cpdf__tp-more">
                <summary>{s.heading ?? 'More options'}</summary>
                {list}
              </details>
            ) : (
              <section key={si} className="cpdf__tp-section" aria-label={s.heading}>
                {s.heading && <h3 className="cpdf__tp-heading">{s.heading}</h3>}
                {list}
              </section>
            );
          })}
        {cat?.extra}
      </div>
      {cat?.actions && <div className="cpdf__tp-foot cpdf__tp-foot--actions" data-testid="tp-actions">{cat.actions}</div>}
      {!cat && footer}
    </aside>
  );
}

/* ── Right rail: panel icons on top, page navigation + zoom at the bottom ──── */
type RailItem = { id: string; label: string; icon: IconName; active: boolean; onClick: () => void; testId?: string };
function RightRail({ items, documentId, redacting, viewEntries }: { items: RailItem[]; documentId: string; redacting?: boolean; viewEntries: MenuEntry[] }) {
  const { state: zoom, provides: zoomApi } = useZoom(documentId);
  const { provides: scrollApi } = useScroll(documentId);
  const scroll = useScrollState(documentId);
  const { provides: rotateApi } = useRotate(documentId);
  const [pageDraft, setPageDraft] = useState<string | null>(null);
  const page = scroll?.currentPage ?? 1;
  const total = scroll?.totalPages ?? 0;
  const pct = Math.round((zoom?.currentZoomLevel ?? 1) * 100);
  const fitW = zoom?.zoomLevel === ZoomMode.FitWidth;
  const nav = (fn: () => void) => () => { document.dispatchEvent(new Event('cpdf:navigate')); fn(); };
  return (
    <nav className="cpdf__rrail" aria-label="Panels and page navigation">
      <div className="cpdf__rrail-top" role="group" aria-label="Panels">
        {items.map((it) => (
          <button
            key={it.id}
            type="button"
            className="cpdf-iconbtn"
            aria-label={it.label}
            title={it.label}
            aria-pressed={it.active}
            data-active={it.active ? 'true' : undefined}
            data-testid={it.testId}
            onClick={it.onClick}
          >
            <Icon name={it.icon} size={20} />
          </button>
        ))}
      </div>
      <div className="cpdf__rrail-nav" role="group" aria-label="Page navigation and zoom">
        <input
          className="cpdf__pageinput"
          aria-label="Page number"
          inputMode="numeric"
          value={pageDraft ?? String(page)}
          onChange={(e) => setPageDraft(e.target.value.replace(/[^0-9]/g, ''))}
          onKeyDown={(e) => {
            if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
            else if (e.key === 'Escape') { setPageDraft(null); (e.target as HTMLInputElement).blur(); }
          }}
          onBlur={() => {
            if (pageDraft != null && pageDraft !== '') {
              const n = parseInt(pageDraft, 10);
              if (scrollApi && !Number.isNaN(n)) {
                document.dispatchEvent(new Event('cpdf:navigate'));
                scrollApi.scrollToPage({ pageNumber: Math.min(Math.max(1, n), total || 1) });
              }
            }
            setPageDraft(null);
          }}
          onFocus={(e) => e.currentTarget.select()}
        />
        <span className="cpdf__pagetotal" aria-label={`of ${total} pages`}>{total}</span>
        <IconButton icon="chevron-up" label="Previous page" disabled={page <= 1} onClick={nav(() => scrollApi?.scrollToPreviousPage())} />
        <IconButton icon="chevron-down" label="Next page" disabled={total > 0 && page >= total} onClick={nav(() => scrollApi?.scrollToNextPage())} />
        <span className="cpdf__rrail-sep" aria-hidden="true" />
        <IconButton icon="rotate" label={redacting ? 'Rotate (disabled while redacting)' : 'Rotate'} disabled={redacting} onClick={() => rotateApi?.rotateForward()} />
        <IconButton icon={fitW ? 'fit-page' : 'fit-width'} label="Fit width" active={fitW} onClick={() => zoomApi?.requestZoom(fitW ? ZoomMode.FitPage : ZoomMode.FitWidth)} />
        <PopMenu label="Page display" icon="spread" entries={viewEntries} placement="left" />
        <span className="cpdf__rrail-sep" aria-hidden="true" />
        <IconButton icon="zoom-in" label="Zoom in" onClick={() => zoomApi?.zoomIn()} />
        <ZoomMenu pct={pct} zoomApi={zoomApi} />
        <IconButton icon="zoom-out" label="Zoom out" onClick={() => zoomApi?.zoomOut()} />
      </div>
    </nav>
  );
}

/* ── Quick style (native-parity) ─────────────────────────────────────────────
   ONE compact style control for the two places a style is picked mid-flow:
   the floating tool-options card under an active draw/text/markup tool (sets
   the tool's defaults — the pdf.js pattern) and the object bar of a selected
   annotation (patches the selection). Colour swatches + the one size that
   matters for the type (stroke thickness or font size). The full set (custom
   colour, opacity, font family…) stays in the Properties panel. */
const HIGHLIGHT_COLORS: { c: string; name: string }[] = [
  { c: '#ffd400', name: 'yellow' },
  { c: '#3ddc84', name: 'green' },
  { c: '#4fc3f7', name: 'blue' },
  { c: '#ff8ac6', name: 'pink' },
  { c: '#ff6b6b', name: 'red' },
];

/** Count of history changes per history capability — lets a toast's "Undo"
 *  know whether anything happened since the step it names. */
type HistoryLike = { undo: () => void; onHistoryChange: (cb: () => void) => unknown };
const historyGens = new WeakMap<object, { n: number }>();
function historyGen(h: HistoryLike): { n: number } {
  let g = historyGens.get(h);
  if (!g) {
    const gen = { n: 0 };
    h.onHistoryChange(() => { gen.n += 1; });
    historyGens.set(h, gen);
    g = gen;
  }
  return g;
}

/** Delete annotations and offer a one-click Undo (Firefox's undo bar / Docs'
 *  "Undo" toast) — every user-initiated delete path goes through here. The
 *  toast's Undo reverts exactly THIS delete (every history step it made) and is
 *  disabled as soon as anything else changes the history — it never undoes an
 *  unrelated later step (audit BUG-8). */
function deleteWithUndo(
  api: { deleteAnnotations: (l: { pageIndex: number; id: string }[]) => void } | null | undefined,
  list: { pageIndex: number; id: string }[],
  history: HistoryLike | null | undefined,
) {
  if (!api || !list.length) return;
  const gen = history ? historyGen(history) : null;
  const before = gen?.n ?? 0;
  api.deleteAnnotations(list);
  const after = gen?.n ?? 0;
  const steps = after - before;
  notify(list.length === 1 ? 'Annotation deleted' : `${list.length} annotations deleted`, {
    kind: 'info',
    testId: 'undo-delete-toast',
    ...(history && gen && steps > 0
      ? {
          action: {
            label: 'Undo',
            valid: () => gen.n === after,
            invalidReason: keyLabel('Other changes were made since — use Undo (⌘Z) to step back'),
            onClick: () => { for (let i = 0; i < steps; i++) history.undo(); },
          },
        }
      : {}),
  });
}

function QuickStyle({ documentId, toolId }: { documentId: string; toolId?: string | null }) {
  const { provides: cap } = useAnnotationCapability();
  const { provides: scope } = useAnnotation(documentId);
  const [, setTick] = useState(0);
  const selected = toolId ? [] : scope?.getSelectedAnnotations() ?? [];
  const kind = toolId ?? (selected[0] ? scope?.findToolForAnnotation(selected[0].object)?.id : undefined) ?? '';
  const obj = selected[0]?.object as { color?: string; strokeColor?: string; fontColor?: string; strokeWidth?: number; fontSize?: number } | undefined;
  const defs = toolId ? (cap?.getTool(toolId)?.defaults as Record<string, unknown> | undefined) : undefined;
  const color = norm(obj?.fontColor ?? obj?.strokeColor ?? obj?.color ?? (defs?.fontColor as string) ?? (defs?.strokeColor as string) ?? (defs?.color as string));
  const width = obj?.strokeWidth ?? (defs?.strokeWidth as number) ?? 2;
  const size = obj?.fontSize ?? (defs?.fontSize as number) ?? 16;
  const apply = (patch: Record<string, unknown>) => {
    if (toolId) {
      cap?.setToolDefaults(toolId, patch);
      setTick((t) => t + 1);
    } else if (scope && selected.length) {
      scope.updateAnnotations(selected.map((a) => ({ pageIndex: a.object.pageIndex, id: a.object.id, patch })));
      setTick((t) => t + 1);
    }
  };
  const colors = kind === 'highlight' ? HIGHLIGHT_COLORS.map((h) => h.c) : PALETTE;
  return (
    <>
      {colors.map((c) => (
        <button
          key={c}
          type="button"
          className="cpdf__objbar-swatch"
          style={{ background: c }}
          data-active={norm(c) === color ? 'true' : undefined}
          aria-label={colorName(c)}
          aria-pressed={norm(c) === color}
          title="Colour"
          onClick={() => apply(patchFor(kind, c))}
        />
      ))}
      {STROKE_TOOLS.has(kind) && (
        <>
          <span className="cpdf__tools-sep" aria-hidden="true" />
          {STROKE_WIDTHS.map((w) => (
            <button
              key={w}
              type="button"
              className="cpdf__wbtn cpdf__wbtn--quick"
              data-active={width === w ? 'true' : undefined}
              aria-label={`Thickness ${w}`}
              aria-pressed={width === w}
              title={`Thickness ${w} pt`}
              onClick={() => apply({ strokeWidth: w })}
            >
              <span style={{ height: w }} />
            </button>
          ))}
        </>
      )}
      {TEXT_TOOLS.has(kind) && (
        <>
          <span className="cpdf__tools-sep" aria-hidden="true" />
          {FONT_SIZES.map((f) => (
            <button
              key={f}
              type="button"
              className="cpdf__opbtn cpdf__opbtn--quick"
              data-active={size === f ? 'true' : undefined}
              aria-label={`Font size ${f}`}
              aria-pressed={size === f}
              onClick={() => apply({ fontSize: f })}
            >
              {f}
            </button>
          ))}
        </>
      )}
    </>
  );
}


/* ── Stamps gallery (Comment panel) ──────────────────────────────────────── */
function StampChip({ def, sub }: { def: StampDef; sub?: string }) {
  return (
    <span className="cpdf__stamp-chip" style={{ ['--stamp' as string]: def.color }} aria-hidden="true">
      <span className="cpdf__stamp-title">{def.text}</span>
      {sub && <span className="cpdf__stamp-sub">{sub}</span>}
    </span>
  );
}
function StampGallery({
  disabled, userName, customs, onPick, onPickCustom, onCreate, onRemove,
}: {
  disabled: boolean;
  userName: string;
  customs: CustomStamp[];
  onPick: (d: StampDef) => void;
  onPickCustom: (c: CustomStamp) => void;
  onCreate: () => void;
  onRemove: (id: string) => void;
}) {
  const sub = dynamicLine(userName, new Date());
  const grid = (defs: StampDef[], dyn: boolean) => (
    <ul className="cpdf__stamps" role="list">
      {defs.map((d) => (
        <li key={d.id}>
          <button type="button" className="cpdf__stamp" data-stamp={d.id} aria-label={`${d.label} stamp`} title={d.label} disabled={disabled} onClick={() => onPick(d)}>
            <StampChip def={d} sub={dyn ? sub : undefined} />
          </button>
        </li>
      ))}
    </ul>
  );
  return (
    <section className="cpdf__tp-section" aria-label="Stamps" id="cpdf-stamps">
      <h3 className="cpdf__tp-heading">Stamps</h3>
      {grid(STANDARD_STAMPS, false)}
      <h4 className="cpdf__tp-subheading">Dynamic — adds your name, date and time</h4>
      {grid(DYNAMIC_STAMPS, true)}
      <h4 className="cpdf__tp-subheading">Custom</h4>
      {customs.length > 0 && (
        <ul className="cpdf__stamps" role="list">
          {customs.map((c) => (
            <li key={c.id} className="cpdf__stamp-custom">
              <button type="button" className="cpdf__stamp" data-stamp="custom" aria-label={`${c.name} stamp`} title={c.name} disabled={disabled} onClick={() => onPickCustom(c)}>
                <img src={c.dataUrl} alt="" />
              </button>
              <button type="button" className="cpdf__stamp-remove" aria-label={`Remove ${c.name} from my stamps`} title="Remove" onClick={() => onRemove(c.id)}>
                <Icon name="close" size={16} />
              </button>
            </li>
          ))}
        </ul>
      )}
      <button type="button" className="cpdf__tp-row" disabled={disabled} onClick={onCreate}>
        <span className="cpdf__tp-icon"><Icon name="image" size={20} /></span>
        <span className="cpdf__tp-label">Create custom stamp…</span>
      </button>
    </section>
  );
}

/* ── Eraser + measurement options (Comment panel, while the tool is active) ── */
function EraserOptions({ radius, mode, onRadius, onMode }: { radius: number; mode: EraseMode; onRadius: (r: number) => void; onMode: (m: EraseMode) => void }) {
  return (
    <section className="cpdf__tp-section" aria-label="Eraser options">
      <h3 className="cpdf__tp-heading">Eraser options</h3>
      <div className="cpdf__tp-options" role="group" aria-label="What to erase">
        {([['partial', 'Part of a stroke'], ['stroke', 'Whole strokes']] as const).map(([m, label]) => (
          <button key={m} type="button" className="cpdf__opbtn" aria-pressed={mode === m} data-active={mode === m ? 'true' : undefined} onClick={() => onMode(m)}>{label}</button>
        ))}
      </div>
      <div className="cpdf__tp-options" role="group" aria-label="Eraser size">
        {ERASER_SIZES.map((z) => (
          <button key={z.r} type="button" className="cpdf__opbtn" aria-pressed={radius === z.r} data-active={radius === z.r ? 'true' : undefined} onClick={() => onRadius(z.r)}>{z.label}</button>
        ))}
      </div>
    </section>
  );
}
function MeasureOptions({ scale, onChange }: { scale: MeasureScale; onChange: (s: MeasureScale) => void }) {
  const num = (v: string, fallback: number) => {
    const n = parseFloat(v);
    return n > 0 && Number.isFinite(n) ? n : fallback;
  };
  return (
    <section className="cpdf__tp-section" aria-label="Measurement scale">
      <h3 className="cpdf__tp-heading">Scale</h3>
      <div className="cpdf__scale" role="group" aria-label={`Scale: ${formatScale(scale)}`}>
        <input type="number" className="cpdf__numinput" min={0.01} step="any" aria-label="Paper length" value={scale.paperValue} onChange={(e) => onChange({ ...scale, paperValue: num(e.target.value, scale.paperValue) })} />
        <select className="cpdf__select" aria-label="Paper unit" value={scale.paperUnit} onChange={(e) => onChange({ ...scale, paperUnit: e.target.value as PaperUnit })}>
          {PAPER_UNITS.map((u) => <option key={u} value={u}>{u}</option>)}
        </select>
        <span aria-hidden="true">=</span>
        <input type="number" className="cpdf__numinput" min={0.01} step="any" aria-label="Real-world length" value={scale.realValue} onChange={(e) => onChange({ ...scale, realValue: num(e.target.value, scale.realValue) })} />
        <select className="cpdf__select" aria-label="Real-world unit" value={scale.realUnit} onChange={(e) => onChange({ ...scale, realUnit: e.target.value as RealUnit })}>
          {REAL_UNITS.map((u) => <option key={u} value={u}>{u}</option>)}
        </select>
      </div>
      <p className="cpdf__tp-hint">New measurements use {formatScale(scale)}. Drag for a distance; click points and double-click to finish a perimeter or area.</p>
    </section>
  );
}

/* ── Right properties panel ───────────────────────────────────────────────── */
function PropertiesPanel({ documentId, docked, editing = true, onSwitchToEdit, editLabel = 'Edit' }: { documentId: string; docked?: boolean; editing?: boolean; onSwitchToEdit?: () => void; editLabel?: string }) {
  const { provides: cap } = useAnnotationCapability();
  const { state: anno, provides: scope } = useAnnotation(documentId);
  const { provides: propsHistory } = useHistoryCapability();
  // Tool-default changes live in global plugin state (not the per-document state
  // useAnnotation subscribes to), so bump a tick to re-read them after a change.
  const [, setTick] = useState(0);
  const activeToolId = anno?.activeToolId ?? null;
  const selected = scope?.getSelectedAnnotations() ?? [];
  const hasContext = activeToolId !== null || selected.length > 0;
  // Docked in the right panel: with nothing selected it explains itself instead
  // of vanishing (stable panel, no layout jump).
  if (!hasContext || !editing) {
    return docked ? (
      <div className="cpdf__props cpdf__props--docked" aria-label="Properties">
        <p className="cpdf__props-empty">{editing ? 'Select an annotation, or pick a tool, to change its colour, width and opacity.' : 'Annotation properties can be changed while editing.'}</p>
        {!editing && onSwitchToEdit && (
          <button type="button" className="cpdf__btn cpdf__btn--primary cpdf__switch-edit" onClick={onSwitchToEdit}>
            Switch to {editLabel}
          </button>
        )}
      </div>
    ) : null;
  }

  const firstObj = selected[0]?.object as
    | { color?: string; strokeColor?: string; fontColor?: string; opacity?: number; fontSize?: number; strokeWidth?: number; fontFamily?: number; textAlign?: number }
    | undefined;
  const toolDefaults = activeToolId ? (cap?.getTool(activeToolId)?.defaults as Record<string, unknown> | undefined) : undefined;
  const currentColor = norm(
    firstObj?.fontColor ?? firstObj?.strokeColor ?? firstObj?.color ??
      (toolDefaults?.fontColor as string) ?? (toolDefaults?.strokeColor as string) ?? (toolDefaults?.color as string),
  );
  const currentOpacity = firstObj?.opacity ?? (toolDefaults?.opacity as number) ?? 1;
  const currentFontSize = firstObj?.fontSize ?? (toolDefaults?.fontSize as number) ?? 16;
  const currentStrokeWidth = firstObj?.strokeWidth ?? (toolDefaults?.strokeWidth as number) ?? 2;
  const currentFontFamily = firstObj?.fontFamily ?? (toolDefaults?.fontFamily as number) ?? 4; // Helvetica
  const currentAlign = firstObj?.textAlign ?? (toolDefaults?.textAlign as number) ?? 0; // Left
  const relevant = (set: Set<string>) =>
    (activeToolId !== null && set.has(activeToolId)) ||
    selected.some((a) => set.has(scope?.findToolForAnnotation(a.object)?.id ?? ''));
  const widthRelevant = relevant(STROKE_TOOLS);
  const fontRelevant = relevant(TEXT_TOOLS);
  const fillRelevant = relevant(FILL_TOOLS);
  const styleRelevant = widthRelevant && !relevant(new Set(['ink', 'inkHighlighter'])) && !selected.some((a) => (a.object as { type?: number }).type === 15);
  const cloudRelevant = relevant(CLOUDABLE_TOOLS) && selected.every((a) => (a.object as { type?: number }).type === 7);
  const shapeObj = (selected[0]?.object ?? toolDefaults) as { color?: string; strokeStyle?: number; cloudyBorderIntensity?: number } | undefined;
  const currentFill = norm(shapeObj?.color);
  const currentLineStyle = (shapeObj?.cloudyBorderIntensity ?? 0) > 0 ? 'cloudy' : shapeObj?.strokeStyle === 2 ? 'dashed' : 'solid';
  // Line style: dashed sets the PDF border style + dash array; cloudy (polygons)
  // regrows the Rect / RD around the scalloped border (shapes.ts) so it isn't clipped.
  const applyLineStyle = (style: 'solid' | 'dashed' | 'cloudy') => {
    const base = style === 'dashed' ? { strokeStyle: 2, strokeDashArray: [6, 3] } : { strokeStyle: 1, strokeDashArray: [] as number[] };
    if (selected.length && scope) {
      scope.updateAnnotations(selected.map((a) => {
        const o = a.object as { pageIndex: number; id: string; type?: number; vertices?: Pt[]; strokeWidth?: number };
        let patch: Record<string, unknown> = { ...base };
        if (o.type === 7 && o.vertices?.length) {
          const g = cloudGeometry(o.vertices, o.strokeWidth ?? 2, style === 'cloudy' ? CLOUD_INTENSITY : 0);
          patch = { ...patch, cloudyBorderIntensity: style === 'cloudy' ? CLOUD_INTENSITY : 0, rect: g.rect, rectangleDifferences: g.rectangleDifferences };
        }
        return { pageIndex: o.pageIndex, id: o.id, patch };
      }) as never);
    } else if (activeToolId && cap) {
      cap.setToolDefaults(activeToolId, { ...base, ...(CLOUDABLE_TOOLS.has(activeToolId) ? { cloudyBorderIntensity: style === 'cloudy' ? CLOUD_INTENSITY : 0 } : {}) });
      setTick((t) => t + 1);
    }
  };
  // A single selected comment note: its text lives in `contents` (edited here).
  const note =
    selected.length === 1 && scope && scope.findToolForAnnotation(selected[0].object)?.id === 'textComment'
      ? (selected[0].object as { id: string; pageIndex: number; contents?: string })
      : null;

  const apply = (patch: Record<string, unknown>, colorMode = false) => {
    if (selected.length && scope) {
      scope.updateAnnotations(
        selected.map((a) => ({
          pageIndex: a.object.pageIndex,
          id: a.object.id,
          patch: colorMode ? patchFor(scope.findToolForAnnotation(a.object)?.id, patch.color as string) : patch,
        })),
      );
    } else if (activeToolId && cap) {
      cap.setToolDefaults(activeToolId, colorMode ? patchFor(activeToolId, patch.color as string) : patch);
      setTick((t) => t + 1);
    }
  };
  const deleteSelected = () => {
    if (selected.length && scope) deleteWithUndo(scope, selected.map((a) => ({ pageIndex: a.object.pageIndex, id: a.object.id })), propsHistory);
  };

  return (
    <aside className={`cpdf__props${docked ? ' cpdf__props--docked' : ''}`} aria-label="Properties">
      <div className="cpdf__props-head">{note ? 'Comment' : selected.length > 0 ? 'Selection' : 'Tool style'}</div>
      <div className="cpdf__props-body">
          {note && (
            <div className="cpdf__field">
              <span className="cpdf__field-label">Comment</span>
              <textarea
                key={note.id}
                className="cpdf__comment-input"
                defaultValue={note.contents ?? ''}
                placeholder="Type your comment…"
                rows={4}
                autoFocus
                onChange={(e) =>
                  scope?.updateAnnotations([{ pageIndex: note.pageIndex, id: note.id, patch: { contents: e.target.value } }])
                }
              />
            </div>
          )}
          <div className="cpdf__field">
            <span className="cpdf__field-label">Color</span>
            <div className="cpdf__swatches">
              {PALETTE.map((c) => (
                <button
                  key={c}
                  type="button"
                  className="cpdf__swatch"
                  data-active={norm(c) === currentColor ? 'true' : undefined}
                  style={{ background: c }}
                  aria-label={colorName(c)}
                  aria-pressed={norm(c) === currentColor}
                  onClick={() => apply({ color: c }, true)}
                />
              ))}
              {/* Custom color — a rainbow chip that opens the native picker for
                  any color beyond the presets. Shows the picked color when the
                  current color isn't one of the swatches. */}
              {(() => {
                const isCustom = !!currentColor && !PALETTE.some((c) => norm(c) === currentColor);
                const hex = /^#[0-9a-f]{6}$/.test(currentColor) ? currentColor : PALETTE[0];
                return (
                  <label
                    className="cpdf__swatch cpdf__swatch--custom"
                    data-active={isCustom ? 'true' : undefined}
                    title="Custom color"
                    style={isCustom ? { background: currentColor } : undefined}
                  >
                    <input
                      type="color"
                      aria-label="Custom color"
                      value={hex}
                      onChange={(e) => apply({ color: e.target.value }, true)}
                    />
                  </label>
                );
              })()}
            </div>
          </div>
          {widthRelevant && (
            <div className="cpdf__field">
              <span className="cpdf__field-label">Stroke width</span>
              <div className="cpdf__widths">
                {STROKE_WIDTHS.map((w) => (
                  <button
                    key={w}
                    type="button"
                    className="cpdf__wbtn"
                    data-active={currentStrokeWidth === w ? 'true' : undefined}
                    aria-label={`Stroke width ${w}`}
                    aria-pressed={currentStrokeWidth === w}
                    onClick={() => apply({ strokeWidth: w })}
                  >
                    <span style={{ height: w }} />
                  </button>
                ))}
                <input
                  type="number"
                  className="cpdf__numinput"
                  min={1}
                  max={72}
                  step={1}
                  value={currentStrokeWidth}
                  aria-label="Custom stroke width"
                  onChange={(e) => {
                    const n = parseFloat(e.target.value);
                    if (!Number.isNaN(n)) apply({ strokeWidth: Math.min(72, Math.max(1, n)) });
                  }}
                />
              </div>
            </div>
          )}
          {styleRelevant && (
            <div className="cpdf__field">
              <span className="cpdf__field-label">Line style</span>
              <div className="cpdf__widths" role="group" aria-label="Line style">
                {(['solid', 'dashed', ...(cloudRelevant ? ['cloudy'] : [])] as ('solid' | 'dashed' | 'cloudy')[]).map((st) => (
                  <button
                    key={st}
                    type="button"
                    className="cpdf__opbtn"
                    data-active={currentLineStyle === st ? 'true' : undefined}
                    aria-pressed={currentLineStyle === st}
                    onClick={() => applyLineStyle(st)}
                  >
                    {st === 'solid' ? 'Solid' : st === 'dashed' ? 'Dashed' : 'Cloudy'}
                  </button>
                ))}
              </div>
            </div>
          )}
          {fillRelevant && (
            <div className="cpdf__field">
              <span className="cpdf__field-label">Fill</span>
              <div className="cpdf__swatches" role="group" aria-label="Fill colour">
                <button
                  type="button"
                  className="cpdf__swatch cpdf__swatch--none"
                  data-active={!currentFill || currentFill === 'transparent' ? 'true' : undefined}
                  aria-label="No fill"
                  aria-pressed={!currentFill || currentFill === 'transparent'}
                  onClick={() => apply({ color: 'transparent' })}
                />
                {PALETTE.map((c) => (
                  <button
                    key={c}
                    type="button"
                    className="cpdf__swatch"
                    data-active={norm(c) === currentFill ? 'true' : undefined}
                    style={{ background: c }}
                    aria-label={`${colorName(c)} fill`}
                    aria-pressed={norm(c) === currentFill}
                    onClick={() => apply({ color: c })}
                  />
                ))}
              </div>
            </div>
          )}
          {fontRelevant && (
            <div className="cpdf__field">
              <span className="cpdf__field-label">Font size</span>
              <div className="cpdf__widths">
                {FONT_SIZES.map((s) => (
                  <button
                    key={s}
                    type="button"
                    className="cpdf__opbtn"
                    data-active={currentFontSize === s ? 'true' : undefined}
                    aria-pressed={currentFontSize === s}
                    onClick={() => apply({ fontSize: s })}
                  >
                    {s}
                  </button>
                ))}
                <input
                  type="number"
                  className="cpdf__numinput"
                  min={6}
                  max={144}
                  step={1}
                  value={currentFontSize}
                  aria-label="Custom font size"
                  onChange={(e) => {
                    const n = parseFloat(e.target.value);
                    if (!Number.isNaN(n)) apply({ fontSize: Math.min(144, Math.max(6, n)) });
                  }}
                />
              </div>
            </div>
          )}
          {fontRelevant && (
            <div className="cpdf__field">
              <span className="cpdf__field-label">Font</span>
              <div className="cpdf__widths">
                {FONT_FAMILIES.map((f) => (
                  <button
                    key={f.value}
                    type="button"
                    className="cpdf__opbtn"
                    data-active={currentFontFamily === f.value ? 'true' : undefined}
                    aria-pressed={currentFontFamily === f.value}
                    onClick={() => apply({ fontFamily: f.value })}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
            </div>
          )}
          {fontRelevant && (
            <div className="cpdf__field">
              <span className="cpdf__field-label">Alignment</span>
              <div className="cpdf__widths">
                {TEXT_ALIGNS.map((al) => (
                  <button
                    key={al.value}
                    type="button"
                    className="cpdf__wbtn"
                    data-active={currentAlign === al.value ? 'true' : undefined}
                    aria-label={al.label}
                    aria-pressed={currentAlign === al.value}
                    onClick={() => apply({ textAlign: al.value })}
                  >
                    <Icon name={al.icon} size={18} />
                  </button>
                ))}
              </div>
            </div>
          )}
          <div className="cpdf__field">
            <span className="cpdf__field-label">Opacity</span>
            <div className="cpdf__widths">
              {OPACITIES.map((o) => (
                <button
                  key={o}
                  type="button"
                  className="cpdf__opbtn"
                  data-active={Math.abs(currentOpacity - o) < 0.01 ? 'true' : undefined}
                  aria-pressed={Math.abs(currentOpacity - o) < 0.01}
                  onClick={() => apply({ opacity: o })}
                >
                  {Math.round(o * 100)}%
                </button>
              ))}
              <input
                type="number"
                className="cpdf__numinput"
                min={5}
                max={100}
                step={5}
                value={Math.round(currentOpacity * 100)}
                aria-label="Custom opacity percent"
                onChange={(e) => {
                  const n = parseFloat(e.target.value);
                  if (!Number.isNaN(n)) apply({ opacity: Math.min(1, Math.max(0.05, n / 100)) });
                }}
              />
            </div>
          </div>
          {selected.length > 0 && (
            <button type="button" className="cpdf__delete" onClick={deleteSelected}>
              <Icon name="trash" size={16} />
              Delete{selected.length > 1 ? ` (${selected.length})` : ''}
            </button>
          )}
        </div>
    </aside>
  );
}

/* ── Zoom-level preset menu (the % in the view bar) ───────────────────────── */
const ZOOM_PRESETS = [0.5, 0.75, 1, 1.25, 1.5, 2, 4];
function ZoomMenu({ pct, zoomApi }: { pct: number; zoomApi: ReturnType<typeof useZoom>['provides'] }) {
  const [open, setOpen] = useState(false);
  // Anchor rect captured at open time. The popover is portaled to <body> so it
  // escapes the view bar's `overflow-x:auto` clip + `transform` containing block.
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (btnRef.current?.contains(t) || popRef.current?.contains(t)) return;
      setOpen(false);
    };
    const onEsc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('pointerdown', onDown);
    window.addEventListener('keydown', onEsc);
    return () => {
      window.removeEventListener('pointerdown', onDown);
      window.removeEventListener('keydown', onEsc);
    };
  }, [open]);
  const toggle = () => {
    if (!open && btnRef.current) setAnchor(btnRef.current.getBoundingClientRect());
    setOpen((v) => !v);
  };
  const pick = (level: number) => {
    zoomApi?.requestZoom(level);
    setOpen(false);
  };
  return (
    <div className="cpdf__zoommenu">
      <button
        ref={btnRef}
        type="button"
        className="cpdf__zoomlabel"
        aria-haspopup="menu"
        aria-expanded={open}
        title="Zoom level"
        onClick={toggle}
      >
        {pct}%
      </button>
      {open && anchor &&
        createPortal(
          <div
            ref={popRef}
            className="cpdf__zoompop"
            role="menu"
            aria-label="Zoom level"
            // Opens to the LEFT of the right rail, kept on screen vertically.
            style={{ left: anchor.left - 8, top: Math.max(8, Math.min(anchor.top + anchor.height / 2 - 128, window.innerHeight - 264)), transform: 'translateX(-100%)' }}
          >
            {ZOOM_PRESETS.map((p) => (
              <button
                key={p}
                type="button"
                role="menuitemradio"
                aria-checked={Math.round(p * 100) === pct}
                data-active={Math.round(p * 100) === pct ? 'true' : undefined}
                className="cpdf__zoomopt"
                onClick={() => pick(p)}
              >
                {Math.round(p * 100)}%
              </button>
            ))}
          </div>,
          document.body,
        )}
    </div>
  );
}


/** The view commands that are not on screen — for the ⋮ More menu. */
function useViewEntries(
  documentId: string,
  scrollDir: 'vertical' | 'horizontal',
  onScrollDir: (d: 'vertical' | 'horizontal') => void,
): MenuEntry[] {
  const { state: zoom, provides: zoomApi } = useZoom(documentId);
  const { provides: scrollApi } = useScroll(documentId);
  const scroll = useScrollState(documentId);
  const { provides: scrollCap } = useScrollCapability();
  const { spreadMode, provides: spreadApi } = useSpread(documentId);
  const { state: fs, provides: fsApi } = useFullscreen();
  const page = scroll?.currentPage ?? 1;
  const total = scroll?.totalPages ?? 0;
  const horizontal = scrollDir === 'horizontal';
  const nav = (fn: () => void) => () => { document.dispatchEvent(new Event('cpdf:navigate')); fn(); };
  return [
    { kind: 'item', id: 'first', label: 'First page', icon: 'first-page', keys: 'Home', disabled: page <= 1, onSelect: nav(() => scrollApi?.scrollToPage({ pageNumber: 1, behavior: 'instant' })) },
    { kind: 'item', id: 'prev', label: 'Previous page', icon: 'chevron-left', disabled: page <= 1, onSelect: nav(() => scrollApi?.scrollToPreviousPage()) },
    { kind: 'item', id: 'next', label: 'Next page', icon: 'chevron-right', disabled: total > 0 && page >= total, onSelect: nav(() => scrollApi?.scrollToNextPage()) },
    { kind: 'item', id: 'last', label: 'Last page', icon: 'last-page', keys: 'End', disabled: total > 0 && page >= total, onSelect: nav(() => scrollApi?.scrollToPage({ pageNumber: total || 1, behavior: 'instant' })) },
    { kind: 'sep', id: 'v1' },
    { kind: 'item', id: 'fitpage', label: 'Fit page', icon: 'fit-page', checked: zoom?.zoomLevel === ZoomMode.FitPage, onSelect: () => zoomApi?.requestZoom(ZoomMode.FitPage) },
    { kind: 'item', id: 'spread', label: 'Two-page spread', icon: 'spread', checked: spreadMode !== SpreadMode.None, onSelect: () => spreadApi?.setSpreadMode(spreadMode === SpreadMode.None ? SpreadMode.Odd : SpreadMode.None) },
    {
      kind: 'item', id: 'hscroll', label: 'Horizontal scrolling', icon: 'scroll-h', checked: horizontal,
      onSelect: () => {
        const next = !horizontal;
        onScrollDir(next ? 'horizontal' : 'vertical');
        scrollCap?.setScrollStrategy(next ? ScrollStrategy.Horizontal : ScrollStrategy.Vertical, documentId);
      },
    },
    { kind: 'item', id: 'fs', label: fs.isFullscreen ? 'Exit full screen' : 'Full screen', icon: fs.isFullscreen ? 'fullscreen-exit' : 'fullscreen-enter', onSelect: () => fsApi?.toggleFullscreen(ROOT_ID) },
  ];
}

/* ── Find bar (floats top-right of the canvas) ────────────────────────────── */
/** Search highlights for ONE page. Subscribes to just that page's slice of the
 *  search controller, so streaming results for other pages never re-render it;
 *  only mounted (visible ± buffer) pages render any highlight DOM at all. */
const MAX_PAGE_HIGHLIGHTS = 400;
const SearchHighlights = memo(function SearchHighlights({ ctl, pageIndex, pageWidth, pageHeight }: { ctl: SearchController; pageIndex: number; pageWidth: number; pageHeight: number }) {
  const page = useSyncExternalStore(ctl.subscribe, () => ctl.getPage(pageIndex));
  if (!page.hits.length || !pageWidth || !pageHeight) return null;
  const activeHit = page.activeOnPage >= 0 ? page.hits[page.activeOnPage] : null;
  // Cap pathological pages ("e" on a dense page) — keep the active hit visible.
  const hits =
    page.hits.length > MAX_PAGE_HIGHLIGHTS
      ? page.hits.slice(0, MAX_PAGE_HIGHLIGHTS).concat(activeHit && page.activeOnPage >= MAX_PAGE_HIGHLIGHTS ? [activeHit] : [])
      : page.hits;
  return (
    <div className="cpdf__searchhits" aria-hidden="true">
      {hits.map((h) =>
        h.rects.map((r, ri) => (
          <div
            key={`${h.charIndex}-${ri}`}
            data-search-hit={h === activeHit ? 'active' : 'true'}
            style={{
              position: 'absolute',
              left: `${(r.origin.x / pageWidth) * 100}%`,
              top: `${(r.origin.y / pageHeight) * 100}%`,
              width: `${(r.size.width / pageWidth) * 100}%`,
              height: `${(r.size.height / pageHeight) * 100}%`,
              background: h === activeHit ? '#FFBF00' : '#FFFF00',
              mixBlendMode: 'multiply',
              transform: 'scale(1.02)',
              transformOrigin: 'center',
            }}
          />
        )),
      )}
    </div>
  );
});

function SearchPanel({
  documentId,
  ctl,
  onClose,
  canRedact,
  onRedactMatches,
  focusTick = 0,
  seed,
}: {
  documentId: string;
  /** The document's search controller (streams results; owned by the Viewer). */
  ctl: SearchController;
  onClose: () => void;
  /** Query to run (context menu "Search for …"); re-applied when `n` changes. */
  seed?: { q: string; n: number } | null;
  /** Bumped on every ⌘F / "Find": focus + select the query again. */
  focusTick?: number;
  canRedact?: boolean;
  onRedactMatches?: (results: { pageIndex: number; rects: { origin: { x: number; y: number }; size: { width: number; height: number } }[] }[]) => void;
}) {
  const snap = useSyncExternalStore(ctl.subscribe, ctl.getSnapshot);
  const { provides: scrollApi } = useScroll(documentId);
  const [q, setQ] = useState(seed?.q ?? '');
  useEffect(() => { if (seed) setQ(seed.q); }, [seed]);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [focusTick]);
  // Clear match highlights when the find bar closes (this panel unmounts) — the
  // highlight layers are mounted per page unconditionally. Ref so the unmount
  // cleanup reaches the latest controller (the document can be swapped in place).
  const ctlRef = useRef(ctl);
  ctlRef.current = ctl;
  useEffect(() => () => ctlRef.current.clear(), []);
  // Opening the find bar starts the background text index (prunes pages that
  // can't match, so later searches only visit the pages that can).
  useEffect(() => ctl.prepareIndex(), [ctl]);
  // Search as you type (debounced) so results appear without pressing Enter. A
  // new query cancels the running one; results stream in page by page.
  useEffect(() => {
    const term = q.trim();
    const id = setTimeout(() => ctl.search(term), term ? 200 : 0);
    return () => clearTimeout(id);
  }, [q, ctl]);
  // Scroll the page to the active match whenever it changes (first/next/prev).
  useEffect(() => {
    return ctl.onActiveChange((r) => {
      const rect = r.rects?.[0];
      if (rect && scrollApi) {
        // Land the match a third of the way down, horizontally centred — with
        // reading context above it, not half-clipped at the top edge.
        scrollApi.scrollToPage({
          pageNumber: r.pageIndex + 1,
          pageCoordinates: { x: rect.origin.x + rect.size.width / 2, y: rect.origin.y },
          alignX: 50,
          alignY: 30,
        });
      }
    });
  }, [ctl, scrollApi]);
  const total = snap.total;
  const active = total > 0 ? Math.max(0, snap.active) + 1 : 0;
  const searching = snap.status === 'searching';
  const pct = snap.pagesTotal ? Math.round((snap.pagesDone / snap.pagesTotal) * 100) : 0;
  return (
    <div className="cpdf__search" role="search" data-searching={searching ? 'true' : undefined}>
      <Icon name="search" size={16} />
      <input
        ref={inputRef}
        type="text"
        aria-label="Find in document"
        placeholder="Find in document…"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            // Enter before the debounce fired: search now rather than step a stale list.
            if (q.trim() !== snap.query) ctl.search(q.trim());
            else if (e.shiftKey) ctl.previous();
            else ctl.next();
          }
          if (e.key === 'Escape') onClose();
        }}
      />
      {/* "active/total" — partial while searching (the total keeps climbing). */}
      <span className="cpdf__search-count" data-partial={searching ? 'true' : undefined} title={searching ? `Searching… ${pct}% of pages` : undefined}>{`${active}/${total}`}</span>
      {searching && (
        <span className="cpdf__search-progress" aria-hidden="true">
          <span style={{ width: `${pct}%` }} />
        </span>
      )}
      <span className="cpdf__sr-only" role="status" aria-live="polite">
        {snap.query && snap.status === 'done' ? (total ? `${total} match${total === 1 ? '' : 'es'}` : 'No matches') : ''}
      </span>
      <IconButton icon="chevron-left" label="Previous match" disabled={total === 0} onClick={() => ctl.previous()} />
      <IconButton icon="chevron-right" label="Next match" disabled={total === 0} onClick={() => ctl.next()} />
      {canRedact && onRedactMatches && (
        <>
          <span className="cpdf__sep" aria-hidden="true" />
          <IconButton
            icon="redact"
            label={searching ? 'Redact all matches (still searching…)' : `Redact all ${total} match${total === 1 ? '' : 'es'}`}
            // Only once the search is complete — "all" has to mean all.
            disabled={total === 0 || searching}
            onClick={() => onRedactMatches(ctl.results())}
          />
        </>
      )}
      <IconButton icon="close" label="Close find" onClick={onClose} />
      {snap.query && snap.status === 'done' && total === 0 && (
        <div className="cpdf__search-empty" data-testid="search-empty">
          <Illustration name="search" size={56} />
          <span><strong>No matches for “{snap.query}”</strong>Check the spelling or try fewer words. Scanned pages need Recognize text first.</span>
        </div>
      )}
    </div>
  );
}

/* ── Left drawer: thumbnails / outline ────────────────────────────────────── */
function ThumbnailSidebar({ documentId, onClose, onPageMenu }: { documentId: string; onClose: () => void; onPageMenu?: (pageIndex: number, x: number, y: number, el: HTMLElement | null) => void }) {
  const { state, provides } = useScroll(documentId);
  const current = state?.currentPage ?? 1;
  return (
    <aside className="cpdf__panel" aria-label="Page thumbnails">
      <div className="cpdf__panel-head">
        <span>Pages</span>
        <IconButton icon="close" label="Close thumbnails" onClick={onClose} />
      </div>
      <div className="cpdf__panel-body" style={{ padding: 0 }}>
        <ThumbnailsPane documentId={documentId} style={{ height: '100%', overflow: 'auto' }}>
          {(m) => (
            <button
              key={m.pageIndex}
              type="button"
              className="cpdf__thumb"
              data-current={current === m.pageIndex + 1 ? 'true' : undefined}
              aria-label={`Go to page ${m.pageIndex + 1}`}
              aria-current={current === m.pageIndex + 1 ? 'page' : undefined}
              style={{ position: 'absolute', top: m.top, left: 0, right: 0, height: m.wrapperHeight }}
              onClick={() => provides?.scrollToPage({ pageNumber: m.pageIndex + 1 })}
              onContextMenu={onPageMenu ? (e) => { e.preventDefault(); onPageMenu(m.pageIndex, e.clientX, e.clientY, e.currentTarget); } : undefined}
              onKeyDown={onPageMenu ? (e) => { if ((e.shiftKey && e.key === 'F10') || e.key === 'ContextMenu') { e.preventDefault(); const r = e.currentTarget.getBoundingClientRect(); onPageMenu(m.pageIndex, r.left + r.width / 2, r.top + r.height / 2, e.currentTarget); } } : undefined}
            >
              <ThumbImg documentId={documentId} meta={m} style={{ width: m.width, height: m.height }} />
              <span className="cpdf__thumb-n">{m.pageIndex + 1}</span>
            </button>
          )}
        </ThumbnailsPane>
      </div>
    </aside>
  );
}

/* ── Comments / annotations review panel: every annotation in the document,
   click to scroll to + select it. ─────────────────────────────────────────── */
/** Relative "2m ago" style time from an epoch-ms stamp. */
function agoLabel(ts: number): string {
  const s = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (s < 60) return 'just now';
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

/** Render a body with @handles emphasised. */
function renderBody(body: string): React.ReactNode {
  return body.split(/(@[A-Za-z0-9._-]+)/g).map((part, i) =>
    part.startsWith('@') ? (
      <strong key={i} className="cpdf__mention">
        {part}
      </strong>
    ) : (
      <span key={i}>{part}</span>
    ),
  );
}

/** One thread: root + replies + a reply box; resolve/reopen + delete. */
function CommentThreadCard({
  thread,
  canEdit,
  flash,
  onJump,
  onReply,
  onResolve,
  onDelete,
}: {
  thread: CommentThread;
  canEdit: boolean;
  flash?: boolean;
  onJump: (page: number) => void;
  onReply: (threadId: string, body: string) => void;
  onResolve: (threadId: string, resolved: boolean) => void;
  onDelete: (id: string) => void;
}) {
  const [reply, setReply] = useState('');
  const { root, replies, resolved } = thread;
  const submit = () => {
    if (reply.trim()) {
      onReply(root.threadId, reply);
      setReply('');
    }
  };
  return (
    <div
      className={`cpdf__thread${resolved ? ' cpdf__thread--resolved' : ''}${flash ? ' cpdf__thread--flash' : ''}`}
      data-testid="comment-thread"
      data-thread-id={root.threadId}
    >
      <div className="cpdf__thread-head">
        <button type="button" className="cpdf__thread-anchor" onClick={() => onJump(root.page)} title="Go to page">
          <Icon name="comments" size={13} /> p.{root.page + 1}
        </button>
        <span className="cpdf__thread-spacer" />
        {resolved && <span className="cpdf__thread-badge">Resolved</span>}
        {canEdit && (
          <IconButton
            icon={resolved ? 'undo' : 'check'}
            label={resolved ? 'Reopen thread' : 'Resolve thread'}
            onClick={() => onResolve(root.threadId, !resolved)}
          />
        )}
        {canEdit && <IconButton icon="trash" label="Delete thread" onClick={() => onDelete(root.id)} />}
      </div>
      {[root, ...replies].map((c) => (
        <div key={c.id} className="cpdf__msg">
          <div className="cpdf__msg-meta">
            <span className="cpdf__msg-author">{c.author}</span>
            <span className="cpdf__msg-time">{agoLabel(c.createdAt)}</span>
          </div>
          <div className="cpdf__msg-body" data-testid="comment-body">{renderBody(c.body)}</div>
        </div>
      ))}
      {canEdit && !resolved && (
        <div className="cpdf__reply">
          <input
            className="cpdf__reply-input"
            data-testid="comment-reply-input"
            aria-label="Reply to this comment thread"
            placeholder="Reply… (@ to mention)"
            value={reply}
            onChange={(e) => setReply(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                submit();
              }
            }}
          />
          <button type="button" className="cpdf__reply-send" disabled={!reply.trim()} onClick={submit}>
            Reply
          </button>
        </div>
      )}
    </div>
  );
}

const ANNO_PAGE = 200;
/** Byte budget for the per-session text-edit undo stack (whole-document copies). */
const TEXT_EDIT_UNDO_BYTES = 256 * 1024 * 1024;
function CommentsSidebar({
  documentId,
  comments,
  currentPage,
  canEdit,
  anchor,
  onAnchorUsed,
  focusThreadId,
  onFocusHandled,
  onClose,
}: {
  documentId: string;
  comments: CommentsState;
  currentPage: number;
  canEdit: boolean;
  anchor: { page: number; rect: [number, number, number, number] } | null;
  onAnchorUsed: () => void;
  focusThreadId: string | null;
  onFocusHandled: () => void;
  onClose: () => void;
}) {
  const { provides: scrollApi } = useScroll(documentId);
  const { state: anno, provides: scope } = useAnnotation(documentId);
  void anno; // re-read the annotation index on any change
  const [draft, setDraft] = useState('');
  const [showResolved, setShowResolved] = useState(false);
  // The annotation index renders a page at a time — a document with thousands of
  // annotations used to mount every row on open.
  const [annoLimit, setAnnoLimit] = useState(ANNO_PAGE);
  const [flash, setFlash] = useState<string | null>(null);
  // Scroll to + briefly highlight a thread when its on-page marker is clicked.
  useEffect(() => {
    if (!focusThreadId) return;
    const el = document.querySelector(`[data-thread-id="${focusThreadId}"]`);
    el?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    setFlash(focusThreadId);
    onFocusHandled();
    const t = setTimeout(() => setFlash(null), 1600);
    return () => clearTimeout(t);
  }, [focusThreadId, onFocusHandled]);
  const jump = (page: number) => scrollApi?.scrollToPage({ pageNumber: page + 1 });
  // Secondary "Annotations" index (the panel is labelled "Comments & annotations").
  const annos = (scope?.getAnnotations() ?? [])
    .slice()
    .sort((a, b) => a.object.pageIndex - b.object.pageIndex || (a.object.rect?.origin.y ?? 0) - (b.object.rect?.origin.y ?? 0));
  const annoMeta = (obj: { contents?: string }, toolId?: string): { icon: IconName; label: string } => {
    const t = TOOLS.find((x) => x.id === toolId);
    const note = (obj.contents ?? '').trim();
    return { icon: t?.icon ?? 'note', label: note || t?.label?.replace(' box', '') || 'Annotation' };
  };
  const goAnno = (pageIndex: number, id: string) => {
    scrollApi?.scrollToPage({ pageNumber: pageIndex + 1 });
    scope?.selectAnnotation(pageIndex, id);
  };
  const postComment = () => {
    if (!draft.trim()) return;
    // Anchor to the captured text selection (region) if present, else the page.
    if (anchor) {
      comments.addComment(anchor.page, anchor.rect, draft);
      onAnchorUsed();
    } else {
      comments.addComment(currentPage - 1, null, draft);
    }
    setDraft('');
  };
  const open = comments.threads.filter((t) => !t.resolved);
  const done = comments.threads.filter((t) => t.resolved);
  const shown = showResolved ? comments.threads : open;
  return (
    <aside className="cpdf__panel" aria-label="Comments">
      <div className="cpdf__panel-head">
        <span>Comments</span>
        <IconButton icon="close" label="Close comments" onClick={onClose} />
      </div>
      {canEdit && (
        <div className="cpdf__comment-new">
          {anchor && (
            <div className="cpdf__comment-anchor" data-testid="comment-anchor-chip">
              <Icon name="comments" size={12} />
              <span>Commenting on selected text · p.{anchor.page + 1}</span>
              <button type="button" className="cpdf__comment-anchor-x" aria-label="Clear anchor" onClick={onAnchorUsed}>
                ×
              </button>
            </div>
          )}
          <textarea
            className="cpdf__comment-new-input"
            data-testid="comment-new-input"
            aria-label="New comment"
            placeholder={anchor ? 'Comment on the selected text… (@ to mention)' : `Comment on page ${currentPage}… (@ to mention)`}
            value={draft}
            rows={2}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                e.preventDefault();
                postComment();
              }
            }}
          />
          <div className="cpdf__comment-new-actions">
            <span className="cpdf__comment-new-hint">{keyLabel("⌘⏎")} to post</span>
            <button type="button" className="cpdf__reply-send" data-testid="comment-submit" disabled={!draft.trim()} onClick={postComment}>
              Comment
            </button>
          </div>
        </div>
      )}
      <div className="cpdf__panel-body">
        {comments.threads.length === 0 ? (
          <EmptyState
            illustration="comments"
            testId="empty-comments"
            title="No comments yet"
            hint={canEdit ? 'Type a comment above, or select text on the page and choose Comment.' : 'Comments people add will appear here.'}
          />
        ) : (
          <>
            {shown.map((t) => (
              <CommentThreadCard
                key={t.root.id}
                thread={t}
                canEdit={canEdit}
                flash={flash === t.root.threadId}
                onJump={jump}
                onReply={comments.addReply}
                onResolve={comments.resolve}
                onDelete={comments.remove}
              />
            ))}
            {done.length > 0 && (
              <button type="button" className="cpdf__comment-resolved-toggle" onClick={() => setShowResolved((v) => !v)}>
                {showResolved ? 'Hide' : 'Show'} {done.length} resolved
              </button>
            )}
          </>
        )}
        {annos.length > 0 && (
          <div className="cpdf__anno-index">
            <div className="cpdf__anno-index-head">Annotations</div>
            {annos.slice(0, annoLimit).map((a) => {
              const m = annoMeta(a.object, scope?.findToolForAnnotation(a.object)?.id);
              return (
                <button
                  key={a.object.id}
                  type="button"
                  className="cpdf__comment-row"
                  onClick={() => goAnno(a.object.pageIndex, a.object.id)}
                >
                  <span className="cpdf__comment-row-icon">
                    <Icon name={m.icon} size={16} />
                  </span>
                  <span className="cpdf__comment-row-text">{m.label}</span>
                  <span className="cpdf__comment-row-page">p.{a.object.pageIndex + 1}</span>
                </button>
              );
            })}
            {annos.length > annoLimit && (
              <button type="button" className="cpdf__comment-resolved-toggle" onClick={() => setAnnoLimit((n) => n + ANNO_PAGE)}>
                Show more ({annos.length - annoLimit} more)
              </button>
            )}
          </div>
        )}
      </div>
    </aside>
  );
}

/* ── On-page comment markers: a clickable pin at each anchored thread's rect.
   Maps the stored PDF-point rect → a fraction of the page (y-flipped, since PDF
   origin is bottom-left) and positions the pin at the rect's top-left. Click opens
   the thread in the panel. Rendered in every mode so readers see where comments
   are. ─────────────────────────────────────────────────────────────────────── */
function CommentMarkersLayer({
  documentId,
  pageIndex,
  threads,
  onOpen,
}: {
  documentId: string;
  pageIndex: number;
  threads: CommentThread[];
  onOpen: (threadId: string) => void;
}) {
  const { provides: docCap } = useDocumentManagerCapability();
  const size = docCap?.getDocument(documentId)?.pages?.[pageIndex]?.size as
    | { width: number; height: number }
    | undefined;
  const onPage = threads.filter((t) => t.page === pageIndex && t.rect && !t.resolved);
  if (!size || !onPage.length) return null;
  return (
    <div className="cpdf__comment-markers" style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}>
      {onPage.map((t) => {
        // Selection rects are page points with a TOP-LEFT origin (same space as
        // annotation rects) — no y-flip, or a low selection pins near the top.
        const [x0, y0] = t.rect as [number, number, number, number];
        const left = Math.max(0, Math.min(100, (x0 / size.width) * 100));
        const top = Math.max(0, Math.min(100, (y0 / size.height) * 100));
        return (
          <button
            key={t.root.id}
            type="button"
            className="cpdf__comment-marker"
            data-testid="comment-marker"
            style={{ position: 'absolute', left: `${left}%`, top: `${top}%`, pointerEvents: 'auto' }}
            title={`Comment by ${t.root.author}: ${t.root.body.slice(0, 60)}`}
            aria-label={`Comment by ${t.root.author} on page ${pageIndex + 1}`}
            onClick={() => onOpen(t.root.threadId)}
          >
            <Icon name="comments" size={12} />
          </button>
        );
      })}
    </div>
  );
}

/* ── Signatures panel: request-to-sign (recipients + order), signing status, the
   audit trail, and certificate download. Rides the collab signing model. ─────── */
const SIGN_STATUS_LABEL: Record<EnvelopeStatus, string> = {
  draft: 'Draft',
  sent: 'Sent',
  viewed: 'Viewed',
  partially_signed: 'Partially signed',
  completed: 'Completed',
  declined: 'Declined',
  voided: 'Voided',
};

function RequestSignaturesForm({ signing }: { signing: SigningState }) {
  const [title, setTitle] = useState('');
  const [order, setOrder] = useState<'parallel' | 'sequential'>('parallel');
  const [recips, setRecips] = useState<NewRecipient[]>([{ name: '', email: '', role: 'signer' }]);
  const [busy, setBusy] = useState(false);
  const submittingRef = useRef(false); // synchronous double-submit guard (M2)
  const update = (i: number, patch: Partial<NewRecipient>) => setRecips((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const clean = recips.filter((r) => r.name.trim() && r.email.trim());
  const hasSigner = clean.some((r) => r.role === 'signer'); // an all-cc envelope can never complete (M4)
  const submit = async () => {
    if (!clean.length || !hasSigner || submittingRef.current) return;
    submittingRef.current = true;
    setBusy(true);
    try {
      await signing.createRequest(title.trim() || 'Signature request', order, clean);
    } finally {
      submittingRef.current = false;
      setBusy(false);
    }
  };
  return (
    <div className="cpdf__sign-form">
      <Guide
        id="request"
        steps={['Add people', 'Send', 'Track']}
        current={clean.length ? 1 : 0}
        illustration="signature"
        hint={clean.length ? 'Ready — click Request signatures. You’ll see who has signed here.' : 'Add the name and email of everyone who needs to sign.'}
      />
      <input className="cpdf__sign-input" aria-label="Document title" placeholder="Document title" value={title} onChange={(e) => setTitle(e.target.value)} />
      {recips.map((r, i) => (
        <div key={i} className="cpdf__sign-recip">
          <input className="cpdf__sign-input" aria-label={`Recipient ${i + 1} name`} placeholder="Name" value={r.name} onChange={(e) => update(i, { name: e.target.value })} />
          <input className="cpdf__sign-input" type="email" aria-label={`Recipient ${i + 1} email`} placeholder="Email" value={r.email} onChange={(e) => update(i, { email: e.target.value })} />
          <select className="cpdf__sign-input" value={r.role} onChange={(e) => update(i, { role: e.target.value as NewRecipient['role'] })} aria-label="Role">
            <option value="signer">Signer</option>
            <option value="cc">CC</option>
          </select>
          {recips.length > 1 && (
            <button type="button" className="cpdf__sign-recip-x" aria-label="Remove recipient" onClick={() => setRecips((rs) => rs.filter((_, j) => j !== i))}>
              ×
            </button>
          )}
        </div>
      ))}
      <button type="button" className="cpdf__sign-add" onClick={() => setRecips((rs) => [...rs, { name: '', email: '', role: 'signer' }])}>
        + Add recipient
      </button>
      <label className="cpdf__sign-order">
        <input type="checkbox" checked={order === 'sequential'} onChange={(e) => setOrder(e.target.checked ? 'sequential' : 'parallel')} />
        <span>Sign in order (each waits for the previous)</span>
      </label>
      {!hasSigner && clean.length > 0 && <span className="cpdf__sign-hint">Add at least one Signer (CC recipients can’t complete a request).</span>}
      <button type="button" className="cpdf__reply-send" data-testid="sign-request-submit" disabled={!clean.length || !hasSigner || busy} onClick={submit}>
        {busy ? 'Sending…' : 'Request signatures'}
      </button>
    </div>
  );
}

/** One recipient row. When it's this signer's turn, an ESIGN §7001 consent
   checkbox must be ticked before the Sign button enables — the consent event is
   then recorded ahead of the signature. */
function SignerRow({ signer, canSignNow, onSign }: { signer: Signer; canSignNow: boolean; onSign: () => void }) {
  const [consented, setConsented] = useState(false);
  return (
    <div className="cpdf__sign-signer" data-testid="sign-signer">
      <div className="cpdf__sign-signer-id">
        <strong>{signer.name}</strong> <span>{signer.email}</span>
      </div>
      <div className="cpdf__sign-signer-meta">
        {signer.role} · <span data-testid="sign-signer-status">{signer.status}</span>
      </div>
      {canSignNow && (
        <>
          <label className="cpdf__sign-consent">
            <input type="checkbox" data-testid="sign-consent" checked={consented} onChange={(e) => setConsented(e.target.checked)} />
            <span>I agree to sign this document electronically (ESIGN/eIDAS).</span>
          </label>
          <button type="button" className="cpdf__reply-send" data-testid="sign-now" disabled={!consented} onClick={onSign}>
            Sign as {signer.name.split(' ')[0] || 'signer'}
          </button>
        </>
      )}
    </div>
  );
}

function SigningStatus({ signing, envelope, canEdit }: { signing: SigningState; envelope: SigningEnvelope; canEdit: boolean }) {
  const terminal = envelope.status === 'completed' || envelope.status === 'voided' || envelope.status === 'declined';
  return (
    <div className="cpdf__sign-status">
      <div className="cpdf__sign-envelope">
        <span className="cpdf__sign-doctitle">{envelope.title}</span>
        <span className={`cpdf__sign-badge cpdf__sign-badge--${envelope.status}`} data-testid="sign-status">
          {SIGN_STATUS_LABEL[envelope.status]}
        </span>
      </div>
      {envelope.signers.map((s) => (
        <SignerRow key={s.id} signer={s} canSignNow={canEdit && canSign(envelope, s.id)} onSign={() => signing.sign(s.id)} />
      ))}
      <div className="cpdf__sign-actions">
        {envelope.status === 'completed' && (
          <button type="button" className="cpdf__reply-send" data-testid="sign-download-cert" onClick={() => signing.downloadCertificate()}>
            Download certificate
          </button>
        )}
        {canEdit && !terminal && (
          <button type="button" className="cpdf__sign-void" onClick={() => signing.voidRequest()}>
            Void request
          </button>
        )}
      </div>
      <div className="cpdf__sign-audit">
        <div className="cpdf__sign-audit-head">Audit trail</div>
        {envelope.events.map((e, i) => (
          <div key={i} className="cpdf__sign-event">
            <span className="cpdf__sign-event-type">{e.type}</span> · {e.actor}
          </div>
        ))}
      </div>
    </div>
  );
}

function SigningSidebar({ signing, canEdit, solo, onClose, onSwitchToEdit, editLabel = 'Edit' }: { signing: SigningState; canEdit: boolean; solo?: boolean; onClose: () => void; onSwitchToEdit?: () => void; editLabel?: string }) {
  const { envelope } = signing;
  return (
    <aside className="cpdf__panel" aria-label="Request e-signatures">
      <div className="cpdf__panel-head">
        <span>Request e-signatures</span>
        <IconButton icon="close" label="Close request e-signatures" onClick={onClose} />
      </div>
      <div className="cpdf__panel-body">
        {!envelope && solo ? (
          // No co-editing session = nothing can reach a signer. Say so; never
          // show a request as "Sent" that went nowhere (UXD-13).
          <EmptyState
            illustration="signature"
            testId="sign-request-solo"
            title="Requesting signatures needs co-editing"
            hint="Signers sign from a shared co-editing link, so a request can’t be sent from a file that’s only open on this device. Start co-editing with Share, then request signatures here — or download the PDF and send it yourself."
          />
        ) : !envelope ? (
          canEdit ? (
            <RequestSignaturesForm signing={signing} />
          ) : (
            <EmptyState illustration="signature" testId="empty-signatures" title="No signature request" hint="Requesting signatures needs editing access.">
              {onSwitchToEdit && (
                <button type="button" className="cpdf__btn cpdf__btn--primary cpdf__switch-edit" onClick={onSwitchToEdit}>
                  Switch to {editLabel}
                </button>
              )}
            </EmptyState>
          )
        ) : (
          <SigningStatus signing={signing} envelope={envelope} canEdit={canEdit} />
        )}
      </div>
    </aside>
  );
}

/* ── Pending-suggestion styling (collab Suggest mode). A DISPLAY-ONLY overlay that
   outlines each suggested annotation's rect — it reads the suggestion list from the
   Yjs model and never touches the annotation object, so (unlike the reverted opacity
   fade) it can't pollute the round-trip on echo/edit. Maps the stored PDF-point rect
   → page fraction (y-flipped, matching the redact-from-selection math). The container
   is overflow-hidden so a stray box can never create a scrollbar. ────────────── */
function SuggestionOverlayLayer({
  documentId,
  pageIndex,
  suggestions,
}: {
  documentId: string;
  pageIndex: number;
  suggestions: AnnotationData[];
}) {
  const { provides: docCap } = useDocumentManagerCapability();
  const size = docCap?.getDocument(documentId)?.pages?.[pageIndex]?.size as
    | { width: number; height: number }
    | undefined;
  const onPage = suggestions.filter((s) => s.page === pageIndex && Array.isArray(s.rect) && s.rect.length === 4);
  if (!size || !onPage.length) return null;
  return (
    <div
      className="cpdf__suggestion-overlay"
      style={{ position: 'absolute', inset: 0, pointerEvents: 'none', overflow: 'hidden' }}
      aria-hidden="true"
    >
      {onPage.map((s) => {
        const [x0, y0, x1, y1] = s.rect;
        // The annotation plugin's rect is TOP-LEFT origin (unlike selection rects,
        // which are PDF bottom-left) — verified by the 2-client E2E's position
        // check — so map directly with NO y-flip.
        const left = (Math.min(x0, x1) / size.width) * 100;
        const top = (Math.min(y0, y1) / size.height) * 100;
        const w = (Math.abs(x1 - x0) / size.width) * 100;
        const h = (Math.abs(y1 - y0) / size.height) * 100;
        return (
          <div
            key={s.id}
            className="cpdf__suggestion-box"
            data-testid="suggestion-box"
            style={{ position: 'absolute', left: `${left}%`, top: `${top}%`, width: `${w}%`, height: `${h}%` }}
            title={`Suggested by ${s.author}`}
          />
        );
      })}
    </div>
  );
}

/* ── Remote cursors (collab). Broadcasts this client's pointer position over this
   page (fractional, throttled) via awareness, and renders peers' cursors on the
   page. Coords come from the interaction manager in page-point space (same as
   annotation rects → top-left, no y-flip); fractions map to the same spot at any
   zoom. Container is overflow-hidden and pointer-events:none (never blocks input
   or causes a scrollbar). ────────────────────────────────────────────────────── */
function CursorLayer({
  documentId,
  pageIndex,
  peers,
  onMove,
  onLeave,
}: {
  documentId: string;
  pageIndex: number;
  peers: Peer[];
  onMove: (page: number, x: number, y: number) => void;
  onLeave: () => void;
}) {
  const { provides: docCap } = useDocumentManagerCapability();
  const { register } = usePointerHandlers({ modeId: 'pointerMode', pageIndex, documentId });
  const size = docCap?.getDocument(documentId)?.pages?.[pageIndex]?.size as
    | { width: number; height: number }
    | undefined;
  const sizeRef = useRef(size);
  sizeRef.current = size;
  const lastSent = useRef(0);
  useEffect(() => {
    return register({
      onPointerMove: (pos: { x: number; y: number }) => {
        const s = sizeRef.current;
        if (!s) return;
        const now = Date.now();
        if (now - lastSent.current < 55) return; // throttle awareness updates
        lastSent.current = now;
        onMove(pageIndex, pos.x / s.width, pos.y / s.height);
      },
      // Clear our broadcast cursor when the pointer leaves the page, so peers don't
      // see a frozen ghost cursor (e.g. after scrolling to another page).
      onPointerLeave: () => onLeave(),
    });
  }, [register, pageIndex, onMove, onLeave]);

  const here = peers.filter((p) => p.cursor && p.cursor.page === pageIndex);
  if (!here.length) return null;
  return (
    <div className="cpdf__cursors" style={{ position: 'absolute', inset: 0, pointerEvents: 'none', overflow: 'hidden' }} aria-hidden="true">
      {here.map((p) => (
        <div
          key={p.clientId}
          className="cpdf__cursor"
          data-testid="remote-cursor"
          style={{ position: 'absolute', left: `${p.cursor!.x * 100}%`, top: `${p.cursor!.y * 100}%`, color: p.color || '#4658ff' }}
        >
          <svg width="15" height="18" viewBox="0 0 15 18" fill="currentColor" aria-hidden="true">
            <path d="M1 1l4 15 2.5-5.5L13 8z" stroke="#fff" strokeWidth="1" />
          </svg>
          <span className="cpdf__cursor-label" style={{ background: p.color || '#4658ff' }}>
            {p.name}
          </span>
        </div>
      ))}
    </div>
  );
}

/* ── Read-only sticky-note popup shown on the page when a comment is selected
   (used in View mode for reading). Editing happens in the properties panel —
   EmbedPDF's selection-menu container can't host a focusable textarea. ────── */
type NoteObj = { id: string; pageIndex: number; contents?: string };
function StickyComment({ note }: { note: NoteObj }) {
  const text = (note.contents ?? '').trim();
  return (
    <div className="cpdf__sticky" onPointerDown={(e) => e.stopPropagation()}>
      <div className="cpdf__sticky-head">
        <Icon name="note" size={14} />
        Comment
      </div>
      <div className="cpdf__sticky-body" data-empty={text ? undefined : 'true'}>
        {text || 'No comment yet'}
      </div>
    </div>
  );
}

/* ── Redaction confirm: says exactly what each method does ─────────────────
   "Remove text" is char-level: only the glyphs under each mark leave the file
   (the rest of the line stays real text); a page the engine can't prove clean
   is flattened automatically. Undo works in this session until you download. */
function RedactConfirm({
  count,
  pages,
  mode,
  onMode,
  busy,
  onCancel,
  onApply,
}: {
  count: number;
  pages: number;
  mode: 'text' | 'flatten';
  onMode: (m: 'text' | 'flatten') => void;
  busy: boolean;
  onCancel: () => void;
  onApply: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  useModalDialog(ref, { onClose: onCancel, busy, initialFocus: cancelRef });
  const s = (n: number) => (n === 1 ? '' : 's');
  return (
    <div className="cpdf__scrim" role="presentation" onClick={() => !busy && onCancel()}>
      <div ref={ref} className="cpdf__confirm" role="dialog" aria-modal="true" aria-label="Apply redactions" onClick={(e) => e.stopPropagation()}>
        <div className="cpdf__confirm-head">
          <span className="cpdf__confirm-icon"><Icon name="redact" size={22} /></span>
          <h2 className="cpdf__confirm-title">Apply redactions?</h2>
        </div>
        <div className="cpdf__redact-modes" role="radiogroup" aria-label="Redaction method">
          <button
            type="button"
            role="radio"
            aria-checked={mode === 'text'}
            data-testid="redact-mode-text"
            className={`cpdf__btn${mode === 'text' ? ' cpdf__btn--active' : ''}`}
            onClick={() => onMode('text')}
          >
            Remove text
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={mode === 'flatten'}
            data-testid="redact-mode-flatten"
            className={`cpdf__btn${mode === 'flatten' ? ' cpdf__btn--active' : ''}`}
            onClick={() => onMode('flatten')}
          >
            Flatten (images)
          </button>
        </div>
        <p className="cpdf__confirm-body">
          {mode === 'text' ? (
            <>
              Deletes the characters under {count} marked region{s(count)} from the file and blacks them out — only
              what each mark covers is removed; the rest of the page stays selectable, searchable text. If a page
              can’t be proven clean (unusual fonts or shared content), that page is{' '}
              <strong>flattened to an image</strong> instead, so nothing is left behind.
            </>
          ) : (
            <>
              Rebuilds the {pages} affected page{s(pages)} as images with the regions blacked out — removes{' '}
              <strong>everything</strong> under the marks (text, images, drawings). Text on {pages === 1 ? 'that page' : 'those pages'}{' '}
              is no longer selectable; other pages keep their text. Use this for images or drawings.
            </>
          )}{' '}
          You can undo ({keyLabel('⌘Z')}) while the document is open; once you download, the removed content isn’t in the saved file.
        </p>
        <div className="cpdf__confirm-acts">
          <button ref={cancelRef} type="button" className="cpdf__btn" onClick={onCancel} disabled={busy}>
            Cancel
          </button>
          <button type="button" className="cpdf__btn cpdf__btn--danger" data-dialog-primary onClick={onApply} disabled={busy}>
            {mode === 'text' ? 'Remove text & redact' : 'Flatten & redact'}
          </button>
        </div>
      </div>
    </div>
  );
}

/* ── Organize Pages: reorder/delete pages, then rebuild the doc (engine
   mergePages) and reload it (openDocumentBuffer). ─────────────────────────── */
/* ── Context menu (right-click · long-press · Shift+F10 / Menu key) ─────────
   Acrobat-style menus for selected text, an annotation, the page and a page
   thumbnail. Same menu items as everywhere else (MenuEntries), placed with the
   shared floating mechanism at the pointer, always inside the window. */
type CtxMenuState = { x: number; y: number; label: string; entries: MenuEntry[]; returnFocus?: HTMLElement | null };
function ContextMenu({ menu, onClose }: { menu: CtxMenuState; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    placeFloating(el, { left: menu.x, top: menu.y, width: 0, height: 0 }, windowBox(), { prefer: 'below', align: 'start', gap: 2 });
    el.style.visibility = 'visible';
    el.querySelector<HTMLElement>('[role^="menuitem"]:not([disabled])')?.focus();
  }, [menu]);
  useEffect(() => {
    const close = () => onClose();
    const onDown = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) onClose(); };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose(); menu.returnFocus?.focus(); }
      else if (e.key === 'Tab') { e.preventDefault(); onClose(); menu.returnFocus?.focus(); }
    };
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', close);
    window.addEventListener('blur', close);
    return () => {
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', close);
      window.removeEventListener('blur', close);
    };
  }, [onClose, menu]);
  const onMenuKey = (e: React.KeyboardEvent) => {
    const items = Array.from(ref.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]:not([disabled])') ?? []);
    const i = items.indexOf(document.activeElement as HTMLElement);
    const to = e.key === 'ArrowDown' ? (i + 1) % items.length : e.key === 'ArrowUp' ? (i - 1 + items.length) % items.length : e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : -1;
    if (to < 0) return;
    e.preventDefault();
    items[to]?.focus();
  };
  return createPortal(
    <div
      ref={ref}
      className="cpdf__menu cpdf__ctxmenu"
      role="menu"
      aria-label={menu.label}
      data-testid="context-menu"
      onKeyDown={onMenuKey}
      onContextMenu={(e) => e.preventDefault()}
      style={{ position: 'fixed', left: menu.x, top: menu.y, visibility: 'hidden' }}
    >
      <MenuEntries entries={menu.entries} onPicked={() => { onClose(); setFocusReturn(menu.returnFocus ?? null); }} />
    </div>,
    document.body,
  );
}

type TextGeo = { runs: { rect: { x: number; y: number; width: number; height: number }; charStart: number; glyphs: { x: number; y: number; width: number; height: number }[] }[] };
/** Index of the glyph under a page point (page units, top-left), with a little
 *  slack for a fingertip. -1 when the point isn't on text. */
function glyphIndexAt(geo: TextGeo, pt: { x: number; y: number }, slack = 3): number {
  let best = -1;
  let bestD = Infinity;
  for (const run of geo.runs) {
    const r = run.rect;
    if (pt.y < r.y - slack || pt.y > r.y + r.height + slack || pt.x < r.x - slack || pt.x > r.x + r.width + slack) continue;
    run.glyphs.forEach((g, i) => {
      if (!(g.width > 0)) return;
      const dx = pt.x < g.x ? g.x - pt.x : pt.x > g.x + g.width ? pt.x - g.x - g.width : 0;
      const dy = pt.y < g.y ? g.y - pt.y : pt.y > g.y + g.height ? pt.y - g.y - g.height : 0;
      const d = dx + dy;
      if (d <= slack && d < bestD) { bestD = d; best = run.charStart + i; }
    });
  }
  return best;
}

/** Long-press (touch) → context menu at the finger, cancelled by a move. */
function useLongPress(open: (x: number, y: number, target: EventTarget | null) => void) {
  const timer = useRef<number | null>(null);
  const start = useRef<{ x: number; y: number } | null>(null);
  const cancel = () => { if (timer.current != null) window.clearTimeout(timer.current); timer.current = null; start.current = null; };
  return {
    onPointerDown: (e: React.PointerEvent) => {
      if (e.pointerType !== 'touch') return;
      cancel();
      start.current = { x: e.clientX, y: e.clientY };
      const target = e.target;
      timer.current = window.setTimeout(() => { if (start.current) open(start.current.x, start.current.y, target); cancel(); }, 550);
    },
    onPointerMove: (e: React.PointerEvent) => {
      if (start.current && Math.hypot(e.clientX - start.current.x, e.clientY - start.current.y) > 10) cancel();
    },
    onPointerUp: cancel,
    onPointerCancel: cancel,
  };
}

/** Bytes for an ordered page subset, with extra rotation applied on top of each
 *  page's own /Rotate (Organize + the thumbnail context menu). Built from the
 *  current document (annotations + form values included) with `assemblePdf`, so
 *  the form, bookmarks, named destinations, page labels, attachments, layers,
 *  tags and metadata survive — the old engine `mergePages` (PDFium
 *  FPDF_ImportPages into a NEW document) kept only the pages (FUN-27). */
type SaveAsCopy = () => { toPromise: () => Promise<ArrayBuffer | undefined | null> };
async function buildPageSet(saveAsCopy: SaveAsCopy, list: { src: number; rot: number }[]): Promise<Uint8Array> {
  const ab = await saveAsCopy().toPromise();
  if (!ab) throw new Error('The document could not be read.');
  const { PDFDocument } = await import('pdf-lib');
  const { assembleBytes } = await import('../tools/preserve.ts');
  const src = await PDFDocument.load(new Uint8Array(ab), { updateMetadata: false, ignoreEncryption: true });
  const r = await assembleBytes([src], list.map((it) => ({ source: 0, page: it.src, rotate: it.rot })));
  return r.bytes;
}

type MergeEngine = {
  mergePages: (configs: { docId: string; pageIndices: number[] }[]) => { toPromise: () => Promise<{ content: ArrayBuffer }> };
} | null | undefined;
function OrganizeOverlay({
  documentId,
  totalPages,
  onClose,
  onApplied,
  onDocumentReplaced,
}: {
  documentId: string;
  totalPages: number;
  onClose: () => void;
  onApplied?: () => void;
  onDocumentReplaced?: (bytes: Uint8Array) => void;
}) {
  // Page grid (Acrobat / PDF Expert / Preview pattern): drag to reorder (the
  // whole selection moves as a block), click / ⌘-click / ⇧-click to select,
  // rotate / delete / extract the selection, full keyboard support. Nothing is
  // written until Apply.
  type Item = { src: number; rot: 0 | 90 | 180 | 270 };
  const { provides: docCap } = useDocumentManagerCapability();
  const { provides: exportCap } = useExportCapability();
  const [items, setItems] = useState<Item[]>(() => Array.from({ length: totalPages }, (_, i) => ({ src: i, rot: 0 })));
  const [sel, setSel] = useState<Set<number>>(new Set()); // selected by src index
  const [anchor, setAnchor] = useState<number | null>(null); // position for ⇧-range
  const [focusPos, setFocusPos] = useState(0);
  const [dragOver, setDragOver] = useState<number | null>(null); // insertion position
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const dragging = useRef<number[] | null>(null);
  // Leaving with unapplied changes asks first (in-app, never window.confirm).
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const changed = items.length !== totalPages || items.some((it, i) => it.src !== i || it.rot !== 0);
  const requestClose = () => { if (busy) return; if (changed) setConfirmDiscard(true); else onClose(); };
  useModalDialog(dialogRef, { onClose: requestClose, busy });
  useEffect(() => {
    gridRef.current?.querySelector<HTMLElement>(`[data-pos="${focusPos}"]`)?.focus();
  }, [focusPos, items.length]);

  const selected = items.filter((it) => sel.has(it.src));
  const targets = (pos?: number) => (sel.size ? items.filter((it) => sel.has(it.src)).map((it) => it.src) : pos !== undefined && items[pos] ? [items[pos].src] : []);

  const pick = (pos: number, e: { metaKey?: boolean; ctrlKey?: boolean; shiftKey?: boolean }) => {
    const src = items[pos].src;
    setFocusPos(pos);
    if (e.shiftKey && anchor !== null) {
      const [lo, hi] = [Math.min(anchor, pos), Math.max(anchor, pos)];
      setSel(new Set(items.slice(lo, hi + 1).map((it) => it.src)));
      return;
    }
    setAnchor(pos);
    if (e.metaKey || e.ctrlKey) {
      setSel((cur) => { const n = new Set(cur); if (n.has(src)) n.delete(src); else n.add(src); return n; });
    } else {
      setSel(new Set([src]));
    }
  };
  // Move the given pages (by src) as a block so they land before `to`.
  const moveTo = (srcs: number[], to: number) => {
    setItems((cur) => {
      const moving = cur.filter((it) => srcs.includes(it.src));
      const before = cur.slice(0, to).filter((it) => !srcs.includes(it.src)).length;
      const rest = cur.filter((it) => !srcs.includes(it.src));
      const next = [...rest.slice(0, before), ...moving, ...rest.slice(before)];
      setFocusPos(before);
      return next;
    });
  };
  const rotate = (srcs: number[], by: 90 | -90) =>
    setItems((cur) => cur.map((it) => (srcs.includes(it.src) ? { ...it, rot: ((it.rot + by + 360) % 360) as Item['rot'] } : it)));
  const remove = (srcs: number[]) => {
    if (!srcs.length) return;
    if (srcs.length >= items.length) { setStatus('A PDF needs at least one page.'); return; }
    setItems((cur) => cur.filter((it) => !srcs.includes(it.src)));
    setSel(new Set());
    setFocusPos((p) => Math.max(0, Math.min(p, items.length - srcs.length - 1)));
    setStatus(`${srcs.length} page${srcs.length === 1 ? '' : 's'} removed`);
  };

  // Bytes for an ordered subset, with per-page rotation applied on top of the
  // page's own /Rotate.
  const build = async (list: Item[]): Promise<Uint8Array> => {
    if (!exportCap) throw new Error('export not ready');
    return buildPageSet(() => exportCap.saveAsCopy(), list);
  };
  const apply = async () => {
    if (!exportCap || !docCap || !items.length) return;
    setBusy(true);
    setStatus(null);
    try {
      const bytes = await build(items);
      if (onDocumentReplaced) onDocumentReplaced(bytes);
      else await docCap.openDocumentBuffer({ buffer: bytes.buffer as ArrayBuffer, name: 'organized.pdf', autoActivate: true }).toPromise();
      onApplied?.();
      onClose();
    } catch {
      setStatus("Couldn't apply the page changes. Try again.");
      setBusy(false);
    }
  };
  const extract = async () => {
    if (!selected.length) return;
    setBusy(true);
    try {
      const bytes = await build(selected);
      const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'application/pdf' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = `pages-${selected.map((it) => it.src + 1).join('-').slice(0, 40)}.pdf`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      setStatus(`Extracted ${selected.length} page${selected.length === 1 ? '' : 's'} to a new PDF`);
    } catch {
      setStatus("Couldn't extract those pages.");
    }
    setBusy(false);
  };

  const onCellKey = (e: React.KeyboardEvent, pos: number) => {
    const cols = Math.max(1, Math.round((gridRef.current?.clientWidth ?? 1) / ((gridRef.current?.firstElementChild as HTMLElement | null)?.offsetWidth || 1)));
    const step = ({ ArrowLeft: -1, ArrowRight: 1, ArrowUp: -cols, ArrowDown: cols } as Record<string, number>)[e.key];
    if (step !== undefined) {
      e.preventDefault();
      const to = Math.max(0, Math.min(items.length - 1, pos + step));
      if (e.altKey) moveTo(targets(pos), step > 0 ? to + 1 : to); // ⌥+arrow moves the page(s)
      else if (e.shiftKey) pick(to, { shiftKey: true });
      else setFocusPos(to);
    } else if (e.key === ' ' || e.key === 'Enter') {
      e.preventDefault();
      pick(pos, { metaKey: true });
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      remove(targets(pos));
    } else if (e.key.toLowerCase() === 'r') {
      e.preventDefault();
      rotate(targets(pos), e.shiftKey ? -90 : 90);
    } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'a') {
      e.preventDefault();
      setSel(new Set(items.map((it) => it.src)));
    }
  };

  const n = sel.size;
  return (
    <div ref={dialogRef} className="cpdf__organize" role="dialog" aria-modal="true" aria-label="Organize pages">
      <div className="cpdf__organize-bar">
        <span className="cpdf__organize-title">Organize pages</span>
        <span className="cpdf__organize-hint" role="status" aria-live="polite">
          {status ?? (n ? `${n} of ${items.length} selected` : `${items.length} page${items.length === 1 ? '' : 's'} · drag to reorder, click to select · then Apply changes`)}
        </span>
        <div className="cpdf__organize-tools" role="toolbar" aria-label="Page actions">
          <ToolBtn icon="check" label="Select all" title="Select all (⌘A)" onClick={() => setSel(n === items.length ? new Set() : new Set(items.map((it) => it.src)))} labelled />
          <ToolBtn icon="rotate-left" label="Rotate left" title="Rotate selected pages left (⇧R)" disabled={!n} onClick={() => rotate([...sel], -90)} />
          <ToolBtn icon="rotate" label="Rotate right" title="Rotate selected pages right (R)" disabled={!n} onClick={() => rotate([...sel], 90)} />
          <ToolBtn icon="file-plus" label="Extract" title="Save the selected pages as a new PDF" disabled={!n || busy} onClick={() => void extract()} labelled />
          <ToolBtn icon="trash" label="Delete" title="Delete selected pages (Delete)" disabled={!n} onClick={() => remove([...sel])} labelled />
        </div>
        <div className="cpdf__organize-acts">
          <button type="button" className="cpdf__btn" onClick={requestClose} disabled={busy}>
            Cancel
          </button>
          <button type="button" className="cpdf__btn cpdf__btn--primary" onClick={apply} disabled={busy || !items.length}>
            {busy ? 'Applying…' : 'Apply changes'}
          </button>
        </div>
      </div>
      <div
        ref={gridRef}
        className="cpdf__organize-grid"
        role="listbox"
        aria-multiselectable="true"
        aria-label="Pages — arrows to move focus, Space to select, Alt+arrows to move, R to rotate, Delete to remove"
        onDragLeave={(e) => { if (!gridRef.current?.contains(e.relatedTarget as Node)) setDragOver(null); }}
      >
        {items.map((it, pos) => {
          const isSel = sel.has(it.src);
          return (
            <div
              key={it.src}
              data-pos={pos}
              role="option"
              aria-selected={isSel}
              aria-label={`Page ${pos + 1}${it.src !== pos ? ` (was ${it.src + 1})` : ''}${it.rot ? `, rotated ${it.rot}°` : ''}`}
              tabIndex={pos === focusPos ? 0 : -1}
              className="cpdf__organize-cell"
              data-selected={isSel ? 'true' : undefined}
              data-drop={dragOver === pos ? 'before' : dragOver === pos + 1 && pos === items.length - 1 ? 'after' : undefined}
              draggable
              onClick={(e) => pick(pos, e)}
              onKeyDown={(e) => onCellKey(e, pos)}
              onDragStart={(e) => {
                const block = isSel ? [...sel] : [it.src];
                if (!isSel) setSel(new Set([it.src]));
                dragging.current = block;
                e.dataTransfer.effectAllowed = 'move';
                e.dataTransfer.setData('text/plain', String(it.src));
              }}
              onDragOver={(e) => {
                if (!dragging.current) return;
                e.preventDefault();
                const r = e.currentTarget.getBoundingClientRect();
                setDragOver(e.clientX > r.left + r.width / 2 ? pos + 1 : pos);
              }}
              onDrop={(e) => {
                e.preventDefault();
                if (dragging.current && dragOver !== null) moveTo(dragging.current, dragOver);
                dragging.current = null;
                setDragOver(null);
              }}
              onDragEnd={() => { dragging.current = null; setDragOver(null); }}
            >
              <div className="cpdf__organize-thumb">
                <div className="cpdf__organize-rot" style={{ transform: `rotate(${it.rot}deg)` }}>
                  <LazyRender root={gridRef}>
                    <RenderLayer documentId={documentId} pageIndex={it.src} scale={0.5} aria-label={`Page ${it.src + 1}`} />
                  </LazyRender>
                </div>
                {isSel && (
                  <span className="cpdf__organize-check" aria-hidden="true">
                    <Icon name="check" size={16} />
                  </span>
                )}
              </div>
              <span className="cpdf__organize-num">{pos + 1}</span>
            </div>
          );
        })}
      </div>
      {confirmDiscard && (
        <ConfirmDialog
          title="Discard page changes?"
          confirmLabel="Discard changes"
          cancelLabel="Keep editing"
          danger
          onCancel={() => setConfirmDiscard(false)}
          onConfirm={() => { setConfirmDiscard(false); onClose(); }}
        >
          Your reordering, rotation and deletions haven’t been applied to the document yet.
        </ConfirmDialog>
      )}
    </div>
  );
}

/* Mount `children` only while near the scroll viewport (and keep them once
   seen). The organize grid used to render EVERY page bitmap up front — 500
   page renders queued on the engine for a 500-page document, starving the main
   viewer; now only the visible rows (+ one screen of margin) render. */
function LazyRender({ root, children }: { root: React.RefObject<HTMLElement>; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || seen) return;
    if (typeof IntersectionObserver === 'undefined') { setSeen(true); return; }
    const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) { setSeen(true); io.disconnect(); } }, { root: root.current, rootMargin: '100% 0px' });
    io.observe(el);
    return () => io.disconnect();
  }, [root, seen]);
  return <div ref={ref} style={{ width: '100%', height: '100%' }}>{seen ? children : null}</div>;
}

/* ── E-signature: draw or type a signature, then place it on the page ─────────
   The pads emit a field definition (ink for draw, image-stamp for type) via
   onResult; "Add signature" stores it (addEntry) and activates placement — the
   signature plugin turns that into the signatureStamp/signatureInk annotation
   tool, so the next click/drag on a page drops a real annotation that renders
   through the AnnotationLayer (and bakes into the PDF on Download/export). */
const SIG_INK_COLORS = ['#1a3b8c', '#1f2430', '#0a6b3b'];
const SIG_FONTS = [
  { label: 'Signature', family: '"Brush Script MT","Segoe Script",cursive' },
  { label: 'Formal', family: 'Georgia,"Times New Roman",serif' },
  { label: 'Print', family: '"Helvetica Neue",Arial,sans-serif' },
];
/** Upload tab: a PNG/JPEG of a signature (Acrobat's "Image"), via the signature
 *  plugin's own upload hook (it sizes + previews the image). */
function SignatureUploadPad({ onResult, clearRef }: { onResult: (r: SignatureStampFieldDefinition | null) => void; clearRef: React.MutableRefObject<(() => void) | null> }) {
  const up = useSignatureUpload({ accept: 'image/png,image/jpeg', onResult });
  const [err, setErr] = useState('');
  clearRef.current = () => { up.clear(); setErr(''); };
  const take = (f: File | undefined) => {
    if (!f) return;
    if (!/^image\/(png|jpeg)$/.test(f.type)) { setErr('Choose a PNG or JPEG image of your signature.'); return; }
    setErr('');
    up.processFile(f);
  };
  return (
    <div
      className="cpdf__sigpad cpdf__sigupload"
      data-dragging={up.isDragging ? 'true' : undefined}
      onDragOver={(e) => { e.preventDefault(); up.handleDragOver(e.nativeEvent); }}
      onDragLeave={() => up.handleDragLeave()}
      onDrop={(e) => { e.preventDefault(); up.handleDragLeave(); take(e.dataTransfer.files[0]); }}
    >
      <input
        ref={(el) => { up.inputRef.current = el; }}
        type="file"
        accept="image/png,image/jpeg"
        hidden
        data-testid="sig-upload-input"
        onChange={(e) => { take(e.target.files?.[0]); e.target.value = ''; }}
      />
      {up.previewUrl ? (
        <img src={up.previewUrl} alt="Your signature image" className="cpdf__sigupload-img" />
      ) : (
        <button type="button" className="cpdf__btn" onClick={up.openFilePicker}>
          <Icon name="image" size={16} />
          Choose an image…
        </button>
      )}
      <span className="cpdf__sigupload-hint">{err || (up.previewUrl ? 'A transparent PNG looks best.' : 'Or drop a PNG or JPEG here.')}</span>
    </div>
  );
}

function SignatureModal({ documentId, owner, onClose }: { documentId: string; owner: string; onClose: () => void }) {
  const { provides: cap } = useSignatureCapability();
  const [saved, setSaved] = useState(() => loadSavedSignature(owner));
  const [tab, setTab] = useState<'saved' | 'draw' | 'type' | 'upload'>(() => (saved ? 'saved' : 'draw'));
  const [draw, setDraw] = useState<SignatureInkFieldDefinition | null>(null);
  const [typed, setTyped] = useState<SignatureStampFieldDefinition | null>(null);
  const [uploaded, setUploaded] = useState<SignatureStampFieldDefinition | null>(null);
  const [color, setColor] = useState(SIG_INK_COLORS[0]);
  const [font, setFont] = useState(SIG_FONTS[0].family);
  const drawPadRef = useRef<SignatureDrawPadHandle | null>(null);
  const typePadRef = useRef<SignatureTypePadHandle | null>(null);
  const uploadClearRef = useRef<(() => void) | null>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const result = tab === 'saved' ? saved : tab === 'draw' ? draw : tab === 'type' ? typed : uploaded;

  // Shared modal behaviour (focus in, trap, Esc, restore to the opener).
  useModalDialog(dialogRef, { onClose, initialFocus: closeRef });

  const clear = () => {
    if (tab === 'draw') {
      drawPadRef.current?.clear();
      setDraw(null);
    } else if (tab === 'type') {
      typePadRef.current?.clear();
      setTyped(null);
    } else if (tab === 'upload') {
      uploadClearRef.current?.();
      setUploaded(null);
    }
  };
  const place = () => {
    if (!cap || !result) return;
    if (tab !== 'saved') saveSignature(owner, result); // one click next time
    const entryId = cap.addEntry({ signature: result });
    cap.forDocument(documentId).activateSignaturePlacement(entryId);
    onClose();
  };
  const sigTab = (id: typeof tab, icon: IconName, label: string) => (
    <button
      type="button"
      role="tab"
      aria-selected={tab === id}
      className="cpdf__sigtab"
      data-active={tab === id ? 'true' : undefined}
      onClick={() => setTab(id)}
    >
      <Icon name={icon} size={18} />
      {label}
    </button>
  );

  return (
    <div className="cpdf__scrim" role="presentation" onClick={onClose}>
      <div
        ref={dialogRef}
        className="cpdf__sigmodal"
        role="dialog"
        aria-modal="true"
        aria-label="Add a signature"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="cpdf__sigmodal-head">
          <span className="cpdf__sigmodal-title">Add your signature</span>
          <IconButton icon="close" label="Close" onClick={onClose} />
        </div>
        <div className="cpdf__sigtabs" role="tablist" aria-label="Signature type">
          {saved && sigTab('saved', 'sign', 'Saved')}
          {sigTab('draw', 'draw', 'Draw')}
          {sigTab('type', 'keyboard', 'Type')}
          {sigTab('upload', 'image', 'Image')}
        </div>

        <div className="cpdf__sigbody">
          {tab === 'saved' && saved ? (
            <div className="cpdf__sigpad cpdf__sigsaved" data-testid="sig-saved">
              <img src={saved.previewDataUrl} alt="Your saved signature" />
              <button
                type="button"
                className="cpdf__linkbtn"
                onClick={() => { forgetSignature(owner); setSaved(null); setTab('draw'); }}
              >
                Forget this signature
              </button>
            </div>
          ) : tab === 'upload' ? (
            <SignatureUploadPad onResult={setUploaded} clearRef={uploadClearRef} />
          ) : tab === 'draw' ? (
            <SignatureDrawPad
              padRef={(h) => (drawPadRef.current = h)}
              onResult={setDraw}
              strokeColor={color}
              strokeWidth={3}
              className="cpdf__sigpad"
            />
          ) : (
            <SignatureTypePad
              padRef={(h) => (typePadRef.current = h)}
              onResult={setTyped}
              fontFamily={font}
              fontSize={48}
              color={color}
              placeholder="Type your name"
              className="cpdf__sigpad"
            />
          )}
        </div>

        <div className="cpdf__sigopts" hidden={tab === 'saved' || tab === 'upload'}>
          <div className="cpdf__field">
            <span className="cpdf__field-label">Color</span>
            <div className="cpdf__swatches">
              {SIG_INK_COLORS.map((c) => (
                <button
                  key={c}
                  type="button"
                  className="cpdf__swatch"
                  data-active={c === color ? 'true' : undefined}
                  style={{ background: c }}
                  aria-label={`Ink color ${c}`}
                  aria-pressed={c === color}
                  onClick={() => setColor(c)}
                />
              ))}
              {(() => {
                const isCustom = !SIG_INK_COLORS.includes(color);
                return (
                  <label
                    className="cpdf__swatch cpdf__swatch--custom"
                    data-active={isCustom ? 'true' : undefined}
                    title="Custom ink color"
                    style={isCustom ? { background: color } : undefined}
                  >
                    <input
                      type="color"
                      aria-label="Custom ink color"
                      value={/^#[0-9a-fA-F]{6}$/.test(color) ? color : SIG_INK_COLORS[0]}
                      onChange={(e) => setColor(e.target.value)}
                    />
                  </label>
                );
              })()}
            </div>
          </div>
          {tab === 'type' && (
            <div className="cpdf__field">
              <span className="cpdf__field-label">Style</span>
              <div className="cpdf__widths">
                {SIG_FONTS.map((f) => (
                  <button
                    key={f.label}
                    type="button"
                    className="cpdf__opbtn"
                    data-active={f.family === font ? 'true' : undefined}
                    aria-pressed={f.family === font}
                    style={{ fontFamily: f.family }}
                    onClick={() => setFont(f.family)}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        <div className="cpdf__sigfoot">
          {tab !== 'saved' && (
            <button type="button" className="cpdf__btn" onClick={clear}>
              <Icon name="refresh" size={16} />
              Clear
            </button>
          )}
          <span style={{ flex: 1 }} />
          <button ref={closeRef} type="button" className="cpdf__btn" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="cpdf__btn cpdf__btn--primary" disabled={!result} onClick={place}>
            Add signature
          </button>
        </div>
      </div>
    </div>
  );
}

/** When a signature placement is armed, a banner tells the user to click a page
 *  to drop it (and offers a cancel). Driven by the signature plugin's active
 *  placement for this document. */
function PlacementBanner({ documentId }: { documentId: string }) {
  const placement = useActivePlacement(documentId);
  const { provides: cap } = useSignatureCapability();
  if (!placement) return null;
  return (
    <div className="cpdf__placebanner" role="status">
      <Icon name="sign" size={18} />
      <span>Click on a page to place your signature</span>
      <button type="button" className="cpdf__btn" onClick={() => cap?.forDocument(documentId).deactivatePlacement()}>
        Cancel
      </button>
    </div>
  );
}

/* ── Collab presence (remote peers) ───────────────────────────────────────── */
function PresenceStack({ peers }: { peers: Peer[] }) {
  const shown = peers.slice(0, 5);
  const extra = peers.length - shown.length;
  return (
    <div
      className="cpdf__presence"
      role="group"
      aria-label={`${peers.length} collaborator${peers.length === 1 ? '' : 's'} online`}
    >
      {shown.map((p) => {
        const label = p.page ? `${p.name} · page ${p.page}` : p.name;
        return (
          <span
            key={p.clientId}
            className="cpdf__presence-avatar"
            title={label}
            aria-label={label}
            style={{ background: p.color ?? 'var(--color-accent, #2563eb)' }}
          >
            {initials(p.name)}
          </span>
        );
      })}
      {extra > 0 && (
        <span className="cpdf__presence-avatar cpdf__presence-more" title={`${extra} more`}>+{extra}</span>
      )}
    </div>
  );
}

/* ── Collab suggestions (pending Suggest-mode proposals) ──────────────────── */
function SuggestionsPanel({
  suggestions,
  onAccept,
  onReject,
}: {
  suggestions: AnnotationData[];
  onAccept: (id: string) => void;
  onReject: (id: string) => void;
}) {
  return (
    <aside
      className="cpdf__suggestions"
      aria-label={`${suggestions.length} pending suggestion${suggestions.length === 1 ? '' : 's'}`}
    >
      <div className="cpdf__suggestions-head">
        <Icon name="suggest" size={16} />
        <span>Suggestions ({suggestions.length})</span>
      </div>
      <ul className="cpdf__suggestions-list">
        {suggestions.map((s) => (
          <li key={s.id} className="cpdf__suggestion">
            <div className="cpdf__suggestion-meta">
              <span className="cpdf__suggestion-type">{s.type}</span>
              <span className="cpdf__suggestion-sub">
                {s.author || 'someone'} · p.{(s.page ?? 0) + 1}
              </span>
            </div>
            <div className="cpdf__suggestion-actions">
              <button
                type="button"
                className="cpdf-iconbtn"
                title="Accept suggestion"
                aria-label={`Accept ${s.type} suggestion`}
                onClick={() => onAccept(s.id)}
              >
                <Icon name="check" size={16} />
              </button>
              <button
                type="button"
                className="cpdf-iconbtn"
                title="Reject suggestion"
                aria-label={`Reject ${s.type} suggestion`}
                onClick={() => onReject(s.id)}
              >
                <Icon name="trash" size={16} />
              </button>
            </div>
          </li>
        ))}
      </ul>
    </aside>
  );
}

/* ── The viewer ───────────────────────────────────────────────────────────── */
type AnnoSelectionMenu = NonNullable<React.ComponentProps<typeof AnnotationLayer>['selectionMenu']>;
const ANNO_LAYER_STYLE = { position: 'absolute', inset: 0 } as const;
/** One page's annotation layer, memoised: with 2,000 annotations every
 *  re-render of a page's layer re-renders all of its annotation components, so
 *  only re-render when this page's own inputs change (the layer still updates
 *  itself on annotation state changes via its internal subscription). */
const PageAnnotationLayer = memo(function PageAnnotationLayer({ documentId, pageIndex, selectionMenu }: { documentId: string; pageIndex: number; selectionMenu: AnnoSelectionMenu; menuKey: string }) {
  return (
    <AnnotationLayer
      documentId={documentId}
      pageIndex={pageIndex}
      style={ANNO_LAYER_STYLE}
      data-annotation-layer=""
      annotationRenderers={formRenderers}
      selectionOutline={SELECTION_OUTLINE}
      groupSelectionOutline={GROUP_OUTLINE}
      resizeUI={RESIZE_UI}
      vertexUI={RESIZE_UI}
      rotationUI={ROTATION_UI}
      selectionMenu={selectionMenu}
    />
  );
});

/** Which page indexes are within `margin` pages of the viewport. Re-renders the
 *  caller only when that range changes (not on every scroll tick). Until the
 *  first scroll metrics arrive every page counts as near. */
function useNearPages(documentId: string, margin: number): (pageIndex: number) => boolean {
  const { provides: scrollCap } = useScrollCapability();
  const [range, setRange] = useState<[number, number] | null>(null);
  useEffect(() => {
    setRange(null);
    if (!scrollCap) return;
    const apply = (visible: number[] | undefined) => {
      if (!visible?.length) return;
      let lo = Infinity;
      let hi = -Infinity;
      for (const n of visible) {
        if (n < lo) lo = n;
        if (n > hi) hi = n;
      }
      // visiblePages are 1-based page numbers.
      const next: [number, number] = [lo - 1 - margin, hi - 1 + margin];
      setRange((cur) => (cur && cur[0] === next[0] && cur[1] === next[1] ? cur : next));
    };
    const reread = () => {
      try {
        apply(scrollCap.forDocument(documentId).getMetrics().visiblePages);
      } catch {
        /* not laid out yet */
      }
    };
    reread();
    // A relayout without a scroll (rotate, spread, zoom, page ops) changes which
    // pages are on screen too — re-read once the new layout has settled.
    let raf = 0;
    const rereadSoon = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => { raf = requestAnimationFrame(reread); });
    };
    const offs = [
      scrollCap.onScroll((e) => {
        if (e.documentId === documentId) apply(e.metrics?.visiblePages);
      }),
      scrollCap.onLayoutChange((e) => { if (e.documentId === documentId) rereadSoon(); }),
      scrollCap.onLayoutReady((e) => { if (e.documentId === documentId) rereadSoon(); }),
    ];
    return () => {
      cancelAnimationFrame(raf);
      offs.forEach((off) => off());
    };
  }, [scrollCap, documentId, margin]);
  return useCallback((i: number) => !range || (i >= range[0] && i <= range[1]), [range]);
}

export function Viewer({
  sessionId = 'default',
  documentId,
  mode,
  onModeChange,
  apiRef,
  onEdited,
  onDocumentReplaced,
  onDocumentUpdated,
  onUndo,
  onRedo,
  hostHistory,
  onHistoryChange,
  collab,
  identity,
  engine,
  actions = [],
  writeMode = 'edit',
  modes = ['view', 'suggest', 'edit'],
  headerStart,
  headerTitle,
  headerEnd,
  initialTask = 'read',
  initialCommand,
  onStarted,
  aiPanel,
  initialViewState,
}: {
  /** Editing session — stable across in-place reloads (solo comments live here). */
  sessionId?: string;
  documentId: string;
  mode: Mode;
  onModeChange?: (m: Mode) => void;
  apiRef?: MutableRefObject<CasualPdfApi | null>;
  onEdited?: () => void;
  onDocumentReplaced?: (bytes: Uint8Array, previous?: Uint8Array, earlier?: Uint8Array[]) => void;
  onDocumentUpdated?: (bytes: Uint8Array, previous?: Uint8Array, earlier?: Uint8Array[]) => void;
  onUndo?: () => void;
  onRedo?: () => void;
  hostHistory?: { canUndo: boolean; canRedo: boolean };
  onHistoryChange?: (h: { canUndo: boolean; canRedo: boolean }) => void;
  collab?: CollabConfig;
  identity?: Identity;
  engine?: MergeEngine;
  actions?: TaskAction[];
  /** Mode a tool pick in View switches to; null = read-only role. */
  writeMode?: 'edit' | 'suggest' | null;
  modes?: readonly Mode[];
  headerStart?: ReactNode;
  /** Host's document name block — centred in the top bar (Acrobat). */
  headerTitle?: ReactNode;
  headerEnd?: ReactNode;
  initialTask?: TaskId;
  initialCommand?: string;
  onStarted?: () => void;
  /** Host-rendered "Ask AI" panel, shown as a tab of the right panel. */
  aiPanel?: ReactNode;
  /** View to restore on the first document (host remount carry-over). */
  initialViewState?: Partial<ViewState>;
}) {
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchFocusTick, setSearchFocusTick] = useState(0);
  // Open find — or, already open, bring focus back to it with the query selected.
  const openFind = useCallback(() => { setSearchOpen(true); setSearchFocusTick((t) => t + 1); }, []);
  // Task dock (find, redaction, text edit, eraser… bars) sits above the pages.
  // When it grows or shrinks, scroll the pages by the same amount so what is
  // under the pointer doesn't jump (UXD-20) — before paint, so no flicker.
  const [dockEl, dockRef] = useState<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!dockEl || typeof ResizeObserver === 'undefined') return;
    let h = dockEl.offsetHeight;
    const ro = new ResizeObserver(() => {
      const nh = dockEl.offsetHeight;
      const d = nh - h;
      h = nh;
      if (!d) return;
      const vp = dockEl.parentElement?.querySelector<HTMLElement>('.cpdf__viewport');
      if (vp) vp.scrollTop += d;
    });
    ro.observe(dockEl);
    return () => ro.disconnect();
  }, [dockEl]);
  const [rightPanel, setRightPanel] = useState<RightPanel>(() => initialViewState?.rightPanel ?? null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [leftPanel, setLeftPanel] = useState<LeftPanel>(() => initialViewState?.leftPanel ?? null);
  // Acrobat's left "All tools" panel: null = closed, 'all' = the list, else a
  // tool's contextual panel. Open by default on wide editors (Acrobat does);
  // the user's open/closed choice is remembered per browser.
  const [toolsPanel, setToolsPanelState] = useState<string | null>(() => {
    let saved: string | null = null;
    try { saved = window.localStorage.getItem(TOOLS_PANEL_KEY); } catch { /* storage blocked */ }
    if (saved === 'closed') return null;
    if (saved === 'open') return 'all';
    return typeof window !== 'undefined' && window.innerWidth >= 1200 ? 'all' : null;
  });
  const rootRef = useRef<HTMLDivElement>(null);
  const phone = usePhone(rootRef);
  const setToolsPanel = useCallback((v: string | null) => {
    setToolsPanelState(v);
    try { window.localStorage.setItem(TOOLS_PANEL_KEY, v ? 'open' : 'closed'); } catch { /* not persisted */ }
  }, []);
  // Scroll direction is the user's choice, not per-document: it lives here (not
  // in the view bar) so an in-place document swap can re-apply it.
  const [scrollDir, setScrollDir] = useState<'vertical' | 'horizontal'>(() => initialViewState?.scroll ?? 'vertical');
  // Pending comment anchor captured from a text selection (page + rect in page
  // points) → the next comment posted in the panel anchors to it, not the page.
  const [commentAnchor, setCommentAnchor] = useState<{ page: number; rect: [number, number, number, number] } | null>(null);
  // Thread to scroll to + highlight in the panel (set when an on-page marker is clicked).
  const [commentFocus, setCommentFocus] = useState<string | null>(null);
  const [organizing, setOrganizing] = useState(false);
  const [signing, setSigning] = useState(false);
  const [pendingImage, setPendingImage] = useState<PendingImage | null>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const [redacting, setRedacting] = useState(false);
  const [redactions, setRedactions] = useState<RedactRect[]>([]);
  // Tier-2 text editing: `editBytes` is the current document bytes the PDFium
  // edit core operates on; set when the tool activates and after each commit.
  const [textEditing, setTextEditing] = useState(false);
  const [editBytes, setEditBytes] = useState<Uint8Array | null>(null);
  // Edit images (same session as text edits): the selected image object.
  const [imageSel, setImageSel] = useState<{ pageIndex: number; key: string } | null>(null);
  useEffect(() => { if (!textEditing) setImageSel(null); }, [textEditing]);
  // Stable per-page select callbacks (the image layer depends on them in effects).
  const selectImageOn = useRef<Record<number, (key: string | null) => void>>({}).current;
  // True once at least one text-edit commit has been made; triggers an
  // onDocumentReplaced call on exit so the text layer re-indexes.
  const [editBusy, setEditBusy] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const [editNote, setEditNote] = useState<string | null>(null);
  const [textRunsReady, setTextRunsReady] = useState(false);
  // Overlay-replace mode (docs/TEXT-EDITING.md, "Option A"): commit by covering
  // the old run + drawing new text on top (pure pdf-lib) instead of rewriting the
  // page content stream — no reflow/justification damage. Off by default (the
  // direct PDFium edit keeps the text searchable/selectable). Ref so the async
  // commit reads the latest value.
  const [overlayMode, setOverlayMode] = useState(false);
  const overlayModeRef = useRef(false);
  overlayModeRef.current = overlayMode;
  // Overlay "Secure (flatten)" sub-mode: rasterize the edited page so the covered
  // original text is truly removed (reuses the redaction flatten). Only meaningful
  // with overlayMode on. Trade-off: the edited page becomes an image.
  const [overlayBake, setOverlayBake] = useState(false);
  const overlayBakeRef = useRef(false);
  overlayBakeRef.current = overlayBake;
  // Refs for editBytes/editDirty so the mode→view teardown effect can read
  // current values without listing them as deps (which would re-run the effect
  // on every commit and wipe in-progress edits).
  const editBytesRef = useRef<Uint8Array | null>(null);
  // The document as it was when text editing began (annotations + form values
  // baked) — handed to the host as `previous` so version undo restores it.
  const editStartBytesRef = useRef<Uint8Array | null>(null);
  const editDirtyRef = useRef(false);
  const onDocumentReplacedRef = useRef(onDocumentReplaced);
  onDocumentReplacedRef.current = onDocumentReplaced;
  const onDocumentUpdatedRef = useRef(onDocumentUpdated);
  onDocumentUpdatedRef.current = onDocumentUpdated;
  // Monotonically increasing id for redaction marks — stable identity for React
  // keys and filter-by-id (avoids reference-equality issues after state updates).
  const redactIdCounter = useRef(0);
  const nextRedactId = () => { redactIdCounter.current += 1; return redactIdCounter.current; };
  // Per-session text-edit undo/redo stacks (one Uint8Array per commit, capped at 20).
  // Used by apiRef undo/redo when textEditing is true; cleared on exit.
  const textEditUndoStackRef = useRef<Uint8Array[]>([]);
  const textEditRedoStackRef = useRef<Uint8Array[]>([]);
  // Stable refs so apiRef callbacks always read the latest values without needing
  // them as useEffect deps (which would re-create the API object on every commit).
  const textEditingRef = useRef(false);
  textEditingRef.current = textEditing;
  const editBusyRef = useRef(false);
  editBusyRef.current = editBusy;

  // H-4: clear text-edit error/note when a NEW document is opened — but NOT on
  // the documentId changes that every in-session text-edit commit causes
  // (openDocumentBuffer), which would instantly wipe the note the commit just set
  // (font-substitution / residual / overlay disclosures). Guard on textEditing.
  useEffect(() => {
    if (textEditingRef.current) return;
    setEditError(null);
    setEditNote(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [documentId]);

  const [redactBusy, setRedactBusy] = useState(false);
  /** Success states shown in the tool panels ("Form saved — 12 fields"). */
  const [redactDone, setRedactDone] = useState<number | null>(null);
  const [formSaved, setFormSaved] = useState<number | null>(null);
  const [redactError, setRedactError] = useState<string | null>(null);
  const [confirmRedact, setConfirmRedact] = useState(false);
  // Redaction method (user decision 2026-07-06): 'text' = surgical — remove the
  // text under each region from the file + box it, keeping the rest of the page
  // as real text (auto-falls-back to flattening any page it can't cleanly clear);
  // 'flatten' = secure whole-page image (removes text/images/vectors — for
  // non-text content). Text is the common case, so it's the default.
  const [redactMode, setRedactMode] = useState<'text' | 'flatten'>('text');
  const toggleLeft = (p: 'thumbs' | 'outline' | 'comments' | 'signatures') => setLeftPanel((cur) => (cur === p ? null : p));
  const { provides: scrollProvides } = useScroll(documentId);
  const docScroll = useScrollState(documentId);
  const totalPages = docScroll.totalPages;
  // Zoom, position, rotation, spread and scroll direction survive every
  // in-place document swap (text edit, organize, redaction, form fill, OCR) and
  // — via getViewState/initialViewState — a host remount. See view-state.ts.
  const { getViewState } = useViewStateContinuity({ documentId, initial: initialViewState, scrollDir });
  const getViewStateRef = useRef(getViewState);
  // Latest command list for the imperative API (host menus read it on open).
  const commandsRef = useRef<Command[]>([]);
  getViewStateRef.current = getViewState;
  const panelsRef = useRef({ leftPanel, rightPanel });
  panelsRef.current = { leftPanel, rightPanel };
  const { provides: bookmarkCap } = useBookmarkCapability();

  const { state: anno, provides: annoApi } = useAnnotation(documentId);
  const { provides: annoCap } = useAnnotationCapability();
  // Properties opened BY a note (to type its text) closes again once nothing is
  // selected and no tool is armed — it doesn't squat 320 px (UXD-30). A panel
  // the user opened themselves stays.
  const autoPropsRef = useRef(false);
  const nothingPicked = !anno?.activeToolId && !(anno?.selectedUids?.length);
  useEffect(() => {
    if (!nothingPicked || !autoPropsRef.current) return;
    autoPropsRef.current = false;
    setRightPanel((cur) => (cur === 'props' ? null : cur));
  }, [nothingPicked]);
  // Opening the signature dialog puts any armed comment/draw tool down (UXD-21).
  useEffect(() => { if (signing && annoApi?.getActiveTool()) annoApi.setActiveTool(null); }, [signing, annoApi]);
  const { provides: formCap } = useFormCapability();
  // Live collaboration (no-op when `collab` is omitted): bind this document's
  // annotation plugin bidirectionally to a Yjs room + surface remote peers and
  // pending suggestions. The form capability powers co-filling AcroForm fields.
  const { peers, suggestions, acceptSuggestion, rejectSuggestion, setActivePage, setCursor, model: collabModel } = useCollab(
    (annoApi ?? undefined) as unknown as AnnotationCapabilityLike | undefined,
    documentId,
    collab,
    identity,
    mode,
    (formCap ?? undefined) as unknown as FormCapabilityLike | undefined,
  );
  // Threaded comments ride the shared Yjs doc when collab is on (sync peer→peer),
  // or a local per-document doc when solo. Same panel either way.
  // Keyed by the SESSION, not documentId: every in-place reload mints a new
  // documentId, and solo threads must survive those. A comment change counts as
  // an edit (unsaved dot, autosave, leave-page guard).
  const onEditedRef = useRef(onEdited);
  onEditedRef.current = onEdited;
  const onCommentChange = useCallback(() => { editGenRef.current += 1; onEditedRef.current?.(); }, []);
  const comments = useComments(sessionId, collabModel, identity?.name ?? 'You', onCommentChange);
  // Broadcast our current page to peers (presence "where"). No-op in solo mode.
  const currentPage = docScroll?.currentPage;
  useEffect(() => {
    if (currentPage) setActivePage(currentPage);
  }, [currentPage, setActivePage]);
  // Stable so CursorLayer doesn't re-register its pointer handler each render.
  const broadcastCursor = useCallback((page: number, x: number, y: number) => setCursor({ page, x, y }), [setCursor]);
  const clearCursor = useCallback(() => setCursor(null), [setCursor]);
  const { provides: selectionCap } = useSelectionCapability();
  const { provides: history } = useHistoryCapability();
  const { provides: exportCap } = useExportCapability();
  const { provides: renderCap } = useRenderCapability();
  const { provides: docCap } = useDocumentManagerCapability();
  // Request-to-sign workflow (rides the shared doc in collab, local when solo).
  const signingGetBytes = useCallback(async (): Promise<Uint8Array | null> => {
    if (!exportCap) return null;
    const ab = await exportCap.saveAsCopy().toPromise();
    return ab ? new Uint8Array(ab) : null;
  }, [exportCap]);
  const signingFlow = useSigning(documentId, collabModel, identity?.name ?? 'You', signingGetBytes);
  // Read aloud: page text comes from ONE export per document (cached), the
  // same extraction the AI grounding uses (extract.ts — reading-order runs).
  const readBytesRef = useRef<{ id: string; bytes: Promise<Uint8Array | null> } | null>(null);
  const readPageText = useCallback(async (pageIndex: number) => {
    if (!exportCap) return null;
    if (readBytesRef.current?.id !== documentId) {
      readBytesRef.current = { id: documentId, bytes: exportCap.saveAsCopy().toPromise().then((ab) => (ab ? new Uint8Array(ab) : null)) };
    }
    const bytes = await readBytesRef.current.bytes;
    if (!bytes) { readBytesRef.current = null; return null; }
    const { extractPageText } = await import('../extract');
    return extractPageText(bytes, pageIndex);
  }, [exportCap, documentId]);
  const readAloud = useReadAloud({
    documentId,
    totalPages,
    getPageText: readPageText,
    gotoPage: (i) => { if ((scrollProvides?.getMetrics()?.currentPage ?? 0) !== i + 1) scrollProvides?.scrollToPage({ pageNumber: i + 1 }); },
  });
  // Ref so text-edit undo/redo callbacks (defined in the apiRef effect) can
  // access the latest docCap without listing it as an effect dependency.
  const docCapRef = useRef(docCap);
  docCapRef.current = docCap;
  // Full-text search: one streaming controller per open document (see
  // search-controller.ts). A reload mints a new documentId → a fresh controller;
  // the old one is disposed (cancels its task, drops its cache + text index).
  const searchCtl = useMemo(
    () =>
      new SearchController(engine as unknown as SearchEngineLike, () => docCapRef.current?.getDocument(documentId) as unknown as { id: string; pages: { index: number }[] } | null),
    [engine, documentId],
  );
  useEffect(() => () => searchCtl.dispose(), [searchCtl]);
  // In-place reloads (text-edit exit, redaction, OCR, form fill, page tools, …)
  // open the new bytes as a NEW engine document and activate it. Close the one
  // it replaced, or every edit leaves a full copy of the PDF in the engine's
  // wasm memory for the rest of the session. Closing waits until the new
  // document has been active for a moment (in-flight renders / reads of the old
  // one drain first; the view-state snapshot is already captured live), and
  // never touches the document that is active when the timer fires. Undo/redo
  // keep bytes, not engine documents, so nothing needs the old one back.
  const liveDocIdRef = useRef(documentId);
  liveDocIdRef.current = documentId;
  const prevDocIdRef = useRef(documentId);
  useEffect(() => {
    const prev = prevDocIdRef.current;
    prevDocIdRef.current = documentId;
    if (prev === documentId) return;
    const timer = setTimeout(() => {
      const cap = docCapRef.current;
      if (!cap || prev === liveDocIdRef.current) return;
      try {
        if (cap.getActiveDocumentId() === prev || !cap.getDocumentState(prev)) return; // live, or already closed
        cap.closeDocument(prev).wait(() => {}, () => {});
      } catch {
        /* engine gone (unmount) — its destroy closes everything */
      }
    }, 1500);
    // No cleanup cancel: a quick follow-up swap must still close this one (the
    // timer's own guards keep the live document safe).
    void timer;
  }, [documentId]);
  // Diagnostics for the perf/leak budget (verify-perf.mjs): how many documents
  // the engine currently holds open.
  useEffect(() => {
    const g = globalThis as { __casualPdfDebug?: { openDocuments: () => number } };
    g.__casualPdfDebug = { openDocuments: () => docCapRef.current?.getDocumentCount() ?? 0 };
  }, []);
  // Refs so the imperative apiRef methods (below) read the latest scroll/bookmark
  // capabilities without rebuilding the API on every scroll-state change.
  const scrollProvidesRef = useRef(scrollProvides);
  scrollProvidesRef.current = scrollProvides;
  const bookmarkCapRef = useRef(bookmarkCap);
  bookmarkCapRef.current = bookmarkCap;
  const { provides: sigCap } = useSignatureCapability();
  const signaturePlacement = useActivePlacement(documentId);
  const hadPlacement = useRef(false);
  useEffect(() => {
    if (signaturePlacement) hadPlacement.current = true;
    else if (hadPlacement.current) { hadPlacement.current = false; markGuideDone('sign'); }
  }, [signaturePlacement]);
  const { rotation: viewRotation, provides: rotateApi } = useRotate(documentId);
  const { state: fs, provides: fsApi } = useFullscreen();
  // View capabilities for the command list (menus + ⌘K) — the same calls the
  // status bar makes, so every surface does exactly the same thing.
  const { state: zoomState, provides: zoomApi } = useZoom(documentId);
  const { spreadMode, provides: spreadApi } = useSpread(documentId);
  const { provides: scrollCap } = useScrollCapability();
  // Internal clipboard for copy/paste of annotations (stores annotation objects).
  const clipboardRef = useRef<Parameters<NonNullable<typeof annoApi>['createAnnotation']>[1][]>([]);
  const activeToolId = anno?.activeToolId ?? null;
  const { isPanning, provides: panApi } = usePan(documentId);
  const { provides: imCap } = useInteractionManagerCapability();
  const imCapRef = useRef(imCap);
  imCapRef.current = imCap;
  // Presentation mode: full screen is a clean reading view — hide editing chrome.
  const presenting = fs.isFullscreen;
  const editing = mode !== 'view' && !presenting;
  // ── Prepare a form (form authoring) — drafts live here until Save ─────────
  const pageSizePt = useCallback(
    (i: number) => (docCapRef.current?.getDocument(documentId)?.pages?.[i]?.size as { width: number; height: number } | undefined) ?? null,
    [documentId],
  );
  const fa = useFormAuthor(pageSizePt);
  const faRef = useRef(fa);
  faRef.current = fa;
  const [confirmFormDiscard, setConfirmFormDiscard] = useState(false);
  useFormAuthorKeys(fa, editing && fa.active, pageSizePt, isModalOpen);
  // Refs so the imperative apiRef handlers (below) see the current mode without
  // re-subscribing — used to auto-enter Edit when the AI proposes redaction marks
  // (RedactionLayer only renders while editing, so View would hide them).
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const onModeChangeRef = useRef(onModeChange);
  onModeChangeRef.current = onModeChange;
  // Text is selectable whenever no drawing tool is active — i.e. View mode and
  // the Select tool in Edit/Suggest (activeToolId === null) — plus while a
  // text-markup tool is active (highlight/underline/…). It's only OFF for the
  // shape/ink/text/note tools that own the drag to draw. The AnnotationLayer
  // sits on top and still captures clicks on existing annotations, so selecting
  // text (over glyphs) and selecting/moving annotations coexist.
  // SelectionLayer must be off while text-edit mode is active: the interaction
  // manager routes pointer events to SelectionLayer before they reach the
  // TextEditLayer's native button elements, causing "selecting a char" instead
  // of opening the inline editor on click.
  const textSelectable = (activeToolId === null || MARKUP_TOOLS.has(activeToolId)) && !redacting && !textEditing && !fa.active;

  // Selection mini-toolbar: turn the current text selection into a markup
  // annotation (one per page the selection spans), using the selection's
  // formatted rects, then clear the selection.
  const applyMarkup = (toolId: 'highlight' | 'underline' | 'strikeout', pick?: string) => {
    if (!annoApi || !selectionCap) return;
    // Marking up from a selection works in every mode (Firefox/Edge pattern):
    // in View it switches to the granted write mode, so the new mark is editable.
    ensureWrite();
    const subtype = MARKUP_SUBTYPE[toolId];
    const isHighlight = toolId === 'highlight';
    const color = pick ?? (isHighlight ? HIGHLIGHT_COLORS[0].c : '#e8453c');
    for (const s of selectionCap.getFormattedSelection(documentId) ?? []) {
      annoApi.createAnnotation(s.pageIndex, {
        type: subtype,
        id: genId(),
        pageIndex: s.pageIndex,
        rect: s.rect,
        segmentRects: s.segmentRects,
        strokeColor: color,
        opacity: isHighlight ? 0.4 : 1,
      } as Parameters<NonNullable<typeof annoApi>['createAnnotation']>[1]);
    }
    selectionCap.clear(documentId);
  };
  const copySelection = () => {
    selectionCap?.copyToClipboard(documentId);
    selectionCap?.clear(documentId);
  };
  // Anchor a comment to the current text selection: capture the first segment's
  // page + bounding rect (page points), open the Comments panel, clear selection.
  const commentSelection = () => {
    const sel = selectionCap?.getFormattedSelection(documentId) ?? [];
    if (!sel.length) return;
    ensureWrite();
    const s = sel[0];
    const r = s.rect as { origin: { x: number; y: number }; size: { width: number; height: number } };
    setCommentAnchor({
      page: s.pageIndex,
      rect: [r.origin.x, r.origin.y, r.origin.x + r.size.width, r.origin.y + r.size.height],
    });
    setRightPanel('comments');
    selectionCap?.clear(documentId);
  };

  // Undo/redo availability (annotation history, or the text-edit step stacks
  // while that tool is open) → the strip buttons + the host's Edit menu.
  const [viewerHist, setViewerHist] = useState({ canUndo: false, canRedo: false });
  const onHistoryChangeRef = useRef(onHistoryChange);
  onHistoryChangeRef.current = onHistoryChange;
  const historyRef = useRef(history);
  historyRef.current = history;
  const lastHistRef = useRef<{ canUndo: boolean; canRedo: boolean } | null>(null);
  const reportHistory = useCallback(() => {
    const te = textEditingRef.current;
    const form = faRef.current.active ? faRef.current : null;
    const h = {
      canUndo: form ? form.canUndo : te ? textEditUndoStackRef.current.length > 0 : historyRef.current?.canUndo() ?? false,
      canRedo: form ? form.canRedo : te ? textEditRedoStackRef.current.length > 0 : historyRef.current?.canRedo() ?? false,
    };
    const last = lastHistRef.current;
    if (last && last.canUndo === h.canUndo && last.canRedo === h.canRedo) return;
    lastHistRef.current = h;
    setViewerHist(h);
    onHistoryChangeRef.current?.(h);
  }, []);
  useEffect(() => {
    reportHistory();
    if (!history) return;
    return history.onHistoryChange(() => reportHistory());
  }, [history, documentId, textEditing, editBytes, reportHistory, fa.active, fa.canUndo, fa.canRedo]);

  // Undo / redo one text-or-image edit step (whole byte states; repaint every
  // page an edit has touched). Ref so the API, toasts and the layers share it.
  const editStepRef = useRef({ undo: () => {}, redo: () => {} });
  editStepRef.current = {
    undo: () => {
      if (!textEditingRef.current || editBusyRef.current || textEditUndoStackRef.current.length === 0) return;
      const curr = editBytesRef.current;
      const prev = textEditUndoStackRef.current.pop()!;
      if (curr) textEditRedoStackRef.current.push(curr);
      editBytesRef.current = prev; setEditBytes(prev);
      void repatchRef.current(prev);
      setEditNote(null);
      setEditError(null);
      reportHistory();
    },
    redo: () => {
      if (!textEditingRef.current || editBusyRef.current || textEditRedoStackRef.current.length === 0) return;
      const curr = editBytesRef.current;
      const next = textEditRedoStackRef.current.pop()!;
      if (curr) textEditUndoStackRef.current.push(curr);
      editBytesRef.current = next; setEditBytes(next);
      void repatchRef.current(next);
      setEditNote(null);
      setEditError(null);
      reportHistory();
    },
  };

  // Every edit bumps this (annotation / form events, text-edit commits, comments).
  const editGenRef = useRef(0);
  const mountedRef = useRef(true);
  useEffect(() => { mountedRef.current = true; return () => { mountedRef.current = false; }; }, []);
  const onUndoRef = useRef(onUndo);
  onUndoRef.current = onUndo;
  // "Undo" on the toast of an in-place document update (form fields saved,
  // bookmarks, redaction): it undoes exactly that update via the host's version
  // undo — and only while nothing else has happened since (same document, no
  // edits, no tool session that would take the ⌘Z instead). Otherwise disabled.
  const docUpdateUndo = (): ToastAction | undefined => {
    if (!onUndoRef.current) return undefined;
    const docAt = docCapRef.current?.getActiveDocumentId() ?? null;
    const genAt = editGenRef.current;
    return {
      label: 'Undo',
      valid: () =>
        mountedRef.current &&
        (docCapRef.current?.getActiveDocumentId() ?? null) === docAt &&
        editGenRef.current === genAt &&
        !(historyRef.current?.canUndo() ?? false) &&
        undoOwnerRef.current() === null,
      onClick: () => onUndoRef.current?.(),
    };
  };

  // The bytes that leave the editor. Text edits live in memory until the tool
  // closes — export those. `comments` writes the threaded comments into the
  // file; `dropSuggestions` leaves pending (unaccepted) suggestions out.
  const exportFinalRef = useRef<(opts?: { comments?: boolean; dropSuggestions?: boolean }) => Promise<{ bytes: Uint8Array; dropped: number; threads: number } | null>>(async () => null);
  exportFinalRef.current = async (opts) => {
    let bytes: Uint8Array | null;
    if (editDirtyRef.current && editBytesRef.current) bytes = editBytesRef.current.slice();
    else {
      if (!exportCap) return null;
      const ab = await exportCap.saveAsCopy().toPromise();
      bytes = ab ? new Uint8Array(ab) : null;
    }
    if (!bytes) return null;
    const threads = opts?.comments ? comments.threads : [];
    const dropIds = opts?.dropSuggestions ? suggestions.map((x) => x.id) : [];
    if (!threads.length && !dropIds.length) return { bytes, dropped: 0, threads: 0 };
    const { finalizeForSave } = await import('../export-final');
    return finalizeForSave(bytes, { threads, dropIds });
  };
  const redactionsRef = useRef(redactions);
  redactionsRef.current = redactions;
  // AI form fill awaiting the user's approval (field → value list).
  const [fillAsk, setFillAsk] = useState<null | { rows: { name: string; from: string; to: string; known: boolean }[]; signed: boolean; resolve: (ok: boolean) => void }>(null);
  const fillAskRef = useRef(fillAsk);
  fillAskRef.current = fillAsk;
  useEffect(() => () => fillAskRef.current?.resolve(false), []);
  const writeModeRef = useRef(writeMode);
  writeModeRef.current = writeMode;
  // Which tool session owns undo right now (so the host's ⌘Z never falls through
  // to a whole-version undo that would remount and drop the session's state).
  const undoOwnerRef = useRef<() => string | null>(() => null);
  undoOwnerRef.current = () => {
    if (faRef.current.active || faRef.current.fields.length > 0) return 'Prepare a form';
    if (textEditingRef.current) return 'Edit text';
    if (redactions.length > 0) return 'Redaction';
    if (organizing) return 'Organize pages';
    if (signing) return 'Signature';
    if (pendingImage) return 'Insert image';
    return null;
  };

  // Imperative API for host menus.
  useEffect(() => {
    if (!apiRef) return;
    apiRef.current = {
      getCommands: () => commandsRef.current,
      runCommand: (id) => {
        const c = commandsRef.current.find((x) => x.id === id);
        if (!c || c.disabled) return false;
        c.run();
        return true;
      },
      // Resolves once the file was handed to the browser; REJECTS when the export
      // failed — the host keeps its unsaved-changes state and offers Retry.
      download: async (fileName) => {
        const out = await exportFinalRef.current({ comments: true, dropSuggestions: true });
        if (!out) throw new Error('The document isn’t ready to export yet.');
        const url = URL.createObjectURL(new Blob([out.bytes.slice() as BlobPart], { type: 'application/pdf' }));
        const a = document.createElement('a');
        a.href = url;
        a.download = fileName || 'document.pdf';
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 10_000);
        if (out.dropped) {
          notify(`${out.dropped} pending suggestion${out.dropped === 1 ? ' was' : 's were'} left out of the downloaded file — accept ${out.dropped === 1 ? 'it' : 'them'} first to include ${out.dropped === 1 ? 'it' : 'them'}.`, { kind: 'info', testId: 'suggestions-excluded' });
        }
        return true;
      },
      undoOwner: () => undoOwnerRef.current(),
      // Prepare a form owns undo while authoring (place / move / delete fields).
      canUndo: () => faRef.current.active
        ? faRef.current.canUndo
        : textEditingRef.current
          ? textEditUndoStackRef.current.length > 0
          : history?.canUndo() ?? false,
      canRedo: () => faRef.current.active
        ? faRef.current.canRedo
        : textEditingRef.current
          ? textEditRedoStackRef.current.length > 0
          : history?.canRedo() ?? false,
      undo: () => {
        if (faRef.current.active) { faRef.current.undo(); return; }
        if (textEditingRef.current) editStepRef.current.undo();
        else history?.undo();
      },
      redo: () => {
        if (faRef.current.active) { faRef.current.redo(); return; }
        if (textEditingRef.current) editStepRef.current.redo();
        else history?.redo();
      },
      deleteSelection: () => {
        const sel = annoApi?.getSelectedAnnotations() ?? [];
        if (annoApi && sel.length) deleteWithUndo(annoApi, sel.map((a) => ({ pageIndex: a.object.pageIndex, id: a.object.id })), history);
      },
      setTool: (id) => annoApi?.setActiveTool(id),
      openSearch: openFind,
      openSignature: () => {
        annoApi?.setActiveTool(null);
        annoApi?.deselectAnnotation();
        setPendingImage(null);
        setRedacting(false);
        setTextEditing(false);
        setSigning(true);
      },
      hasVisibleSignature: () => {
        const anns = annoApi?.getAnnotations() ?? [];
        return anns.some((a) => {
          const toolId = annoApi?.findToolForAnnotation(a.object)?.id ?? null;
          return toolId === 'signatureStamp' || toolId === 'signatureInk';
        });
      },
      getBytes: async (opts) => (await exportFinalRef.current(opts))?.bytes ?? null,
      getViewState: () => {
        const v = getViewStateRef.current();
        return v ? { ...v, ...panelsRef.current } : { ...panelsRef.current };
      },
      // ── Read / navigation surface (Phase A0 — AI DocOps tool bridge) ─────────
      pageCount: () => docCapRef.current?.getDocument(documentId)?.pages?.length ?? 0,
      currentPageIndex: () => Math.max(0, (scrollProvidesRef.current?.getMetrics()?.currentPage ?? 1) - 1),
      gotoPage: (pageIndex) => scrollProvidesRef.current?.scrollToPage({ pageNumber: Math.max(1, pageIndex + 1) }),
      getOutline: async () => {
        const scope = bookmarkCapRef.current?.forDocument(documentId);
        if (!scope) return [];
        const res = await scope.getBookmarks().toPromise();
        const map = (nodes: Bookmark[]): OutlineNode[] =>
          nodes.map((bm) => ({
            title: bm.title,
            pageIndex:
              bm.target?.type === 'destination' && bm.target.destination
                ? bm.target.destination.pageIndex
                : null,
            children: bm.children?.length ? map(bm.children) : [],
          }));
        return map((res?.bookmarks ?? []) as Bookmark[]);
      },
      extractText: async (pageIndex) => {
        if (!exportCap) return null;
        const ab = await exportCap.saveAsCopy().toPromise();
        if (!ab) return null;
        const { extractPageText } = await import('../extract');
        return extractPageText(new Uint8Array(ab), pageIndex);
      },
      extractAllText: async () => {
        // One export, then extract every page from those same bytes (RAG-lite).
        if (!exportCap) return [];
        const ab = await exportCap.saveAsCopy().toPromise();
        if (!ab) return [];
        const bytes = new Uint8Array(ab);
        const { extractPageText } = await import('../extract');
        const count = docCapRef.current?.getDocument(documentId)?.pages?.length ?? 0;
        const out = [];
        for (let i = 0; i < count; i++) out.push(await extractPageText(bytes, i));
        return out;
      },
      highlightRegion: (pageIndex, rects) => {
        // A highlight is a change to the document: not in View mode or for a
        // read-only role — just show the page there (audit SEC-7).
        if (modeRef.current === 'view' || writeModeRef.current === null) {
          scrollProvidesRef.current?.scrollToPage({ pageNumber: pageIndex + 1 });
          return false;
        }
        // extractText rects are PDF user space (bottom-left) — the SAME space as
        // annotation rects, so this is just a shape change (no Y-flip).
        if (!annoApi || !rects.length) return false;
        const segs = rects.map((r) => ({
          origin: { x: r.left, y: r.bottom },
          size: { width: r.right - r.left, height: r.top - r.bottom },
        }));
        const minX = Math.min(...segs.map((s) => s.origin.x));
        const minY = Math.min(...segs.map((s) => s.origin.y));
        const maxX = Math.max(...segs.map((s) => s.origin.x + s.size.width));
        const maxY = Math.max(...segs.map((s) => s.origin.y + s.size.height));
        annoApi.createAnnotation(pageIndex, {
          type: MARKUP_SUBTYPE.highlight,
          id: genId(),
          pageIndex,
          rect: { origin: { x: minX, y: minY }, size: { width: maxX - minX, height: maxY - minY } },
          segmentRects: segs,
          strokeColor: '#f5d90a',
          opacity: 0.4,
        } as Parameters<NonNullable<typeof annoApi>['createAnnotation']>[1]);
        scrollProvidesRef.current?.scrollToPage({ pageNumber: pageIndex + 1 });
        return true;
      },
      addRedactionMarks: (pageIndex, rects) => {
        // extractText frac is already fractional top-left {x,y,w,h} — the exact
        // RedactRect shape. AI proposes marks only; the user confirms Apply.
        // A read-only role can't redact at all.
        if (writeModeRef.current === null) return false;
        if (!rects.length) return true;
        // Marks only render (and are reviewable) in Edit — switch out of View so
        // the user actually SEES what will be redacted before Apply.
        if (modeRef.current === 'view') onModeChangeRef.current?.('edit');
        setRedactions((prev) => [
          ...prev,
          ...rects.map((r) => ({ id: nextRedactId(), pageIndex, x: r.x, y: r.y, w: r.w, h: r.h })),
        ]);
        setRedacting(true);
        scrollProvidesRef.current?.scrollToPage({ pageNumber: pageIndex + 1 });
        return true;
      },
      listFormFields: async () => {
        if (!exportCap) return [];
        const ab = await exportCap.saveAsCopy().toPromise();
        if (!ab) return [];
        const { listFormFields } = await import('../ai/form');
        return listFormFields(new Uint8Array(ab));
      },
      // AI form fill (audit SEC-7): never in View / for read-only roles, and
      // only after the user approves the exact field → value list.
      fillForm: async (values) => {
        const names = values.map((v) => v.name);
        if (writeModeRef.current === null) return { filled: [], skipped: names, refused: 'This person can only view the document, so form fields can’t be filled.' };
        if (modeRef.current !== 'edit') {
          return {
            filled: [],
            skipped: names,
            refused: modeRef.current === 'view'
              ? 'The document is open in View mode. Ask the user to switch to Edit if they want the form filled.'
              : 'Suggest mode can’t propose form values. Ask the user to switch to Edit if they want the form filled.',
          };
        }
        if (!exportCap) return { filled: [], skipped: names };
        const ab = await exportCap.saveAsCopy().toPromise();
        if (!ab) return { filled: [], skipped: names };
        const bytes = new Uint8Array(ab);
        const { listFormFields, fillFormFields } = await import('../ai/form');
        const current = await listFormFields(bytes);
        const show = (v: unknown) => (v == null || v === '' ? '(empty)' : Array.isArray(v) ? v.join(', ') : typeof v === 'boolean' ? (v ? 'Checked' : 'Unchecked') : String(v));
        const rows = values.map((v) => {
          const f = current.find((c) => c.name === v.name);
          return { name: v.name, from: f ? show(f.value) : 'no such field', to: show(v.value), known: !!f };
        });
        const signed = new TextDecoder('latin1').decode(bytes).includes('/ByteRange');
        const approved = await new Promise<boolean>((resolve) => setFillAsk({ rows, signed, resolve }));
        if (!approved) return { filled: [], skipped: names, declined: true };
        const res = await fillFormFields(bytes, values);
        // Reload the viewer with the filled bytes (same path as redact/organize).
        const replaced = onDocumentReplacedRef.current;
        if (replaced) {
          replaced(res.bytes, bytes);
        } else {
          const buffer = res.bytes.buffer.slice(res.bytes.byteOffset, res.bytes.byteOffset + res.bytes.byteLength) as ArrayBuffer;
          await docCapRef.current?.openDocumentBuffer({ buffer, name: 'filled.pdf', autoActivate: true }).toPromise();
        }
        return { filled: res.filled, skipped: res.skipped };
      },
    };
    return () => {
      if (apiRef) apiRef.current = null;
    };
  }, [apiRef, annoApi, history, exportCap, setSearchOpen, documentId]);

  // Preload PDFium WASM as soon as the user enters Edit/Suggest mode so
  // the "Edit text" tool has no perceptible delay on first click.
  useEffect(() => {
    if (mode !== 'view') {
      import('../textedit-pdfium').then(({ preloadPdfium }) => preloadPdfium());
    }
  }, [mode]);

  // Text tools default to the placeholder contents "Insert text", and editing
  // appends to it (so a new box reads "Insert textyour words"). Clear the
  // default so text boxes/callouts start empty and the user just types.
  useEffect(() => {
    if (!annoCap) return;
    for (const id of ['freeText', 'freeTextCallout', 'textComment']) {
      try {
        annoCap.setToolDefaults(id, { contents: '' });
      } catch {
        /* tool may not be registered in this build */
      }
    }
  }, [annoCap]);

  // Text boxes GROW to fit what was typed (the box used to stay 100×20pt and
  // clip "Hello text box" to "ext box"). While typing, CSS lets the editor
  // overflow its box (viewer.css); when the text commits, the box is resized to
  // the measured text — wider first, then wrapped onto more lines at the page edge.
  useEffect(() => {
    if (!annoApi) return;
    const ctx = document.createElement('canvas').getContext('2d');
    return annoApi.onAnnotationEvent((ev) => {
      if (ev.type !== 'update' || !ctx || !('contents' in ev.patch)) return;
      const obj = { ...ev.annotation, ...ev.patch } as typeof ev.annotation & { fontSize?: number };
      if (obj.type !== 3 /* FREETEXT */ || !obj.rect) return;
      const fontSize = obj.fontSize ?? 14;
      const pageW = docCapRef.current?.getDocument(documentId)?.pages?.[ev.pageIndex]?.size.width;
      const r = obj.rect;
      const maxW = Math.max(r.size.width, (pageW ?? r.origin.x + r.size.width) - r.origin.x - 4);
      ctx.font = `${fontSize}px Helvetica, Arial, sans-serif`;
      const pad = 6;
      let width = r.size.width;
      let lines = 0;
      for (const line of (obj.contents ?? '').split('\n')) {
        const w = ctx.measureText(line).width + pad;
        width = Math.max(width, Math.min(w, maxW));
        lines += Math.max(1, Math.ceil(w / maxW));
      }
      const height = Math.max(r.size.height, Math.ceil(lines * fontSize * 1.18 + pad));
      if (width - r.size.width < 0.5 && height - r.size.height < 0.5) return;
      annoApi.updateAnnotation(ev.pageIndex, obj.id, { rect: { origin: r.origin, size: { width: Math.ceil(width), height } } });
    });
  }, [annoApi, documentId]);

  // Insert image: pick a PNG/JPEG, read its bytes + natural aspect, then arm
  // placement (the next page click drops it as an image STAMP annotation).
  const onImageFile = async (file: File) => {
    const mimeType = file.type === 'image/png' ? 'image/png' : file.type === 'image/jpeg' ? 'image/jpeg' : null;
    if (!mimeType) return;
    const data = await file.arrayBuffer();
    let w = 1;
    let h = 1;
    try {
      const bmp = await createImageBitmap(file);
      w = bmp.width;
      h = bmp.height;
      bmp.close();
    } catch {
      /* aspect falls back to 1:1 if the bitmap can't be decoded */
    }
    annoApi?.setActiveTool(null); // select mode → the placer's pointer handler is live
    annoApi?.deselectAnnotation();
    setRedacting(false);
    deactivateTextEdit();
    setPendingImage({ data, mimeType, w, h });
  };

  // ── Stamps ───────────────────────────────────────────────────────────────
  // Standard / dynamic stamps are vector appearances built on demand (pdf-lib,
  // lazy); custom stamps are PNGs remembered per user. Picking one arms
  // placement exactly like Insert image (the next page click drops it).
  const stampUser = identity?.name ?? '';
  const [customStamps, setCustomStamps] = useState<CustomStamp[]>(() => loadCustomStamps(stampUser));
  useEffect(() => { setCustomStamps(loadCustomStamps(stampUser)); }, [stampUser]);
  const stampInputRef = useRef<HTMLInputElement>(null);
  const armStamp = (img: PendingImage) => {
    annoApi?.setActiveTool(null);
    annoApi?.deselectAnnotation();
    setRedacting(false);
    deactivateTextEdit();
    setPendingImage(img);
  };
  const pickStamp = async (def: StampDef) => {
    try {
      const built = await buildStampAppearance(def, { name: identity?.name ?? 'You', when: new Date() });
      armStamp({
        data: built.bytes.buffer.slice(built.bytes.byteOffset, built.bytes.byteOffset + built.bytes.byteLength) as ArrayBuffer,
        mimeType: 'application/pdf', w: built.width, h: built.height,
        stamp: { label: def.label.replace(/ \(name & date\)$/, ''), width: built.width, contents: built.contents, pdfName: def.pdfName },
      });
    } catch {
      notify('Couldn’t prepare that stamp.', { kind: 'error' } as never);
    }
  };
  const pickCustomStamp = (cs: CustomStamp) => {
    const width = Math.min(200, Math.max(60, cs.w * 0.5));
    armStamp({ data: dataUrlBytes(cs.dataUrl), mimeType: 'image/png', w: cs.w, h: cs.h, stamp: { label: cs.name, width, contents: cs.name } });
  };
  const onStampFile = async (file: File) => {
    try {
      const png = await imageFileToPng(file);
      const cs: CustomStamp = { id: genId(), name: file.name.replace(/\.[a-z0-9]+$/i, '').slice(0, 60) || 'Custom stamp', ...png };
      const next = [cs, ...customStamps.filter((c) => c.id !== cs.id)];
      setCustomStamps(next);
      if (!saveCustomStamps(stampUser, next)) notify('Stamp added for this session — your browser didn’t let us save it for next time.');
      else notify(`Saved “${cs.name}” to your custom stamps.`);
      pickCustomStamp(cs);
    } catch (e) {
      notify(e instanceof Error ? e.message : 'That image could not be read.', { kind: 'error' } as never);
    }
  };
  const removeCustomStamp = (id: string) => {
    const next = customStamps.filter((c) => c.id !== id);
    setCustomStamps(next);
    saveCustomStamps(stampUser, next);
  };
  const newCustomStamp = () => { ensureWrite(); stampInputRef.current?.click(); };

  // ── Eraser + measurement settings (per viewer; scale remembered locally) ──
  const [eraserRadius, setEraserRadius] = useState(8);
  const [eraserMode, setEraserMode] = useState<EraseMode>('partial');
  const [measureScale, setMeasureScaleState] = useState<MeasureScale>(() => {
    try { return coerceScale(JSON.parse(localStorage.getItem(SCALE_KEY) ?? 'null')); } catch { return coerceScale(null); }
  });
  const measureScaleRef = useRef(measureScale);
  measureScaleRef.current = measureScale;
  const setMeasureScale = (sc: MeasureScale) => {
    setMeasureScaleState(sc);
    try { localStorage.setItem(SCALE_KEY, JSON.stringify(sc)); } catch { /* session only */ }
  };

  // Measurements: when a Distance / Perimeter / Area annotation is drawn or its
  // vertices move, (re)compute the value into its /Contents + custom data, and
  // keep its on-page FreeText label in step (created once, linked by id).
  // Deleting a measurement deletes its label.
  useEffect(() => {
    if (!annoApi) return;
    type MObj = { id: string; pageIndex: number; type?: number; intent?: string; contents?: string; strokeColor?: string; custom?: Record<string, unknown>; linePoints?: { start: Pt; end: Pt }; vertices?: Pt[] };
    const labelOf = (id: string) => (annoApi.getAnnotations() ?? []).find((t) => (t.object as MObj).custom?.measureLabelFor === id)?.object as MObj | undefined;
    const sync = (o: MObj) => {
      const kind = kindForIntent(o.intent);
      if (!kind) return;
      const pts = o.linePoints ? [o.linePoints.start, o.linePoints.end] : o.vertices ?? [];
      if (pts.length < 2) return;
      const own = o.custom?.measure as { scale?: unknown } | undefined;
      const scale = own?.scale ? coerceScale(own.scale) : measureScaleRef.current;
      const m = measure(kind, pts, scale);
      if (o.contents !== m.label) {
        annoApi.updateAnnotation(o.pageIndex, o.id, {
          contents: m.label,
          custom: { ...(o.custom ?? {}), measure: { kind, value: m.value, unit: m.unit, scale, scaleText: formatScale(scale) } },
        } as never);
      }
      const fontSize = 10;
      const { w, h } = labelSize(m.label, fontSize);
      const r = labelRect(kind, pts, w, h);
      const rect = { origin: { x: r.x, y: r.y }, size: { width: r.w, height: r.h } };
      const label = labelOf(o.id) as (MObj & { rect?: { origin: Pt; size: { width: number; height: number } } }) | undefined;
      if (label) {
        const lr = label.rect;
        const same = label.contents === m.label && !!lr && Math.abs(lr.origin.x - rect.origin.x) < 0.5 && Math.abs(lr.origin.y - rect.origin.y) < 0.5;
        if (!same) annoApi.updateAnnotation(label.pageIndex, label.id, { contents: m.label, rect } as never);
      } else {
        annoApi.createAnnotation(o.pageIndex, {
          type: 3, id: genId(), pageIndex: o.pageIndex, rect, contents: m.label, created: new Date(),
          fontSize, fontColor: o.strokeColor ?? '#1a5fc8', fontFamily: 4, textAlign: 1, verticalAlign: 1,
          color: '#ffffff', backgroundColor: '#ffffff', opacity: 1, flags: ['print'],
          custom: { measureLabelFor: o.id },
        } as never);
      }
    };
    // Write-backs wait for the plugin's COMMITTED event: a patch made while the
    // annotation's own create/update is still in flight to the engine is marked
    // synced by that commit and never reaches the file. sync() is idempotent
    // (no-op when value + label already match), so its own committed updates
    // settle after one round.
    return annoApi.onAnnotationEvent((ev) => {
      const e = ev as { type: string; committed?: boolean; annotation?: MObj };
      const a = e.annotation;
      if (!a || !kindForIntent(a.intent)) return;
      if (e.type === 'delete') {
        if (e.committed) return;
        const label = labelOf(a.id);
        if (label) annoApi.deleteAnnotations([{ pageIndex: label.pageIndex, id: label.id }]);
        return;
      }
      if (!e.committed || (e.type !== 'create' && e.type !== 'update')) return;
      setTimeout(() => {
        const cur = annoApi.getAnnotationById(a.id) as { object?: MObj } | null;
        if (cur?.object) sync(cur.object);
      }, 0);
    });
  }, [annoApi]);

  // Full text-edit teardown: flush dirty edits (fires onDocumentReplaced so the
  // host re-indexes the text layer), release the byte snapshot, and clear the
  // per-session undo/redo stacks. Shared by toggleTextEdit's exit branch and by
  // the other editors that must be mutually exclusive with text edit (redact,
  // image, sign, organize) so activating one can't leave text-edit stacked
  // underneath it (two placement banners, leaked editBytes).
  //
  // ONE exit path for every way out of text editing (the tool button, another
  // tool taking over, switching to View): it first waits for in-flight / queued
  // commits, then hands the edited bytes to the host — in place when the host
  // takes `onDocumentUpdated`, else as a replacement — and reports a failure
  // instead of dropping the edits (audit BUG-10).
  const finishTextEditRef = useRef<() => Promise<boolean>>(async () => true);
  finishTextEditRef.current = async () => {
    // Never leave while a commit is running or queued — its result would land
    // after the session's bytes were handed over (and be lost).
    for (let waited = 0; (commitInFlightRef.current || commitQueueRef.current.length > 0) && waited < 60_000; waited += 50) {
      await new Promise((r) => setTimeout(r, 50));
    }
    const b = editBytesRef.current;
    const dirty = editDirtyRef.current && !!b;
    const before = editStartBytesRef.current ?? undefined;
    setTextEditing(false);
    setTextRunsReady(false);
    textEditUndoStackRef.current = [];
    textEditRedoStackRef.current = [];
    if (!dirty || !b) {
      editBytesRef.current = null; setEditBytes(null);
      editDirtyRef.current = false;
      clearPatches();
      return true;
    }
    // One continuous history (UXD-7): the swap below drops the old document's
    // annotation history, so turn each of its steps into a host version first —
    // undo one step, export, repeat (oldest first). The old document is replaced
    // right after, so its steps needn't be redone. Solo only: in a co-editing
    // session an undo would broadcast deletions to peers.
    const earlier: Uint8Array[] = [];
    const h = historyRef.current;
    if (h && annoApi && exportCap && !collab?.url && (onDocumentUpdatedRef.current || onDocumentReplacedRef.current)) {
      try {
        let held = 0;
        for (let i = 0; i < 20 && h.canUndo() && held < 192 * 1024 * 1024; i++) {
          h.undo();
          await annoApi.commit().toPromise();
          const ab = await exportCap.saveAsCopy().toPromise();
          if (!ab) break;
          earlier.unshift(new Uint8Array(ab));
          held += ab.byteLength;
        }
      } catch { /* fewer steps — the edit itself is still undoable */ }
    }
    try {
      if (onDocumentUpdatedRef.current || !onDocumentReplacedRef.current) {
        // Swap the document IN PLACE (no viewer remount): patches stay up until
        // the new pages render, the page position is restored, then the host
        // records the bytes. Nothing visibly re-renders.
        if (syncedBytesRef.current === b) clearPatches();
        else {
          if (!docCapRef.current) throw new Error('The viewer isn’t ready.');
          await docCapRef.current.openDocumentBuffer({ buffer: b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer, name: 'edited.pdf', autoActivate: true }).toPromise();
          syncedBytesRef.current = b;
          setTimeout(clearPatches, 250);
        }
        onDocumentUpdatedRef.current?.(b, before, earlier);
      } else {
        onDocumentReplacedRef.current(b, before, earlier); // host remounts with the new bytes
      }
      editBytesRef.current = null; setEditBytes(null);
      editDirtyRef.current = false;
      return true;
    } catch {
      // Keep the edited bytes: a host that can remount takes them as a
      // replacement; otherwise they stay the document's exported bytes
      // (getBytes / Download use them) until a retry succeeds.
      if (onDocumentReplacedRef.current) {
        onDocumentReplacedRef.current(b, before, earlier);
        editBytesRef.current = null; setEditBytes(null);
        editDirtyRef.current = false;
        return true;
      }
      notify('Your text edits couldn’t be applied to the view, but they’re kept — Download includes them.', {
        kind: 'error',
        action: { label: 'Try again', onClick: () => void finishTextEditRef.current() },
      });
      return false;
    }
  };
  const deactivateTextEdit = () => {
    if (!textEditingRef.current && !editDirtyRef.current) return;
    void finishTextEditRef.current();
  };

  // Close every inline editing tool. Used when opening a modal editor (Sign /
  // Organize) so those are mutually exclusive with the inline tools too.
  const closeInlineEditors = () => {
    faRef.current.pause();
    annoApi?.setActiveTool(null);
    annoApi?.deselectAnnotation();
    setRedacting(false);
    setPendingImage(null);
    deactivateTextEdit();
  };

  // Redaction: toggle marking mode (mutually exclusive with annotation tools /
  // image placement / text edit), and apply — rasterize + flatten each marked page.
  const toggleRedact = () => {
    if (redacting) {
      setRedacting(false);
      return;
    }
    // Side effects run outside a state updater (updaters must stay pure — React
    // StrictMode double-invokes them, which would fire onDocumentReplaced twice).
    annoApi?.setActiveTool(null);
    annoApi?.deselectAnnotation();
    setPendingImage(null);
    deactivateTextEdit();
    setRedactError(null);
    // Redaction works in the page's native orientation so captured marks and
    // the rendered bitmap share one coordinate space. Reset any view rotation.
    rotateApi?.setRotation(Rotation.Degree0);
    setRedacting(true);
  };
  const SCALE = 2; // render scale for flattened pages (2× for crisp output)
  // Redaction (audit SEC-1, fail-closed at every step):
  //   1. scrub what isn't page content — annotations + popups under a mark, the
  //      whole form field behind any widget under a mark, and the redacted words
  //      wherever they also appear (metadata, bookmarks, comment text, links);
  //   2. remove the content: "Remove text" = char-level surgical removal in the
  //      Rust core, which flags pages it can't clear (an image / drawing under a
  //      mark, an undecodable font, a shared XObject) → those pages are
  //      flattened; "Flatten" = every marked page becomes an image;
  //   3. INDEPENDENT re-check with PDFium: any text, annotation or image still
  //      intersecting a mark → flatten that page and check again; a page that
  //      still leaks aborts the whole redaction (nothing is changed).
  // Flattening replaces only that page's content (buildRedactedPdf, in place) so
  // bookmarks, forms elsewhere, attachments and metadata survive (BUG-5).
  const applyRedactions = async () => {
    setConfirmRedact(false);
    if (!renderCap || !docCap || !exportCap || !redactions.length) return;
    setRedactBusy(true);
    setRedactError(null);
    try {
      const ab = await exportCap.saveAsCopy().toPromise();
      if (!ab) throw new Error('Could not read the document.');
      const srcBytes = new Uint8Array(ab);
      const pageIndices = [...new Set(redactions.map((r) => r.pageIndex))];
      const [{ nativeUserRects, scrubUnderMarks, buildRedactedPdf }, { findRedactionLeaks, textUnderMarks }, { ensurePdfium }] = await Promise.all([
        import('../redact'),
        import('../redact-check'),
        import('../textedit-pdfium'),
      ]);
      const pdfium = (await ensurePdfium()) as unknown as import('../redact-check').CheckPdfium;
      const userRects = await nativeUserRects(srcBytes, redactions);
      // 1. scrub annotations / fields / the same words elsewhere.
      const terms = textUnderMarks(pdfium, srcBytes, userRects);
      const scrubbed = (await scrubUnderMarks(srcBytes, userRects, terms)).bytes;

      // Render + flatten the given pages (secure image) from the current viewer
      // document WITHOUT annotations (the surviving ones stay live on top), and
      // paint the black boxes.
      const flattened = new Set<number>();
      const flattenPages = async (base: Uint8Array, pages: number[]): Promise<Uint8Array> => {
        const scope = renderCap.forDocument(documentId);
        const imgs: { pageIndex: number; png: Uint8Array }[] = [];
        for (const pi of pages) {
          const blob = await scope.renderPage({ pageIndex: pi, options: { scaleFactor: SCALE, withAnnotations: false } }).toPromise();
          if (!blob) throw new Error(`Couldn't render page ${pi + 1} for redaction.`);
          imgs.push({ pageIndex: pi, png: await flattenPage(blob, redactions.filter((r) => r.pageIndex === pi)) });
          flattened.add(pi);
        }
        return buildRedactedPdf(base, imgs);
      };

      // 2. remove the content.
      let out: Uint8Array;
      if (redactMode === 'text') {
        const { redactSurgical } = await import('../redact-core');
        let surgical: Awaited<ReturnType<typeof redactSurgical>> | null = null;
        try {
          surgical = await redactSurgical(scrubbed, redactions);
        } catch {
          surgical = null; // core couldn't process → flatten every marked page
        }
        if (!surgical) {
          out = await flattenPages(scrubbed, pageIndices);
        } else {
          const bad = surgical.lowConfidencePages.filter((pi) => pageIndices.includes(pi));
          out = bad.length ? await flattenPages(surgical.bytes, bad) : surgical.bytes;
        }
      } else {
        out = await flattenPages(scrubbed, pageIndices);
      }

      // 3. independent re-check (PDFium); flatten what still leaks, then re-check.
      for (let round = 0; ; round++) {
        const leaks = findRedactionLeaks(pdfium, out, userRects, { skipImagesOn: flattened });
        if (!leaks.length) break;
        const again = [...new Set(leaks.map((l) => l.pageIndex))].filter((pi) => !flattened.has(pi));
        if (round > 0 || !again.length) {
          console.warn('[redact] verification failed', leaks);
          throw new Error(
            `The redaction could not be verified on page ${leaks[0].pageIndex + 1} (${leaks[0].kind} still under a mark). Nothing was changed.`,
          );
        }
        console.info('[redact] re-check found content under a mark → flattening', leaks, JSON.stringify(userRects));
        out = await flattenPages(out, again);
      }
      // Swap the document IN PLACE (same engine, viewer stays mounted, view kept):
      // the current pages stay on screen under the progress overlay until the
      // redacted document paints — no multi-second blank canvas from a remount.
      // The host only records the bytes (+ the pre-redaction version for undo).
      const buffer = out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength) as ArrayBuffer;
      if (onDocumentUpdatedRef.current || !onDocumentReplaced) {
        await docCap.openDocumentBuffer({ buffer, name: 'redacted.pdf', autoActivate: true }).toPromise();
        onDocumentUpdatedRef.current?.(out, srcBytes);
      } else {
        onDocumentReplaced(out, srcBytes);
      }
      onEdited?.();
      const n = redactions.length;
      setRedactions([]);
      setRedacting(false);
      setRedactDone(n);
      markGuideDone('redact');
      notify(`${n} redaction${n === 1 ? '' : 's'} applied — the marked content is removed from the file.`, {
        action: docUpdateUndo(),
      });
    } catch (e) {
      // Keep the marks so the user can retry, and surface the failure — never
      // silently no-op on a trust feature.
      setRedactError(e instanceof Error ? e.message : 'Redaction failed. Nothing was changed.');
    } finally {
      setRedactBusy(false);
    }
  };

  // Tier-2 text editing: activate → snapshot the current bytes for the PDFium
  // edit core to operate on; deactivate other tools. Commit → editTextRun on the
  // snapshot, reload the result, and keep the snapshot current for further edits.
  const toggleTextEdit = async () => {
    if (textEditing) {
      // deactivateTextEdit fires onDocumentReplaced when edits were made so the
      // host swaps src to a new Blob URL — triggering EmbedPDF to re-index the
      // text layer (search/selection fix). In-session commits used
      // openDocumentBuffer (no remount) so the re-index is deferred to here.
      deactivateTextEdit();
      return;
    }
    if (!exportCap) return;
    annoApi?.setActiveTool(null);
    annoApi?.deselectAnnotation();
    setRedacting(false);
    setPendingImage(null);
    // A previous exit couldn't apply its edits: resume on those bytes (never
    // restart from the older document and lose them).
    if (editDirtyRef.current && editBytesRef.current) { setTextEditing(true); return; }
    // PDFium WASM is already warmed by the useEffect that fires on mode→Edit.
    // Do NOT call preloadPdfium() here again — it would fire a second redundant import.
    const ab = await exportCap.saveAsCopy().toPromise();
    if (!ab) return;
    const bytes = new Uint8Array(ab);
    editBytesRef.current = bytes; setEditBytes(bytes);
    editStartBytesRef.current = bytes;
    setTextEditing(true);
  };
  // Synchronous in-flight guard (set/cleared immediately, unlike the async
  // editBusy state) + a FIFO queue so a commit that arrives while another is
  // running is deferred, never dropped.
  const commitInFlightRef = useRef(false);
  // FIFO (audit BUG-11): every commit that arrives mid-commit waits its turn —
  // none is overwritten. `bytes` = the bytes its run was listed from, so it can
  // be re-found if an earlier commit changed the page.
  const commitQueueRef = useRef<{ args: [number, PdfTextRun, EditSpan[], RunAnalysis | null]; bytes: Uint8Array | null }[]>([]);
  const drainCommitQueue = () => {
    const next = commitQueueRef.current.shift();
    if (next) void commitTextEdit(...next.args, next.bytes);
  };
  // ── Per-page repaint for text edits ──────────────────────────────────────
  // pageIndex → object URL of that page rendered from the edited bytes, shown
  // over the viewer's (stale) page bitmap until the single reload on exit.
  const [pagePatches, setPagePatches] = useState<Record<number, string>>({});
  const pagePatchesRef = useRef(pagePatches);
  pagePatchesRef.current = pagePatches;
  const clearPatches = useCallback(() => {
    setPagePatches((cur) => {
      Object.values(cur).forEach((u) => URL.revokeObjectURL(u));
      return {};
    });
  }, []);
  useEffect(() => () => Object.values(pagePatchesRef.current).forEach((u) => URL.revokeObjectURL(u)), []);
  const patchPage = async (bytes: Uint8Array, pageIndex: number) => {
    const size = docCapRef.current?.getDocument(documentId)?.pages?.[pageIndex]?.size as { width: number; height: number } | undefined;
    const dpr = typeof window !== 'undefined' ? Math.min(window.devicePixelRatio || 1, 2) : 1;
    const widthPx = Math.min(3000, (size?.width ?? 612) * 2 * dpr); // ~144dpi × DPR: crisp at normal zooms
    const { renderPageImage } = await import('../textedit-pdfium');
    const url = URL.createObjectURL(await renderPageImage(bytes, pageIndex, widthPx));
    setPagePatches((cur) => {
      if (cur[pageIndex]) URL.revokeObjectURL(cur[pageIndex]);
      return { ...cur, [pageIndex]: url };
    });
  };
  // Search runs against the viewer's loaded document, which doesn't include text
  // edits yet (they're repainted per page). Opening Find syncs ONCE: load the
  // edited bytes, then drop the patches (the reloaded pages show the edits).
  const syncedBytesRef = useRef<Uint8Array | null>(null);
  useEffect(() => {
    if (!searchOpen || !textEditingRef.current || !editDirtyRef.current) return;
    const b = editBytesRef.current;
    if (!b || syncedBytesRef.current === b || !docCapRef.current) return;
    syncedBytesRef.current = b;
    void docCapRef.current
      .openDocumentBuffer({ buffer: b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer, name: 'edited.pdf', autoActivate: true })
      .toPromise()
      .then(() => clearPatches());
  }, [searchOpen, editBytes, clearPatches]);

  // Undo/redo swap whole byte states — repaint every page an edit has touched.
  const repatchRef = useRef<(bytes: Uint8Array) => Promise<void>>(async () => {});
  repatchRef.current = async (bytes: Uint8Array) => {
    for (const k of Object.keys(pagePatchesRef.current)) await patchPage(bytes, Number(k));
  };

  // A committed text/image edit: repaint ONLY the edited page from the new bytes
  // (no document reload, no re-render of every page — the document is reloaded
  // once, when the user leaves editing), push an undo step, keep the bytes.
  const acceptEditBytes = async (pageIndex: number, out: Uint8Array) => {
    await patchPage(out, pageIndex);
    // Push pre-commit bytes onto the per-session undo stack (cap at 20 to bound memory).
    const prev = editBytesRef.current;
    if (prev) {
      const stack = textEditUndoStackRef.current;
      stack.push(prev);
      // Bound by count AND bytes: 20 full copies of a 60 MB scan is 1.2 GB.
      const total = () => stack.reduce((n, b) => n + b.byteLength, 0);
      while (stack.length > 20 || (stack.length > 1 && total() > TEXT_EDIT_UNDO_BYTES)) stack.shift();
    }
    textEditRedoStackRef.current = []; // new commit forks the redo branch
    editBytesRef.current = out; setEditBytes(out); // updated bytes for the next commit
    editDirtyRef.current = true;
    editGenRef.current += 1;
  };

  // Edit images: one PDFium image-object edit (move / resize / rotate / flip /
  // crop / replace / delete) on the session bytes — same in-place path as a text
  // commit. Never queued: the image layer blocks gestures while busy.
  const commitImageEdit = async (pageIndex: number, edit: ImageEdit, done: string): Promise<boolean> => {
    if (!editBytesRef.current || commitInFlightRef.current) return false;
    commitInFlightRef.current = true;
    setEditBusy(true);
    setEditError(null);
    try {
      const { editImage } = await import('../imageedit-pdfium');
      const r = await editImage(editBytesRef.current, pageIndex, edit);
      await acceptEditBytes(pageIndex, r.bytes);
      setEditNote(r.note ?? done);
      if (edit.kind === 'delete') {
        // Undo exactly this delete — only while it's still the latest step.
        const stack = textEditUndoStackRef.current;
        const depth = stack.length;
        const mark = stack[depth - 1];
        const deletedBytes = editBytesRef.current;
        notify('Image deleted.', {
          testId: 'image-deleted',
          action: {
            label: 'Undo',
            valid: () => textEditingRef.current && editBytesRef.current === deletedBytes && textEditUndoStackRef.current.length === depth && textEditUndoStackRef.current[depth - 1] === mark,
            onClick: () => editStepRef.current.undo(),
          },
        });
      }
      onEdited?.();
      return true;
    } catch (e) {
      setEditError(e instanceof Error ? e.message : 'The image edit failed — the document is unchanged.');
      return false;
    } finally {
      commitInFlightRef.current = false;
      setEditBusy(false);
      drainCommitQueue();
    }
  };

  const commitTextEdit = async (pageIndex: number, run: PdfTextRun, spans: EditSpan[], analysis: RunAnalysis | null, listedFrom?: Uint8Array | null) => {
    if (!editBytesRef.current || !docCap) return;
    if (commitInFlightRef.current) {
      commitQueueRef.current.push({ args: [pageIndex, run, spans, analysis], bytes: editBytesRef.current });
      return;
    }
    commitInFlightRef.current = true;
    setEditBusy(true);
    setEditError(null);
    try {
      // Queued behind another commit: the run's object indices came from the
      // bytes before it. Re-find the run (same text, same place) in the current
      // bytes — or say so; never apply stale indices blindly.
      if (listedFrom && listedFrom !== editBytesRef.current) {
        const [{ listTextRuns }, { reResolveRun }] = await Promise.all([import('../textedit-pdfium'), import('../textedit-queue')]);
        const fresh = reResolveRun(await listTextRuns(editBytesRef.current, pageIndex), run);
        if (!fresh) {
          setEditError(`An edit to “${run.text.slice(0, 40)}” couldn’t be applied because that text changed in the meantime — please make it again.`);
          return;
        }
        run = fresh;
        if (run.invisible) analysis = null; // re-read against the new bytes below
      }
      const size = docCap.getDocument(documentId)?.pages?.[pageIndex]?.size as { width: number; height: number } | undefined;
      // A scanned line's commit needs its read-back (erased patch + style).
      if (run.invisible && !analysis && size) {
        const { analyzeRun } = await import('../textedit-analyze');
        analysis = await analyzeRun(editBytesRef.current, pageIndex, run, size);
        run = analysis.run;
      }
      let out: Uint8Array;
      let substituted = false;
      let residual = false;
      let glyphNote: string | null = null;
      // Scanned (OCR) lines always replace what is seen; Overlay / Secure apply to real text.
      const bake = overlayModeRef.current && overlayBakeRef.current && !run.invisible;
      if (bake && renderCap && size) {
        // Secure overlay: render the page, paint the cover + the new spans on the
        // canvas, and rebuild the page as an image (reusing the redaction flatten)
        // — the original glyphs are rasterized away, not merely covered.
        const { renderPageImage } = await import('../textedit-pdfium');
        // Without annotations: the page is replaced in place and its annotations
        // stay live on top (BUG-5), so baking them into the image would double them.
        const blob = await renderPageImage(editBytesRef.current, pageIndex, size.width * SCALE, { withAnnotations: false });
        const pad = Math.max(0.5, run.fontSizePt * 0.06);
        const png = await flattenPageWithOverlay(blob, {
          x: (run.left - pad) / size.width,
          y: (size.height - run.top - pad) / size.height,
          w: (run.right - run.left + pad * 2) / size.width,
          h: (run.top - run.bottom + pad * 2) / size.height,
          originX: (run.upright === false ? run.matrix[4] : (run.spans[0]?.left ?? run.left)) / size.width,
          baselineY: (size.height - (run.upright === false ? run.matrix[5] : run.baseline)) / size.height,
          matrix: run.matrix,
          frame: run.upright === false ? { u0: run.u0, u1: run.u1, v0: run.v0, v1: run.v1, pad } : undefined,
          pageHeightPt: size.height,
          spans,
          bg: analysis ? `rgb(${analysis.bg.join(',')})` : 'white',
        });
        const { buildRedactedPdf } = await import('../redact');
        out = await buildRedactedPdf(editBytesRef.current, [{ pageIndex, png }]);
        substituted = false;
        residual = false; // rasterized → the original text is truly removed
      } else {
        const [{ commitRunEdit }, { resolveEditFont }, { firstUnencodable }] = await Promise.all([
          import('../textedit-commit'),
          import('../textedit-fonts'),
          import('../textedit-pdfium'),
        ]);
        const r = await commitRunEdit(editBytesRef.current, {
          pageIndex,
          run,
          spans,
          mode: overlayModeRef.current ? 'overlay' : 'direct',
          bgColor: analysis?.bg,
          patch: run.invisible && analysis ? { png: analysis.patch.png, rect: analysis.patch.rect } : undefined,
          resolveFont: async (style, text) => {
            const rf = await resolveEditFont(style.fontBaseName, style.fontWeight, style.fontItalic, text, firstUnencodable(text) != null);
            return rf ? { bytes: rf.bytes, preserved: rf.typefacePreserved, name: rf.name } : null;
          },
        });
        if (r.unchanged) return;
        out = r.bytes;
        substituted = r.substituted;
        residual = r.residual;
        // Say exactly which characters the document's own font couldn't draw.
        const fb = (r.fallbacks ?? []).filter((f) => f.missing.length && f.quality !== 'same');
        if (fb.length) {
          glyphNote = fb
            .map((f) => `“${f.font}” is embedded without ${f.missing.map((c) => `“${c}”`).join(', ')}, so ${f.missing.length > 1 ? 'those characters use' : 'that character uses'} ${f.used}${f.quality === 'match' ? ' (a matching face)' : ' (a substitute)'}. The rest keeps the original font.`)
            .join(' ');
        }
      }
      await acceptEditBytes(pageIndex, out);
      markGuideDone('edit');
      // Be honest about what an edit did. Residual (original still in the file)
      // is the more serious disclosure, so it takes precedence.
      setEditNote(
        run.invisible
          ? 'Scanned text replaced — the new words are on the page and searchable. The old words are painted over in the scan image, not removed from the file; use Redaction to remove them for good.'
          : bake
            ? 'Secure edit applied — the original text was removed and this page is now a flattened image (its text is no longer selectable).'
            : residual
              ? 'The original text may still be present in the file. Text edit does not securely remove content — use Redaction, or the Secure toggle.'
              : glyphNote
                ? glyphNote
                : substituted
                  ? 'This font isn’t available, so the changed words use a close standard font. Edits don’t reflow the paragraph.'
                  : null,
      );
      onEdited?.();
    } catch (e) {
      setEditError(e instanceof Error ? e.message : 'Edit failed — the document is unchanged.');
    } finally {
      commitInFlightRef.current = false;
      setEditBusy(false);
      // Flush the next commit that queued while this one ran (chain directly —
      // don't rely on the not-yet-rendered editBusy state clearing).
      drainCommitQueue();
    }
  };

  // Redact the current text selection: convert each selected line's rect (page
  // points) into a fractional redaction mark, then enter redact mode so the user
  // can review + Apply. Per-line `segmentRects` give tight boxes over wrapped
  // text rather than one loose bounding box.
  const redactSelection = () => {
    if (!selectionCap || !docCap) return;
    ensureWrite();
    const doc = docCap.getDocument(documentId);
    const sel = selectionCap.getFormattedSelection(documentId) ?? [];
    const marks: RedactRect[] = [];
    for (const s of sel) {
      const size = doc?.pages?.[s.pageIndex]?.size;
      if (!size) continue;
      const rects = s.segmentRects?.length ? s.segmentRects : [s.rect];
      for (const r of rects) {
        marks.push({
          id: nextRedactId(),
          pageIndex: s.pageIndex,
          x: r.origin.x / size.width,
          // Selection rects are already TOP-LEFT page points (the same space
          // the search highlights and comment pins draw in) — no y-flip. A flip
          // mirrored the mark and left the selected text in the file (UXD-2).
          y: r.origin.y / size.height,
          w: r.size.width / size.width,
          h: r.size.height / size.height,
        });
      }
    }
    selectionCap.clear(documentId);
    if (marks.length) {
      setRedactions((prev) => [...prev, ...marks]);
      setRedacting(true);
    }
  };

  // Redact every match of the current search: convert each hit's rects (page
  // points) into fractional marks, then enter redact mode for review + Apply.
  const redactSearchMatches = (
    results: { pageIndex: number; rects: { origin: { x: number; y: number }; size: { width: number; height: number } }[] }[],
  ) => {
    if (!docCap) return;
    const doc = docCap.getDocument(documentId);
    const marks: RedactRect[] = [];
    for (const res of results) {
      const size = doc?.pages?.[res.pageIndex]?.size;
      if (!size) continue;
      for (const r of res.rects) {
        marks.push({
          id: nextRedactId(),
          pageIndex: res.pageIndex,
          x: r.origin.x / size.width,
          // Search rects are TOP-LEFT page points (SearchHighlights draws them
          // as-is) — no y-flip (UXD-3).
          y: r.origin.y / size.height,
          w: r.size.width / size.width,
          h: r.size.height / size.height,
        });
      }
    }
    if (marks.length) {
      setRedactions((prev) => [...prev, ...marks]);
      setRedacting(true);
      setSearchOpen(false);
    }
  };

  // Entering a read-only view (View mode OR full-screen presentation): drop any
  // active tool + selection so no crosshair/handles linger. This is the *gentle*
  // cleanup — it must NOT discard in-progress edits (pending image, redaction
  // marks), so a quick full-screen peek doesn't wipe your work.
  useEffect(() => {
    if (!editing) {
      annoApi?.setActiveTool(null);
      annoApi?.deselectAnnotation();
    }
  }, [editing, annoApi]);

  // Truly leaving edit (mode → View): tear down every editing surface so none
  // persists in read-only mode — pending placements, redaction marks, the
  // organize / signature modals, and any armed signature placement.
  // C-4: use refs (not state) to read editDirty/editBytes so this effect never
  // stales — adding them as deps would cause it to re-fire on every commit.
  useEffect(() => {
    // A selection never survives a mode switch (its colour bar would float over
    // the page in View, and reappear stale when coming back to Edit).
    annoApi?.deselectAnnotation();
    if (mode === 'view') {
      // Preserve any text edits made before the mode switch — the same awaited
      // exit as the tool button (also for hosts that only take onDocumentUpdated).
      if (textEditingRef.current || editDirtyRef.current) void finishTextEditRef.current();
      setPendingImage(null);
      setRedacting(false);
      // Unapplied redaction marks are KEPT (hidden in View): switching modes must
      // never delete work. Back in Edit, the Redact tool shows them again.
      const kept = redactionsRef.current.length;
      if (kept) {
        notify(`${kept} redaction mark${kept === 1 ? ' is' : 's are'} kept — switch to Edit and open Redact to apply ${kept === 1 ? 'it' : 'them'}.`, { kind: 'info', testId: 'redactions-kept' });
      }
      setRedactError(null);
      setConfirmRedact(false);
      setOrganizing(false);
      setSigning(false);
      sigCap?.forDocument(documentId).deactivatePlacement();
    }
  }, [mode, sigCap, documentId]);

  // While redacting, keep the page in its native orientation so marks stay
  // aligned with the rendered bitmap (snap back if the view gets rotated).
  useEffect(() => {
    if (redacting && viewRotation !== Rotation.Degree0) {
      rotateApi?.setRotation(Rotation.Degree0);
    }
  }, [redacting, viewRotation, rotateApi]);

  // Escape cancels a pending image placement (and the redaction confirm).
  useEffect(() => {
    if (!pendingImage) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPendingImage(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [pendingImage]);

  // Escape dismisses the redaction confirm dialog (unless mid-apply).
  useEffect(() => {
    if (!confirmRedact) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !redactBusy) setConfirmRedact(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [confirmRedact, redactBusy]);

  // View mode (and presentation) is read-only: lock annotations so they can't be
  // moved/resized/deleted. They stay selectable, so clicking a note still opens
  // its comment. Edit/Suggest unlock full interaction.
  useEffect(() => {
    annoApi?.setLocked({ type: mode === 'view' || presenting ? LockModeType.All : LockModeType.None });
  }, [annoApi, mode, presenting]);

  // (EmbedPDF deselects natively on empty-canvas click now that text selection
  // is View-mode-only, so no custom background handler is needed.)

  // After placing a one-shot annotation, revert to Select so it's immediately
  // adjustable (EmbedPDF auto-selects it). Ink/markup tools stay active.
  useEffect(() => {
    if (!annoApi) return;
    return annoApi.onAnnotationEvent((ev) => {
      // A Note the user just placed opens its text editor (the Comment field in
      // the Properties panel), so typing goes into the note — not into tool
      // shortcuts (H/O/N/T…).
      if (ev.type === 'create' && annoApi.getActiveTool()?.id === 'textComment') {
        setRightPanel((cur) => { if (cur !== 'props') autoPropsRef.current = true; return 'props'; });
      }
      if (ev.type === 'create' && REVERT_AFTER_CREATE.has(annoApi.getActiveTool()?.id ?? '')) {
        annoApi.setActiveTool(null);
      }
      // Text markups (highlight/underline/strike/squiggly) are done once made:
      // don't leave them selected with a colour bar hovering over the text —
      // the next click/drag should mark more text, like Acrobat/Preview.
      const t = (ev as { annotation?: { type?: number } }).annotation?.type;
      if (ev.type === 'create' && t != null && Object.values(MARKUP_SUBTYPE).includes(t)) {
        setTimeout(() => annoApi.deselectAnnotation(), 0);
      }
    });
  }, [annoApi]);

  // Mark the document dirty (for host unsaved-changes warnings) on any
  // annotation create/update/delete.
  // `editGenRef` counts every edit, so a toast's "Undo" can tell whether
  // anything happened since the step it names (audit BUG-8).
  useEffect(() => {
    if (!annoApi) return;
    return annoApi.onAnnotationEvent((ev) => {
      if (ev.type === 'create' || ev.type === 'update' || ev.type === 'delete') {
        editGenRef.current += 1;
        onEdited?.();
      }
    });
  }, [annoApi, onEdited]);

  // Typing in a form field is an edit too (unsaved dot, autosave, tab-close guard).
  useEffect(() => {
    if (!formCap) return;
    return formCap.onFieldValueChange((e) => {
      if (!e?.documentId || e.documentId === documentId) {
        editGenRef.current += 1;
        onEdited?.();
      }
    });
  }, [formCap, onEdited, documentId]);

  // Keyboard: annotation editing shortcuts (ignored while typing in a field).
  // Suppressed while a non-annotation editing surface owns the page (redaction,
  // image placement, text edit) — otherwise ⌘A / Delete / tool letters would
  // mutate annotations hidden under those overlays. Deps include the flags so the
  // listener detaches the moment one of those surfaces activates.
  useEffect(() => {
    if (!editing || redacting || pendingImage || textEditing) return;
    // Clone an annotation shifted by (dx,dy) with a fresh id, so pasted/dup'd
    // copies are visible (not stacked) and each is its own createAnnotation
    // command → individually undoable (importAnnotations folds into the prior
    // history entry, which made undo remove the original too). transformAnnotation
    // builds a type-correct patch (rect + vertices/inkList) just like nudging.
    const cloneAnnotation = (obj: Parameters<NonNullable<typeof annoCap>['transformAnnotation']>[0], dx: number, dy: number) => {
      const r = obj.rect;
      if (!r) return { ...obj, id: genId() } as typeof obj; // no geometry to offset
      const rect = { origin: { x: r.origin.x + dx, y: r.origin.y + dy }, size: r.size };
      const patch = annoCap?.transformAnnotation(obj, { type: 'move', changes: { rect } }) ?? {};
      // Spreading the discriminated union widens its `type` discriminant; the
      // merged object is the same annotation kind as obj, so assert that back.
      return { ...obj, ...patch, id: genId() } as typeof obj;
    };
    // The single selected annotation, when it's one whose content is text.
    const textTarget = (): 'textComment' | 'freeText' | null => {
      const sel = annoApi?.getSelectedAnnotations() ?? [];
      if (sel.length !== 1) return null;
      const id = annoApi?.findToolForAnnotation(sel[0].object)?.id;
      return id === 'textComment' || id === 'freeText' || id === 'freeTextCallout' ? (id === 'textComment' ? 'textComment' : 'freeText') : null;
    };
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)) return;
      // A dialog owns the keyboard (Delete on its button must not delete the
      // selected annotation underneath).
      if (isModalOpen()) return;
      // Copy / paste selection (⌘/Ctrl+C / ⌘/Ctrl+V). Paste cascades by offset.
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'c') {
        const sel = annoApi?.getSelectedAnnotations() ?? [];
        if (sel.length) {
          e.preventDefault();
          // Image stamps (incl. signatures, subtype STAMP=13) carry their bitmap
          // in a separate creation ctx that a plain clone can't reproduce, so
          // copying them would paste a blank box — exclude them.
          clipboardRef.current = sel.map((a) => a.object).filter((o) => (o as { type?: number }).type !== 13);
        }
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'v') {
        if (annoApi && clipboardRef.current.length) {
          e.preventDefault();
          const clones = clipboardRef.current.map((o) => cloneAnnotation(o, 16, 16));
          clones.forEach((c) => annoApi.createAnnotation(c.pageIndex, c));
          clipboardRef.current = clones; // next paste cascades from here
        }
        return;
      }
      // Select all annotations (⌘/Ctrl+A) — enables bulk move/style/delete.
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'a') {
        const all = annoApi?.getAnnotations() ?? [];
        if (annoApi && all.length) {
          e.preventDefault();
          annoApi.setSelection(all.map((a) => a.object.id));
        }
        return;
      }
      // Undo / redo (⌘Z / ⌘⇧Z / Ctrl+Y) are handled by the host app so it can
      // layer a version-level undo (redaction, organize, text-edit) on top of
      // the annotation-history undo. Don't intercept them here.

      // Duplicate selection (⌘/Ctrl+D) — offset copy with a fresh id.
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'd') {
        const sel = (annoApi?.getSelectedAnnotations() ?? []).filter((a) => (a.object as { type?: number }).type !== 13);
        if (annoApi && sel.length) {
          e.preventDefault();
          sel.forEach((a) => {
            const c = cloneAnnotation(a.object, 12, 12);
            annoApi.createAnnotation(c.pageIndex, c);
          });
        }
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === 'Escape') {
        annoApi?.setActiveTool(null);
        annoApi?.deselectAnnotation();
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        const sel = annoApi?.getSelectedAnnotations() ?? [];
        if (annoApi && sel.length) {
          e.preventDefault();
          deleteWithUndo(annoApi, sel.map((a) => ({ pageIndex: a.object.pageIndex, id: a.object.id })), history);
        }
      } else if (e.key.startsWith('Arrow')) {
        // Nudge the selection: arrows move by 1pt, Shift+arrow by 10pt.
        // transformAnnotation builds a type-correct patch (rect + vertices/ink).
        // Only annotations with a rect can be nudged (skip rect-less ones).
        const sel = (annoApi?.getSelectedAnnotations() ?? []).filter((a) => a.object.rect);
        const delta: Record<string, [number, number]> = {
          ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1],
        };
        const d = delta[e.key];
        if (annoApi && annoCap && sel.length && d) {
          e.preventDefault();
          const step = e.shiftKey ? 10 : 1;
          const [dx, dy] = [d[0] * step, d[1] * step];
          annoApi.updateAnnotations(
            sel.map((a) => {
              const r = a.object.rect;
              const rect = { origin: { x: r.origin.x + dx, y: r.origin.y + dy }, size: r.size };
              return {
                pageIndex: a.object.pageIndex,
                id: a.object.id,
                patch: annoCap.transformAnnotation(a.object, { type: 'move', changes: { rect } }),
              };
            }),
          );
        }
      } else if (e.key.length === 1 && textTarget()) {
        // A selected Note / Text box: typed characters are its text, never tool
        // shortcuts. A note opens its editor and takes the character; a text
        // box (edited in place) just swallows it until it has focus.
        e.preventDefault();
        const target = textTarget();
        if (target === 'textComment') {
          setRightPanel((cur) => { if (cur !== 'props') autoPropsRef.current = true; return 'props'; });
          const ch = e.key;
          requestAnimationFrame(() => {
            const ta = document.querySelector<HTMLTextAreaElement>(`#${ROOT_ID} .cpdf__comment-input`);
            if (!ta) return;
            ta.focus();
            ta.setSelectionRange(ta.value.length, ta.value.length);
            document.execCommand('insertText', false, ch);
          });
        }
      } else if (e.key.toLowerCase() === 'v') {
        annoApi?.setActiveTool(null);
        imCapRef.current?.forDocument(documentId).activate('pointerMode');
      } else {
        const tool = TOOLS.find((t) => t.key === e.key.toLowerCase());
        if (tool) annoApi?.setActiveTool(tool.id);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [editing, redacting, pendingImage, textEditing, annoApi, annoCap, history]);

  // ── Tasks ──────────────────────────────────────────────────────────────
  // Picking an editing tool while viewing switches to the granted write mode.
  const ensureWrite = () => {
    if (mode === 'view' && writeMode) onModeChange?.(writeMode);
  };
  // "Switch to Edit" buttons where a panel needs a write mode (none for a
  // read-only role, so those panels just explain).
  const switchToWrite = writeMode && onModeChange ? () => onModeChange(writeMode) : undefined;
  const writeLabel = writeMode === 'suggest' ? 'Suggest' : 'Edit';
  // ── Prepare a form ────────────────────────────────────────────────────────
  const startFormAuthoring = () => {
    ensureWrite();
    closeInlineEditors();
    setSearchOpen(false);
    rotateApi?.setRotation(Rotation.Degree0); // drafts live in native page space
    setFormSaved(null);
    fa.start();
  };
  const armFormField = (kind: FieldKind) => {
    if (!fa.active) startFormAuthoring();
    fa.setPlacing(fa.active && fa.placing === kind ? null : kind);
  };
  // Another editing tool takes over → hide the authoring layer (drafts kept).
  useEffect(() => {
    // (View mode / presenting too: the drafts wait, the banner offers Resume.)
    if (!editing || redacting || textEditing || pendingImage || signing || organizing || activeToolId) faRef.current.pause();
  }, [editing, redacting, textEditing, pendingImage, signing, organizing, activeToolId]);
  // Existing fields: shown locked while authoring, and keep new names unique.
  useEffect(() => {
    if (!fa.active || !exportCap) return;
    let cancelled = false;
    void (async () => {
      try {
        const ab = await exportCap.saveAsCopy().toPromise();
        if (!ab || cancelled) return;
        const { listFieldWidgets } = await import('../tools/form-author');
        const list = await listFieldWidgets(new Uint8Array(ab));
        if (!cancelled) faRef.current.setExisting(list);
      } catch { if (!cancelled) faRef.current.setExisting([]); }
    })();
    return () => { cancelled = true; };
  }, [fa.active, exportCap, documentId]);
  // Pages removed under the drafts (organize / another tool) → drop the strays.
  useEffect(() => {
    const n = docCapRef.current?.getDocument(documentId)?.pages?.length ?? 0;
    if (n && faRef.current.fields.some((f) => f.pageIndex >= n)) faRef.current.reset();
  }, [documentId]);
  const detectFormFields = async (scope: 'page' | 'all') => {
    if (!exportCap || !renderCap || fa.busy) return;
    if (!fa.active) startFormAuthoring();
    fa.setBusy('detect');
    fa.setError(null);
    try {
      const ab = await exportCap.saveAsCopy().toPromise();
      if (!ab) throw new Error('Could not read the document.');
      const bytes = new Uint8Array(ab);
      const n = docCapRef.current?.getDocument(documentId)?.pages?.length ?? 0;
      const pages = scope === 'all' ? Array.from({ length: n }, (_, i) => i) : [Math.max(0, (currentPage ?? 1) - 1)];
      const [{ detectFields }, { extractPageText }] = await Promise.all([import('../tools/form-detect'), import('../extract')]);
      const taken = faRef.current.takenNames();
      const found: Proposal[] = [];
      for (const i of pages) {
        const blob = (await renderCap.forDocument(documentId).renderPage({ pageIndex: i, options: { scaleFactor: 1.5 } }).toPromise()) as Blob;
        const img = await pageGray(blob);
        const text = await extractPageText(bytes, i);
        const existing = [
          ...faRef.current.existing.filter((e) => e.pageIndex === i),
          ...faRef.current.fields.filter((f) => f.pageIndex === i),
        ];
        const props = detectFields({
          ...img,
          pageWidthPt: text.width,
          pageHeightPt: text.height,
          runs: text.runs.map((r) => ({ text: r.text, frac: r.frac })),
          existing,
        });
        for (const p of props) {
          const name = p.label ? uniqueName(p.label, taken) : defaultName(p.kind, taken);
          taken.push(name);
          found.push({ ...p, id: newFormFieldId(), pageIndex: i, name });
        }
      }
      fa.setProposals(found);
      notify(
        found.length
          ? `Found ${found.length} likely field${found.length === 1 ? '' : 's'} — review them on the page, then Add all or pick one by one.`
          : 'No blank lines or boxes found to turn into fields. Add fields from the list instead.',
        { testId: 'form-detect-done' },
      );
    } catch (e) {
      fa.setError(e instanceof Error ? e.message : 'Field detection failed.');
    } finally {
      fa.setBusy(null);
    }
  };
  const saveFormFields = async () => {
    if (!exportCap || !docCap || fa.busy || !fa.fields.length) return;
    const n = docCapRef.current?.getDocument(documentId)?.pages?.length ?? 0;
    const errs = fa.validate(n);
    if (errs.length) { fa.setError(errs[0]); return; }
    fa.setBusy('save');
    try {
      const ab = await exportCap.saveAsCopy().toPromise();
      if (!ab) throw new Error('Could not read the document.');
      const before = new Uint8Array(ab);
      const { applyFormFields } = await import('../tools/form-author');
      const { bytes: out, renamed } = await applyFormFields(before, fa.fields);
      const count = fa.fields.length;
      // In place (no remount): the new fields are live and fillable right away;
      // the host's version undo restores the document from before Save.
      await docCap.openDocumentBuffer({ buffer: out.slice().buffer as ArrayBuffer, name: 'form.pdf', autoActivate: true }).toPromise();
      if (onDocumentUpdatedRef.current) onDocumentUpdatedRef.current(out, before);
      else onDocumentReplacedRef.current?.(out, before);
      onEdited?.();
      fa.reset();
      setFormSaved(count);
      markGuideDone('forms');
      notify(
        `${count} form field${count === 1 ? '' : 's'} added — the form is ready to fill.${renamed.length ? ` Renamed ${renamed.map((r) => `“${r.from}” → “${r.to}”`).join(', ')} to stay unique.` : ''}`,
        { testId: 'form-saved', action: docUpdateUndo() },
      );
    } catch (e) {
      fa.setError(e instanceof Error ? `Couldn’t add the fields: ${e.message}` : 'Couldn’t add the fields.');
      fa.setBusy(null);
    }
  };
  const discardFormAuthoring = () => {
    if (fa.fields.length) setConfirmFormDiscard(true);
    else fa.reset();
  };

  // ── Links (Acrobat "Add/Edit link") ──────────────────────────────────────
  // LINK annotations via the EmbedPDF annotation plugin: drawn with its `link`
  // tool (or made from a text selection / the context menu), selectable with
  // move/resize handles in Edit, followed on click in View. The target is
  // written by PDFium (/A /URI or /A /GoTo) and round-trips on Download.
  type LinkDlg =
    | { kind: 'drawn'; pageIndex: number; id: string }
    | { kind: 'rects'; rects: { pageIndex: number; rect: AnnoRect }[] }
    | { kind: 'edit'; pageIndex: number; id: string; spec: LinkSpec };
  const [linkDlg, setLinkDlg] = useState<LinkDlg | null>(null);
  const linkHintRef = useRef(0);
  const pageTopOf = useCallback(
    (pi: number) => (docCapRef.current?.getDocument(documentId)?.pages?.[pi]?.size as { height: number } | undefined)?.height ?? 792,
    [documentId],
  );
  /** Ask before leaving the app; only http(s) / mailto ever open. */
  const openExternal = useCallback((uri: string) => {
    if (!isSafeUri(uri)) {
      notify('This link can’t be opened — it isn’t a web or email address.', { kind: 'error' });
      return;
    }
    const mail = /^mailto:/i.test(uri);
    notify(mail ? `Send an email to ${uriLabel(uri)}?` : `Open ${uriLabel(uri)}? It opens in a new tab.`, {
      kind: 'info',
      testId: 'link-confirm',
      action: { label: mail ? 'Write email' : 'Open', onClick: () => window.open(uri, '_blank', 'noopener,noreferrer') },
    });
  }, []);
  useEffect(() => {
    if (!annoCap) return;
    return annoCap.onNavigate((ev) => {
      if (ev.documentId !== documentId) return;
      if (ev.result.outcome === 'uri') openExternal(ev.result.uri);
      else if (ev.result.outcome === 'destination') scrollProvidesRef.current?.scrollToPage({ pageNumber: ev.result.destination.pageIndex + 1 });
      else if (ev.result.outcome === 'unsupported') notify('This link points somewhere Casual PDF can’t open (another file or an app).', { kind: 'info' });
    });
  }, [annoCap, documentId, openExternal]);
  // A link drawn with the tool has no destination yet → ask where it goes.
  useEffect(() => {
    if (!annoApi) return;
    return annoApi.onAnnotationEvent((ev) => {
      if (ev.type !== 'create') return;
      const a = ev.annotation as { type?: number; id: string; pageIndex: number; target?: unknown };
      if (a.type !== 2 || a.target || annoApi.getActiveTool()?.id !== 'link') return;
      annoApi.setActiveTool(null);
      if (linkHintRef.current) dismissToast(linkHintRef.current);
      setLinkDlg({ kind: 'drawn', pageIndex: a.pageIndex, id: a.id });
    });
  }, [annoApi]);
  const linkDefaults = () => {
    const d = (annoCap?.getTool('link')?.defaults ?? {}) as Record<string, unknown>;
    return { strokeColor: '#1a5fd6', strokeWidth: 1, strokeStyle: 4 /* UNDERLINE */, flags: ['print'], ...d };
  };
  const linkTargetOf = (id: string): LinkTarget | undefined =>
    (annoApi?.getAnnotationById(id)?.object as { target?: LinkTarget } | undefined)?.target;
  const editLink = (pageIndex: number, id: string) => {
    ensureWrite();
    setLinkDlg({ kind: 'edit', pageIndex, id, spec: specFromTarget(linkTargetOf(id)) });
  };
  const removeLink = (pageIndex: number, id: string) => {
    ensureWrite();
    deleteWithUndo(annoApi, [{ pageIndex, id }], history);
  };
  const followLink = (id: string) => {
    const t = linkTargetOf(id);
    if (t) void annoApi?.navigateTarget(t as never);
    else notify('This link has no destination yet.', { kind: 'info' });
  };
  const linkFromSelection = () => {
    const sel = selectionCap?.getFormattedSelection(documentId) ?? [];
    if (!sel.length) return;
    ensureWrite();
    setLinkDlg({ kind: 'rects', rects: sel.map((s) => ({ pageIndex: s.pageIndex, rect: s.rect as AnnoRect })) });
    selectionCap?.clear(documentId);
  };
  const linkAt = (pageIndex: number, x: number, y: number) => {
    ensureWrite();
    const size = docCap?.getDocument(documentId)?.pages?.[pageIndex]?.size as { width: number; height: number } | undefined;
    const w = 120;
    const h = 20;
    const ox = Math.max(0, Math.min(x, (size?.width ?? x + w) - w));
    const oy = Math.max(0, Math.min(y, (size?.height ?? y + h) - h));
    setLinkDlg({ kind: 'rects', rects: [{ pageIndex, rect: { origin: { x: ox, y: oy }, size: { width: w, height: h } } }] });
  };
  const submitLink = (target: LinkTarget) => {
    const dlg = linkDlg;
    setLinkDlg(null);
    if (!dlg || !annoApi) return;
    if (dlg.kind === 'rects') {
      const ids: string[] = [];
      for (const r of dlg.rects) {
        const id = genId();
        ids.push(id);
        annoApi.createAnnotation(r.pageIndex, { ...linkDefaults(), type: 2, id, pageIndex: r.pageIndex, rect: r.rect, target } as Parameters<NonNullable<typeof annoApi>['createAnnotation']>[1]);
      }
      const last = dlg.rects[dlg.rects.length - 1];
      if (last && mode !== 'view') setTimeout(() => annoApi.selectAnnotation(last.pageIndex, ids[ids.length - 1]), 0);
    } else {
      annoApi.updateAnnotations([{ pageIndex: dlg.pageIndex, id: dlg.id, patch: { target } as never }]);
      setTimeout(() => annoApi.selectAnnotation(dlg.pageIndex, dlg.id), 0);
    }
    notify(dlg.kind === 'edit' ? `Link updated — ${describeTarget(target)}.` : `Link added — ${describeTarget(target)}.`, { testId: 'link-saved' });
  };
  const cancelLink = () => {
    const dlg = linkDlg;
    setLinkDlg(null);
    // A drawn area without a destination isn't a link — take it back out.
    if (dlg?.kind === 'drawn') annoApi?.deleteAnnotations([{ pageIndex: dlg.pageIndex, id: dlg.id }]);
  };
  const removeFromDialog = () => {
    const dlg = linkDlg;
    setLinkDlg(null);
    if (dlg && dlg.kind !== 'rects') removeLink(dlg.pageIndex, dlg.id);
  };
  // Hover: show where a link goes (imperative tooltip — no re-render per move).
  const linkTipRef = useRef<HTMLDivElement>(null);
  const linkTipRaf = useRef(0);
  const hideLinkTip = () => {
    cancelAnimationFrame(linkTipRaf.current);
    const el = linkTipRef.current;
    if (el && !el.hidden) el.hidden = true;
  };
  const hoverLink = (e: React.PointerEvent) => {
    if (e.pointerType === 'touch' || e.buttons) { hideLinkTip(); return; }
    const x = e.clientX;
    const y = e.clientY;
    cancelAnimationFrame(linkTipRaf.current);
    linkTipRaf.current = requestAnimationFrame(() => {
      const el = linkTipRef.current;
      if (!el || !annoApi) return;
      const links = (annoApi.getAnnotations() ?? []).filter((a) => (a.object as { type?: number }).type === 2);
      const hit = links.length ? pageAt(x, y) : null;
      const pt = hit?.pt;
      const top = pt ? [...links].reverse().find((a) => a.object.pageIndex === hit!.pageIndex && ptInRect(pt, a.object.rect as AnnoRect)) : undefined;
      if (!top) { if (!el.hidden) el.hidden = true; return; }
      const text = describeTarget((top.object as { target?: LinkTarget }).target) + (mode === 'view' ? '' : ' · right-click to edit');
      if (el.textContent !== text) el.textContent = text;
      el.hidden = false;
      const w = el.offsetWidth;
      el.style.left = `${Math.max(8, Math.min(x + 14, window.innerWidth - w - 8))}px`;
      el.style.top = `${Math.min(y + 18, window.innerHeight - 40)}px`;
    });
  };
  useEffect(() => () => cancelAnimationFrame(linkTipRaf.current), []);

  // ── Bookmarks: write /Outlines (pdf-lib) and swap the document in place ──
  const bookmarkCurrentDest = (): OutlineDest => {
    const m = scrollProvidesRef.current?.getMetrics();
    const cur = m?.currentPage ?? currentPage ?? 1;
    const vis = m?.pageVisibilityMetrics?.find((p) => p.pageNumber === cur);
    const fromTop = vis && vis.original.pageY > 1 ? Math.round(vis.original.pageY) : 0;
    return { pageIndex: cur - 1, fit: 'xyz', fromTop, zoom: null };
  };
  const goToBookmark = (it: OutlineItem) => {
    if (it.uri) { openExternal(it.uri); return; }
    const d = it.dest;
    if (!d) { notify('This bookmark has no destination. Right-click it → Set destination to current view.', { kind: 'info' }); return; }
    const h = pageTopOf(d.pageIndex);
    const fromTop = d.fromTop ?? (d.fit !== 'page' && d.top != null ? Math.max(0, h - d.top) : 0);
    document.dispatchEvent(new Event('cpdf:navigate'));
    scrollProvidesRef.current?.scrollToPage({ pageNumber: d.pageIndex + 1, pageCoordinates: fromTop > 1 ? { x: 0, y: fromTop } : undefined });
  };
  const commitOutline = async (items: OutlineItem[]): Promise<boolean> => {
    if (!exportCap || !docCap) return false;
    try {
      const ab = await exportCap.saveAsCopy().toPromise();
      if (!ab) throw new Error('Could not read the document.');
      const srcBytes = new Uint8Array(ab);
      const out = await writeOutline(srcBytes, items);
      const buffer = out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength) as ArrayBuffer;
      if (onDocumentUpdatedRef.current || !onDocumentReplacedRef.current) {
        await docCap.openDocumentBuffer({ buffer, name: 'bookmarks.pdf', autoActivate: true }).toPromise();
        onDocumentUpdatedRef.current?.(out, srcBytes);
      } else {
        onDocumentReplacedRef.current(out, srcBytes);
      }
      onEdited?.();
      const signed = await countSignatures(await loadPdf(srcBytes)).catch(() => 0);
      if (signed) notify('Bookmarks saved. This file’s digital signature doesn’t cover the change.', { kind: 'info', action: docUpdateUndo() });
      return true;
    } catch (e) {
      notify(`Couldn’t save the bookmarks: ${e instanceof Error ? e.message : 'unknown error'}`, { kind: 'error' });
      return false;
    }
  };
  const openPanelMenu = (x: number, y: number, label: string, entries: MenuEntry[], returnFocus: HTMLElement | null) => setCtxMenu({ x, y, label, entries, returnFocus });
  // ── OCR (PaddleOCR PP-OCRv5 in a worker) ──────────────────────────────────
  type OcrUi =
    | { phase: 'idle' }
    | { phase: 'offer' }
    | { phase: 'running'; label: string; pct: number }
    | { phase: 'error'; message: string; retry?: 'convert' };
  const [ocr, setOcr] = useState<OcrUi>({ phase: 'idle' });
  const ocrAbortRef = useRef<AbortController | null>(null);
  const ocrDismissedRef = useRef(false);
  // Notice scanned documents on open and OFFER to make them searchable — no
  // hunting for an OCR menu (checks the first pages' text layer once per doc).
  useEffect(() => {
    if (!exportCap || ocrDismissedRef.current || ocr.phase === 'running') return;
    let cancelled = false;
    void (async () => {
      try {
        const ab = await exportCap.saveAsCopy().toPromise();
        if (!ab || cancelled) return;
        const bytes = new Uint8Array(ab);
        const n = Math.min(3, docCapRef.current?.getDocument(documentId)?.pages?.length ?? 0);
        if (!n) return;
        const { extractPageText } = await import('../extract');
        const { looksScanned, pagesHaveImages } = await import('../ocr');
        const images = await pagesHaveImages(bytes, n);
        if (!images.every(Boolean) || cancelled) return; // forms / vector / blank pages aren't scans
        const texts = [];
        for (let i = 0; i < n; i++) texts.push({ ...(await extractPageText(bytes, i)), hasImage: images[i] });
        if (!cancelled && looksScanned(texts)) setOcr((cur) => (cur.phase === 'idle' ? { phase: 'offer' } : cur));
      } catch { /* detection is best-effort */ }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [documentId, exportCap]);
  const runOcr = async () => {
    if (!exportCap || !renderCap || !docCap || ocr.phase === 'running') return;
    closeInlineEditors();
    const ac = new AbortController();
    ocrAbortRef.current = ac;
    const mb = (n: number) => `${(n / 1e6).toFixed(1)} MB`;
    try {
      setOcr({ phase: 'running', label: 'Preparing…', pct: 0 });
      const ab = await exportCap.saveAsCopy().toPromise();
      if (!ab) throw new Error('Could not read the document.');
      const bytes = new Uint8Array(ab);
      const n = docCapRef.current?.getDocument(documentId)?.pages?.length ?? 0;
      const { recognizePages, addTextLayer } = await import('../ocr');
      const pages = await recognizePages(
        Array.from({ length: n }, (_, i) => i),
        async (i) => (await renderCap.forDocument(documentId).renderPage({ pageIndex: i, options: { scaleFactor: 2 } }).toPromise()) as Blob,
        {
          signal: ac.signal,
          onProgress: (p) =>
            setOcr({
              phase: 'running',
              label: p.stage === 'download'
                ? `Downloading the text-recognition model (first time only) — ${mb(p.done)}${p.total ? ` of ${mb(p.total)}` : ''}`
                : `Recognizing text — page ${Math.min(p.done + 1, p.total)} of ${p.total}`,
              pct: p.total ? p.done / p.total : 0,
            }),
        },
      );
      setOcr({ phase: 'running', label: 'Adding the searchable text layer…', pct: 1 });
      const out = await addTextLayer(bytes, pages);
      const lines = pages.reduce((a, p) => a + p.lines.filter((l) => l.score >= 0.5).length, 0);
      // Apply in place (no remount): same page, the scan looks identical, but its
      // words are now searchable, selectable and readable by the AI + screen readers.
      await docCap.openDocumentBuffer({ buffer: out.slice().buffer as ArrayBuffer, name: 'ocr.pdf', autoActivate: true }).toPromise();
      if (onDocumentUpdatedRef.current) onDocumentUpdatedRef.current(out, bytes);
      else onDocumentReplacedRef.current?.(out, bytes);
      onEdited?.();
      ocrDismissedRef.current = true;
      setOcr({ phase: 'idle' });
      notify(`Text recognized — ${lines} lines on ${pages.length} page${pages.length === 1 ? '' : 's'}. Search, select and Ask AI now work.`, {
        testId: 'ocr-done',
        action: { label: 'Find text', onClick: () => setSearchOpen(true) },
      });
    } catch (e) {
      if (ac.signal.aborted) setOcr({ phase: 'idle' });
      else setOcr({ phase: 'error', message: e instanceof Error ? e.message : 'Text recognition failed.' });
    } finally {
      ocrAbortRef.current = null;
    }
  };
  // Convert scan → editable PDF. The host's tools hub owns the full flow
  // (options, original-vs-recreated review); without one, recreate the document
  // with the defaults and apply it in place.
  const runConvertEditable = async () => {
    const host = actions.find((a) => a.id === 'tool-scan-to-editable');
    ocrDismissedRef.current = true;
    if (ocr.phase === 'offer') setOcr({ phase: 'idle' });
    if (host) { host.onSelect(); return; }
    if (!exportCap || !docCap || ocr.phase === 'running') return;
    closeInlineEditors();
    const ac = new AbortController();
    ocrAbortRef.current = ac;
    const mb = (n: number) => `${(n / 1e6).toFixed(1)} MB`;
    try {
      setOcr({ phase: 'running', label: 'Preparing…', pct: 0 });
      const ab = await exportCap.saveAsCopy().toPromise();
      if (!ab) throw new Error('Could not read the document.');
      const bytes = new Uint8Array(ab);
      const { analyzeScan, buildDigitalPdf } = await import('../ocr/convert');
      const a = await analyzeScan(bytes, {
        signal: ac.signal,
        onProgress: (p) => setOcr({
          phase: 'running',
          label: p.stage === 'download'
            ? `Downloading the text-recognition model (first time only) — ${mb(p.done)}${p.total ? ` of ${mb(p.total)}` : ''}`
            : `Recreating as a digital document — page ${Math.min(p.done + 1, p.total)} of ${p.total}`,
          pct: p.total ? p.done / p.total : 0,
        }),
      });
      if (!a.pages.length) throw new Error('No text or pictures were found to recreate.');
      setOcr({ phase: 'running', label: 'Typesetting the document…', pct: 1 });
      const { bytes: out, report } = await buildDigitalPdf(a.pages);
      await docCap.openDocumentBuffer({ buffer: out.slice().buffer as ArrayBuffer, name: 'editable.pdf', autoActivate: true }).toPromise();
      if (onDocumentUpdatedRef.current) onDocumentUpdatedRef.current(out, bytes);
      else onDocumentReplacedRef.current?.(out, bytes);
      onEdited?.();
      setOcr({ phase: 'idle' });
      notify(`Recreated ${report.pages} page${report.pages === 1 ? '' : 's'} as a digital document${report.flagged.length ? ` — ${report.flagged.length} word${report.flagged.length === 1 ? '' : 's'} to check (marked with notes)` : ''}.`, { testId: 'convert-done' });
    } catch (e) {
      if (ac.signal.aborted) setOcr({ phase: 'idle' });
      else setOcr({ phase: 'error', message: e instanceof Error ? e.message : 'The conversion failed.', retry: 'convert' });
    } finally {
      ocrAbortRef.current = null;
    }
  };
  const hasHostConvert = actions.some((a) => a.id === 'tool-scan-to-editable');
  // One "Rotate pages": when the host ships the Rotate pages tool (all / odd /
  // even / range, written as /Rotate and shown rotated here) it IS the rotate
  // command; the organizer still rotates selected pages from its grid (UXD-15).
  const hostRotate = actions.find((a) => a.id === 'tool-rotate');

  const toggleRight = (p: Exclude<RightPanel, null>) => { autoPropsRef.current = false; setRightPanel((cur) => (cur === p ? null : p)); };
  // Tool options live in the left tool panel (Acrobat) and the selected
  // object's bar — picking a tool never opens/closes a side panel, so the page
  // never jumps sideways under the pointer between two strokes.
  // Welcome-screen shortcuts and deep links (`?tool=`): run the chosen job
  // once, when the document is ready (pages known, render + export available).
  const startedRef = useRef(false);
  const pagesReady = (docCap?.getDocument(documentId)?.pages?.length ?? 0) > 0;
  useEffect(() => {
    if (startedRef.current || !annoApi || !exportCap || !renderCap || !pagesReady) return;
    if (initialTask === 'read' && !initialCommand) return;
    startedRef.current = true;
    if (initialTask === 'comment') { setRightPanel('comments'); annoApi.setActiveTool('highlight'); }
    else if (initialTask === 'draw') annoApi.setActiveTool('ink');
    else if (initialTask === 'edit') void toggleTextEdit();
    else if (initialTask === 'redact') toggleRedact();
    else if (initialTask === 'pages') setOrganizing(true);
    else if (initialTask === 'sign') setSigning(true);
    if (initialCommand) {
      const c = commandsRef.current.find((x) => x.id === initialCommand);
      if (c && !c.disabled) c.run();
    }
    onStarted?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [annoApi, exportCap, renderCap, pagesReady, initialTask, initialCommand]);
  // ⌘K / Ctrl+K: search every tool and command.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setPaletteOpen((v) => !v); }
      // ⌘⇧U / Ctrl+Shift+U: read aloud (Edge's shortcut).
      else if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'u') { e.preventDefault(); commandsRef.current.find((c) => c.id === 'read-aloud')?.run(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  // ⌘/Ctrl + = / − / 0 zoom the DOCUMENT (not the browser page) while focus is
  // in the editor — every PDF reader does this; browser zoom just blows up the chrome.
  const { provides: zoomKeysApi } = useZoom(documentId);
  useEffect(() => {
    if (!zoomKeysApi) return;
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
      const t = e.target as Element | null;
      const inEditor = !t || t === document.body || t === document.documentElement || !!t.closest?.(`#${ROOT_ID}`);
      if (!inEditor) return;
      const k = e.key;
      if (k === '=' || k === '+' || e.code === 'NumpadAdd') { e.preventDefault(); zoomKeysApi.zoomIn(); }
      else if (k === '-' || k === '_' || e.code === 'NumpadSubtract') { e.preventDefault(); zoomKeysApi.zoomOut(); }
      else if (k === '0' || e.code === 'Numpad0') { e.preventDefault(); zoomKeysApi.requestZoom(1); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [zoomKeysApi]);
  const canWrite = writeMode !== null;
  const tool = (id: string, group: string): Command => {
    const t = TOOLS.find((x) => x.id === id)!;
    return { id: `tool-${id}`, label: t.label, group, keys: t.key.toUpperCase(), icon: t.icon, disabled: !canWrite, run: () => { ensureWrite(); annoApi?.setActiveTool(id); } };
  };
  const horizontal = scrollDir === 'horizontal';
  const openOrganize = () => { ensureWrite(); closeInlineEditors(); setOrganizing(true); };
  // THE command list: the ⌘K palette renders it, and host menus read it via
  // `CasualPdfApi.getCommands()` — one source for names, shortcuts and state.
  // Read aloud from the selection when there is one, else the current page.
  const readFromHere = async (pageIndex?: number) => {
    const sel = selectionCap?.getFormattedSelection(documentId) ?? [];
    let from: string | undefined;
    let page = pageIndex ?? Math.max(0, (scrollProvides?.getMetrics()?.currentPage ?? currentPage ?? 1) - 1);
    if (sel.length) {
      try { from = ((await selectionCap?.getSelectedText(documentId)?.toPromise()) ?? []).join(' '); } catch { /* read the page */ }
      page = sel[0]!.pageIndex;
    }
    readAloud.start(page, from);
  };
  const commands: Command[] = [
    // View
    { id: 'zoom-in', label: 'Zoom in', group: 'View', keys: '⌘+', icon: 'zoom-in', run: () => zoomApi?.zoomIn() },
    { id: 'zoom-out', label: 'Zoom out', group: 'View', keys: '⌘−', icon: 'zoom-out', run: () => zoomApi?.zoomOut() },
    { id: 'zoom-actual', label: 'Actual size', group: 'View', keys: '⌘0', icon: 'search', checked: zoomState?.zoomLevel === 1, run: () => zoomApi?.requestZoom(1) },
    { id: 'fit-width', label: 'Fit width', group: 'View', icon: 'fit-width', checked: zoomState?.zoomLevel === ZoomMode.FitWidth, run: () => zoomApi?.requestZoom(ZoomMode.FitWidth) },
    { id: 'fit-page', label: 'Fit page', group: 'View', icon: 'fit-page', checked: zoomState?.zoomLevel === ZoomMode.FitPage, run: () => zoomApi?.requestZoom(ZoomMode.FitPage) },
    { id: 'rotate-view', label: 'Rotate view clockwise', group: 'View', icon: 'rotate', disabled: redacting, run: () => rotateApi?.rotateForward() },
    { id: 'spread', label: 'Two-page spread', group: 'View', icon: 'spread', checked: spreadMode !== SpreadMode.None, run: () => spreadApi?.setSpreadMode(spreadMode === SpreadMode.None ? SpreadMode.Odd : SpreadMode.None) },
    {
      id: 'scroll-horizontal', label: 'Horizontal scrolling', group: 'View', icon: 'scroll-h', checked: horizontal,
      run: () => {
        const next = !horizontal;
        setScrollDir(next ? 'horizontal' : 'vertical');
        scrollCap?.setScrollStrategy(next ? ScrollStrategy.Horizontal : ScrollStrategy.Vertical, documentId);
      },
    },
    { id: 'thumbs', label: 'Page thumbnails', group: 'View', icon: 'thumbnails', checked: leftPanel === 'thumbs', run: () => toggleLeft('thumbs') },
    { id: 'outline', label: 'Bookmarks', group: 'View', icon: 'outline', checked: leftPanel === 'outline', run: () => toggleLeft('outline') },
    { id: 'comments', label: 'Comments panel', group: 'View', icon: 'comments', checked: rightPanel === 'comments', run: () => toggleRight('comments') },
    { id: 'props', label: 'Properties panel', group: 'View', icon: 'properties', checked: rightPanel === 'props', run: () => toggleRight('props') },
    ...(aiPanel ? [{ id: 'ai', label: 'Ask AI about this PDF', group: 'View', icon: 'sparkles' as IconName, checked: rightPanel === 'ai', run: () => toggleRight('ai') }] : []),
    { id: 'fullscreen', label: 'Full screen', group: 'View', icon: 'fullscreen-enter', checked: fs.isFullscreen, run: () => fsApi?.toggleFullscreen(ROOT_ID) },
    { id: 'find', label: 'Find in document', group: 'View', keys: '⌘F', icon: 'search', run: openFind },
    { id: 'read-aloud', label: readAloud.open ? 'Stop reading aloud' : 'Read aloud', group: 'View', keys: '⌘⇧U', icon: 'speaker', checked: readAloud.open, run: () => (readAloud.open ? readAloud.close() : readFromHere()) },
    { id: 'next', label: 'Next page', group: 'View', icon: 'chevron-right', run: () => scrollProvides?.scrollToNextPage() },
    { id: 'prev', label: 'Previous page', group: 'View', icon: 'chevron-left', run: () => scrollProvides?.scrollToPreviousPage() },
    // Tools
    { id: 'select', label: 'Select', group: 'Tools', keys: 'V', icon: 'cursor', run: () => { annoApi?.setActiveTool(null); imCap?.forDocument(documentId).activate('pointerMode'); } },
    ...['highlight', 'underline', 'strikeout', 'squiggly', 'textComment', 'freeText'].map((id) => tool(id, 'Comment & markup')),
    ...DRAW_TOOLS.map((id) => tool(id, 'Draw')),
    ...MEASURE_TOOLS.map((id) => ({ ...tool(id, 'Measure'), label: `Measure ${TOOLS.find((x) => x.id === id)!.label.toLowerCase()}` })),
    { id: 'measure-scale', label: `Measurement scale (${formatScale(measureScale)})…`, group: 'Measure', icon: 'ruler', run: () => { setToolsPanel('comment'); requestAnimationFrame(() => document.querySelector<HTMLElement>('#cpdf-tools-panel .cpdf__scale input')?.focus()); } },
    ...[...STANDARD_STAMPS, ...DYNAMIC_STAMPS].map((d): Command => ({ id: `stamp-${d.id}`, label: `Stamp: ${d.label}`, group: 'Stamps', icon: 'stamp', disabled: !canWrite, run: () => { ensureWrite(); void pickStamp(d); } })),
    ...customStamps.map((c): Command => ({ id: `stamp-custom-${c.id}`, label: `Stamp: ${c.name}`, group: 'Stamps', icon: 'stamp', disabled: !canWrite, run: () => { ensureWrite(); pickCustomStamp(c); } })),
    { id: 'stamp-new', label: 'Create custom stamp…', group: 'Stamps', icon: 'image', disabled: !canWrite, run: newCustomStamp },
    { id: 'image', label: 'Insert image', group: 'Draw', icon: 'image', disabled: !canWrite, run: () => { ensureWrite(); imageInputRef.current?.click(); } },
    { id: 'edittext', label: 'Edit text', group: 'Edit', icon: 'text-edit', disabled: !canWrite, run: () => { ensureWrite(); if (!textEditing) void toggleTextEdit(); } },
    { id: 'tool-link', label: 'Add link', group: 'Edit', icon: 'link', disabled: !canWrite, run: () => { if (activeToolId !== 'link') pickLink(); } },
    { id: 'editimages', label: 'Edit images', group: 'Edit', icon: 'image', disabled: !canWrite, run: () => { ensureWrite(); if (!textEditing) void toggleTextEdit(); } },
    // Pages (rotate / extract / delete live in the Organize grid)
    { id: 'organize', label: 'Organize pages', group: 'Pages', icon: 'organize', disabled: !canWrite, run: openOrganize },
    ...(hostRotate ? [] : [{ id: 'rotate-pages', label: 'Rotate pages', group: 'Pages', icon: 'rotate', disabled: !canWrite, run: openOrganize } as Command]),
    { id: 'extract-pages', label: 'Extract pages', group: 'Pages', icon: 'file-plus', disabled: !canWrite, run: openOrganize },
    { id: 'ocr', label: 'Recognize text (OCR)', group: 'Pages', icon: 'scan', disabled: !canWrite || ocr.phase === 'running', run: () => { ensureWrite(); void runOcr(); } },
    // The host's tools hub lists its own "Convert scan to editable PDF…" command.
    ...(hasHostConvert ? [] : [{ id: 'ocr-editable', label: 'Convert scan to editable PDF', group: 'Pages', icon: 'scan', disabled: !canWrite || ocr.phase === 'running', run: () => { ensureWrite(); void runConvertEditable(); } } as Command]),
    // Sign & protect
    { id: 'sign', label: 'Add my signature', group: 'Sign & protect', icon: 'sign', disabled: !canWrite, run: () => { ensureWrite(); closeInlineEditors(); setSigning(true); } },
    { id: 'request', label: 'Request signatures', group: 'Sign & protect', icon: 'send', run: () => setLeftPanel('signatures') },
    { id: 'prepare-form', label: 'Prepare a form', group: 'Sign & protect', icon: 'select-rect', disabled: !canWrite, run: () => { startFormAuthoring(); setToolsPanel('forms'); } },
    { id: 'detect-fields', label: 'Auto-detect form fields', group: 'Sign & protect', icon: 'search', disabled: !canWrite, run: () => { setToolsPanel('forms'); void detectFormFields('all'); } },
    { id: 'redact', label: 'Redact areas', group: 'Sign & protect', icon: 'redact', disabled: !canWrite, checked: redacting, run: () => { ensureWrite(); toggleRedact(); } },
    {
      id: 'apply-redactions',
      label: redactions.length ? `Apply ${redactions.length} redaction${redactions.length === 1 ? '' : 's'}` : 'Apply redactions',
      group: 'Sign & protect', icon: 'check', disabled: !canWrite || !redactions.length || redactBusy,
      run: () => setConfirmRedact(true),
    },
    ...actions.map((a): Command => ({ id: `host-${a.id}`, label: a.label.replace(/…$/, ''), group: a.group ?? (a.task === 'sign' ? 'Sign & protect' : a.task === 'pages' ? 'Pages' : 'More'), keys: a.keys, icon: (a.icon ?? 'info') as IconName, disabled: a.disabled, run: a.onSelect })),
  ];
  commandsRef.current = commands;

  // ── Acrobat workspace data: All tools categories, quick tools, rail ──────
  const blocked = writeMode === null;
  const roleTip = 'Your access is view-only';
  const pageSizeOf = (i: number) => docCap?.getDocument(documentId)?.pages?.[i]?.size as { width: number; height: number } | undefined;
  const pickTool = (id: string) => {
    ensureWrite();
    if (isPanning) panApi?.togglePan();
    annoApi?.setActiveTool(activeToolId === id ? null : id);
  };
  const toolDef = (id: string) => TOOLS.find((x) => x.id === id)!;
  const toolTip = (id: string) => (blocked ? roleTip : `${toolDef(id).label} (${toolDef(id).key.toUpperCase()})`);
  const toolItem = (id: string, label = toolDef(id).label): ToolItem => ({
    id, label, icon: toolDef(id).icon, keys: toolDef(id).key.toUpperCase(), active: activeToolId === id, disabled: blocked, onSelect: () => pickTool(id),
  });
  const pickSign = () => { ensureWrite(); closeInlineEditors(); setSigning(true); };
  const pickLink = () => {
    const on = activeToolId !== 'link';
    pickTool('link');
    if (on) linkHintRef.current = notify('Drag across the text or area that should become a link.', { kind: 'info', testId: 'link-hint' });
  };
  const pickTextEdit = () => { ensureWrite(); void toggleTextEdit(); };
  const pickImage = () => { ensureWrite(); imageInputRef.current?.click(); };
  const pickOcr = () => { ensureWrite(); void runOcr(); };
  const startRedact = () => { ensureWrite(); if (!redacting) toggleRedact(); };
  const hostIn = (cat: string): ToolItem[] =>
    actions
      .filter((a) => (a.category ?? (a.task === 'sign' ? 'sign' : undefined)) === cat)
      .map((a) => ({ id: `host-${a.id}`, label: a.label, icon: (a.icon ?? 'tools') as IconName, title: a.title, disabled: a.disabled, onSelect: a.onSelect }));
  // One dock beside the right rail; opening one panel closes the other.
  const openDock = (p: 'thumbs' | 'outline' | 'signatures' | 'props' | 'comments' | 'ai') => {
    if (p === 'signatures' && activeToolId) annoApi?.setActiveTool(null);
    if (p === 'props' || p === 'comments' || p === 'ai') {
      setLeftPanel(null);
      toggleRight(p);
    } else {
      setRightPanel(null);
      toggleLeft(p);
    }
  };
  const hostDownload = actions.find((a) => a.id === 'download');
  // After Save: close the panel and put the cursor in the first new field.
  const fillFormNow = () => {
    setFormSaved(null);
    setToolsPanel(null);
    // Fields are filled in View (in Edit the page belongs to the edit tools).
    if (mode !== 'view') onModeChange?.('view');
    pickSelect();
    let tries = 0;
    const focusFirst = () => {
      const f = document.querySelector<HTMLElement>('.cpdf__page input:not([type=hidden]), .cpdf__page textarea, .cpdf__page select');
      if (f) { f.scrollIntoView({ block: 'center' }); f.focus(); return; }
      if (++tries < 20) setTimeout(focusFirst, 100);
    };
    setTimeout(focusFirst, 50);
    notify('Type in a field to fill it in. Press Tab to go to the next one.', { kind: 'info', testId: 'form-fill-hint' });
  };
  const styledTool = !!activeToolId && (STROKE_TOOLS.has(activeToolId) || TEXT_TOOLS.has(activeToolId) || MARKUP_TOOLS.has(activeToolId));
  const categories: ToolCategory[] = ([
    ...(aiPanel ? [{ id: 'ai', label: 'Ask AI', icon: 'sparkles' as IconName, hue: 'var(--hue-ai)', sections: [], direct: true, onOpen: () => openDock('ai') }] : []),
    {
      id: 'edit', label: 'Edit a PDF', icon: 'text-edit', hue: 'var(--hue-edit)',
      sections: [
        { heading: 'Edit content', items: [
          { id: 'edittext', label: textEditing ? 'Stop editing text' : 'Edit text', icon: 'text-edit', title: 'Quick text edits — fix typos & short values', active: textEditing, disabled: blocked, onSelect: pickTextEdit },
          { id: 'editimages', label: textEditing ? 'Stop editing images' : 'Edit images', icon: 'image', title: 'Move, resize, crop, rotate, replace or delete the pictures in this PDF', active: textEditing, disabled: blocked, onSelect: pickTextEdit },
          toolItem('freeText', 'Add text box'),
          { id: 'image', label: 'Add image', icon: 'image', keys: 'I', disabled: blocked, onSelect: pickImage },
          { id: 'link', label: 'Add or edit link', icon: 'link', title: 'Drag over the area that should be a link — or select text and right-click → Add link', active: activeToolId === 'link', disabled: blocked, onSelect: pickLink },
        ] },
        { heading: 'Page design', items: hostIn('edit') },
      ],
      guide: blocked ? undefined : textEditing ? (
        <Guide id="edit" steps={['Click text or a picture', 'Make your change', 'Click Done']} current={editBusy ? 1 : 0} demo="edit-text"
          hint="Click any text to change it — press Enter to keep it. Click a picture to move, resize or replace it." />
      ) : activeToolId === 'link' ? (
        <Guide id="link" demo="link" hint="Drag over the text or area that should become a link." />
      ) : (
        <Guide id="edit-start" illustration="edit-text" hint="Pick Edit text or Edit images, then click on the page." />
      ),
      actions: textEditing ? (
        <button type="button" className="cpdf__btn cpdf__btn--primary" onClick={pickTextEdit} data-testid="edit-done">Done editing</button>
      ) : undefined,
    },
    {
      id: 'comment', label: 'Add comments', icon: 'comments', hue: 'var(--hue-comment)',
      sections: [
        { heading: 'Comment', grid: true, items: [toolItem('textComment'), toolItem('highlight'), toolItem('underline'), toolItem('strikeout'), toolItem('squiggly'), toolItem('freeText'), toolItem('freeTextCallout')] },
        { heading: 'Draw', grid: true, items: [toolItem('ink'), toolItem('eraser')] },
        { heading: 'Shapes', grid: true, items: SHAPE_TOOLS.filter((id) => id !== 'freeTextCallout').map((id) => toolItem(id)) },
        { heading: 'Measure', grid: true, items: MEASURE_TOOLS.map((id) => toolItem(id)) },
        { heading: 'Review', items: [{ id: 'cpanel', label: 'Show all comments', icon: 'comments', active: rightPanel === 'comments', onSelect: () => openDock('comments') }] },
      ],
      // The active tool's options sit at the TOP, so they're never below the fold.
      guide: (
        <>
          <Guide id="comment" firstUseOnly={false} hint={activeToolId ? `${toolDef(activeToolId)?.label ?? 'Tool'}: ${MEASURE_TOOLS.includes(activeToolId) ? 'drag for a distance; click points and double-click to finish an area.' : MARKUP_TOOLS.has(activeToolId) ? 'drag across the text on the page.' : 'click or drag on the page.'}` : 'Pick a tool below, then click or drag on the page.'} />
          {styledTool && editing && (
            <section className="cpdf__tp-section" aria-label="Tool options">
              <h3 className="cpdf__tp-heading">{toolDef(activeToolId!)?.label ?? 'Tool'} options</h3>
              <div className="cpdf__tp-options"><QuickStyle documentId={documentId} toolId={activeToolId} /></div>
            </section>
          )}
          {activeToolId === 'eraser' && <EraserOptions radius={eraserRadius} mode={eraserMode} onRadius={setEraserRadius} onMode={setEraserMode} />}
          {activeToolId && MEASURE_TOOLS.includes(activeToolId) && <MeasureOptions scale={measureScale} onChange={setMeasureScale} />}
        </>
      ),
      extra: (
        <>
          <StampGallery
            disabled={blocked}
            userName={identity?.name ?? 'You'}
            customs={customStamps}
            onPick={(d) => { ensureWrite(); void pickStamp(d); }}
            onPickCustom={(c) => { ensureWrite(); pickCustomStamp(c); }}
            onCreate={newCustomStamp}
            onRemove={removeCustomStamp}
          />
        </>
      ),
    },
    {
      id: 'sign', label: 'Fill & Sign', icon: 'sign', hue: 'var(--hue-sign)',
      sections: [
        { heading: 'Sign yourself', items: [{ id: 'sig', label: 'Add my signature', icon: 'sign', disabled: blocked, onSelect: pickSign }, ...hostIn('sign')] },
        { heading: 'Get signatures', items: [{ id: 'request', label: 'Request e-signatures', icon: 'send', active: leftPanel === 'signatures', onSelect: () => openDock('signatures') }] },
        { heading: 'Forms', items: [{ id: 'prepare', label: 'Prepare a form', icon: 'select-rect', disabled: blocked, onSelect: () => { if (!blocked) { startFormAuthoring(); setToolsPanel('forms'); } } }] },
      ],
      guide: blocked ? undefined : (
        <Guide id="sign" steps={['Create your signature', 'Place it on the page', 'Download']} current={signaturePlacement ? 1 : 0} demo="sign"
          hint={signaturePlacement ? 'Click on the page where your signature should go.' : 'Choose Add my signature, then draw, type or upload it.'} />
      ),
      actions: blocked ? undefined : (
        <button type="button" className="cpdf__btn cpdf__btn--primary" onClick={pickSign} data-testid="sign-primary">Add my signature</button>
      ),
    },
    {
      id: 'forms', label: 'Prepare a form', icon: 'select-rect', hue: 'var(--hue-forms, #b4501f)',
      onOpen: () => { if (!blocked) startFormAuthoring(); },
      sections: formSaved != null ? [] : [{ heading: 'Add a field', grid: true, items: fieldTypeItems(fa, blocked, armFormField) }],
      guide: blocked ? undefined : (
        <Guide
          id="forms"
          steps={['Detect or place fields', 'Name & set properties', 'Save', 'Try filling']}
          current={formSaved != null ? 3 : fa.busy === 'save' ? 2 : fa.fields.length ? 1 : 0}
          demo={!fa.fields.length && !fa.placing ? 'form' : undefined}
          firstUseOnly={false}
          hint={
            fa.placing
              ? `Click on the page where the ${KIND_LABEL[fa.placing].toLowerCase()} should go — or drag to size it.`
              : fa.fields.length
                ? fa.selected
                  ? 'Name the field and set its options below. Then Save.'
                  : `${fa.fields.length} field${fa.fields.length === 1 ? '' : 's'} placed. Click one to name it, or Save when you’re done.`
                : 'Pick a field type, then click the page. Or let Detect find the blanks for you.'
          }
          done={formSaved != null ? <>Form saved — {formSaved} field{formSaved === 1 ? '' : 's'}. Fill it in to try it, or download it.</> : undefined}
        />
      ),
      extra: blocked || formSaved != null ? undefined : (
        <FormAuthorPanel fa={fa} currentPage={currentPage ?? 1} onDetect={(sc) => void detectFormFields(sc)} />
      ),
      actions: blocked ? undefined : formSaved != null ? (
        <>
          <button type="button" className="cpdf__btn cpdf__btn--primary" onClick={fillFormNow} data-testid="form-fill-now">Fill it now</button>
          {hostDownload && <button type="button" className="cpdf__btn" disabled={hostDownload.disabled} onClick={hostDownload.onSelect}>Download</button>}
          <button type="button" className="cpdf__btn" onClick={() => startFormAuthoring()}>Add more fields</button>
        </>
      ) : (
        <FormAuthorActions fa={fa} onSave={() => void saveFormFields()} onDiscard={discardFormAuthoring} />
      ),
    },
    {
      id: 'organize', label: 'Organize pages', icon: 'organize', hue: 'var(--hue-organize)',
      onOpen: () => { if (!blocked) openOrganize(); },
      sections: [
        { heading: 'Pages', items: [
          { id: 'grid', label: 'Open page organizer', icon: 'thumbnails', active: organizing, disabled: blocked, onSelect: openOrganize },
          ...(hostRotate ? [] : [{ id: 'rotate', label: 'Rotate pages', icon: 'rotate' as IconName, disabled: blocked, onSelect: openOrganize }]),
          { id: 'extract', label: 'Extract pages', icon: 'file-plus', disabled: blocked, onSelect: openOrganize },
        ] },
        { heading: 'More', items: hostIn('organize') },
      ],
      guide: blocked ? undefined : <Guide id="organize" demo="organize" hint="Drag pages to reorder them. Select pages to rotate, delete or extract them, then Apply changes." />,
      actions: blocked ? undefined : <button type="button" className="cpdf__btn cpdf__btn--primary" onClick={openOrganize}>Open page organizer</button>,
    },
    {
      id: 'redact', label: 'Redact a PDF', icon: 'redact', hue: 'var(--hue-redact)',
      onOpen: () => { if (!blocked) startRedact(); },
      sections: [
        { heading: 'Mark', items: [
          { id: 'mark', label: redacting ? 'Stop marking' : 'Mark areas to redact', icon: 'select-rect', active: redacting, disabled: blocked, onSelect: () => { ensureWrite(); toggleRedact(); } },
          { id: 'find', label: 'Find text & redact', icon: 'search', disabled: blocked, onSelect: () => { startRedact(); openFind(); } },
        ] },
        { heading: 'Method', items: [
          { id: 'text', label: 'Remove text only', icon: 'text-tool', active: redactMode === 'text', onSelect: () => setRedactMode('text') },
          { id: 'flatten', label: 'Flatten pages', icon: 'layers', active: redactMode === 'flatten', onSelect: () => setRedactMode('flatten') },
        ] },
      ],
      guide: blocked ? undefined : (
        <Guide
          id="redact"
          steps={['Mark', 'Review', 'Apply']}
          current={redactBusy ? 2 : redactions.length ? 1 : 0}
          demo={redactions.length ? undefined : 'redact'}
          firstUseOnly={false}
          hint={redactions.length
            ? `${redactions.length} area${redactions.length === 1 ? '' : 's'} marked. Check them on the page, pick a method, then apply.`
            : 'Drag over text or an area on the page to mark it. Or use Find to mark every match.'}
          done={redactDone != null && !redactions.length ? <>Redacted {redactDone} area{redactDone === 1 ? '' : 's'} — the content is gone from the file. Download to keep it.</> : undefined}
        />
      ),
      actions: blocked ? undefined : (
        <>
          <button type="button" className="cpdf__btn cpdf__btn--primary" data-testid="redact-apply" disabled={!redactions.length || redactBusy} onClick={() => setConfirmRedact(true)}>
            {redactBusy ? 'Applying…' : redactions.length ? `Apply ${redactions.length} redaction${redactions.length === 1 ? '' : 's'}…` : 'Apply marked areas…'}
          </button>
          {redactDone != null && !redactions.length && hostDownload && <button type="button" className="cpdf__btn" onClick={hostDownload.onSelect}>Download</button>}
        </>
      ),
    },
    {
      id: 'ocr', label: 'Scan & OCR', icon: 'scan', hue: 'var(--hue-ocr)',
      sections: [{ heading: 'Recognize text', items: [
        { id: 'ocr', label: 'Recognize text in this file', icon: 'scan', disabled: blocked || ocr.phase === 'running', onSelect: pickOcr },
        { id: 'ocr-editable', label: 'Convert to editable document…', icon: 'text-edit', disabled: blocked || ocr.phase === 'running', onSelect: () => { ensureWrite(); void runConvertEditable(); } },
      ] }],
      guide: <Guide id="ocr" illustration="ocr" hint="Turns scanned pages into text you can search, select and copy. Runs on this device." />,
      actions: blocked ? undefined : (
        <button type="button" className="cpdf__btn cpdf__btn--primary" disabled={ocr.phase === 'running'} onClick={pickOcr}>{ocr.phase === 'running' ? 'Recognizing…' : 'Recognize text'}</button>
      ),
    },
    { id: 'protect', label: 'Protect a PDF', icon: 'lock', hue: 'var(--hue-protect)', sections: [{ items: hostIn('protect') }] },
    { id: 'convert', label: 'Export & convert', icon: 'convert', hue: 'var(--hue-convert)', sections: [{ items: hostIn('convert') }] },
    { id: 'optimize', label: 'Compress & optimize', icon: 'compress', hue: 'var(--hue-optimize)', sections: [{ items: hostIn('optimize') }] },
  ] as ToolCategory[]).filter((c) => c.direct || !!c.actions || c.sections.some((s) => s.items.length > 0));
  const hubActions = hostIn('hub');
  const pickCategory = (id: string) => {
    const c = categories.find((x) => x.id === id);
    if (id === 'all' || !c) { setToolsPanel('all'); return; }
    if (!c.direct) setToolsPanel(id);
    c.onOpen?.();
  };
  const onTab = (id: string) => {
    // A different tool set puts the armed comment/draw tool down (an eraser
    // used to stay armed across the Sign tab and its dialogs — UXD-21).
    if (id !== 'comment' && activeToolId) annoApi?.setActiveTool(null);
    if (toolsPanel === id) { setToolsPanel(null); return; }
    pickCategory(id);
  };
  // Quick tools — Acrobat order: Select ▸ · Add comment · Highlight ▸ · Draw ▸ · Add text · Sign ▸ · ⋯
  const [markupTool, setMarkupTool] = useState('highlight');
  const [drawTool, setDrawTool] = useState('ink');
  useEffect(() => {
    if (activeToolId && MARKUP_TOOLS.has(activeToolId)) setMarkupTool(activeToolId);
    if (activeToolId && (DRAW_TOOLS.includes(activeToolId) || MEASURE_TOOLS.includes(activeToolId))) setDrawTool(activeToolId);
  }, [activeToolId]);
  const entryOf = (id: string, cur: string): MenuEntry => ({ kind: 'item', id, label: toolDef(id).label, icon: toolDef(id).icon, keys: toolDef(id).key.toUpperCase(), checked: cur === id, disabled: blocked, onSelect: () => pickTool(id) });
  // Draw ▸ flyout: Draw · Shapes · Measure (Acrobat's grouping).
  const drawEntries = (cur: string): MenuEntry[] => [
    { kind: 'heading', id: 'h-draw', label: 'Draw' },
    ...['ink', 'eraser'].map((id) => entryOf(id, cur)),
    { kind: 'heading', id: 'h-shapes', label: 'Shapes' },
    ...SHAPE_TOOLS.map((id) => entryOf(id, cur)),
    { kind: 'heading', id: 'h-measure', label: 'Measure' },
    ...MEASURE_TOOLS.map((id) => entryOf(id, cur)),
  ];
  const openStamps = () => {
    ensureWrite();
    setToolsPanel('comment');
    requestAnimationFrame(() => {
      const el = document.getElementById('cpdf-stamps');
      el?.scrollIntoView({ block: 'nearest' });
      el?.querySelector<HTMLElement>('.cpdf__stamp')?.focus();
    });
  };
  const stampEntries: MenuEntry[] = [
    { kind: 'heading', id: 'h-std', label: 'Standard' },
    ...STANDARD_STAMPS.map((d): MenuEntry => ({ kind: 'item', id: `st-${d.id}`, label: d.label, swatch: d.color, disabled: blocked, onSelect: () => { ensureWrite(); void pickStamp(d); } })),
    { kind: 'heading', id: 'h-dyn', label: 'Dynamic (name & date)' },
    ...DYNAMIC_STAMPS.map((d): MenuEntry => ({ kind: 'item', id: `st-${d.id}`, label: d.label.replace(/ \(name & date\)$/, ''), swatch: d.color, disabled: blocked, onSelect: () => { ensureWrite(); void pickStamp(d); } })),
    ...(customStamps.length ? [{ kind: 'heading', id: 'h-cus', label: 'Custom' } as MenuEntry] : []),
    ...customStamps.map((c): MenuEntry => ({ kind: 'item', id: `st-c-${c.id}`, label: c.name, icon: 'image', disabled: blocked, onSelect: () => { ensureWrite(); pickCustomStamp(c); } })),
    { kind: 'sep', id: 'st-s' },
    { kind: 'item', id: 'st-new', label: 'Create custom stamp…', icon: 'image', disabled: blocked, onSelect: newCustomStamp },
    { kind: 'item', id: 'st-all', label: 'Show stamps panel', icon: 'stamp', onSelect: openStamps },
  ];
  const selectActive = activeToolId === null && !isPanning && !redacting && !textEditing && !pendingImage;
  // Select / Pan are set explicitly, never toggled: on touch devices EmbedPDF
  // makes Pan the DEFAULT mode, so "toggle pan off" (= back to the default)
  // would land on Pan again and Select would be unreachable.
  const pickSelect = () => { annoApi?.setActiveTool(null); imCap?.forDocument(documentId).activate('pointerMode'); };
  const pickPan = () => { annoApi?.setActiveTool(null); panApi?.enablePan(); };
  const quickTools: QuickTool[] = [
    {
      id: 'select', label: 'Select', title: isPanning ? 'Pan (drag the page)' : 'Select (V)', icon: isPanning ? 'hand' : 'cursor', active: selectActive || isPanning, onMain: pickSelect,
      flyout: { label: 'Select and pan', entries: [
        { kind: 'item', id: 'select', label: 'Select', icon: 'cursor', keys: 'V', checked: !isPanning, onSelect: pickSelect },
        { kind: 'item', id: 'pan', label: 'Pan', icon: 'hand', checked: isPanning, onSelect: pickPan },
      ] },
    },
    { id: 'note', label: 'Add comment', title: blocked ? roleTip : 'Add comment (N)', icon: 'note', active: activeToolId === 'textComment', disabled: blocked, onMain: () => pickTool('textComment') },
    {
      id: 'markup', label: toolDef(markupTool).label, title: toolTip(markupTool), icon: toolDef(markupTool).icon, active: !!activeToolId && MARKUP_TOOLS.has(activeToolId), disabled: blocked, onMain: () => pickTool(markupTool),
      flyout: { label: 'Text markup', entries: ['highlight', 'underline', 'strikeout', 'squiggly'].map((id) => entryOf(id, markupTool)) },
    },
    {
      id: 'draw', label: drawTool === 'ink' ? 'Draw' : toolDef(drawTool).label, title: toolTip(drawTool), icon: toolDef(drawTool).icon, active: !!activeToolId && (DRAW_TOOLS.includes(activeToolId) || MEASURE_TOOLS.includes(activeToolId)), disabled: blocked, onMain: () => pickTool(drawTool),
      flyout: { label: 'Draw and shapes', entries: drawEntries(drawTool) },
    },
    { id: 'text', label: 'Add text', title: blocked ? roleTip : 'Add text box (T)', icon: 'text-tool', active: activeToolId === 'freeText', disabled: blocked, onMain: () => pickTool('freeText') },
    {
      id: 'stamp', label: 'Stamp', title: blocked ? roleTip : 'Add a stamp', icon: 'stamp', active: !!pendingImage?.stamp, disabled: blocked, onMain: openStamps,
      flyout: { label: 'Stamps', entries: stampEntries },
    },
    {
      id: 'sign', label: 'Sign', title: blocked ? roleTip : 'Add my signature', icon: 'sign', disabled: blocked, onMain: pickSign,
      flyout: { label: 'Sign', entries: [
        { kind: 'item', id: 'sig', label: 'Add my signature', icon: 'sign', onSelect: pickSign },
        ...hostIn('sign').map((a): MenuEntry => ({ kind: 'item', id: a.id, label: a.label, icon: a.icon, disabled: a.disabled, onSelect: a.onSelect })),
        { kind: 'sep', id: 's' },
        { kind: 'item', id: 'request', label: 'Request e-signatures', icon: 'send', onSelect: () => openDock('signatures') },
      ] },
    },
    {
      id: 'more', label: 'More tools', title: 'More tools', icon: 'more', onMain: () => { setToolsPanel('all'); },
      flyout: { label: 'More tools', entries: [
        { kind: 'item', id: 'edittext', label: textEditing ? 'Stop editing text' : 'Edit text', icon: 'text-edit', disabled: blocked, onSelect: pickTextEdit },
        { kind: 'item', id: 'editimages', label: textEditing ? 'Stop editing images' : 'Edit images', icon: 'image', disabled: blocked, onSelect: pickTextEdit },
        { kind: 'item', id: 'image', label: 'Add image', icon: 'image', disabled: blocked, onSelect: pickImage },
        { kind: 'item', id: 'link', label: 'Add link', icon: 'link', checked: activeToolId === 'link', disabled: blocked, onSelect: pickLink },
        { kind: 'item', id: 'redact', label: redacting ? 'Stop redacting' : 'Redact', icon: 'redact', disabled: blocked, onSelect: () => { ensureWrite(); toggleRedact(); } },
        { kind: 'item', id: 'organize', label: 'Organize pages', icon: 'organize', disabled: blocked, onSelect: openOrganize },
        { kind: 'item', id: 'ocr', label: 'Recognize text (OCR)', icon: 'scan', disabled: blocked || ocr.phase === 'running', onSelect: pickOcr },
        { kind: 'item', id: 'ocr-editable', label: 'Convert scan to editable…', icon: 'text-edit', disabled: blocked || ocr.phase === 'running', onSelect: () => { ensureWrite(); void runConvertEditable(); } },
        { kind: 'sep', id: 's' },
        { kind: 'item', id: 'all', label: 'All tools', icon: 'tools', onSelect: () => setToolsPanel('all') },
      ] },
    },
  ];
  // While a tool session owns undo, the host's document-version steps aren't
  // reachable from here (they'd discard the session) — don't advertise them.
  const sessionOwnsUndo = undoOwnerRef.current() !== null;
  const canUndoNow = viewerHist.canUndo || (!sessionOwnsUndo && (hostHistory ? hostHistory.canUndo : !!onUndo));
  const canRedoNow = viewerHist.canRedo || (!sessionOwnsUndo && (hostHistory ? hostHistory.canRedo : !!onRedo));
  const historyTools: QuickTool[] = [
    { id: 'undo', label: 'Undo', title: 'Undo (⌘Z)', icon: 'undo', disabled: mode === 'view' || !canUndoNow, onMain: () => (onUndo ? onUndo() : history?.undo()) },
    { id: 'redo', label: 'Redo', title: 'Redo (⌘⇧Z)', icon: 'redo', disabled: mode === 'view' || !canRedoNow, onMain: () => (onRedo ? onRedo() : history?.redo()) },
  ];
  const dock: 'thumbs' | 'outline' | 'signatures' | 'props' | 'comments' | 'ai' | null = rightPanel ?? (leftPanel === 'comments' ? 'comments' : leftPanel);
  const railItems: RailItem[] = [
    { id: 'find', label: 'Find in document (⌘F)', icon: 'search', active: searchOpen, onClick: () => (searchOpen ? setSearchOpen(false) : openFind()) },
    ...(aiPanel ? [{ id: 'ai', label: 'Ask AI', icon: 'sparkles' as IconName, active: dock === 'ai', onClick: () => openDock('ai'), testId: 'ai-toggle' }] : []),
    { id: 'comments', label: 'Comments & annotations', icon: 'comments', active: dock === 'comments', onClick: () => openDock('comments') },
    { id: 'thumbs', label: 'Page thumbnails', icon: 'thumbnails', active: dock === 'thumbs', onClick: () => openDock('thumbs') },
    { id: 'outline', label: 'Bookmarks', icon: 'outline', active: dock === 'outline', onClick: () => openDock('outline') },
    { id: 'props', label: 'Properties', icon: 'properties', active: dock === 'props', onClick: () => openDock('props') },
    { id: 'signatures', label: 'Request e-signatures', icon: 'send', active: dock === 'signatures', onClick: () => openDock('signatures') },
  ];
  const DOCK_TITLE: Record<string, string> = { thumbs: 'Page thumbnails', outline: 'Bookmarks', signatures: 'Request signatures', props: 'Properties', comments: 'Comments', ai: 'Ask AI' };
  const closeDock = () => { setCommentAnchor(null); setRightPanel(null); setLeftPanel(null); };
  const viewEntries = useViewEntries(documentId, scrollDir, setScrollDir);
  // ── Context menus ─────────────────────────────────────────────────────────
  const [ctxMenu, setCtxMenu] = useState<CtxMenuState | null>(null);
  const zoomWrapRef = useRef<HTMLDivElement>(null);
  useTamedCtrlWheel(zoomWrapRef);
  // Offset copy with a fresh id (same as ⌘D / paste).
  const cloneAnn = (obj: Parameters<NonNullable<typeof annoCap>["transformAnnotation"]>[0], dx: number, dy: number) => {
    const r = obj.rect;
    if (!r) return { ...obj, id: genId() } as typeof obj;
    const rect = { origin: { x: r.origin.x + dx, y: r.origin.y + dy }, size: r.size };
    const patch = annoCap?.transformAnnotation(obj, { type: "move", changes: { rect } }) ?? {};
    return { ...obj, ...patch, id: genId() } as typeof obj;
  };
  const [searchSeed, setSearchSeed] = useState<{ q: string; n: number } | null>(null);
  const closeCtx = useCallback(() => setCtxMenu(null), []);
  const viewOnlyWhy = blocked ? ' — your access is view-only' : '';
  const writeItem = (id: string, label: string, icon: IconName, onSelect: () => void, extra: Partial<Extract<MenuEntry, { kind: 'item' }>> = {}): MenuEntry =>
    ({ kind: 'item', id, label: blocked ? `${label}${viewOnlyWhy}` : label, icon, disabled: blocked, onSelect, ...extra });
  /** The page under a screen point, with the point in page units (view rotation 0). */
  const pageAt = (x: number, y: number): { pageIndex: number; pt: { x: number; y: number } | null } | null => {
    const el = document.elementsFromPoint(x, y).find((e) => (e as HTMLElement).matches?.('.cpdf__page[data-page-index]')) as HTMLElement | undefined;
    if (!el) return null;
    const pageIndex = Number(el.dataset.pageIndex);
    const r = el.getBoundingClientRect();
    const size = docCap?.getDocument(documentId)?.pages?.[pageIndex]?.size as { width: number; height: number } | undefined;
    if (!size || viewRotation !== Rotation.Degree0) return { pageIndex, pt: null };
    return { pageIndex, pt: { x: ((x - r.left) / r.width) * size.width, y: ((y - r.top) / r.height) * size.height } };
  };
  const textMenu = (x: number, y: number, text: string, returnFocus: HTMLElement | null): CtxMenuState => {
    const short = text.trim().replace(/\s+/g, ' ');
    const q = short.length > 24 ? `${short.slice(0, 24)}…` : short;
    return {
      x, y, returnFocus, label: 'Selected text',
      entries: [
        { kind: 'item', id: 'copy', label: 'Copy', icon: 'copy', keys: '⌘C', onSelect: copySelection },
        { kind: 'item', id: 'read', label: 'Read aloud from here', icon: 'speaker', onSelect: () => void readFromHere() },
        { kind: 'sep', id: 's0' },
        ...HIGHLIGHT_COLORS.map((h, i): MenuEntry => ({ kind: 'item', id: `hl-${h.name}`, label: i === 0 ? 'Highlight' : `Highlight ${h.name}`, swatch: h.c, disabled: writeMode === null, onSelect: () => applyMarkup('highlight', h.c) })),
        { kind: 'item', id: 'ul', label: 'Underline', icon: 'underline', disabled: writeMode === null, onSelect: () => applyMarkup('underline') },
        { kind: 'item', id: 'st', label: 'Strikethrough', icon: 'strikeout', disabled: writeMode === null, onSelect: () => applyMarkup('strikeout') },
        { kind: 'sep', id: 's1' },
        { kind: 'item', id: 'comment', label: 'Add comment', icon: 'comments', disabled: writeMode === null, onSelect: commentSelection },
        { kind: 'item', id: 'link', label: 'Add link…', icon: 'link', disabled: writeMode === null, onSelect: linkFromSelection },
        { kind: 'item', id: 'redact', label: 'Redact', icon: 'redact', disabled: writeMode === null, onSelect: redactSelection },
        ...(q ? [{ kind: 'sep', id: 's2' } as MenuEntry, { kind: 'item', id: 'search', label: `Search for “${q}”`, icon: 'search', onSelect: () => { selectionCap?.clear(documentId); setSearchSeed({ q: short.slice(0, 200), n: Date.now() }); openFind(); } } as MenuEntry] : []),
      ],
    };
  };
  const imageMenu = (x: number, y: number, a: ImageActions, returnFocus: HTMLElement | null): CtxMenuState => {
    const lockWhy = a.locked ? ' — inside a grouped graphic' : '';
    const can = !a.locked && !editBusy;
    return {
      x, y, returnFocus, label: 'Image',
      entries: [
        ...(a.locked ? [{ kind: 'heading', id: 'h-lock', label: 'Locked: part of a grouped graphic' } as MenuEntry] : []),
        { kind: 'item', id: 'img-replace', label: `Replace image…${lockWhy}`, icon: 'image', disabled: !can, onSelect: a.replace },
        { kind: 'item', id: 'img-crop', label: `Crop image${lockWhy}`, icon: 'crop', disabled: !can, onSelect: a.crop },
        { kind: 'sep', id: 's1' },
        { kind: 'item', id: 'img-rot-cw', label: 'Rotate clockwise', icon: 'rotate', keys: 'R', disabled: !can, onSelect: () => a.rotate(true) },
        { kind: 'item', id: 'img-rot-ccw', label: 'Rotate counter-clockwise', icon: 'rotate-left', keys: '⇧R', disabled: !can, onSelect: () => a.rotate(false) },
        { kind: 'item', id: 'img-flip-h', label: 'Flip horizontally', icon: 'flip-h', disabled: !can, onSelect: () => a.flip('h') },
        { kind: 'item', id: 'img-flip-v', label: 'Flip vertically', icon: 'flip-v', disabled: !can, onSelect: () => a.flip('v') },
        { kind: 'sep', id: 's2' },
        { kind: 'item', id: 'img-extract', label: 'Extract image', icon: 'export', onSelect: a.extract },
        { kind: 'sep', id: 's3' },
        { kind: 'item', id: 'img-delete', label: `Delete image${lockWhy}`, icon: 'trash', keys: 'Del', disabled: !can, onSelect: a.remove },
      ],
    };
  };
  const annoMenu = (x: number, y: number, a: { object: { pageIndex: number; id: string } }, returnFocus: HTMLElement | null): CtxMenuState => {
    const obj = a.object as { pageIndex: number; id: string; type?: number; intent?: string; contents?: string; vertices?: Pt[]; strokeWidth?: number; cloudyBorderIntensity?: number; custom?: { measure?: { scaleText?: string } }; target?: LinkTarget };
    const isImage = obj.type === 13;
    const canEdit = editing;
    if (obj.type === 2) {
      const uri = obj.target?.type === 'action' ? obj.target.action.uri : undefined;
      const where = describeTarget(obj.target);
      const host = uri ? uriLabel(uri) : '';
      const short = host.length > 40 ? `${host.slice(0, 39)}…` : host;
      return {
        x, y, returnFocus, label: 'Link',
        entries: [
          { kind: 'item', id: 'open', label: uri ? `${/^mailto:/i.test(uri) ? 'Write email to' : 'Open link'} — ${short}` : obj.target ? where : 'No destination set', icon: uri ? 'open' : 'outline', disabled: !obj.target, onSelect: () => followLink(obj.id) },
          ...(uri ? [{ kind: 'item', id: 'copy', label: /^mailto:/i.test(uri) ? 'Copy email address' : 'Copy link address', icon: 'copy', onSelect: () => { void navigator.clipboard?.writeText(uri.replace(/^mailto:/i, '').split('?')[0]).then(() => notify('Copied.')).catch(() => notify('Couldn’t copy — your browser blocked the clipboard.', { kind: 'error' })); } } as MenuEntry] : []),
          { kind: 'sep', id: 's1' },
          writeItem('edit', 'Edit link…', 'pencil', () => editLink(obj.pageIndex, obj.id)),
          writeItem('remove', 'Remove link', 'trash', () => removeLink(obj.pageIndex, obj.id)),
        ],
      };
    }
    const isMeasure = !!kindForIntent(obj.intent);
    const isPolygon = obj.type === 7 && !isMeasure && !!obj.vertices?.length;
    const cloudy = (obj.cloudyBorderIntensity ?? 0) > 0;
    const toggleCloud = () => {
      const g = cloudGeometry(obj.vertices!, obj.strokeWidth ?? 2, cloudy ? 0 : CLOUD_INTENSITY);
      annoApi?.updateAnnotations([{ pageIndex: obj.pageIndex, id: obj.id, patch: { cloudyBorderIntensity: cloudy ? 0 : CLOUD_INTENSITY, rect: g.rect, rectangleDifferences: g.rectangleDifferences } as never }]);
    };
    const kindEntries: MenuEntry[] = [
      ...(isMeasure ? [{ kind: 'heading', id: 'h-measure', label: `${obj.contents ?? 'Measurement'}${obj.custom?.measure?.scaleText ? ` · scale ${obj.custom.measure.scaleText}` : ''}` } as MenuEntry] : []),
      ...(isPolygon ? [{ kind: 'item', id: 'cloud', label: 'Cloudy border', icon: 'cloud', checked: cloudy, disabled: !canEdit, onSelect: toggleCloud } as MenuEntry] : []),
      ...(obj.type === 15 ? [{ kind: 'item', id: 'erase', label: 'Erase with the eraser', icon: 'eraser', disabled: !canEdit, onSelect: () => { annoApi?.deselectAnnotation(); annoApi?.setActiveTool('eraser'); } } as MenuEntry] : []),
    ];
    return {
      x, y, returnFocus, label: 'Annotation',
      entries: [
        ...kindEntries,
        { kind: 'item', id: 'props', label: 'Properties…', icon: 'properties', onSelect: () => openDock('props') },
        { kind: 'heading', id: 'h-colour', label: 'Colour' },
        ...PALETTE.map((c): MenuEntry => ({ kind: 'item', id: `c-${c}`, label: colorName(c), swatch: c, disabled: !canEdit, onSelect: () => { const kind = annoApi?.findToolForAnnotation(obj as never)?.id ?? ''; annoApi?.updateAnnotations([{ pageIndex: obj.pageIndex, id: obj.id, patch: patchFor(kind, c) }]); } })),
        { kind: 'sep', id: 's1' },
        { kind: 'item', id: 'copy', label: 'Copy', icon: 'copy', keys: '⌘C', disabled: isImage, onSelect: () => { clipboardRef.current = [obj as never]; } },
        { kind: 'item', id: 'dup', label: 'Duplicate', icon: 'file-plus', keys: '⌘D', disabled: !canEdit || isImage, onSelect: () => { const c = cloneAnn(obj as never, 12, 12); annoApi?.createAnnotation(c.pageIndex, c); } },
        { kind: 'item', id: 'reply', label: 'Add comment', icon: 'comments', disabled: writeMode === null, onSelect: () => { ensureWrite(); openDock('comments'); } },
        { kind: 'sep', id: 's2' },
        { kind: 'item', id: 'delete', label: 'Delete', icon: 'trash', keys: 'Del', disabled: !canEdit, onSelect: () => deleteWithUndo(annoApi, [{ pageIndex: obj.pageIndex, id: obj.id }], history) },
      ],
    };
  };
  const pageMenu = (x: number, y: number, hit: ReturnType<typeof pageAt>, returnFocus: HTMLElement | null): CtxMenuState => {
    const here = hit?.pt ? { pageIndex: hit.pageIndex, ...hit.pt } : null;
    const placeAt = (tool: 'textComment' | 'freeText') => {
      if (!here || !annoApi) return;
      ensureWrite();
      const isNote = tool === 'textComment';
      const w = isNote ? 24 : 160;
      const h = isNote ? 24 : 28;
      const defaults = (annoCap?.getTool(tool)?.defaults ?? {}) as Record<string, unknown>;
      annoApi.createAnnotation(here.pageIndex, {
        ...defaults,
        type: isNote ? 1 : 3,
        id: genId(),
        pageIndex: here.pageIndex,
        rect: { origin: { x: here.x, y: here.y }, size: { width: w, height: h } },
        ...(isNote ? {} : { contents: 'Text' }),
      } as Parameters<NonNullable<typeof annoApi>['createAnnotation']>[1]);
    };
    return {
      x, y, returnFocus, label: 'Page',
      entries: [
        { kind: 'item', id: 'select', label: 'Select tool', icon: 'cursor', keys: 'V', checked: selectActive, onSelect: pickSelect },
        { kind: 'item', id: 'pan', label: 'Pan tool', icon: 'hand', checked: isPanning, onSelect: pickPan },
        { kind: 'sep', id: 's1' },
        writeItem('note', 'Add comment here', 'note', () => placeAt('textComment'), { disabled: blocked || !here }),
        writeItem('text', 'Add text here', 'text-tool', () => placeAt('freeText'), { disabled: blocked || !here }),
        writeItem('link', 'Add link here…', 'link', () => { if (here) linkAt(here.pageIndex, here.x, here.y); }, { disabled: blocked || !here }),
        writeItem('stamp', 'Add stamp…', 'stamp', openStamps),
        { kind: 'item', id: 'paste', label: 'Paste', icon: 'copy', keys: '⌘V', disabled: !clipboardRef.current.length || blocked, onSelect: () => { ensureWrite(); const clones = clipboardRef.current.map((o) => cloneAnn(o, 16, 16)); clones.forEach((c) => annoApi?.createAnnotation(c.pageIndex, c)); clipboardRef.current = clones; } },
        { kind: 'sep', id: 's2' },
        { kind: 'item', id: 'zin', label: 'Zoom in', icon: 'zoom-in', keys: '⌘+', onSelect: () => zoomApi?.zoomIn() },
        { kind: 'item', id: 'zout', label: 'Zoom out', icon: 'zoom-out', keys: '⌘−', onSelect: () => zoomApi?.zoomOut() },
        { kind: 'item', id: 'fitw', label: 'Fit width', icon: 'fit-width', onSelect: () => zoomApi?.requestZoom(ZoomMode.FitWidth) },
        { kind: 'item', id: 'fitp', label: 'Fit page', icon: 'fit-page', onSelect: () => zoomApi?.requestZoom(ZoomMode.FitPage) },
        { kind: 'item', id: 'rot', label: 'Rotate view clockwise', icon: 'rotate', disabled: redacting, onSelect: () => rotateApi?.rotateForward() },
        { kind: 'sep', id: 's3' },
        { kind: 'item', id: 'thumbs', label: 'Page thumbnails', icon: 'thumbnails', checked: dock === 'thumbs', onSelect: () => openDock('thumbs') },
        { kind: 'item', id: 'read', label: readAloud.open ? 'Stop reading aloud' : 'Read this page aloud', icon: 'speaker', onSelect: () => (readAloud.open ? readAloud.close() : readAloud.start(hit?.pageIndex ?? Math.max(0, (currentPage ?? 1) - 1))) },
        ...actions.filter((a) => a.id === 'print' || a.id === 'download').map((a): MenuEntry => ({ kind: 'item', id: `host-${a.id}`, label: a.label, icon: (a.icon ?? 'download') as IconName, keys: a.keys, disabled: a.disabled, onSelect: a.onSelect })),
      ],
    };
  };
  // Page operations from a thumbnail (write mode; reload in place).
  const pageOp = async (kind: 'rotate' | 'delete' | 'extract', pageIndex: number) => {
    if (!exportCap) return;
    const all = Array.from({ length: totalPages }, (_, i) => ({ src: i, rot: 0 }));
    try {
      if (kind === 'extract') {
        const bytes = await buildPageSet(() => exportCap.saveAsCopy(), [{ src: pageIndex, rot: 0 }]);
        const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'application/pdf' }));
        const a = document.createElement('a');
        a.href = url;
        a.download = `page-${pageIndex + 1}.pdf`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 10_000);
        notify(`Page ${pageIndex + 1} extracted to a new PDF.`);
        return;
      }
      ensureWrite();
      const list = kind === 'rotate' ? all.map((p) => (p.src === pageIndex ? { ...p, rot: 90 } : p)) : all.filter((p) => p.src !== pageIndex);
      const bytes = await buildPageSet(() => exportCap.saveAsCopy(), list);
      if (onDocumentReplaced) onDocumentReplaced(bytes);
      else await docCap?.openDocumentBuffer({ buffer: bytes.buffer as ArrayBuffer, name: 'organized.pdf', autoActivate: true }).toPromise();
      onEdited?.();
      notify(kind === 'rotate' ? `Page ${pageIndex + 1} rotated.` : `Page ${pageIndex + 1} deleted.`);
    } catch {
      notify(`Couldn't ${kind} that page.`, { kind: 'error' } as never);
    }
  };
  const thumbMenu = (x: number, y: number, pageIndex: number, returnFocus: HTMLElement | null): CtxMenuState => {
    const insert = actions.find((a) => a.id === 'insert-pdf');
    const why = blocked ? ' — your access is view-only' : '';
    return {
      x, y, returnFocus, label: `Page ${pageIndex + 1}`,
      entries: [
        { kind: 'heading', id: 'h', label: `Page ${pageIndex + 1}` },
        ...(insert ? [{ kind: 'item', id: 'insert', label: `Insert pages…${why}`, icon: 'file-plus', disabled: blocked || insert.disabled, onSelect: () => { ensureWrite(); insert.onSelect(); } } as MenuEntry] : []),
        { kind: 'item', id: 'rotate', label: `Rotate page${why}`, icon: 'rotate', disabled: blocked, onSelect: () => void pageOp('rotate', pageIndex) },
        { kind: 'item', id: 'delete', label: totalPages <= 1 ? 'Delete page — a PDF needs at least one page' : `Delete page${why}`, icon: 'trash', disabled: blocked || totalPages <= 1, onSelect: () => void pageOp('delete', pageIndex) },
        { kind: 'item', id: 'extract', label: 'Extract page to a new PDF', icon: 'export', onSelect: () => void pageOp('extract', pageIndex) },
        { kind: 'sep', id: 's' },
        { kind: 'item', id: 'organize', label: `Organize pages…${why}`, icon: 'organize', disabled: blocked, onSelect: openOrganize },
      ],
    };
  };
  /** Decide which menu a point gets: selected text › annotation › page. */
  const openContextAt = async (x: number, y: number, returnFocus: HTMLElement | null) => {
    if (presenting) return;
    const hit = pageAt(x, y);
    const sel = selectionCap?.getFormattedSelection(documentId) ?? [];
    if (sel.length) {
      let text = '';
      try { text = ((await selectionCap?.getSelectedText(documentId)?.toPromise()) ?? []).join(' '); } catch { /* no text */ }
      setCtxMenu(textMenu(x, y, text, returnFocus));
      return;
    }
    if (hit?.pt && annoApi) {
      const p = hit.pt;
      const under = (annoApi.getAnnotations() ?? []).filter((a) => a.object.pageIndex === hit.pageIndex && ptInRect(p, a.object.rect as AnnoRect));
      const top = under[under.length - 1];
      if (top) {
        if (mode !== 'view') annoApi.selectAnnotation(hit.pageIndex, top.object.id);
        setCtxMenu(annoMenu(x, y, top, returnFocus));
        return;
      }
    }
    setCtxMenu(pageMenu(x, y, hit, returnFocus));
  };
  const onViewportContextMenu = (e: React.MouseEvent) => {
    hideLinkTip();
    if ((e.target as HTMLElement).closest('input, textarea, [contenteditable="true"]')) return; // native menu for typing
    e.preventDefault();
    // The touch long-press already selected a word (its bar is showing).
    if (Date.now() - longPressWordAt.current < 1500) return;
    void openContextAt(e.clientX, e.clientY, e.currentTarget as HTMLElement);
  };
  // Long-press on text selects the word under the finger (from Pan too — the
  // touch default — so text is always one press away), then the selection's
  // quick bar offers Copy / Highlight / Read aloud. Elsewhere: the context menu.
  const { plugin: selPlugin } = useSelectionPlugin();
  const longPressWordAt = useRef(0);
  const selectWordAt = (x: number, y: number): boolean => {
    if (presenting || redacting || textEditing) return false;
    const hit = pageAt(x, y);
    const sp = selPlugin as unknown as { getDocumentState?: (id: string) => { geometry?: Record<number, TextGeo> }; selectWord?: (doc: string, page: number, idx: number, mode: string) => void } | null;
    if (!hit?.pt || !sp?.getDocumentState || !sp.selectWord) return false;
    const geo = sp.getDocumentState(documentId)?.geometry?.[hit.pageIndex];
    const idx = geo ? glyphIndexAt(geo, hit.pt) : -1;
    if (idx < 0) return false;
    if (activeToolId !== null && !MARKUP_TOOLS.has(activeToolId)) annoApi?.setActiveTool(null);
    if (isPanning) imCap?.forDocument(documentId).activate('pointerMode');
    sp.selectWord(documentId, hit.pageIndex, idx, 'pointerMode');
    longPressWordAt.current = Date.now();
    return true;
  };
  const longPress = useLongPress((x, y) => { if (!selectWordAt(x, y)) void openContextAt(x, y, null); });
  // Keyboard: Shift+F10 / the Menu key opens the menu for what has focus.
  const onViewportKeyDown = (e: React.KeyboardEvent) => {
    if (!((e.shiftKey && e.key === 'F10') || e.key === 'ContextMenu')) return;
    e.preventDefault();
    const vp = e.currentTarget as HTMLElement;
    const bar = document.querySelector<HTMLElement>('[data-testid="objbar"], [data-testid="selbar"]');
    const r = (bar ?? vp).getBoundingClientRect();
    const x = bar ? r.left : r.left + r.width / 2;
    const y = bar ? r.top : r.top + r.height / 3;
    const selected = annoApi?.getSelectedAnnotations() ?? [];
    if (!bar || !selected.length || (selectionCap?.getFormattedSelection(documentId) ?? []).length) { void openContextAt(x, y, vp); return; }
    setCtxMenu(annoMenu(x, y, selected[0], vp));
  };
  const onThumbContextMenu = (pageIndex: number, x: number, y: number, el: HTMLElement | null) => setCtxMenu(thumbMenu(x, y, pageIndex, el));
  // ── Phone (≤ 40rem editor): Acrobat-mobile layout — fit-width page, a
  // bottom toolbar instead of the floating bar, panels as bottom sheets.
  const fitDoneRef = useRef(false);
  useEffect(() => {
    if (!phone || fitDoneRef.current || !zoomApi || !totalPages) return;
    fitDoneRef.current = true;
    if (initialViewState?.zoom == null) zoomApi.requestZoom(ZoomMode.FitWidth);
  }, [phone, zoomApi, totalPages, initialViewState]);
  const phoneMore: MenuEntry[] = [
    { kind: 'heading', id: 'h-panels', label: 'Panels' },
    ...railItems.map((r): MenuEntry => ({ kind: 'item', id: `p-${r.id}`, label: r.label.replace(/ \(⌘F\)$/, ''), icon: r.icon, checked: r.active, onSelect: r.onClick })),
    { kind: 'item', id: 'p-all', label: 'All tools', icon: 'tools', checked: !!toolsPanel, onSelect: () => { closeDock(); setToolsPanel('all'); } },
    { kind: 'sep', id: 's1' },
    { kind: 'heading', id: 'h-markup', label: 'Markup' },
    ...['highlight', 'underline', 'strikeout', 'squiggly'].map((id) => entryOf(id, activeToolId ?? '')),
    ...drawEntries(activeToolId ?? ''),
    { kind: 'item', id: 'p-stamps', label: 'Stamps', icon: 'stamp', disabled: blocked, onSelect: () => { closeDock(); openStamps(); } },
    { kind: 'sep', id: 's2' },
    ...(quickTools.find((q) => q.id === 'more')?.flyout?.entries.filter((e) => e.kind === 'item' && e.id !== 'all') ?? []),
    ...(quickTools.find((q) => q.id === 'sign')?.flyout?.entries.filter((e) => e.kind === 'item') ?? []).map((e) => ({ ...e, id: `sign-${e.id}` })),
    { kind: 'sep', id: 's3' },
    { kind: 'item', id: 'p-read', label: readAloud.open ? 'Stop reading aloud' : 'Read aloud', icon: 'speaker', checked: readAloud.open, onSelect: () => (readAloud.open ? readAloud.close() : void readFromHere()) },
    { kind: 'item', id: 'p-pan', label: isPanning ? 'Select instead of panning' : 'Pan', icon: isPanning ? 'cursor' : 'hand', onSelect: isPanning ? pickSelect : pickPan },
    ...viewEntries.filter((e) => e.kind === 'item'),
  ];
  // Phone bottom bar: the five everyday tools + Undo/Redo, all on screen at
  // 360 px (no sideways scrolling). Add text, stamps, signing and the rest
  // live in ⋯. The first button is the Select ⇄ Pan switch: on touch the
  // default is Pan, so Select is always one tap away and its icon shows which
  // one is on.
  const phoneTools: QuickTool[] = quickTools
    .filter((t) => ['select', 'note', 'markup', 'draw', 'more'].includes(t.id))
    .map((t) => t.id !== 'select' ? t : {
      ...t,
      title: isPanning ? 'Pan is on — tap for Select (select text and annotations)' : selectActive ? 'Select is on — tap for Pan' : 'Select',
      onMain: isPanning ? pickSelect : selectActive ? pickPan : pickSelect,
    });
  const textEntry = quickTools.find((q) => q.id === 'text')!;
  phoneMore.splice(phoneMore.findIndex((e) => e.id === 'p-stamps'), 0, { kind: 'item', id: 'p-text', label: 'Add text', icon: 'text-tool', checked: !!textEntry.active, disabled: blocked, onSelect: textEntry.onMain });
  // What the finger does right now — always visible on a phone.
  const activeDef = activeToolId ? TOOLS.find((x) => x.id === activeToolId) : undefined;
  const phoneToolName = textEditing ? 'Edit text' : redacting ? 'Redact' : pendingImage ? 'Place image' : activeToolId ? (activeDef?.label ?? (activeToolId === 'link' ? 'Add link' : 'Tool')) : isPanning ? 'Pan' : 'Select';
  const phoneToolIcon: IconName = textEditing ? 'text-edit' : redacting ? 'redact' : pendingImage ? 'image' : activeToolId ? (activeDef?.icon ?? (activeToolId === 'link' ? 'link' : 'cursor')) : isPanning ? 'hand' : 'cursor';
  // Colour (and size) row above the bar while a markup / draw / text tool is on.
  const phoneStyleTool = phone && editing && activeToolId && (MARKUP_TOOLS.has(activeToolId) || STROKE_TOOLS.has(activeToolId) || TEXT_TOOLS.has(activeToolId)) && activeToolId !== 'eraser' ? activeToolId : null;
  // Annotation selection menu. The per-page annotation layers are memoised (see
  // PageAnnotationLayer) so a scroll or an unrelated Viewer re-render doesn't
  // re-render every page's annotations; they get ONE stable callback that always
  // runs the latest closure (and `menuKey` re-renders them when the mode changes).
  const annoSelectionMenuImpl: AnnoSelectionMenu = ({ context, menuWrapperProps, selected }) => {
    // EmbedPDF calls selectionMenu for EVERY annotation on the
    // page; only the selected one gets UI (no orphaned / stacked
    // bars after deselect, Esc, undo/redo or creating another).
    if (!selected) return null;
    // Read-only sticky for viewing a comment on the page (View
    // mode). In Edit/Suggest the editable field lives in the
    // panel — EmbedPDF's selection-menu container can't reliably
    // host a focusable textarea.
    const obj = context.annotation.object;
    if (mode === 'view') {
      if (annoApi?.findToolForAnnotation(obj)?.id !== 'textComment') return null;
      return (
        <div ref={menuWrapperProps.ref} style={{ ...menuWrapperProps.style, zIndex: 50 }}>
          <StickyComment note={obj} />
        </div>
      );
    }
    // A link: what it does, not how it looks.
    if ((obj as { type?: number }).type === 2) {
      return (
        <AnnotationObjectBar wrapperProps={menuWrapperProps} label="Link actions">
          <IconButton icon="pencil" label="Edit link" onClick={() => editLink(obj.pageIndex, obj.id)} />
          <IconButton icon="open" label={`Follow link — ${describeTarget((obj as { target?: LinkTarget }).target)}`} onClick={() => followLink(obj.id)} />
          <span className="cpdf__tools-sep" aria-hidden="true" />
          <IconButton icon="trash" label="Remove link" onClick={() => removeLink(obj.pageIndex, obj.id)} />
        </AnnotationObjectBar>
      );
    }
    // Edit / Suggest: ONE small bar for the selected object (Acrobat /
    // Edge pattern) — quick colour, delete, and the full properties.
    return (
      <AnnotationObjectBar wrapperProps={menuWrapperProps}>
        <QuickStyle documentId={documentId} />
        <span className="cpdf__tools-sep" aria-hidden="true" />
        <IconButton icon="properties" label="More properties" onClick={() => setRightPanel('props')} />
        <IconButton icon="trash" label="Delete annotation" onClick={() => deleteWithUndo(annoApi, [{ pageIndex: obj.pageIndex, id: obj.id }], history)} />
      </AnnotationObjectBar>
    );
  };
  const annoSelectionMenuRef = useRef(annoSelectionMenuImpl);
  annoSelectionMenuRef.current = annoSelectionMenuImpl;
  const annoSelectionMenu = useCallback<AnnoSelectionMenu>((args) => annoSelectionMenuRef.current(args), []);
  // Annotation layers only on the visible pages ±1 (the page scroller keeps a
  // wider buffer of mounted pages for the bitmaps).
  const annoNear = useNearPages(documentId, 1);
  // Opening a sheet closes the other one (one sheet at a time on a phone).
  useEffect(() => { if (phone && toolsPanel && dock) setToolsPanel(null); }, [phone, dock]); // eslint-disable-line react-hooks/exhaustive-deps
  // The page organizer is a full-screen surface on a phone: close the sheet so
  // its scrim never sits over the organizer's Apply button.
  useEffect(() => { if (phone && organizing && toolsPanel) setToolsPanel(null); }, [phone, organizing]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <AnnotationRendererProvider>
      {/* Registers interactive form-field renderers once (consumed by the
          AnnotationLayer's annotationRenderers). */}
      <FormRendererRegistration />
      <div className="cpdf" id={ROOT_ID} ref={rootRef} data-phone={phone ? 'true' : undefined} data-tool={activeToolId ?? undefined} data-mode={mode}>
        {!presenting && (
          <TopBar
            headerStart={headerStart}
            headerTitle={headerTitle}
            headerEnd={headerEnd}
            toolsPanel={toolsPanel}
            onTab={onTab}
            presence={peers.length > 0 ? <PresenceStack peers={peers} /> : undefined}
            modeSwitch={<ModeSwitch mode={mode} modes={modes} onModeChange={onModeChange} reasons={collab ? undefined : SOLO_REASONS} />}
            onOpenPalette={() => setPaletteOpen(true)}
          />
        )}
        <div className="cpdf__main">
          {!presenting && phone && ((toolsPanel && !PAGE_TOOL_PANELS.has(toolsPanel)) || dock) && (
            <div className="cpdf__sheet-scrim" aria-hidden="true" onClick={() => { setToolsPanel(null); closeDock(); }} />
          )}
          {!presenting && toolsPanel && (
            <AllToolsPanel
              categories={categories}
              current={toolsPanel}
              peek={PAGE_TOOL_PANELS.has(toolsPanel)}
              onPick={pickCategory}
              onClose={() => setToolsPanel(null)}
              phone={phone}
              footer={hubActions.length > 0 ? (
                <div className="cpdf__tp-foot">
                  {hubActions.map((a) => (
                    <button key={a.id} type="button" className="cpdf__btn cpdf__tp-hub" title={a.title} onClick={a.onSelect}>
                      <Icon name={a.icon} size={16} />
                      <span>{a.label}</span>
                    </button>
                  ))}
                </div>
              ) : undefined}
            />
          )}
          {/* Ctrl/⌘ + wheel and pinch-to-zoom over the document. */}
          <div className="cpdf__stage">
            {/* Task bars DOCK above the pages (the page area shrinks; they never
                cover content): scanned-doc offer, signature / image placement,
                quick text edits, redaction marking. */}
            <div className="cpdf__dock" ref={dockRef}>
              {/* Find docks here too (UXD-10): never over the header / title. */}
              {searchOpen && (
                <div className="cpdf__findrow">
                  <SearchPanel
                    documentId={documentId}
                    ctl={searchCtl}
                    onClose={() => setSearchOpen(false)}
                    focusTick={searchFocusTick}
                    seed={searchSeed}
                    canRedact={editing}
                    onRedactMatches={redactSearchMatches}
                  />
                </div>
              )}
              {ocr.phase !== 'idle' && (
                <div className="cpdf__ocrbar" role={ocr.phase === 'error' ? 'alert' : 'status'} aria-live="polite" data-phase={ocr.phase}>
                  <Icon name="scan" size={20} />
                  {ocr.phase === 'offer' && (
                    <>
                      <span className="cpdf__ocrbar-text"><b>This PDF looks scanned.</b> Its text can’t be searched, selected, edited or read by AI yet.</span>
                      <button type="button" className="cpdf__btn cpdf__btn--primary" onClick={() => { ensureWrite(); void runConvertEditable(); }} title="Straighten the pages and rebuild them as a real, editable document">Convert to editable</button>
                      <button type="button" className="cpdf__btn" onClick={() => { ensureWrite(); void runOcr(); }} title="Keep the scan as it is and add searchable text">Make searchable</button>
                      <button type="button" className="cpdf__btn" onClick={() => { ocrDismissedRef.current = true; setOcr({ phase: 'idle' }); }}>Not now</button>
                    </>
                  )}
                  {ocr.phase === 'running' && (
                    <>
                      <span className="cpdf__ocrbar-text">{ocr.label}</span>
                      <span className="cpdf__ocrbar-track" aria-hidden="true"><span style={{ width: `${Math.round(ocr.pct * 100)}%` }} /></span>
                      <button type="button" className="cpdf__btn" onClick={() => ocrAbortRef.current?.abort()}>Cancel</button>
                    </>
                  )}
                  {ocr.phase === 'error' && (
                    <>
                      <span className="cpdf__ocrbar-text">{ocr.message}</span>
                      <button type="button" className="cpdf__btn" onClick={() => void (ocr.retry === 'convert' ? runConvertEditable() : runOcr())}>Try again</button>
                      <button type="button" className="cpdf__btn" onClick={() => setOcr({ phase: 'idle' })}>Dismiss</button>
                    </>
                  )}
                </div>
              )}
              {!presenting && <PlacementBanner documentId={documentId} />}
              {editing && !presenting && !pendingImage && activeToolId && (VERTEX_TOOLS.has(activeToolId) || activeToolId === 'eraser' || activeToolId === 'measureDistance' || activeToolId === 'freeTextCallout') && (
                <div className="cpdf__placebanner cpdf__placebanner--hint" role="status" data-testid="tool-hint">
                  <Icon name={toolDef(activeToolId).icon} size={18} />
                  <span>
                    {activeToolId === 'eraser'
                      ? `Drag over ink to erase ${eraserMode === 'partial' ? 'part of a stroke' : 'whole strokes'}`
                      : activeToolId === 'freeTextCallout'
                        ? 'Click what to point at, click where the line bends, then click (or drag) where the text goes'
                      : activeToolId === 'measureDistance'
                        ? `Drag to measure a distance · ${formatScale(measureScale)}`
                        : `Click to add points · double-click (or click the first point) to finish${MEASURE_TOOLS.includes(activeToolId) ? ` · ${formatScale(measureScale)}` : ''}`}
                  </span>
                  <button type="button" className="cpdf__btn" onClick={() => annoApi?.setActiveTool(null)}>
                    Done
                  </button>
                </div>
              )}
              {pendingImage && !presenting && (
                <div className="cpdf__placebanner" role="status">
                  <Icon name={pendingImage.stamp ? 'stamp' : 'image'} size={18} />
                  <span>{pendingImage.stamp ? `Click on a page to place the “${pendingImage.stamp.label}” stamp` : 'Click on a page to place the image'}</span>
                  <button type="button" className="cpdf__btn" onClick={() => setPendingImage(null)}>
                    Cancel
                  </button>
                </div>
              )}
              {textEditing && !presenting && (
                <div className="cpdf__placebanner" role="status">
                  <Icon name="text-tool" size={18} />
                  <span>
                    {editBusy
                      ? 'Applying edit…'
                      : editError
                        ? editError
                        : editNote
                          ? editNote
                          : textRunsReady
                            ? keyLabel('Click text to edit it, or a picture to move, resize, crop or replace it · Enter to apply · Esc to cancel · ⌘Z undo')
                            : 'Analyzing text runs…'}
                  </span>
                  {(editError || editNote) && (
                    <button type="button" className="cpdf__iconbtn" aria-label="Dismiss" onClick={() => { setEditError(null); setEditNote(null); }}>
                      <Icon name="close" size={16} />
                    </button>
                  )}
                  <button
                    type="button"
                    className="cpdf__btn"
                    aria-pressed={overlayMode}
                    disabled={editBusy}
                    title={
                      overlayMode
                        ? 'Overlay ON: covers the changed words and retypes them on top; nothing in the page text is rewritten, so the original stays beneath (use Redaction or Secure to remove it).'
                        : 'Direct (default): replaces the changed words in the page text — searchable, each part in its matched face. Click for Overlay (non-destructive).'
                    }
                    onClick={() => setOverlayMode((v) => !v)}
                  >
                    {overlayMode ? 'Overlay ✓' : 'Overlay'}
                  </button>
                  {overlayMode && (
                    <button
                      type="button"
                      className="cpdf__btn"
                      aria-pressed={overlayBake}
                      disabled={editBusy}
                      title={
                        overlayBake
                          ? 'Secure ON: flattens the edited page to an image so the original text is truly removed (no longer selectable on that page).'
                          : 'Secure OFF: the original text stays beneath the cover box (still extractable). Click to flatten & remove it.'
                      }
                      onClick={() => setOverlayBake((v) => !v)}
                    >
                      {overlayBake ? 'Secure ✓' : 'Secure'}
                    </button>
                  )}
                  <button type="button" className="cpdf__btn" disabled={editBusy} onClick={() => toggleTextEdit()}>
                    Done
                  </button>
                </div>
              )}
              {(fa.active || fa.fields.length > 0) && editing && (
                <div className="cpdf__placebanner cpdf__placebanner--form" role="status" data-testid="form-banner">
                  <Icon name="select-rect" size={18} />
                  <span>
                    {fa.busy === 'detect'
                      ? 'Looking for blank lines and boxes…'
                      : fa.error
                        ? fa.error
                        : !fa.active
                          ? `${fa.fields.length} unsaved form field${fa.fields.length === 1 ? '' : 's'}`
                          : fa.placing
                            ? 'Click the page to place the field — or drag to size it · Esc cancels'
                            : fa.proposals.length
                              ? `${fa.proposals.length} suggested field${fa.proposals.length === 1 ? '' : 's'} — ✓ to add, ✕ to dismiss`
                              : fa.fields.length
                                ? `${fa.fields.length} new field${fa.fields.length === 1 ? '' : 's'} — drag to move, handles resize, ${keyLabel("⌘D")} duplicates`
                                : 'Pick a field type, then click the page'}
                  </span>
                  {!fa.active && <button type="button" className="cpdf__btn" onClick={() => { startFormAuthoring(); setToolsPanel('forms'); }}>Resume</button>}
                  {fa.active && toolsPanel !== 'forms' && <button type="button" className="cpdf__btn" onClick={() => setToolsPanel('forms')}>Field types</button>}
                  <button type="button" className="cpdf__btn" disabled={!!fa.busy} onClick={discardFormAuthoring}>{fa.fields.length ? 'Discard' : 'Close'}</button>
                  {fa.fields.length > 0 && (
                    <button type="button" className="cpdf__btn cpdf__btn--primary" disabled={!!fa.busy} onClick={() => void saveFormFields()}>
                      {fa.busy === 'save' ? 'Saving…' : 'Save fields'}
                    </button>
                  )}
                </div>
              )}
              {redacting && !presenting && (
                <div className="cpdf__placebanner cpdf__placebanner--redact" role="status">
                  <Icon name="redact" size={18} />
                  <span>
                    {redactError
                      ? redactError
                      : redactions.length
                        ? `${redactions.length} region${redactions.length === 1 ? '' : 's'} marked — drag to mark more`
                        : 'Drag on a page to mark regions to permanently remove'}
                  </span>
                  {redactions.length > 0 && (
                    <button type="button" className="cpdf__btn" disabled={redactBusy} onClick={() => { setRedactions([]); setRedactError(null); }}>
                      Clear
                    </button>
                  )}
                  <button
                    type="button"
                    className="cpdf__btn cpdf__btn--danger"
                    disabled={redactBusy || editBusy || !redactions.length}
                    onClick={() => setConfirmRedact(true)}
                  >
                    {redactBusy ? 'Applying…' : 'Apply redactions'}
                  </button>
                </div>
              )}
            </div>
            {redactBusy && (
              <div className="cpdf__busy" role="status" aria-live="polite">
                <div className="cpdf__busy-card">
                  <span className="cpdf__spinner" aria-hidden="true" />
                  Applying redactions…
                </div>
              </div>
            )}
            {suggestions.length > 0 && (
              <SuggestionsPanel suggestions={suggestions} onAccept={acceptSuggestion} onReject={rejectSuggestion} />
            )}
          {/* Positioning frame for the floating canvas chrome. The pinch / Ctrl+wheel
              gesture wrapper lives INSIDE <Viewport> (it takes its scroll container
              from the viewport context — outside it no listeners attach). */}
          <div className="cpdf__zoomwrap" ref={zoomWrapRef}>
            {/* Floats over the canvas beside the page, below any task bar. */}
            {!presenting && !phone && <QuickTools tools={quickTools} after={historyTools} />}
            {!presenting && phone && <PagePill documentId={documentId} />}
            {!presenting && phone && <PhoneZoom documentId={documentId} />}
            {!presenting && <ReadAloudBar ra={readAloud} currentPage={Math.max(0, (currentPage ?? 1) - 1)} />}
            {!presenting && phone && (
              <button
                type="button"
                className="cpdf__toolchip"
                data-testid="active-tool"
                data-tool={phoneToolName}
                aria-label={phoneToolName === 'Select' ? 'Active tool: Select' : phoneToolName === 'Pan' ? 'Active tool: Pan. Tap to switch to Select; press and hold text to select it' : `Active tool: ${phoneToolName}. Tap to go back to Select`}
                title={phoneToolName === 'Pan' ? 'Tap for Select · press and hold text to select it' : undefined}
                onClick={() => {
                  if (phoneToolName === 'Select') return;
                  if (textEditing) void toggleTextEdit();
                  else if (redacting) toggleRedact();
                  else pickSelect();
                }}
              >
                <Icon name={phoneToolIcon} size={16} />
                <span>{phoneToolName}</span>
              </button>
            )}
            <Viewport documentId={documentId} className="cpdf__viewport" data-view-rotation={viewRotation} data-scroll-dir={scrollDir} tabIndex={0} role="region" aria-label="Document pages — use arrow keys or Page Up / Page Down to scroll. Shift+F10 opens the context menu" onContextMenu={onViewportContextMenu} onKeyDown={onViewportKeyDown} {...longPress} onPointerMove={(e: React.PointerEvent) => { longPress.onPointerMove(e); hoverLink(e); }} onPointerLeave={hideLinkTip} onPointerDownCapture={(e: React.PointerEvent) => { hideLinkTip(); if (e.button === 2) e.stopPropagation(); }} onMouseDownCapture={(e: React.MouseEvent) => { if (e.button === 2) e.stopPropagation(); }}>
              <ZoomGestureWrapper documentId={documentId} className="cpdf__zoomgesture">
              <Scroller
                documentId={documentId}
                renderPage={({ width, height, pageIndex }) => (
                  // View rotation: the slot is sized rotated by the Scroller; <Rotate>
                  // turns the native-size page (bitmap + every overlay) to match, and
                  // PagePointerProvider maps pointer input back through it.
                  <Rotate documentId={documentId} pageIndex={pageIndex}>
                  <PagePointerProvider documentId={documentId} pageIndex={pageIndex} data-page-index={pageIndex} className="cpdf__page" style={{ width, height, position: 'relative' }}>
                    {/* EmbedPDF types RenderLayer props as HTMLAttributes (no `alt`),
                        so name the rendered page image via aria-label for WCAG image-alt. */}
                    <RenderLayer documentId={documentId} pageIndex={pageIndex} aria-label={`Page ${pageIndex + 1}`} />
                    {pagePatches[pageIndex] && (
                      <img className="cpdf__pagepatch" src={pagePatches[pageIndex]} alt="" aria-hidden="true" data-testid="page-patch" />
                    )}
                    <SearchHighlights ctl={searchCtl} pageIndex={pageIndex} pageWidth={pageSizePt(pageIndex)?.width ?? 0} pageHeight={pageSizePt(pageIndex)?.height ?? 0} />
                    {readAloud.open && readAloud.pageIndex === pageIndex && <ReadAloudHighlight rects={readAloud.rects} />}
                    {/* Text selection is needed in View mode (read/copy) and when a
                        text-markup tool is active (highlight/underline/… select text
                        to mark up). It must be OFF for Select/shape/ink tools, or it
                        captures drags and breaks annotation move / deselect. */}
                    {textSelectable && (
                      <SelectionLayer
                        documentId={documentId}
                        pageIndex={pageIndex}
                        // Native-parity quick actions: a small bar right at the end
                        // of the selection, in EVERY mode — select text → one click
                        // on a colour = highlighted (Firefox / Edge). Same floating
                        // placement as the annotation object bar.
                        selectionMenu={({ menuWrapperProps }) =>
                          activeToolId !== null || searchOpen || presenting || !!ctxMenu ? null : (
                            <AnnotationObjectBar wrapperProps={menuWrapperProps} className="cpdf__objbar cpdf__selbar" label="Selection actions" testId="selbar">
                              {writeMode !== null && (
                                <>
                                  {HIGHLIGHT_COLORS.map((h, i) => (
                                    <button
                                      key={h.c}
                                      type="button"
                                      className="cpdf__selbar-swatch"
                                      style={{ background: h.c }}
                                      aria-label={i === 0 ? 'Highlight' : `Highlight ${h.name}`}
                                      title={`Highlight ${h.name}`}
                                      onClick={() => applyMarkup('highlight', h.c)}
                                    />
                                  ))}
                                  <span className="cpdf__tools-sep" aria-hidden="true" />
                                  <IconButton icon="underline" label="Underline" onClick={() => applyMarkup('underline')} />
                                  <IconButton icon="strikeout" label="Strikethrough" onClick={() => applyMarkup('strikeout')} />
                                  <span className="cpdf__tools-sep" aria-hidden="true" />
                                </>
                              )}
                              <IconButton icon="copy" label="Copy" onClick={copySelection} />
                              {writeMode !== null && (
                                <>
                                  <IconButton icon="comments" label="Comment on selection" onClick={commentSelection} />
                                  <IconButton icon="link" label="Add link to selection" onClick={linkFromSelection} />
                                  <IconButton icon="redact" label="Redact selected text" onClick={redactSelection} />
                                </>
                              )}
                            </AnnotationObjectBar>
                          )
                        }
                      />
                    )}
                    {annoNear(pageIndex) && (
                      <PageAnnotationLayer documentId={documentId} pageIndex={pageIndex} selectionMenu={annoSelectionMenu} menuKey={mode} />
                    )}
                    <CommentMarkersLayer
                      documentId={documentId}
                      pageIndex={pageIndex}
                      threads={comments.threads}
                      onOpen={(tid) => {
                        setCommentFocus(tid);
                        setRightPanel('comments');
                      }}
                    />
                    {suggestions.length > 0 && <SuggestionOverlayLayer documentId={documentId} pageIndex={pageIndex} suggestions={suggestions} />}
                    {collab && <CursorLayer documentId={documentId} pageIndex={pageIndex} peers={peers} onMove={broadcastCursor} onLeave={clearCursor} />}
                    {editing && fa.active && <FormAuthorLayer fa={fa} pageIndex={pageIndex} />}
                    {mode !== 'view' && !pendingImage && !redacting && !textEditing && !fa.active && <MarqueeSelect documentId={documentId} pageIndex={pageIndex} />}
                    {editing && textEditing && editBytes && (
                      <TextEditLayer documentId={documentId} pageIndex={pageIndex} bytes={editBytes} onCommit={commitTextEdit} onReady={() => setTextRunsReady(true)} editBusy={editBusy} />
                    )}
                    {editing && activeToolId === 'eraser' && <InkEraser documentId={documentId} pageIndex={pageIndex} radius={eraserRadius} mode={eraserMode} />}
                    {editing && textEditing && editBytes && pageSizeOf(pageIndex) && (
                      <ImageEditLayer
                        pageIndex={pageIndex}
                        size={pageSizeOf(pageIndex)!}
                        bytes={editBytes}
                        rotation={viewRotation as number}
                        busy={editBusy}
                        selectedKey={imageSel?.pageIndex === pageIndex ? imageSel.key : null}
                        onSelect={selectImageOn[pageIndex] ??= (key: string | null) => setImageSel((cur) => (key == null ? (cur?.pageIndex === pageIndex ? null : cur) : { pageIndex, key }))}
                        onEdit={(edit, done) => commitImageEdit(pageIndex, edit, done)}
                        onMenu={(x, y, _label, acts, el) => setCtxMenu(imageMenu(x, y, acts, el))}
                        onNotice={(m, kind) => (kind === 'info' ? notify(m) : setEditNote(m))}
                      />
                    )}
                    {editing && pendingImage && (
                      <ImagePlacer documentId={documentId} pageIndex={pageIndex} image={pendingImage} onPlaced={() => setPendingImage(null)} />
                    )}
                    {editing && redacting && (
                      <RedactionLayer
                        pageIndex={pageIndex}
                        redactions={redactions}
                        onAdd={(r) => {
                          const id = nextRedactId();
                          setRedactions((prev) => [...prev, { ...r, id }]);
                          return id;
                        }}
                        onUpdate={(mark) => setRedactions((prev) => prev.map((r) => (r.id === mark.id ? mark : r)))}
                        onRemove={(mark) => setRedactions((prev) => prev.filter((r) => r.id !== mark.id))}
                      />
                    )}
                  </PagePointerProvider>
                  </Rotate>
                )}
              />
              </ZoomGestureWrapper>
            </Viewport>
          </div>
          </div>
          {!presenting && dock && (
            <aside className="cpdf__rightpanel" aria-label={DOCK_TITLE[dock]} data-panel={dock}>
              {phone && <SheetHandle onClose={closeDock} />}
              <div className="cpdf__rightpanel-head">
                <h2 className="cpdf__rp-title">{DOCK_TITLE[dock]}</h2>
                <IconButton icon="close" label="Close side panel" onClick={closeDock} />
              </div>
              <div className="cpdf__rightpanel-body">
                <EditorErrorBoundary variant="panel" label={DOCK_TITLE[dock]} resetKey={dock}>
                {dock === 'props' && <PropertiesPanel documentId={documentId} docked editing={editing && !signaturePlacement} onSwitchToEdit={mode === 'view' ? switchToWrite : undefined} editLabel={writeLabel} />}
                {dock === 'comments' && <CommentsSidebar documentId={documentId} comments={comments} currentPage={currentPage ?? 1} canEdit={mode !== 'view'} anchor={commentAnchor} onAnchorUsed={() => setCommentAnchor(null)} focusThreadId={commentFocus} onFocusHandled={() => setCommentFocus(null)} onClose={closeDock} />}
                {dock === 'ai' && aiPanel}
                {dock === 'thumbs' && <ThumbnailSidebar documentId={documentId} onClose={closeDock} onPageMenu={onThumbContextMenu} />}
                {dock === 'outline' && (
                  <BookmarksPanel
                    documentId={documentId}
                    canWrite={!blocked && !presenting}
                    beforeEdit={ensureWrite}
                    onCommit={commitOutline}
                    currentDest={bookmarkCurrentDest}
                    defaultTitle={() => `Page ${(scrollProvidesRef.current?.getMetrics()?.currentPage ?? currentPage ?? 1)}`}
                    onGo={goToBookmark}
                    openMenu={openPanelMenu}
                  />
                )}
                {dock === 'signatures' && <SigningSidebar signing={signingFlow} canEdit={mode !== 'view'} solo={!collab} onClose={closeDock} onSwitchToEdit={switchToWrite} editLabel={writeLabel} />}
                </EditorErrorBoundary>
              </div>
            </aside>
          )}
          {!presenting && <RightRail items={railItems} documentId={documentId} redacting={redacting} viewEntries={viewEntries} />}

        </div>
        {!presenting && phoneStyleTool && (
          <div className="cpdf__phonestyle" role="toolbar" aria-label={`${TOOLS.find((x) => x.id === phoneStyleTool)?.label ?? 'Tool'} colour`} data-testid="phone-style">
            <QuickStyle documentId={documentId} toolId={phoneStyleTool} />
          </div>
        )}
        {!presenting && phone && <QuickTools tools={phoneTools} after={historyTools} phone phoneMore={phoneMore} />}
        {ctxMenu && <ContextMenu menu={ctxMenu} onClose={closeCtx} />}
        {paletteOpen && (
          <CommandPalette
            commands={commands}
            onClose={() => setPaletteOpen(false)}
            onFindText={(q) => { setSearchSeed({ q: q.slice(0, 200), n: Date.now() }); openFind(); }}
          />
        )}
        {fillAsk && (
          <ConfirmDialog
            title="Fill these form fields?"
            confirmLabel={`Fill ${fillAsk.rows.filter((r) => r.known).length} field${fillAsk.rows.filter((r) => r.known).length === 1 ? '' : 's'}`}
            cancelLabel="Don’t fill"
            onConfirm={() => { fillAsk.resolve(true); setFillAsk(null); }}
            onCancel={() => { fillAsk.resolve(false); setFillAsk(null); }}
          >
            <p>The assistant wants to change these fields. Check every value — text in a PDF can try to steer the assistant.</p>
            {fillAsk.signed && (
              <p className="cpdf__fill-warn" role="note">This document is digitally signed. Filling fields rewrites it, so the signature will no longer cover it.</p>
            )}
            <table className="cpdf__fill-diff" data-testid="ai-fill-diff">
              <thead><tr><th scope="col">Field</th><th scope="col">Now</th><th scope="col">Will be</th></tr></thead>
              <tbody>
                {fillAsk.rows.map((r) => (
                  <tr key={r.name} data-known={r.known || undefined}>
                    <th scope="row">{r.name}</th>
                    <td>{r.from}</td>
                    <td>{r.known ? r.to : <em>skipped</em>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ConfirmDialog>
        )}
        {organizing && (
          <OrganizeOverlay documentId={documentId} totalPages={totalPages} onClose={() => setOrganizing(false)} onApplied={onEdited} onDocumentReplaced={onDocumentReplaced} />
        )}
        {signing && <SignatureModal documentId={documentId} owner={identity?.name ?? ''} onClose={() => setSigning(false)} />}
        <input
          ref={stampInputRef}
          type="file"
          accept="image/png,image/jpeg,image/svg+xml,.svg"
          hidden
          data-testid="custom-stamp-input"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void onStampFile(f);
            e.target.value = '';
          }}
        />
        <input
          ref={imageInputRef}
          type="file"
          accept="image/png,image/jpeg"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void onImageFile(f);
            e.target.value = '';
          }}
        />
        {confirmFormDiscard && (
          <ConfirmDialog
            title="Discard the new form fields?"
            confirmLabel="Discard fields"
            danger
            onCancel={() => setConfirmFormDiscard(false)}
            onConfirm={() => { setConfirmFormDiscard(false); fa.reset(); }}
          >
            {fa.fields.length} field{fa.fields.length === 1 ? '' : 's'} you placed will be removed. Fields already in the document are kept.
          </ConfirmDialog>
        )}
        <div ref={linkTipRef} className="cpdf__linktip" role="tooltip" data-testid="link-tip" hidden />
        {linkDlg && (
          <LinkDialog
            editing={linkDlg.kind === 'edit'}
            initial={linkDlg.kind === 'edit' ? linkDlg.spec : undefined}
            pageCount={totalPages || 1}
            currentPage={currentPage ?? 1}
            pageTop={pageTopOf}
            onSubmit={submitLink}
            onCancel={cancelLink}
            onRemove={linkDlg.kind === 'edit' ? removeFromDialog : undefined}
          />
        )}
        {confirmRedact && (
          <RedactConfirm
            count={redactions.length}
            pages={new Set(redactions.map((r) => r.pageIndex)).size}
            mode={redactMode}
            onMode={setRedactMode}
            busy={redactBusy}
            onCancel={() => setConfirmRedact(false)}
            onApply={applyRedactions}
          />
        )}
      </div>
    </AnnotationRendererProvider>
  );
}
