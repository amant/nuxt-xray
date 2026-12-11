import { reactive, shallowRef } from 'vue';
import type { HeapSnapshotAnalysis, SnapshotComparison } from '../../analysis/heap/types';
import type { Bridge } from '../../bridge/client';
import type {
  GcProbeResult,
  InstrumentationSnapshot,
  InventoryResult,
  PageCapabilities,
  PageSample,
  ResourceSummary,
  StorageSummary,
  TimelineEvent,
} from '../../shared/diag-protocol';
import { measured, type Measure } from '../../shared/measure';
import type { CommandMap } from '../../shared/protocol';
import type { CookieMeta, DebuggerMetrics, SwCommandMap } from '../../shared/sw-protocol';
import {
  analyzeLeaks,
  DEFAULT_LEAK_CONFIG,
  type CycleObservation,
  type InvestigationResult,
  type LeakConfig,
  type SnapshotEvidence,
} from './leakEngine';
import { NetworkCollector, type HarLikeEntry } from './network';
import { Series } from './series';

export type DiagView = 'overview' | 'components' | 'memory' | 'cpu' | 'network' | 'resources' | 'storage' | 'timeline' | 'reports';

export interface DiagEnv {
  bridge: Bridge;
  /** `null` when the extension service worker (and therefore deep inspection) is unavailable. */
  sw: {
    call<C extends keyof SwCommandMap>(cmd: C, args?: SwCommandMap[C]['req'], timeoutMs?: number): Promise<SwCommandMap[C]['res']>;
    snapshot(onChunk: (chunk: string) => void, onProgress?: (done: number, total: number) => void): Promise<{ bytes: number; chunks: number }>;
    onEvent(cb: (e: import('../../shared/sw-protocol').SwEvent) => void): () => void;
  } | null;
  heap: {
    analyze(
      meta: { id: string; label: string },
      feed: (push: (chunk: string) => void) => Promise<unknown>,
      onProgress?: (phase: string, fraction: number) => void,
    ): Promise<HeapSnapshotAnalysis>;
    compare(a: HeapSnapshotAnalysis, b: HeapSnapshotAnalysis): Promise<SnapshotComparison>;
  } | null;
  network: {
    onRequestFinished(cb: (e: HarLikeEntry) => void): () => void;
    getHAR(): Promise<HarLikeEntry[]>;
  } | null;
  getOrigin(): Promise<string | null>;
  getUrl(): Promise<string | null>;
  loadConfig(): Promise<Partial<LeakConfig> | null>;
  saveConfig(cfg: LeakConfig): Promise<void>;
  requestPermissions(req: { permissions?: string[]; origins?: string[] }): Promise<boolean>;
  download(filename: string, mime: string, content: string): void;
  sleep?(ms: number): Promise<void>;
}

export interface DebuggerState {
  status: 'off' | 'attaching' | 'on' | 'error';
  error: string;
  instrumented: boolean;
}

export interface SnapshotEntry {
  id: string;
  label: string;
  analysis: HeapSnapshotAnalysis;
  /** Heap bytes reported by the debugger right before the snapshot. */
  heapBefore: number | null;
}

export const SERIES_KEYS = [
  'heap',
  'uaMemory',
  'attachedNodes',
  'nodesInMemory',
  'jsListeners',
  'cpuBusy',
  'longTaskMs',
  'instances',
  'reqPerSec',
  'netBytesPerSec',
] as const;
export type SeriesKey = (typeof SERIES_KEYS)[number];

const EVENT_CAP = 1500;
const MAX_SNAPSHOTS = 6;
const INVENTORY_EVERY = 5;
const SLOW_TICK_EVERY = 10;
export const WINDOW_POINTS = 60;

