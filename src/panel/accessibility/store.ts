import { computed, reactive, shallowRef } from 'vue';
import type { Bridge } from '../../bridge/client';
import {
  A11Y_LIMITS,
  DEFAULT_SCAN_OPTIONS,
  RULE_OUTCOMES,
  formatLocator,
  getPreset,
  isTerminalStage,
  type A11yJobStage,
  type A11yJobStatus,
  type A11yRuleResult,
  type A11yScanOptions,
  type FocusRecording,
  type Impact,
  type InventoryKind,
  type InventoryResult,
  type Locator,
  type ManualOutcome,
  type ManualStatus,
  type OverlayMode,
  type RuleCategory,
  type RuleOutcome,
  type StandardPresetId,
  type TabOrderResult,
  type TargetRef,
} from '../../shared/accessibility-protocol';
import { computeScore, sanitizeLabel, summarizeRules, type A11yScore } from '../../shared/accessibility-model';
import { createA11yHistory } from './history';
import type { SnapshotRepository } from './repository';

export type A11yView = 'overview' | 'issues' | 'contrast' | 'structure' | 'keyboard' | 'guided' | 'history';
export const A11Y_VIEWS: { id: A11yView; label: string }[] = [
  { id: 'overview', label: 'Overview' },
  { id: 'issues', label: 'Issues' },
  { id: 'contrast', label: 'Contrast' },
  { id: 'structure', label: 'Structure' },
  { id: 'keyboard', label: 'Keyboard' },
  { id: 'guided', label: 'Guided checks' },
  { id: 'history', label: 'History & reports' },
];

export type ScanKind = 'page' | 'selected';

export interface A11yEnv {
  bridge: Pick<Bridge, 'send' | 'ensureAccessibility'>;
  copy(text: string): Promise<void>;
  download(filename: string, mime: string, content: string): void;
  /** Live page URL (memory-only); used to mark results stale after SPA navigation. */
  getUrl?(): Promise<string | null>;
  /** Opens a Vue component in the Inspector tab. */
  openComponent?(ref: string): Promise<void> | void;
  now?(): number;
  /** Poll interval while a scan is running. */
  pollMs?: number;
  /** Lease renewal interval while the panel is visible. */
  leaseMs?: number;
  /** Focus-recording poll interval. */
  focusPollMs?: number;
  /** Saved-snapshot storage (IndexedDB in the extension); `null` disables history. */
  repository?: SnapshotRepository | null;
  toolVersion?: string;
}

export interface IssueFilters {
  search: string;
  outcome: RuleOutcome;
  impact: Impact | 'all';
  category: RuleCategory | 'all';
}

export interface CurrentScan {
  scanId: string;
  kind: ScanKind;
  stage: A11yJobStage;
  startedAt: number;
  error: { code: string; message: string } | null;
  status: A11yJobStatus | null;
  /** Every result page was fetched; otherwise the score is unavailable. */
  resultsComplete: boolean;
}

const STAGE_LABEL: Record<A11yJobStage, string> = {
  preparing: 'Preparing',
  running: 'Running checks',
  processing: 'Processing results',
  completed: 'Completed',
  failed: 'Failed',
  cancelled: 'Cancelled',
  'timed-out': 'Timed out (page unresponsive)',
};
export const stageLabel = (s: A11yJobStage): string => STAGE_LABEL[s];

export const IMPACT_RANK: Record<Impact, number> = { critical: 0, serious: 1, moderate: 2, minor: 3, unknown: 4 };

export function ruleKey(r: Pick<A11yRuleResult, 'id' | 'outcome'>): string {
  return `${r.outcome}:${r.id}`;
}

