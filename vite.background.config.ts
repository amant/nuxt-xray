import { defineConfig } from 'vite';
import { resolve } from 'node:path';

/** The MV3 service worker (bundled as one classic script). */
export default defineConfig({
  build: {
    outDir: 'dist',
    emptyOutDir: false,
    target: 'es2022',
    minify: false,
    copyPublicDir: false,
    rollupOptions: {
      input: resolve(__dirname, 'src/background/service-worker.ts'),
      output: { format: 'iife', entryFileNames: 'service-worker.js', inlineDynamicImports: true },
    },
  },
});
