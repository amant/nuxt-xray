/**
 * Estimated sequential focus order (via `tabbable`) and opt-in focus recording. The estimate follows
 * DOM/tabindex rules and is not observed browser behaviour; the recorder only observes focus changes
 * made while the user operates the page. Keystrokes and input values are never recorded.
 */
import { tabbable, type CheckOptions } from 'tabbable';
import { A11Y_LIMITS, XRAY_OVERLAY_SELECTORS, type FocusRecord, type FocusRecording, type TabStop, type TargetRef } from '../shared/accessibility-protocol';
import { locatorFor } from './locator';
import { inShadowRoot, isOverlay, nameOf, roleOf } from './semantics';

const OVERLAY_SELECTOR = XRAY_OVERLAY_SELECTORS.join(',');

export type DisplayCheck = NonNullable<CheckOptions['displayCheck']>;

export interface TabOrderBuild {
  elements: Element[];
  stops: TabStop[];
  total: number;
  truncated: boolean;
}

function tabIndexOf(el: Element): number {
  const t = (el as HTMLElement).tabIndex;
  return typeof t === 'number' && Number.isFinite(t) ? t : 0;
}

export function estimateTabOrder(
  root: Element,
  refFor: (el: Element) => TargetRef | null,
  displayCheck: DisplayCheck = 'full',
  limit: number = A11Y_LIMITS.tabStops,
): TabOrderBuild {
  const all = tabbable(root, { includeContainer: root !== document.documentElement, getShadowRoot: true, displayCheck }).filter(
    (el) => !el.closest(OVERLAY_SELECTOR),
  );
  const elements = all.slice(0, limit);
  const stops = elements.map((el, i): TabStop => {
    const tabIndex = tabIndexOf(el);
    return {
      index: i + 1,
      target: refFor(el),
      locator: locatorFor(el),
      tag: el.localName,
      role: roleOf(el),
      name: nameOf(el),
      tabIndex,
      positiveTabIndex: tabIndex > 0,
      inShadowRoot: inShadowRoot(el),
    };
  });
  return { elements, stops, total: all.length, truncated: all.length > elements.length };
}

export interface FocusRecorderDeps {
  refFor(el: Element): TargetRef | null;
  releaseRefs(): void;
  /** 1-based position in the latest estimated tab order, if any. */
  estimatedIndex(el: Element): number | null;
  limit?: number;
}

export class FocusRecorder {
  private active = false;
  private startedAt: number | null = null;
  private records: FocusRecord[] = [];
  private dropped = 0;
  private seq = 0;

  constructor(private readonly deps: FocusRecorderDeps) {}

  private readonly onFocusIn = (e: Event): void => {
    // Only browser-dispatched focus changes; synthetic `dispatchEvent` focus events are ignored.
    if (!e.isTrusted) return;
    const path = e.composedPath();
    const el = (path[0] instanceof Element ? path[0] : e.target) as Element | null;
    if (!el || !(el instanceof Element) || isOverlay(el)) return;
    const limit = this.deps.limit ?? A11Y_LIMITS.focusEvents;
    if (this.records.length >= limit) {
      this.records.shift();
      this.dropped++;
    }
    this.records.push({
      seq: ++this.seq,
      t: Date.now() - (this.startedAt ?? Date.now()),
      target: this.deps.refFor(el),
      locator: locatorFor(el),
      tag: el.localName,
      role: roleOf(el),
      name: nameOf(el),
      estimatedIndex: this.deps.estimatedIndex(el),
    });
  };

  get isActive(): boolean {
    return this.active;
  }

  start(): FocusRecording {
    this.stop();
    this.deps.releaseRefs();
    this.records = [];
    this.dropped = 0;
    this.seq = 0;
    this.startedAt = Date.now();
    this.active = true;
    document.addEventListener('focusin', this.onFocusIn, true);
    return this.read(0);
  }

  read(since: number): FocusRecording {
    return {
      active: this.active,
      startedAt: this.startedAt,
      records: this.records.filter((r) => r.seq > since),
      dropped: this.dropped,
    };
  }

  stop(): FocusRecording {
    if (this.active) document.removeEventListener('focusin', this.onFocusIn, true);
    this.active = false;
    return this.read(0);
  }

  /** Stops listening and forgets everything (lease expiry, disposal). */
  reset(): void {
    this.stop();
    this.records = [];
    this.dropped = 0;
    this.startedAt = null;
    this.deps.releaseRefs();
  }
}
