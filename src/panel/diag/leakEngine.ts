import type { Measure } from '../../shared/measure';
import type { RiskLevel } from '../../shared/measure';

/* ------------------------------------------------------------------ */
/* Configuration                                                       */
/* ------------------------------------------------------------------ */

export interface LeakConfig {
  /** Cycles (excluding the baseline) needed before anything can be rated High. */
  minCycles: number;
  /** Unmounted instances older than this are `suspected-retained` (applied in the page runtime). */
  retainAfterMs: number;
  /** Distinct signals required for High; at least one of them must be strong. */
  highMinSignals: number;
  /** Heap growth below `max(heapToleranceBytes, heapToleranceRatio × baseline)` is treated as noise. */
  heapToleranceBytes: number;
  heapToleranceRatio: number;
  /** Per-cycle noise floor for post-GC measured heap; total growth must still exceed the tolerance above. */
  heapStepToleranceBytes: number;
  /** DOM-node growth (nodes in memory minus attached nodes) below this is noise. */
  detachedNodeTolerance: number;
  /** Instances (non-collected, non-active) that may legitimately linger (keep-alive, transitions). */
  instanceTolerance: number;
  /** Consecutive cycles without growth that mark a plateau (bounded cache / pool). */
  plateauWindow: number;
  /** Heap snapshot retained-size growth below this per component is noise. */
  retainedToleranceBytes: number;
  /** CPU proxy thresholds (busy fraction, 0-1) for colouring. */
  cpuWarn: number;
  cpuHigh: number;
}

export const DEFAULT_LEAK_CONFIG: LeakConfig = {
  minCycles: 3,
  retainAfterMs: 10_000,
  highMinSignals: 2,
  heapToleranceBytes: 256 * 1024,
  heapToleranceRatio: 0.03,
  heapStepToleranceBytes: 48 * 1024,
  detachedNodeTolerance: 50,
  instanceTolerance: 0,
  plateauWindow: 2,
  retainedToleranceBytes: 64 * 1024,
  cpuWarn: 0.5,
  cpuHigh: 0.8,
};

/* ------------------------------------------------------------------ */
/* Observations (one per baseline / cycle)                              */
/* ------------------------------------------------------------------ */

export interface ComponentObservation {
  /** Instances in the live tree. */
  active: number;
  /** Instances Vue unmounted or that left the tree but are not collected (detached + unmounted + suspected + retained). */
  lingering: number;
  /** Lingering instances that survived a user-requested garbage collection. */
  retainedAfterGc: number;
  effects: number;
  domNodes: number;
}

export interface CycleObservation {
  /** 0 = baseline. */
  index: number;
  t: number;
  /** V8 heap in bytes; `provenance` tells whether it is debugger-measured or from the deprecated `performance.memory`. */
  heap: Measure<number> | null;
  /** True when a garbage collection ran (user-requested, via the debugger) right before this observation. */
  gcApplied: boolean;
  /** Attached nodes the page reports through its own document walk. */
  attachedNodes: number | null;
  /** Nodes alive in the renderer according to `Performance.getMetrics` (includes detached). Debugger only. */
  nodesInMemory: number | null;
  components: Record<string, ComponentObservation & { name: string }>;
  /** Live counts from the optional instrumentation, keyed `kind|type|target|site`. */
  instrumentation: Record<string, { label: string; kind: string; live: number; registered: number; removed: number }> | null;
}

/** Evidence extracted from heap snapshot comparisons (see `src/analysis/heap`). */
export interface SnapshotEvidence {
  /** Comparison number (1 = first compared pair). */
  comparison: number;
  component: string;
  retainedDelta: number;
  instanceDelta: number;
  /** Unmounted Vue instances still reachable in the newer snapshot. */
  unmountedRetained: number;
  detachedNodesHeld: number;
  pathSummary: string | null;
}

/* ------------------------------------------------------------------ */
/* Findings                                                            */
/* ------------------------------------------------------------------ */

