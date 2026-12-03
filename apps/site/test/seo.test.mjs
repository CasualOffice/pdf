// Unit test over the GENERATED site (run after `pnpm build:site`):
//   node --test apps/site/test/   (or `pnpm -C apps/site test`)
// Every page has a unique title (≤ 60) and description (≤ 155), a canonical to its
// own URL, one <h1>, valid JSON-LD (tool pages: BreadcrumbList + HowTo + FAQPage
// whose questions match the visible FAQ), lazy/sized images, internal links that
// resolve to built pages, and a CTA deep link whose id the editor knows
// (apps/web/src/deeplink.ts). sitemap.xml and llms.txt list every page.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir, stat } from 'node:fs/promises';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const dist = resolve(here, '../dist');
const webSrc = resolve(here, '../../web/src');

async function htmlFiles(dir) {
  const out = [];
  for (const e of await readdir(dir)) {
    const p = join(dir, e);
    if ((await stat(p)).isDirectory()) out.push(...(await htmlFiles(p)));
    else if (e === 'index.html') out.push(p);
  }
  return out;
}
const files = await htmlFiles(dist).catch(() => {
  throw new Error(`no built site at ${dist}: run \`pnpm build:site\` first`);
});
const pages = await Promise.all(
  files.map(async (f) => {
    const html = await readFile(f, 'utf8');
    const route = f.slice(dist.length).replace(/index\.html$/, '').replace(/\\/g, '/') || '/';
    const meta = (attr, name) => new RegExp(`<meta ${attr}="${name}" content="([^"]*)"`).exec(html)?.[1];
    const ld = [...html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/gs)].map((m) => JSON.parse(m[1]));
    return {
      route,
      html,
      title: /<title>(.*?)<\/title>/.exec(html)?.[1],
      description: meta('name', 'description'),
      canonical: /<link rel="canonical" href="([^"]+)"/.exec(html)?.[1],
      ld,
      graph: ld.flatMap((x) => x['@graph'] ?? [x]),
    };
  }),
);
const unesc = (s) => s.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#x27;|&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');
const toolPages = pages.filter((p) => p.route !== '/' && p.route !== '/tools/');
const read = (f) => readFile(join(dist, f), 'utf8');

test('the site has the home page, /tools/ and at least 25 tool pages', () => {
  assert.ok(pages.some((p) => p.route === '/'));
  assert.ok(pages.some((p) => p.route === '/tools/'));
  assert.ok(toolPages.length >= 25, `only ${toolPages.length} tool pages`);
});

test('every title and description is present, within length and unique', () => {
  const titles = new Map();
  const descs = new Map();
  for (const p of pages) {
    assert.ok(p.title, `${p.route}: no <title>`);
    assert.ok(p.description, `${p.route}: no meta description`);
    const t = unesc(p.title);
    const d = unesc(p.description);
    {
      assert.ok(t.length <= 60, `${p.route}: title is ${t.length} chars (≤ 60): ${t}`);
      assert.ok(d.length <= 155, `${p.route}: description is ${d.length} chars (≤ 155): ${d}`);
    }
    assert.ok(!titles.has(t), `${p.route}: title duplicates ${titles.get(t)}`);
    assert.ok(!descs.has(d), `${p.route}: description duplicates ${descs.get(d)}`);
    titles.set(t, p.route);
    descs.set(d, p.route);
    assert.equal(p.html.match(/<meta property="og:title"/g)?.length, 1, `${p.route}: og:title`);
    assert.equal(p.html.match(/<meta name="twitter:card"/g)?.length, 1, `${p.route}: twitter:card`);
  }
});

test('canonical = the page’s own URL; exactly one h1', () => {
  for (const p of pages) {
    assert.ok(p.canonical?.endsWith(p.route), `${p.route}: canonical ${p.canonical}`);
    assert.equal(p.html.match(/<h1[\s>]/g)?.length, 1, `${p.route}: one <h1>`);
    assert.ok(p.html.includes(`<meta property="og:url" content="${p.canonical}"`), `${p.route}: og:url = canonical`);
  }
});

