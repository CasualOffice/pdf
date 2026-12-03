// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0
//
// Casual PDF website, built in the CasualOffice site system so it reads as one family
// with OpenSeal, OpenCanvas and OpenCalc: their tokens, header, hero, section patterns,
// footer and motion (styles/family.css, copied from OpenCanvas `site/`), the stepped hero
// story from OpenCalc (`webapp/index.html` + `site.js`), and Casual PDF's blue.
//
// The page is rendered to static HTML at build time (entry-server.tsx + prerender.mjs);
// no React ships to the browser. Behaviour (theme, menu, search, reveals, the story) is
// plain DOM code in behaviour.ts. Every claim maps to a shipped feature (CLAUDE.md status),
// and the limits are stated, not hidden.
import type { ComponentType, ReactNode, SVGProps } from 'react';
import {
  ArrowRight,
  ArrowUpRight,
  BadgeCheck,
  Camera,
  Bookmark,
  Braces,
  Check,
  ChevronDown,
  CircleCheck,
  Combine,
  Cpu,
  Crop,
  Download,
  FileLock2,
  FileText,
  Files,
  Globe,
  Hash,
  Highlighter,
  Image,
  KeyRound,
  LayoutGrid,
  Layers,
  Link2,
  Lock,
  LockOpen,
  Menu,
  MessageSquare,
  Monitor,
  Moon,
  MousePointer2,
  PenLine,
  RotateCw,
  ScanText,
  Scissors,
  Search,
  ShieldCheck,
  Signature,
  SlidersHorizontal,
  Sparkles,
  Stamp,
  Ruler,
  Shapes,
  Sun,
  TextCursorInput,
  TriangleAlert,
  Type,
  Users,
  X,
  ZoomIn,
  ZoomOut,
  MousePointerClick,
  Signpost,
  Smartphone,
  Volume2,
  Printer,
  Table,
} from 'lucide-react';

import { CONVERSION, EDITOR_URL, FAQ, LIMITS, RELEASES_URL, REPO_URL, SISTERS } from './seo';
import { TOOL_PAGES, toolHref } from './tool-pages';

export const BASE = import.meta.env.BASE_URL;

export type IconT = ComponentType<SVGProps<SVGSVGElement> & { size?: number | string; strokeWidth?: number | string }>;
/** A Lucide icon (ISC) the way the family marks them up: class "i", decorative. */
export function I({ icon: C, size = 16, className = '' }: { icon: IconT; size?: number; className?: string }) {
  return <C size={size} className={`i ${className}`.trim()} aria-hidden="true" focusable="false" />;
}

function Shot({ name, alt, eager = false }: { name: string; alt: string; eager?: boolean }) {
  return (
    <img
      src={`${BASE}shots/${name}-1440.webp`}
      srcSet={`${BASE}shots/${name}-1440.webp 1440w, ${BASE}shots/${name}.webp 2880w`}
      sizes="(max-width: 60em) 100vw, 46rem"
      alt={alt}
      width={1440}
      height={900}
      loading={eager ? 'eager' : 'lazy'}
      decoding="async"
    />
  );
}

/** A screenshot in the family's browser-window frame; with `dark`, a second capture swaps in for the dark theme. */
function Window({ url = 'pdf.casualoffice.org/app', children }: { url?: string; children: ReactNode }) {
  return (
    <div className="window">
      <div className="window__bar" aria-hidden="true">
        <span className="window__dots">
          <i />
          <i />
          <i />
        </span>
        <span className="window__url">
          <I icon={Lock} size={12} />
          {url}
        </span>
        <span />
      </div>
      {children}
    </div>
  );
}

// Absolute (`/#features`), so the same header works on the tool pages.
const NAV: [string, string][] = [
  ['Features', `${BASE}#features`],
  ['Tools', `${BASE}tools/`],
  ['Sign', `${BASE}sign-pdf/`],
  ['Redact', `${BASE}redact-pdf/`],
  ['Desktop & SDK', `${BASE}#run`],
  ['Docs', `${REPO_URL}/tree/main/docs`],
  ['FAQ', `${BASE}#faq`],
];

export function Header({ current }: { current?: string } = {}) {
  return (
    <header className="site-header">
      <div className="wrap header-row">
        <a className="brand" href={BASE} aria-label="Casual PDF home">
          <img src={`${BASE}logo.svg`} alt="" width={24} height={24} />
          <span className="brand__name">Casual PDF</span>
        </a>
        <nav className="nav-links" aria-label="Main">
          {NAV.map(([l, h]) => (
            <a key={h} href={h} aria-current={current === h ? 'page' : undefined}>
              {l}
            </a>
          ))}
        </nav>
        <div className="header-actions">
          <button type="button" className="search-open" aria-label="Search the site" aria-keyshortcuts="/">
            <I icon={Search} />
            <span className="search-open__label">Search</span>
            <span className="kbd" aria-hidden="true">
              /
            </span>
          </button>
          <button type="button" className="icon-btn theme-toggle" aria-label="Use the dark theme">
            <I icon={Moon} size={18} className="when-light" />
            <I icon={Sun} size={18} className="when-dark" />
          </button>
          <a className="header-gh" href={REPO_URL}>
            GitHub
          </a>
          <a className="btn btn-primary btn-sm header-cta" href={EDITOR_URL}>
            Open the editor
          </a>
          <details className="menu">
            <summary aria-label="Menu">
              <I icon={Menu} size={20} className="when-closed" />
              <I icon={X} size={20} className="when-open" />
            </summary>
            <nav className="menu-panel" aria-label="Main (mobile)">
              {NAV.map(([l, h]) => (
                <a key={h} href={h}>
                  {l}
                </a>
              ))}
              <a href={REPO_URL} className="nav-gh">
                GitHub
                <I icon={ArrowUpRight} size={14} />
              </a>
              <a className="menu-cta" href={EDITOR_URL}>
                Open the editor
                <I icon={ArrowRight} />
              </a>
            </nav>
          </details>
        </div>
      </div>
    </header>
  );
}

