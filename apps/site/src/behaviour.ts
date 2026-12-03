// Copyright (c) 2026 CasualOffice
// SPDX-License-Identifier: Apache-2.0
//
// The site's behaviour, adapted from the CasualOffice family (Apache-2.0, same owner):
// theme switch, phone menu, search and scroll reveals from OpenCanvas `site/assets/site.js`;
// the looping hero story from OpenCalc `webapp/site.js`. No framework; every string is set
// as text. Content is visible without this file: reveals hide only what is below the fold,
// and the story ships in its finished state.

const root = document.documentElement;
function $$<T extends Element = HTMLElement>(sel: string, ctx: ParentNode = document): T[] {
  return [...ctx.querySelectorAll(sel)] as T[];
}
const motionOK = matchMedia('(prefers-reduced-motion: no-preference)').matches;
const THEME_KEY = 'casual-pdf-site-theme';

// ---- Theme ------------------------------------------------------------------------------
const isDark = () => root.dataset.theme === 'dark' || (!root.dataset.theme && matchMedia('(prefers-color-scheme: dark)').matches);
function labelTheme() {
  for (const b of $$('.theme-toggle')) b.setAttribute('aria-label', isDark() ? 'Use the light theme' : 'Use the dark theme');
}
function theme() {
  for (const b of $$('.theme-toggle')) {
    b.addEventListener('click', () => {
      const next = isDark() ? 'light' : 'dark';
      root.dataset.theme = next;
      try { localStorage.setItem(THEME_KEY, next); } catch { /* storage off */ }
      labelTheme();
    });
  }
  labelTheme();
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', labelTheme);
}

// ---- Phone menu ---------------------------------------------------------------------------
function menus() {
  for (const menu of $$<HTMLDetailsElement>('details.menu')) {
    menu.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && menu.open) { menu.open = false; menu.querySelector('summary')?.focus(); }
    });
    menu.addEventListener('click', (e) => { if ((e.target as Element).closest('a')) menu.open = false; });
  }
  document.addEventListener('click', (e) => {
    for (const menu of $$<HTMLDetailsElement>('details.menu[open]')) if (!menu.contains(e.target as Node)) menu.open = false;
  });
}

// ---- Scroll reveal ----------------------------------------------------------------------------
// Only elements wholly below the fold are hidden, and only when motion is welcome.
function reveals() {
  if (!motionOK || !('IntersectionObserver' in window)) return;
  const fold = innerHeight;
  const pending = $$('.reveal').filter((el) => el.getBoundingClientRect().top > fold);
  const io = new IntersectionObserver((entries) => {
    for (const e of entries) if (e.isIntersecting) { e.target.classList.add('is-in'); io.unobserve(e.target); }
  }, { rootMargin: '0px 0px -8% 0px', threshold: 0.01 });
  for (const el of pending) { el.classList.add('reveal-pending'); io.observe(el); }
  const showAll = () => { for (const el of pending) el.classList.add('is-in'); };
  addEventListener('beforeprint', showAll);
  addEventListener('hashchange', showAll);
}

