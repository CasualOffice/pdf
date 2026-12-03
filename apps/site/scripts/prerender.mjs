// Post-build step for apps/site:
//  1. Prerenders every route into static HTML (crawlers and AI answer engines that
//     don't execute JavaScript get the full content): `/` → dist/index.html, the tool
//     index `/tools/` and one landing page per tool `/<slug>/` → dist/<route>/index.html.
//  2. Generates each page's <head>: unique title, description, canonical, Open Graph,
//     Twitter card and JSON-LD — from src/seo.ts (home) and src/tool-pages.ts (tools),
//     so structured data matches what a visitor reads. Tool pages carry BreadcrumbList,
//     HowTo and FAQPage; the index carries an ItemList.
//  3. Writes sitemap.xml (lastmod = when that page's source last changed, from git),
//     robots.txt, llms.txt (GEO), site.webmanifest and a 404.html in the site design.
//  4. Resolves the desktop download link at build time (GitHub releases API, once per
//     build, not once per visitor); no published desktop release → "Coming soon".
//
// SITE_URL (env) = public URL of the site; defaults to seo.DEFAULT_SITE_URL.
// OFFLINE=1 skips the release lookup.
import { readFile, writeFile, rm, mkdir, access } from 'node:fs/promises';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';

const here = dirname(fileURLToPath(import.meta.url));
const dist = join(here, '../dist');
const ssrDir = join(here, '../dist-ssr');
const { render, seo, TOOL_PAGES, CATEGORIES, ROUTES, h1For, deepLinkUrl } = await import(pathToFileURL(join(ssrDir, 'entry-server.js')).href);
const srcDir = resolve(here, '../src');

