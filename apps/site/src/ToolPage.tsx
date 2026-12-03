// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0
//
// The per-tool SEO landing pages (/<slug>/) and the /tools/ index, in the same family
// design system as the home page (header, footer, sections, FAQ, illustrations).
// Content comes from tool-pages.ts; prerendered to static HTML like the home page.
import type { ReactNode } from 'react';
import {
  Archive,
  ArrowRight,
  BookOpen,
  Camera,
  ChevronDown,
  ChevronRight,
  CircleCheck,
  Combine,
  Crop,
  Diff,
  EyeOff,
  FileInput,
  FileLock2,
  FileScan,
  FileSpreadsheet,
  FileType,
  FileX2,
  Grid2x2,
  Hash,
  Highlighter,
  Image,
  Images,
  Layers,
  LayoutGrid,
  ListChecks,
  Lock,
  LockOpen,
  MessageSquare,
  Minimize2,
  Paperclip,
  RotateCw,
  Scaling,
  ScanText,
  Scissors,
  Server,
  ShieldCheck,
  Shuffle,
  Signature,
  SlidersHorizontal,
  Stamp,
  Table,
  TextCursorInput,
  TriangleAlert,
  Type,
} from 'lucide-react';
import { BASE, Footer, Header, I, IllusCompare, IllusCompress, IllusConvert, IllusSplit, SearchDialog, type IconT } from './App';
import { CATEGORIES, TOOL_PAGES, toolBySlug, toolHref, type Illus, type ToolPage as Tool } from './tool-pages';
import { EDITOR_URL, REPO_URL } from './seo';

const ICONS: Record<string, IconT> = {
  Archive, BookOpen, Camera, Combine, Crop, Diff, EyeOff, FileInput, FileLock2, FileScan, FileSpreadsheet, FileType, FileX2,
  Grid2x2, Hash, Highlighter, Image, Images, Layers, LayoutGrid, ListChecks, LockOpen, Minimize2, Paperclip, RotateCw,
  Scaling, ScanText, Scissors, ShieldCheck, Shuffle, Signature, SlidersHorizontal, Stamp, Table, TextCursorInput, Type,
};
export const iconFor = (name: string): IconT => ICONS[name] ?? Layers;

/** The editor, opened straight in this tool (apps/web/src/deeplink.ts). */
export const deepLinkUrl = (t: Tool) => `${EDITOR_URL}?tool=${encodeURIComponent(t.deeplink)}`;

/* ── Illustrations: a page → the tool → the result (illus.css `.il-tool`) ─────────── */
function Sheet({ lines = [8, 6, 7, 5], className = '', children }: { lines?: number[]; className?: string; children?: ReactNode }) {
  return (
    <span className={`il-sheet ${className}`.trim()}>
      {lines.map((w, i) => (
        <span key={i} className={`ln w${w}`} />
      ))}
      {children}
    </span>
  );
}
function Stack({ n = 3, labels, className = '' }: { n?: number; labels?: string[]; className?: string }) {
  return (
    <span className={`il-stack ${className}`.trim()}>
      {Array.from({ length: n }, (_, i) => (
        <span key={i} className="il-page">
          {labels?.[i] ?? i + 1}
        </span>
      ))}
    </span>
  );
}

