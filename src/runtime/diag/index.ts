import {
  DEFAULT_DIAG_OPTIONS,
  INSTRUMENT_KEY,
  type DiagCommandMap,
  type DiagOptions,
  type InstrumentationSnapshot,
  type InventoryResult,
  type PageCapabilities,
  type PageSample,
} from '../../shared/diag-protocol';
import type { DiscoveredApp } from '../vue/discovery';
import { forEachOwnedNode } from '../vue/walk';
import { EventLog } from './events';
import { FootprintEstimator } from './footprint';
import { LifecycleTracker } from './lifecycle';
import { baseCapabilities, PassiveObservers, readPerformanceMemory } from './observers';
import { summarizeResources } from './resources';
import { summarizeStorage } from './storage';

const MAX_FOOTPRINT_INSTANCES = 1500;
const MAX_DOM_COUNT_INSTANCES = 2500;
const SCAN_BUDGET_MS = 100;

type Handlers = {
  [C in keyof DiagCommandMap]: (req: DiagCommandMap[C]['req']) => DiagCommandMap[C]['res'];
};

export interface Diag {
  handlers: Handlers;
  dispose(): void;
}

function readInstrumentation(): InstrumentationSnapshot | null {
  try {
    const api = (window as any)[Symbol.for(INSTRUMENT_KEY)];
    return typeof api?.snapshot === 'function' ? (api.snapshot() as InstrumentationSnapshot) : null;
  } catch {
    return null;
  }
}

