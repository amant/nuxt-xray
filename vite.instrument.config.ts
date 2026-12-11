import { defineConfig } from 'vite';
import { resolve } from 'node:path';

/** The optional instrumentation script, injected via `Page.addScriptToEvaluateOnNewDocument` by the service worker. */
export default defineConfig({
  build: {
    outDir: 'dist',
    emptyOutDir: false,
    target: 'es2020',
    minify: false,
    copyPublicDir: false,
    rollupOptions: {
      input: resolve(__dirname, 'src/instrument/index.ts'),
      output: { format: 'iife', entryFileNames: 'instrument.js', inlineDynamicImports: true },
    },
  },
});
