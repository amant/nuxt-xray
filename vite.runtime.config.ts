import { defineConfig } from 'vite';
import { resolve } from 'node:path';

/** Builds the page-context runtime as a single self-contained script (no globals, no imports). */
export default defineConfig({
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'es2020',
    minify: false,
    copyPublicDir: false,
    rollupOptions: {
      input: resolve(__dirname, 'src/runtime/index.ts'),
      output: { format: 'iife', entryFileNames: 'runtime.js', inlineDynamicImports: true },
    },
  },
});
