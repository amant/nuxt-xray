import { describe, expect, it, vi } from 'vitest';
import type { InventoryResult, PageSample } from '../../../src/shared/diag-protocol';
import type { DebuggerMetrics, SwCommandMap } from '../../../src/shared/sw-protocol';
import { HeapClient, type WorkerLike } from '../../../src/panel/diag/heapClient';
import { NetworkCollector, type HarLikeEntry } from '../../../src/panel/diag/network';
import { buildReport, exportReport, renderCsv, renderHtml } from '../../../src/panel/diag/report';
import { createDiagStore, type DiagEnv } from '../../../src/panel/diag/store';
import { SwClient, type PortLike } from '../../../src/panel/diag/swClient';

const MB = 1024 * 1024;

const sample = (over: Partial<PageSample> = {}): PageSample => ({
  t: Date.now(),
  perfNow: 0,
  url: 'https://shop.example/cart?token=SECRET123',
  route: '/cart',
  visibility: 'visible',
  performanceMemory: { used: 10 * MB, total: 20 * MB, limit: 100 * MB },
  uaMemory: null,
  longTasks: { count: 0, busyMs: 0, maxMs: 0, intervalMs: 1000 },
  instrumentation: null,
  events: [],
  cursor: 1,
  ...over,
});

const inventory = (leaky: number): InventoryResult => ({
  t: Date.now(),
  apps: 1,
  accessible: true,
  instanceCount: 3,
  truncated: false,
  components: [
    { key: 'Leaky', name: 'Leaky', anonymous: false, active: 0, totalObserved: leaky, detached: 0, unmounted: 0, suspectedRetained: 0, retainedAfterGc: leaky, collected: 0, preexisting: 0, effects: leaky, domNodes: 0, firstMount: null, lastUnmount: null },
    { key: 'Healthy', name: 'Healthy', anonymous: false, active: 1, totalObserved: 4, detached: 0, unmounted: 0, suspectedRetained: 0, retainedAfterGc: 0, collected: 3, preexisting: 0, effects: 1, domNodes: 4, firstMount: null, lastUnmount: null },
  ],
  instances: [],
  footprints: null,
  attachedDomNodes: 100,
  sharedTotalBytes: null,
  notes: [],
});

const metrics = (taskDuration: number, timestamp: number, heapUsed = 12 * MB): DebuggerMetrics => ({
  heapUsed,
  heapTotal: heapUsed * 2,
  taskDuration,
  scriptDuration: 0,
  layoutDuration: 0,
  recalcStyleDuration: 0,
  nodes: 500,
  documents: 1,
  jsEventListeners: 40,
  timestamp,
});

function makeEnv(opts: { metrics?: DebuggerMetrics[]; failSample?: boolean; leaks?: number[] } = {}) {
  const calls: string[] = [];
  const queue = [...(opts.metrics ?? [])];
  const leaks = [...(opts.leaks ?? [])];
  let fail = !!opts.failSample;
  const store = { cfg: null as unknown };
  const env: DiagEnv = {
    bridge: {
      async send(cmd: string) {
        calls.push(`page:${cmd}`);
        if (fail) return { ok: false, error: { code: 'X', message: 'runtime missing' } };
        switch (cmd) {
          case 'DIAG_SAMPLE':
            return { ok: true, data: sample() };
          case 'DIAG_CAPABILITIES':
            return { ok: true, data: { performanceMemory: true, longTasks: true, instrumentation: false, vue: { detected: true, apps: 1, version: '3.5', nuxt: true, ssrHydrated: true, instancesAccessible: true, discoveredVia: [] } } };
          case 'DIAG_INVENTORY':
            return { ok: true, data: inventory(leaks.length ? leaks[0]! : 0) };
          case 'DIAG_GC_PROBE':
            return { ok: true, data: { checked: 3, collected: 0, retained: 3, retainedByComponent: [{ name: 'Leaky', count: 3 }] } };
          case 'DIAG_INSTRUMENTATION':
            return { ok: true, data: null };
          default:
            return { ok: true, data: {} };
        }
      },
    } as never,
    sw: {
      async call<C extends keyof SwCommandMap>(cmd: C) {
        calls.push(`sw:${cmd}`);
        if (cmd === 'metrics') return (queue.length > 1 ? queue.shift()! : queue[0] ?? metrics(0, 0)) as never;
        if (cmd === 'status') return { attached: false, instrumented: false } as never;
        return {} as never;
      },
      snapshot: async () => ({ bytes: 0, chunks: 0 }),
      onEvent: () => () => undefined,
    },
    heap: null,
    network: null,
    getOrigin: async () => 'https://shop.example',
    getUrl: async () => 'https://shop.example/cart?token=SECRET123',
    loadConfig: async () => null,
    saveConfig: async (c) => void (store.cfg = c),
    requestPermissions: async () => true,
    download: vi.fn(),
    sleep: async () => undefined,
  };
  return { env, calls, setFail: (v: boolean) => (fail = v), leaks, saved: store };
}