export function createDiagStore(env: DiagEnv) {
  const state = reactive({
    view: 'overview' as DiagView,
    running: false,
    paused: false,
    visible: true,
    intervalMs: 1000,
    startedAt: null as number | null,
    tick: 0,
    origin: null as string | null,
    url: null as string | null,
    runtimeOk: true,
    errors: [] as Array<{ time: number; where: string; message: string }>,

    capabilities: null as PageCapabilities | null,
    sample: null as PageSample | null,
    metrics: null as DebuggerMetrics | null,
    inventory: null as InventoryResult | null,
    footprintBusy: false,
    resources: null as ResourceSummary | null,
    storage: null as StorageSummary | null,
    cookies: null as CookieMeta[] | null,
    cookiesError: '',
    instrumentation: null as InstrumentationSnapshot | null,
    heapSource: null as 'debugger' | 'performance.memory' | null,

    debugger: { status: 'off', error: '', instrumented: false } as DebuggerState,

    events: [] as TimelineEvent[],
    config: { ...DEFAULT_LEAK_CONFIG } as LeakConfig,

    investigation: { active: false, observations: [] as CycleObservation[], busy: false, step: '' },
    result: null as InvestigationResult | null,
    gcProbe: null as (GcProbeResult & { heapBefore: number | null; heapAfter: number | null }) | null,

    snapshots: [] as SnapshotEntry[],
    comparisons: [] as SnapshotComparison[],
    snapshotBusy: false,
    snapshotProgress: '',

    netVersion: 0,
    toast: '',
  });

  const series = Object.fromEntries(SERIES_KEYS.map((k) => [k, new Series()])) as Record<SeriesKey, Series>;
  const net = shallowRef(new NetworkCollector(''));
  let localSeq = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let ticking = false;
  let tickNo = 0;
  let cursor = 0;
  let prevMetrics: DebuggerMetrics | null = null;
  let offNet: (() => void) | undefined;
  let offSw: (() => void) | undefined;
  let lastNetCount = 0;
  let lastNetBytes = 0;
  let lastWarnAt = 0;
  let lastSpikeAt = 0;
  let toastTimer: ReturnType<typeof setTimeout> | undefined;
  const sleep = env.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = () => Date.now();

  /* ----------------------------- plumbing ----------------------------- */

  const toast = (m: string) => {
    state.toast = m;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (state.toast = ''), 4000);
  };
  const fail = (where: string, message: string) => {
    state.errors.unshift({ time: now(), where, message });
    if (state.errors.length > 50) state.errors.length = 50;
  };
  const addEvent = (kind: TimelineEvent['kind'], label: string, extra: Partial<TimelineEvent> = {}) => {
    state.events.push({ seq: --localSeq, t: now(), kind, label, ...extra });
    if (state.events.length > EVENT_CAP) state.events.splice(0, state.events.length - EVENT_CAP);
  };

  async function page<C extends keyof CommandMap>(cmd: C, payload: CommandMap[C]['req'] = {} as never): Promise<CommandMap[C]['res'] | null> {
    const r = await env.bridge.send(cmd, payload);
    if (r.ok) {
      state.runtimeOk = true;
      return r.data;
    }
    state.runtimeOk = false;
    fail(cmd, r.error.message);
    return null;
  }

  async function sw<C extends keyof SwCommandMap>(cmd: C, args: SwCommandMap[C]['req'] = {} as never): Promise<SwCommandMap[C]['res'] | null> {
    if (!env.sw) return null;
    try {
      return await env.sw.call(cmd, args);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if ((e as { code?: string }).code === 'NOT_ATTACHED') markDebuggerOff('The debugger session ended.');
      fail(`sw:${cmd}`, msg);
      throw e;
    }
  }

  function markDebuggerOff(reason: string) {
    if (state.debugger.status !== 'off') addEvent('marker', `Deep inspection ended: ${reason}`);
    state.debugger = { status: 'off', error: '', instrumented: false };
    prevMetrics = null;
  }

  /* ------------------------------ config ------------------------------ */

  async function init() {
    state.origin = await env.getOrigin();
    state.url = await env.getUrl();
    net.value.setOrigin(state.origin ?? '');
    const saved = await env.loadConfig();
    if (saved) state.config = { ...DEFAULT_LEAK_CONFIG, ...saved };
    if (env.sw) {
      offSw = env.sw.onEvent((e) => {
        if (e.event === 'detached') markDebuggerOff(e.reason === 'canceled_by_user' ? 'the debugger banner was dismissed' : e.reason);
      });
      try {
        const s = await env.sw.call('status');
        if (s.attached) state.debugger = { status: 'on', error: '', instrumented: s.instrumented };
      } catch {
        /* service worker not reachable yet */
      }
    }
  }

  async function updateConfig(patch: Partial<LeakConfig>) {
    state.config = { ...state.config, ...patch };
    await env.saveConfig(state.config);
    recompute();
  }
  async function resetConfig() {
    state.config = { ...DEFAULT_LEAK_CONFIG };
    await env.saveConfig(state.config);
    recompute();
  }

  /* ------------------------------ sampling ------------------------------ */

  const heapMeasure = (sample: PageSample | null, metrics: DebuggerMetrics | null): Measure | null => {
    if (metrics) return measured(metrics.heapUsed, 'bytes', 'chrome.debugger Runtime.getHeapUsage', { scope: 'V8 heap of the inspected tab main frame' });
    if (sample?.performanceMemory) {
      return measured(sample.performanceMemory.used, 'bytes', 'performance.memory (deprecated)', {
        confidence: 'medium',
        note: 'Quantised and coarse unless Chrome runs with precise memory info. Enable deep inspection for exact values.',
      });
    }
    return null;
  };

  async function tickOnce() {
    if (ticking) return;
    ticking = true;
    try {
      tickNo++;
      const t = now();
      const sample = await page('DIAG_SAMPLE', { cursor });
      if (!sample) {
        for (const k of ['heap', 'cpuBusy', 'longTaskMs'] as SeriesKey[]) series[k].push(t, null);
        state.tick++;
        return;
      }
      cursor = sample.cursor;
      state.sample = sample;
      state.url = sample.url;
      for (const ev of sample.events) state.events.push(ev);
      if (state.events.length > EVENT_CAP) state.events.splice(0, state.events.length - EVENT_CAP);
      state.instrumentation = sample.instrumentation ?? state.instrumentation;

      let metrics: DebuggerMetrics | null = null;
      if (state.debugger.status === 'on') {
        try {
          metrics = await sw('metrics');
        } catch {
          metrics = null;
        }
      }
      state.metrics = metrics;
      state.heapSource = metrics ? 'debugger' : sample.performanceMemory ? 'performance.memory' : null;
      const heap = heapMeasure(sample, metrics);
      series.heap.push(t, heap?.value ?? null);
      series.uaMemory.push(t, sample.uaMemory?.bytes ?? null);
      series.nodesInMemory.push(t, metrics?.nodes ?? null);
      series.jsListeners.push(t, metrics?.jsEventListeners ?? null);
      series.longTaskMs.push(t, sample.longTasks ? sample.longTasks.busyMs : null);

      // CPU: browser task time per wall time when the debugger is attached, otherwise the long-task proxy.
      let busy: number | null = null;
      if (metrics && prevMetrics && metrics.taskDuration !== null && prevMetrics.taskDuration !== null && metrics.timestamp !== null && prevMetrics.timestamp !== null) {
        const dt = metrics.timestamp - prevMetrics.timestamp;
        if (dt > 0) busy = Math.min(100, Math.max(0, ((metrics.taskDuration - prevMetrics.taskDuration) / dt) * 100));
      } else if (!metrics && sample.longTasks && sample.longTasks.intervalMs > 0) {
        busy = Math.min(100, (sample.longTasks.busyMs / sample.longTasks.intervalMs) * 100);
      }
      prevMetrics = metrics;
      series.cpuBusy.push(t, busy);
      if (busy !== null && busy >= state.config.cpuHigh * 100 && t - lastSpikeAt > 10_000) {
        lastSpikeAt = t;
        addEvent('cpu-spike', `Main thread ${Math.round(busy)}% busy`, { value: busy });
      }
      warnOnHeap(t);

      const stats = net.value.stats(1);
      series.reqPerSec.push(t, Math.max(0, stats.count - lastNetCount) / (state.intervalMs / 1000));
      series.netBytesPerSec.push(t, Math.max(0, stats.transferBytes - lastNetBytes) / (state.intervalMs / 1000));
      lastNetCount = stats.count;
      lastNetBytes = stats.transferBytes;

      if (tickNo === 1 || tickNo % INVENTORY_EVERY === 0) await refreshInventory(false);
      if (tickNo % SLOW_TICK_EVERY === 0 && (state.view === 'resources' || state.view === 'storage')) {
        await (state.view === 'resources' ? refreshResources() : refreshStorage());
      }
      state.tick++;
    } finally {
      ticking = false;
    }
  }

  function warnOnHeap(t: number) {
    const pts = series.heap.window(WINDOW_POINTS);
    const st = series.heap.stats(WINDOW_POINTS);
    if (st.trend !== 'rising' || pts.length < 20 || st.min === null || st.current === null) return;
    if (st.current > st.min * 1.5 && t - lastWarnAt > 60_000) {
      lastWarnAt = t;
      addEvent('memory-warning', 'Heap keeps rising', {
        detail: 'Heap grew more than 50% within the observation window. Growth alone is not proof of a leak: run a cycle investigation with GC.',
      });
    }
  }

  function schedule() {
    clearTimeout(timer);
    if (!state.running || state.paused || !state.visible) return;
    timer = setTimeout(async () => {
      await tickOnce();
      schedule();
    }, state.intervalMs);
  }

  /* ------------------------------ lifecycle ------------------------------ */

  async function start() {
    if (state.running) return;
    state.running = true;
    state.paused = false;
    state.startedAt = now();
    tickNo = 0;
    if (env.network) {
      offNet?.();
      offNet = env.network.onRequestFinished((e) => {
        net.value.add(e);
        state.netVersion++;
      });
      try {
        for (const e of await env.network.getHAR()) net.value.add(e);
      } catch {
        /* HAR unavailable */
      }
    }
    state.capabilities = await page('DIAG_CAPABILITIES');
    addEvent('marker', 'Monitoring started');
    await tickOnce();
    schedule();
  }

  function pause() {
    state.paused = true;
    clearTimeout(timer);
  }
  function resume() {
    state.paused = false;
    schedule();
  }
  async function stop() {
    state.running = false;
    state.paused = false;
    clearTimeout(timer);
    offNet?.();
    offNet = undefined;
    await page('DIAG_STOP');
    addEvent('marker', 'Monitoring stopped');
  }
  async function reset() {
    for (const k of SERIES_KEYS) series[k].clear();
    net.value.clear();
    lastNetCount = lastNetBytes = 0;
    state.events = [];
    state.inventory = null;
    state.investigation = { active: false, observations: [], busy: false, step: '' };
    state.result = null;
    state.gcProbe = null;
    state.snapshots = [];
    state.comparisons = [];
    state.netVersion++;
    cursor = 0;
    await page('DIAG_RESET');
    state.tick++;
  }
  function setInterval_(ms: number) {
    state.intervalMs = Math.max(250, Math.min(60_000, Math.round(ms)));
    schedule();
  }
  function setVisible(v: boolean) {
    state.visible = v;
    if (v) schedule();
    else clearTimeout(timer);
  }
  async function onPageNavigated() {
    for (const k of SERIES_KEYS) series[k].push(now(), null);
    state.inventory = null;
    state.capabilities = null;
    prevMetrics = null;
    cursor = 0;
    state.origin = await env.getOrigin();
    state.url = await env.getUrl();
    net.value.setOrigin(state.origin ?? '');
    addEvent('navigation', `Navigated to ${state.url ? new URL(state.url).pathname : 'a new page'}`);
    if (state.running) state.capabilities = await page('DIAG_CAPABILITIES');
    state.tick++;
  }

  /* ------------------------------ data views ------------------------------ */

  async function refreshInventory(footprint: boolean) {
    if (footprint) state.footprintBusy = true;
    try {
      const inv = await page('DIAG_INVENTORY', { footprint });
      if (!inv) return null;
      state.inventory = footprint ? inv : { ...inv, footprints: state.inventory?.footprints ?? null, sharedTotalBytes: state.inventory?.sharedTotalBytes ?? null };
      series.instances.push(inv.t, inv.accessible ? inv.components.reduce((a, c) => a + c.active, 0) : null);
      series.attachedNodes.push(inv.t, inv.attachedDomNodes);
      return inv;
    } finally {
      state.footprintBusy = false;
    }
  }
  async function refreshResources() {
    state.resources = await page('DIAG_RESOURCES');
  }
  async function refreshStorage() {
    state.storage = await page('DIAG_STORAGE');
  }
  async function refreshCapabilities() {
    state.capabilities = await page('DIAG_CAPABILITIES');
  }

  async function loadCookies(): Promise<void> {
    state.cookiesError = '';
    if (!state.origin) return;
    const granted = await env.requestPermissions({ permissions: ['cookies'], origins: [`${state.origin}/*`] });
    if (!granted) {
      state.cookiesError = 'Permission not granted. Cookie metadata (names, sizes, flags - never values) needs the optional cookies permission.';
      return;
    }
    try {
      const r = await sw('cookies', { url: state.origin });
      state.cookies = r?.cookies ?? null;
    } catch (e) {
      state.cookiesError = e instanceof Error ? e.message : String(e);
    }
  }

  /* -------------------------- deep inspection -------------------------- */

  async function enableDeep(): Promise<boolean> {
    if (!env.sw) {
      state.debugger = { status: 'error', error: 'The extension service worker is not available.', instrumented: false };
      return false;
    }
    state.debugger = { status: 'attaching', error: '', instrumented: false };
    try {
      await env.sw.call('attach');
      state.debugger = { status: 'on', error: '', instrumented: false };
      addEvent('marker', 'Deep inspection enabled (chrome.debugger attached)');
      return true;
    } catch (e) {
      state.debugger = { status: 'error', error: e instanceof Error ? e.message : String(e), instrumented: false };
      return false;
    }
  }
  async function disableDeep() {
    try {
      await env.sw?.call('detach');
    } catch {
      /* ignore */
    }
    markDebuggerOff('stopped by the user');
  }
  async function setInstrumentation(enable: boolean) {
    if (state.debugger.status !== 'on') {
      if (!(await enableDeep())) return;
    }
    try {
      const r = await sw('instrument', { enable });
      state.debugger = { ...state.debugger, instrumented: !!r?.instrumented };
      addEvent('marker', enable ? 'Reloaded with instrumentation' : 'Reloaded without instrumentation');
      state.instrumentation = null;
    } catch {
      /* surfaced through errors */
    }
  }

  /** User-requested garbage collection, followed by a weak-reference probe of unmounted components. */
  async function runGc(): Promise<GcProbeResult | null> {
    if (state.debugger.status !== 'on') return null;
    await refreshInventory(false); // register unmounts that happened since the last scan
    const before = (await sw('metrics').catch(() => null))?.heapUsed ?? null;
    try {
      await sw('gc');
    } catch {
      return null;
    }
    await sleep(100);
    const probe = await page('DIAG_GC_PROBE');
    const after = (await sw('metrics').catch(() => null))?.heapUsed ?? null;
    await refreshInventory(false);
    if (probe) state.gcProbe = { ...probe, heapBefore: before, heapAfter: after };
    addEvent('marker', 'Garbage collection requested', { detail: probe ? `${probe.retained} of ${probe.checked} unmounted instances still reachable` : undefined });
    return probe;
  }

  /* ----------------------------- investigation ----------------------------- */

  const LINGER = (c: InventoryResult['components'][number]) => c.detached + c.unmounted + c.suspectedRetained + c.retainedAfterGc;

  async function captureObservation(gc: boolean): Promise<CycleObservation | null> {
    let gcApplied = false;
    if (gc && state.debugger.status === 'on') {
      state.investigation.step = 'Collecting garbage…';
      gcApplied = (await runGc()) !== null;
    } else {
      await refreshInventory(false);
    }
    state.investigation.step = 'Measuring…';
    const inv = state.inventory;
    const sample = await page('DIAG_SAMPLE', { cursor });
    if (sample) cursor = sample.cursor;
    let metrics: DebuggerMetrics | null = null;
    if (state.debugger.status === 'on') metrics = (await sw('metrics').catch(() => null)) ?? null;
    if (!inv) return null;
    const instr = sample?.instrumentation ?? (await page('DIAG_INSTRUMENTATION'));
    const comps: CycleObservation['components'] = {};
    for (const c of inv.components) {
      comps[c.key] = { name: c.name, active: c.active, lingering: LINGER(c), retainedAfterGc: c.retainedAfterGc, effects: c.effects, domNodes: c.domNodes };
    }
    const o: CycleObservation = {
      index: state.investigation.observations.length,
      t: now(),
      heap: heapMeasure(sample, metrics),
      gcApplied,
      attachedNodes: inv.attachedDomNodes,
      nodesInMemory: metrics?.nodes ?? null,
      components: comps,
      instrumentation: instr
        ? Object.fromEntries(
            instr.rows.map((r) => [
              `${r.kind}|${r.type}|${r.target}|${r.site}`,
              { label: `${r.kind} ${r.type}${r.target ? ` on ${r.target}` : ''}${r.site ? ` (${r.site})` : ''}`, kind: r.kind, live: r.live, registered: r.registered, removed: r.removed },
            ]),
          )
        : null,
    };
    return o;
  }

  async function runObservation(label: string, gc: boolean) {
    if (state.investigation.busy) return;
    state.investigation.busy = true;
    try {
      if (!state.running) await start();
      const o = await captureObservation(gc);
      if (!o) {
        toast('Could not read the component inventory. Is a Vue app mounted?');
        return;
      }
      state.investigation.observations.push(o);
      state.investigation.active = true;
      addEvent('marker', label, { value: o.index });
      recompute();
    } finally {
      state.investigation.busy = false;
      state.investigation.step = '';
    }
  }
  const startBaseline = (gc: boolean) => {
    state.investigation.observations = [];
    state.comparisons = [];
    return runObservation('Baseline recorded', gc);
  };
  const markCycle = (gc: boolean) => runObservation(`Cycle ${state.investigation.observations.length} recorded`, gc);
  function resetInvestigation() {
    state.investigation = { active: false, observations: [], busy: false, step: '' };
    state.result = null;
  }

  function evidence(): SnapshotEvidence[] {
    const out: SnapshotEvidence[] = [];
    state.comparisons.forEach((cmp, i) => {
      for (const c of cmp.components) {
        if (!c.newRetainedUnmounted && c.unmountedRetainedAfter <= c.unmountedRetainedBefore && c.selfFootprintAfter <= c.selfFootprintBefore) continue;
        out.push({
          comparison: i + 1,
          component: c.name,
          retainedDelta: c.selfFootprintAfter - c.selfFootprintBefore,
          instanceDelta: c.instancesAfter - c.instancesBefore,
          unmountedRetained: c.unmountedRetainedAfter,
          detachedNodesHeld: Math.max(0, c.detachedDomAfter - c.detachedDomBefore),
          pathSummary: c.examplePath?.summary ?? null,
        });
      }
    });
    return out;
  }

  function recompute() {
    state.result = state.investigation.observations.length ? analyzeLeaks(state.investigation.observations, state.config, evidence()) : null;
  }

  /* ----------------------------- heap snapshots ----------------------------- */

  async function takeSnapshot(label?: string): Promise<SnapshotEntry | null> {
    if (state.snapshotBusy) return null;
    if (state.debugger.status !== 'on' && !(await enableDeep())) return null;
    if (!env.sw || !env.heap) {
      fail('snapshot', 'Heap analysis is not available in this context.');
      return null;
    }
    state.snapshotBusy = true;
    const id = `s${state.snapshots.length + 1}-${now()}`;
    const name = label || `Snapshot ${state.snapshots.length + 1}`;
    try {
      state.snapshotProgress = 'Taking snapshot…';
      const heapBefore = (await sw('metrics').catch(() => null))?.heapUsed ?? null;
      const analysis = await env.heap.analyze(
        { id, label: name },
        (push) =>
          env.sw!.snapshot(push, (done, total) => {
            if (total) state.snapshotProgress = `Receiving snapshot ${Math.round((done / total) * 100)}%`;
          }),
        (phase, fraction) => (state.snapshotProgress = `Analysing (${phase}) ${Math.round(fraction * 100)}%`),
      );
      const entry: SnapshotEntry = { id, label: name, analysis, heapBefore };
      state.snapshots.push(entry);
      if (state.snapshots.length > MAX_SNAPSHOTS) state.snapshots.splice(0, state.snapshots.length - MAX_SNAPSHOTS);
      addEvent('heap-snapshot', `${name}: ${(analysis.totalSelfSize / 1024 / 1024).toFixed(1)} MB in ${analysis.nodeCount.toLocaleString()} objects`);
      return entry;
    } catch (e) {
      fail('snapshot', e instanceof Error ? e.message : String(e));
      toast(`Heap snapshot failed: ${e instanceof Error ? e.message : String(e)}`);
      return null;
    } finally {
      state.snapshotBusy = false;
      state.snapshotProgress = '';
    }
  }

  async function compareSnapshots(beforeId: string, afterId: string): Promise<SnapshotComparison | null> {
    const a = state.snapshots.find((s) => s.id === beforeId);
    const b = state.snapshots.find((s) => s.id === afterId);
    if (!a || !b || !env.heap) return null;
    try {
      const cmp = await env.heap.compare(a.analysis, b.analysis);
      state.comparisons.push(cmp);
      recompute();
      return cmp;
    } catch (e) {
      fail('compare', e instanceof Error ? e.message : String(e));
      return null;
    }
  }

  /* -------------------------------- misc -------------------------------- */

  function addMarker(label: string) {
    addEvent('marker', label || 'Marker');
  }
  function setView(v: DiagView) {
    state.view = v;
    if (v === 'resources' && !state.resources) void refreshResources();
    if (v === 'storage' && !state.storage) void refreshStorage();
  }
  function dispose() {
    clearTimeout(timer);
    clearTimeout(toastTimer);
    offNet?.();
    offSw?.();
  }

  return {
    state,
    series,
    net,
    init,
    start,
    pause,
    resume,
    stop,
    reset,
    setInterval: setInterval_,
    setVisible,
    onPageNavigated,
    tickOnce,
    refreshInventory,
    refreshResources,
    refreshStorage,
    refreshCapabilities,
    loadCookies,
    enableDeep,
    disableDeep,
    setInstrumentation,
    runGc,
    startBaseline,
    markCycle,
    resetInvestigation,
    takeSnapshot,
    compareSnapshots,
    updateConfig,
    resetConfig,
    addMarker,
    setView,
    dispose,
    env,
    toast,
    recompute,
  };
}

export type DiagStore = ReturnType<typeof createDiagStore>;