export type SignalId = 'A' | 'B' | 'C' | 'D' | 'E' | 'F' | 'G' | 'L';

export const SIGNAL_TITLES: Record<SignalId, string> = {
  A: 'Heap growth across cycles',
  B: 'Instances accumulate across mount/unmount cycles',
  C: 'Detached DOM retention',
  D: 'Retained component instances',
  E: 'Growing reactive effects',
  F: 'Instance pile-up',
  G: 'Increasing retained memory (heap snapshots)',
  L: 'Listeners, timers or observers not released',
};

export interface LeakSignal {
  id: SignalId;
  title: string;
  /** Human-readable evidence with numbers. */
  evidence: string;
  /** Strong signals are verified (post-GC or snapshot-backed). Only these can anchor a High rating. */
  strong: boolean;
}

export type FindingConfidence = 'high' | 'medium' | 'low';

export interface LeakFinding {
  subject: string;
  scope: 'component' | 'page' | 'instrumentation';
  risk: RiskLevel;
  confidence: FindingConfidence;
  signals: LeakSignal[];
  /** Why this rating (and, for Low, why it is not flagged). */
  summary: string;
  /** Observed values, one per observation, for context. */
  trace: number[];
  plateau: boolean;
  nextSteps: string[];
}

export interface InvestigationResult {
  cycles: number;
  gcVerified: boolean;
  findings: LeakFinding[];
  /** Page-level rating: the highest risk among findings; `unknown` when there is too little data. */
  overall: RiskLevel;
  notes: string[];
}

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

const RISK_ORDER: Record<RiskLevel, number> = { unknown: -1, low: 0, medium: 1, high: 2 };
export const maxRisk = (a: RiskLevel, b: RiskLevel): RiskLevel => (RISK_ORDER[a] >= RISK_ORDER[b] ? a : b);

const diffs = (xs: number[]): number[] => xs.slice(1).map((v, i) => v - xs[i]);

/**
 * Net growth where the series never falls by more than `tol` between observations and rises overall by more than `tol`.
 * `stepTol` (default `tol`) is the per-step noise floor; a smaller value lets steady small growth count when the series
 * is trustworthy (post-GC, measured) while `tol` still guards the total.
 */
function growing(xs: number[], tol: number, minRises: number, stepTol = tol): boolean {
  if (xs.length < 2) return false;
  const d = diffs(xs);
  if (d.some((x) => x < -stepTol)) return false;
  if (xs[xs.length - 1] - xs[0] <= tol) return false;
  return d.filter((x) => x > stepTol).length >= minRises;
}

/** Last `window` steps are all within `tol` of zero while earlier ones grew. */
function plateaued(xs: number[], tol: number, window: number): boolean {
  if (xs.length < window + 2) return false;
  const d = diffs(xs);
  const tail = d.slice(-window);
  const head = d.slice(0, -window);
  return tail.every((x) => Math.abs(x) <= tol) && head.some((x) => x > tol);
}

const fmtBytes = (n: number): string => {
  const abs = Math.abs(n);
  if (abs >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(2)} MB`;
  if (abs >= 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${Math.round(n)} B`;
};

const seq = (xs: number[]): string => xs.join(' → ');

/* ------------------------------------------------------------------ */
/* Engine                                                              */
/* ------------------------------------------------------------------ */

/**
 * Multi-signal leak analysis. Pure: the same observations and configuration always give the same findings.
 *
 * Rules of evidence:
 * - A single heap increase is never High.
 * - High needs `minCycles` cycles, `highMinSignals` distinct signals and at least one strong (verified) signal.
 * - A series that grew and then stopped growing is a plateau (bounded cache / pool) and is capped at Low.
 * - Fewer than two observations, or fewer than `minCycles` cycles for High, caps the rating (Unknown / Medium).
 */
