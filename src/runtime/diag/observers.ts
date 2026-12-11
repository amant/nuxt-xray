import { isSensitiveName } from '../../shared/redact';
import type { PageCapabilities, PageSample } from '../../shared/diag-protocol';
import type { EventLog } from './events';

const LONG_TASK_KEEP_MS = 120_000;
const UA_MEMORY_MIN_INTERVAL_MS = 30_000;

interface Span {
  start: number;
  end: number;
}

/**
 * Passive observers: long tasks, long animation frames, click targets, route changes, UA memory.
 * Only `addEventListener` / `PerformanceObserver` registrations are used; nothing in the page is patched.
 */
export class PassiveObservers {
  private longTasks: Span[] = [];
  private observers: PerformanceObserver[] = [];
  private lastPerf = performance.now();
  private uaMemory: PageSample['uaMemory'] = null;
  private uaPending = false;
  private uaNextAt = 0;
  private clickHandler: ((e: MouseEvent) => void) | null = null;
  private navHandler: (() => void) | null = null;
  private lastHref = '';
  private lastRoute: string | null = null;
  private started = false;
  trackClicks = false;

  constructor(private readonly log: EventLog) {}

  start(trackClicks: boolean): void {
    this.setClickTracking(trackClicks);
    if (this.started) return;
    this.started = true;
    this.lastHref = location.href;
    this.lastPerf = performance.now();
    this.observe('longtask', (entries) => {
      for (const e of entries) {
        this.longTasks.push({ start: e.startTime, end: e.startTime + e.duration });
        this.log.push('longtask', `Long task ${Math.round(e.duration)} ms`, { value: e.duration, t: Math.round(performance.timeOrigin + e.startTime) });
      }
    });
    const nav = (window as any).navigation;
    if (nav?.addEventListener) {
      this.navHandler = () => this.checkRoute(null);
      nav.addEventListener('navigatesuccess', this.navHandler);
    }
  }

  private observe(type: string, cb: (entries: PerformanceEntry[]) => void): void {
    try {
      if (!PerformanceObserver.supportedEntryTypes?.includes(type)) return;
      const po = new PerformanceObserver((list) => cb(list.getEntries()));
      po.observe({ type, buffered: true });
      this.observers.push(po);
    } catch {
      /* unsupported */
    }
  }

  private setClickTracking(on: boolean): void {
    this.trackClicks = on;
    if (on && !this.clickHandler) {
      this.clickHandler = (e) => this.log.push('click', 'Click', { detail: describeClickTarget(e.target) });
      window.addEventListener('click', this.clickHandler, { capture: true, passive: true });
    } else if (!on && this.clickHandler) {
      window.removeEventListener('click', this.clickHandler, { capture: true } as EventListenerOptions);
      this.clickHandler = null;
    }
  }

  /** Detects URL / router changes by polling (cheap) in addition to the Navigation API event. */
  checkRoute(route: string | null): void {
    const href = location.href;
    if (href !== this.lastHref || (route !== null && route !== this.lastRoute)) {
      const label = route ?? location.pathname;
      this.log.push(this.lastHref && href !== this.lastHref ? 'route' : 'navigation', `Route → ${label}`, { detail: location.pathname });
      this.lastHref = href;
    }
    if (route !== null) this.lastRoute = route;
  }

  /** Long-task time overlapping `[previous sample, now]`. Tasks are reported after they finish, so the latest one may lag. */
  longTaskStats(now: number): PageSample['longTasks'] {
    if (!this.observers.length) return null;
    const from = this.lastPerf;
    let count = 0;
    let busy = 0;
    let max = 0;
    for (const s of this.longTasks) {
      const overlap = Math.min(s.end, now) - Math.max(s.start, from);
      if (overlap > 0) {
        count++;
        busy += overlap;
        max = Math.max(max, s.end - s.start);
      }
    }
    this.longTasks = this.longTasks.filter((s) => s.end > now - LONG_TASK_KEEP_MS);
    const intervalMs = now - from;
    this.lastPerf = now;
    return { count, busyMs: busy, maxMs: max, intervalMs };
  }

  /** `measureUserAgentSpecificMemory()` is asynchronous and rate limited; the last result is cached. */
  pollUaMemory(now: number): PageSample['uaMemory'] {
    const p = performance as any;
    if (this.uaPending || now < this.uaNextAt || !window.crossOriginIsolated || typeof p.measureUserAgentSpecificMemory !== 'function') {
      return this.uaMemory;
    }
    this.uaPending = true;
    this.uaNextAt = now + UA_MEMORY_MIN_INTERVAL_MS;
    Promise.resolve()
      .then(() => p.measureUserAgentSpecificMemory())
      .then((r: { bytes: number }) => {
        this.uaMemory = { bytes: r.bytes, measuredAt: Date.now() };
      })
      .catch(() => undefined)
      .finally(() => {
        this.uaPending = false;
      });
    return this.uaMemory;
  }

  stop(): void {
    for (const o of this.observers) o.disconnect();
    this.observers = [];
    this.longTasks = [];
    this.setClickTracking(false);
    const nav = (window as any).navigation;
    if (this.navHandler && nav?.removeEventListener) nav.removeEventListener('navigatesuccess', this.navHandler);
    this.navHandler = null;
    this.started = false;
  }
}

/** Tag, short id, `data-testid` and the first two classes. Never text, values or attributes that may carry data. */
export function describeClickTarget(target: EventTarget | null): string {
  const el = target instanceof Element ? target : null;
  if (!el) return 'unknown target';
  let out = el.tagName.toLowerCase();
  const id = el.id;
  if (id && id.length <= 40 && !isSensitiveName(id)) out += `#${id}`;
  const testId = el.getAttribute('data-testid');
  if (testId && testId.length <= 60 && !isSensitiveName(testId)) out += `[data-testid="${testId}"]`;
  const cls = [...el.classList].filter((c) => c.length <= 40 && !isSensitiveName(c)).slice(0, 2);
  if (cls.length) out += `.${cls.join('.')}`;
  return out;
}

export function readPerformanceMemory(): PageSample['performanceMemory'] {
  const m = (performance as any).memory;
  if (!m || typeof m.usedJSHeapSize !== 'number') return null;
  return { used: m.usedJSHeapSize, total: m.totalJSHeapSize, limit: m.jsHeapSizeLimit };
}

export function baseCapabilities(): Omit<PageCapabilities, 'vue' | 'instrumentation'> {
  const types = (typeof PerformanceObserver !== 'undefined' && PerformanceObserver.supportedEntryTypes) || [];
  return {
    performanceMemory: readPerformanceMemory() !== null,
    measureUserAgentMemory: typeof (performance as any).measureUserAgentSpecificMemory === 'function' && !!window.crossOriginIsolated,
    crossOriginIsolated: !!window.crossOriginIsolated,
    longTasks: types.includes('longtask'),
    longAnimationFrames: types.includes('long-animation-frame'),
    resourceTiming: typeof performance.getEntriesByType === 'function',
    navigationApi: !!(window as any).navigation,
    weakRef: typeof WeakRef === 'function',
    storageEstimate: typeof navigator.storage?.estimate === 'function',
    isTopFrame: window.top === window,
  };
}
