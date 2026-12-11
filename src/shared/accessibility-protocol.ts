/**
 * Wire types and constants for the Accessibility panel and its page-context engine (`src/accessibility`).
 * Everything here is JSON-serialisable. Live DOM nodes, Promises and raw page HTML never cross the bridge.
 */

/** Bumped when snapshot/export structure changes incompatibly. */
export const A11Y_SCHEMA_VERSION = 1;
/** Bumped when the X-Ray automated-check score formula changes. */
export const A11Y_SCORE_VERSION = 1;
/** Presets are validated against the pinned engine in `tests/unit/accessibility/contracts.test.ts`. */
export const A11Y_ENGINE_NAME = 'axe-core';

/** Packaged lazy module (`dist/accessibility.js`) and the IIFE variable it defines inside the loader closure. */
export const A11Y_MODULE_FILE = 'accessibility.js';
export const A11Y_MODULE_GLOBAL = '__storefrontXrayA11y';

/** Marks X-Ray accessibility overlays; every X-Ray overlay is excluded from scans and inventories. */
export const A11Y_OVERLAY_ATTR = 'data-storefront-xray-a11y-overlay';
export const XRAY_OVERLAY_SELECTORS: readonly string[] = [`[${A11Y_OVERLAY_ATTR}]`, '[data-vue-nuxt-inspector-overlay]'];

export const A11Y_COVERAGE_NOTES: readonly string[] = [
  'Only the top document and open shadow roots are scanned; iframe contents are not.',
  'Closed shadow roots cannot be enumerated and are outside coverage.',
  'Automated checks cover only part of WCAG; manual review is required.',
];

/* ------------------------------------------------------------------ */
/* Standards presets                                                   */
/* ------------------------------------------------------------------ */

export type StandardPresetId = 'wcag20-a' | 'wcag20-aa' | 'wcag21-a' | 'wcag21-aa' | 'wcag22-a' | 'wcag22-aa' | 'wcag22-aaa';

export interface StandardPreset {
  id: StandardPresetId;
  label: string;
  version: '2.0' | '2.1' | '2.2';
  level: 'A' | 'AA' | 'AAA';
  /** Engine tags selected by this preset; later versions include earlier-version tags. */
  tags: readonly string[];
  /** Shown next to the preset when it needs qualification. */
  note: string | null;
}

const A20 = ['wcag2a'] as const;
const AA20 = [...A20, 'wcag2aa'] as const;
const A21 = [...A20, 'wcag21a'] as const;
const AA21 = [...AA20, 'wcag21a', 'wcag21aa'] as const;

/**
 * Only tags that exist in the pinned engine are used: axe-core has no `wcag22a`, `wcag21aaa` or `wcag22aaa`
 * tags, so the 2.2 A preset equals 2.1 A and the AAA preset adds the few `wcag2aaa` checks it supports.
 */
export const STANDARD_PRESETS: readonly StandardPreset[] = [
  { id: 'wcag20-a', label: 'WCAG 2.0 A', version: '2.0', level: 'A', tags: A20, note: null },
  { id: 'wcag20-aa', label: 'WCAG 2.0 AA', version: '2.0', level: 'AA', tags: AA20, note: null },
  { id: 'wcag21-a', label: 'WCAG 2.1 A', version: '2.1', level: 'A', tags: A21, note: null },
  { id: 'wcag21-aa', label: 'WCAG 2.1 AA', version: '2.1', level: 'AA', tags: AA21, note: null },
  {
    id: 'wcag22-a',
    label: 'WCAG 2.2 A',
    version: '2.2',
    level: 'A',
    tags: A21,
    note: 'The engine has no automated checks for criteria new at WCAG 2.2 level A.',
  },
  { id: 'wcag22-aa', label: 'WCAG 2.2 AA', version: '2.2', level: 'AA', tags: [...AA21, 'wcag22aa'], note: null },
  {
    id: 'wcag22-aaa',
    label: 'WCAG 2.2 AA + supported AAA',
    version: '2.2',
    level: 'AAA',
    tags: [...AA21, 'wcag22aa', 'wcag2aaa'],
    note: 'Adds only the few AAA criteria the engine can check automatically.',
  },
];

export const DEFAULT_PRESET: StandardPresetId = 'wcag22-aa';
export const BEST_PRACTICE_TAG = 'best-practice';
/** Rules carrying these tags are never run (experimental or retired criteria). */
export const EXCLUDED_TAGS: readonly string[] = ['experimental', 'deprecated', 'wcag2a-obsolete'];

const PRESET_BY_ID = new Map(STANDARD_PRESETS.map((p) => [p.id, p]));

export function isPresetId(v: unknown): v is StandardPresetId {
  return typeof v === 'string' && PRESET_BY_ID.has(v as StandardPresetId);
}