export function analyzeLeaks(
  observations: CycleObservation[],
  cfg: LeakConfig = DEFAULT_LEAK_CONFIG,
  snapshots: SnapshotEvidence[] = [],
): InvestigationResult {
  const obs = [...observations].sort((a, b) => a.index - b.index);
  const cycles = Math.max(0, obs.length - 1);
  const gcVerified = obs.length > 1 && obs.slice(1).every((o) => o.gcApplied);
  const notes: string[] = [];
  if (obs.length < 2) {
    return { cycles, gcVerified: false, findings: [], overall: 'unknown', notes: ['Record a baseline and at least one cycle to analyse retention.'] };
  }
  if (!gcVerified) notes.push('Garbage collection was not forced for every cycle, so growth could still be collectable garbage. Use "Compare after GC" for verified evidence.');

  const findings: LeakFinding[] = [];

  /* ------------------------- component-level ------------------------- */
  const keys = new Set<string>();
  for (const o of obs) for (const k of Object.keys(o.components)) keys.add(k);

  const snapByComponent = new Map<string, SnapshotEvidence[]>();
  for (const s of snapshots) snapByComponent.set(s.component, [...(snapByComponent.get(s.component) ?? []), s]);
  for (const k of snapByComponent.keys()) keys.add(k);

  for (const key of keys) {
    const at = (f: (c: ComponentObservation) => number): number[] => obs.map((o) => (o.components[key] ? f(o.components[key]) : 0));
    const active = at((c) => c.active);
    const lingering = at((c) => c.lingering);
    const retained = at((c) => c.retainedAfterGc);
    const effects = at((c) => c.effects);
    const ratio = obs.map((_o, i) => (active[i] > 0 ? effects[i] / active[i] : 0));
    const name = obs.find((o) => o.components[key])?.components[key].name ?? key;
    const signals: LeakSignal[] = [];
    const tol = cfg.instanceTolerance;
    const needRises = Math.min(cfg.minCycles, Math.max(1, cycles));

    const lingerPlateau = plateaued(lingering, tol, cfg.plateauWindow);
    const activePlateau = plateaued(active, tol, cfg.plateauWindow);

    if (growing(lingering, tol, needRises) && !lingerPlateau) {
      signals.push({
        id: 'B',
        title: SIGNAL_TITLES.B,
        evidence: `Unmounted instances that are not collected: ${seq(lingering)} over ${cycles} cycle${cycles === 1 ? '' : 's'}.`,
        strong: false,
      });
    }
    if (retained[retained.length - 1] > tol && growing(retained, tol, Math.max(1, needRises - 1)) && !plateaued(retained, tol, cfg.plateauWindow)) {
      signals.push({
        id: 'D',
        title: SIGNAL_TITLES.D,
        evidence: `Instances still reachable after garbage collection: ${seq(retained)}.`,
        strong: true,
      });
    }
    if (growing(active, tol, needRises) && !activePlateau) {
      signals.push({
        id: 'F',
        title: SIGNAL_TITLES.F,
        evidence: `Live instances: ${seq(active)}. Instances normally return to the baseline after the interaction is reversed.`,
        strong: false,
      });
    }
    if (growing(ratio.map((r) => Math.round(r * 100)), 5, needRises) && effects[effects.length - 1] > effects[0]) {
      signals.push({
        id: 'E',
        title: SIGNAL_TITLES.E,
        evidence: `Reactive effects per live instance rose: ${seq(ratio.map((r) => Number(r.toFixed(2))))}.`,
        strong: false,
      });
    }

    const snaps = snapByComponent.get(key) ?? [];
    const grewSnap = snaps.filter((s) => s.retainedDelta > cfg.retainedToleranceBytes || s.unmountedRetained > 0);
    if (grewSnap.length) {
      const last = grewSnap[grewSnap.length - 1];
      signals.push({
        id: 'G',
        title: SIGNAL_TITLES.G,
        evidence: `Heap snapshot comparison: retained size ${last.retainedDelta >= 0 ? '+' : ''}${fmtBytes(last.retainedDelta)}, ${last.unmountedRetained} unmounted instance${last.unmountedRetained === 1 ? '' : 's'} still reachable${last.detachedNodesHeld ? `, ${last.detachedNodesHeld} detached DOM nodes held` : ''}${last.pathSummary ? `. Path: ${last.pathSummary}` : ''}.`,
        strong: true,
      });
      if (last.detachedNodesHeld > 0) {
        signals.push({
          id: 'C',
          title: SIGNAL_TITLES.C,
          evidence: `${last.detachedNodesHeld} detached DOM node${last.detachedNodesHeld === 1 ? '' : 's'} are reachable from this component's objects (heap snapshot).`,
          strong: true,
        });
      }
    }

    if (!signals.length) continue;
    const plateau = lingerPlateau || activePlateau;
    findings.push(rate({ subject: name, scope: 'component', signals, trace: active.map((a, i) => a + lingering[i]), plateau, cycles, cfg, gcVerified, name }));
  }

  /* --------------------------- page-level --------------------------- */
  const pageSignals: LeakSignal[] = [];
  const heaps = obs.map((o) => o.heap?.value ?? null);
  const heapOk = heaps.every((h): h is number => h !== null);
  const hasEstimatedHeap = obs.some((o) => o.heap && o.heap.provenance !== 'measured');
  let heapPlateau = false;
  let heapTrace: number[] = [];
  if (heapOk) {
    heapTrace = heaps as number[];
    const tolH = Math.max(cfg.heapToleranceBytes, cfg.heapToleranceRatio * (heapTrace[0] || 0));
    heapPlateau = plateaued(heapTrace, tolH, cfg.plateauWindow);
    const stepTol = gcVerified && !hasEstimatedHeap ? Math.min(tolH, cfg.heapStepToleranceBytes) : tolH;
    if (growing(heapTrace, tolH, Math.min(cfg.minCycles, cycles), stepTol) && !heapPlateau) {
      pageSignals.push({
        id: 'A',
        title: SIGNAL_TITLES.A,
        evidence: `JS heap${gcVerified ? ' after GC' : ''}: ${heapTrace.map(fmtBytes).join(' → ')}${hasEstimatedHeap ? ' (deprecated performance.memory, quantised)' : ''}.`,
        strong: gcVerified && !hasEstimatedHeap,
      });
    }
  } else {
    notes.push('Heap size was not available for every observation; heap growth could not be evaluated.');
  }

  const nodes = obs.map((o) => (o.nodesInMemory !== null && o.attachedNodes !== null ? Math.max(0, o.nodesInMemory - o.attachedNodes) : null));
  if (nodes.every((n): n is number => n !== null)) {
    const n = nodes as number[];
    if (growing(n, cfg.detachedNodeTolerance, Math.min(cfg.minCycles, cycles)) && !plateaued(n, cfg.detachedNodeTolerance, cfg.plateauWindow)) {
      pageSignals.push({
        id: 'C',
        title: SIGNAL_TITLES.C,
        evidence: `DOM nodes alive but not attached (browser node count minus attached nodes): ${seq(n)}. Includes nodes kept by the browser itself, so this is an inference.`,
        strong: gcVerified,
      });
    }
  }
  if (pageSignals.length) {
    findings.push(rate({ subject: 'Page (no single component identified)', scope: 'page', signals: pageSignals, trace: heapTrace, plateau: heapPlateau, cycles, cfg, gcVerified, name: 'the page' }));
  } else if (heapOk && heapPlateau) {
    findings.push({
      subject: 'Page heap',
      scope: 'page',
      risk: 'low',
      confidence: gcVerified ? 'medium' : 'low',
      signals: [],
      summary: 'Heap grew and then levelled off, which is typical of a bounded cache, pool or lazy initialisation rather than a leak.',
      trace: heapTrace,
      plateau: true,
      nextSteps: [],
    });
  }

  /* ------------------------- instrumentation ------------------------- */
  if (obs.every((o) => o.instrumentation)) {
    const instKeys = new Set<string>();
    for (const o of obs) for (const k of Object.keys(o.instrumentation!)) instKeys.add(k);
    for (const k of instKeys) {
      const live = obs.map((o) => o.instrumentation![k]?.live ?? 0);
      const registered = obs.map((o) => o.instrumentation![k]?.registered ?? 0);
      const label = obs.find((o) => o.instrumentation![k])!.instrumentation![k].label;
      if (!growing(live, 0, Math.min(cfg.minCycles, cycles)) || plateaued(live, 0, cfg.plateauWindow)) continue;
      const signals: LeakSignal[] = [
        {
          id: 'L',
          title: SIGNAL_TITLES.L,
          evidence: `${label}: live ${seq(live)} (registered ${seq(registered)}). Registrations outpace removals every cycle.`,
          strong: true,
        },
      ];
      findings.push(rate({ subject: label, scope: 'instrumentation', signals, trace: live, plateau: false, cycles, cfg, gcVerified, name: label }));
    }
  }

  findings.sort((a, b) => RISK_ORDER[b.risk] - RISK_ORDER[a.risk] || b.signals.length - a.signals.length);
  const overall = findings.reduce<RiskLevel>((acc, f) => maxRisk(acc, f.risk), cycles >= 1 ? 'low' : 'unknown');
  if (cycles < cfg.minCycles) notes.push(`Only ${cycles} cycle${cycles === 1 ? '' : 's'} recorded; at least ${cfg.minCycles} are needed for a High rating.`);
  return { cycles, gcVerified, findings, overall, notes };
}

