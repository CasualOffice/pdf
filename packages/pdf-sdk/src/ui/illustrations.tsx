// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/**
 * Spot illustrations for empty states and first-use moments, plus the short
 * looping "micro-demos" shown inside guidance hints. All drawn here as inline
 * SVG (no external assets) and themed only through CSS tokens (`.cpdf-illus` /
 * `.cpdf-demo` in viewer.css), so they follow light / dark automatically.
 *
 * Demos: the SVG's resting styles ARE the final frame; CSS keyframes animate
 * into it. So `prefers-reduced-motion` (animation: none) shows a meaningful
 * still. They play only while on screen, and pause on hover / focus.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';

export type IllustrationName =
  | 'document' | 'comments' | 'bookmarks' | 'attachments' | 'search' | 'signature'
  | 'form' | 'redact' | 'edit-text' | 'edit-image' | 'compare' | 'scan' | 'tools'
  | 'error' | 'offline' | 'organize' | 'ocr' | 'protect' | 'images' | 'success';

/** A page with text lines; the building block of most illustrations. */
function Paper({ x = 38, y = 14, w = 44, h = 58, lines = 5, children }: { x?: number; y?: number; w?: number; h?: number; lines?: number; children?: ReactNode }) {
  return (
    <g>
      <rect className="il-paper" x={x} y={y} width={w} height={h} rx="3" />
      {Array.from({ length: lines }, (_, i) => (
        <rect key={i} className="il-line" x={x + 6} y={y + 9 + i * 8} width={i % 3 === 2 ? w * 0.45 : w - 12} height="3" rx="1.5" />
      ))}
      {children}
    </g>
  );
}

