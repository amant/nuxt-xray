/** Accessibility tab rendered in the real panel against the real page runtime and the built engine bundle. */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp, nextTick } from 'vue';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { Bridge } from '../../../src/bridge/client';
import App from '../../../src/panel/App.vue';
import { createMemoryRepository } from '../../../src/panel/accessibility/repository';
import { A11Y_VIEWS, createA11yStore } from '../../../src/panel/accessibility/store';
import { createStore } from '../../../src/panel/store';
import { a11yKey, storeKey } from '../../../src/panel/viewerContext';
import { createRuntime } from '../../../src/runtime/handler';
import { RUNTIME_KEY } from '../../../src/shared/protocol';
import { installTestDesignSystem } from '../panelSetup';

let bundle = '';
let outDir = '';

beforeAll(() => {
  const getComputedStyle = window.getComputedStyle.bind(window);
  vi.spyOn(window, 'getComputedStyle').mockImplementation((el, pseudo) => (pseudo ? getComputedStyle(document.createElement('span')) : getComputedStyle(el)));
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  // tabbable treats elements without client rects as hidden.
  vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(() => [{ width: 10, height: 10 }] as unknown as DOMRectList);
  outDir = mkdtempSync(join(tmpdir(), 'xray-a11y-ui-'));
  execFileSync(join(process.cwd(), 'node_modules/.bin/vite'), ['build', '--config', 'vite.accessibility.config.ts', '--outDir', outDir, '--emptyOutDir', '--logLevel', 'error'], { stdio: 'pipe' });
  bundle = readFileSync(join(outDir, 'accessibility.js'), 'utf8');
}, 120_000);

afterAll(() => {
  vi.restoreAllMocks();
  rmSync(outDir, { recursive: true, force: true });
});

const tick = async (ms = 20) => {
  await new Promise((r) => setTimeout(r, ms));
  await nextTick();
};

describe('accessibility panel UI', () => {
  let target: HTMLElement;
  let page: HTMLElement;
  let app: ReturnType<typeof createApp> | undefined;
  afterEach(() => {
    app?.unmount();
    target?.remove();
    page?.remove();
    (window as any)[Symbol.for(RUNTIME_KEY)]?.dispose?.();
    delete (window as any)[Symbol.for(RUNTIME_KEY)];
    delete (window as any).__storefrontXrayA11y;
  });

  it('scans the page and renders every view without errors', async () => {
    page = document.createElement('div');
    page.innerHTML = `<main><h1>Shop</h1><h3>Deals</h3><img src="x.png"><label>Qty <input type="number"></label><input id="nolabel" type="text"><button tabindex="2">Buy</button><a href="/cart">Cart</a></main>`;
    document.body.appendChild(page);
    (window as any)[Symbol.for(RUNTIME_KEY)] = createRuntime();

    const bridge = new Bridge({
      scope: { tabId: 1, frame: 'top' },
      loadRuntimeSource: async () => '',
      loadModuleSource: async () => bundle,
      evalFn: async (expression) => {
        try {
          return { value: (0, eval)(expression) };
        } catch (e) {
          return { error: String(e) };
        }
      },
    });
    let enabled: string | null = null;
    const store = createStore({
      bridge,
      getOrigin: async () => 'https://shop.example',
      loadEnabledOrigin: async () => enabled,
      saveEnabledOrigin: async (o) => void (enabled = o),
      copy: async () => {},
      getResources: async () => [],
      openResource: async () => {},
    });
    const download = vi.fn();
    const a11y = createA11yStore({ bridge, copy: async () => {}, download, repository: createMemoryRepository(), toolVersion: 'test', pollMs: 10 });

    const errors: unknown[] = [];
    target = document.createElement('div');
    document.body.appendChild(target);
    app = createApp(App).provide(storeKey, store).provide(a11yKey, a11y);
    installTestDesignSystem(app);
    app.config.errorHandler = (e) => void errors.push(e);
    app.mount(target);
    await store.init();
    await store.enable();
    await tick(50);

    store.setTab('accessibility');
    await tick();
    expect(target.textContent).toContain('Scan page');
    expect(target.textContent).toContain('Nothing runs until you ask');

    await a11y.scan('page');
    await tick(30);
    expect(a11y.completed.value).toBe(true);
    expect(target.textContent).toContain('not a compliance assessment');
    expect(a11y.results.value.some((r) => r.id === 'image-alt' && r.outcome === 'violation')).toBe(true);

    await a11y.loadInventory('headings');
    await a11y.loadTabOrder();
    for (const v of A11Y_VIEWS) {
      await a11y.setView(v.id);
      await tick(30);
      expect(target.querySelector('.a11y-panel .diag-body')?.textContent?.length ?? 0, v.id).toBeGreaterThan(20);
    }

    await a11y.setView('issues');
    a11y.showIssues({ outcome: 'violation' });
    await tick();
    (target.querySelector('.a11y-rule') as HTMLButtonElement).click();
    await tick();
    expect(target.querySelector('.a11y-snippet')?.textContent).toMatch(/</);
    // Markup previews are text, never rendered elements.
    expect(target.querySelector('.a11y-rule-detail img')).toBeNull();

    await a11y.setView('structure');
    await tick();
    expect(target.textContent).toContain('Skipped heading level');
    await a11y.setView('keyboard');
    await tick();
    expect(target.textContent).toContain('positive tabindex');

    await a11y.setView('history');
    await tick();
    await a11y.history.save();
    await a11y.history.exportReport('html');
    expect(download).toHaveBeenCalledOnce();
    expect(download.mock.calls[0]![0]).toMatch(/\.html$/);
    await tick();
    expect(target.textContent).toContain('1 of 50 snapshots');

    await store.disable();
    await tick();
    expect(a11y.state.scan).toBeNull();
    expect(errors).toEqual([]);
    a11y.dispose();
  }, 60_000);
});