describe('diag store', () => {
  it('computes main-thread busy % from task time deltas when the debugger is attached', async () => {
    const { env } = makeEnv({ metrics: [metrics(1.0, 100), metrics(1.5, 101), metrics(1.6, 102)] });
    const d = createDiagStore(env);
    await d.init();
    await d.enableDeep();
    await d.tickOnce();
    await d.tickOnce();
    await d.tickOnce();
    const pts = d.series.cpuBusy.all().map((p) => p.v);
    expect(pts[0]).toBeNull(); // no previous sample yet
    expect(pts[1]).toBeCloseTo(50, 5);
    expect(pts[2]).toBeCloseTo(10, 5);
    expect(d.state.heapSource).toBe('debugger');
  });

  it('falls back to the long-task proxy and performance.memory without the debugger', async () => {
    const { env } = makeEnv();
    const d = createDiagStore(env);
    await d.init();
    await d.tickOnce();
    expect(d.state.heapSource).toBe('performance.memory');
    expect(d.series.heap.stats().current).toBe(10 * MB);
    expect(d.series.cpuBusy.stats().current).toBe(0);
    expect(d.series.nodesInMemory.stats().current).toBeNull();
  });

  it('records gaps, not zeros, when the page runtime does not answer', async () => {
    const h = makeEnv();
    const d = createDiagStore(h.env);
    await d.init();
    await d.tickOnce();
    h.setFail(true);
    await d.tickOnce();
    const heap = d.series.heap.all().map((p) => p.v);
    expect(heap).toEqual([10 * MB, null]);
    expect(d.state.runtimeOk).toBe(false);
  });

  it('runs the GC probe in order: scan, gc, probe, scan', async () => {
    const h = makeEnv({ metrics: [metrics(1, 1)] });
    const d = createDiagStore(h.env);
    await d.init();
    await d.enableDeep();
    h.calls.length = 0;
    const probe = await d.runGc();
    expect(probe?.retained).toBe(3);
    const order = h.calls.filter((c) => /INVENTORY|sw:gc|GC_PROBE/.test(c));
    expect(order).toEqual(['page:DIAG_INVENTORY', 'sw:gc', 'page:DIAG_GC_PROBE', 'page:DIAG_INVENTORY']);
  });

  it('never rates a single observation, and flags growth that persists after GC', async () => {
    const h = makeEnv({ metrics: [metrics(1, 1)] });
    const d = createDiagStore(h.env);
    await d.init();
    await d.enableDeep();
    h.leaks.push(0);
    await d.startBaseline(true);
    expect(d.state.result?.overall).toBe('unknown');
    for (const n of [2, 4, 6, 8]) {
      h.leaks[0] = n;
      await d.markCycle(true);
    }
    const f = d.state.result?.findings.find((x) => x.subject === 'Leaky');
    expect(f?.risk).toBe('high');
    expect(d.state.result?.findings.find((x) => x.subject === 'Healthy')?.risk ?? 'low').not.toBe('high');
  });

  it('reports an unavailable debugger instead of throwing', async () => {
    const h = makeEnv();
    h.env.sw = null;
    const d = createDiagStore(h.env);
    expect(await d.enableDeep()).toBe(false);
    expect(d.state.debugger.status).toBe('error');
    expect(await d.runGc()).toBeNull();
  });

  it('persists leak thresholds and recomputes', async () => {
    const h = makeEnv();
    const d = createDiagStore(h.env);
    await d.updateConfig({ minCycles: 5 });
    expect(d.state.config.minCycles).toBe(5);
    expect((h.saved.cfg as { minCycles: number }).minCycles).toBe(5);
  });
});

describe('report', () => {
  const har = (url: string, over: Partial<HarLikeEntry['response']> = {}): HarLikeEntry => ({
    startedDateTime: new Date().toISOString(),
    time: 120,
    request: { method: 'GET', url },
    response: { status: 200, content: { size: 100, mimeType: 'text/html' }, _transferSize: 500, ...over },
    _resourceType: 'fetch',
  });

  it('strips query strings and never includes secrets or storage values', async () => {
    const h = makeEnv({ metrics: [metrics(1, 1)] });
    const d = createDiagStore(h.env);
    await d.init();
    d.net.value.add(har('https://shop.example/api/cart?token=SECRET123&session=ABC'));
    await d.tickOnce();
    const json = exportReport(d, 'json', { stripQueries: true, includeRequests: true });
    expect(json.content).not.toContain('SECRET123');
    expect(json.content).not.toContain('session=ABC');
    const r = buildReport(d);
    expect(r.limitations.length).toBeGreaterThan(3);
    expect(r.metrics.find((m) => m.metric.startsWith('Main-thread') || m.metric.startsWith('Long-task'))?.provenance).toBe('inferred');
    expect(r.metrics.find((m) => m.metric === 'JS heap (current)')?.provenance).toBe('measured');
  });

  it('escapes HTML and neutralises CSV formulas', async () => {
    const h = makeEnv();
    const d = createDiagStore(h.env);
    await d.init();
    d.addMarker('<img src=x onerror=alert(1)>');
    d.addMarker('=HYPERLINK("http://evil")');
    const r = buildReport(d);
    expect(renderHtml(r)).not.toContain('<img src=x');
    const csv = renderCsv(r);
    expect(csv).toContain("'=HYPERLINK");
  });
});