export function getPreset(id: StandardPresetId): StandardPreset {
  const p = PRESET_BY_ID.get(id);
  if (!p) throw new Error(`Unknown accessibility preset: ${id}`);
  return p;
}

/** Engine tags to run for a preset; best practices are selected separately so they can be labelled. */
export function presetRunTags(id: StandardPresetId, bestPractices: boolean): string[] {
  const tags = [...getPreset(id).tags];
  if (bestPractices) tags.push(BEST_PRACTICE_TAG);
  return tags;
}

/* ------------------------------------------------------------------ */
/* Classification                                                      */
/* ------------------------------------------------------------------ */

export type Impact = 'critical' | 'serious' | 'moderate' | 'minor' | 'unknown';
export const IMPACTS: readonly Impact[] = ['critical', 'serious', 'moderate', 'minor', 'unknown'];

/** Engine result categories, kept distinct: `incomplete` (needs review) is never a pass. */
export type RuleOutcome = 'violation' | 'incomplete' | 'pass' | 'inapplicable';
export const RULE_OUTCOMES: readonly RuleOutcome[] = ['violation', 'incomplete', 'pass', 'inapplicable'];

/** `wcag` when the rule maps to the selected preset, `best-practice` when only labelled as such. */
export type RuleCategory = 'wcag' | 'best-practice' | 'other';

export function normalizeImpact(v: unknown): Impact {
  return v === 'critical' || v === 'serious' || v === 'moderate' || v === 'minor' ? v : 'unknown';
}

export function classifyRule(tags: readonly string[], presetTags: readonly string[]): RuleCategory {
  if (tags.some((t) => presetTags.includes(t))) return 'wcag';
  if (tags.includes(BEST_PRACTICE_TAG)) return 'best-practice';
  return 'other';
}

/**
 * Success-criterion numbers from engine tags (`wcag143` -> `1.4.3`, `wcag1412` -> `1.4.12`).
 * WCAG principles and guidelines are single digits, so the remainder is the criterion number.
 */
export function wcagCriteria(tags: readonly string[]): string[] {
  const out: string[] = [];
  for (const t of tags) {
    const m = /^wcag([1-4])([1-9])(\d{1,2})$/.exec(t);
    if (m) out.push(`${m[1]}.${m[2]}.${m[3]}`);
  }
  return [...new Set(out)].sort(compareCriteria);
}

function compareCriteria(a: string, b: string): number {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] - pb[i];
  return 0;
}

/* ------------------------------------------------------------------ */
/* Targets                                                             */
/* ------------------------------------------------------------------ */

/**
 * Shadow-aware structural locator: each segment is a CSS selector evaluated inside the shadow root of the
 * element matched by the previous segment (same shape as axe-core's `target`). Exported as text, never
 * evaluated as script.
 */
export type Locator = string[];

/** Short-lived opaque handle to a live node, scoped to runtime generation and scan. */
export type TargetRef = string;

export function formatLocator(locator: Locator): string {
  return locator.join(' >>> ');
}

/* ------------------------------------------------------------------ */
/* Limits                                                              */
/* ------------------------------------------------------------------ */

export const A11Y_LIMITS = {
  /** Node details retained per rule result; aggregate `nodeCount` stays exact. */
  nodesPerRule: 100,
  /** Node details retained across a whole scan. */
  nodesPerScan: 5000,
  /** Characters of a bounded node preview (shown as text, never rendered). */
  snippetChars: 300,
  /** Characters of a single engine check message. */
  messageChars: 500,
  locatorSegmentChars: 512,
  locatorSegments: 16,
  /** Rule results per result page. */
  pageSize: 50,
  /** Watchdog after which a scan is reported as timed out (cannot interrupt blocked JS). */
  scanTimeoutMs: 120_000,
  /** Live target references kept by the page runtime. */
  liveTargets: 10_000,
  overlayIndicators: 300,
  inventoryItems: 2000,
  tabStops: 2000,
  focusEvents: 500,
  /** Runtime lease duration; listeners/overlays are cleaned up when not renewed. */
  leaseMs: 30_000,
  stateLabelChars: 80,
  noteChars: 2000,
  /** Saved snapshot retention: whichever limit is reached first. */
  maxSnapshots: 50,
  maxSnapshotBytes: 20 * 1024 * 1024,
} as const;

/* ------------------------------------------------------------------ */
/* Scan options, jobs and results                                      */
/* ------------------------------------------------------------------ */

export interface A11yScanOptions {
  preset: StandardPresetId;
  bestPractices: boolean;
  /** Optional user label for the page state (memory-only unless explicitly saved). */
  stateLabel: string | null;
}