function ToolIllus({ kind, icon }: { kind: Illus; icon: IconT }) {
  if (kind === 'split') return <IllusSplit />;
  if (kind === 'compress') return <IllusCompress />;
  if (kind === 'to-image') return <IllusConvert />;
  if (kind === 'compare') return <IllusCompare />;
  let before: ReactNode = <Sheet />;
  let after: ReactNode;
  switch (kind) {
    case 'edit':
      after = (
        <Sheet lines={[8, 6]}>
          <span className="il-type">
            Total: <ins>€1,250</ins>
            <i className="il-caret" />
          </span>
          <span className="ln w7" />
        </Sheet>
      );
      break;
    case 'annotate':
      after = (
        <Sheet lines={[8]}>
          <span className="ln w7 il-hl" />
          <span className="ln w6" />
          <span className="il-pin">
            <I icon={MessageSquare} size={12} />
          </span>
        </Sheet>
      );
      break;
    case 'fill':
      after = (
        <Sheet lines={[6]}>
          <span className="il-field">Jane Doe</span>
          <span className="il-field">12 May 2026</span>
          <span className="il-check is-on" />
        </Sheet>
      );
      break;
    case 'form':
      after = (
        <Sheet lines={[6]}>
          <span className="il-field il-field--new" />
          <span className="il-field il-field--new" />
          <span className="il-check il-check--new" />
        </Sheet>
      );
      break;
    case 'watermark':
      after = (
        <Sheet>
          <span className="il-wm">DRAFT</span>
        </Sheet>
      );
      break;
    case 'numbers':
      after = (
        <Sheet>
          <span className="il-num">Page 3 of 9</span>
        </Sheet>
      );
      break;
    case 'crop':
      after = (
        <Sheet>
          <span className="il-cropbox" />
        </Sheet>
      );
      break;
    case 'flatten':
      before = <Stack n={3} labels={['', 'Aa', '✓']} />;
      after = (
        <Sheet lines={[8, 6]}>
          <span className="il-field il-field--flat">Jane Doe</span>
          <span className="ln w7 il-hl" />
        </Sheet>
      );
      break;
    case 'attach':
      after = (
        <Sheet>
          <span className="il-chip">
            <I icon={Paperclip} size={12} /> data.xlsx
          </span>
        </Sheet>
      );
      break;
    case 'sign':
      after = (
        <Sheet lines={[8, 6, 7]}>
          <svg className="il-sig" viewBox="0 0 80 28" focusable="false">
            <path d="M3 20c6-10 10-16 13-14s-4 16-1 15 7-13 10-12-1 10 2 10 6-8 9-8 1 6 4 6 6-5 9-6 5 3 9 2 8-4 14-5" />
          </svg>
          <span className="il-sigline" />
        </Sheet>
      );
      break;
    case 'redact':
      after = (
        <Sheet lines={[8]}>
          <span className="il-redline">
            <span className="ln w4" />
            <span className="il-rbar" />
          </span>
          <span className="ln w7" />
          <span className="il-rbar il-rbar--short" />
        </Sheet>
      );
      break;
    case 'lock':
    case 'unlock':
      after = (
        <Sheet>
          <span className={`il-badge${kind === 'unlock' ? ' il-badge--open' : ''}`}>
            <I icon={kind === 'lock' ? Lock : LockOpen} size={16} />
          </span>
        </Sheet>
      );
      if (kind === 'unlock') before = <Sheet><span className="il-badge il-badge--muted"><I icon={Lock} size={16} /></span></Sheet>;
      break;
    case 'clean':
      after = (
        <Sheet lines={[8, 6]}>
          <span className="il-meta">
            <s>Author: J. Smith</s>
            <s>Producer: Writer 7.2</s>
          </span>
        </Sheet>
      );
      break;
    case 'merge':
      before = (
        <span className="il-out">
          <Stack n={2} className="il-stack--sm" />
          <Stack n={2} labels={['3', '4']} className="il-stack--sm il-stack--b" />
        </span>
      );
      after = <Stack n={4} className="il-stack--merged" />;
      break;
    case 'organize':
      before = <Stack n={4} labels={['1', '3', '2', '4']} />;
      after = (
        <span className="il-grid4">
          <span className="il-page">1</span>
          <span className="il-page is-moved">2</span>
          <span className="il-page">3</span>
          <span className="il-page">4</span>
        </span>
      );
      break;
    case 'rotate':
      before = <Sheet className="il-sheet--sideways" />;
      after = <Sheet />;
      break;
    case 'blank':
      before = <Stack n={4} labels={['1', '', '2', '']} className="il-stack--blanks" />;
      after = <Stack n={2} />;
      break;
    case 'mix':
      before = (
        <span className="il-out">
          <Stack n={2} labels={['1', '3']} className="il-stack--sm" />
          <Stack n={2} labels={['2', '4']} className="il-stack--sm il-stack--b" />
        </span>
      );
      after = <Stack n={4} className="il-stack--alt" />;
      break;
    case 'nup':
      before = <Stack n={4} />;
      after = (
        <span className="il-sheet il-sheet--nup">
          {[1, 2, 3, 4].map((n) => (
            <span key={n} className="il-mini">
              {n}
            </span>
          ))}
        </span>
      );
      break;
    case 'booklet':
      before = <Stack n={4} />;
      after = (
        <span className="il-book">
          <Sheet lines={[7, 5, 6]} />
          <Sheet lines={[6, 7, 5]} />
        </span>
      );
      break;
    case 'resize':
      before = <Sheet lines={[8, 6]} className="il-sheet--small" />;
      after = (
        <Sheet lines={[8, 6, 7, 5]}>
          <span className="il-papersize">A4</span>
        </Sheet>
      );
      break;
    case 'from-image':
      before = (
        <span className="il-photo">
          <svg viewBox="0 0 64 48" focusable="false">
            <path d="M0 40 18 22l12 12 10-9 24 23H0Z" />
            <circle cx="46" cy="13" r="6" />
          </svg>
          <b>photo.jpg</b>
        </span>
      );
      after = (
        <span className="il-sheet">
          <span className="il-img" />
          <span className="ln w8" />
        </span>
      );
      break;
    case 'scan':
      before = <Sheet className="il-sheet--skew" />;
      after = <Sheet />;
      break;
    case 'ocr':
      before = <Sheet className="il-sheet--scan" />;
      after = (
        <Sheet lines={[8]}>
          <span className="il-type il-type--sel">Northwind</span>
          <span className="ln w7" />
        </Sheet>
      );
      break;
    case 'excel':
    case 'tables':
      after = (
        <span className="il-table" data-kind={kind}>
          {['Item', 'Qty', 'Total', 'Lens', '2', '190', 'Light', '3', '180'].map((c, i) => (
            <span key={i} className={i < 3 ? 'is-head' : undefined}>
              {c}
            </span>
          ))}
        </span>
      );
      break;
    case 'editable':
      before = <Sheet className="il-sheet--scan il-sheet--skew" />;
      after = (
        <Sheet lines={[8]}>
          <span className="il-type">
            Deposit due <ins>48 h</ins>
            <i className="il-caret" />
          </span>
          <span className="ln w7" />
        </Sheet>
      );
      break;
    case 'to-word':
      after = (
        <Sheet lines={[8, 6, 7]}>
          <span className="il-chip">DOCX</span>
        </Sheet>
      );
      break;
    case 'from-office':
      before = (
        <Sheet lines={[8, 6, 7]}>
          <span className="il-chip">DOCX</span>
        </Sheet>
      );
      after = (
        <Sheet lines={[8, 6, 7]}>
          <span className="il-chip">PDF</span>
        </Sheet>
      );
      break;
    case 'pdfa':
      after = (
        <Sheet>
          <span className="il-chip">PDF/A-2b</span>
        </Sheet>
      );
      break;
    case 'validate':
      before = (
        <Sheet>
          <span className="il-chip">PDF/A?</span>
        </Sheet>
      );
      after = (
        <Sheet>
          <span className="il-badge il-badge--open">
            <I icon={CircleCheck} size={16} />
          </span>
        </Sheet>
      );
      break;
    case 'batch':
      before = <Stack n={3} labels={['a', 'b', 'c']} />;
      after = (
        <Sheet lines={[6, 5]}>
          <span className="il-chip">results.zip</span>
        </Sheet>
      );
      break;
    default:
      after = <Sheet />;
  }
  return (
    <div className="il il-tool" data-fx={kind} aria-hidden="true">
      {before}
      <span className="il-arrow">
        <I icon={icon} />
      </span>
      {after}
    </div>
  );
}

