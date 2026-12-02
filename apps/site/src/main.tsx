// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0
import { StrictMode } from 'react';
import { createRoot, hydrateRoot } from 'react-dom/client';
import '@fontsource-variable/inter';
// The editor's own tokens (neutral + blue accent, WCAG-checked, light/dark), so
// the site and the product look like one thing.
import '../../web/src/theme.css';
import './site.css';
import { App } from './App';

const root = document.getElementById('root')!;
const app = (
  <StrictMode>
    <App />
  </StrictMode>
);
// Built pages are prerendered (scripts/prerender.mjs) → hydrate; dev renders fresh.
if (root.firstElementChild) hydrateRoot(root, app);
else createRoot(root).render(app);