// ---- Search -------------------------------------------------------------------------------------
// A one-page site: the index is the page itself, one entry per section heading and per card.
type Entry = { h: string; p: string; t: string; u: string };
function buildIndex(): Entry[] {
  const out: Entry[] = [];
  for (const sec of $$('main section[id]')) {
    const h2 = sec.querySelector('h2');
    const page = (h2?.textContent || '').trim();
    out.push({ h: page, p: 'Casual PDF', t: (sec.textContent || '').replace(/\s+/g, ' ').trim(), u: `#${sec.id}` });
    for (const item of $$('h3, .points li, .services li, .faq details, .facts li', sec)) {
      const head = (item.querySelector('strong, b, summary') || item).textContent || '';
      out.push({ h: head.trim(), p: page, t: (item.textContent || '').replace(/\s+/g, ' ').trim(), u: `#${sec.id}` });
    }
  }
  // The other pages: one entry per tool page (SearchDialog embeds the list).
  try {
    const raw = document.querySelector('script.search-pages')?.textContent;
    if (raw) for (const e of JSON.parse(raw) as Entry[]) if (e.u !== location.pathname) out.push(e);
  } catch { /* no extra pages */ }
  return out;
}
const terms = (q: string) => q.toLowerCase().split(/\s+/).filter((t) => t.length > 1 || /\d/.test(t));
function score(e: Entry, ts: string[]) {
  const h = e.h.toLowerCase(), p = e.p.toLowerCase(), t = e.t.toLowerCase();
  let s = 0;
  for (const term of ts) {
    const inH = h.includes(term), inP = p.includes(term), inT = t.includes(term);
    if (!inH && !inP && !inT) return 0;
    s += (inH ? 10 : 0) + (inP ? 4 : 0) + (inT ? 1 : 0);
  }
  return s;
}
function highlight(el: HTMLElement, text: string, ts: string[]) {
  const lower = text.toLowerCase();
  let pos = 0;
  while (pos < text.length) {
    let best = -1, len = 0;
    for (const t of ts) { const i = lower.indexOf(t, pos); if (i !== -1 && (best === -1 || i < best)) { best = i; len = t.length; } }
    if (best === -1) { el.append(text.slice(pos)); break; }
    el.append(text.slice(pos, best));
    const m = document.createElement('mark');
    m.textContent = text.slice(best, best + len);
    el.append(m);
    pos = best + len;
  }
}
function snippet(text: string, ts: string[]) {
  const lower = text.toLowerCase();
  const at = Math.min(...ts.map((t) => { const i = lower.indexOf(t); return i === -1 ? Infinity : i; }));
  if (!Number.isFinite(at) || at < 60) return text.slice(0, 160);
  return `…${text.slice(at - 40, at + 120)}`;
}
function search() {
  const dialog = document.querySelector<HTMLDialogElement>('.search-dialog');
  if (!dialog) return;
  const input = dialog.querySelector<HTMLInputElement>('.search-input')!;
  const list = dialog.querySelector<HTMLUListElement>('.search-results')!;
  const status = dialog.querySelector<HTMLElement>('.search-status')!;
  let index: Entry[] | null = null;
  const run = () => {
    const ts = terms(input.value);
    list.replaceChildren();
    if (!ts.length) { status.textContent = 'Type at least two letters.'; return; }
    index ??= buildIndex();
    const seen = new Set<string>();
    const hits = index.map((e) => [score(e, ts), e] as const).filter(([s]) => s > 0).sort((a, b) => b[0] - a[0])
      .filter(([, e]) => { const k = e.h + e.u; if (seen.has(k)) return false; seen.add(k); return true; }).slice(0, 12);
    status.textContent = hits.length ? `${hits.length} result${hits.length === 1 ? '' : 's'}` : 'No results. Try other words.';
    for (const [, e] of hits) {
      const li = document.createElement('li');
      const a = document.createElement('a');
      a.href = e.u;
      const page = document.createElement('span'); page.className = 'r-page'; page.textContent = e.p;
      const head = document.createElement('span'); head.className = 'r-head'; highlight(head, e.h, ts);
      const text = document.createElement('span'); text.className = 'r-text'; highlight(text, snippet(e.t, ts), ts);
      a.append(page, head, text);
      a.addEventListener('click', () => dialog.close());
      li.append(a);
      list.append(li);
    }
  };
  const open = () => { if (dialog.open) return; dialog.showModal(); input.select(); };
  for (const b of $$('.search-open')) b.addEventListener('click', open);
  document.addEventListener('keydown', (e) => {
    const typing = (e.target as Element).closest?.('input, textarea, select, [contenteditable]');
    if (!typing && (e.key === '/' || ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k'))) { e.preventDefault(); open(); }
  });
  let timer = 0;
  input.addEventListener('input', () => { clearTimeout(timer); timer = window.setTimeout(run, 80); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); list.querySelector('a')?.focus(); }
    if (e.key === 'Enter') { e.preventDefault(); const first = list.querySelector('a'); if (first) { dialog.close(); const h = first.getAttribute('href')!; if (h.startsWith('#')) location.hash = h; else location.href = h; } }
  });
  list.addEventListener('keydown', (e) => {
    const links = $$<HTMLAnchorElement>('a', list);
    const i = links.indexOf(document.activeElement as HTMLAnchorElement);
    if (e.key === 'ArrowDown' && i < links.length - 1) { e.preventDefault(); links[i + 1].focus(); }
    if (e.key === 'ArrowUp') { e.preventDefault(); (i > 0 ? links[i - 1] : input).focus(); }
  });
  dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog.close(); });
}

