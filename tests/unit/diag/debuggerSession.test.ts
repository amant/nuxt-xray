import { describe, expect, it, vi } from 'vitest';
import { DebuggerSessions, type CookiesApi, type DebuggerApi } from '../../../src/background/debuggerSession';
import type { SwEvent } from '../../../src/shared/sw-protocol';

function setup(opts: { attachError?: string; targets?: Array<{ tabId?: number; attached: boolean }>; cookiePermission?: boolean } = {}) {
  const calls: Array<[string, object | undefined]> = [];
  const events: SwEvent[] = [];
  const api: DebuggerApi = {
    attach: vi.fn(async () => {
      if (opts.attachError) throw new Error(opts.attachError);
    }),
    detach: vi.fn(async () => undefined),
    sendCommand: vi.fn(async (_t, method, params) => {
      calls.push([method, params]);
      if (method === 'Runtime.getHeapUsage') return { usedSize: 1000, totalSize: 2000 };
      if (method === 'Performance.getMetrics') return { metrics: [{ name: 'TaskDuration', value: 1.5 }, { name: 'Nodes', value: 42 }] };
      if (method === 'Page.addScriptToEvaluateOnNewDocument') return { identifier: 'script-1' };
      return {};
    }),
    getTargets: vi.fn(async () => opts.targets ?? []),
  };
  const cookies: CookiesApi = {
    hasPermission: async () => opts.cookiePermission ?? false,
    getAll: async () => [{ name: 'sid', value: 'secret-value', domain: 'a.test', path: '/', secure: true, httpOnly: true, sameSite: 'lax', session: true }],
  };
  const sessions = new DebuggerSessions(api, cookies, (e) => events.push(e), async () => '/* instrument */');
  return { api, sessions, calls, events };
}