const ART: Record<IllustrationName, ReactNode> = {
  document: (
    <>
      <Paper x={30} y={18} w={40} h={54} lines={5} />
      <Paper x={46} y={12} w={44} h={58} lines={5}>
        <path className="il-accent" d="M76 52 l8 0 l-4 6z" />
      </Paper>
      <path className="il-stroke-accent" d="M60 80 v-10 m-5 5 l5 5 l5 -5" />
    </>
  ),
  comments: (
    <>
      <Paper lines={5} />
      <path className="il-accent" d="M70 22 h28 a4 4 0 0 1 4 4 v14 a4 4 0 0 1 -4 4 h-16 l-6 6 v-6 h-6 a4 4 0 0 1 -4 -4 v-14 a4 4 0 0 1 4 -4z" />
      <rect className="il-on-accent" x="72" y="29" width="22" height="3" rx="1.5" />
      <rect className="il-on-accent" x="72" y="35" width="14" height="3" rx="1.5" />
    </>
  ),
  bookmarks: (
    <>
      <Paper lines={6} />
      <path className="il-accent" d="M70 10 h12 v24 l-6 -5 l-6 5z" />
    </>
  ),
  attachments: (
    <>
      <Paper lines={5} />
      <path className="il-stroke-accent" d="M86 30 l-18 18 a6 6 0 0 1 -9 -9 l20 -20 a4 4 0 0 1 6 6 l-19 19" />
    </>
  ),
  search: (
    <>
      <Paper lines={6} />
      <circle className="il-glass" cx="72" cy="50" r="12" />
      <path className="il-stroke-accent" d="M81 59 l11 11" />
    </>
  ),
  signature: (
    <>
      <Paper lines={3} />
      <path className="il-stroke-accent" d="M44 56 c6 -12 10 -12 8 0 s6 -10 10 -2 s6 -6 12 -2" />
      <rect className="il-ink" x="44" y="62" width="32" height="2" rx="1" />
    </>
  ),
  form: (
    <>
      <Paper lines={0}>
        <rect className="il-line" x="44" y="22" width="16" height="3" rx="1.5" />
        <rect className="il-field" x="44" y="28" width="32" height="8" rx="1.5" />
        <rect className="il-line" x="44" y="42" width="12" height="3" rx="1.5" />
        <rect className="il-field-accent" x="44" y="48" width="32" height="8" rx="1.5" />
        <rect className="il-field" x="44" y="61" width="6" height="6" rx="1" />
      </Paper>
      <path className="il-cursor" d="M74 54 l0 14 l4 -4 l3 6 l3 -1 l-3 -6 l5 0z" />
    </>
  ),
  redact: (
    <>
      <Paper lines={0}>
        <rect className="il-line" x="44" y="23" width="32" height="3" rx="1.5" />
        <rect className="il-redact" x="43" y="30" width="22" height="6" rx="1" />
        <rect className="il-line" x="67" y="31" width="9" height="3" rx="1.5" />
        <rect className="il-line" x="44" y="41" width="32" height="3" rx="1.5" />
        <rect className="il-redact" x="54" y="48" width="23" height="6" rx="1" />
        <rect className="il-line" x="44" y="49" width="8" height="3" rx="1.5" />
        <rect className="il-line" x="44" y="59" width="20" height="3" rx="1.5" />
      </Paper>
    </>
  ),
  'edit-text': (
    <>
      <Paper lines={0}>
        <rect className="il-line" x="44" y="23" width="32" height="3" rx="1.5" />
        <rect className="il-select" x="42" y="29" width="30" height="9" rx="1.5" />
        <rect className="il-ink" x="45" y="32" width="18" height="3" rx="1.5" />
        <rect className="il-accent" x="65" y="30" width="1.6" height="7" />
        <rect className="il-line" x="44" y="43" width="32" height="3" rx="1.5" />
        <rect className="il-line" x="44" y="51" width="24" height="3" rx="1.5" />
      </Paper>
    </>
  ),
  'edit-image': (
    <>
      <Paper lines={0}>
        <rect className="il-line" x="44" y="22" width="32" height="3" rx="1.5" />
        <rect className="il-photo" x="46" y="32" width="28" height="22" rx="1" />
        <path className="il-accent" d="M48 52 l8 -10 l6 7 l4 -4 l6 7z" />
        <rect className="il-handles" x="46" y="32" width="28" height="22" />
        <rect className="il-line" x="44" y="60" width="24" height="3" rx="1.5" />
      </Paper>
    </>
  ),
  compare: (
    <>
      <Paper x={18} y={16} w={38} h={54} lines={5} />
      <Paper x={64} y={16} w={38} h={54} lines={0}>
        <rect className="il-line" x="70" y="25" width="26" height="3" rx="1.5" />
        <rect className="il-added" x="69" y="32" width="28" height="5" rx="1" />
        <rect className="il-line" x="70" y="41" width="26" height="3" rx="1.5" />
        <rect className="il-removed" x="69" y="48" width="18" height="5" rx="1" />
      </Paper>
      <path className="il-stroke-accent" d="M58 40 h4 m-2 -2 l2 2 l-2 2" />
    </>
  ),
  scan: (
    <>
      <rect className="il-ink-fill" x="34" y="20" width="52" height="58" rx="8" />
      <Paper x={42} y={28} w={36} h={44} lines={4} />
      <rect className="il-accent" x="40" y="48" width="40" height="2.5" rx="1.25" />
    </>
  ),
  tools: (
    <>
      <rect className="il-paper" x="28" y="16" width="28" height="28" rx="5" />
      <rect className="il-accent" x="64" y="16" width="28" height="28" rx="5" />
      <rect className="il-paper" x="28" y="50" width="28" height="28" rx="5" />
      <rect className="il-paper" x="64" y="50" width="28" height="28" rx="5" />
      <path className="il-on-accent-stroke" d="M71 30 h14 m-5 -5 l5 5 l-5 5" />
    </>
  ),
  error: (
    <>
      <Paper lines={4} />
      <circle className="il-warn" cx="78" cy="58" r="12" />
      <path className="il-on-accent-stroke" d="M78 51 v8 m0 4 v0.5" />
    </>
  ),
  offline: (
    <>
      <path className="il-stroke-ink" d="M36 50 a34 34 0 0 1 48 0 M44 58 a22 22 0 0 1 32 0" />
      <circle className="il-accent" cx="60" cy="66" r="4" />
      <path className="il-stroke-warn" d="M38 28 l44 48" />
    </>
  ),
  organize: (
    <>
      <rect className="il-paper" x="22" y="24" width="22" height="30" rx="2" />
      <rect className="il-paper" x="49" y="24" width="22" height="30" rx="2" />
      <rect className="il-paper il-lift" x="76" y="20" width="22" height="30" rx="2" />
      <rect className="il-line" x="26" y="30" width="14" height="2.5" rx="1" />
      <rect className="il-line" x="53" y="30" width="14" height="2.5" rx="1" />
      <rect className="il-accent" x="80" y="26" width="14" height="2.5" rx="1" />
      <path className="il-stroke-accent" d="M86 58 c0 10 -20 12 -26 4 m0 0 l1 -6 m-1 6 l6 1" />
    </>
  ),
  ocr: (
    <>
      <Paper lines={0}>
        <rect className="il-ink-fill" x="44" y="22" width="32" height="20" rx="1" />
        <rect className="il-line" x="44" y="48" width="32" height="3" rx="1.5" />
        <rect className="il-line" x="44" y="56" width="20" height="3" rx="1.5" />
      </Paper>
      <rect className="il-accent" x="34" y="44" width="52" height="2.5" rx="1.25" />
      <path className="il-stroke-accent" d="M88 30 l4 -4 m0 30 l4 4" />
    </>
  ),
  protect: (
    <>
      <Paper lines={5} />
      <rect className="il-accent" x="66" y="48" width="24" height="20" rx="3" />
      <path className="il-stroke-accent" d="M71 48 v-6 a7 7 0 0 1 14 0 v6" />
      <circle className="il-on-accent" cx="78" cy="58" r="2.5" />
    </>
  ),
  images: (
    <>
      <rect className="il-photo" x="24" y="24" width="34" height="26" rx="2" />
      <path className="il-accent" d="M27 47 l8 -10 l6 7 l4 -4 l10 7z" />
      <path className="il-stroke-accent" d="M62 37 h8 m-3 -3 l3 3 l-3 3" />
      <Paper x={74} y={14} w={30} h={42} lines={0}>
        <rect className="il-photo" x="78" y="20" width="22" height="16" rx="1" />
        <rect className="il-line" x="78" y="42" width="22" height="3" rx="1.5" />
      </Paper>
    </>
  ),
  success: (
    <>
      <circle className="il-ok" cx="60" cy="45" r="24" />
      <path className="il-check" d="M49 45 l8 8 l15 -16" />
    </>
  ),
};

