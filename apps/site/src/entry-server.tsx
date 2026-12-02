// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0
// Build-time prerender entry: the page ships as real HTML (crawlers and answer
// engines that don't run JavaScript see all content), then hydrates.
import { renderToString } from 'react-dom/server';
import { App } from './App';

export function render(): string {
  return renderToString(<App />);
}

export * as seo from './seo';