interface RateInput {
  subject: string;
  scope: LeakFinding['scope'];
  signals: LeakSignal[];
  trace: number[];
  plateau: boolean;
  cycles: number;
  cfg: LeakConfig;
  gcVerified: boolean;
  name: string;
}

function rate(i: RateInput): LeakFinding {
  const { signals, cycles, cfg } = i;
  const strong = signals.some((s) => s.strong);
  const distinct = new Set(signals.map((s) => s.id)).size;
  let risk: RiskLevel;
  let summary: string;
  if (i.plateau) {
    risk = 'low';
    summary = `${i.name} grew and then levelled off - consistent with a bounded cache or pool, so it is not flagged.`;
  } else if (cycles < 2) {
    risk = 'unknown';
    summary = `Only ${cycles} cycle recorded for ${i.name}; a single observation cannot separate a leak from normal allocation.`;
  } else if (cycles >= cfg.minCycles && strong && distinct >= (i.scope === 'instrumentation' ? 1 : cfg.highMinSignals)) {
    risk = 'high';
    summary = `${distinct} independent signals over ${cycles} cycles, including verified retention. Suspected leak: ${i.name} is retained after it should be released.`;
  } else {
    risk = 'medium';
    summary = strong
      ? `Verified retention for ${i.name}, but ${distinct < cfg.highMinSignals ? 'only one signal supports it' : `only ${cycles} of ${cfg.minCycles} cycles are recorded`}.`
      : `Suspicious growth for ${i.name} that is not verified by garbage collection or a heap snapshot.`;
  }

  const confidence: FindingConfidence = strong && cycles >= cfg.minCycles ? 'high' : strong || cycles >= cfg.minCycles ? 'medium' : 'low';
  const nextSteps: string[] = [];
  if (risk !== 'low') {
    if (!i.gcVerified) nextSteps.push('Repeat the cycles with "Compare after GC" enabled (requires deep inspection).');
    if (!signals.some((s) => s.id === 'G')) nextSteps.push('Take a heap snapshot before and after the cycles and compare them to see the retaining path.');
    if (i.scope === 'component') nextSteps.push('Check that watchers, timers, event listeners and observers created by this component are cleaned up in onUnmounted / onScopeDispose.');
    if (i.scope === 'instrumentation') nextSteps.push('Remove the registration when the owning component unmounts (removeEventListener, clearInterval, observer.disconnect).');
    nextSteps.push('A retained object is not necessarily a leak: intentional caches and keep-alive will look similar.');
  }
  return { subject: i.subject, scope: i.scope, risk, confidence, signals, summary, trace: i.trace, plateau: i.plateau, nextSteps };
}
