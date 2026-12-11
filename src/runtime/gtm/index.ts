/**
 * Page-side GTM / tracking capture. Inert until `GTM_START`. It only OBSERVES: `push` and `ga` are wrapped in a
 * Proxy that records first and then forwards `this`, arguments and the return value untouched; all bookkeeping is
 * inside try/catch so it can never change page behaviour.
 */
import { DEFAULT_LAYER, GTM_LIMITS, type ConsentValue, type GtmCommandMap, type GtmEvent, type GtmMeta, type GtmReadResult } from '../../shared/gtm-protocol';
import { createOverlayBox, createOverlayLabel, placeOverlayBox, scrollIntoViewInstant } from '../../shared/dom-overlay';
import { serialize, type SerializeOptions } from '../serialization/serialize';
import { GtmBuffer } from './buffer';
import { callSiteFromStack, classifyPush, describeElement } from './classify';
import { detectContainers, detectLayerNames, mergeConsent } from './containers';

/** Shares the Inspector's marker so accessibility scans keep ignoring X-Ray overlays. */
const OVERLAY_ATTR = 'data-vue-nuxt-inspector-overlay';
const LAYER_NAME = /^[A-Za-z_$][\w$]*$/;
const PAYLOAD_LIMITS: SerializeOptions = { maxDepth: 6, maxKeys: 100, maxItems: 100, maxString: 2000, maxNodes: 2500, redact: true };

type Handlers = { [C in keyof GtmCommandMap]: (req: GtmCommandMap[C]['req']) => GtmCommandMap[C]['res'] };

export interface Gtm {
  handlers: Handlers;
  dispose(): void;
}

interface LayerHook {
  name: string;
  array: unknown[] | null;
  proxy: ((...a: unknown[]) => unknown) | null;
  original: ((...a: unknown[]) => unknown) | null;
  /** Items already recorded, so replacing the array does not report them twice. */
  seen: WeakSet<object>;
}

const isObjectLike = (v: unknown): v is object => (typeof v === 'object' && v !== null) || typeof v === 'function';

function callSite() {
  try {
    const E = Error as unknown as { stackTraceLimit: number };
    const prev = E.stackTraceLimit;
    E.stackTraceLimit = 15;
    const stack = String(new Error().stack ?? '');
    E.stackTraceLimit = prev;
    return callSiteFromStack(stack);
  } catch {
    return null;
  }
}

