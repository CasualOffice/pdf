// Post-build step for apps/site:
//  1. Prerenders the page into dist/index.html (crawlers and AI answer engines
//     that don't execute JavaScript get the full content; the client hydrates).
//  2. Generates the <head>: title, description, keywords, robots, canonical,
//     Open Graph, Twitter card, and JSON-LD (SoftwareApplication, WebSite,
//     Organization, FAQPage) — all from src/seo.ts, so it matches the page.
//  3. Writes sitemap.xml, robots.txt, llms.txt (GEO) and site.webmanifest.
//
// SITE_URL (env) = public URL of the site; defaults to seo.DEFAULT_SITE_URL.
import { readFile, writeFile, rm } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const dist = join(here, '../dist');
const ssrDir = join(here, '../dist-ssr');
const { render, seo } = await import(pathToFileURL(join(ssrDir, 'entry-server.js')).href);

const site = (process.env.SITE_URL || seo.DEFAULT_SITE_URL).replace(/\/?$/, '/');
const abs = (p) => new URL(p.replace(/^\//, ''), site).href;
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const today = new Date().toISOString().slice(0, 10);
const ogImage = abs('og.png');
const ogAlt = 'The Casual PDF editor with a rental agreement open, a highlighted clause and a comment thread.';

const jsonLd = {
  '@context': 'https://schema.org',
  '@graph': [
    {
      '@type': 'Organization',
      '@id': `${site}#org`,
      name: 'Casual Office',
      url: site,
      logo: abs('logo.svg'),
      sameAs: [seo.REPO_URL],
    },
    {
      '@type': 'WebSite',
      '@id': `${site}#website`,
      url: site,
      name: 'Casual PDF',
      description: seo.DESCRIPTION,
      inLanguage: 'en',
      publisher: { '@id': `${site}#org` },
    },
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
      license: 'https://www.apache.org/licenses/LICENSE-2.0',
      codeRepository: seo.REPO_URL,
      screenshot: ['editor', 'tools', 'sign', 'redact', 'ocr', 'dark'].map((n) => abs(`shots/${n}.webp`)),
      featureList: seo.FEATURES,
      keywords: seo.KEYWORDS.join(', '),
      offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
      publisher: { '@id': `${site}#org` },
    },
    {
      '@type': 'FAQPage',
      '@id': `${site}#faq`,
      mainEntity: seo.FAQ.map(({ q, a }) => ({ '@type': 'Question', name: q, acceptedAnswer: { '@type': 'Answer', text: a } })),
    },
  ],
};

const head = [
  `<meta name="description" content="${esc(seo.DESCRIPTION)}" />`,
  `<meta name="keywords" content="${esc(seo.KEYWORDS.join(', '))}" />`,
  `<meta name="robots" content="index, follow, max-image-preview:large, max-snippet:-1" />`,
  `<meta name="author" content="Casual Office" />`,
  `<meta name="application-name" content="Casual PDF" />`,
  `<link rel="canonical" href="${site}" />`,
  `<link rel="alternate" hreflang="en" href="${site}" />`,
  `<link rel="alternate" hreflang="x-default" href="${site}" />`,
  `<link rel="sitemap" type="application/xml" href="${abs('sitemap.xml')}" />`,
  `<link rel="help" type="text/plain" href="${abs('llms.txt')}" title="LLM-readable summary" />`,
  `<meta property="og:type" content="website" />`,
  `<meta property="og:site_name" content="Casual PDF" />`,
  `<meta property="og:locale" content="en_US" />`,
  `<meta property="og:url" content="${site}" />`,
  `<meta property="og:title" content="${esc(seo.TITLE)}" />`,
  `<meta property="og:description" content="${esc(seo.DESCRIPTION)}" />`,
  `<meta property="og:image" content="${ogImage}" />`,
  `<meta property="og:image:type" content="image/png" />`,
  `<meta property="og:image:width" content="1200" />`,
  `<meta property="og:image:height" content="630" />`,
  `<meta property="og:image:alt" content="${esc(ogAlt)}" />`,
  `<meta name="twitter:card" content="summary_large_image" />`,
  `<meta name="twitter:title" content="${esc(seo.TITLE)}" />`,
  `<meta name="twitter:description" content="${esc(seo.DESCRIPTION)}" />`,
  `<meta name="twitter:image" content="${ogImage}" />`,
  `<meta name="twitter:image:alt" content="${esc(ogAlt)}" />`,
  `<script type="application/ld+json">${JSON.stringify(jsonLd).replace(/</g, '\\u003c')}</script>`,
].map((l) => `    ${l}`).join('\n');

// ── index.html ─────────────────────────────────────────────────────────────
const indexPath = join(dist, 'index.html');
let html = await readFile(indexPath, 'utf8');
html = html
  .replace(/<title>.*?<\/title>/, `<title>${esc(seo.TITLE)}</title>`)
  .replace('<!--seo-head-->', head.trimStart())
  .replace('<!--app-html-->', render());
if (html.includes('<!--app-html-->') || html.includes('<!--seo-head-->')) throw new Error('prerender markers not replaced');
await writeFile(indexPath, html);

// ── sitemap.xml / robots.txt ───────────────────────────────────────────────
await writeFile(
  join(dist, 'sitemap.xml'),
  `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">
  <url>
    <loc>${site}</loc>
    <lastmod>${today}</lastmod>
    <changefreq>monthly</changefreq>
    <priority>1.0</priority>
${['editor', 'tools', 'sign', 'redact', 'ocr', 'dark'].map((n) => `    <image:image><image:loc>${abs(`shots/${n}.webp`)}</image:loc></image:image>`).join('\n')}
  </url>
</urlset>
`,
);
await writeFile(
  join(dist, 'robots.txt'),
  `# Casual PDF marketing site. Everything here is public; AI crawlers welcome
# (see llms.txt for a plain-text summary).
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

Casual PDF is a free, open-source (Apache-2.0) PDF viewer and editor. Files are processed on the user's device (browser via WebAssembly, or the Tauri desktop app) rather than uploaded to a server. It uses the PDFium engine on every platform.

- Editor: ${seo.EDITOR_URL}
- Source code: ${seo.REPO_URL}
- Website: ${site}

## Features

${seo.FEATURES.map((f) => `- ${f}`).join('\n')}

## Limits (stated honestly)

- Text editing is for quick in-place fixes of a line of text; it does not reflow paragraphs like a word processor.
- "Restrict permissions" limits actions (print/copy/edit) in compliant readers; it does not stop someone opening the file. "Protect with password" (AES-256 open password) does.
- Generated signing certificates are self-signed; the verifier says so. Use your own .p12/.pfx for a CA-issued identity.
- No Word/Excel/PowerPoint conversion (that would need a server).
- Ask AI is available in the desktop app (local model) or with a collaboration server, not in the public web editor.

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
console.log(`prerendered + SEO files for ${site}`);
