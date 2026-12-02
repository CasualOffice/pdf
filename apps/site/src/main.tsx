// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/inter';
// The editor's own tokens (neutral + blue accent, WCAG-checked, light/dark), so
// the site and the product look like one thing.
import '../../web/src/theme.css';
import './site.css';
import { App } from './App';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