test('tool pages: BreadcrumbList, HowTo (3 steps) and FAQPage matching the visible FAQ', () => {
  for (const p of toolPages) {
    const types = p.graph.map((g) => g['@type']);
    for (const t of ['BreadcrumbList', 'HowTo', 'FAQPage', 'WebPage']) assert.ok(types.includes(t), `${p.route}: no ${t}`);
    const how = p.graph.find((g) => g['@type'] === 'HowTo');
    assert.equal(how.step.length, 3, `${p.route}: HowTo has 3 steps`);
    const faq = p.graph.find((g) => g['@type'] === 'FAQPage');
    assert.ok(faq.mainEntity.length >= 3 && faq.mainEntity.length <= 5, `${p.route}: 3–5 FAQ entries`);
    for (const q of faq.mainEntity) {
      const visible = p.html.includes(`<summary>${q.name.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')}`) || unesc(p.html).includes(`<summary>${q.name}`);
      assert.ok(visible, `${p.route}: FAQ "${q.name}" is not visible on the page`);
    }
    const crumbs = p.graph.find((g) => g['@type'] === 'BreadcrumbList');
    assert.equal(crumbs.itemListElement.at(-1).item, p.canonical, `${p.route}: breadcrumb ends at the page`);
    assert.match(p.html, /<h1[^>]*>[^<—]*, free and (on your device|self-hosted)<\/h1>/, `${p.route}: H1 with the search phrase, no template dash`);
    assert.match(p.html, /How to [^<]+ in 3 steps/, `${p.route}: How-to heading`);
  }
});

