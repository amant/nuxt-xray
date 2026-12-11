import { fileURLToPath } from 'node:url';
import vue from '@vitejs/plugin-vue';
import { defineConfig } from 'vite';

const root = fileURLToPath(new URL('.', import.meta.url));

// A plain production build: minified, no devtools flags, so Vue does not expose __vue_app__ or __vueParentComponent.
export default defineConfig({
  root,
  base: './',
  plugins: [vue()],
  define: { __VUE_PROD_DEVTOOLS__: 'false' },
  build: { outDir: 'dist', emptyOutDir: true, minify: 'esbuild' },
});
