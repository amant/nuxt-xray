import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import { A11Y_MODULE_FILE, A11Y_MODULE_GLOBAL } from './src/shared/accessibility-protocol';

/** Ships axe-core's MPL-2.0 license and third-party notices next to the bundle that redistributes it. */
const axeDir = resolve(__dirname, 'node_modules/axe-core');

/** axe-core's MPL header, which must appear in every file containing substantial portions of it. */
function axeHeader(): string {
  const m = /^\/\*![\s\S]*?\*\//.exec(readFileSync(resolve(axeDir, 'axe.js'), 'utf8'));
  if (!m) throw new Error('axe-core license header not found');
  return m[0];
}

function axeNotices(): Plugin {
  const dir = axeDir;
  const version = JSON.parse(readFileSync(resolve(dir, 'package.json'), 'utf8')).version as string;
  return {
    name: 'axe-core-notices',
    enforce: 'post',
    generateBundle(_options, bundle) {
      const header = axeHeader();
      for (const chunk of Object.values(bundle)) if (chunk.type === 'chunk') chunk.code = `${header}\n${chunk.code}`;
      this.emitFile({ type: 'asset', fileName: 'licenses/axe-core/LICENSE', source: readFileSync(resolve(dir, 'LICENSE')) });
      this.emitFile({
        type: 'asset',
        fileName: 'licenses/axe-core/LICENSE-3RD-PARTY.txt',
        source: readFileSync(resolve(dir, 'LICENSE-3RD-PARTY.txt')),
      });
      this.emitFile({
        type: 'asset',
        fileName: 'licenses/axe-core/NOTICE.txt',
        source:
          `${A11Y_MODULE_FILE} includes axe-core ${version} (unmodified), Copyright (c) Deque Systems, Inc., ` +
          `licensed under the Mozilla Public License 2.0 (see LICENSE).\n` +
          `Source code: https://github.com/dequelabs/axe-core/tree/v${version} and https://www.npmjs.com/package/axe-core/v/${version}\n`,
      });
    },
  };
}

/** MIT-licensed libraries bundled into the engine; their copyright notices ship with it. */
const MIT_DEPENDENCIES: Array<{ name: string; license: string }> = [
  { name: 'dom-accessibility-api', license: 'LICENSE.md' },
  { name: 'tabbable', license: 'LICENSE' },
];

function mitNotices(): Plugin {
  return {
    name: 'mit-notices',
    generateBundle() {
      for (const dep of MIT_DEPENDENCIES) {
        this.emitFile({
          type: 'asset',
          fileName: `licenses/${dep.name}/LICENSE`,
          source: readFileSync(resolve(__dirname, 'node_modules', dep.name, dep.license)),
        });
      }
    },
  };
}

/**
 * The lazily loaded accessibility engine. Evaluated by the bridge's module loader only after the user
 * starts an accessibility operation, so axe-core never enters `runtime.js` or the panel bundle.
 */
export default defineConfig({
  plugins: [axeNotices(), mitNotices()],
  build: {
    outDir: 'dist',
    emptyOutDir: false,
    target: 'es2020',
    // Unminified like the other page scripts.
    minify: false,
    copyPublicDir: false,
    rollupOptions: {
      input: resolve(__dirname, 'src/accessibility/index.ts'),
      // Keep the entry's default export: the loader reads it from the IIFE variable.
      preserveEntrySignatures: 'exports-only',
      output: {
        format: 'iife',
        name: A11Y_MODULE_GLOBAL,
        exports: 'default',
        entryFileNames: A11Y_MODULE_FILE,
        inlineDynamicImports: true,
      },
    },
  },
});