describe('network collector', () => {
  it('classifies third parties, duplicates and failures', () => {
    const c = new NetworkCollector('https://shop.example');
    const e = (url: string, status = 200, type = 'fetch'): HarLikeEntry => ({
      startedDateTime: new Date().toISOString(),
      time: 50,
      request: { method: 'GET', url },
      response: { status, _transferSize: 1000, content: { size: 2000 } },
      _resourceType: type,
    });
    c.add(e('https://shop.example/a.js?token=abc123', 200, 'script'));
    c.add(e('https://cdn.other.com/lib.js', 200, 'script'));
    c.add(e('https://shop.example/api', 200));
    c.add(e('https://shop.example/api', 200));
    c.add(e('https://shop.example/missing', 404));
    const s = c.stats();
    expect(s.count).toBe(5);
    expect(s.thirdPartyCount).toBe(1);
    expect(s.failed).toBe(1);
    expect(s.duplicates[0]).toMatchObject({ url: 'https://shop.example/api', count: 2 });
    expect(s.byType.find((t) => t.type === 'script')?.count).toBe(2);
    expect(c.all()[0]!.url).not.toContain('abc123');
  });
});

describe('SwClient', () => {
  function fakePort() {
    const msg: Array<(m: unknown) => void> = [];
    const dis: Array<() => void> = [];
    const sent: unknown[] = [];
    const port: PortLike = {
      postMessage: (m) => sent.push(m),
      onMessage: { addListener: (cb) => msg.push(cb) },
      onDisconnect: { addListener: (cb) => dis.push(cb) },
      disconnect: () => undefined,
    };
    return { port, sent, emit: (m: unknown) => msg.forEach((f) => f(m)), drop: () => dis.forEach((f) => f()) };
  }

  it('correlates responses, streams snapshot chunks and surfaces error codes', async () => {
    const p = fakePort();
    const c = new SwClient(() => p.port, 7);
    const call = c.call('status');
    const req = p.sent[0] as { id: number };
    p.emit({ id: req.id, ok: true, data: { attached: true, instrumented: false } });
    await expect(call).resolves.toEqual({ attached: true, instrumented: false });

    const chunks: string[] = [];
    const snap = c.snapshot((x) => chunks.push(x));
    const sreq = p.sent[1] as { id: number; args: { requestId: string } };
    p.emit({ event: 'snapshot-chunk', tabId: 7, requestId: sreq.args.requestId, chunk: 'a' });
    p.emit({ event: 'snapshot-chunk', tabId: 8, requestId: sreq.args.requestId, chunk: 'other tab' });
    p.emit({ event: 'snapshot-chunk', tabId: 7, requestId: sreq.args.requestId, chunk: 'b' });
    p.emit({ id: sreq.id, ok: true, data: { bytes: 2, chunks: 2 } });
    await snap;
    expect(chunks).toEqual(['a', 'b']);

    const bad = c.call('gc');
    p.emit({ id: (p.sent[2] as { id: number }).id, ok: false, error: { code: 'NOT_ATTACHED', message: 'no' } });
    await expect(bad).rejects.toMatchObject({ code: 'NOT_ATTACHED' });
  });

  it('rejects pending calls when the worker restarts and reconnects lazily', async () => {
    const ports = [fakePort(), fakePort()];
    let n = 0;
    const c = new SwClient(() => ports[n++]!.port, 1);
    const pending = c.call('metrics');
    ports[0]!.drop();
    await expect(pending).rejects.toMatchObject({ code: 'DISCONNECTED' });
    void c.call('metrics').catch(() => undefined);
    expect(n).toBe(2);
  });
});

describe('HeapClient', () => {
  it('streams chunks to the worker and resolves with the analysis', async () => {
    const received: Array<{ type: string }> = [];
    const w: WorkerLike = {
      onmessage: null,
      onerror: null,
      terminate: () => undefined,
      postMessage(m) {
        received.push(m);
        if (m.type === 'end') queueMicrotask(() => w.onmessage?.({ data: { type: 'analysis', analysis: { ok: 1 } as never } }));
      },
    };
    const c = new HeapClient(() => w);
    const res = await c.analyze({ id: 'a', label: 'A' }, async (push) => {
      push('{"snap');
      push('shot":{}}');
    });
    expect(res).toEqual({ ok: 1 });
    expect(received.map((m) => m.type)).toEqual(['begin', 'chunk', 'chunk', 'end']);
  });

  it('cancels the worker and rejects when the feed fails', async () => {
    const types: string[] = [];
    const w: WorkerLike = { onmessage: null, onerror: null, terminate: () => undefined, postMessage: (m) => void types.push(m.type) };
    const c = new HeapClient(() => w);
    await expect(c.analyze({ id: 'a', label: 'A' }, async () => Promise.reject(new Error('debugger detached')))).rejects.toThrow('debugger detached');
    expect(types).toContain('cancel');
  });
});
