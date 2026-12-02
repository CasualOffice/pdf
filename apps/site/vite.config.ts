import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Static marketing site. `SITE_BASE` builds for a sub-path if ever needed.
export default defineConfig({
  base: process.env.SITE_BASE ?? '/',
  plugins: [react()],
  server: { host: '127.0.0.1', port: 5373, strictPort: true },
});