describe('DebuggerSessions', () => {
  it('refuses commands before attach', async () => {
    const { sessions } = setup();
    await expect(sessions.metrics(1)).rejects.toMatchObject({ code: 'NOT_ATTACHED' });
  });

  it('reads heap usage and performance metrics', async () => {
    const { sessions } = setup();
    await sessions.attach(1);
    const m = await sessions.metrics(1);
    expect(m).toMatchObject({ heapUsed: 1000, heapTotal: 2000, taskDuration: 1.5, nodes: 42, layoutDuration: null });
  });

  it('reports a conflict when another debugger holds the tab', async () => {
    const { sessions, api } = setup({ attachError: 'Another debugger is already attached to the tab with id: 1.', targets: [{ tabId: 1, attached: true }] });
    (api.sendCommand as any).mockRejectedValueOnce(new Error('Debugger is not attached to the tab'));
    await expect(sessions.attach(1)).rejects.toMatchObject({ code: 'DEVTOOLS_CONFLICT' });
  });

  it('streams heap snapshot chunks through events and cleans up', async () => {
    const { sessions, api, events } = setup();
    await sessions.attach(1);
    (api.sendCommand as any).mockImplementation(async (_t: unknown, method: string) => {
      if (method === 'HeapProfiler.takeHeapSnapshot') {
        sessions.onEvent(1, 'HeapProfiler.addHeapSnapshotChunk', { chunk: 'abc' });
        sessions.onEvent(1, 'HeapProfiler.addHeapSnapshotChunk', { chunk: 'de' });
      }
      return {};
    });
    const r = await sessions.snapshot(1, 'req');
    expect(r).toEqual({ bytes: 5, chunks: 2 });
    expect(events.filter((e) => e.event === 'snapshot-chunk')).toHaveLength(2);
    sessions.onEvent(1, 'HeapProfiler.addHeapSnapshotChunk', { chunk: 'late' });
    expect(events.filter((e) => e.event === 'snapshot-chunk')).toHaveLength(2);
  });

  it('adds then removes the instrumentation script and reloads each time', async () => {
    const { sessions, calls } = setup();
    await sessions.attach(1);
    await sessions.instrument(1, true);
    expect(calls.some(([m]) => m === 'Page.addScriptToEvaluateOnNewDocument')).toBe(true);
    await sessions.instrument(1, false);
    expect(calls.find(([m]) => m === 'Page.removeScriptToEvaluateOnNewDocument')?.[1]).toEqual({ identifier: 'script-1' });
    expect(calls.filter(([m]) => m === 'Page.reload')).toHaveLength(2);
  });

  it('emits detached and forgets the session', async () => {
    const { sessions, events } = setup();
    await sessions.attach(1);
    sessions.onDetach(1, 'canceled_by_user');
    expect(events).toContainEqual({ event: 'detached', tabId: 1, reason: 'canceled_by_user' });
    await expect(sessions.gc(1)).rejects.toMatchObject({ code: 'NOT_ATTACHED' });
  });

  it('needs the optional cookies permission and never returns values', async () => {
    await expect(setup().sessions.cookies('https://a.test')).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
    const { cookies } = await setup({ cookiePermission: true }).sessions.cookies('https://a.test');
    expect(JSON.stringify(cookies)).not.toContain('secret-value');
    expect(cookies[0]).toMatchObject({ name: 'sid', bytes: 3 + 12, httpOnly: true });
  });

  it('finds Nuxt plugins on the heap, resolves their script URLs and releases what it created', async () => {
    const { sessions, api, calls } = setup();
    await sessions.attach(1);
    const loc = (scriptId: string, lineNumber: number, columnNumber: number) => ({ internalProperties: [{ name: '[[FunctionLocation]]', value: { value: { scriptId, lineNumber, columnNumber } } }] });
    (api.sendCommand as any).mockImplementation(async (_t: any, method: string, params: any) => {
      calls.push([method, params]);
      if (method === 'Debugger.enable') {
        sessions.onEvent(1, 'Debugger.scriptParsed', { scriptId: '7', url: 'https://shop.example/_nuxt/entry.js' });
        sessions.onEvent(1, 'Debugger.scriptParsed', { scriptId: '8', url: '' });
        return {};
      }
      if (method === 'Runtime.evaluate') return { result: { objectId: 'proto' } };
      if (method === 'Runtime.queryObjects') return { objects: { objectId: 'all' } };
      if (method === 'Runtime.callFunctionOn' && params.objectId === 'all') return { result: { objectId: 'plugins' } };
      if (method === 'Runtime.callFunctionOn') {
        const item = (name: string) => ({ name, parallel: false, dependsOn: [], env: null, registersHooks: false, text: `function ${name}(){}`, textComplete: true });
        return { result: { value: { total: 3, items: [item('zeta'), item(''), item('alpha')] } } };
      }
      if (method === 'Runtime.getProperties' && params.objectId === 'plugins') {
        return { result: [0, 1, 2].map((i) => ({ name: String(i), value: { objectId: `fn${i}` } })).concat([{ name: 'length', value: {} as any }]) };
      }
      if (method === 'Runtime.getProperties') return params.objectId === 'fn0' ? loc('7', 9, 4) : params.objectId === 'fn1' ? loc('8', 0, 0) : {};
      return {};
    });

    const r = await sessions.nuxtPlugins(1);

    expect(r.truncated).toBe(false);
    expect(r.plugins.map((p) => p.name)).toEqual(['(anonymous)', 'alpha', 'zeta']);
    expect(r.plugins.find((p) => p.name === 'zeta')!.location).toEqual({ url: 'https://shop.example/_nuxt/entry.js', line: 10, column: 5 });
    expect(r.plugins.find((p) => p.name === '(anonymous)')!.location).toBeNull();
    expect(r.plugins.find((p) => p.name === 'alpha')!.location).toBeNull();
    expect(calls.map(([m]) => m).slice(-2)).toEqual(['Runtime.releaseObjectGroup', 'Debugger.disable']);
  });

  it('needs the debugger for Nuxt plugins', async () => {
    await expect(setup().sessions.nuxtPlugins(1)).rejects.toMatchObject({ code: 'NOT_ATTACHED' });
  });
});
