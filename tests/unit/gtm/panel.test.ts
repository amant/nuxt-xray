import { createApp, nextTick } from 'vue';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Bridge } from '../../../src/bridge/client';
import { buildCsv, buildJson, maskIdentifier } from '../../../src/panel/gtm/report';
import type { GtmHarEntry } from '../../../src/panel/gtm/requests';
import { createGtmStore, parseLayerNames } from '../../../src/panel/gtm/store';
import { gtmKey } from '../../../src/panel/viewerContext';
import GtmPanel from '../../../src/panel/views/GtmPanel.vue';
import { createRuntime } from '../../../src/runtime/handler';
import { RUNTIME_KEY } from '../../../src/shared/protocol';
import { installTestDesignSystem } from '../panelSetup';

const w = window as unknown as Record<string | symbol, any>;
const tick = async (ms = 10) => {
  await new Promise((r) => setTimeout(r, ms));
  await nextTick();
};

function setup(over: { loadSettings?: () => Promise<any> } = {}) {
  w[Symbol.for(RUNTIME_KEY)] = createRuntime();
  const bridge = new Bridge({
    scope: { tabId: 1, frame: 'top' },
    loadRuntimeSource: async () => '',
    loadModuleSource: async () => '',
    evalFn: async (expression) => {
      try {
        return { value: (0, eval)(expression) };
      } catch (e) {
        return { error: String(e) };
      }
    },
  });
  let onRequest: (e: GtmHarEntry) => void = () => {};
  const download = vi.fn();
  const openResource = vi.fn(async () => {});
  const store = createGtmStore({
    bridge,
    network: { onRequestFinished: (cb) => ((onRequest = cb), () => {}), getHAR: async () => [] },
    copy: async () => {},
    download,
    openResource,
    getUrl: async () => 'https://shop.example/cart?token=abc',
    pollMs: 5,
    idlePollMs: 5,
    toolVersion: 'test',
    ...over,
  });
  const har = (url: string, at = Date.now()): GtmHarEntry => ({
    startedDateTime: new Date(at).toISOString(),
    time: 5,
    request: { method: 'GET', url },
    response: { status: 200 },
  });
  return { store, download, openResource, request: (url: string, at?: number) => onRequest(har(url, at)) };
}

let app: ReturnType<typeof createApp> | undefined;
let host: HTMLElement | undefined;
let current: ReturnType<typeof createGtmStore> | undefined;
afterEach(() => {
  current?.dispose();
  app?.unmount();
  host?.remove();
  app = host = current = undefined;
  w[Symbol.for(RUNTIME_KEY)]?.dispose?.();
  delete w[Symbol.for(RUNTIME_KEY)];
  delete w.dataLayer;
});

describe('GTM store with the real page runtime', () => {
  it('captures history and live pushes, links requests and supports pause, clear and preserve-log', async () => {
    w.dataLayer = [{ event: 'gtm.js', 'gtm.start': Date.now() }, { event: 'page_data', page: 'cart' }];
    const { store, request } = setup();
    current = store;
    await store.setEnabled(true);
    expect(store.state.started).toBe(true);
    expect(store.rows.value.map((r) => r.name)).toEqual(['gtm.js', 'page_data']);
    expect(store.rows.value[1]!.history).toBe(true);

    w.dataLayer.push({ event: 'add_to_cart', value: 5 });
    request('https://www.google-analytics.com/g/collect?v=2&tid=G-X&en=add_to_cart&cid=111.222');
    await store.pump();
    const rows = store.rows.value;
    expect(rows.map((r) => r.name)).toContain('add_to_cart');
    const req = rows.find((r) => r.type === 'request')!;
    expect(req.link?.confidence).toBe('name-match');
    expect(rows.find((r) => r.type === 'event' && r.name === 'add_to_cart')!.linked).toBe(1);

    store.pause();
    w.dataLayer.push({ event: 'while_paused' });
    await store.pump();
    expect(store.rows.value.some((r) => r.name === 'while_paused')).toBe(false);
    expect(store.state.pending).toBe(1);
    store.resume();
    expect(store.rows.value.some((r) => r.name === 'while_paused')).toBe(true);

    store.setPreserveLog(true);
    await store.onPageNavigated();
    expect(store.state.epoch).toBe(1);
    expect(store.rows.value.some((r) => r.type === 'navigation')).toBe(true);
    expect(store.rows.value.some((r) => r.name === 'add_to_cart')).toBe(true);

    await store.clear();
    expect(store.rows.value).toEqual([]);
    store.setPreserveLog(false);
    await store.onPageNavigated();
    expect(store.counts.value.total).toBe(0);
  });

  it('filters by search, type, vendor and gtm.* events', async () => {
    w.dataLayer = [];
    const { store, request } = setup();
    current = store;
    await store.setEnabled(true);
    w.dataLayer.push({ event: 'gtm.dom' }, { event: 'view_item', item: 'sneaker' }, ['consent', 'update', { ad_storage: 'granted' }]);
    request('https://www.facebook.com/tr/?id=1&ev=ViewContent');
    await store.pump();

    store.state.search = 'sneaker';
    expect(store.rows.value.map((r) => r.name)).toEqual(['view_item']);
    store.state.search = '';
    store.state.hideInternal = true;
    expect(store.rows.value.some((r) => r.name === 'gtm.dom')).toBe(false);
    store.state.vendor = 'meta';
    expect(store.rows.value.map((r) => r.type)).toEqual(['request']);
    store.state.vendor = 'all';
    store.state.hiddenTypes = ['request'];
    expect(store.rows.value.some((r) => r.type === 'request')).toBe(false);
    expect(store.consent.value.state).toMatchObject({ ad_storage: 'granted' });
  });

  it('stops touching the page when disabled and restores dataLayer.push', async () => {
    w.dataLayer = [];
    const original = w.dataLayer.push;
    const { store } = setup();
    current = store;
    await store.setEnabled(true);
    expect(w.dataLayer.push).not.toBe(original);
    w[Symbol.for(RUNTIME_KEY)].dispose();
    await store.setEnabled(false);
    expect(w.dataLayer.push).toBe(original);
    expect(store.state.started).toBe(false);
  });
});

