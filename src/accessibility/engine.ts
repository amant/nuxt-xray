import { A11Y_LIMITS, type A11yCommandMap, type A11yScanScope, type TargetRef } from '../shared/accessibility-protocol';
import {
  A11yError,
  isInventoryKind,
  isOverlayMode,
  isRuleOutcome,
  validatePaging,
  validateScanId,
  validateScanOptions,
  validateScanTarget,
  validateTargetRef,
} from '../shared/accessibility-model';
import { buildInventory } from './inventory';
import { ScanJobs, type AxeLike } from './jobs';
import { estimateTabOrder, FocusRecorder } from './keyboard';
import { describeElement, inClosedShadowRoot, locatorFor } from './locator';
import { OverlayManager, type OverlayEntry } from './overlay';
import { scrollIntoViewInstant } from '../shared/dom-overlay';
import { TargetRegistry } from './targets';
import type { A11yEngine, A11yHost, A11yHostEnv, EngineCommand } from './types';

type Handlers = { [C in EngineCommand]?: (req: A11yCommandMap[C]['req'], env: A11yHostEnv) => A11yCommandMap[C]['res'] };

const SELECTION_OWNER = 'selection';
const TAB_ORDER_OWNER = 'tab-order';
const FOCUS_OWNER = 'focus';
const inventoryOwner = (kind: string) => `inventory:${kind}`;

/** Element suitable as a scan/inspection target: connected, in the top document, not in a closed shadow root. */
function checkTarget(el: Element): Element {
  if (!el.isConnected) throw new A11yError('STALE_REFERENCE', 'The element is no longer in the page.');
  if (el.ownerDocument !== document) {
    throw new A11yError('UNSUPPORTED', 'The element is inside a frame; frame contents are not scanned.');
  }
  if (inClosedShadowRoot(el)) throw new A11yError('UNSUPPORTED', 'The element is inside a closed shadow root, which cannot be scanned.');
  return el;
}

function selectedElement(env: A11yHostEnv): Element {
  const n = env.selected as Node | null;
  if (!n || typeof n !== 'object' || n.nodeType !== 1) {
    throw new A11yError('INVALID_ARGUMENT', 'Select an element in the Elements panel first ($0 is not an element).');
  }
  return checkTarget(n as Element);
}

function validateOptionalTarget(raw: unknown): TargetRef | null {
  return raw === undefined || raw === null ? null : validateTargetRef(raw);
}

function validateTargetList(raw: unknown): TargetRef[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw new A11yError('INVALID_ARGUMENT', 'targets must be an array of element references.');
  if (raw.length > A11Y_LIMITS.liveTargets) throw new A11yError('INVALID_ARGUMENT', 'Too many targets.');
  return raw.map(validateTargetRef);
}

