/**
 * Optional page instrumentation, injected before any page script when the user chooses "Reload with instrumentation".
 * Self-contained (no imports from the runtime) so it can be built as a plain IIFE.
 *
 * It only COUNTS and TIMES: event listeners on long-lived targets (window, document, <body>, non-Node EventTargets such as
 * MediaQueryList), `setInterval` timers, Mutation/Resize/IntersectionObservers and WebSockets. Every wrapper forwards
 * arguments, `this` and the return value untouched, and all bookkeeping sits in try/catch so it can never change page
 * behaviour. It is removed by reloading the page without the script.
 *
 * It also starts the Nuxt hooks monitor the moment Nuxt makes its app context current (before `app:created`), so the
 * "Nuxt payload > Hooks" view includes the hooks that fire during startup.
 */
import type { InstrumentationKind, InstrumentationRow, InstrumentationSnapshot } from '../shared/diag-protocol';
import { attachHookMonitor, HOOK_MONITOR_KEY } from '../shared/nuxt-hook-monitor';

const KEY = Symbol.for('storefront-xray.instrument');
const MAX_ROWS = 200;
const MAX_KEYS = 2000;

interface Counter {
  kind: InstrumentationKind;
  type: string;
  target: string;
  site: string;
  registered: number;
  removed: number;
}

