import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  // The SDK ships its WASM, fonts and workers as files next to its own modules
  // (`new URL('./x', import.meta.url)`); dep pre-bundling (dev only) would move
  // the JS away from them. Its dependencies are already bundled, so excluding it
  // costs nothing.
  optimizeDeps: { exclude: ['@casualoffice/pdf'] },
});