export function createA11yStore(env: A11yEnv) {
  const { bridge } = env;
  const now = env.now ?? Date.now;
  const POLL_MS = env.pollMs ?? 250;
  const LEASE_MS = env.leaseMs ?? 10_000;
  const FOCUS_POLL_MS = env.focusPollMs ?? 500;

  const state = reactive({
    view: 'overview' as A11yView,
    enabled: false,
    visible: true,
    options: { ...DEFAULT_SCAN_OPTIONS } as A11yScanOptions,
    /** What the primary Scan action covers; chosen under Scan options. */
    scope: 'page' as ScanKind,
    stateLabel: '',
    engineVersion: null as string | null,
    pageAxePresent: false,
    scan: null as CurrentScan | null,
    loadingResults: false,
    /** Results no longer reflect the live page (navigation, SPA route change, runtime reload). */
    stale: false,
    staleReason: '',
    /** Live element references were released by the page (lease expiry, navigation or reload). */
    refsLost: false,
    generation: null as string | null,
    url: null as string | null,
    /** Increments on every full navigation; part of the manual-review state key. */
    pageEpoch: 0,
    filters: { search: '', outcome: 'violation', impact: 'all', category: 'all' } as IssueFilters,
    selectedRule: null as string | null,
    overlay: 'none' as OverlayMode,
    overlayInfo: null as { shown: number; capped: boolean; missing: number } | null,
    inventoryKind: 'headings' as InventoryKind,
    inventoryBusy: false,
    tabOrderBusy: false,
    focus: { active: false, startedAt: null as number | null, dropped: 0 },
    manual: {} as Record<string, ManualOutcome>,
    toast: '',
    error: '',
  });

  /** Rule results are large and immutable once fetched: keep them out of deep reactivity. */
  const results = shallowRef<A11yRuleResult[]>([]);
  const inventories = shallowRef<Partial<Record<InventoryKind, InventoryResult>>>({});
  const tabOrder = shallowRef<TabOrderResult | null>(null);
  const focusRecords = shallowRef<FocusRecording['records']>([]);

  /** Bumped on disable/navigation so late async work from an older page is discarded. */
  let epoch = 0;
  let lastContact = 0;
  let leaseTimer: ReturnType<typeof setInterval> | undefined;
  let focusTimer: ReturnType<typeof setInterval> | undefined;
  let toastTimer: ReturnType<typeof setTimeout> | undefined;
  let scanning = false;

  function toast(msg: string) {
    state.toast = msg;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (state.toast = ''), 3500);
  }

  const hasLiveData = () => !!state.scan || Object.keys(inventories.value).length > 0 || !!tabOrder.value;

  function markStale(reason: string) {
    if (!hasLiveData()) return;
    state.stale = true;
    state.staleReason = reason;
  }

  /* ----------------------------- engine ------------------------------ */

  async function ensureEngine(): Promise<boolean> {
    const r = await bridge.ensureAccessibility();
    if (!r.ok) {
      state.error = r.error.message;
      return false;
    }
    state.error = '';
    state.engineVersion = r.data.engineVersion;
    state.pageAxePresent = r.data.pageAxePresent;
    if (state.generation && state.generation !== r.data.generation) {
      state.refsLost = true;
      markStale('The page runtime was reloaded since these results were collected.');
    }
    state.generation = r.data.generation;
    lastContact = now();
    updateTimers();
    return true;
  }

  function touch() {
    lastContact = now();
  }

  function handleActionError(error: { code: string; message: string }) {
    if (error.code === 'STALE_REFERENCE' || error.code === 'NOT_FOUND') toast(`${error.message} Rescan to refresh element references.`);
    else toast(error.message);
  }

  /* ------------------------------ scans ------------------------------ */

  async function scan(kind: ScanKind) {
    if (!state.enabled || scanning) return;
    scanning = true;
    const myEpoch = epoch;
    try {
      if (!(await ensureEngine()) || myEpoch !== epoch) return;
      await clearOverlays();
      const options: A11yScanOptions = { ...state.options, stateLabel: sanitizeLabel(state.stateLabel) };
      const start = await bridge.send('A11Y_SCAN_START', { options, target: { kind } });
      if (myEpoch !== epoch) return;
      if (!start.ok) {
        state.error = start.error.message;
        return;
      }
      touch();
      const scanId = start.data.scanId;
      const previous = state.scan?.scanId;
      if (previous) void bridge.send('A11Y_SCAN_RELEASE', { scanId: previous });
      results.value = [];
      state.selectedRule = null;
      state.stale = false;
      state.staleReason = '';
      state.refsLost = false;
      state.error = '';
      state.scan = { scanId, kind, stage: 'preparing', startedAt: now(), error: null, status: null, resultsComplete: false };
      await pollUntilDone(scanId, myEpoch);
      if (myEpoch !== epoch || state.scan?.scanId !== scanId) return;
      if (state.scan.stage === 'completed') {
        await loadAllResults(scanId, myEpoch);
        state.url = state.scan?.status?.meta?.url ?? state.url;
      } else if (state.scan.error) {
        state.error = state.scan.error.message;
      }
    } finally {
      scanning = false;
    }
  }

  async function rescan() {
    await scan(state.scan?.kind ?? 'page');
  }

  async function pollUntilDone(scanId: string, myEpoch: number) {
    for (;;) {
      const r = await bridge.send('A11Y_SCAN_STATUS', { scanId });
      if (myEpoch !== epoch || state.scan?.scanId !== scanId) return;
      if (!r.ok) {
        state.scan = { ...state.scan, stage: 'failed', error: r.error };
        return;
      }
      touch();
      state.scan = { ...state.scan, stage: r.data.stage, status: r.data, error: r.data.error };
      if (isTerminalStage(r.data.stage)) return;
      await sleep(POLL_MS);
    }
  }

  async function loadAllResults(scanId: string, myEpoch: number) {
    state.loadingResults = true;
    const all: A11yRuleResult[] = [];
    let complete = true;
    try {
      for (const outcome of RULE_OUTCOMES) {
        for (let offset = 0; ; ) {
          const page = await bridge.send('A11Y_SCAN_RESULTS', { scanId, outcome, offset, limit: A11Y_LIMITS.pageSize });
          if (myEpoch !== epoch) return;
          if (!page.ok) {
            complete = false;
            state.error = `Could not load all results: ${page.error.message}`;
            break;
          }
          all.push(...page.data.rules);
          offset += page.data.rules.length;
          if (offset >= page.data.total || page.data.rules.length === 0) break;
        }
      }
    } finally {
      state.loadingResults = false;
    }
    touch();
    results.value = all;
    if (state.scan) state.scan = { ...state.scan, resultsComplete: complete };
  }

  async function cancel() {
    const s = state.scan;
    if (!s || isTerminalStage(s.stage)) return;
    const r = await bridge.send('A11Y_SCAN_CANCEL', { scanId: s.scanId });
    if (!r.ok) toast(r.error.message);
  }

  const isScanning = computed(() => !!state.scan && !isTerminalStage(state.scan.stage));
  const meta = computed(() => state.scan?.status?.meta ?? null);
  const completed = computed(() => state.scan?.stage === 'completed' && !state.loadingResults);
  const summary = computed(() => (completed.value ? summarizeRules(results.value) : null));

  const score = computed<A11yScore | null>(() => {
    const s = state.scan;
    const m = meta.value;
    if (!s || !m) return null;
    return computeScore({ stage: s.stage, evaluationComplete: s.resultsComplete, scope: m.scope, coverage: m.coverage, rules: results.value });
  });

  /* ----------------------------- filters ----------------------------- */

  const filteredRules = computed(() => {
    const f = state.filters;
    const q = f.search.trim().toLowerCase();
    return results.value
      .filter((r) => r.outcome === f.outcome)
      .filter((r) => f.impact === 'all' || r.impact === f.impact || r.nodes.some((n) => n.impact === f.impact))
      .filter((r) => f.category === 'all' || r.category === f.category)
      .filter(
        (r) =>
          !q ||
          r.id.toLowerCase().includes(q) ||
          r.help.toLowerCase().includes(q) ||
          r.description.toLowerCase().includes(q) ||
          r.tags.some((t) => t.toLowerCase().includes(q)) ||
          r.criteria.some((c) => c.includes(q)),
      )
      .sort((a, b) => IMPACT_RANK[a.impact] - IMPACT_RANK[b.impact] || b.nodeCount - a.nodeCount || a.id.localeCompare(b.id));
  });

  const selectedRule = computed(() => results.value.find((r) => ruleKey(r) === state.selectedRule) ?? null);

  function showIssues(filters: Partial<IssueFilters>) {
    Object.assign(state.filters, { impact: 'all', category: 'all', search: '' }, filters);
    state.selectedRule = null;
    void setView('issues');
  }

  function setPreset(id: StandardPresetId) {
    state.options.preset = getPreset(id).id;
  }

  /* -------------------------- live actions --------------------------- */

  const liveActions = computed(() => state.enabled && !state.refsLost && !state.stale);

  async function highlight(target: TargetRef | null) {
    if (!target) return toast('This element could not be referenced; copy its locator instead.');
    const r = await bridge.send('A11Y_HIGHLIGHT', { mode: 'targets', targets: [target], scrollTo: target });
    if (!r.ok) return handleActionError(r.error);
    touch();
    state.overlay = 'targets';
    state.overlayInfo = r.data;
    if (r.data.missing) toast('The element is no longer in the page or has no visible box.');
  }

  /** Overlays every node of the given (or filtered) rules; the page runtime caps visible indicators. */
  async function highlightRules(rules: readonly A11yRuleResult[] = filteredRules.value) {
    const targets = rules.flatMap((r) => r.nodes.map((n) => n.target)).filter((t): t is TargetRef => !!t);
    if (!targets.length) return toast('No live elements to highlight for the current filter.');
    const r = await bridge.send('A11Y_HIGHLIGHT', { mode: 'targets', targets: targets.slice(0, A11Y_LIMITS.overlayIndicators * 4) });
    if (!r.ok) return handleActionError(r.error);
    touch();
    state.overlay = 'targets';
    state.overlayInfo = r.data;
  }

  async function showTabOrderOverlay() {
    if (!tabOrder.value) await loadTabOrder();
    if (!tabOrder.value) return;
    const r = await bridge.send('A11Y_HIGHLIGHT', { mode: 'tab-order' });
    if (!r.ok) return handleActionError(r.error);
    touch();
    state.overlay = 'tab-order';
    state.overlayInfo = r.data;
  }

  async function clearOverlays() {
    if (state.overlay === 'none' && !state.overlayInfo) return;
    state.overlay = 'none';
    state.overlayInfo = null;
    await bridge.send('A11Y_CLEAR_OVERLAYS', {});
  }

  async function reveal(target: TargetRef | null) {
    if (!target) return toast('This element could not be referenced; copy its locator instead.');
    const r = await bridge.send('A11Y_REVEAL', { target });
    if (!r.ok) return handleActionError(r.error);
    touch();
  }

  async function copyLocator(locator: Locator) {
    await env.copy(formatLocator(locator));
    toast('Locator copied');
  }

  /** Optional Vue owner link; a missing owner never blocks DOM actions. */
  async function openComponent(target: TargetRef | null) {
    if (!target) return toast('This element could not be referenced.');
    const r = await bridge.send('A11Y_COMPONENT_OF', { target });
    if (!r.ok) return handleActionError(r.error);
    if (!r.data) return toast('No Vue component owns this element (or the page has no inspectable Vue app).');
    if (!env.openComponent) return toast(`Owned by <${r.data.name}>`);
    await env.openComponent(r.data.ref);
  }

  /* --------------------------- inspection ---------------------------- */

  async function loadInventory(kind: InventoryKind = state.inventoryKind) {
    state.inventoryKind = kind;
    if (!state.enabled) return;
    state.inventoryBusy = true;
    const myEpoch = epoch;
    try {
      if (!(await ensureEngine()) || myEpoch !== epoch) return;
      const r = await bridge.send('A11Y_INVENTORY', { kind });
      if (myEpoch !== epoch) return;
      if (!r.ok) return toast(r.error.message);
      inventories.value = { ...inventories.value, [kind]: r.data };
      if (!state.scan) {
        state.stale = false;
        state.refsLost = false;
      }
    } finally {
      state.inventoryBusy = false;
    }
  }

  async function loadTabOrder() {
    if (!state.enabled) return;
    state.tabOrderBusy = true;
    const myEpoch = epoch;
    try {
      if (!(await ensureEngine()) || myEpoch !== epoch) return;
      const r = await bridge.send('A11Y_TAB_ORDER', {});
      if (myEpoch !== epoch) return;
      if (!r.ok) return toast(r.error.message);
      tabOrder.value = r.data;
      if (state.overlay === 'tab-order') {
        const h = await bridge.send('A11Y_HIGHLIGHT', { mode: 'tab-order' });
        if (h.ok) state.overlayInfo = h.data;
      }
    } finally {
      state.tabOrderBusy = false;
    }
  }

  function applyFocus(rec: FocusRecording, append: boolean) {
    state.focus = { active: rec.active, startedAt: rec.startedAt, dropped: rec.dropped };
    if (!append) focusRecords.value = rec.records;
    else if (rec.records.length) focusRecords.value = [...focusRecords.value, ...rec.records].slice(-A11Y_LIMITS.focusEvents);
  }

  async function startFocusRecording() {
    if (!state.enabled || state.focus.active) return;
    if (!(await ensureEngine())) return;
    const r = await bridge.send('A11Y_FOCUS_START', {});
    if (!r.ok) return toast(r.error.message);
    touch();
    applyFocus(r.data, false);
    updateTimers();
  }

  async function readFocus() {
    if (!state.focus.active) return;
    const since = focusRecords.value.at(-1)?.seq ?? 0;
    const r = await bridge.send('A11Y_FOCUS_READ', { since });
    if (!r.ok) {
      state.focus.active = false;
      updateTimers();
      return handleActionError(r.error);
    }
    touch();
    applyFocus(r.data, true);
    if (!r.data.active) updateTimers();
  }

  async function stopFocusRecording() {
    if (!state.focus.active) return;
    state.focus.active = false;
    updateTimers();
    const since = focusRecords.value.at(-1)?.seq ?? 0;
    const r = await bridge.send('A11Y_FOCUS_STOP', {});
    if (r.ok) applyFocus({ ...r.data, records: r.data.records.filter((x) => x.seq > since) }, true);
  }

  function clearFocusRecords() {
    focusRecords.value = [];
    state.focus.dropped = 0;
  }

  /* ----------------------------- history ----------------------------- */

  const history = createA11yHistory({
    repository: env.repository ?? null,
    toolVersion: env.toolVersion ?? 'dev',
    live: () => {
      const m = meta.value;
      const sc = score.value;
      if (!completed.value || !m || !sc) return null;
      return { meta: m, rules: results.value, score: sc, manual: Object.values(state.manual), stateKey: stateKey.value };
    },
    download: env.download,
    now,
    toast,
  });

  /* -------------------------- manual checks -------------------------- */

  /** Identifies the page state manual judgements were made against (memory-only). */
  const stateKey = computed(() => `${state.pageEpoch}|${state.url ?? ''}|${sanitizeLabel(state.stateLabel) ?? ''}`);

  function setManual(checkId: string, patch: Partial<Pick<ManualOutcome, 'status' | 'note' | 'targets'>>) {
    const prev = state.manual[checkId] ?? { checkId, status: 'not-tested' as ManualStatus, note: '', targets: [], updatedAt: 0, stateKey: '' };
    const note = patch.note !== undefined ? patch.note.slice(0, A11Y_LIMITS.noteChars) : prev.note;
    state.manual[checkId] = { ...prev, ...patch, note, updatedAt: now(), stateKey: stateKey.value };
  }

  function isManualStale(o: ManualOutcome | undefined): boolean {
    return !!o && o.status !== 'not-tested' && o.stateKey !== stateKey.value;
  }

  async function attachSelectedElement(checkId: string) {
    if (!state.enabled) return;
    if (!(await ensureEngine())) return;
    const r = await bridge.send('A11Y_SELECTED_ELEMENT', {});
    if (!r.ok) return toast(r.error.message);
    const targets = state.manual[checkId]?.targets ?? [];
    const key = formatLocator(r.data.locator);
    if (targets.some((t) => formatLocator(t) === key)) return toast('Element already attached');
    setManual(checkId, { targets: [...targets, r.data.locator].slice(-20) });
  }

  function detachTarget(checkId: string, index: number) {
    const targets = [...(state.manual[checkId]?.targets ?? [])];
    targets.splice(index, 1);
    setManual(checkId, { targets });
  }

  function resetManual() {
    state.manual = {};
  }

  /* ---------------------------- lifecycle ---------------------------- */

  function updateTimers() {
    clearInterval(leaseTimer);
    clearInterval(focusTimer);
    leaseTimer = focusTimer = undefined;
    if (!state.enabled || !state.visible || !state.generation) return;
    leaseTimer = setInterval(() => void renewLease(), LEASE_MS);
    if (state.focus.active) focusTimer = setInterval(() => void readFocus(), FOCUS_POLL_MS);
  }

  async function renewLease() {
    if (!state.enabled || !state.generation) return;
    const expired = lastContact > 0 && now() - lastContact >= A11Y_LIMITS.leaseMs;
    const r = await bridge.send('A11Y_LEASE', {});
    if (!r.ok) return;
    if (expired) {
      state.refsLost = true;
      state.focus.active = false;
      state.overlay = 'none';
      state.overlayInfo = null;
      markStale('The page released element references while the panel was inactive. Rescan to use page actions.');
      updateTimers();
    }
    lastContact = now();
    if (env.getUrl) {
      const url = await env.getUrl();
      if (url && state.url && url !== state.url) {
        state.url = url;
        markStale('The page URL changed since the last scan.');
      } else if (url && !state.url) state.url = url;
    }
  }

  /** Overlays and focus listeners only live while the panel is in use. */
  async function quiesce() {
    const hadOverlay = state.overlay !== 'none' || !!state.overlayInfo;
    state.overlay = 'none';
    state.overlayInfo = null;
    const wasRecording = state.focus.active;
    state.focus.active = false;
    updateTimers();
    if (!state.generation || !state.enabled) return;
    if (hadOverlay) await bridge.send('A11Y_CLEAR_OVERLAYS', {});
    if (wasRecording) await bridge.send('A11Y_FOCUS_STOP', {});
  }

  function setEnabled(on: boolean) {
    if (on === state.enabled) return;
    state.enabled = on;
    if (!on) reset();
    updateTimers();
  }

  async function setVisible(v: boolean) {
    state.visible = v;
    if (!v) return quiesce();
    updateTimers();
    if (state.generation && state.enabled) await renewLease();
  }

  /** Leaving the Accessibility tab behaves like hiding the panel. */
  async function setActive(active: boolean) {
    if (!active) await quiesce();
  }

  async function setView(v: A11yView) {
    if (state.view === v) return;
    state.view = v;
    // Tab-order overlays belong to the Keyboard view.
    if (state.overlay === 'tab-order' && v !== 'keyboard') await clearOverlays();
  }

  /** Full navigation: the page runtime and every live reference are gone. */
  function onPageNavigated() {
    epoch++;
    state.pageEpoch++;
    state.overlay = 'none';
    state.overlayInfo = null;
    state.focus.active = false;
    state.generation = null;
    state.url = null;
    if (state.scan && !isTerminalStage(state.scan.stage)) state.scan = { ...state.scan, stage: 'cancelled' };
    markStale('The page navigated since these results were collected.');
    if (hasLiveData()) state.refsLost = true;
    inventories.value = {};
    tabOrder.value = null;
    updateTimers();
  }

  /** Disable: forget everything; the runtime and its references are removed with it. */
  function reset() {
    epoch++;
    state.scan = null;
    state.stale = false;
    state.staleReason = '';
    state.refsLost = false;
    state.generation = null;
    state.url = null;
    state.overlay = 'none';
    state.overlayInfo = null;
    state.focus = { active: false, startedAt: null, dropped: 0 };
    state.selectedRule = null;
    state.error = '';
    state.manual = {};
    results.value = [];
    inventories.value = {};
    tabOrder.value = null;
    focusRecords.value = [];
  }

  function dispose() {
    clearInterval(leaseTimer);
    clearInterval(focusTimer);
    clearTimeout(toastTimer);
  }

  return {
    state,
    results,
    inventories,
    tabOrder,
    focusRecords,
    isScanning,
    meta,
    completed,
    summary,
    score,
    filteredRules,
    selectedRule,
    liveActions,
    stateKey,
    history,
    env,
    toast,
    scan,
    rescan,
    cancel,
    setPreset,
    showIssues,
    setView,
    highlight,
    highlightRules,
    showTabOrderOverlay,
    clearOverlays,
    reveal,
    copyLocator,
    openComponent,
    loadInventory,
    loadTabOrder,
    startFocusRecording,
    readFocus,
    stopFocusRecording,
    clearFocusRecords,
    setManual,
    isManualStale,
    attachSelectedElement,
    detachTarget,
    resetManual,
    setEnabled,
    setVisible,
    setActive,
    onPageNavigated,
    renewLease,
    dispose,
  };
}

export type A11yStore = ReturnType<typeof createA11yStore>;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
