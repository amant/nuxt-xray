import { afterEach, describe, expect, it, vi } from 'vitest';
import { createGtm, type Gtm } from '../../../src/runtime/gtm';
import { callSiteFromStack, classifyPush } from '../../../src/runtime/gtm/classify';
import { GtmBuffer } from '../../../src/runtime/gtm/buffer';
import type { GtmEvent } from '../../../src/shared/gtm-protocol';

const w = window as unknown as Record<string, any>;
let gtm: Gtm | null = null;

afterEach(() => {
  gtm?.dispose();
  gtm = null;
  delete w.dataLayer;
  delete w.myLayer;
  delete w.ga;
  delete w.GoogleAnalyticsObject;
  delete w.google_tag_manager;
  document.head.innerHTML = '';
  document.body.innerHTML = '';
  vi.useRealTimers();
});

const start = (layers?: string[]) => {
  gtm = createGtm();
  return gtm.handlers.GTM_START({ layers });
};
const read = (cursor = 0) => gtm!.handlers.GTM_READ({ cursor });
const plain = (e: GtmEvent) => JSON.parse(JSON.stringify(e.payload));

describe('classifyPush', () => {
  it('classifies events, data, gtag and consent pushes', () => {
    expect(classifyPush({ event: 'purchase' })).toMatchObject({ kind: 'event', name: 'purchase', internal: false });
    expect(classifyPush({ event: 'gtm.js', 'gtm.start': 1234 })).toMatchObject({ kind: 'event', internal: true, startedAt: 1234 });
    expect(classifyPush({ ecommerce: null, user: 1 })).toMatchObject({ kind: 'data', name: 'ecommerce, user' });
    const args = (function (..._a: unknown[]) {
      // eslint-disable-next-line prefer-rest-params
      return arguments;
    })('config', 'G-ABC123');
    expect(classifyPush(args)).toMatchObject({ kind: 'gtag', name: 'config G-ABC123', configId: 'G-ABC123' });
    const consent = classifyPush(['consent', 'update', { ad_storage: 'granted', analytics_storage: 'denied', other: 1 }]);
    expect(consent).toMatchObject({ kind: 'consent', name: 'consent update', consent: { command: 'update', settings: { ad_storage: 'granted', analytics_storage: 'denied' } } });
  });

  it('only reports a page call site, never the injected runtime', () => {
    const stack = [
      'Error',
      '    at Object.apply (eval at <anonymous> (https://shop.example/page.html:1:1), <anonymous>:55:20)',
      '    at track (https://shop.example/assets/app.js?v=2:10:15)',
    ].join('\n');
    expect(callSiteFromStack(stack)).toEqual({ url: 'https://shop.example/assets/app.js?v=2', line: 10, column: 15 });
    expect(callSiteFromStack('Error\n    at <anonymous>:1:1')).toBeNull();
  });
});

describe('GtmBuffer', () => {
  const ev = (seq: number) => ({ seq }) as GtmEvent;
  it('reports evicted events as missed but not cleared ones', () => {
    const b = new GtmBuffer(3);
    for (let i = 0; i < 5; i++) b.push(ev(b.next()));
    expect(b.read(0, 10)).toMatchObject({ missed: 2, cursor: 5 });
    expect(b.read(0, 2)).toMatchObject({ more: true, cursor: 4 });
    b.clear();
    expect(b.read(0, 10)).toMatchObject({ events: [], missed: 0 });
  });
});

