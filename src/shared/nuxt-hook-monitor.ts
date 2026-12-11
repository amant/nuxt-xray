/**
 * Observes a Nuxt `hookable` instance (`nuxtApp.hooks`): which hooks exist, who listens, how often each hook and each
 * listener ran and for how long.
 *
 * Self-contained (type-only imports) because it is bundled into both the page runtime and the optional page-start
 * instrumentation script. The two share one monitor per hooks object through `HOOK_MONITOR_KEY`.
 *
 * It is non-invasive by construction: the only mutation is that listener functions in `hooks._hooks[name]` are replaced
 * by wrappers that forward `this`, arguments, the return value and thrown errors untouched. All bookkeeping is wrapped
 * in try/catch so it cannot change page behaviour, and `detach()` puts the original functions back.
 */
import type { NuxtHookListener, NuxtHookRow, NuxtHooksResult } from './protocol';

export const HOOK_MONITOR_KEY = Symbol.for('storefront-xray.nuxt-hooks');

const MAX_HOOKS = 500;
const MAX_LISTENERS_PER_HOOK = 200;
const MAX_RECORDS = 3000;
const PREVIEW_CHARS = 140;

type Fn = (...args: any[]) => any;

interface HookableLike {
  _hooks: Record<string, Fn[] | undefined>;
  beforeEach(fn: (event: HookEvent) => void): () => void;
  afterEach(fn: (event: HookEvent) => void): () => void;
  removeHook(name: string, fn: Fn): void;
}
interface HookEvent {
  name: string;
  context: Record<string, unknown>;
}

interface HookStat {
  calls: number;
  totalMs: number;
  maxMs: number;
  lastMs: number;
  lastAt: number | null;
}

type Weak<T> = { deref(): T | undefined };

interface ListenerRecord {
  id: number;
  hook: string;
  name: string;
  preview: string;
  linkable: boolean;
  calls: number;
  errors: number;
  totalMs: number;
  maxMs: number;
  lastMs: number;
  removed: boolean;
  /** Weak so that a removed listener (and whatever it closes over) can be collected while its numbers stay listed. */
  fn: Weak<Fn>;
  wrapper: Weak<Fn>;
}

export interface HookMonitor {
  readonly version: 1;
  snapshot(): NuxtHooksResult;
  /** Zero all counters; listeners stay registered and wrapped. */
  reset(): void;
  /** The original (unwrapped) listener function, if it is still alive. */
  listenerFunction(id: number): Fn | undefined;
  /** Restore the original listeners and stop observing. */
  detach(): void;
}

export interface MonitorOptions {
  strategy: string;
  capturedFromPageStart: boolean;
}

const now = (): number => (typeof performance !== 'undefined' ? performance.now() : Date.now());

const weak = <T extends object>(o: T): Weak<T> =>
  typeof WeakRef === 'function' ? new WeakRef(o) : { deref: () => o };

function nativeFunctionText(fn: Fn): string | null {
  try {
    const text = Function.prototype.toString.call(fn);
    return text && !/\{\s*\[native code\]\s*\}\s*$/.test(text) ? text : null;
  } catch {
    return null;
  }
}

/** Why `hooks` cannot be monitored, or `null` when it can. */
export function hookableProblem(hooks: unknown): string | null {
  const h = hooks as any;
  if (!h || typeof h !== 'object') return 'nuxtApp.hooks is not available.';
  if (!h._hooks || typeof h._hooks !== 'object') return 'nuxtApp.hooks has no listener table (unsupported hookable version).';
  if (typeof h.beforeEach !== 'function' || typeof h.afterEach !== 'function') {
    return 'nuxtApp.hooks does not support beforeEach/afterEach (unsupported hookable version).';
  }
  return null;
}