export function createEngine(host: A11yHost, axe: AxeLike): A11yEngine {
  const targets = new TargetRegistry(host.generation);
  const jobs = new ScanJobs({ axe, targets });
  const overlays = new OverlayManager();
  /** Latest estimated tab order: drives tab-order overlays and focus-record cross-references. */
  let tabOrder: { elements: Element[]; positive: boolean[]; index: Map<Element, number> } | null = null;
  const focus = new FocusRecorder({
    refFor: (el) => targets.ref(el, FOCUS_OWNER),
    releaseRefs: () => targets.release(FOCUS_OWNER),
    estimatedIndex: (el) => tabOrder?.index.get(el) ?? null,
  });
  let disposed = false;

  const scopeRoot = (raw: unknown): { el: Element; scope: A11yScanScope } => {
    const ref = validateOptionalTarget(raw);
    if (!ref) return { el: document.documentElement, scope: { kind: 'page' } };
    const el = checkTarget(targets.resolve(ref));
    return { el, scope: { kind: 'element', locator: locatorFor(el), description: describeElement(el) } };
  };

  /** Lease expiry: no overlays, listeners or usable element references remain. */
  const quiesce = () => {
    overlays.clear();
    focus.reset();
    jobs.releaseAll();
    targets.clear();
    tabOrder = null;
  };

  const handlers: Handlers = {
    A11Y_SCAN_START: (req, env) => {
      const options = validateScanOptions(req?.options);
      const target = validateScanTarget(req?.target);
      const el =
        target.kind === 'page'
          ? document.documentElement
          : target.kind === 'selected'
            ? selectedElement(env)
            : checkTarget(targets.resolve(target.target));
      const scope: A11yScanScope =
        target.kind === 'page' ? { kind: 'page' } : { kind: 'element', locator: locatorFor(el), description: describeElement(el) };
      const scanId = jobs.start(options, el, scope);
      // Overlays must never influence measurements such as colour contrast.
      overlays.clear();
      return { scanId };
    },
    A11Y_SCAN_STATUS: (req) => jobs.status(validateScanId(req?.scanId)),
    A11Y_SCAN_RESULTS: (req) => {
      const scanId = validateScanId(req?.scanId);
      if (!isRuleOutcome(req.outcome)) throw new A11yError('INVALID_ARGUMENT', `Unknown outcome: ${String(req.outcome)}.`);
      const { offset, limit } = validatePaging(req.offset, req.limit);
      return jobs.results(scanId, req.outcome, offset, limit);
    },
    A11Y_SCAN_CANCEL: (req) => ({ cancelled: jobs.cancel(validateScanId(req?.scanId)) }),
    A11Y_SCAN_RELEASE: (req) => ({ released: jobs.release(validateScanId(req?.scanId)) }),
    A11Y_SELECTED_ELEMENT: (_req, env) => {
      const el = selectedElement(env);
      targets.release(SELECTION_OWNER);
      const target = targets.ref(el, SELECTION_OWNER);
      if (!target) throw new A11yError('BUSY', 'Too many live element references; release older scans first.');
      return { target, locator: locatorFor(el), description: describeElement(el) };
    },
    A11Y_REVEAL: (req, env) => {
      const el = targets.resolve(validateTargetRef(req?.target));
      if (!env.inspect) throw new A11yError('UNSUPPORTED', 'DevTools inspect() is not available in this context.');
      env.inspect(el);
      return { revealed: true };
    },
    A11Y_COMPONENT_OF: (req) => host.componentOf(targets.resolve(validateTargetRef(req?.target))),
    A11Y_INVENTORY: (req) => {
      if (!isInventoryKind(req?.kind)) throw new A11yError('INVALID_ARGUMENT', `Unknown inventory kind: ${String(req?.kind)}.`);
      const { el, scope } = scopeRoot(req.target);
      const owner = inventoryOwner(req.kind);
      targets.release(owner);
      const built = buildInventory(req.kind, el, (n) => targets.ref(n, owner));
      return { kind: req.kind, scope, ...built, createdAt: Date.now() };
    },
    A11Y_TAB_ORDER: (req) => {
      const { el } = scopeRoot(req?.target);
      targets.release(TAB_ORDER_OWNER);
      const built = estimateTabOrder(el, (n) => targets.ref(n, TAB_ORDER_OWNER));
      tabOrder = {
        elements: built.elements,
        positive: built.stops.map((s) => s.positiveTabIndex),
        index: new Map(built.elements.map((e, i) => [e, i + 1])),
      };
      if (overlays.mode === 'tab-order') overlays.clear();
      return { stops: built.stops, total: built.total, truncated: built.truncated, createdAt: Date.now() };
    },
    A11Y_HIGHLIGHT: (req) => {
      if (!isOverlayMode(req?.mode)) throw new A11yError('INVALID_ARGUMENT', `Unknown overlay mode: ${String(req?.mode)}.`);
      const refs = validateTargetList(req.targets);
      const scrollRef = validateOptionalTarget(req.scrollTo);
      const scrollEl = scrollRef ? targets.resolve(scrollRef) : null;
      if (scrollEl) scrollIntoViewInstant(scrollEl);
      if (req.mode === 'none') {
        overlays.clear();
        return { shown: 0, capped: false, missing: 0 };
      }
      let entries: OverlayEntry[];
      let unresolved = 0;
      if (req.mode === 'tab-order') {
        if (!tabOrder) throw new A11yError('INVALID_ARGUMENT', 'Estimate the tab order before showing tab-order overlays.');
        const order = tabOrder;
        entries = order.elements.map((el, i) => ({
          el,
          label: order.positive[i] ? `${i + 1} · tabindex>0` : String(i + 1),
          emphasis: el === scrollEl ? 'selected' : order.positive[i] ? 'warning' : undefined,
        }));
      } else {
        entries = [];
        for (const ref of refs) {
          try {
            const el = targets.resolve(ref);
            entries.push({ el, emphasis: el === scrollEl ? 'selected' : undefined });
          } catch {
            unresolved++;
          }
        }
        if (scrollEl && !entries.some((e) => e.el === scrollEl)) entries.unshift({ el: scrollEl, emphasis: 'selected' });
      }
      const r = overlays.show(req.mode, entries);
      return { ...r, missing: r.missing + unresolved };
    },
    A11Y_CLEAR_OVERLAYS: () => ({ cleared: overlays.clear() }),
    A11Y_FOCUS_START: () => focus.start(),
    A11Y_FOCUS_READ: (req) => {
      const since = req?.since ?? 0;
      if (!Number.isInteger(since) || since < 0) throw new A11yError('INVALID_ARGUMENT', 'since must be a non-negative integer.');
      return focus.read(since);
    },
    A11Y_FOCUS_STOP: () => focus.stop(),
  };

  return {
    engineVersion: axe.version,
    activeScanId: () => jobs.activeScanId(),
    handle(command, req, env) {
      if (disposed) throw new A11yError('ENGINE_UNAVAILABLE', 'The accessibility engine was disposed.');
      const h = handlers[command] as ((req: unknown, env: A11yHostEnv) => never) | undefined;
      if (!h) throw new A11yError('UNSUPPORTED', `${command} is not supported by this engine build.`);
      return h(req ?? {}, env);
    },
    idle() {
      if (!disposed) quiesce();
    },
    dispose() {
      disposed = true;
      overlays.clear();
      focus.reset();
      jobs.dispose();
      targets.clear();
      tabOrder = null;
    },
  };
}