export const DEFAULT_SCAN_OPTIONS: A11yScanOptions = { preset: DEFAULT_PRESET, bestPractices: true, stateLabel: null };

/** `selected` resolves `$0` at start; it never falls back to the whole page. */
export type A11yScanTargetRequest = { kind: 'page' } | { kind: 'selected' } | { kind: 'target'; target: TargetRef };

export type A11yScanScope = { kind: 'page' } | { kind: 'element'; locator: Locator; description: string };

export interface A11yCoverage {
  /** Open shadow roots included in the scan. */
  openShadowRoots: number;
  /** `<iframe>`/`<frame>` elements whose documents were not scanned. */
  unscannedFrames: number;
  /** Fixed caveats (closed shadow roots, frames, etc.). */
  notes: string[];
}

export type A11yJobStage = 'preparing' | 'running' | 'processing' | 'completed' | 'failed' | 'cancelled' | 'timed-out';

export function isTerminalStage(stage: A11yJobStage): boolean {
  return stage === 'completed' || stage === 'failed' || stage === 'cancelled' || stage === 'timed-out';
}

export interface A11yScanMeta {
  scanId: string;
  startedAt: number;
  finishedAt: number | null;
  engine: { name: string; version: string };
  preset: StandardPresetId;
  bestPractices: boolean;
  /** Tags actually passed to the engine. */
  runTags: string[];
  ruleSetSignature: string;
  scope: A11yScanScope;
  stateLabel: string | null;
  /** Exact live page URL; memory-only, sanitised before persistence/export. */
  url: string;
  title: string;
  coverage: A11yCoverage;
}

export interface OutcomeCounts {
  violation: number;
  incomplete: number;
  pass: number;
  inapplicable: number;
}

export interface A11yScanSummary {
  /** Rule results per outcome (a rule may appear under several outcomes). */
  rules: OutcomeCounts;
  /** Exact affected-node counts per outcome, independent of retention caps. */
  nodes: OutcomeCounts;
  /** Violation node counts by impact. */
  violationsByImpact: Record<Impact, number>;
  /** Needs-review node counts by impact. */
  incompleteByImpact: Record<Impact, number>;
  /** Some node details were dropped by retention caps (counts remain exact). */
  detailsTruncated: boolean;
}

export interface A11yJobStatus {
  scanId: string;
  stage: A11yJobStage;
  startedAt: number;
  updatedAt: number;
  error: { code: string; message: string } | null;
  meta: A11yScanMeta | null;
  summary: A11yScanSummary | null;
}

export interface CheckMessage {
  id: string;
  impact: Impact;
  message: string;
}

/** Contrast data reported by the engine; values are absent when it could not determine them. */
export interface ContrastData {
  foreground: string | null;
  background: string | null;
  ratio: number | null;
  expectedRatio: number | null;
  fontSize: string | null;
  fontWeight: string | null;
  /** Engine reason key for needs-review cases (e.g. background image, gradient, overlap). */
  reason: string | null;
}

export interface A11yNodeResult {
  /** `null` when the node could not be referenced (e.g. disconnected during processing). */
  target: TargetRef | null;
  locator: Locator;
  /** Bounded sanitised markup preview, displayed as text only. */
  snippet: string;
  impact: Impact;
  failureSummary: string | null;
  any: CheckMessage[];
  all: CheckMessage[];
  none: CheckMessage[];
  contrast: ContrastData | null;
}

export interface A11yRuleResult {
  id: string;
  outcome: RuleOutcome;
  category: RuleCategory;
  impact: Impact;
  tags: string[];
  /** Success criteria referenced by the rule (`1.4.3`). */
  criteria: string[];
  description: string;
  help: string;
  helpUrl: string;
  /** Exact number of nodes for this rule/outcome. */
  nodeCount: number;
  nodes: A11yNodeResult[];
  nodesTruncated: boolean;
}

export interface A11yResultPage {
  scanId: string;
  outcome: RuleOutcome;
  offset: number;
  total: number;
  rules: A11yRuleResult[];
}

/* ------------------------------------------------------------------ */
/* DOM inspection                                                      */
/* ------------------------------------------------------------------ */

export type InventoryKind = 'headings' | 'landmarks' | 'images' | 'controls' | 'forms' | 'aria';
export const INVENTORY_KINDS: readonly InventoryKind[] = ['headings', 'landmarks', 'images', 'controls', 'forms', 'aria'];

