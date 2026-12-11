// @vitest-environment node
/**
 * Real Chrome + production Nuxt fixture + the real page runtime and instrumentation script: the Hooks view's data source.
 * Skipped when Chrome or the built fixture / runtime are missing (see nuxt-leaks.test.ts for the build commands).
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium, type Browser } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Bridge } from '../../../src/bridge/client';
import { locateSource } from '../../../src/panel/sourceLocator';

const root = process.cwd();
const CHROME = process.env.CHROME_PATH ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const fixtureEntry = join(root, 'tests/fixtures/nuxt-leaks/.output/server/index.mjs');
const runtimePath = join(root, 'dist/runtime.js');
const instrumentPath = join(root, 'dist/instrument.js');
const ready = existsSync(CHROME) && existsSync(fixtureEntry) && existsSync(runtimePath) && existsSync(instrumentPath);

describe.skipIf(!ready)('Nuxt hooks (real Chrome)', () => {
  let browser: Browser;
  let server: { url: string; stop(): Promise<void> };
  const runtimeSrc = ready ? readFileSync(runtimePath, 'utf8') : '';
  const instrumentSrc = ready ? readFileSync(instrumentPath, 'utf8') : '';

  beforeAll(async () => {
    const { startNuxtFixture } = (await import(join(root, 'tests/fixtures/nuxt-leaks/serve.mjs'))) as { startNuxtFixture(o: { port: number }): Promise<typeof server> };
    server = await startNuxtFixture({ port: 0 });
    browser = await chromium.launch({ executablePath: CHROME, headless: true });
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
    await server?.stop();
  });

  async function open(instrument: boolean) {
    const page = await browser.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    if (instrument) await page.addInitScript(instrumentSrc);
    await page.goto(server.url + '/');
    await page.waitForFunction(() => !!(document.querySelector('#__nuxt') as any)?._vnode);
    const bridge = new Bridge({
      scope: { tabId: 1, frame: 'top' },
      loadRuntimeSource: async () => runtimeSrc,
      evalFn: async (expression) => {
        try {
          return { value: await page.evaluate(expression) };
        } catch (e) {
          return { error: String(e) };
        }
      },
    });
    return { page, bridge, errors };
  }

  it('attaches on demand, lists hooks with listeners and keeps the app working', async () => {
    const { page, bridge, errors } = await open(false);
    const first = await bridge.send('GET_NUXT_HOOKS', {});
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.data.capturedFromPageStart).toBe(false);
    expect(first.data.hooks.some((h) => h.listeners.length > 0)).toBe(true);

    await page.click('a[href="/routes/a"]').catch(() => undefined);
    await page.waitForTimeout(300);
    const again = await bridge.send('GET_NUXT_HOOKS', {});
    expect(again.ok && again.data.hooks.some((h) => h.name.startsWith('page:') && h.calls > 0)).toBe(true);
    expect(errors).toEqual([]);
    await page.close();
  }, 60_000);

  it('with page-start instrumentation also includes the startup hooks, and listeners link to the bundle', async () => {
    const { page, bridge, errors } = await open(true);
    const r = await bridge.send('GET_NUXT_HOOKS', {});
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.data.capturedFromPageStart).toBe(true);
    const names = new Map(r.data.hooks.map((h) => [h.name, h]));
    for (const startup of ['app:created', 'app:beforeMount', 'app:mounted']) expect(names.get(startup)?.calls, startup).toBeGreaterThan(0);

    const target = r.data.hooks.flatMap((h) => h.listeners).find((l) => l.calls > 0 && l.linkable && l.preview.length > 40);
    expect(target).toBeTruthy();
    const hints = await bridge.send('GET_HOOK_SOURCE_HINTS', { id: target!.id });
    expect(hints.ok).toBe(true);
    if (!hints.ok) return;

    // Use the page's real scripts like `inspectedWindow.getResources` would.
    const urls: string[] = await page.evaluate(() => performance.getEntriesByType('resource').map((e) => e.name).filter((n) => n.endsWith('.js')));
    const resources = urls.map((url) => ({
      url,
      getContent: (cb: (c: string) => void) => {
        fetch(url).then((x) => x.text()).then(cb);
      },
    }));
    const matches = await locateSource(resources as never, hints.data);
    expect(matches[0]?.kind).toBe('function');
    expect(errors).toEqual([]);
    await page.close();
  }, 60_000);
});