/* ── Shared bits ────────────────────────────────────────────────────────────────────── */
function Crumbs({ items }: { items: [string, string | null][] }) {
  return (
    <nav className="crumbs" aria-label="Breadcrumb">
      <ol>
        {items.map(([label, href], i) => (
          <li key={label}>
            {i > 0 && <I icon={ChevronRight} size={14} />}
            {href ? <a href={href}>{label}</a> : <span aria-current="page">{label}</span>}
          </li>
        ))}
      </ol>
    </nav>
  );
}

function ToolCard({ t }: { t: Tool }) {
  return (
    <li className="tool-card">
      <a href={toolHref(t.slug, BASE)}>
        <span className="tool-card__ic">
          <I icon={iconFor(t.icon)} size={20} />
        </span>
        <span className="tool-card__txt">
          <b>{t.name}</b>
          <span>{t.card}</span>
          {t.runsOn === 'converter' && <span className="tool-card__tag">Desktop app or your own server</span>}
        </span>
      </a>
    </li>
  );
}

function Shell({ current, children }: { current?: string; children: ReactNode }) {
  return (
    <>
      <a className="skip" href="#main">
        Skip to content
      </a>
      <Header current={current} />
      <main id="main" tabIndex={-1}>
        {children}
      </main>
      <Footer />
      <SearchDialog />
    </>
  );
}

