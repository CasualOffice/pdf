// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0
//
// Client entry. The built page is static HTML (scripts/prerender.mjs renders App at
// build time) and ships NO React: this file only brings the styles and the small DOM
// behaviours. In `vite dev` there is no prerender, so the page is rendered here first;
// `import.meta.env.DEV` is a build-time constant, so that branch and React drop out of
// the production bundle.
import './styles/tokens.css';
import './styles/family.css';
import './styles/casual.css';
import './styles/story.css';
import './styles/illus.css';
import './styles/tools.css';
import { init } from './behaviour';

async function boot() {
  if (import.meta.env.DEV && !document.querySelector('.site-header')) {
    const { render } = await import('./entry-server');
    const route = location.pathname === '/' ? '/' : location.pathname.replace(/\/?$/, '/');
    document.body.insertAdjacentHTML('afterbegin', render(route));
  }
  init();
}
void boot();
