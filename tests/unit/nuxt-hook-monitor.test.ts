import { createHooks as createHooks5 } from 'hookable5';
import { createHooks as createHooks6 } from 'hookable';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { attachHookMonitor, HOOK_MONITOR_KEY, hookableProblem } from '../../src/shared/nuxt-hook-monitor';

const opts = { strategy: 'test', capturedFromPageStart: false };

describe.each([
  ['hookable 6', createHooks6],
  ['hookable 5', createHooks5],
])('nuxt hook monitor (%s)', (_label, createHooks) => {
  let hooks: any;
  let now = 0;

  beforeEach(() => {
    hooks = createHooks();
    now = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
  });
  afterEach(() => vi.restoreAllMocks());

  const row = (m: ReturnType<typeof attachHookMonitor>, name: string) => m.snapshot().hooks.find((h) => h.name === name)!;

  it('lists listeners, counts calls and measures hook and listener durations', async () => {
    function slow() {
      now += 30;
    }
    hooks.hook('app:mounted', slow);
    hooks.hook('app:mounted', () => {
      now += 5;
    });
    const m = attachHookMonitor(hooks, opts);
    expect(row(m, 'app:mounted').listeners.map((l) => l.name)).toEqual(['slow', '_app_mounted_hook_cb']);

    await hooks.callHook('app:mounted');
    await hooks.callHook('app:mounted');
    const r = row(m, 'app:mounted');
    expect(r).toMatchObject({ calls: 2, totalMs: 70, maxMs: 35, lastMs: 35 });
    expect(r.listeners[0]).toMatchObject({ name: 'slow', calls: 2, totalMs: 60, maxMs: 30, errors: 0, removed: false, linkable: true });
    expect(r.listeners[0].preview).toContain('now += 30');
  });

  it('wraps listeners registered after attaching, and counts hooks without listeners', async () => {
    const m = attachHookMonitor(hooks, opts);
    await hooks.callHook('nobody:listens');
    const late = vi.fn();
    hooks.hook('page:finish', late);
    await hooks.callHook('page:finish', 1, 2);
    expect(late).toHaveBeenCalledWith(1, 2);
    expect(row(m, 'nobody:listens')).toMatchObject({ calls: 1, listeners: [] });
    expect(row(m, 'page:finish').listeners[0].calls).toBe(1);
  });

  it('measures async listeners until they settle and passes results and errors through', async () => {
    let release!: () => void;
    hooks.hook('a', () => new Promise<void>((res) => (release = res)));
    hooks.hook('b', () => {
      throw new Error('boom');
    });
    hooks.hook('c', () => Promise.reject(new Error('later')));
    const m = attachHookMonitor(hooks, opts);

    const pending = hooks.callHook('a');
    await Promise.resolve(); // hookable 5 starts serial listeners in a microtask
    now += 40;
    release();
    await pending;
    expect(row(m, 'a').listeners[0]).toMatchObject({ calls: 1, totalMs: 40 });

    await expect(hooks.callHook('b')).rejects.toThrow('boom');
    await expect(hooks.callHook('c')).rejects.toThrow('later');
    expect(row(m, 'b').listeners[0]).toMatchObject({ calls: 1, errors: 1 });
    expect(row(m, 'c').listeners[0]).toMatchObject({ calls: 1, errors: 1 });
  });

  it('supports parallel hooks and forwards arguments', async () => {
    const a = vi.fn(async () => 'x');
    hooks.hook('p', a);
    const m = attachHookMonitor(hooks, opts);
    await hooks.callHookParallel('p', 7);
    expect(a).toHaveBeenCalledWith(7);
    expect(row(m, 'p').calls).toBe(1);
  });

  it('keeps unsubscribe, removeHook and hookOnce working on wrapped listeners', async () => {
    const m = attachHookMonitor(hooks, opts);
    const a = vi.fn();
    const b = vi.fn();
    const once = vi.fn();
    const off = hooks.hook('x', a);
    hooks.hook('x', b);
    hooks.hookOnce('x', once);
    await hooks.callHook('x');
    off();
    hooks.removeHook('x', b);
    await hooks.callHook('x');
    expect([a, b, once].map((f) => f.mock.calls.length)).toEqual([1, 1, 1]);

    const listeners = row(m, 'x').listeners;
    expect(listeners.map((l) => [l.calls, l.removed])).toEqual([
      [1, true],
      [1, true],
      [1, true],
    ]);
  });

  it('marks listeners removed by removeAllHooks and can reset counters', async () => {
    hooks.hook('x', () => {});
    const m = attachHookMonitor(hooks, opts);
    await hooks.callHook('x');
    hooks.removeAllHooks();
    expect(row(m, 'x').listeners[0]).toMatchObject({ calls: 1, removed: true });
    m.reset();
    expect(row(m, 'x')).toMatchObject({ calls: 0, listeners: [{ calls: 0 }] });
  });

  it('is idempotent per hooks object and exposes the original function', () => {
    const fn = () => {};
    hooks.hook('x', fn);
    const m = attachHookMonitor(hooks, opts);
    expect(attachHookMonitor(hooks, opts)).toBe(m);
    expect(Object.keys(hooks)).not.toContain(String(HOOK_MONITOR_KEY));
    expect(m.listenerFunction(row(m, 'x').listeners[0].id)).toBe(fn);
  });

  it('detach restores the original listeners and removeHook', async () => {
    const fn = vi.fn();
    hooks.hook('x', fn);
    const own = Object.prototype.hasOwnProperty.call(hooks, 'removeHook');
    const m = attachHookMonitor(hooks, opts);
    m.snapshot();
    expect(hooks._hooks.x[0]).not.toBe(fn);
    m.detach();
    expect(hooks._hooks.x[0]).toBe(fn);
    expect(Object.prototype.hasOwnProperty.call(hooks, 'removeHook')).toBe(own);
    expect(hooks[HOOK_MONITOR_KEY]).toBeUndefined();
    await hooks.callHook('x');
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('does not count a call that began before monitoring', async () => {
    let release!: () => void;
    hooks.hook('x', () => new Promise<void>((res) => (release = res)));
    const inflight = hooks.callHook('x');
    await Promise.resolve();
    const m = attachHookMonitor(hooks, opts);
    release();
    await inflight;
    expect(m.snapshot().hooks.find((h) => h.name === 'x')?.calls ?? 0).toBe(0);
  });
});

describe('hookableProblem', () => {
  it('explains why an object cannot be monitored', () => {
    expect(hookableProblem(undefined)).toMatch(/not available/);
    expect(hookableProblem({ _hooks: {} })).toMatch(/beforeEach/);
    expect(hookableProblem(createHooks6())).toBeNull();
    expect(() => attachHookMonitor({}, opts)).toThrow();
  });
});
