import { crx } from '@crxjs/vite-plugin';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import manifest from './manifest.config';

export default defineConfig({
  plugins: [react(), crx({ manifest })],
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 2500,
    rollupOptions: {
      // The offscreen document is not referenced by the manifest, so register it explicitly.
      input: { offscreen: 'src/offscreen/offscreen.html' },
    },
  },
  server: { port: 5173, strictPort: true, hmr: { port: 5173 } },
});