// ---- Hero story (OpenCalc's, with six steps) ------------------------------------------------------
// With reduced motion or without IntersectionObserver it never starts: the markup ships
// with every step class, so the finished state shows. Otherwise it plays while on screen,
// stops in a hidden tab, and the Pause button holds it.
function story(el: HTMLElement) {
  const DUR = [2200, 2600, 3000, 3200, 4400, 3400];
  const LAST = DUR.length - 1;
  const btn = el.querySelector<HTMLButtonElement>('.story-toggle');
  const label = btn?.querySelector('span');
  let step = -1, timer = 0, paused = false, visible = false;

  const setStep = (n: number) => {
    step = n;
    el.setAttribute('data-step', String(n));
    for (let k = 0; k <= LAST; k++) el.classList.toggle(`s${k}`, k <= n);
  };
  const reset = () => {
    el.classList.add('reset');
    setStep(-1);
    void el.offsetWidth;
    el.classList.remove('reset');
  };
  const next = () => {
    let n = step + 1;
    if (n > LAST) { reset(); n = 0; }
    setStep(n);
    timer = window.setTimeout(next, DUR[n]);
  };
  const sync = () => {
    const run = visible && !paused && !document.hidden;
    if (run && !timer) timer = window.setTimeout(next, step < 0 ? 350 : 1200);
    if (!run && timer) { clearTimeout(timer); timer = 0; }
  };

  root.classList.add('motion');
  reset();
  if (btn) {
    btn.hidden = false;
    btn.addEventListener('click', () => {
      paused = !paused;
      btn.setAttribute('aria-pressed', paused ? 'true' : 'false');
      if (label) label.textContent = paused ? 'Play' : 'Pause';
      btn.classList.toggle('is-paused', paused);
      sync();
    });
  }
  new IntersectionObserver((es) => { visible = es[0].isIntersecting; sync(); }, { threshold: 0.25 }).observe(el);
  document.addEventListener('visibilitychange', sync);
}

// ---- Desktop download --------------------------------------------------------------------
// The page ships "coming soon"; once a desktop release (tag desktop-v*) is published,
// swap in the download link. Best effort: offline / rate-limited → stays "coming soon".
function desktopDownload() {
  const box = document.querySelector('[data-desktop-download]');
  if (!box) return;
  fetch('https://api.github.com/repos/CasualOffice/pdf/releases?per_page=20', { headers: { Accept: 'application/vnd.github+json' } })
    .then((r) => (r.ok ? r.json() : []))
    .then((list: { tag_name?: string; draft?: boolean; prerelease?: boolean; html_url?: string }[]) => {
      const rel = list.find((r) => r.tag_name?.startsWith('desktop-v') && !r.draft && !r.prerelease);
      if (!rel?.html_url) return;
      const soon = box.querySelector<HTMLElement>('[data-dl-soon]');
      const ready = box.querySelector<HTMLAnchorElement>('[data-dl-ready]');
      if (!ready) return;
      ready.href = rel.html_url;
      ready.textContent = `Download Casual PDF ${rel.tag_name!.replace(/^desktop-v/, '')} for Windows, macOS or Linux`;
      ready.hidden = false;
      if (soon) soon.hidden = true;
    })
    .catch(() => { /* stays "coming soon" */ });
}

export function init() {
  theme();
  desktopDownload();
  menus();
  search();
  reveals();
  if (motionOK && 'IntersectionObserver' in window) for (const el of $$('[data-story]')) story(el);
}