/** Start monitoring `hooks`, or return the monitor that is already attached to it. */
export function attachHookMonitor(hooks: unknown, opts: MonitorOptions): HookMonitor {
  const existing = (hooks as any)?.[HOOK_MONITOR_KEY];
  if (existing && existing.version === 1) return existing as HookMonitor;
  const problem = hookableProblem(hooks);
  if (problem) throw new Error(problem);

  const h = hooks as HookableLike;
  const attachedAt = Date.now();
  let firstCallAt: number | null = null;
  let nextId = 1;
  let truncated = false;
  let records: ListenerRecord[] = [];
  const stats = new Map<string, HookStat>();
  const byWrapper = new WeakMap<Fn, ListenerRecord>();

  const ownRemoveHook = Object.prototype.hasOwnProperty.call(h, 'removeHook');
  const nativeRemoveHook = h.removeHook;

  const record = (rec: ListenerRecord, ms: number, failed: boolean) => {
    rec.calls++;
    if (failed) rec.errors++;
    rec.totalMs += ms;
    rec.lastMs = ms;
    if (ms > rec.maxMs) rec.maxMs = ms;
  };

  const wrap = (hook: string, fn: Fn): Fn | null => {
    if (byWrapper.has(fn)) return null; // already one of ours (for example re-registered by deprecateHook)
    if (records.length >= MAX_RECORDS) {
      truncated = true;
      return null;
    }
    const text = nativeFunctionText(fn);
    const rec: ListenerRecord = {
      id: nextId++,
      hook,
      name: fn.name || '(anonymous)',
      preview: text ? text.replace(/\s+/g, ' ').slice(0, PREVIEW_CHARS) : '[native code]',
      linkable: !!text,
      calls: 0,
      errors: 0,
      totalMs: 0,
      maxMs: 0,
      lastMs: 0,
      removed: false,
      fn: weak(fn),
      wrapper: undefined as never,
    };
    const wrapper = function (this: unknown, ...args: any[]) {
      let t0 = 0;
      try {
        t0 = now();
      } catch {
        /* ignore */
      }
      let result: any;
      try {
        result = Reflect.apply(fn, this, args);
      } catch (e) {
        try {
          record(rec, now() - t0, true);
        } catch {
          /* ignore */
        }
        throw e;
      }
      try {
        if (result && typeof result.then === 'function') {
          result.then(
            () => record(rec, now() - t0, false),
            () => record(rec, now() - t0, true),
          );
        } else {
          record(rec, now() - t0, false);
        }
      } catch {
        /* ignore */
      }
      return result;
    };
    try {
      Object.defineProperty(wrapper, 'name', { value: fn.name, configurable: true });
      Object.defineProperty(wrapper, 'length', { value: fn.length, configurable: true });
    } catch {
      /* ignore */
    }
    rec.wrapper = weak(wrapper);
    records.push(rec);
    byWrapper.set(wrapper, rec);
    return wrapper;
  };

  /** Replace every not yet wrapped listener of one hook, in place (hookable copies the array after `beforeEach`). */
  const wrapHook = (name: string) => {
    const list = h._hooks[name];
    if (!Array.isArray(list)) return;
    for (let i = 0; i < list.length && i < MAX_LISTENERS_PER_HOOK; i++) {
      const fn = list[i];
      if (typeof fn !== 'function') continue;
      const w = wrap(name, fn);
      if (w) list[i] = w;
    }
  };

  const unwrapped = (fn: Fn): Fn => byWrapper.get(fn)?.fn.deref() ?? fn;

  const patchedRemoveHook = function (this: unknown, name: string, fn: Fn) {
    try {
      const list = h._hooks[name];
      const w = Array.isArray(list) ? list.find((entry) => byWrapper.get(entry)?.fn.deref() === fn) : undefined;
      if (w) {
        byWrapper.get(w)!.removed = true;
        return nativeRemoveHook.call(h, name, w);
      }
    } catch {
      /* fall through to the original behaviour */
    }
    return nativeRemoveHook.call(h, name, fn);
  };
  h.removeHook = patchedRemoveHook;

  const stat = (name: string): HookStat | null => {
    let s = stats.get(name);
    if (!s) {
      if (stats.size >= MAX_HOOKS) {
        truncated = true;
        return null;
      }
      s = { calls: 0, totalMs: 0, maxMs: 0, lastMs: 0, lastAt: null };
      stats.set(name, s);
    }
    return s;
  };

  const offBefore = h.beforeEach((e) => {
    try {
      e.context.__sfxStart = now();
      wrapHook(e.name);
    } catch {
      /* never affect the page */
    }
  });
  const offAfter = h.afterEach((e) => {
    try {
      const start = e.context.__sfxStart;
      if (typeof start !== 'number') return; // the call began before monitoring
      const s = stat(e.name);
      if (!s) return;
      const ms = now() - start;
      s.calls++;
      s.totalMs += ms;
      s.lastMs = ms;
      if (ms > s.maxMs) s.maxMs = ms;
      s.lastAt = Date.now();
      if (firstCallAt === null) firstCallAt = s.lastAt;
    } catch {
      /* ignore */
    }
  });

  const snapshot = (): NuxtHooksResult => {
    const live = new Set<Fn>();
    for (const name of Object.keys(h._hooks)) {
      wrapHook(name);
      const list = h._hooks[name];
      if (Array.isArray(list)) for (const f of list) live.add(f);
    }
    const toListener = (rec: ListenerRecord): NuxtHookListener => {
      const w = rec.wrapper.deref();
      const removed = rec.removed || !w || !live.has(w);
      if (removed) rec.removed = true;
      return {
        id: rec.id,
        name: rec.name,
        preview: rec.preview,
        calls: rec.calls,
        errors: rec.errors,
        totalMs: rec.totalMs,
        maxMs: rec.maxMs,
        lastMs: rec.lastMs,
        removed,
        linkable: rec.linkable && !!rec.fn.deref(),
      };
    };

    // Keep the table bounded: forget the oldest records of listeners that are gone.
    if (records.length > MAX_RECORDS * 0.9) records = records.filter((r) => !r.removed || r.calls > 0).slice(-MAX_RECORDS);

    const byHook = new Map<string, NuxtHookListener[]>();
    for (const rec of records) {
      const l = byHook.get(rec.hook);
      const item = toListener(rec);
      if (l) l.push(item);
      else byHook.set(rec.hook, [item]);
    }
    const names = new Set<string>([...stats.keys(), ...byHook.keys()]);
    const rows: NuxtHookRow[] = [...names].map((name) => {
      const s = stats.get(name);
      const listeners = (byHook.get(name) ?? []).sort((a, b) => Number(a.removed) - Number(b.removed) || a.id - b.id);
      return {
        name,
        calls: s?.calls ?? 0,
        totalMs: s?.totalMs ?? 0,
        maxMs: s?.maxMs ?? 0,
        lastMs: s?.lastMs ?? 0,
        lastAt: s?.lastAt ?? null,
        listeners,
      };
    });
    rows.sort((a, b) => b.totalMs - a.totalMs || b.calls - a.calls || a.name.localeCompare(b.name));
    return {
      strategy: opts.strategy,
      attachedAt,
      capturedFromPageStart: opts.capturedFromPageStart,
      firstCallAt,
      hooks: rows,
      truncated,
    };
  };

  const monitor: HookMonitor = {
    version: 1,
    snapshot,
    reset() {
      stats.clear();
      firstCallAt = null;
      for (const r of records) {
        r.calls = r.errors = 0;
        r.totalMs = r.maxMs = r.lastMs = 0;
      }
    },
    listenerFunction(id) {
      return records.find((r) => r.id === id)?.fn.deref();
    },
    detach() {
      try {
        offBefore();
        offAfter();
        for (const name of Object.keys(h._hooks)) {
          const list = h._hooks[name];
          if (Array.isArray(list)) for (let i = 0; i < list.length; i++) list[i] = unwrapped(list[i]);
        }
        if (ownRemoveHook) h.removeHook = nativeRemoveHook;
        else delete (h as any).removeHook;
        delete (h as any)[HOOK_MONITOR_KEY];
      } catch {
        /* ignore */
      }
    },
  };
  Object.defineProperty(h, HOOK_MONITOR_KEY, { value: monitor, enumerable: false, configurable: true });
  return monitor;
}