/** Diagnostics owned by the page runtime. `getApps` must return freshly discovered applications. */
export function createDiag(getApps: () => DiscoveredApp[], routeOf: (app: DiscoveredApp) => string | null): Diag {
  const log = new EventLog(600);
  const observers = new PassiveObservers(log);
  const lifecycle = new LifecycleTracker();
  let options: DiagOptions = { ...DEFAULT_DIAG_OPTIONS };
  let lastLongTasks = { count: 0, busyMs: 0 };

  const capabilities = (): PageCapabilities => {
    const apps = getApps();
    const first = apps[0];
    const hydrated = first ? first.container.hasAttribute('data-server-rendered') || !!document.getElementById('__NUXT_DATA__') : false;
    return {
      ...baseCapabilities(),
      instrumentation: readInstrumentation() !== null,
      vue: {
        detected: apps.length > 0,
        apps: apps.length,
        version: first?.version ?? null,
        nuxt: !!first && (first.container.id === '__nuxt' || !!document.getElementById('__NUXT_DATA__')),
        ssrHydrated: first ? hydrated : null,
        instancesAccessible: apps.some((a) => !!a.rootInstance),
        discoveredVia: first?.via ?? [],
      },
    };
  };

  /** All nodes (elements, text, comments) reachable from the main document. Shadow roots are not traversed. */
  const countDom = (): number => {
    try {
      const walker = document.createTreeWalker(document, NodeFilter.SHOW_ALL);
      let n = 0;
      while (walker.nextNode() && n < 2_000_000) n++;
      return n;
    } catch {
      return 0;
    }
  };

  /**
   * Components that mount and unmount between two polls would never be seen. A MutationObserver (passive; nothing is patched)
   * triggers lifecycle scans after DOM changes, limited to a time budget so large apps are not slowed down.
   */
  let mutationObserver: MutationObserver | null = null;
  let trailingScan: ReturnType<typeof setTimeout> | undefined;
  let windowStart = 0;
  let windowCost = 0;
  const scanOnMutation = (): void => {
    const t0 = performance.now();
    try {
      const apps = getApps();
      if (apps.length) lifecycle.scan(apps, Date.now(), log);
    } catch {
      /* a failed opportunistic scan is not an error */
    }
    windowCost += performance.now() - t0;
  };
  // Scans are budgeted (at most SCAN_BUDGET_MS of scanning per second) rather than spaced, so cheap trees are observed after every change.
  const onMutations = (): void => {
    const now = performance.now();
    if (now - windowStart >= 1000) {
      windowStart = now;
      windowCost = 0;
    }
    if (windowCost < SCAN_BUDGET_MS) scanOnMutation();
    else if (trailingScan === undefined) {
      trailingScan = setTimeout(() => {
        trailingScan = undefined;
        scanOnMutation();
      }, Math.max(0, windowStart + 1000 - now));
    }
  };
  const startMutationScans = (): void => {
    if (mutationObserver || typeof MutationObserver === 'undefined') return;
    mutationObserver = new MutationObserver(onMutations);
    mutationObserver.observe(document, { childList: true, subtree: true });
  };
  const stopMutationScans = (): void => {
    mutationObserver?.disconnect();
    mutationObserver = null;
    clearTimeout(trailingScan);
    trailingScan = undefined;
  };

  const handlers: Handlers = {
    DIAG_SAMPLE: (req) => {
      options = { ...options, ...(req.options ?? {}) };
      observers.start(options.trackClicks);
      if (options.trackLifecycle) startMutationScans();
      else stopMutationScans();
      observers.trackClicks = options.trackClicks;
      const perfNow = performance.now();
      const apps = getApps();
      observers.checkRoute(apps.length ? routeOf(apps[0]) : null);
      if (options.trackLifecycle && apps.length) lifecycle.scan(apps, Date.now(), log);
      const longTasks = observers.longTaskStats(perfNow);
      if (longTasks) lastLongTasks = { count: longTasks.count, busyMs: longTasks.busyMs };
      const cursor = req.cursor ?? 0;
      const sample: PageSample = {
        t: Date.now(),
        perfNow,
        url: location.href,
        route: apps.length ? routeOf(apps[0]) : null,
        visibility: document.visibilityState,
        performanceMemory: readPerformanceMemory(),
        uaMemory: observers.pollUaMemory(Date.now()),
        longTasks,
        instrumentation: readInstrumentation(),
        events: log.since(cursor),
        cursor: log.cursor,
      };
      return sample;
    },

    DIAG_CAPABILITIES: () => capabilities(),

    DIAG_INVENTORY: (req) => {
      const apps = getApps();
      const now = Date.now();
      const notes: string[] = [];
      const scan = lifecycle.scan(apps, now, log);
      if (scan.truncated) notes.push('The component tree was too large to scan completely; detachment tracking was skipped for this scan.');
      const alive = lifecycle.aliveInstances(Number.MAX_SAFE_INTEGER).filter((a) => a.rec.status === 'active');

      alive.slice(0, MAX_DOM_COUNT_INSTANCES).forEach(({ instance, rec }) => {
        let n = 0;
        try {
          forEachOwnedNode(instance, () => n++);
        } catch {
          /* ignore */
        }
        lifecycle.setDomNodes(rec.id, n);
      });
      if (alive.length > MAX_DOM_COUNT_INSTANCES) notes.push(`DOM node ownership was counted for the first ${MAX_DOM_COUNT_INSTANCES} instances only.`);

      let footprints: InventoryResult['footprints'] = null;
      let sharedTotalBytes: number | null = null;
      if (req.footprint) {
        const inputs = alive.slice(0, MAX_FOOTPRINT_INSTANCES).map(({ key, name, instance }) => ({ key, name, instance }));
        const est = new FootprintEstimator().estimate(inputs);
        footprints = est.rows;
        sharedTotalBytes = est.sharedTotal;
        if (alive.length > MAX_FOOTPRINT_INSTANCES) notes.push(`Footprints cover the first ${MAX_FOOTPRINT_INSTANCES} instances only.`);
        if (est.truncated) notes.push('The footprint walk hit its time or object budget; sizes are lower bounds.');
      }

      return {
        t: now,
        apps: apps.length,
        accessible: apps.some((a) => !!a.rootInstance),
        instanceCount: scan.live,
        truncated: scan.truncated,
        components: lifecycle.components(),
        instances: lifecycle.instances(),
        footprints,
        attachedDomNodes: countDom(),
        sharedTotalBytes,
        notes,
      };
    },

    DIAG_RESOURCES: () => summarizeResources(lastLongTasks),
    DIAG_STORAGE: () => summarizeStorage(),
    DIAG_GC_PROBE: () => lifecycle.probeGc(),
    DIAG_INSTRUMENTATION: () => readInstrumentation(),

    DIAG_STOP: () => {
      stopMutationScans();
      observers.stop();
      lifecycle.clear();
      log.clear();
      return { stopped: true };
    },

    DIAG_RESET: () => {
      lifecycle.clear();
      log.clear();
      return { reset: true };
    },
  };

  return {
    handlers,
    dispose() {
      stopMutationScans();
      observers.stop();
      lifecycle.clear();
      log.clear();
    },
  };
}
