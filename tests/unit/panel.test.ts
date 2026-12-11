import { createApp, defineComponent, h, nextTick, ref } from 'vue';
import { createHooks } from 'hookable';
import { afterEach, describe, expect, it } from 'vitest';
import { Bridge } from '../../src/bridge/client';
import { createRuntime } from '../../src/runtime/handler';
import { PAYLOAD_LIMITS, serialize } from '../../src/runtime/serialization/serialize';
import { RUNTIME_KEY } from '../../src/shared/protocol';
import App from '../../src/panel/App.vue';
import PayloadView from '../../src/panel/components/PayloadView.vue';
import { createStore } from '../../src/panel/store';
import { storeKey } from '../../src/panel/viewerContext';

const tick = async (ms = 20) => {
  await new Promise((r) => setTimeout(r, ms));
  await nextTick();
};

// Mounts the real panel UI against the real runtime, wiring the bridge the way DevTools does (string eval).
describe('panel UI smoke test', () => {
  let target: HTMLElement;
  let page: HTMLElement;
  let panelApp: ReturnType<typeof createApp> | undefined;
  afterEach(() => {
    panelApp?.unmount();
    panelApp = undefined;
    target?.remove();
    page?.remove();
    delete (window as any)[Symbol.for(RUNTIME_KEY)];
  });

  function mountPayload() {
    const data = {
      data: { products: [{ title: 'Washer', details: { category: 'Laundry' } }] },
      state: { locale: { code: 'en' } },
      token: 'hidden',
    };
    const payload = serialize(data, PAYLOAD_LIMITS);
    const store = createStore({
      bridge: new Bridge({ scope: { tabId: 1, frame: 'top' }, loadRuntimeSource: async () => '', evalFn: async () => ({ value: '' }) }),
      getOrigin: async () => 'https://shop.example',
      loadEnabledOrigin: async () => null,
      saveEnabledOrigin: async () => {},
      copy: async () => {},
      getResources: async () => [],
      openResource: async () => {},
    });
    store.payloadRoot.value = payload;
    store.state.payload = { source: 'live', strategy: 'test', notes: [], payload, keys: Object.keys(data) };
    panelApp = createApp(PayloadView).provide(storeKey, store);
    installTestDesignSystem(panelApp);
    target = document.createElement('div');
    document.body.appendChild(target);
    panelApp.mount(target);
    const button = (label: string) => [...target.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === label || b.getAttribute('aria-label') === label)!;
    const toggle = (label: string) => target.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!;
    return { store, button, toggle };
  }

  it('expands and collapses every loaded payload branch, including newly mounted children', async () => {
    const { button, toggle } = mountPayload();
    expect(toggle('Collapse data')).not.toBeNull();
    expect(toggle('Expand products')).not.toBeNull();
    expect(toggle('Collapse details')).toBeNull();

    button('Expand all').click();
    await tick();
    expect(toggle('Collapse products')).not.toBeNull();
    expect(toggle('Collapse 0')).not.toBeNull();
    expect(toggle('Collapse details')).not.toBeNull();
    expect(toggle('Collapse locale')).not.toBeNull();
    expect([...target.querySelectorAll('.value-toggle')].every((b) => b.getAttribute('aria-expanded') === 'true')).toBe(true);
    expect(target.textContent).not.toContain('hidden');
    expect(target.querySelector('[title="Reveal this redacted value"]')).not.toBeNull();

    toggle('Collapse products').click();
    await tick();
    button('Expand all').click();
    await tick();
    expect(toggle('Collapse details')).not.toBeNull();

    button('Collapse all').click();
    await tick();
    expect(target.querySelector('.children')).toBeNull();
    expect(toggle('Expand data')).not.toBeNull();
    expect(toggle('Expand state')).not.toBeNull();

    toggle('Expand data').click();
    await tick();
    expect(toggle('Expand products')).not.toBeNull();
    button('Collapse all').click();
    await tick();
    expect(target.querySelector('.children')).toBeNull();
  });

  it('supports payload bulk expansion while searching and disables controls without payload properties', async () => {
    const { store, button, toggle } = mountPayload();
    store.state.payloadSearch = 'Washer';
    await tick();
    expect(toggle('Collapse products')).not.toBeNull();
    button('Collapse all').click();
    await tick();
    expect(target.querySelector('.children')).toBeNull();
    button('Expand all').click();
    await tick();
    expect(toggle('Collapse products')).not.toBeNull();

    button('Collapse all').click();
    await tick();
    store.state.payloadSearch = 'Laundry';
    await tick();
    expect(toggle('Collapse details')).not.toBeNull();
    expect(target.querySelector('.children')?.textContent).toContain('"Laundry"');

    store.state.payload = null;
    store.payloadRoot.value = null;
    await tick();
    expect(button('Expand all').disabled).toBe(true);
    expect(button('Collapse all').disabled).toBe(true);
  });

  it('enables a site, lists components, shows props and applies an edit', async () => {
    const featured = ref(false);
    const Card = defineComponent({
      name: 'ProductCard',
      props: { featured: Boolean, title: String, threshold: Number, options: Object, subtitle: { type: String, default: null } },
      setup: (p) => () => h('article', { class: ['card', p.featured && 'on'] }, p.title),
    });
    page = document.createElement('div');
    document.body.appendChild(page);
    createApp({ setup: () => () => h('main', [h(Card, { featured: featured.value, title: 'Washer', threshold: 0.5, options: { theme: 'dark' } })]) }).mount(page);
    (window as any)[Symbol.for(RUNTIME_KEY)] = createRuntime();

    let enabledOrigin: string | null = null;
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
    const copied: string[] = [];
    const store = createStore({
      bridge,
      getOrigin: async () => 'https://shop.example',
      loadEnabledOrigin: async () => enabledOrigin,
      saveEnabledOrigin: async (o) => void (enabledOrigin = o),
      copy: async (text) => { copied.push(text); },
      getResources: async () => [],
      openResource: async () => {},
    });

    target = document.createElement('div');
    document.body.appendChild(target);
    const app = createApp(App).provide(storeKey, store);
    panelApp = app;
    installTestDesignSystem(app);
    app.mount(target);
    await store.init();
    await tick();

    // Disabled by default: nothing is read until the tab is switched on.
    expect(target.textContent).toContain('Nuxt-XRay is off for this tab');
    expect(store.state.enabled).toBe(false);
    expect(store.state.roots.length).toBe(0);

    (target.querySelector('.gate button') as HTMLButtonElement).click();
    await tick(50);
    expect(enabledOrigin).toBe('https://shop.example');
    expect(target.textContent).toContain('<ProductCard>');

    const card = store.state.roots.flatMap(function flat(n: any): any[] {
      return [n, ...(n.children ?? []).flatMap(flat)];
    }).find((n: any) => n.name === 'ProductCard');
    const treeItem = target.querySelector<HTMLElement>('[role="treeitem"][aria-label="ProductCard"]')!;
    treeItem.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true }));
    await tick(50);
    expect(target.textContent).toContain('featured');
    expect(store.state.selected).toBe(card.ref);
    // Values read as text; no editor is open until Edit is chosen.
    expect(target.querySelector('input[aria-label="Edit title"]')).toBeNull();

    const propRow = (key: string) => [...target.querySelectorAll<HTMLElement>('.prop')].find((row) => row.querySelector('.prop-head > .key')?.textContent === key)!;
    for (const key of ['title', 'featured', 'threshold']) {
      const row = propRow(key);
      expect(row.querySelector('.prop-head .vn')).not.toBeNull();
      expect(row.querySelectorAll('.val')).toHaveLength(1);
      expect(row.querySelectorAll('.vn')).toHaveLength(1);
    }
    expect(propRow('subtitle').querySelector('.val')?.textContent).toBe('null');
    const options = propRow('options');
    (options.querySelector('[aria-label="Expand value"]') as HTMLButtonElement).click();
    await tick();
    expect(options.querySelector('.children')?.textContent).toContain('"dark"');
    // Edit JSON is an icon in the hover actions, not a text button, and toggles the JSON editor.
    expect([...options.querySelectorAll('button')].some((b) => b.textContent?.trim() === 'edit JSON')).toBe(false);
    const jsonToggle = options.querySelector<HTMLButtonElement>('button[aria-label="Edit options as JSON"]')!;
    expect(jsonToggle.querySelector('.pi-pencil')).not.toBeNull();
    expect(options.querySelector('textarea')).toBeNull();
    jsonToggle.click();
    await tick();
    expect(options.querySelector('textarea')).not.toBeNull();
    expect(jsonToggle.getAttribute('aria-pressed')).toBe('true');
    jsonToggle.click();
    await tick();
    expect(options.querySelector('textarea')).toBeNull();

    const openEditor = async (row: HTMLElement, key: string) => {
      row.querySelector<HTMLButtonElement>(`button[aria-label="Edit ${key}"]`)!.click();
      await tick();
    };
    const title = propRow('title');
    await openEditor(title, 'title');
    const titleInput = title.querySelector<HTMLInputElement>('input[aria-label="Edit title"]')!;
    expect(titleInput.value).toBe('Washer');
    titleInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await tick();
    expect(title.querySelector('input[aria-label="Edit title"]')).toBeNull();
    await openEditor(title, 'title');
    const titleInput2 = title.querySelector<HTMLInputElement>('input[aria-label="Edit title"]')!;
    titleInput2.value = 'Dryer';
    titleInput2.dispatchEvent(new Event('input', { bubbles: true }));
    await tick();
    expect(title.textContent).toContain('Unapplied');
    (title.querySelector('[title="Copy value"]') as HTMLButtonElement).click();
    (title.querySelector('[title="Copy property path"]') as HTMLButtonElement).click();
    await tick();
    expect(copied).toEqual(['Washer', 'props.title']);
    titleInput2.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await tick(400);
    expect(page.querySelector('.card')?.textContent).toBe('Dryer');
    expect(title.textContent).not.toContain('Unapplied');
    expect(title.querySelector('.edit-state')).toBeNull();
    expect(title.textContent).not.toContain('no DOM change');
    const restore = title.querySelector<HTMLButtonElement>('.prop-restore');
    expect(restore?.getAttribute('aria-label')).toBe('Restore title');

    const threshold = propRow('threshold');
    await openEditor(threshold, 'threshold');
    const numberInput = threshold.querySelector<HTMLInputElement>('input[aria-label="Edit threshold"]')!;
    numberInput.value = '';
    numberInput.dispatchEvent(new Event('input', { bubbles: true }));
    numberInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await tick();
    expect(threshold.querySelector('[role="alert"]')?.textContent).toBe('Enter a finite number.');

    await openEditor(propRow('featured'), 'featured');
    (target.querySelector('input[aria-label="Edit featured"]') as HTMLInputElement).click();
    await tick(400);
    expect(page.querySelector('.card.on')).not.toBeNull();
    expect(propRow('featured').querySelector('.prop-restore')).not.toBeNull();
    expect(target.textContent).not.toMatch(/applied|retained/i);

    restore!.click();
    await tick(400);
    expect(page.querySelector('.card')?.textContent).toBe('Washer');
    expect(propRow('title').querySelector('.prop-restore')).toBeNull();

    const tab = (label: string) => [...target.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((t) => t.textContent === label)!;
    tab('Runtime info').click();
    await tick();
    expect(target.textContent).toContain('Runtime capabilities');

    tab('Nuxt').click();
    await tick(50);
    expect(target.textContent).toMatch(/payload/i);
    store.setVisible(false);
    store.setVisible(true);

    // Turning it off removes the runtime and reverts the edit made through the inspector.
    (target.querySelector('[aria-label="Enable inspector for this tab"]') as HTMLInputElement).click();
    await tick();
    expect(enabledOrigin).toBeNull();
    expect((window as any)[Symbol.for(RUNTIME_KEY)]).toBeUndefined();
    expect(page.querySelector('.card.on')).toBeNull();
    expect(target.textContent).toContain('Nuxt-XRay is off for this tab');
  });

  it('stays enabled across reloads of the same origin but turns off on another origin', async () => {
    let enabledOrigin: string | null = 'https://shop.example';
    let origin = 'https://shop.example';
    const store = createStore({
      bridge: new Bridge({ scope: { tabId: 1, frame: 'top' }, loadRuntimeSource: async () => '', evalFn: async () => ({ value: '' }) }),
      getOrigin: async () => origin,
      loadEnabledOrigin: async () => enabledOrigin,
      saveEnabledOrigin: async (o) => void (enabledOrigin = o),
      copy: async () => {},
      getResources: async () => [],
      openResource: async () => {},
    });
    await store.init();
    expect(store.state.enabled).toBe(true);

    await store.onPageNavigated();
    expect(store.state.enabled).toBe(true);

    origin = 'https://other.example';
    await store.onPageNavigated();
    expect(store.state.enabled).toBe(false);
    expect(enabledOrigin).toBeNull();
    store.setVisible(false);
  });

  it('expands and collapses the whole component tree', async () => {
    const Leaf = defineComponent({ name: 'Leaf', setup: () => () => h('i', 'leaf') });
    const level = (name: string, child: any) =>
      defineComponent({ name, setup: () => () => h('div', [h(child)]) });
    const Root = level('L1', level('L2', level('L3', level('L4', Leaf))));
    page = document.createElement('div');
    document.body.appendChild(page);
    createApp(Root).mount(page);
    (window as any)[Symbol.for(RUNTIME_KEY)] = createRuntime();

    const store = createStore({
      bridge: new Bridge({
        scope: { tabId: 1, frame: 'top' },
        loadRuntimeSource: async () => '',
        evalFn: async (expression) => ({ value: new Function(`return ${expression}`)() }),
      }),
      getOrigin: async () => 'https://shop.example',
      loadEnabledOrigin: async () => 'https://shop.example',
      saveEnabledOrigin: async () => {},
      copy: async () => {},
      getResources: async () => [],
      openResource: async () => {},
    });
    await store.init();
    panelApp = createApp(App).provide(storeKey, store);
    installTestDesignSystem(panelApp);
    target = document.createElement('div');
    document.body.appendChild(target);
    panelApp.mount(target);
    await tick();
    const button = (label: string) => [...target.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === label || b.getAttribute('aria-label') === label)!;
    const item = (name: string) => target.querySelector<HTMLElement>(`[role="treeitem"][aria-label="${name}"]`)!;

    const visible = (nodes: any[]): string[] =>
      nodes.flatMap((n) => [n.name, ...(n.children && !store.state.collapsed.has(n.ref) ? visible(n.children) : [])]);
    expect(visible(store.state.roots)).not.toContain('Leaf'); // lazy by default

    item('L3').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', code: 'ArrowRight', bubbles: true }));
    await tick();
    expect(item('L4')).not.toBeNull();
    button('Expand all').click();
    await tick();
    expect(visible(store.state.roots)).toEqual(expect.arrayContaining(['L1', 'L2', 'L3', 'L4', 'Leaf']));
    expect(item('Leaf')).not.toBeNull();

    button('Collapse all').click();
    await tick();
    expect(item('L1').getAttribute('aria-expanded')).toBe('false');
    expect(item('Leaf')).toBeNull();

    item('L1').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', code: 'ArrowRight', bubbles: true }));
    await tick();
    expect(item('L2')).not.toBeNull();
    button('Expand all').click();
    await tick();
    expect(item('Leaf')).not.toBeNull();
    store.setVisible(false);
  });

  it('Reveal Source searches loaded resources and opens the best match in Sources', async () => {
    const Card = defineComponent({
      name: 'SourceCard',
      __scopeId: 'data-v-abc12345',
      setup: () => () => h('article', { 'data-v-abc12345': '' }, 'x'),
    } as any);
    page = document.createElement('div');
    document.body.appendChild(page);
    createApp({ setup: () => () => h('main', [h(Card)]) }).mount(page);
    (window as any)[Symbol.for(RUNTIME_KEY)] = createRuntime();

    const opened: Array<[string, number, number]> = [];
    const setupText = String((Card as any).setup);
    const store = createStore({
      bridge: new Bridge({
        scope: { tabId: 1, frame: 'top' },
        loadRuntimeSource: async () => '',
        evalFn: async (expression) => ({ value: new Function(`return ${expression}`)() }),
      }),
      getOrigin: async () => 'https://shop.example',
      loadEnabledOrigin: async () => 'https://shop.example',
      saveEnabledOrigin: async () => {},
      copy: async () => {},
      getResources: async () => [
        { url: 'https://shop.example/_nuxt/entry.js', getContent: (cb) => cb('var x=1;\nvar c={' + setupText + '};') },
        { url: 'https://shop.example/_nuxt/other.js', getContent: (cb) => cb('nothing') },
      ],
      openResource: async (url, line, col) => void opened.push([url, line, col]),
    });
    await store.init();
    const node = store.state.roots.flatMap(function f(n: any): any[] {
      return [n, ...(n.children ?? []).flatMap(f)];
    }).find((n: any) => n.name === 'SourceCard');
    await store.select(node.ref);
    await store.revealSource();

    expect(opened).toEqual([['https://shop.example/_nuxt/entry.js', 2, 8]]);
    expect(store.state.sourceReport?.matches[0]).toMatchObject({ kind: 'function', line: 2 });
    store.setVisible(false);
  });
  it('tree rows carry the highlight, Elements and Source actions; clicking one selects the row first', async () => {
    const Child = defineComponent({ name: 'ActionChild', setup: () => () => h('i', 'c') });
    page = document.createElement('div');
    document.body.appendChild(page);
    createApp({ setup: () => () => h('main', [h(Child)]) }).mount(page);
    (window as any)[Symbol.for(RUNTIME_KEY)] = createRuntime();

    const store = createStore({
      bridge: new Bridge({
        scope: { tabId: 1, frame: 'top' },
        loadRuntimeSource: async () => '',
        evalFn: async (expression) => ({ value: new Function(`return ${expression}`)() }),
      }),
      getOrigin: async () => 'https://shop.example',
      loadEnabledOrigin: async () => 'https://shop.example',
      saveEnabledOrigin: async () => {},
      copy: async () => {},
      getResources: async () => [],
      openResource: async () => {},
    });
    await store.init();
    panelApp = createApp(App).provide(storeKey, store);
    installTestDesignSystem(panelApp);
    target = document.createElement('div');
    document.body.appendChild(target);
    panelApp.mount(target);
    await tick();
    store.expandAll();
    await tick();

    const row = target.querySelector<HTMLElement>('.tn-label[data-ref]:has(.tn-name)')!;
    expect(row.querySelectorAll('.tn-actions button')).toHaveLength(3);
    expect(target.querySelector('.d-actions [aria-label="Reveal Source"]')).toBeNull();
    expect(target.querySelector('.d-actions [aria-label="Highlight & scroll"]')).toBeNull();

    const ref = row.dataset.ref!;
    expect(store.state.selected).not.toBe(ref);
    row.querySelector<HTMLButtonElement>('.tn-actions button[aria-label^="Reveal Source"]')!.click();
    await tick();
    await tick();
    expect(store.state.selected).toBe(ref);
    expect(store.state.sourceReport?.ref).toBe(ref);
    store.setVisible(false);
  });
  it('Hooks view lists hooks and listeners and opens a listener in Sources', async () => {
    function checkoutReadyProbe() {
      return 'hook-source-marker-checkout';
    }
    const hooks = createHooks();
    hooks.hook('app:mounted', checkoutReadyProbe);
    page = document.createElement('div');
    document.body.appendChild(page);
    const vueApp = createApp({ setup: () => () => h('main', 'x') });
    vueApp.config.globalProperties.$nuxt = { payload: { data: {} }, hooks };
    vueApp.mount(page);
    (window as any)[Symbol.for(RUNTIME_KEY)] = createRuntime();

    const opened: Array<[string, number, number]> = [];
    const store = createStore({
      bridge: new Bridge({
        scope: { tabId: 1, frame: 'top' },
        loadRuntimeSource: async () => '',
        evalFn: async (expression) => ({ value: new Function(`return ${expression}`)() }),
      }),
      getOrigin: async () => 'https://shop.example',
      loadEnabledOrigin: async () => 'https://shop.example',
      saveEnabledOrigin: async () => {},
      copy: async () => {},
      getResources: async () => [{ url: 'https://shop.example/_nuxt/entry.js', getContent: (cb) => cb('var a=1;\n' + String(checkoutReadyProbe)) }],
      openResource: async (url, line, col) => void opened.push([url, line, col]),
    });
    await store.init();

    panelApp = createApp(PayloadView).provide(storeKey, store);
    installTestDesignSystem(panelApp);
    target = document.createElement('div');
    document.body.appendChild(target);
    panelApp.mount(target);

    [...target.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === 'Hooks')!.click();
    await tick(50);
    await hooks.callHook('app:mounted'); // monitoring started when the view opened
    [...target.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.getAttribute('aria-label') === 'Refresh hooks')!.click();
    await tick(50);
    expect(target.textContent).toContain('app:mounted');
    expect(target.textContent).toContain('1 hook · 1 listener · 1 call');
    expect(target.textContent).toContain('Counting began when this view was first opened');

    target.querySelector<HTMLButtonElement>('.hooks-table button[aria-expanded]')!.click();
    await tick();
    expect(target.textContent).toContain('checkoutReadyProbe');

    target.querySelector<HTMLButtonElement>('button[aria-label="Open source of checkoutReadyProbe in app:mounted"]')!.click();
    await tick(100);
    expect(opened).toEqual([['https://shop.example/_nuxt/entry.js', 2, 1]]);
    store.setVisible(false);
  });
  it('Plugins view lists Nuxt plugins and opens them by debugger location or by function text', async () => {
    page = document.createElement('div');
    document.body.appendChild(page);
    createApp({ setup: () => () => h('main', 'x') }).mount(page);
    (window as any)[Symbol.for(RUNTIME_KEY)] = createRuntime();

    const plugin = (id: number, name: string, location: any, text: string | null) => ({ id, name, parallel: id === 0, dependsOn: id === 0 ? ['pinia'] : [], env: null, registersHooks: false, location, text, textComplete: true });
    let attached = false;
    const opened: Array<[string, number, number]> = [];
    const store = createStore({
      bridge: new Bridge({
        scope: { tabId: 1, frame: 'top' },
        loadRuntimeSource: async () => '',
        evalFn: async (expression) => ({ value: new Function(`return ${expression}`)() }),
      }),
      getOrigin: async () => 'https://shop.example',
      loadEnabledOrigin: async () => 'https://shop.example',
      saveEnabledOrigin: async () => {},
      copy: async () => {},
      getResources: async () => [{ url: 'https://shop.example/_nuxt/entry.js', getContent: (cb) => cb('var a=1;\nfunction trackingPluginSetup(){return "plugin-source-marker"}') }],
      openResource: async (url, line, col) => void opened.push([url, line, col]),
      sw: {
        call: (async () => {
          if (!attached) throw Object.assign(new Error('not attached'), { code: 'NOT_ATTACHED' });
          return {
            truncated: false,
            plugins: [
              plugin(0, 'router', { url: 'https://shop.example/_nuxt/router.js', line: 3, column: 9 }, null),
              plugin(1, 'tracking', null, 'function trackingPluginSetup(){return "plugin-source-marker"}'),
            ],
          };
        }) as never,
      },
    });
    await store.init();

    panelApp = createApp(PayloadView).provide(storeKey, store);
    installTestDesignSystem(panelApp);
    target = document.createElement('div');
    document.body.appendChild(target);
    panelApp.mount(target);

    [...target.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === 'Plugins')!.click();
    await tick(50);
    expect(store.state.pluginsNeedDebugger).toBe(true);

    attached = true;
    await store.loadPlugins();
    await tick(50);
    expect(target.textContent).toContain('2 plugins');
    expect(target.textContent).toContain('pinia');

    target.querySelector<HTMLButtonElement>('button[aria-label="Open source of plugin router"]')!.click();
    await tick(50);
    expect(opened).toEqual([['https://shop.example/_nuxt/router.js', 3, 9]]);

    target.querySelector<HTMLButtonElement>('button[aria-label="Open source of plugin tracking"]')!.click();
    await tick(100);
    expect(opened[1]).toEqual(['https://shop.example/_nuxt/entry.js', 2, 1]);
    store.setVisible(false);
  });
});
import { installTestDesignSystem } from './panelSetup';