(function install() {
  const g = globalThis as any;
  if (g[KEY]) return;

  const counters = new Map<string, Counter>();
  let overflow = false;
  const installedAt = Date.now();

  const bump = (kind: InstrumentationKind, type: string, target: string, site: string): Counter | null => {
    const key = `${kind}|${type}|${target}|${site}`;
    let c = counters.get(key);
    if (!c) {
      if (counters.size >= MAX_KEYS) {
        overflow = true;
        return null;
      }
      c = { kind, type, target, site, registered: 0, removed: 0 };
      counters.set(key, c);
    }
    c.registered++;
    return c;
  };

  const siteOf = (): string => {
    try {
      const E = Error as any;
      const prev = E.stackTraceLimit;
      E.stackTraceLimit = 8;
      const stack = String(new Error().stack ?? '');
      E.stackTraceLimit = prev;
      for (const line of stack.split('\n').slice(1)) {
        // frames of this script have no http(s) URL (it is injected as a source string) and are skipped by the regex below
        if (line.includes('chrome-extension://')) continue;
        const m = line.match(/\(?((?:https?|file):\/\/[^\s)]+?)(?::(\d+))?(?::(\d+))?\)?$/);
        if (!m) continue;
        try {
          const u = new URL(m[1]);
          return `${u.host}${u.pathname}${m[2] ? `:${m[2]}` : ''}`.slice(0, 160);
        } catch {
          return m[1].slice(0, 160);
        }
      }
    } catch {
      /* ignore */
    }
    return '';
  };

  const nativeAdd = EventTarget.prototype.addEventListener;
  const nativeRemove = EventTarget.prototype.removeEventListener;
  const nativeSetInterval = g.setInterval;
  const nativeClearInterval = g.clearInterval;

  const longLived = (t: unknown): boolean => {
    if (t === g || t === document || t === document.documentElement || t === document.body) return true;
    return typeof Node !== 'undefined' && !(t instanceof Node);
  };
  const targetName = (t: any): string => {
    try {
      return t === g ? 'Window' : (t?.constructor?.name ?? 'EventTarget');
    } catch {
      return 'EventTarget';
    }
  };

  /* ---------------------------- event listeners ---------------------------- */
  const listeners = new WeakMap<object, Map<string, WeakMap<object, Counter>>>();
  const captureOf = (o: unknown): boolean => (typeof o === 'boolean' ? o : !!(o as any)?.capture);

  function sfxAddEventListener(this: EventTarget, ...args: any[]): void {
    const r = Reflect.apply(nativeAdd, this, args);
    try {
      const [type, listener, options] = args;
      if (listener && (typeof listener === 'function' || typeof listener === 'object') && longLived(this) && !(options && typeof options === 'object' && (options.once || options.signal))) {
        let byKey = listeners.get(this);
        if (!byKey) listeners.set(this, (byKey = new Map()));
        const k = `${String(type)}|${captureOf(options)}`;
        let byFn = byKey.get(k);
        if (!byFn) byKey.set(k, (byFn = new WeakMap()));
        if (!byFn.has(listener)) {
          const c = bump('listener', String(type), targetName(this), siteOf());
          if (c) byFn.set(listener, c);
        }
      }
    } catch {
      /* never affect the page */
    }
    return r;
  }
  function sfxRemoveEventListener(this: EventTarget, ...args: any[]): void {
    const r = Reflect.apply(nativeRemove, this, args);
    try {
      const [type, listener, options] = args;
      const byFn = listeners.get(this)?.get(`${String(type)}|${captureOf(options)}`);
      const c = listener ? byFn?.get(listener) : undefined;
      if (c) {
        c.removed++;
        byFn!.delete(listener);
      }
    } catch {
      /* ignore */
    }
    return r;
  }
  Object.defineProperty(sfxAddEventListener, 'name', { value: 'addEventListener' });
  Object.defineProperty(sfxRemoveEventListener, 'name', { value: 'removeEventListener' });
  EventTarget.prototype.addEventListener = sfxAddEventListener as typeof nativeAdd;
  EventTarget.prototype.removeEventListener = sfxRemoveEventListener as typeof nativeRemove;

  /* -------------------------------- intervals ------------------------------- */
  const intervals = new Map<unknown, Counter>();
  g.setInterval = function setInterval(...args: any[]) {
    const id = Reflect.apply(nativeSetInterval, this, args);
    try {
      const c = bump('interval', 'setInterval', '', siteOf());
      if (c && intervals.size < 10_000) intervals.set(id, c);
    } catch {
      /* ignore */
    }
    return id;
  };
  g.clearInterval = function clearInterval(...args: any[]) {
    try {
      const c = intervals.get(args[0]);
      if (c) {
        c.removed++;
        intervals.delete(args[0]);
      }
    } catch {
      /* ignore */
    }
    return Reflect.apply(nativeClearInterval, this, args);
  };

  /* ---------------------------- observers / sockets --------------------------- */
  interface Token {
    c: Counter;
    done: boolean;
  }
  const tokens = new WeakMap<object, Token>();
  const registry = typeof FinalizationRegistry === 'function' ? new FinalizationRegistry<Token>((t) => finish(t)) : null;
  const finish = (t: Token) => {
    if (!t.done) {
      t.done = true;
      t.c.removed++;
    }
  };

  const track = (obj: object, kind: InstrumentationKind, type: string) => {
    try {
      const c = bump(kind, type, '', siteOf());
      if (!c) return;
      const token: Token = { c, done: false };
      tokens.set(obj, token);
      registry?.register(obj, token);
    } catch {
      /* ignore */
    }
  };

  for (const name of ['MutationObserver', 'ResizeObserver', 'IntersectionObserver']) {
    const Orig = g[name];
    if (typeof Orig !== 'function') continue;
    const proto = Orig.prototype;
    const nativeDisconnect = proto.disconnect;
    proto.disconnect = function disconnect(this: object, ...a: any[]) {
      try {
        const t = tokens.get(this);
        if (t) finish(t);
      } catch {
        /* ignore */
      }
      return Reflect.apply(nativeDisconnect, this, a);
    };
    g[name] = new Proxy(Orig, {
      construct(target, args, newTarget) {
        const o = Reflect.construct(target, args, newTarget);
        track(o, 'observer', name);
        return o;
      },
    });
  }

  const NativeWS = g.WebSocket;
  if (typeof NativeWS === 'function') {
    g.WebSocket = new Proxy(NativeWS, {
      construct(target, args, newTarget) {
        const ws = Reflect.construct(target, args, newTarget);
        try {
          track(ws, 'websocket', 'WebSocket');
          nativeAdd.call(ws, 'close', () => {
            const t = tokens.get(ws);
            if (t) finish(t);
          });
        } catch {
          /* ignore */
        }
        return ws;
      },
    });
  }

  /* ------------------------------- nuxt hooks ------------------------------- */
  // Nuxt keeps the current app in a context object (`unctx` namespace in Nuxt 3, `__nuxt_app_ctx__` in newer Nuxt) and
  // calls `set(nuxtApp)` before running plugins, i.e. before the first lifecycle hook. Watching that call is the
  // earliest point at which `nuxtApp.hooks` can be reached without any knowledge of the app's bundle.
  const WATCHED = Symbol.for('storefront-xray.instrument.ctx');
  const isNuxtCtxKey = (k: unknown) => typeof k === 'string' && /^nuxt-app/.test(k);

  const watchContext = (ctx: any) => {
    try {
      if (!ctx || typeof ctx.set !== 'function' || ctx[WATCHED]) return;
      const nativeSet = ctx.set;
      Object.defineProperty(ctx, WATCHED, { value: true, enumerable: false });
      ctx.set = function set(this: unknown, ...args: any[]) {
        try {
          const hooks = args[0]?.hooks;
          if (hooks && !hooks[HOOK_MONITOR_KEY]) attachHookMonitor(hooks, { strategy: 'page-start instrumentation', capturedFromPageStart: true });
        } catch {
          /* never affect the page */
        }
        return Reflect.apply(nativeSet, this, args);
      };
    } catch {
      /* ignore */
    }
  };

  const watchUnctxNamespace = (ns: any) => {
    try {
      if (!ns || typeof ns.get !== 'function' || ns[WATCHED]) return;
      const nativeGet = ns.get;
      Object.defineProperty(ns, WATCHED, { value: true, enumerable: false });
      ns.get = function get(this: unknown, ...args: any[]) {
        const ctx = Reflect.apply(nativeGet, this, args);
        if (isNuxtCtxKey(args[0])) watchContext(ctx);
        return ctx;
      };
    } catch {
      /* ignore */
    }
  };

  /** Run `onValue` for the current value of `g[name]` and for whatever the page assigns to it later. */
  const watchGlobal = (name: string, onValue: (v: any) => void) => {
    try {
      const desc = Object.getOwnPropertyDescriptor(g, name);
      if (desc && 'value' in desc) return onValue(desc.value);
      if (desc) return;
      Object.defineProperty(g, name, {
        configurable: true,
        enumerable: true,
        get: () => undefined,
        set(v) {
          Object.defineProperty(g, name, { value: v, writable: true, configurable: true, enumerable: true });
          onValue(v);
        },
      });
    } catch {
      /* ignore */
    }
  };

  watchGlobal('__unctx__', watchUnctxNamespace);
  // Contexts are created lazily with `table[key] ||= {...}` and the page keeps the table it reads here, so the table
  // has to be our watching proxy from the start rather than being swapped in later.
  try {
    const existing = g.__nuxt_app_ctx__;
    if (existing && typeof existing === 'object') {
      for (const k of Object.keys(existing)) if (isNuxtCtxKey(k)) watchContext(existing[k]);
    } else if (existing === undefined) {
      g.__nuxt_app_ctx__ = new Proxy(
        {},
        {
          set(t, k, v, r) {
            if (isNuxtCtxKey(k)) watchContext(v);
            return Reflect.set(t, k, v, r);
          },
        },
      );
    }
  } catch {
    /* ignore */
  }

  /* -------------------------------- snapshot -------------------------------- */
  const snapshot = (): InstrumentationSnapshot => {
    const rows: InstrumentationRow[] = [];
    let registered = 0;
    let removed = 0;
    for (const c of counters.values()) {
      registered += c.registered;
      removed += c.removed;
      rows.push({ kind: c.kind, type: c.type, target: c.target, site: c.site, registered: c.registered, removed: c.removed, live: Math.max(0, c.registered - c.removed) });
    }
    rows.sort((a, b) => b.live - a.live || b.registered - a.registered);
    return {
      installedAt,
      totalRegistered: registered,
      totalRemoved: removed,
      live: Math.max(0, registered - removed),
      rows: rows.slice(0, MAX_ROWS),
      truncated: overflow || rows.length > MAX_ROWS,
    };
  };

  Object.defineProperty(g, KEY, { value: { version: 1, snapshot }, enumerable: false, configurable: true });
})();