export function createGtm(): Gtm {
  const elements = new Map<number, WeakRef<Element>>();
  const buffer = new GtmBuffer(GTM_LIMITS.buffer, (e) => elements.delete(e.seq));
  const hooks = new Map<string, LayerHook>();
  const configured = new Set<string>();
  const consent: Record<string, ConsentValue> = {};
  /** Items currently travelling through our own wrappers; an older wrapper must not record them again. */
  const inFlight = new Set<unknown>();
  const gaProxies = new WeakSet<object>();
  let gaObject: string | null = null;
  let gaOriginal: { name: string; fn: unknown } | null = null;
  let gaQueueImported = false;
  let active = false;
  let timer: ReturnType<typeof setInterval> | undefined;
  let overlay: { box: HTMLElement; timer: ReturnType<typeof setTimeout> } | null = null;

  /* ------------------------------ recording ------------------------------ */

  function add(e: Omit<GtmEvent, 'seq'>, element: Element | null) {
    const seq = buffer.next();
    if (element) elements.set(seq, new WeakRef(element));
    buffer.push({ seq, ...e });
  }

  function record(layer: string, item: unknown, origin: 'live' | 'history', hook?: LayerHook) {
    if (isObjectLike(item)) hook?.seen.add(item);
    const c = classifyPush(item);
    if (c.consent) Object.assign(consent, c.consent.settings);
    if (c.configId) configured.add(c.configId);
    add(
      {
        t: origin === 'live' ? Date.now() : c.startedAt,
        origin,
        layer,
        kind: c.kind,
        name: c.name,
        internal: c.internal,
        payload: serialize(c.value, PAYLOAD_LIMITS),
        site: origin === 'live' ? callSite() : null,
        element: c.element ? describeElement(c.element) : null,
      },
      c.element,
    );
  }

  function recordGa(args: unknown[], origin: 'live' | 'history') {
    const parts: string[] = [];
    if (typeof args[0] === 'string') parts.push(args[0]);
    if (typeof args[1] === 'string') parts.push(args[1]);
    else if (isObjectLike(args[1]) && typeof (args[1] as { hitType?: unknown }).hitType === 'string') parts.push((args[1] as { hitType: string }).hitType);
    else if (typeof args[0] === 'function') parts.push('(callback)');
    if (args[0] === 'create' && typeof args[1] === 'string' && /^UA-/i.test(args[1])) configured.add(args[1]);
    add(
      { t: origin === 'live' ? Date.now() : null, origin, layer: gaObject ?? 'ga', kind: 'ga', name: `ga ${parts.join(' ')}`.trim(), internal: false, payload: serialize(args, PAYLOAD_LIMITS), site: origin === 'live' ? callSite() : null, element: null },
      null,
    );
  }

  /* -------------------------------- hooks -------------------------------- */

  function wrapPush(hook: LayerHook, arr: unknown[]) {
    const original = arr.push as (...a: unknown[]) => unknown;
    const proxy = new Proxy(original, {
      apply(target, thisArg, args: unknown[]) {
        const own: unknown[] = [];
        try {
          if (active) {
            for (const a of args) {
              if (inFlight.has(a)) continue;
              own.push(a);
              record(hook.name, a, 'live', hook);
            }
            for (const a of own) inFlight.add(a);
          }
        } catch {
          /* never affect the page */
        }
        try {
          return Reflect.apply(target, thisArg, args);
        } finally {
          for (const a of own) inFlight.delete(a);
        }
      },
    });
    try {
      Object.defineProperty(arr, 'push', { value: proxy, writable: true, configurable: true, enumerable: false });
      hook.proxy = proxy;
      hook.original = original;
    } catch {
      hook.proxy = null;
    }
  }

  function ensureLayer(hook: LayerHook) {
    let arr: unknown;
    try {
      arr = (window as unknown as Record<string, unknown>)[hook.name];
    } catch {
      return;
    }
    if (!Array.isArray(arr)) {
      hook.array = null;
      hook.proxy = null;
      return;
    }
    if (hook.array !== arr) {
      hook.array = arr;
      hook.proxy = null;
      for (const item of arr.slice()) if (!(isObjectLike(item) && hook.seen.has(item))) record(hook.name, item, 'history', hook);
    }
    // GTM and other libraries replace `push` themselves; wrap again on top of whatever is there now.
    if (!hook.proxy || arr.push !== hook.proxy) wrapPush(hook, arr);
  }

  function ensureGa() {
    let name = 'ga';
    try {
      const o = (window as unknown as { GoogleAnalyticsObject?: unknown }).GoogleAnalyticsObject;
      if (typeof o === 'string' && LAYER_NAME.test(o)) name = o;
      const w = window as unknown as Record<string, unknown>;
      const fn = w[name];
      if (typeof fn !== 'function' || gaProxies.has(fn)) return;
      const queue = (fn as { q?: unknown }).q;
      if (!gaQueueImported && Array.isArray(queue)) {
        gaQueueImported = true;
        gaObject = name;
        for (const call of queue.slice()) recordGa(Array.from(call as ArrayLike<unknown>), 'history');
      }
      const proxy = new Proxy(fn, {
        apply(target, thisArg, args: unknown[]) {
          try {
            if (active) recordGa(args, 'live');
          } catch {
            /* never affect the page */
          }
          return Reflect.apply(target, thisArg, args);
        },
      });
      gaProxies.add(proxy);
      w[name] = proxy;
      gaObject = name;
      gaOriginal = { name, fn };
    } catch {
      /* the global may be read-only */
    }
  }

  function tick() {
    for (const name of detectLayerNames()) addLayer(name);
    for (const hook of hooks.values()) ensureLayer(hook);
    ensureGa();
  }

  function addLayer(name: string) {
    if (hooks.has(name) || !LAYER_NAME.test(name) || hooks.size >= GTM_LIMITS.layers) return;
    hooks.set(name, { name, array: null, proxy: null, original: null, seen: new WeakSet() });
  }

  function start(layers?: string[]) {
    addLayer(DEFAULT_LAYER);
    for (const l of layers ?? []) addLayer(l);
    if (!active) {
      active = true;
      timer = setInterval(tick, GTM_LIMITS.recheckMs);
    }
    tick();
  }

  function stop() {
    active = false;
    clearInterval(timer);
    timer = undefined;
    clearOverlay();
    for (const hook of hooks.values()) {
      try {
        if (hook.array && hook.proxy && hook.original && hook.array.push === hook.proxy) {
          Object.defineProperty(hook.array, 'push', { value: hook.original, writable: true, configurable: true, enumerable: false });
        }
      } catch {
        /* the inert proxy keeps forwarding */
      }
    }
    try {
      const w = window as unknown as Record<string, unknown>;
      if (gaOriginal && gaProxies.has(w[gaOriginal.name] as object)) w[gaOriginal.name] = gaOriginal.fn;
    } catch {
      /* ignore */
    }
    hooks.clear();
    configured.clear();
    for (const k of Object.keys(consent)) delete consent[k];
    gaObject = null;
    gaOriginal = null;
    gaQueueImported = false;
    buffer.clear();
  }

  /* ------------------------------- overlay ------------------------------- */

  function clearOverlay() {
    if (!overlay) return;
    clearTimeout(overlay.timer);
    overlay.box.remove();
    overlay = null;
  }

  function highlight(seq: number): boolean {
    clearOverlay();
    const el = elements.get(seq)?.deref();
    if (!el || !el.isConnected) return false;
    scrollIntoViewInstant(el);
    const rect = el.getBoundingClientRect();
    const box = createOverlayBox(OVERLAY_ATTR, { background: 'rgba(245,166,35,0.25)', outline: '2px solid #f5a623' });
    if (!placeOverlayBox(box, rect)) return false;
    box.appendChild(createOverlayLabel(describeElement(el), rect, '#b86e00'));
    document.documentElement.appendChild(box);
    overlay = { box, timer: setTimeout(clearOverlay, GTM_LIMITS.highlightMs) };
    return true;
  }

  /* -------------------------------- reads -------------------------------- */

  function meta(dropped: number): GtmMeta {
    return {
      containers: detectContainers(configured),
      consent: mergeConsent(consent),
      layers: [...hooks.values()].map((h) => ({
        name: h.name,
        length: h.array?.length ?? 0,
        hooked: !!h.proxy && h.array !== null && h.array.push === h.proxy,
      })),
      gaObject,
      dropped,
    };
  }

  function read(cursor: number): GtmReadResult {
    const r = buffer.read(cursor, GTM_LIMITS.readBatch);
    return { events: r.events, cursor: r.cursor, more: r.more, meta: meta(r.missed) };
  }

  return {
    handlers: {
      GTM_START: (req) => {
        start(req.layers);
        return read(0);
      },
      GTM_READ: (req) => {
        if (!active) start();
        return read(req.cursor);
      },
      GTM_HIGHLIGHT: (req) => ({ highlighted: req.seq === null ? (clearOverlay(), false) : highlight(req.seq) }),
      GTM_CLEAR: () => {
        buffer.clear();
        return { cleared: true };
      },
      GTM_STOP: () => {
        stop();
        return { stopped: true };
      },
    },
    dispose: stop,
  };
}