/* ── The hero story ────────────────────────────────────────────────────────────────────
 * OpenCalc's stepped demo, re-cast for a PDF: open → highlight → comment → sign → redact
 * → download. The markup ships with every step class (s0–s5), so without JavaScript or
 * with reduced motion it shows the finished state; behaviour.ts replays it while on
 * screen, with a Pause button. Drawn in HTML/CSS/SVG (story.css), not a video. */
const STEPS = ['Open', 'Highlight', 'Comment', 'Sign', 'Redact', 'Download'];

function Story() {
  return (
    <figure className="story s0 s1 s2 s3 s4 s5" data-story aria-labelledby="story-cap">
      <figcaption id="story-cap" className="sr-only">
        An animated PDF editor: a rental agreement opens, a payment clause is highlighted, a comment asks to move the
        deposit date, the renter signs, the bank account number is redacted and the text of the saved file no longer
        contains it, and the signed, redacted file is downloaded without being uploaded anywhere.
      </figcaption>
      <div className="story-stage" aria-hidden="true">
        <div className="sp-win">
          <div className="sp-title">
            <img className="sp-mark" src={`${BASE}logo.svg`} alt="" width={16} height={16} />
            <span className="sp-tabs">
              <span className="sp-tab is-on">All tools</span>
              <span className="sp-tab">Edit</span>
              <span className="sp-tab">Comment</span>
              <span className="sp-tab">Sign</span>
            </span>
            <span className="sp-doc">rental-agreement.pdf</span>
            <span className="sp-badge">
              <I icon={BadgeCheck} size={12} />
              Certified
            </span>
            <span className="t t5 t-primary">
              <I icon={Download} size={12} />
              <b>Download</b>
            </span>
            <span className="sp-av">Me</span>
          </div>
          <div className="sp-body">
            <div className="sp-tools">
              <span className="t t0">
                <I icon={MousePointer2} size={12} />
                <b>Select</b>
              </span>
              <span className="t t2">
                <I icon={MessageSquare} size={12} />
                <b>Comment</b>
              </span>
              <span className="t t1">
                <I icon={Highlighter} size={12} />
                <b>Highlight</b>
              </span>
              <span className="t t3">
                <I icon={Signature} size={12} />
                <b>Sign</b>
              </span>
              <span className="t t4">
                <I icon={Stamp} size={12} />
                <b>Redact</b>
              </span>
            </div>
            <div className="sp-page">
              <div className="pg-head c0" style={{ ['--d' as string]: 0 }}>
                <span>HARBOR LANE STUDIO</span>
                <span>Page 1 of 1</span>
              </div>
              <p className="pg-h c0" style={{ ['--d' as string]: 1 }}>
                Equipment Rental Agreement
              </p>
              <p className="pg-sub c0" style={{ ['--d' as string]: 2 }}>
                Effective 4 January 2027 · Owner: Harbor Lane Studio · Renter: Mara Ellison
              </p>
              <p className="pg-sec c0" style={{ ['--d' as string]: 3 }}>
                2. Rental period and payment
              </p>
              <p className="pg-p c0" style={{ ['--d' as string]: 4 }}>
                <span className="hl">The rental runs from 4 to 15 January 2027.</span> The Renter pays a refundable
                deposit of £1,500 by bank transfer to account{' '}
                <span className="rd">
                  <span className="acct">40-12-77 31926584</span>
                </span>{' '}
                before pickup.
                <i className="pin">
                  <I icon={MessageSquare} size={10} />
                </i>
              </p>
              <span className="ln w9 c0" style={{ ['--d' as string]: 5 }} />
              <span className="ln w7 c0" style={{ ['--d' as string]: 6 }} />
              <p className="pg-sec c0" style={{ ['--d' as string]: 7 }}>
                8. Signatures
              </p>
              <div className="pg-sign c0" style={{ ['--d' as string]: 8 }}>
                <div className="sig-box">
                  <svg className="sig" viewBox="0 0 120 34" focusable="false">
                    <path
                      className="sig-path"
                      pathLength={1}
                      d="M4 24c6-14 10-18 12-14s-6 16-2 15 8-17 11-16-3 14 1 14 6-9 9-9-2 8 2 8 5-6 8-6 0 6 4 5 7-8 12-8 6 5 10 4 10-6 16-7 10 1 14 1"
                    />
                  </svg>
                  <span className="sig-name">Mara Ellison, Renter</span>
                </div>
                <div className="sig-box sig-box--other">
                  <span className="sig-blank" />
                  <span className="sig-name">Harbor Lane Studio, Owner</span>
                </div>
              </div>
            </div>
            <div className="sp-side">
              <p className="side-h">Comments</p>
              <div className="cmt">
                <span className="cmt-who">
                  <span className="sp-av sp-av--b">ME</span>Mara
                </span>
                <span className="cmt-txt">Can the deposit be due 48 hours before pickup instead?</span>
              </div>
              <div className="cmt cmt--reply">
                <span className="cmt-who">
                  <span className="sp-av">Me</span>You
                </span>
                <span className="cmt-txt">Fine by me. I’ll update section 2.</span>
              </div>
            </div>
            <div className="sp-rail">
              <span className="is-on"><I icon={MessageSquare} size={12} /></span>
              <span><I icon={LayoutGrid} size={12} /></span>
              <span><I icon={Bookmark} size={12} /></span>
              <span className="grow" />
              <span className="sp-pg">1</span>
              <span><I icon={ZoomIn} size={12} /></span>
              <span><I icon={ZoomOut} size={12} /></span>
            </div>
          </div>
        </div>
        <div className="sp-text">
          <p className="xt-h">
            <I icon={FileText} size={12} />
            Text in the saved file
          </p>
          <p className="xt-code">
            …by bank transfer to account<span className="xt-gap" /> before pickup.
          </p>
          <p className="xt-ok">
            <I icon={Check} size={12} />
            Account number: not in the file
          </p>
        </div>
        <div className="sp-save">
          <span className="ok">
            <I icon={Check} size={14} />
          </span>
          <span>
            <b>Saved rental-agreement.pdf</b> <span>· signed, redacted, never uploaded</span>
          </span>
        </div>
      </div>
      <div className="story-bar">
        <ol className="story-steps">
          {STEPS.map((s, i) => (
            <li key={s} className={`k${i}`}>
              {s}
            </li>
          ))}
        </ol>
        <button className="story-toggle" type="button" aria-pressed="false" hidden>
          <svg viewBox="0 0 20 20" aria-hidden="true" focusable="false">
            <path
              fill="currentColor"
              d="M6 4.5a1 1 0 0 1 1 1v9a1 1 0 1 1-2 0v-9a1 1 0 0 1 1-1Zm8 0a1 1 0 0 1 1 1v9a1 1 0 1 1-2 0v-9a1 1 0 0 1 1-1Z"
            />
          </svg>
          <span>Pause</span>
          <span className="sr-only"> the animation</span>
        </button>
      </div>
    </figure>
  );
}