const site = (process.env.SITE_URL || seo.DEFAULT_SITE_URL).replace(/\/?$/, '/');
const abs = (p) => new URL(p.replace(/^\//, ''), site).href;
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const today = new Date().toISOString().slice(0, 10);
const ogHome = { url: abs('og.png'), alt: 'The Casual PDF editor with a rental agreement open, a highlighted clause and a comment thread.' };
// One social card per tool category (public/og/<category>.png, scripts/make-og.mjs).
const ogFor = async (cat) => {
  try {
    await access(join(dist, 'og', `${cat.id}.png`));
    return { url: abs(`og/${cat.id}.png`), alt: `Casual PDF: ${cat.label}. ${cat.blurb}` };
  } catch {
    return ogHome;
  }
};

// ── lastmod: the last commit that touched a page's own source ────────────────
// Home = App.tsx + seo.ts; /tools/ = tool-pages.ts; a tool page = its entry's lines in
// tool-pages.ts (git blame). Uncommitted lines count as today; no git → today.
const git = (args) => execFileSync('git', args, { cwd: srcDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
const day = (unix) => new Date(unix * 1000).toISOString().slice(0, 10);
function fileDate(...files) {
  try {
    const out = git(['log', '-1', '--format=%ct', '--', ...files]).trim();
    const dirty = git(['status', '--porcelain', '--', ...files]).trim();
    return dirty || !out ? today : day(Number(out));
  } catch {
    return today;
  }
}
const toolSrc = await readFile(join(srcDir, 'tool-pages.ts'), 'utf8');
function toolDate(slug) {
  const lines = toolSrc.split('\n');
  const start = lines.findIndex((l) => l.includes(`slug: '${slug}'`));
  if (start < 0) return today;
  let end = start;
  while (end < lines.length - 1 && !/^ {2}\},?$/.test(lines[end])) end++;
  try {
    const blame = git(['blame', '--line-porcelain', '-L', `${start},${end + 1}`, '--', 'tool-pages.ts']);
    const times = [...blame.matchAll(/^committer-time (\d+)$/gm)].map((m) => Number(m[1]));
    if (/^author Not Committed Yet$/m.test(blame) || !times.length) return today;
    return day(Math.max(...times));
  } catch {
    return today;
  }
}

const org = { '@type': 'Organization', '@id': `${site}#org`, name: 'Casual Office', url: site, logo: abs('logo.svg'), sameAs: [seo.REPO_URL] };
const website = { '@type': 'WebSite', '@id': `${site}#website`, url: site, name: 'Casual PDF', description: seo.DESCRIPTION, inLanguage: 'en', publisher: { '@id': `${site}#org` } };
const faqPage = (id, items) => ({
  '@type': 'FAQPage',
  '@id': id,
  mainEntity: items.map(({ q, a }) => ({ '@type': 'Question', name: q, acceptedAnswer: { '@type': 'Answer', text: a } })),
});
const crumbs = (items) => ({
  '@type': 'BreadcrumbList',
  itemListElement: items.map(([name, url], i) => ({ '@type': 'ListItem', position: i + 1, name, item: url })),
});

// ── Page definitions ────────────────────────────────────────────────────────
const lastmodOf = (slug) => toolDate(slug);
const toolsUrl = abs('tools/');
const pages = await Promise.all(ROUTES.map(async (route) => {
  if (route === '/') {
    return {
      route,
      lastmod: fileDate('App.tsx', 'seo.ts'),
      og: ogHome,
      title: seo.TITLE,
      description: seo.DESCRIPTION,
      keywords: seo.KEYWORDS,
      graph: [
        org,
        website,
        {
          '@type': 'SoftwareApplication',
          '@id': `${site}#app`,
          name: 'Casual PDF',
          url: seo.EDITOR_URL,
          description: seo.DESCRIPTION,
          applicationCategory: 'BusinessApplication',
          applicationSubCategory: 'PDF editor',
          operatingSystem: 'Web browser, desktop',
          isAccessibleForFree: true,
          downloadUrl: seo.REPO_URL,
          softwareHelp: abs('llms.txt'),
          license: 'https://www.apache.org/licenses/LICENSE-2.0',
          codeRepository: seo.REPO_URL,
          screenshot: ['editor', 'tools', 'sign', 'redact', 'ocr', 'dark'].map((n) => abs(`shots/${n}.webp`)),
          featureList: seo.FEATURES,
          keywords: seo.KEYWORDS.join(', '),
          offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
          publisher: { '@id': `${site}#org` },
        },
        faqPage(`${site}#faq`, seo.FAQ),
      ],
    };
  }
  if (route === '/tools/') {
    return {
      route,
      lastmod: fileDate('tool-pages.ts'),
      og: ogHome,
      title: `All ${TOOL_PAGES.length} PDF tools in Casual PDF | Free, no account`,
      description: `${TOOL_PAGES.length} free PDF tools: edit, sign, redact, merge, split, compress, OCR, PDF to Excel and more. Most run on your device; no account.`,
      keywords: TOOL_PAGES.map((t) => t.name),
      graph: [
        org,
        website,
        { '@type': 'CollectionPage', '@id': `${toolsUrl}#page`, url: toolsUrl, name: 'All PDF tools', isPartOf: { '@id': `${site}#website` } },
        crumbs([['Home', site], ['PDF tools', toolsUrl]]),
        {
          '@type': 'ItemList',
          name: 'Casual PDF tools',
          itemListElement: TOOL_PAGES.map((t, i) => ({ '@type': 'ListItem', position: i + 1, name: t.name, url: abs(`${t.slug}/`) })),
        },
      ],
    };
  }
  const t = TOOL_PAGES.find((x) => `/${x.slug}/` === route);
  const url = abs(`${t.slug}/`);
  return {
    route,
    lastmod: toolDate(t.slug),
    og: await ogFor(CATEGORIES.find((c) => c.id === t.category)),
    title: t.title,
    description: t.description,
    keywords: [t.name, `${t.name.toLowerCase()} free`, `${t.name.toLowerCase()} online`, `${t.name.toLowerCase()} without uploading`, 'PDF tools', 'Casual PDF'],
    graph: [
      org,
      website,
      {
        '@type': 'WebPage',
        '@id': `${url}#page`,
        url,
        name: h1For(t),
        description: t.description,
        isPartOf: { '@id': `${site}#website` },
        dateModified: lastmodOf(t.slug),
        about: { '@type': 'SoftwareApplication', name: `Casual PDF: ${t.name}`, applicationCategory: 'BusinessApplication', operatingSystem: t.runsOn === 'converter' ? 'Desktop (Windows, macOS, Linux); web with a self-hosted conversion server' : 'Web browser, desktop', url: deepLinkUrl(t), isAccessibleForFree: true, offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' } },
      },
      crumbs([['Home', site], ['PDF tools', toolsUrl], [t.name, url]]),
      {
        '@type': 'HowTo',
        '@id': `${url}#howto`,
        name: `How to ${t.howTo}`,
        description: t.description,
        tool: { '@type': 'HowToTool', name: t.runsOn === 'converter' ? 'Casual PDF desktop app, or Casual PDF with your own conversion server' : 'Casual PDF (free, runs in the browser)' },
        estimatedCost: { '@type': 'MonetaryAmount', currency: 'USD', value: '0' },
        step: t.steps.map(([name, text], i) => ({ '@type': 'HowToStep', position: i + 1, name, text, url: `${url}#how` })),
      },
      faqPage(`${url}#faq`, t.faq),
    ],
  };
}));

// Every title/description must be unique (also enforced by apps/site/test).
for (const key of ['title', 'description']) {
  const seen = new Map();
  for (const p of pages) {
    if (seen.has(p[key])) throw new Error(`duplicate ${key} on ${p.route} and ${seen.get(p[key])}`);
    seen.set(p[key], p.route);
  }
}

// ── Desktop download: resolved once per build ─────────────────────────────────
async function desktopRelease() {
  if (process.env.OFFLINE) return null;
  try {
    const headers = { Accept: 'application/vnd.github+json', 'User-Agent': 'casual-pdf-site-build' };
    if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
    const r = await fetch(`https://api.github.com/repos/${new URL(seo.REPO_URL).pathname.slice(1)}/releases?per_page=30`, { headers, signal: AbortSignal.timeout(8000) });
    if (!r.ok) return null;
    const rel = (await r.json()).find((x) => x.tag_name?.startsWith('desktop-v') && !x.draft && !x.prerelease);
    return rel?.html_url ? { url: rel.html_url, version: rel.tag_name.replace(/^desktop-v/, '') } : null;
  } catch {
    return null;
  }
}
const release = await desktopRelease();
const withRelease = (html) => {
  if (!release) return html;
  return html
    .replace(/<strong data-dl-soon="">[^<]*<\/strong>/, '')
    .replace(/<a data-dl-ready="" hidden="" href="[^"]*">[^<]*<\/a>/, `<a data-dl-ready="" href="${esc(release.url)}">Download Casual PDF ${esc(release.version)} for Windows, macOS or Linux.</a>`);
};
console.log(release ? `desktop release: ${release.version}` : 'desktop release: none published (shows "Coming soon")');

// Preload the body font (Geist, font-display: swap) so it is there before first
// paint: otherwise the late swap re-wraps the hero text (layout shift).
const { readdir } = await import('node:fs/promises');
const sansFont = (await readdir(join(dist, 'assets'))).find((f) => /^geist-\d.*\.woff2$/.test(f));
const fontPreload = sansFont ? `<link rel="preload" href="${process.env.SITE_BASE ?? '/'}assets/${sansFont}" as="font" type="font/woff2" crossorigin />\n    ` : '';
const template = (await readFile(join(dist, 'index.html'), 'utf8')).replace('<!--seo-head-->', `${fontPreload}<!--seo-head-->`);
async function writePage(p, { url, robots = 'index, follow, max-image-preview:large, max-snippet:-1', body }) {
  const og = p.og ?? ogHome;
  const head = [
    `<meta name="description" content="${esc(p.description)}" />`,
    `<meta name="keywords" content="${esc(p.keywords.join(', '))}" />`,
    `<meta name="robots" content="${robots}" />`,
    `<meta name="author" content="Casual Office" />`,
    `<meta name="application-name" content="Casual PDF" />`,
    ...(url ? [`<link rel="canonical" href="${url}" />`, `<link rel="alternate" hreflang="en" href="${url}" />`, `<link rel="alternate" hreflang="x-default" href="${url}" />`] : []),
    `<link rel="sitemap" type="application/xml" href="${abs('sitemap.xml')}" />`,
    `<link rel="help" type="text/plain" href="${abs('llms.txt')}" title="LLM-readable summary" />`,
    `<meta property="og:type" content="website" />`,
    `<meta property="og:site_name" content="Casual PDF" />`,
    `<meta property="og:locale" content="en_US" />`,
    ...(url ? [`<meta property="og:url" content="${url}" />`] : []),
    ...(p.lastmod ? [`<meta property="og:updated_time" content="${p.lastmod}" />`] : []),
    `<meta property="og:title" content="${esc(p.title)}" />`,
    `<meta property="og:description" content="${esc(p.description)}" />`,
    `<meta property="og:image" content="${og.url}" />`,
    `<meta property="og:image:type" content="image/png" />`,
    `<meta property="og:image:width" content="1200" />`,
    `<meta property="og:image:height" content="630" />`,
    `<meta property="og:image:alt" content="${esc(og.alt)}" />`,
    `<meta name="twitter:card" content="summary_large_image" />`,
    `<meta name="twitter:title" content="${esc(p.title)}" />`,
    `<meta name="twitter:description" content="${esc(p.description)}" />`,
    `<meta name="twitter:image" content="${og.url}" />`,
    `<meta name="twitter:image:alt" content="${esc(og.alt)}" />`,
    ...(p.graph ? [`<script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', '@graph': p.graph }).replace(/</g, '\\u003c')}</script>`] : []),
  ].map((l) => `    ${l}`).join('\n');
  let html = template
    .replace(/<title>.*?<\/title>/, `<title>${esc(p.title)}</title>`)
    .replace('<!--seo-head-->', head.trimStart())
    .replace('<!--app-html-->', withRelease(body ?? render(p.route)));
  if (html.includes('<!--app-html-->') || html.includes('<!--seo-head-->')) throw new Error('prerender markers not replaced');
  return html;
}
for (const p of pages) {
  const html = await writePage(p, { url: abs(p.route) });
  const dir = join(dist, p.route);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'index.html'), html);
}
// 404.html: GitHub Pages serves it for unknown paths. Not indexed, not in the sitemap.
await writeFile(
  join(dist, '404.html'),
  await writePage(
    { route: '/404', title: 'Page not found | Casual PDF', description: 'This page does not exist. Find every PDF tool on the tools page, or open the editor.', keywords: ['Casual PDF'] },
    { url: null, robots: 'noindex, follow', body: render('/404') },
  ),
);

// ── sitemap.xml / robots.txt ───────────────────────────────────────────────
const shots = ['editor', 'tools', 'sign', 'redact', 'ocr', 'dark'].map((n) => `    <image:image><image:loc>${abs(`shots/${n}.webp`)}</image:loc></image:image>`).join('\n');
await writeFile(
  join(dist, 'sitemap.xml'),
  `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">
${pages
  .map(
    (p) => `  <url>
    <loc>${abs(p.route)}</loc>
    <lastmod>${p.lastmod}</lastmod>
    <changefreq>monthly</changefreq>
    <priority>${p.route === '/' ? '1.0' : p.route === '/tools/' ? '0.9' : '0.8'}</priority>
${p.route === '/' ? `${shots}\n` : ''}  </url>`,
  )
  .join('\n')}
</urlset>
`,
);
await writeFile(
  join(dist, 'robots.txt'),
  `# Casual PDF marketing site: the home page, /tools/ and one page per PDF tool.
# Everything here is public; AI crawlers welcome (see llms.txt for a plain-text summary).
User-agent: *
Allow: /

Sitemap: ${abs('sitemap.xml')}
`,
);

// ── llms.txt (generative-engine optimisation: a factual, quotable summary) ─
await writeFile(
  join(dist, 'llms.txt'),
  `# Casual PDF

> ${seo.DESCRIPTION}

Casual PDF is a free, open-source (Apache-2.0) PDF viewer and editor. Files are processed on the user's device (browser via WebAssembly, or the Tauri desktop app) rather than uploaded to a server. It uses the PDFium engine on every platform. The desktop app is built from the repository; downloads are ${release ? `at ${release.url}` : 'coming soon'}. The React SDK (@casualoffice/pdf) is not on npm yet.

- Editor: ${seo.EDITOR_URL}
- All tools: ${toolsUrl}
- Source code: ${seo.REPO_URL}
- Website: ${site}

## Tools

Each tool has its own page; the editor opens straight in a tool with \`${seo.EDITOR_URL}?tool=<id>\` (the ids are in the "Open" links below). Tools marked "converter" need the desktop app or a self-hosted conversion server.

${CATEGORIES.map(
  (c) => `### ${c.label}\n\n${TOOL_PAGES.filter((t) => t.category === c.id)
    .map((t) => `- [${t.name}](${abs(`${t.slug}/`)}): ${t.card}${t.runsOn === 'converter' ? ' (converter)' : ''} Open: ${deepLinkUrl(t)}`)
    .join('\n')}`,
).join('\n\n')}

## Features

${seo.FEATURES.map((f) => `- ${f}`).join('\n')}

## Where things run

- On the user's device (browser or desktop app): everything except the items below.
- Conversion: ${seo.CONVERSION}
- Co-editing: ${seo.COLLAB}
- Ask AI: the desktop app (local model) or a collaboration server the team configures; not the public web editor.

## Limits (stated honestly)

${seo.LIMITS.map((l) => `- ${l.head} ${l.text}`).join('\n')}

## FAQ

${seo.FAQ.map(({ q, a }) => `### ${q}\n\n${a}`).join('\n\n')}
`,
);

// ── Web app manifest ───────────────────────────────────────────────────────
await writeFile(
  join(dist, 'site.webmanifest'),
  JSON.stringify(
    {
      name: 'Casual PDF',
      short_name: 'Casual PDF',
      description: seo.DESCRIPTION,
      start_url: './',
      display: 'browser',
      background_color: '#f4f3f0',
      theme_color: '#2563eb',
      icons: [
        { src: 'favicon.svg', sizes: 'any', type: 'image/svg+xml' },
        { src: 'favicon-32.png', sizes: '32x32', type: 'image/png' },
        { src: 'apple-touch-icon.png', sizes: '180x180', type: 'image/png' },
      ],
    },
    null,
    2,
  ),
);

await rm(ssrDir, { recursive: true, force: true });
console.log(`prerendered ${pages.length} pages + SEO files for ${site}`);
