import { createApp, defineComponent, h, nextTick } from 'vue';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Bridge } from '../../../src/bridge/client';
import { createRuntime } from '../../../src/runtime/handler';
import { RUNTIME_KEY } from '../../../src/shared/protocol';
import App from '../../../src/panel/App.vue';
import { createDiagStore, type DiagView } from '../../../src/panel/diag/store';
import { createStore } from '../../../src/panel/store';
import { diagKey, storeKey } from '../../../src/panel/viewerContext';

const tick = async (ms = 20) => {
  await new Promise((r) => setTimeout(r, ms));
  await nextTick();
};

describe('performance diagnostics UI', () => {
  let target: HTMLElement;
  let page: HTMLElement;
  let panelApp: ReturnType<typeof createApp> | undefined;
  afterEach(() => {
    panelApp?.unmount();
    target?.remove();
    page?.remove();
    delete (window as any)[Symbol.for(RUNTIME_KEY)];
  });

  it('renders every view against the real runtime without errors', async () => {
    page = document.createElement('div');
    document.body.appendChild(page);
    const Item = defineComponent({ name: 'CartItem', setup: () => () => h('li', 'x') });
    createApp({ setup: () => () => h('ul', [h(Item), h(Item)]) }).mount(page);
    (window as any)[Symbol.for(RUNTIME_KEY)] = createRuntime();

    const bridge = new Bridge({
      scope: { tabId: 1, frame: 'top' },
      loadRuntimeSource: async () => '',
      evalFn: async (expression) => {
        try {
          return { value: new Function(`return ${expression}`)() };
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
    const diag = createDiagStore({
      bridge,
      sw: null,
      heap: null,
      network: null,
      getOrigin: async () => 'https://shop.example',
      getUrl: async () => 'https://shop.example/',
      loadConfig: async () => null,
      saveConfig: async () => {},
      requestPermissions: async () => false,
      download,
      sleep: async () => {},
    });

    const errors: unknown[] = [];
    target = document.createElement('div');
    document.body.appendChild(target);
    const app = createApp(App).provide(storeKey, store).provide(diagKey, diag);
    panelApp = app;
    installTestDesignSystem(app);
    app.config.errorHandler = (e) => void errors.push(e);
    app.mount(target);
    await store.init();
    await store.enable();
    await tick(50);

    store.setTab('performance');
    await tick();
    expect(target.textContent).toContain('Deep inspection');
    expect(target.textContent).toContain('Monitoring is stopped');

    await diag.start();
    await diag.tickOnce();
    await diag.refreshInventory(true);
    await diag.startBaseline(false);
    await tick(30);

    const views: DiagView[] = ['overview', 'components', 'memory', 'cpu', 'network', 'resources', 'storage', 'timeline', 'reports'];
    for (const v of views) {
      diag.setView(v);
      await tick(30);
      expect(target.querySelector('.diag-body')?.textContent?.length ?? 0).toBeGreaterThan(10);
    }
    diag.setView('components');
    await tick();
    expect(target.textContent).toContain('CartItem');
    expect(target.textContent).toContain('Size is an estimate');
    expect(target.textContent).toContain('Estimated');

    diag.setView('reports');
    await tick();
    (target.querySelector('.diag-body button.primary') as HTMLButtonElement).click();
    expect(download).toHaveBeenCalledOnce();
    expect(download.mock.calls[0]![0]).toMatch(/\.json$/);

    await diag.stop();
    expect(errors).toEqual([]);
  });
});
import { installTestDesignSystem } from '../panelSetup';
