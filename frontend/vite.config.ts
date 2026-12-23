/// <reference types="vitest/config" />
import { defineConfig } from 'vite';

// The HUD is served by the Rust server at / (embedded from frontend/dist; src/api/ui.rs).
// Stable file names (no content hashes) keep `dist` merges across the v2-p4* branches simple;
// the server sends `Cache-Control: no-cache` + a strong ETag, so a rebuilt binary is never stale.
export default defineConfig({
  base: '/',
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'es2022',
    // Strict CSP: no inline <script>, so no module-preload polyfill.
    modulePreload: { polyfill: false },
    // Never inline assets as data: URIs; everything is a file the server embeds.
    assetsInlineLimit: 0,
    cssCodeSplit: false,
    sourcemap: false,
    rollupOptions: {
      output: {
        entryFileNames: 'assets/app.js',
        chunkFileNames: 'assets/[name].js',
        assetFileNames: (info) => (info.names?.some((n) => n.endsWith('.css')) ? 'assets/app.css' : 'assets/[name][extname]'),
      },
    },
  },
  test: {
    environment: 'happy-dom',
    // happy-dom's default origin is http://localhost:3000: a stray fetch from a timer that outlives its
    // test (the runs store's poll) reached whatever dev server listens there and got HTML. Port 9
    // (discard) refuses at once, so such a fetch fails like a server that is down.
    environmentOptions: { happyDOM: { url: 'http://127.0.0.1:9' } },
    include: ['src/**/*.test.ts', 'test/**/*.test.ts'],
    restoreMocks: true,
  },
});
