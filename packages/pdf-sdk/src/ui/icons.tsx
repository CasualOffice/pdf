// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * Icon set for the editor chrome: Adobe **Spectrum 2** workflow icons — the icon
 * family of the current Acrobat UI — as plain path data (spectrum-icons.ts,
 * Apache-2.0, see NOTICE). 20×20 grid, filled glyphs in `currentColor`, so the
 * control sets the colour; state (active/selected) is shown by the control's
 * background, never by swapping the glyph.
 */
import { SPECTRUM_ICONS, type IconEl } from './spectrum-icons';

/* Casual PDF's own glyphs for tools Spectrum has no workflow icon for — drawn
   on the same 20×20 grid with a 1.5 stroke so they sit with the set. */
const S = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round' };
const OWN_ICONS: Record<string, IconEl[]> = {
  line: [['path', { d: 'M3.5 16.5 16.5 3.5', ...S }]],
  polyline: [['path', { d: 'M2.75 15.5 7 6.5l5 7 5.25-9', ...S }], ['circle', { cx: 2.75, cy: 15.5, r: 1.4 }], ['circle', { cx: 17.25, cy: 4.5, r: 1.4 }]],
  polygon: [['path', { d: 'M10 2.75 17.25 8l-2.75 8.5h-9L2.75 8z', ...S }]],
  cloud: [['path', { d: 'M5.5 15.75a3 3 0 0 1-.6-5.94 4.25 4.25 0 0 1 8.2-1.56 3.5 3.5 0 0 1 2.4 6.75 2 2 0 0 1-1.5.75z', ...S }]],
  callout: [['path', { d: 'M8 3.25h8.25c.55 0 1 .45 1 1v6c0 .55-.45 1-1 1H8c-.55 0-1-.45-1-1v-6c0-.55.45-1 1-1zM7 9.5 2.75 16.75', ...S }], ['path', { d: 'M9.5 6.25h5M9.5 8.5h3.25', ...S }]],
  eraser: [['path', { d: 'M8.25 16.75 3.4 11.9a1.5 1.5 0 0 1 0-2.12l6.4-6.4a1.5 1.5 0 0 1 2.12 0l4.7 4.7a1.5 1.5 0 0 1 0 2.12l-6.53 6.55zM6.5 7.5l6.25 6.25M8.25 16.75h8.5', ...S }]],
  ruler: [['path', { d: 'M2.75 12.75 12.75 2.75l4.5 4.5-10 10zM5.5 10l1.75 1.75M8 7.5l1.25 1.25M10.5 5l1.75 1.75', ...S }]],
  perimeter: [['path', { d: 'M3.25 4.25h13.5v11.5H3.25z', ...S, strokeDasharray: '2.5 2' }], ['circle', { cx: 3.25, cy: 4.25, r: 1.4 }], ['circle', { cx: 16.75, cy: 15.75, r: 1.4 }]],
  camera: [['path', { d: 'M2.75 6.75c0-.83.67-1.5 1.5-1.5h2.1l1.3-1.75h4.7l1.3 1.75h2.1c.83 0 1.5.67 1.5 1.5v8c0 .83-.67 1.5-1.5 1.5H4.25c-.83 0-1.5-.67-1.5-1.5z', ...S }], ['circle', { cx: 10, cy: 10.5, r: 3, ...S }]],
  play: [['path', { d: 'M6 3.9v12.2a.75.75 0 0 0 1.14.64l9.75-6.1a.75.75 0 0 0 0-1.28L7.14 3.26A.75.75 0 0 0 6 3.9z' }]],
  pause: [['rect', { x: 4.75, y: 3.5, width: 3.5, height: 13, rx: 0.75 }], ['rect', { x: 11.75, y: 3.5, width: 3.5, height: 13, rx: 0.75 }]],
  stop: [['rect', { x: 4.5, y: 4.5, width: 11, height: 11, rx: 1.25 }]],
  speaker: [['path', { d: 'M3 7.75h2.75L10 4.25v11.5l-4.25-3.5H3z', ...S }], ['path', { d: 'M13 7.25a3.75 3.75 0 0 1 0 5.5M15.25 5a7 7 0 0 1 0 10', ...S }]],
  area: [['path', { d: 'M3.25 4.25h13.5v11.5H3.25z', ...S }], ['path', { d: 'M3.25 10 9.5 4.25M3.25 15.75 15 4.25M9 15.75l7.75-7.5', ...S, strokeWidth: 1 }]],
};

export type IconName =
  | 'lock'
  | 'unlock'
  | 'more-vertical'
  | 'more'
  | 'sidebar'
  | 'chevron-left'
  | 'chevron-right'
  | 'chevron-down'
  | 'chevron-up'
  | 'chevron-double-left'
  | 'chevron-double-right'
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
  | 'camera'
  | 'scissors'
  | 'crop'
  | 'compare'
  | 'share'
  | 'tools'
  | 'home'
  | 'help'
  | 'convert'
  | 'export'
  | 'save'
  | 'attach'
  | 'shapes'
  | 'compress'
  | 'layers'
  | 'select-rect'
  | 'file'
  | 'link'
  | 'bookmark-add'
  | 'line'
  | 'polyline'
  | 'polygon'
  | 'cloud'
  | 'callout'
  | 'eraser'
  | 'ruler'
  | 'perimeter'
  | 'area'
  | 'flip-h'
  | 'flip-v'
  | 'play'
  | 'pause'
  | 'stop'
  | 'speaker';

interface IconProps {
  name: IconName;
  /** Active/selected toggle. State is shown by the control's background, so the
   *  glyph stays the same between states. */
  filled?: boolean;
  /** Requested size in px; snapped to the Spectrum icon scale below. */
  size?: number;
  className?: string;
}

/** Icon scale (Spectrum 2): 16 small · 20 workflow default · 24 touch.
 *  Larger sizes (empty-state art) pass through. Rendered in rem so icons scale
 *  with the user's font size (WCAG 1.4.4). */
function iconRem(px: number): string {
  if (px <= 17) return 'var(--icon-sm, 1rem)';
  if (px <= 22) return 'var(--icon-md, 1.25rem)';
  if (px <= 26) return 'var(--icon-lg, 1.5rem)';
  return `${px / 16}rem`;
}

export function Icon({ name, size = 20, className }: IconProps) {
  const els = SPECTRUM_ICONS[name] ?? OWN_ICONS[name] ?? [];
  const dim = iconRem(size);
  return (
    <svg viewBox="0 0 20 20" fill="currentColor" className={className} style={{ width: dim, height: dim, flex: 'none' }} aria-hidden="true" focusable="false">
      {els.map(([Tag, attrs], i) => <Tag key={i} {...attrs} />)}
    </svg>
  );
}