export interface InventoryItem {
  target: TargetRef | null;
  locator: Locator;
  tag: string;
  role: string | null;
  /** Computed accessible name (DOM-derived, not a native accessibility-tree value). */
  name: string;
  description: string;
  /** Heading level, when applicable. */
  level: number | null;
  /** Allowlisted raw attributes (ARIA, alt, title, for, type, tabindex, …), bounded. */
  attributes: Record<string, string>;
  hidden: boolean;
  inShadowRoot: boolean;
  /** Heuristic observations (e.g. `empty-name`, `skipped-level`, `broken-reference`). */
  flags: string[];
}

export interface InventoryResult {
  kind: InventoryKind;
  scope: A11yScanScope;
  items: InventoryItem[];
  total: number;
  truncated: boolean;
  createdAt: number;
}

export interface TabStop {
  index: number;
  target: TargetRef | null;
  locator: Locator;
  tag: string;
  role: string | null;
  name: string;
  tabIndex: number;
  positiveTabIndex: boolean;
  inShadowRoot: boolean;
}

export interface TabOrderResult {
  /** Estimated sequential order from DOM/tabindex rules; not observed browser behaviour. */
  stops: TabStop[];
  total: number;
  truncated: boolean;
  createdAt: number;
}

/** Focus change observed while the user operated the page; no keystrokes or values are recorded. */
export interface FocusRecord {
  seq: number;
  t: number;
  target: TargetRef | null;
  locator: Locator;
  tag: string;
  role: string | null;
  name: string;
  /** Index in the latest estimated tab order, when the element is in it. */
  estimatedIndex: number | null;
}

export interface FocusRecording {
  active: boolean;
  startedAt: number | null;
  records: FocusRecord[];
  dropped: number;
}

export type OverlayMode = 'none' | 'targets' | 'tab-order';

/* ------------------------------------------------------------------ */
/* Guided checks                                                       */
/* ------------------------------------------------------------------ */

export type ManualStatus = 'not-tested' | 'pass' | 'fail' | 'not-applicable';

export interface ManualOutcome {
  checkId: string;
  status: ManualStatus;
  note: string;
  targets: Locator[];
  updatedAt: number;
  /** Page-state key the judgement was made against; mismatches mark it stale. */
  stateKey: string;
}

/* ------------------------------------------------------------------ */
/* Command contract                                                    */
/* ------------------------------------------------------------------ */

export interface A11yCapabilities {
  engineLoaded: boolean;
  engineVersion: string | null;
  /** A page-owned `window.axe` exists; it is never used or replaced. */
  pageAxePresent: boolean;
  activeScanId: string | null;
  isTopFrame: boolean;
  generation: string;
}

export interface A11yCommandMap {
  A11Y_CAPABILITIES: { req: Record<string, never>; res: A11yCapabilities };
  /** Renews the lease that keeps overlays/listeners alive while the panel uses them. */
  A11Y_LEASE: { req: Record<string, never>; res: { expiresAt: number } };
  A11Y_SCAN_START: {
    req: { options: A11yScanOptions; target: A11yScanTargetRequest };
    res: { scanId: string };
  };
  A11Y_SCAN_STATUS: { req: { scanId: string }; res: A11yJobStatus };
  A11Y_SCAN_RESULTS: {
    req: { scanId: string; outcome: RuleOutcome; offset: number; limit: number };
    res: A11yResultPage;
  };
  /** Logical cancellation: late engine results are discarded, running work is not pre-empted. */
  A11Y_SCAN_CANCEL: { req: { scanId: string }; res: { cancelled: boolean } };
  A11Y_SCAN_RELEASE: { req: { scanId: string }; res: { released: boolean } };
  A11Y_SELECTED_ELEMENT: {
    req: Record<string, never>;
    res: { target: TargetRef; locator: Locator; description: string };
  };
  A11Y_INVENTORY: { req: { kind: InventoryKind; target?: TargetRef | null }; res: InventoryResult };
  A11Y_TAB_ORDER: { req: { target?: TargetRef | null }; res: TabOrderResult };
  A11Y_HIGHLIGHT: {
    req: { mode: OverlayMode; targets?: TargetRef[]; scrollTo?: TargetRef | null };
    res: { shown: number; capped: boolean; missing: number };
  };
  A11Y_CLEAR_OVERLAYS: { req: Record<string, never>; res: { cleared: boolean } };
  A11Y_REVEAL: { req: { target: TargetRef }; res: { revealed: boolean } };
  /** Resolves the Vue component owning a target, when the page has an inspectable Vue runtime. */
  A11Y_COMPONENT_OF: { req: { target: TargetRef }; res: { ref: string; name: string } | null };
  A11Y_FOCUS_START: { req: Record<string, never>; res: FocusRecording };
  A11Y_FOCUS_READ: { req: { since?: number }; res: FocusRecording };
  A11Y_FOCUS_STOP: { req: Record<string, never>; res: FocusRecording };
}

export type A11yCommandName = keyof A11yCommandMap;
