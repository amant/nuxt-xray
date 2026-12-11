// @vitest-environment node
/**
 * End-to-end: real Chrome + production Nuxt fixture + the real page runtime + the real panel diagnostics store.
 * Only chrome.debugger / chrome.devtools are replaced by equivalent CDP calls (see `cdpSw`).
 *
 * Skipped when Chrome or the built fixture / runtime are missing:
 *   pnpm build && pnpm --dir tests/fixtures/nuxt-leaks install --ignore-workspace && pnpm --dir tests/fixtures/nuxt-leaks build
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium, type Browser, type CDPSession, type Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Bridge } from '../../../src/bridge/client';
import { createDiagStore, type DiagEnv } from '../../../src/panel/diag/store';
import { exportReport } from '../../../src/panel/diag/report';
import type { SwCommandMap } from '../../../src/shared/sw-protocol';

const root = process.cwd();
const CHROME = process.env.CHROME_PATH ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const fixtureEntry = join(root, 'tests/fixtures/nuxt-leaks/.output/server/index.mjs');
const runtimePath = join(root, 'dist/runtime.js');
const ready = existsSync(CHROME) && existsSync(fixtureEntry) && existsSync(runtimePath);

type FixtureServer = { url: string; stop(): Promise<void> };

async function cdpSw(cdp: CDPSession): Promise<NonNullable<DiagEnv['sw']>> {
  await cdp.send('Performance.enable');
  await cdp.send('HeapProfiler.enable');
  return {
    async call<C extends keyof SwCommandMap>(cmd: C): Promise<SwCommandMap[C]['res']> {
      switch (cmd) {
        case 'status':
          return { attached: true, instrumented: false } as never;
        case 'attach':
          return { attached: true } as never;
        case 'gc':
          await cdp.send('HeapProfiler.collectGarbage');
          await cdp.send('HeapProfiler.collectGarbage');
          return { done: true } as never;
        case 'metrics': {
          const [heap, perf] = await Promise.all([cdp.send('Runtime.getHeapUsage'), cdp.send('Performance.getMetrics')]);
          const m = new Map(perf.metrics.map((x) => [x.name, x.value]));
          return {
            heapUsed: heap.usedSize,
            heapTotal: heap.totalSize,
            taskDuration: m.get('TaskDuration') ?? null,
            scriptDuration: m.get('ScriptDuration') ?? null,
            layoutDuration: m.get('LayoutDuration') ?? null,
            recalcStyleDuration: m.get('RecalcStyleDuration') ?? null,
            nodes: m.get('Nodes') ?? null,
            documents: m.get('Documents') ?? null,
            jsEventListeners: m.get('JSEventListeners') ?? null,
            timestamp: m.get('Timestamp') ?? null,
          } as never;
        }
        default:
          throw new Error(`unsupported in e2e: ${cmd}`);
      }
    },
    snapshot: async () => ({ bytes: 0, chunks: 0 }),
    onEvent: () => () => undefined,
  };
}

describe.skipIf(!ready)('Nuxt leak fixture (real Chrome)', () => {
  let browser: Browser;
  let server: FixtureServer;
  const runtimeSrc = ready ? readFileSync(runtimePath, 'utf8') : '';
  const instrumentSrc = ready ? readFileSync(join(root, 'dist/instrument.js'), 'utf8') : '';

  beforeAll(async () => {
    const { startNuxtFixture } = (await import(join(root, 'tests/fixtures/nuxt-leaks/serve.mjs'))) as { startNuxtFixture(o: { port: number }): Promise<FixtureServer> };
    server = await startNuxtFixture({ port: 0 });
    browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--js-flags=--expose-gc'] });
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
    await server?.stop();
  });

  async function open(path: string, instrument = false) {
    const page = await browser.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    if (instrument) await page.addInitScript(instrumentSrc);
    await page.goto(server.url + path);
    await page.waitForSelector(path.startsWith('/routes') ? 'a[href="/routes/b"]' : '[data-testid="cycle-healthy"]');
    await page.waitForFunction(() => !!(document.querySelector('#__nuxt') as any)?._vnode);
    const cdp = await page.context().newCDPSession(page);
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
    const d = createDiagStore({
      bridge,
      sw: await cdpSw(cdp),
      heap: null,
      network: null,
      getOrigin: async () => new URL(server.url).origin,
      getUrl: async () => page.url(),
      loadConfig: async () => null,
      saveConfig: async () => {},
      requestPermissions: async () => false,
      download: () => {},
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    });
    await d.init();
    await d.enableDeep();
    return { page, d, errors };
  }

  async function investigate(page: Page, d: ReturnType<typeof createDiagStore>, id: string, cycles: number) {
    await d.startBaseline(true);
    for (let i = 0; i < cycles; i++) {
      await page.click(`[data-testid="cycle-${id}"]`);
      await page.waitForTimeout(80);
      await d.markCycle(true);
    }
    const result = d.state.result!;
    // Findings concerning the scenario's own component (page-level findings may also exist).
    return { result, finding: (name: string) => result.findings.find((f) => f.subject === name) };
  }

  /*
   * Where evidence lives differs per scenario. A closure that keeps only state (not the component instance) retains memory
   * but not the instance, so without instrumentation the honest result is a page-level heap finding, not a component one.
   */
  type Verdict = 'high' | 'medium+' | 'not-high';
  const expectations: Array<{ id: string; subject: RegExp; verdict: Verdict; instrument?: boolean }> = [
    { id: 'healthy', subject: /HealthyWidget/, verdict: 'not-high' },
    { id: 'bounded-cache', subject: /BoundedCache/, verdict: 'not-high' },
    { id: 'large-state', subject: /LargeStateWidget/, verdict: 'not-high' },
    { id: 'listener-leak', subject: /^Page \(/, verdict: 'medium+' },
    { id: 'timer-leak', subject: /^Page \(/, verdict: 'medium+' },
    { id: 'listener-leak', subject: /resize|keydown|addEventListener/i, verdict: 'high', instrument: true },
    { id: 'timer-leak', subject: /setInterval|timer/i, verdict: 'high', instrument: true },
    { id: 'repeated-creation', subject: /RepeatedCreation/, verdict: 'high' },
    { id: 'detached-dom', subject: /^Page \(/, verdict: 'medium+' },
  ];

  for (const route of ['/leaks', '/spa/leaks']) {
    for (const x of expectations) {
      it(`${route}: ${x.id}${x.instrument ? ' (instrumented)' : ''} is rated ${x.verdict}`, async () => {
        const { page, d, errors } = await open(route, !!x.instrument);
        try {
          expect((await page.evaluate(() => !!(window as any).__VUE_DEVTOOLS_GLOBAL_HOOK__))).toBe(false);
          await d.start();
          expect(d.state.capabilities?.vue.detected).toBe(true);
          const { result } = await investigate(page, d, x.id, 4);
          const matching = result.findings.filter((o) => x.subject.test(o.subject));
          const top = matching.reduce<string>((acc, o) => (['unknown', 'low', 'medium', 'high'].indexOf(o.risk) > ['unknown', 'low', 'medium', 'high'].indexOf(acc) ? o.risk : acc), 'unknown');
          const detail = JSON.stringify({ overall: result.overall, findings: result.findings.map((o) => `${o.scope}:${o.subject}:${o.risk}`) });
          if (x.verdict === 'high') expect(top, detail).toBe('high');
          else if (x.verdict === 'medium+') expect(['medium', 'high'], detail).toContain(top);
          else {
            expect(top, detail).not.toBe('high');
            expect(result.overall, detail).not.toBe('high');
          }
          if (process.env.SAMPLE_REPORT && x.instrument && x.id === 'listener-leak' && route === '/leaks') {
            for (const f of ['html', 'json'] as const) writeFileSync(join(root, 'docs', `sample-report.${f}`), exportReport(d, f).content);
          }
          await d.stop();
          expect(errors).toEqual([]);
        } finally {
          await page.close();
        }
      }, 90_000);
    }
  }

  it('does not rate anything from a single observation or from heap growth alone', async () => {
    const { page, d } = await open('/leaks');
    try {
      await d.start();
      await d.startBaseline(true);
      expect(d.state.result?.overall).toBe('unknown');
      await page.click('[data-testid="cycle-listener-leak"]');
      await d.markCycle(true);
      expect(d.state.result?.findings.some((f) => f.risk === 'high')).toBe(false);
      await d.stop();
    } finally {
      await page.close();
    }
  }, 60_000);

  it('reports retained memory across client-side route navigation without over-claiming', async () => {
    const { page, d } = await open('/routes/a');
    try {
      await d.start();
      await d.startBaseline(true);
      const links = ['/routes/b', '/routes/c', '/routes/a', '/routes/b'];
      for (const l of links) {
        await page.click(`a[href="${l}"]`);
        await page.waitForTimeout(120);
        await d.markCycle(true);
      }
      const r = d.state.result!;
      // Route chunks load lazily, so the heap is noisy here; the engine must stay conservative rather than guess.
      expect(r.findings.some((f) => f.risk === 'high'), JSON.stringify(r.findings.map((o) => `${o.subject}:${o.risk}`))).toBe(false);
      const seen = d.state.investigation.observations.filter((o) => o.components.ListenerLeak).length;
      expect(seen).toBeGreaterThanOrEqual(4);
      await d.stop();
    } finally {
      await page.close();
    }
  }, 60_000);
});