/** A theme-aware spot illustration (decorative unless `label` is given). */
export function Illustration({ name, size = 96, label, className }: { name: IllustrationName; size?: number; label?: string; className?: string }) {
  return (
    <svg
      className={`cpdf-illus${className ? ` ${className}` : ''}`}
      data-illustration={name}
      viewBox="0 0 120 90"
      width={size}
      height={(size * 3) / 4}
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      focusable="false"
    >
      <ellipse className="il-bg" cx="60" cy="47" rx="50" ry="38" />
      {ART[name]}
    </svg>
  );
}

/* ── Animated micro-demos ──────────────────────────────────────────────────── */
export type DemoName = 'form' | 'redact' | 'sign' | 'edit-text' | 'edit-image' | 'organize' | 'link' | 'compare';

const CURSOR = 'M0 0 l0 13 l3.5 -3.5 l2.6 5.6 l2.6 -1.2 l-2.6 -5.4 l4.9 0z';

const DEMO: Record<DemoName, { label: string; art: ReactNode }> = {
  form: {
    label: 'Example: drag a field box onto the page',
    art: (
      <>
        <Paper x={30} y={8} w={60} h={74} lines={0}>
          <rect className="il-line" x="38" y="18" width="22" height="3" rx="1.5" />
          <rect className="il-line" x="38" y="40" width="18" height="3" rx="1.5" />
          <rect className="il-line" x="38" y="60" width="40" height="3" rx="1.5" />
          <rect className="il-line" x="38" y="68" width="30" height="3" rx="1.5" />
        </Paper>
        <g className="demo-form-field">
          <rect className="il-field-accent" x="38" y="25" width="44" height="9" rx="1.5" />
          <rect className="il-on-accent" x="40" y="28" width="10" height="3" rx="1.5" />
        </g>
        <path className="il-cursor demo-form-cursor" transform="translate(78 30)" d={CURSOR} />
      </>
    ),
  },
  redact: {
    label: 'Example: drag over text to black it out',
    art: (
      <>
        <Paper x={20} y={14} w={80} h={62} lines={0}>
          <rect className="il-line" x="28" y="24" width="64" height="3" rx="1.5" />
          <rect className="il-line" x="28" y="36" width="64" height="3" rx="1.5" />
          <rect className="il-line" x="28" y="48" width="44" height="3" rx="1.5" />
          <rect className="il-line" x="28" y="60" width="56" height="3" rx="1.5" />
        </Paper>
        <rect className="il-redact demo-redact-bar" x="27" y="33" width="66" height="9" rx="1" />
        <path className="il-cursor demo-redact-cursor" transform="translate(93 40)" d={CURSOR} />
      </>
    ),
  },
  sign: {
    label: 'Example: draw your signature',
    art: (
      <>
        <rect className="il-paper" x="14" y="16" width="92" height="58" rx="4" />
        <rect className="il-ink" x="24" y="60" width="72" height="1.5" rx="0.75" />
        <path className="il-stroke-accent demo-sign-path" pathLength={100} d="M26 54 c6 -24 12 -24 10 -2 c-1 8 6 -14 12 -12 c5 2 -2 14 4 12 c5 -2 6 -10 10 -8 c3 2 0 8 4 8 c5 0 10 -6 16 -6 c4 0 8 2 10 2" />
        <path className="il-pen demo-sign-pen" transform="translate(92 48)" d="M0 0 l10 -10 l3 3 l-10 10 l-4 1z" />
      </>
    ),
  },
  'edit-text': {
    label: 'Example: click text, then type',
    art: (
      <>
        <Paper x={20} y={14} w={80} h={62} lines={0}>
          <rect className="il-line" x="28" y="24" width="64" height="3" rx="1.5" />
          <rect className="il-line" x="28" y="52" width="64" height="3" rx="1.5" />
          <rect className="il-line" x="28" y="62" width="40" height="3" rx="1.5" />
        </Paper>
        <rect className="il-select demo-et-box" x="26" y="33" width="60" height="11" rx="1.5" />
        <rect className="il-ink demo-et-text" x="29" y="37" width="40" height="3.5" rx="1.5" />
        <rect className="il-accent demo-et-caret" x="71" y="35" width="1.6" height="7" />
        <path className="il-cursor demo-et-cursor" transform="translate(60 40)" d={CURSOR} />
      </>
    ),
  },
  'edit-image': {
    label: 'Example: click a picture, then drag to move or resize it',
    art: (
      <>
        <Paper x={20} y={10} w={80} h={70} lines={0}>
          <rect className="il-line" x="28" y="18" width="64" height="3" rx="1.5" />
          <rect className="il-line" x="28" y="68" width="50" height="3" rx="1.5" />
        </Paper>
        <g className="demo-ei-img">
          <rect className="il-photo" x="40" y="28" width="40" height="32" rx="1" />
          <path className="il-accent" d="M43 57 l11 -14 l8 9 l5 -5 l10 10z" />
          <rect className="il-handles" x="40" y="28" width="40" height="32" />
        </g>
        <path className="il-cursor demo-ei-cursor" transform="translate(78 58)" d={CURSOR} />
      </>
    ),
  },
  organize: {
    label: 'Example: drag a page to a new place',
    art: (
      <>
        <g className="demo-org-a"><rect className="il-paper" x="14" y="26" width="26" height="36" rx="2" /><rect className="il-line" x="18" y="32" width="18" height="3" rx="1.5" /></g>
        <g className="demo-org-b"><rect className="il-paper" x="47" y="26" width="26" height="36" rx="2" /><rect className="il-accent" x="51" y="32" width="18" height="3" rx="1.5" /></g>
        <g className="demo-org-c"><rect className="il-paper" x="80" y="26" width="26" height="36" rx="2" /><rect className="il-line" x="84" y="32" width="18" height="3" rx="1.5" /></g>
      </>
    ),
  },
  link: {
    label: 'Example: drag over text to make it a link',
    art: (
      <>
        <Paper x={20} y={14} w={80} h={62} lines={0}>
          <rect className="il-line" x="28" y="24" width="64" height="3" rx="1.5" />
          <rect className="il-line" x="28" y="48" width="64" height="3" rx="1.5" />
        </Paper>
        <rect className="il-select demo-redact-bar" x="27" y="33" width="44" height="9" rx="1" />
        <rect className="il-accent" x="29" y="40" width="40" height="1.5" />
        <path className="il-cursor demo-redact-cursor" transform="translate(71 40)" d={CURSOR} />
      </>
    ),
  },
  compare: {
    label: 'Example: two versions side by side, changes highlighted',
    art: (
      <>
        <Paper x={12} y={12} w={44} h={66} lines={6} />
        <Paper x={64} y={12} w={44} h={66} lines={0}>
          <rect className="il-line" x="70" y="21" width="32" height="3" rx="1.5" />
          <rect className="il-added demo-cmp-a" x="69" y="28" width="34" height="5" rx="1" />
          <rect className="il-line" x="70" y="37" width="32" height="3" rx="1.5" />
          <rect className="il-removed demo-cmp-b" x="69" y="44" width="22" height="5" rx="1" />
          <rect className="il-line" x="70" y="53" width="32" height="3" rx="1.5" />
        </Paper>
      </>
    ),
  },
};

/**
 * A short looping demo (≈4 s). Plays only while visible; hover / focus pauses
 * it; reduced motion shows the final frame. Focusable so keyboard users can
 * pause it too; never blocks interaction (it's beside the controls, not over).
 */
export function GuideDemo({ name }: { name: DemoName }) {
  const ref = useRef<SVGSVGElement>(null);
  const [play, setPlay] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === 'undefined') { setPlay(true); return; }
    const io = new IntersectionObserver(([e]) => setPlay(e.isIntersecting), { threshold: 0.4 });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  const d = DEMO[name];
  return (
    <svg
      ref={ref}
      className={`cpdf-demo cpdf-illus demo-${name}`}
      data-demo={name}
      data-play={play ? 'true' : 'false'}
      viewBox="0 0 120 90"
      role="img"
      aria-label={`${d.label} (animation pauses on focus)`}
      tabIndex={0}
      focusable="true"
    >
      <rect className="il-stage" x="0" y="0" width="120" height="90" rx="8" />
      {d.art}
    </svg>
  );
}