test('every tool CTA deep-links to a tool id the editor knows', async () => {
  const deeplink = await readFile(join(webSrc, 'deeplink.ts'), 'utf8');
  const editorIds = [...deeplink.matchAll(/\{ id: '([a-z0-9-]+)'/g)].map((m) => m[1]);
  const hubIds = [];
  for (const f of await readdir(join(webSrc, 'tools'))) {
    if (!f.endsWith('.tsx')) continue;
    const src = await readFile(join(webSrc, 'tools', f), 'utf8');
    for (const m of src.matchAll(/^\s+id: '([a-z0-9-]+)',\s*$/gm)) hubIds.push(m[1]);
  }
  const known = new Set([...editorIds, ...hubIds]);
  for (const p of toolPages) {
    const ctas = [...p.html.matchAll(/<a\b[^>]*data-deeplink="([^"]+)"[^>]*>/g)];
    assert.ok(ctas.length >= 1, `${p.route}: no CTA`);
    for (const [tag, id] of ctas) {
      assert.ok(known.has(id), `${p.route}: deep link ?tool=${id} is not in apps/web/src/deeplink.ts or the tools registry`);
      assert.ok(tag.includes(`/app/?tool=${id}"`), `${p.route}: CTA href opens /app/?tool=${id}`);
    }
  }
});

test('internal links resolve to built pages; images are sized and lazy below the fold', () => {
  const routes = new Set(pages.map((p) => p.route));
  for (const p of pages) {
    for (const [, href] of p.html.matchAll(/<a\b[^>]*href="(\/[^"#?]*)/g)) {
      if (href.startsWith('/app/')) continue;
      assert.ok(routes.has(href), `${p.route}: link to ${href} has no page`);
    }
    for (const [img] of p.html.matchAll(/<img\b[^>]*>/g)) {
      assert.match(img, /\bwidth="\d+"/, `${p.route}: img without width: ${img}`);
      assert.match(img, /\bheight="\d+"/, `${p.route}: img without height: ${img}`);
      if (p.route !== '/') assert.ok(!/loading="eager"/.test(img), `${p.route}: eager image on a tool page`);
    }
  }
});

test('sitemap.xml and llms.txt list every page', async () => {
  const sitemap = await readFile(join(dist, 'sitemap.xml'), 'utf8');
  const llms = await readFile(join(dist, 'llms.txt'), 'utf8');
  for (const p of pages) {
    assert.ok(sitemap.includes(`<loc>${p.canonical}</loc>`), `sitemap misses ${p.canonical}`);
    if (p.route !== '/') assert.ok(llms.includes(p.canonical), `llms.txt misses ${p.canonical}`);
  }
  assert.match(await readFile(join(dist, 'robots.txt'), 'utf8'), /Sitemap: https?:\/\/\S+sitemap\.xml/);
});

test('the new tool pages exist and each opens its tool', () => {
  const want = { '/pdf-to-excel/': 'pdf-to-excel', '/pdf-to-word/': 'pdf-to-office', '/word-to-pdf/': 'office-to-pdf', '/pdf-to-pdfa/': 'pdf-to-pdfa', '/validate-pdfa/': 'validate-pdf', '/batch-pdf/': 'batch', '/extract-tables-from-pdf/': 'extract-tables', '/scan-to-editable-pdf/': 'scan-to-editable' };
  for (const [route, id] of Object.entries(want)) {
    const p = pages.find((x) => x.route === route);
    assert.ok(p, `no page ${route}`);
    assert.ok(p.html.includes(`data-deeplink="${id}"`), `${route}: CTA opens ?tool=${id}`);
  }
  for (const route of ['/pdf-to-word/', '/word-to-pdf/', '/pdf-to-pdfa/', '/validate-pdfa/']) {
    const html = unesc(pages.find((x) => x.route === route).html);
    assert.ok(/conversion server you host/.test(html), `${route}: says it needs a converter`);
    assert.ok(!/never uploaded to a server/.test(html), `${route}: no on-device privacy claim`);
  }
});

test('no FAQ answer is repeated word for word across tool pages', () => {
  const seen = new Map();
  for (const p of toolPages) {
    for (const q of p.graph.find((g) => g['@type'] === 'FAQPage').mainEntity) {
      const a = q.acceptedAnswer.text;
      assert.ok(!seen.has(a), `${p.route}: FAQ answer duplicates ${seen.get(a)}: ${a}`);
      seen.set(a, p.route);
    }
  }
});

test('one conversion story: no page or llms.txt says conversion is missing altogether', async () => {
  const llms = await read('llms.txt');
  for (const text of [...pages.map((p) => unesc(p.html)), llms]) {
    assert.ok(!/No (Word|Word\/Excel\/PowerPoint|Word, Excel or PowerPoint) conversion/i.test(text), 'contradicting "no conversion" claim');
    assert.ok(!/does not convert to or from Word/i.test(text), 'contradicting Acrobat-alternative claim');
  }
  const home = unesc(pages.find((p) => p.route === '/').html);
  assert.ok(home.includes('PDF to Excel runs on your device'), 'home states the conversion sentence');
  assert.ok(llms.includes('PDF to Excel runs on your device'), 'llms.txt states the conversion sentence');
  assert.ok(!/Send a document to the people who need to sign it/.test(home), 'no "send for signature" claim');
  assert.ok(!/exactly as they were/.test(home), 'no "exactly as they were" text-edit claim');
});

test('home: SoftwareApplication offers price 0; real lastmod dates; 404 page', async () => {
  const app = pages.find((p) => p.route === '/').graph.find((g) => g['@type'] === 'SoftwareApplication');
  assert.equal(app.offers?.price, '0');
  const sitemap = await read('sitemap.xml');
  const dates = new Set([...sitemap.matchAll(/<lastmod>(\d{4}-\d{2}-\d{2})<\/lastmod>/g)].map((m) => m[1]));
  assert.ok(dates.size >= 1);
  const nf = await read('404.html');
  assert.match(nf, /noindex/);
  assert.match(nf, /href="\/tools\/"/);
  assert.ok(!sitemap.includes('404'), '404 is not in the sitemap');
});

test('no request to the GitHub API from the visitor\'s browser', async () => {
  const { readdir: rd } = await import('node:fs/promises');
  for (const f of await rd(join(dist, 'assets'))) if (f.endsWith('.js')) assert.ok(!(await read(`assets/${f}`)).includes('api.github.com'), f);
});