function Hero() {
  return (
    <section className="hero hero--split" aria-labelledby="hero-h">
      <div className="wrap hero-grid">
        <div className="hero-copy">
          <a className="release-pill" href="#tools">
            <b>Dec 2026</b>
            <span>PDF to Excel, table extraction, batch processing and scan to editable</span>
            <I icon={ArrowRight} size={14} />
          </a>
          <h1 id="hero-h">
            Edit, sign and redact PDFs. <span className="soft">Nothing gets uploaded.</span>
          </h1>
          <p className="lede">
            Casual PDF is a free, open-source PDF editor for your browser and desktop. Mark up, fill
            and create forms, sign verifiably, redact for real, make scans searchable,
            split, compress and pull tables into Excel, all on your own machine.
          </p>
          <div className="cta-row">
            <a className="btn btn-primary" href={EDITOR_URL}>
              Open the editor
              <span className="btn-icon">
                <I icon={ArrowRight} />
              </span>
            </a>
            <a className="btn btn-secondary" href={REPO_URL}>
              View the source
            </a>
          </div>
          <p className="hero-note">
            The editor runs in your browser with WebAssembly: no account, no upload, nothing sent.{' '}
            <a href="#limits">Read the limits first.</a>
          </p>
          <ul className="hero-meta" aria-label="In short">
            <li>
              <I icon={CircleCheck} />
              Free and open source, Apache-2.0
            </li>
            <li>
              <I icon={CircleCheck} />
              Files stay on your device
            </li>
            <li>
              <I icon={CircleCheck} />
              Web, desktop and React SDK
            </li>
          </ul>
        </div>
        <Story />
      </div>
    </section>
  );
}