describe('page runtime hook', () => {
  it('imports history and records live pushes without changing push semantics', () => {
    w.dataLayer = [{ event: 'gtm.js', 'gtm.start': 1000 }, { page: 'home' }];
    const first = start();
    expect(first.events.map((e) => [e.origin, e.name, e.t])).toEqual([
      ['history', 'gtm.js', 1000],
      ['history', 'page', null],
    ]);

    const ret = w.dataLayer.push({ event: 'add_to_cart', value: 5 }, { event: 'view_cart' });
    expect(ret).toBe(4);
    expect(w.dataLayer).toHaveLength(4);
    expect(Object.keys(w.dataLayer)).toEqual(['0', '1', '2', '3']);

    const r = read(first.cursor);
    expect(r.events.map((e) => [e.origin, e.kind, e.name])).toEqual([
      ['live', 'event', 'add_to_cart'],
      ['live', 'event', 'view_cart'],
    ]);
    expect(plain(r.events[0])).toMatchObject({ t: 'object' });
    expect(r.meta.layers).toEqual([{ name: 'dataLayer', length: 4, hooked: true }]);
  });

  it('records gtag arguments, consent and configured IDs', () => {
    w.dataLayer = [];
    w.gtag = function () {
      // eslint-disable-next-line prefer-rest-params
      w.dataLayer.push(arguments);
    };
    start();
    w.gtag('consent', 'default', { ad_storage: 'denied', analytics_storage: 'denied' });
    w.gtag('config', 'G-TEST123');
    w.gtag('consent', 'update', { analytics_storage: 'granted' });
    const r = read();
    expect(r.events.map((e) => [e.kind, e.name])).toEqual([
      ['consent', 'consent default'],
      ['gtag', 'config G-TEST123'],
      ['consent', 'consent update'],
    ]);
    expect(r.meta.consent).toEqual({ source: 'events', state: { ad_storage: 'denied', analytics_storage: 'granted' } });
    expect(r.meta.containers).toEqual([{ id: 'G-TEST123', kind: 'ga4', via: ['gtag config'], loaded: false, layer: null }]);
    delete w.gtag;
  });

  it('keeps recording when the page replaces push or the whole array, without double counting', () => {
    vi.useFakeTimers();
    w.dataLayer = [];
    start();
    // GTM-style: replace push with a function that forwards to the previous one
    const arr = w.dataLayer;
    const prev = arr.push;
    arr.push = function (...a: unknown[]) {
      return prev.apply(this, a);
    };
    vi.advanceTimersByTime(600);
    arr.push({ event: 'a' });
    expect(read().events.map((e) => e.name)).toEqual(['a']);

    w.dataLayer = [{ event: 'b' }];
    vi.advanceTimersByTime(600);
    w.dataLayer.push({ event: 'c' });
    expect(read().events.map((e) => [e.origin, e.name])).toEqual([
      ['live', 'a'],
      ['history', 'b'],
      ['live', 'c'],
    ]);
  });

  it('hooks layers announced by loader scripts and a configured custom name', () => {
    document.head.innerHTML = '<script src="https://sgtm.shop.example/gtm.js?id=GTM-ABCD12&l=myLayer"></script>';
    w.google_tag_manager = { 'GTM-ABCD12': {}, dataLayer: {} };
    w.myLayer = [];
    const s = start();
    w.myLayer.push({ event: 'custom' });
    const r = read(s.cursor);
    expect(r.events.map((e) => [e.layer, e.name])).toEqual([['myLayer', 'custom']]);
    expect(r.meta.containers).toEqual([{ id: 'GTM-ABCD12', kind: 'gtm', via: ['script', 'google_tag_manager'], loaded: true, layer: 'myLayer' }]);
    expect(r.meta.layers.map((l) => l.name).sort()).toEqual(['dataLayer', 'myLayer']);
  });

  it('wraps legacy ga() and drains its queue as history', () => {
    const calls: unknown[][] = [];
    const ga: any = function (...a: unknown[]) {
      calls.push(a);
    };
    ga.q = [['create', 'UA-1234-1', 'auto']];
    w.ga = ga;
    const s = start();
    expect(s.events.map((e) => [e.origin, e.kind, e.name])).toEqual([['history', 'ga', 'ga create UA-1234-1']]);
    w.ga('send', 'pageview');
    expect(calls).toEqual([['send', 'pageview']]);
    expect(w.ga.q).toBe(ga.q);
    expect(read(s.cursor).events.map((e) => e.name)).toEqual(['ga send pageview']);
    gtm!.handlers.GTM_STOP({});
    expect(w.ga).toBe(ga);
  });

  it('redacts sensitive payload keys', () => {
    w.dataLayer = [];
    start();
    w.dataLayer.push({ event: 'login', password: 'hunter2', userId: 7 });
    const [e] = read().events;
    const entries = new Map((e.payload as any).entries);
    expect(entries.get('password')).toMatchObject({ t: 'redacted' });
    expect(entries.get('userId')).toMatchObject({ t: 'number', v: 7 });
  });

  it('describes gtm.element, highlights it, and removes the hook on stop', () => {
    w.dataLayer = [];
    const original = w.dataLayer.push;
    document.body.innerHTML = '<button id="buy" class="cta big">Buy</button>';
    const btn = document.getElementById('buy')!;
    btn.scrollIntoView = vi.fn();
    vi.spyOn(btn, 'getBoundingClientRect').mockReturnValue({ left: 1, top: 30, width: 50, height: 20 } as DOMRect);
    start();
    w.dataLayer.push({ event: 'gtm.click', 'gtm.element': btn });
    const [e] = read().events;
    expect(e).toMatchObject({ internal: true, element: 'button#buy.cta.big' });
    expect(gtm!.handlers.GTM_HIGHLIGHT({ seq: e.seq })).toEqual({ highlighted: true });
    expect(document.querySelector('[data-vue-nuxt-inspector-overlay]')).not.toBeNull();
    expect(gtm!.handlers.GTM_HIGHLIGHT({ seq: null })).toEqual({ highlighted: false });
    expect(document.querySelector('[data-vue-nuxt-inspector-overlay]')).toBeNull();
    expect(gtm!.handlers.GTM_HIGHLIGHT({ seq: 999 })).toEqual({ highlighted: false });

    gtm!.handlers.GTM_STOP({});
    expect(w.dataLayer.push).toBe(original);
  });

  it('keeps the page working when serialisation is impossible', () => {
    w.dataLayer = [];
    start();
    const hostile = { event: 'boom' } as Record<string, unknown>;
    Object.defineProperty(hostile, 'bad', { enumerable: true, get() { throw new Error('nope'); } });
    expect(() => w.dataLayer.push(hostile)).not.toThrow();
    expect(w.dataLayer).toHaveLength(1);
    expect(read().events[0].name).toBe('boom');
  });
});
