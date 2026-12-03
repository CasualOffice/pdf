// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * Icon set for the editor chrome: Adobe **Spectrum 2** workflow icons — the icon
 * family of the current Acrobat UI — as plain path data (spectrum-icons.ts,
 * Apache-2.0, see NOTICE). 20×20 grid, filled glyphs in `currentColor`, so the
 * control sets the colour; state (active/selected) is shown by the control's
 * background, never by swapping the glyph.
 */
import { SPECTRUM_ICONS } from './spectrum-icons';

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
  | 'bookmark-add';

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
  const els = SPECTRUM_ICONS[name] ?? [];
  const dim = iconRem(size);
  return (
    <svg viewBox="0 0 20 20" fill="currentColor" className={className} style={{ width: dim, height: dim, flex: 'none' }} aria-hidden="true" focusable="false">
      {els.map(([Tag, attrs], i) => <Tag key={i} {...attrs} />)}
    </svg>
  );
}
