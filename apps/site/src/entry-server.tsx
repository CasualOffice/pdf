// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0
// Build-time prerender entry: the page ships as real HTML (crawlers and answer
// engines that do not run JavaScript see all content). No React ships to the
// browser; main.tsx adds the DOM behaviours.
import { renderToStaticMarkup } from 'react-dom/server';
import { App } from './App';

export function render(): string {
  return renderToStaticMarkup(<App />);
}

export * as seo from './seo';
