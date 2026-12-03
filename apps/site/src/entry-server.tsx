// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0
// Build-time prerender entry: every page ships as real HTML (crawlers and answer
// engines that do not run JavaScript see all content). No React ships to the
// browser; main.tsx adds the DOM behaviours. Routes: `/`, `/tools/` and one
// `/<slug>/` per tool page (tool-pages.ts).
import { renderToStaticMarkup } from 'react-dom/server';
import { App } from './App';
import { NotFound, ToolPage, ToolsIndex, h1For, deepLinkUrl } from './ToolPage';
import { TOOL_PAGES } from './tool-pages';

export function render(route = '/'): string {
  if (route === '/') return renderToStaticMarkup(<App />);
  if (route === '/tools/') return renderToStaticMarkup(<ToolsIndex />);
  if (route === '/404') return renderToStaticMarkup(<NotFound />);
  return renderToStaticMarkup(<ToolPage slug={route.replace(/^\/|\/$/g, '')} />);
}

export * as seo from './seo';
export { TOOL_PAGES, CATEGORIES } from './tool-pages';
export { h1For, deepLinkUrl };
export const ROUTES = ['/', '/tools/', ...TOOL_PAGES.map((t) => `/${t.slug}/`)];