function Standards() {
  const items: [IconT, string][] = [
    [Layers, 'PDFium engine, web and desktop'],
    [KeyRound, 'PKCS#7 / CMS signatures'],
    [Lock, 'AES-256 encryption'],
    [TextCursorInput, 'AcroForm fields'],
    [ScanText, 'PaddleOCR on ONNX'],
    [Users, 'Yjs CRDT co-editing'],
    [Cpu, 'Rust + WebAssembly'],
  ];
  return (
    <section className="standards" aria-labelledby="std-h">
      <div className="wrap">
        <p id="std-h">Built on open standards and permissive open source</p>
        <ul>
          {items.map(([icon, t]) => (
            <li key={t}>
              <I icon={icon} />
              {t}
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

function What() {
  return (
    <section className="section-tight" id="what" aria-labelledby="what-h">
      <div className="wrap">
        <div className="sec-head reveal">
          <span className="eyebrow eyebrow--dot">In short</span>
          <h2 id="what-h">What is Casual PDF?</h2>
          <p data-answer="">
            Casual PDF is a free, open-source PDF editor and an alternative to Adobe Acrobat for everyday work. It reads,
            annotates, fills, signs, redacts, OCRs, splits, merges and compresses PDFs, and it does that on your device: in
            the browser through WebAssembly or natively in the desktop app, with the same PDFium engine on both. Your files
            are not uploaded. Word and PDF/A conversion is the one exception: it needs the desktop app or a converter you
            host yourself.
          </p>
        </div>
      </div>
    </section>
  );
}

type Point = [IconT, string, ReactNode];
function Points({ items }: { items: Point[] }) {
  return (
    <ul className="points">
      {items.map(([icon, t, d]) => (
        <li key={t}>
          <span className="pt-ic">
            <I icon={icon} />
          </span>
          <strong>{t}</strong>
          <span>{d}</span>
        </li>
      ))}
    </ul>
  );
}

function Features() {
  return (
    <section className="section section-alt" id="features" aria-labelledby="features-h">
      <div className="wrap feature">
        <div className="feature__copy reveal">
          <span className="eyebrow eyebrow--dot">Edit PDF online without uploading</span>
          <h2 id="features-h">Everything you do to a PDF, in one window.</h2>
          <p>
            A familiar layout: every tool grouped in the All tools panel, the everyday ones in a quick-tools bar beside
            the page, comments, pages and bookmarks in a side rail, and right-click menus wherever you are. Search every
            command with <kbd>⌘K</kbd>. Open a file and start working: there is no account to make.
          </p>
          <Points
            items={[
              [Signpost, 'Guided tools', 'Each tool shows its steps and what to do next, with a short animated example the first time. Save, Apply and Done always stay on screen, even on a small laptop or a phone.'],
              [MousePointerClick, 'Right-click menus', 'Context menus on text, annotations, the page and thumbnails, also by long-press and Shift+F10.'],
              [Smartphone, 'Works on a phone', 'A bottom toolbar with Undo and Redo always in reach, colors one tap away, bottom-sheet panels, and press-and-hold to select text.'],
              [Volume2, 'Read aloud', 'Listen to a page or from the text you selected, with the sentence highlighted as it is read. Pick the speed and voice; it carries on to the next page.'],
              [Printer, 'Print with options', 'Print all pages, the current page or a range, 1, 2 or 4 per sheet, fit to paper or actual size, with or without comments.'],
              [Highlighter, 'Mark up', 'Highlight, underline, strike out, notes, text boxes, callouts, freehand ink with an eraser, and images.'],
              [Shapes, 'Shapes', 'Lines, arrows, rectangles, ellipses, polylines, polygons and clouds, with fill, opacity and solid, dashed or cloudy borders.'],
              [Stamp, 'Stamps', 'Approved, Draft, Confidential and more, dynamic stamps with your name and the date, or your own image as a stamp.'],
              [Ruler, 'Measure', 'Distance, perimeter and area at a scale you set, such as 1 in = 10 ft, labelled on the page.'],
              [MessageSquare, 'Comments', 'Threads anchored to the text they discuss, with replies, resolve and @mentions.'],
              [TextCursorInput, 'Fill forms', 'Type into interactive (AcroForm) fields, then flatten them when you are done.'],
              [TextCursorInput, 'Prepare a form', 'Turn a flat PDF into a fillable form: auto-detect blank lines, boxes and checkboxes, or place text, checkbox, radio, dropdown, date and signature fields yourself. Save, then fill it right away.'],
              [Type, 'Quick text edits', 'Fix a typo or a value on one line, in place. The document’s own font is kept when it is embedded and has the letters you type; otherwise a matching font is used, and the editor tells you.'],
              [Image, 'Edit images', 'Move, resize, crop, rotate, flip, replace or delete the pictures already in a PDF, or save one out as its original file.'],
              [Files, 'Pages', 'Reorder, rotate, delete and extract pages; insert another PDF; add a watermark, header and footer or Bates numbers.'],
              [Link2, 'Links and bookmarks', 'Turn text or any area into a link to a website, a page or an email address. Build a nested bookmark outline by dragging. Both are saved in the file.'],
            ]}
          />
        </div>
        <figure className="feature__media reveal reveal-d1">
          <Window>
            <span className="shot shot__light">
              <Shot
                name="editor"
                alt="The Casual PDF editor with a rental agreement open: the All tools panel on the left, the quick-tools bar beside the page, a highlighted payment clause, and a comment thread in the right panel asking to move the deposit date, with a reply."
              />
            </span>
            <span className="shot shot__dark">
              <Shot name="dark" alt="The Casual PDF editor in its dark theme with the same rental agreement open." />
            </span>
          </Window>
        </figure>
      </div>
    </section>
  );
}

function Sign() {
  return (
    <section className="section" id="sign" aria-labelledby="sign-h">
      <div className="wrap feature feature--flip">
        <div className="feature__copy reveal">
          <span className="eyebrow eyebrow--dot">Sign PDF</span>
          <h2 id="sign-h">Sign with a signature anyone can check.</h2>
          <p>
            Draw or type a visible signature, or certify the document with a real PKCS#7 digital signature. Signing adds an
            incremental update, so the original bytes stay intact and any later change shows.
          </p>
          <Points
            items={[
              [PenLine, 'Visible signatures', 'Draw or type your signature and place it on the page.'],
              [KeyRound, 'Certify with your own ID', 'Use your .p12 or .pfx certificate, read in the browser and never uploaded, or a generated self-signed one.'],
              [ShieldCheck, 'Verify any signed PDF', 'The signature badge opens a report: whether the document is intact since signing, whether the signature is cryptographically valid, who the certificate names, and whether that identity is verified or only self-signed.'],
              [Users, 'Request signatures', 'In a co-editing session (it needs a collaboration server), ask the people in the room to sign in order; an audit page is added. Nothing is emailed.'],
            ]}
          />
        </div>
        <figure className="feature__media reveal reveal-d1">
          <div className="stage-shot">
            <Window>
              <span className="shot">
                <Shot
                  name="sign"
                  alt="The signature details dialog in Casual PDF: signature intact, but the signer's identity is not verified because the certificate is self-signed; signed by Mara Ellison, SHA-256, content digest matches and covers the whole file, signature cryptographically valid."
                />
              </span>
            </Window>
            <p className="float-chip" aria-hidden="true">
              <span className="chip-ic">
                <I icon={Check} size={18} />
              </span>
              <b>Document intact</b>
              <span>Nothing changed since it was signed</span>
            </p>
          </div>
        </figure>
      </div>
    </section>
  );
}

/** Cover-up versus removal: what a copy-paste of the saved file returns. */
function RedactIllus() {
  return (
    <div className="rx" aria-hidden="true">
      <div className="rx-card rx-card--bad">
        <p className="rx-tag">
          <I icon={X} size={12} />A black box drawn on top
        </p>
        <div className="rx-doc">
          <span className="ln w8" />
          <p>
            to account <span className="rx-bar" /> before pickup.
          </p>
          <span className="ln w6" />
        </div>
        <p className="rx-out">
          <span>Copy from the saved file</span>
          <code>
            to account <mark className="rx-leak">40-12-77 31926584</mark> before pickup.
          </code>
        </p>
      </div>
      <div className="rx-card rx-card--good">
        <p className="rx-tag">
          <I icon={Check} size={12} />
          Casual PDF redaction
        </p>
        <div className="rx-doc">
          <span className="ln w8" />
          <p>
            to account <span className="rx-bar" /> before pickup.
          </p>
          <span className="ln w6" />
        </div>
        <p className="rx-out">
          <span>Copy from the saved file</span>
          <code>
            to account <span className="rx-gone" /> before pickup.
          </code>
        </p>
      </div>
    </div>
  );
}

function Redact() {
  return (
    <section className="section band-dark" id="redact" aria-labelledby="redact-h">
      <div className="wrap">
        <div className="evidence-grid">
          <div className="sec-head flush reveal">
            <span className="eyebrow eyebrow--dot">Redact PDF</span>
            <h2 id="redact-h">Redaction that takes the text out of the file.</h2>
            <p>
              A black rectangle on top of a PDF hides nothing: the words are still in the file and copy straight out. Casual
              PDF deletes the marked characters from the page content and keeps the rest of the page as real, selectable
              text.
            </p>
            <ul className="chain" aria-label="How it works">
              <li>Mark</li>
              <li className="sep">→</li>
              <li>Apply</li>
              <li className="sep">→</li>
              <li>Save</li>
              <li className="sep">→</li>
              <li className="sealed">
                <I icon={Check} />
                Gone from the bytes
              </li>
            </ul>
          </div>
          <div className="reveal reveal-d1">
            <RedactIllus />
          </div>
        </div>
        <ul className="facts">
          <li>
            <span className="cell-icon">
              <I icon={Scissors} />
            </span>
            <strong>Character by character</strong>
            <span>Only the glyphs under each mark are removed; neighboring words stay where they were.</span>
          </li>
          <li>
            <span className="cell-icon">
              <I icon={ShieldCheck} />
            </span>
            <strong>Fails closed</strong>
            <span>If a page uses a font or structure it cannot prove clean, that page is flattened to an image instead of leaking.</span>
          </li>
          <li>
            <span className="cell-icon">
              <I icon={Search} />
            </span>
            <strong>Mark it your way</strong>
            <span>Drag over an area, redact a text selection, or redact every match of a search in one go.</span>
          </li>
        </ul>
      </div>
    </section>
  );
}

/* Small theme-aware drawings for the tools bento (illus.css). */
export function IllusSplit() {
  return (
    <div className="il il-split" aria-hidden="true">
      <div className="il-stack">
        <span className="il-page">1</span>
        <span className="il-page">2</span>
        <span className="il-page">3</span>
        <span className="il-page">4</span>
      </div>
      <span className="il-arrow">
        <I icon={Scissors} />
      </span>
      <div className="il-out">
        <div className="il-stack il-stack--sm">
          <span className="il-page">1</span>
          <span className="il-page">2</span>
        </div>
        <div className="il-stack il-stack--sm">
          <span className="il-page">3</span>
          <span className="il-page">4</span>
        </div>
      </div>
    </div>
  );
}
export function IllusCompress() {
  return (
    <div className="il il-compress" aria-hidden="true">
      <div className="il-size">
        <span className="il-file">
          <I icon={FileText} size={20} />
        </span>
        <div className="il-bars">
          <p>
            <span>Before</span>
            <b>8.4 MB</b>
          </p>
          <i className="il-bar" style={{ ['--w' as string]: '100%' }} />
          <p>
            <span>After</span>
            <b>2.1 MB</b>
          </p>
          <i className="il-bar il-bar--after" style={{ ['--w' as string]: '25%' }} />
        </div>
      </div>
      <p className="il-note">Example. Text and drawings stay sharp; images are re-encoded.</p>
    </div>
  );
}
export function IllusConvert() {
  return (
    <div className="il il-convert" aria-hidden="true">
      <span className="il-page il-page--lg">
        <span className="ln w8" />
        <span className="ln w6" />
        <span className="il-img" />
        <span className="ln w7" />
      </span>
      <span className="il-swap">
        <I icon={ArrowRight} />
        <I icon={ArrowRight} className="flip" />
      </span>
      <span className="il-photo">
        <svg viewBox="0 0 64 48" focusable="false">
          <path d="M0 40 18 22l12 12 10-9 24 23H0Z" />
          <circle cx="46" cy="13" r="6" />
        </svg>
        <b>page-1.jpg</b>
      </span>
    </div>
  );
}
export function IllusCompare() {
  return (
    <div className="il il-compare" aria-hidden="true">
      <div className="il-cmp">
        <p className="il-cmp__h">Original</p>
        <p>
          Deposit due <del>on pickup</del>.
        </p>
        <span className="ln w8" />
        <span className="ln w6" />
      </div>
      <div className="il-cmp">
        <p className="il-cmp__h">New version</p>
        <p>
          Deposit due <ins>48 hours before pickup</ins>.
        </p>
        <span className="ln w8" />
        <span className="ln w6" />
      </div>
    </div>
  );
}

function Tools() {
  const more: [IconT, string, string, string][] = [
    [Layers, 'Batch processing', 'Run a tool, or an Action like OCR → Compress → Page numbers → Protect, on many PDFs at once. Download one ZIP.', 'batch-pdf'],
    [Table, 'PDF to Excel', 'Rebuild the text of each page as spreadsheet cells, on your device.', 'pdf-to-excel'],
    [Table, 'Extract tables', 'Find tables, with or without ruling lines, and save them as CSV or Markdown.', 'extract-tables-from-pdf'],
    [ScanText, 'Scan to editable', 'Turn a scan or a photo of a page into a real digital document with editable text.', 'scan-to-editable-pdf'],
    [FileText, 'Word and PDF/A', 'Word, Excel and PowerPoint to and from PDF, and PDF/A, with the desktop app or your own converter.', 'pdf-to-word'],
    [Combine, 'Merge PDFs', 'Insert another PDF’s pages into the one you have open, or merge a whole batch into one.', 'merge-pdf'],
    [Camera, 'Scan to PDF', 'Photograph paper with your camera: edges found, pages straightened and cleaned up, optionally searchable.', 'scan-to-pdf'],
    [Image, 'Images to PDF', 'Turn JPG, PNG or WebP images into one PDF, or one per image.', 'jpg-to-pdf'],
    [RotateCw, 'Rotate pages', 'All, odd, even or selected pages, without re-encoding.', 'rotate-pdf'],
    [Crop, 'Crop pages', 'Trim margins or keep an area; non-destructive.', 'crop-pdf'],
    [Layers, 'Flatten', 'Lock form fields and annotations into the page.', 'flatten-pdf'],
    [SlidersHorizontal, 'Properties & clean-up', 'Edit title and author; strip metadata, scripts and attachments.', 'remove-pdf-metadata'],
    [FileLock2, 'Protect with password', 'AES-256 encryption with an open password and permissions.', 'protect-pdf'],
    [LockOpen, 'Unlock PDF', 'Remove a password you know, or printing and copying restrictions.', 'unlock-pdf'],
    [Hash, 'Page numbers', 'Any corner or edge, “Page 1 of 9” formats, skip a cover, mirror for facing pages.', 'add-page-numbers'],
    [LayoutGrid, 'N-up & booklets', 'Print 2, 4, 6 or 9 pages per sheet, or impose a fold-and-staple booklet.', 'n-up-pdf'],
    [ZoomIn, 'Resize pages', 'A4, Letter, A3 or custom; fit, fill or stretch, keeping links and comments.', 'resize-pdf'],
    [Files, 'Remove blank pages', 'Find empty scan backs with a preview and a sensitivity slider.', 'remove-blank-pages'],
    [Combine, 'Alternate & mix', 'Fix a double-sided scan’s page order, or interleave two PDFs.', 'alternate-mix-pdf'],
    [Bookmark, 'Attachments', 'See, save, add and delete files embedded in the PDF.', 'pdf-attachments'],
    [Stamp, 'Watermark & numbering', 'Stamp text across pages, add headers, footers and Bates numbers.', 'watermark-pdf'],
  ];
  return (
    <section className="section" id="tools" aria-labelledby="tools-h">
      <div className="wrap">
        <div className="sec-head reveal">
          <span className="eyebrow eyebrow--dot">All tools</span>
          <h2 id="tools-h">Split, merge, compress, convert. The PDF tools, in one panel.</h2>
          <p>
            Every tool sits in the All tools panel, grouped by job. Each one shows its progress, can be cancelled and
            explains errors in plain words. Batch mode runs a tool, or a saved Action of up to five steps, on many files at
            once. {CONVERSION} Each conversion tool says where it will run before it starts.
          </p>
        </div>
        <div className="bento">
          <article className="cell c-7 cell--pad reveal">
            <h3>
              <a href={toolHref('split-pdf', BASE)}>Split</a> and <a href={toolHref('merge-pdf', BASE)}>merge PDFs</a>
            </h3>
            <p>Custom ranges, every N pages, one file per page, by bookmarks, by file size, or cut scanned spreads in half. Merge another PDF in.</p>
            <IllusSplit />
          </article>
          <article className="cell c-5 cell--pad reveal reveal-d1">
            <h3>
              <a href={toolHref('compress-pdf', BASE)}>Compress PDF</a>
            </h3>
            <p>Three levels, from extreme to light, keeping text and vector drawings sharp.</p>
            <IllusCompress />
          </article>
          <article className="cell c-5 cell--pad reveal">
            <h3>
              <a href={toolHref('pdf-to-jpg', BASE)}>PDF to JPG</a>, and <a href={toolHref('jpg-to-pdf', BASE)}>back</a>
            </h3>
            <p>Save pages as JPG or PNG at 150 or 300 DPI, extract the images inside, or turn images into a PDF.</p>
            <IllusConvert />
          </article>
          <article className="cell c-7 cell--pad reveal reveal-d1">
            <h3>
              <a href={toolHref('compare-pdf', BASE)}>Compare two versions</a>
            </h3>
            <p>A word-level list of what changed between two PDFs, and a visual overlay that boxes the areas that differ.</p>
            <IllusCompare />
          </article>
        </div>
        <ul className="services reveal">
          {more.map(([icon, t, d, slug]) => (
            <li key={t}>
              <I icon={icon} />
              <span>
                <b>
                  <a href={toolHref(slug, BASE)}>{t}</a>
                </b>
                {d}
              </span>
            </li>
          ))}
        </ul>
        <p className="cta-row cta-row--after reveal">
          <a className="btn btn-secondary" href={`${BASE}tools/`}>
            See all {TOOL_PAGES.length} PDF tools
            <span className="btn-icon">
              <I icon={ArrowRight} />
            </span>
          </a>
        </p>
        <figure className="tools-shot reveal">
          <Window>
            <span className="shot">
              <Shot
                name="tools"
                alt="The All tools hub in the Casual PDF editor: a Batch banner for many files at once, then Split PDF, Remove blank pages, Alternate &amp; mix, Pages per sheet, Make a booklet, Resize and Rotate pages under Organize, and Compress PDF under Optimize, marked Runs on this device."
              />
            </span>
          </Window>
        </figure>
      </div>
    </section>
  );
}

function Ocr() {
  return (
    <section className="section section-alt" id="ocr" aria-labelledby="ocr-h">
      <div className="wrap feature">
        <div className="feature__copy reveal">
          <span className="eyebrow eyebrow--dot">OCR PDF</span>
          <h2 id="ocr-h">Scans and photos become real documents.</h2>
          <p>
            Open a scan or a phone photo of a page and the editor notices that it has no text. Convert it, on your device, into
            a clean digital PDF: pages straightened and turned upright, text re-typeset with proper wrapping, headings, lists
            and tables rebuilt, signatures and logos kept as pictures. Or keep the scan's look and make its words editable,
            or just add an invisible searchable layer.
          </p>
          <Points
            items={[
              [ScanText, 'Detected for you', 'Scanned documents are spotted on open, with Convert to editable and Make searchable offers.'],
              [FileText, 'Recreate as digital', 'Perspective, rotation, skew and page order fixed; paragraphs re-flow; words the recognizer is unsure of are flagged for review.'],
              [Table, 'Tables out, as data', 'Tables are found even without ruling lines, rebuilt as real cells, and exported as CSV or Markdown, from scans and from digital PDFs.'],
              [Cpu, 'Runs on this device', 'PaddleOCR models run in a background worker; they download once, then stay cached.'],
              [Globe, 'Many scripts', 'A multilingual recognizer, with Latin and CJK fonts for the text layer.'],
              [Camera, 'Scan paper too', 'Scan to PDF uses your camera or photos, straightens each page and can make the result searchable in one step.'],
              [Type, 'Fix scanned words', 'Edit a recognized line: the old words are lifted off the scan and the new ones drawn to match.'],
            ]}
          />
        </div>
        <figure className="feature__media reveal reveal-d1">
          <Window>
            <span className="shot">
              <Shot
                name="ocr"
                alt="A scanned invoice open in Casual PDF with a bar that says: This PDF looks scanned. Its text can't be searched, selected or read by AI yet. Make searchable."
              />
            </span>
          </Window>
        </figure>
      </div>
    </section>
  );
}

/** Two named cursors, a suggestion and an answer with a page citation. */
function TogetherIllus() {
  return (
    <div className="tg" aria-hidden="true">
      <div className="tg-doc">
        <div className="tg-top">
          <span className="tg-title">rental-agreement.pdf</span>
          <span className="tg-avs">
            <span className="sp-av">Me</span>
            <span className="sp-av sp-av--b">ME</span>
            <span className="sp-av sp-av--c">JK</span>
          </span>
        </div>
        <span className="ln t" />
        <span className="ln w9" />
        <p className="tg-line">
          Late returns are charged at <span className="tg-sugg">the daily rate</span> for each extra day.
        </p>
        <span className="ln w8" />
        <span className="ln w6" />
        <span className="tg-cur tg-cur--b">
          <svg viewBox="0 0 16 16" focusable="false">
            <path d="M2 1.5 13 7l-4.7 1.3L6 13Z" />
          </svg>
          <b>Mara</b>
        </span>
        <span className="tg-cur tg-cur--c">
          <svg viewBox="0 0 16 16" focusable="false">
            <path d="M2 1.5 13 7l-4.7 1.3L6 13Z" />
          </svg>
          <b>Jon</b>
        </span>
      </div>
      <div className="tg-card">
        <p className="tg-card__h">
          <I icon={Sparkles} size={14} />
          Ask AI
        </p>
        <p className="tg-q">When is the deposit due?</p>
        <p className="tg-a">
          Before pickup, by bank transfer. <span className="tg-cite">p. 1</span>
        </p>
      </div>
    </div>
  );
}

function Together() {
  return (
    <section className="section" id="together" aria-labelledby="together-h">
      <div className="wrap feature feature--flip">
        <div className="feature__copy reveal">
          <span className="eyebrow eyebrow--dot">Co-editing and Ask AI</span>
          <h2 id="together-h">Work on it together, when you choose to.</h2>
          <p>
            Solo is the default and stays on your machine. With a collaboration server that you or your team runs, start a
            session and others join from a link: annotations, comments and suggestions sync live. The public web editor
            has no such server, so there it works solo.
          </p>
          <Points
            items={[
              [Users, 'Live co-editing', 'See who is here, which page they are on and where their cursor is.'],
              [PenLine, 'Suggest mode', 'Changes arrive as proposals the owner accepts or rejects.'],
              [Lock, 'Roles the server enforces', 'View, Suggest or Edit, checked by the collaboration server, not just hidden in the UI.'],
              [
                Sparkles,
                'Ask AI about the document',
                'Summaries, answers with page citations and personal-data detection. Available in the desktop app with a local model, or with a collaboration server your team runs; not in the public web editor.',
              ],
            ]}
          />
        </div>
        <figure className="feature__media reveal reveal-d1">
          <TogetherIllus />
        </figure>
      </div>
    </section>
  );
}

function Why() {
  return (
    <section className="section-tight section-alt" id="why" aria-labelledby="why-h">
      <div className="wrap">
        <div className="sec-head reveal">
          <span className="eyebrow eyebrow--dot">How it is built</span>
          <h2 id="why-h">One engine, an untouched original, your own device.</h2>
        </div>
        <ul className="why reveal">
          <li>
            <span className="term">PDFium everywhere</span>
            <h3>One engine, the same pages</h3>
            <p>The browser runs PDFium compiled to WebAssembly; the desktop app runs the same engine natively. A page renders the same on both, and a test checks it.</p>
            <p className="so">The page you check is the page the other person sees.</p>
          </li>
          <li>
            <span className="term">Overlay, not rewrite</span>
            <h3>The original stays intact</h3>
            <p>Annotations, comments and form values sit on top of the file’s pages, and signing appends an incremental update instead of rewriting the bytes.</p>
            <p className="so">Signatures stay checkable, and saving loses nothing.</p>
          </li>
          <li>
            <span className="term">On-device</span>
            <h3>No upload</h3>
            <p>Opening, editing, signing, redaction, OCR and the tools run on your machine. Data leaves only for a co-editing session, Ask AI, or a converter you host, and only when you start one.</p>
            <p className="so">A private document stays on your computer.</p>
          </li>
        </ul>
      </div>
    </section>
  );
}

function Run() {
  return (
    <section className="section" id="run" aria-labelledby="run-h">
      <div className="wrap">
        <div className="sec-head reveal">
          <span className="eyebrow eyebrow--dot">Desktop & SDK</span>
          <h2 id="run-h">In your browser, on your desktop, inside your app.</h2>
          <p>One editor, three places to run it, from the same code.</p>
        </div>
        <div className="duo">
          <div className="duo-cell reveal">
            <ul className="engine-strip engine-strip--stack">
              <li>
                <b>
                  <I icon={Globe} />
                  Web
                </b>
                <span>
                  The editor at <a href={EDITOR_URL}>pdf.casualoffice.org/app</a>. Nothing to install; files are processed in
                  the page.
                </span>
              </li>
              <li>
                <b>
                  <I icon={Monitor} />
                  Desktop
                </b>
                <span>
                  <span id="download" data-desktop-download>
                    <strong data-dl-soon>Coming soon.</strong>
                    <a data-dl-ready hidden href={RELEASES_URL}>
                      Download for Windows, macOS or Linux.
                    </a>
                  </span>{' '}
                  A Casual PDF app for Windows, macOS and Linux (Tauri 2), built from this repository: it works offline,
                  opens .pdf files natively, saves atomically and recovers after a crash, and it runs Office and PDF/A
                  conversion with LibreOffice on your computer. It is also part of the{' '}
                  <a href="https://github.com/CasualOffice/desktop">Casual Office desktop app</a>.
                </span>
              </li>
              <li>
                <b>
                  <I icon={Braces} />
                  Your app
                </b>
                <span>
                  A React component, <code>@casualoffice/pdf</code>, with entry points for signing, verification, redaction,
                  OCR and the tools. Coming to npm; today you build it from the repository or install a packed tarball.
                </span>
              </li>
            </ul>
          </div>
          <div className="duo-cell reveal reveal-d1">
            <div className="terminal">
              <div className="terminal__bar">
                <span className="window__dots" aria-hidden="true">
                  <i />
                  <i />
                  <i />
                </span>
                Embed it
              </div>
              <pre tabIndex={0} aria-label="Code: embed the editor">
                <code>
                  <span className="c-key">import</span> {'{ CasualPdf }'} <span className="c-key">from</span>{' '}
                  <span className="c-str">'@casualoffice/pdf'</span>;{'\n\n'}
                  {'<CasualPdf\n  src='}
                  <span className="c-str">"/contracts/agreement.pdf"</span>
                  {'\n  mode='}
                  <span className="c-str">"edit"</span>
                  {'\n  onEdited={() => setDirty(true)}\n/>'}
                  {'\n\n'}
                  <span className="c-cmt">{'// Not on npm yet: pnpm -C packages/pdf-sdk pack,'}</span>
                  {'\n'}
                  <span className="c-cmt">{'// then install the .tgz it writes.'}</span>
                </code>
              </pre>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

function Limits() {
  return (
    <section className="section-tight" id="limits" aria-labelledby="limits-h">
      <div className="wrap">
        <div className="limits reveal">
          <h2 id="limits-h">
            <I icon={TriangleAlert} size={18} />
            Honest limits
          </h2>
          <ul>
            {LIMITS.map((l) => (
              <li key={l.head}>
                <strong>{l.head}</strong> {l.text}
              </li>
            ))}
          </ul>
        </div>
      </div>
    </section>
  );
}

function Faq() {
  return (
    <section className="section section-alt" id="faq" aria-labelledby="faq-h">
      <div className="wrap faq-grid">
        <div className="sec-head flush reveal">
          <span className="eyebrow eyebrow--dot">FAQ</span>
          <h2 id="faq-h">Frequently asked questions</h2>
          <p>
            Something missing? <a href={`${REPO_URL}/issues`}>Ask on GitHub</a>.
          </p>
        </div>
        <div className="faq reveal reveal-d1">
          {FAQ.map(({ q, a }) => (
            <details key={q}>
              <summary>
                {q}
                <I icon={ChevronDown} size={18} />
              </summary>
              <div>
                <p>{a}</p>
              </div>
            </details>
          ))}
        </div>
      </div>
    </section>
  );
}

function Closing() {
  return (
    <section className="section" aria-labelledby="closing-h">
      <div className="wrap">
        <div className="closing reveal">
          <img src={`${BASE}logo.svg`} alt="" width={40} height={40} loading="lazy" />
          <h2 id="closing-h">Open a PDF. It stays on your machine.</h2>
          <p className="lede">Free, open source and private by design. No account, no upload, no watermark on your files.</p>
          <div className="cta-row">
            <a className="btn btn-primary" href={EDITOR_URL}>
              Open the editor
              <span className="btn-icon">
                <I icon={ArrowRight} />
              </span>
            </a>
            <a className="btn btn-secondary" href={REPO_URL}>
              Star on GitHub
            </a>
          </div>
        </div>
      </div>
    </section>
  );
}

export function Footer() {
  const cols: [string, [string, string][]][] = [
    ['Product', [['Open the editor', EDITOR_URL], ['Features', `${BASE}#features`], ['Edit PDF', toolHref('edit-pdf', BASE)], ['Sign PDF', toolHref('sign-pdf', BASE)], ['Redact PDF', toolHref('redact-pdf', BASE)], ['OCR PDF', toolHref('ocr-pdf', BASE)], ['FAQ', `${BASE}#faq`]]],
    ['Tools', [['All PDF tools', `${BASE}tools/`], ['Batch processing', toolHref('batch-pdf', BASE)], ['Merge PDF', toolHref('merge-pdf', BASE)], ['Split PDF', toolHref('split-pdf', BASE)], ['Compress PDF', toolHref('compress-pdf', BASE)], ['PDF to Excel', toolHref('pdf-to-excel', BASE)], ['PDF to Word', toolHref('pdf-to-word', BASE)], ['Compare PDF', toolHref('compare-pdf', BASE)]]],
    ['Source', [['GitHub', REPO_URL], ['Docs', `${REPO_URL}/tree/main/docs`], ['SDK', `${REPO_URL}/tree/main/packages/pdf-sdk#readme`], ['Roadmap', `${REPO_URL}/blob/main/docs/ROADMAP.md`], ['Releases', `${REPO_URL}/releases`], ['License (Apache-2.0)', `${REPO_URL}/blob/main/LICENSE`], ['Report an issue', `${REPO_URL}/issues`]]],
    ['CasualOffice', SISTERS.map((s) => [s.name, s.url] as [string, string])],
  ];
  return (
    <footer className="site-footer">
      <div className="wrap foot-grid">
        <div className="foot-brand">
          <a className="brand" href={BASE} aria-label="Casual PDF home">
            <img src={`${BASE}logo.svg`} alt="" width={24} height={24} loading="lazy" />
            <span className="brand__name">Casual PDF</span>
          </a>
          <p>A free, open-source PDF editor that works on your device. Part of the CasualOffice family.</p>
          <p className="foot-legal">Apache-2.0. Geist type under the SIL Open Font License; Lucide icons under ISC.</p>
        </div>
        {cols.map(([h, links]) => (
          <div className="foot-col" key={h}>
            <h2>{h}</h2>
            <ul>
              {links.map(([l, u]) => (
                <li key={l}>
                  <a href={u}>{l}</a>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
      <div className="wrap foot-base">
        <span>© 2026 CasualOffice. Casual PDF is open source under the Apache License 2.0.</span>
        <span>Your files are processed on your device.</span>
      </div>
    </footer>
  );
}

export function SearchDialog() {
  return (
    <dialog className="search-dialog" aria-label="Search the site">
      <form className="search-form" role="search" method="dialog">
        <I icon={Search} size={18} className="search-icon" />
        <input className="search-input" type="search" placeholder="Search features, tools and answers" aria-label="Search" autoComplete="off" />
        <button type="submit" className="icon-btn" aria-label="Close search" value="close">
          <I icon={X} size={18} />
        </button>
      </form>
      <p className="search-status" role="status" />
      <ul className="search-results" />
      {/* Every tool page, so search finds them from any page (behaviour.ts). */}
      <script
        type="application/json"
        className="search-pages"
        dangerouslySetInnerHTML={{
          __html: JSON.stringify(TOOL_PAGES.map((t) => ({ h: t.name, p: 'PDF tools', t: `${t.card} ${t.description}`, u: toolHref(t.slug, BASE) }))).replace(/</g, '\\u003c'),
        }}
      />
    </dialog>
  );
}

export function App() {
  return (
    <>
      <a className="skip" href="#main">
        Skip to content
      </a>
      <Header />
      <main id="main" tabIndex={-1}>
        <Hero />
        <Standards />
        <What />
        <Features />
        <Sign />
        <Redact />
        <Tools />
        <Ocr />
        <Together />
        <Why />
        <Run />
        <Limits />
        <Faq />
        <Closing />
      </main>
      <Footer />
      <SearchDialog />
    </>
  );
}