describe('GTM export', () => {
  it('masks identifiers and strips query strings', async () => {
    w.dataLayer = [];
    const { store, request } = setup();
    current = store;
    await store.setEnabled(true);
    w.dataLayer.push({ event: 'login', email: 'jane@example.com', user_id: 'u-1', plan: 'pro' });
    request('https://www.google-analytics.com/g/collect?v=2&tid=G-X&en=login&cid=111.222&ep.plan=pro');
    await store.pump();

    const json = JSON.parse(buildJson({ pageUrl: 'https://shop.example/cart?token=abc', rows: store.rows.value, containers: [], consent: store.consent.value, dropped: 0 }));
    const text = JSON.stringify(json);
    expect(json.page).toBe('https://shop.example/cart');
    expect(text).not.toContain('jane@example.com');
    expect(text).not.toContain('111.222');
    expect(text).not.toContain('u-1');
    expect(text).toContain('"plan":"pro"');

    store.exportJson();
    store.exportCsv();
  });

  it('neutralises spreadsheet formulas in CSV', async () => {
    w.dataLayer = [];
    const { store } = setup();
    current = store;
    await store.setEnabled(true);
    w.dataLayer.push({ event: '=HYPERLINK("http://evil")' });
    await store.pump();
    const csv = buildCsv(store.rows.value);
    expect(csv).toContain(`"'=HYPERLINK(""http://evil"")"`);
  });

  it('maskIdentifier masks by name or e-mail shape only', () => {
    expect(maskIdentifier('cid', '1.2')).toBe('MASKED');
    expect(maskIdentifier('note', 'a@b.co')).toBe('MASKED');
    expect(maskIdentifier('coupon', 'SAVE10')).toBe('SAVE10');
  });
});

describe('layer names', () => {
  it('accepts identifiers, de-duplicates, skips dataLayer and reports invalid names', () => {
    expect(parseLayerNames('myLayer, dataLayer, myLayer; bad-name 1x')).toEqual({ layers: ['myLayer'], invalid: ['bad-name', '1x'] });
    expect(parseLayerNames('a b c d e').layers).toHaveLength(4);
  });
});

describe('GTM panel UI', () => {
  it('renders rows, selects one and shows its payload, source and requests', async () => {
    w.dataLayer = [];
    const { store, request } = setup();
    current = store;
    host = document.createElement('div');
    document.body.appendChild(host);
    const errors: unknown[] = [];
    app = createApp(GtmPanel).provide(gtmKey, store);
    installTestDesignSystem(app);
    app.config.errorHandler = (e) => void errors.push(e);
    app.mount(host);

    await store.setEnabled(true);
    w.dataLayer.push({ event: 'purchase', transaction_id: 'T-1', items: [{ sku: 'A' }] });
    request('https://www.google-analytics.com/g/collect?v=2&tid=G-X&en=purchase');
    await store.pump();
    await tick();

    expect(host.textContent).toContain('purchase');
    expect(host.textContent).toContain('Google Analytics 4');
    const row = host.querySelector<HTMLElement>('tr[data-row^="e:"].gtm-event');
    expect(row).toBeTruthy();
    row!.click();
    await tick();
    expect(host.textContent).toContain('transaction_id');
    expect(host.textContent).toContain('T-1');

    const tabs = [...host.querySelectorAll<HTMLElement>('[role="tab"]')];
    tabs.find((t) => t.textContent?.includes('Requests'))!.click();
    await tick();
    expect(host.textContent).toContain('name match');

    for (const label of ['Containers & tags', 'Consent', 'Timeline']) {
      [...host.querySelectorAll<HTMLElement>('[role="tab"]')].find((t) => t.textContent?.trim() === label)!.click();
      await tick();
    }
    expect(errors).toEqual([]);
  });
});
