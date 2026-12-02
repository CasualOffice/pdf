// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * Icon set for the viewer chrome, backed by **Lucide** (lucide-react) — matching
 * the Casual Office neobrutalist system used across Drive/Docs/Sheets.
 *
 * Design language: Lucide is a single stroke style (no filled variants), which
 * suits neobrutalist — the ACTIVE/selected state is signalled by the violet
 * background + color the button applies, plus a slightly heavier stroke here
 * (`filled` → bolder stroke). Icons inherit `currentColor`, so the button controls
 * color. Default render size is 20px (the desktop-toolbar standard).
 *
 * License: Lucide is ISC (permissive, in-policy).
 */
import type { ComponentType } from 'react';
import {
  Lock,
  EllipsisVertical,
  PanelLeft,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  ZoomIn,
  ZoomOut,
  MoveHorizontal,
  Fullscreen as FitPage,
  RotateCw,
  RotateCcw,
  Search,
  LayoutGrid,
  List,
  Hand,
  Maximize,
  Minimize,
  BookOpen,
  Sun,
  Moon,
  X,
  Eye,
  Pencil,
  MessageSquareText,
  Check,
  Columns2,
  MousePointer2,
  Highlighter,
  Underline,
  Strikethrough,
  Waves,
  Paintbrush,
  Type,
  AlignLeft,
  AlignCenter,
  AlignRight,
  StickyNote,
  MessageSquare,
  Copy,
  LayoutDashboard,
  Square,
  Circle,
  ArrowRight,
  Undo2,
  Redo2,
  Trash2,
  Menu,
  Download,
  Printer,
  FolderOpen,
  Info,
  TriangleAlert,
  Signature,
  PenTool,
  Keyboard,
  RefreshCw,
  Image,
  RectangleHorizontal,
  Send,
  TextCursorInput,
  ShieldCheck,
  Stamp,
  FilePlus2,
  Sparkles,
  SlidersHorizontal,
  ChevronFirst,
  ChevronLast,
  ScanText,
  Scissors,
  Crop,
  LockOpen,
  FileDiff,
  type LucideProps,
} from 'lucide-react';

export type IconName =
  | 'lock'
  | 'more-vertical'
  | 'sidebar'
  | 'chevron-left'
  | 'chevron-right'
  | 'zoom-in'
  | 'zoom-out'
  | 'fit-width'
  | 'fit-page'
  | 'rotate'
  | 'rotate-left'
  | 'search'
  | 'thumbnails'
  | 'outline'
  | 'hand'
  | 'fullscreen-enter'
  | 'fullscreen-exit'
  | 'spread'
  | 'sun'
  | 'moon'
  | 'close'
  | 'eye'
  | 'pencil'
  | 'suggest'
  | 'chevron-down'
  | 'check'
  | 'scroll-h'
  | 'cursor'
  | 'marker'
  | 'underline'
  | 'strikeout'
  | 'squiggly'
  | 'ink'
  | 'text-tool'
  | 'align-left'
  | 'align-center'
  | 'align-right'
  | 'note'
  | 'comments'
  | 'copy'
  | 'organize'
  | 'square'
  | 'circle'
  | 'arrow'
  | 'undo'
  | 'redo'
  | 'trash'
  | 'menu'
  | 'download'
  | 'print'
  | 'open'
  | 'info'
  | 'warning'
  | 'sign'
  | 'draw'
  | 'keyboard'
  | 'refresh'
  | 'image'
  | 'redact'
  | 'send'
  | 'text-edit'
  | 'shield'
  | 'stamp'
  | 'file-plus'
  | 'sparkles'
  | 'properties'
  | 'first-page'
  | 'last-page'
  | 'scan'
  | 'scissors'
  | 'crop'
  | 'unlock'
  | 'compare';

type Glyph = ComponentType<LucideProps>;

/** One Lucide glyph per icon name (call sites are unchanged). */
const MAP: Record<IconName, Glyph> = {
  lock: Lock,
  'more-vertical': EllipsisVertical,
  sidebar: PanelLeft,
  'chevron-left': ChevronLeft,
  'chevron-right': ChevronRight,
  'chevron-down': ChevronDown,
  'zoom-in': ZoomIn,
  'zoom-out': ZoomOut,
  'fit-width': MoveHorizontal,
  // A page framed by corner brackets ("fit the page in view") — not Scaling, whose
  // box-with-arrow reads as "open in new window".
  'fit-page': FitPage,
  rotate: RotateCw,
  'rotate-left': RotateCcw,
  search: Search,
  thumbnails: LayoutGrid,
  outline: List,
  hand: Hand,
  'fullscreen-enter': Maximize,
  'fullscreen-exit': Minimize,
  spread: BookOpen,
  sun: Sun,
  moon: Moon,
  close: X,
  eye: Eye,
  pencil: Pencil,
  suggest: MessageSquareText,
  check: Check,
  'scroll-h': Columns2,
  cursor: MousePointer2,
  marker: Highlighter,
  underline: Underline,
  strikeout: Strikethrough,
  squiggly: Waves,
  ink: Paintbrush,
  'text-tool': Type,
  'align-left': AlignLeft,
  'align-center': AlignCenter,
  'align-right': AlignRight,
  note: StickyNote,
  comments: MessageSquare,
  copy: Copy,
  organize: LayoutDashboard,
  square: Square,
  circle: Circle,
  arrow: ArrowRight,
  undo: Undo2,
  redo: Redo2,
  trash: Trash2,
  menu: Menu,
  download: Download,
  print: Printer,
  open: FolderOpen,
  info: Info,
  warning: TriangleAlert,
  sign: Signature,
  draw: PenTool,
  keyboard: Keyboard,
  refresh: RefreshCw,
  image: Image,
  redact: RectangleHorizontal,
  send: Send,
  'text-edit': TextCursorInput,
  shield: ShieldCheck,
  stamp: Stamp,
  'file-plus': FilePlus2,
  sparkles: Sparkles,
  properties: SlidersHorizontal,
  'first-page': ChevronFirst,
  'last-page': ChevronLast,
  scan: ScanText,
  scissors: Scissors,
  crop: Crop,
  unlock: LockOpen,
  compare: FileDiff,
};

interface IconProps {
  name: IconName;
  /** Active/selected toggle. State is shown by the control's background, so the
   *  glyph keeps one consistent stroke (no weight jumps between states). */
  filled?: boolean;
  /** Requested size in px; snapped to the industry icon scale below. */
  size?: number;
  className?: string;
}

/** Icon scale (Material / Fluent / Spectrum): 16 small · 20 toolbar · 24 touch.
 *  Larger sizes (empty-state art) pass through. Rendered in rem so icons scale
 *  with the user's font size (WCAG 1.4.4). */
function iconRem(px: number): string {
  if (px <= 17) return 'var(--icon-sm, 1rem)';
  if (px <= 22) return 'var(--icon-md, 1.25rem)';
  if (px <= 26) return 'var(--icon-lg, 1.5rem)';
  return `${px / 16}rem`;
}

export function Icon({ name, size = 20, className }: IconProps) {
  const Glyph = MAP[name];
  const dim = iconRem(size);
  return <Glyph strokeWidth={2} absoluteStrokeWidth={false} className={className} style={{ width: dim, height: dim, flex: 'none' }} aria-hidden />;
}