/** The page's h1: the search phrase plus where it runs, with no template dash. */
const h1For = (t: Tool) => (t.runsOn === 'converter' ? `${t.name}, free and self-hosted` : `${t.name}, free and on your device`);
export { h1For };

/* ── /<slug>/ ───────────────────────────────────────────────────────────────────────── */
export function ToolPage({ slug }: { slug: string }) {
  const t = toolBySlug(slug);
  if (!t) throw new Error(`unknown tool page ${slug}`);
  const icon = iconFor(t.icon);
  const cat = CATEGORIES.find((c) => c.id === t.category)!;
  const related = t.related.map((s) => toolBySlug(s)!).filter(Boolean);
  const cta = (cls = 'btn btn-primary') => (
    <a className={cls} href={deepLinkUrl(t)} data-deeplink={t.deeplink}>
      Open {t.name} in the editor
      <span className="btn-icon">
        <I icon={ArrowRight} />
      </span>
    </a>
  );
  return (
    <Shell current={`${BASE}tools/`}>
      <section className="hero tool-hero" aria-labelledby="tool-h">
        <div className="wrap tool-hero__grid">
          <div className="hero-copy">
            <Crumbs items={[['Home', BASE], ['PDF tools', `${BASE}tools/`], [t.name, null]]} />
            <span className="eyebrow eyebrow--dot">{cat.label}</span>
            <h1 id="tool-h">{h1For(t)}</h1>
            <p className="lede">{t.pitch}</p>
            <div className="cta-row">
              {cta()}
              <a className="btn btn-secondary" href={`${BASE}tools/`}>
                All PDF tools
              </a>
            </div>
            <ul className="hero-meta" aria-label="In short">
              <li>
                <I icon={CircleCheck} />
                {t.runsOn === 'converter' ? 'Desktop app or your own server' : 'Runs on your device'}
              </li>
              <li>
                <I icon={CircleCheck} />
                Free, no account
              </li>
              <li>
                <I icon={CircleCheck} />
                Open source
              </li>
            </ul>
          </div>
          <div className="tool-hero__art cell cell--pad">
            <ToolIllus kind={t.illus} icon={icon} />
          </div>
        </div>
      </section>

      <section className="section-tight" id="how" aria-labelledby="how-h">
        <div className="wrap">
          <div className="sec-head">
            <span className="eyebrow eyebrow--dot">3 steps</span>
            <h2 id="how-h">How to {t.howTo} in 3 steps</h2>
          </div>
          <ol className="steps">
            {t.steps.map(([name, text], i) => (
              <li key={name}>
                <span className="steps__n" aria-hidden="true">
                  {i + 1}
                </span>
                <strong>{name}</strong>
                <span>{text}</span>
              </li>
            ))}
          </ol>
        </div>
      </section>

      <section className="section-tight section-alt" id="what" aria-labelledby="what-h">
        <div className="wrap tool-duo">
          <div>
            <h2 id="what-h">What {t.name} does</h2>
            <ul className="checks">
              {t.can.map((c) => (
                <li key={c}>
                  <I icon={CircleCheck} />
                  {c}
                </li>
              ))}
            </ul>
          </div>
          {t.runsOn === 'converter' ? (
            <div className="privacy-card">
              <h2 id="private-h">
                <I icon={Server} size={20} />
                Where it runs
              </h2>
              <p>
                {t.name} needs a converter: the Casual PDF desktop app, which runs LibreOffice on your computer, or a{' '}
                <a href={`${REPO_URL}/tree/main/services/convert`}>conversion server you host</a> (one docker compose
                command). The public web editor has neither, so there the tool explains how to set one up. Your file goes
                only to the converter you chose, never to Casual PDF or a third party.
              </p>
            </div>
          ) : (
            <div className="privacy-card">
              <h2 id="private-h">
                <I icon={ShieldCheck} size={20} />
                Private by design
              </h2>
              <p>
                {t.name} runs on your device: in the browser through WebAssembly, or in the Casual PDF desktop app. Your file
                is never uploaded to a server, so there is nothing to delete afterwards and nobody else can read it. The code
                is <a href={REPO_URL}>open source</a>, so you can check.
              </p>
            </div>
          )}
        </div>
      </section>

      <section className="section-tight" id="limits" aria-labelledby="limits-h">
        <div className="wrap">
          <div className="limits">
            <h2 id="limits-h">
              <I icon={TriangleAlert} size={18} />
              Honest limits
            </h2>
            <ul>
              {t.limits.map((l) => (
                <li key={l}>{l}</li>
              ))}
            </ul>
          </div>
        </div>
      </section>

      <section className="section section-alt" id="faq" aria-labelledby="faq-h">
        <div className="wrap faq-grid">
          <div className="sec-head flush">
            <span className="eyebrow eyebrow--dot">FAQ</span>
            <h2 id="faq-h">{t.name}: common questions</h2>
          </div>
          <div className="faq">
            {t.faq.map(({ q, a }) => (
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

      <section className="section-tight" id="related" aria-labelledby="related-h">
        <div className="wrap">
          <div className="sec-head">
            <h2 id="related-h">Related tools</h2>
          </div>
          <ul className="tool-cards">
            {related.map((r) => (
              <ToolCard key={r.slug} t={r} />
            ))}
          </ul>
        </div>
      </section>

      <section className="section" aria-labelledby="closing-h">
        <div className="wrap">
          <div className="closing">
            <h2 id="closing-h">{t.runsOn === 'converter' ? `${t.name} without a third-party upload` : `${t.name} without uploading the file`}</h2>
            <p className="lede">Free and open source, with no account and no watermark on your files.</p>
            <div className="cta-row">{cta()}</div>
          </div>
        </div>
      </section>
    </Shell>
  );
}

/* ── /tools/ ────────────────────────────────────────────────────────────────────────── */
export function ToolsIndex() {
  return (
    <Shell current={`${BASE}tools/`}>
      <section className="hero tool-hero" aria-labelledby="tools-h">
        <div className="wrap">
          <div className="hero-copy">
            <Crumbs items={[['Home', BASE], ['PDF tools', null]]} />
            <span className="eyebrow eyebrow--dot">{TOOL_PAGES.length} tools</span>
            <h1 id="tools-h">Every PDF tool, free and private</h1>
            <p className="lede">
              Edit, sign, redact, merge, split, compress and convert PDFs in your browser or the desktop app. Almost every tool
              runs on your device, so your files are never uploaded; the Office and PDF/A conversions say up front that they
              need the desktop app or a converter you host. Pick a tool to see how it works, or open the editor and find them
              all in the All tools panel.
            </p>
            <div className="cta-row">
              <a className="btn btn-primary" href={EDITOR_URL}>
                Open the editor
                <span className="btn-icon">
                  <I icon={ArrowRight} />
                </span>
              </a>
            </div>
          </div>
        </div>
      </section>
      {CATEGORIES.map((c, i) => {
        const tools = TOOL_PAGES.filter((t) => t.category === c.id);
        return (
          <section key={c.id} className={`section-tight${i % 2 ? ' section-alt' : ''}`} id={c.id} aria-labelledby={`cat-${c.id}`}>
            <div className="wrap">
              <div className="sec-head">
                <h2 id={`cat-${c.id}`}>{c.label}</h2>
                <p>{c.blurb}</p>
              </div>
              <ul className="tool-cards">
                {tools.map((t) => (
                  <ToolCard key={t.slug} t={t} />
                ))}
              </ul>
            </div>
          </section>
        );
      })}
    </Shell>
  );
}

/* ── 404.html ───────────────────────────────────────────────────────────────────────── */
export function NotFound() {
  return (
    <Shell>
      <section className="hero tool-hero" aria-labelledby="nf-h">
        <div className="wrap">
          <div className="hero-copy">
            <span className="eyebrow eyebrow--dot">Error 404</span>
            <h1 id="nf-h">This page does not exist</h1>
            <p className="lede">The link may be old or mistyped. Every PDF tool has its own page on the tools page, or open the editor and pick one from the All tools panel.</p>
            <div className="cta-row">
              <a className="btn btn-primary" href={`${BASE}tools/`}>
                See all PDF tools
                <span className="btn-icon">
                  <I icon={ArrowRight} />
                </span>
              </a>
              <a className="btn btn-secondary" href={EDITOR_URL}>
                Open the editor
              </a>
              <a className="btn btn-secondary" href={BASE}>
                Home
              </a>
            </div>
          </div>
        </div>
      </section>
    </Shell>
  );
}
