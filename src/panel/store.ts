import { computed, reactive, shallowRef } from 'vue';
import { Bridge } from '../bridge/client';
import type {
  ComponentDetails,
  ComponentRef,
  DetectResult,
  Diagnostic,
  NuxtHooksResult,
  PayloadResult,
  RevealTarget,
  SearchMode,
  SourceHints,
  SerializedValue,
  TreeNode,
} from '../shared/protocol';
import type { NuxtPluginInfo, NuxtPluginsResult, SwCommandMap } from '../shared/sw-protocol';
import { hasFingerprints, locateSource, primaryMatch, type ResourceLike, type SourceMatch } from './sourceLocator';
import { diffPaths, searchPaths } from './valueUtils';

export type PayloadView = 'payload' | 'hooks' | 'plugins';
export type Tab = 'components' | 'treeview' | 'payload' | 'performance' | 'accessibility' | 'gtm' | 'diagnostics';

export interface FailureLog {
  time: number;
  command: string;
  code: string;
  message: string;
}

export interface PanelEnv {
  bridge: Bridge;
  /** Origin of the inspected page, or null if not inspectable. */
  getOrigin(): Promise<string | null>;
  /** Origin the inspector was enabled for in this tab, or null when it is disabled (the default). */
  loadEnabledOrigin(): Promise<string | null>;
  saveEnabledOrigin(origin: string | null): Promise<void>;
  copy(text: string): Promise<void>;
  /** Scripts and stylesheets loaded by the inspected page (`inspectedWindow.getResources`). */
  getResources(): Promise<ResourceLike[]>;
  /** Opens a location in the Sources panel (`panels.openResource`). */
  openResource(url: string, line: number, column: number): Promise<void>;
  /** The extension service worker; `null` when it (and therefore deep inspection) is unavailable. */
  sw?: { call<C extends keyof SwCommandMap>(cmd: C, args?: SwCommandMap[C]['req'], timeoutMs?: number): Promise<SwCommandMap[C]['res']> } | null;
}

export interface SourceReport {
  ref: ComponentRef;
  hints: SourceHints;
  matches: SourceMatch[];
  searched: number;
  opened: SourceMatch | null;
}

const POLL_MS = 1500;
const PAYLOAD_POLL_MS = 1000;
const VERIFY_DELAY_MS = 150;
const DEFAULT_TREE_DEPTH = 2;
const EXPAND_ALL_DEPTH = 200;

export function createStore(env: PanelEnv) {
  const state = reactive({
    tab: 'components' as Tab,
    origin: null as string | null,
    enabled: false,
    ready: false,
    visible: true,
    busy: false,
    pageEpoch: 0,
    graphRefresh: 0,

    detect: null as DetectResult | null,
    noRuntime: false,
    fingerprint: '',

    roots: [] as TreeNode[],
    truncated: false,
    expanded: new Set<ComponentRef>(),
    collapsed: new Set<ComponentRef>(),
    query: '',
    searchKinds: [] as SearchMode[],
    filterMatches: true,
    matchRefs: [] as ComponentRef[],
    queryError: '',

    selected: null as ComponentRef | null,
    details: null as ComponentDetails | null,
    sourceReport: null as SourceReport | null,
    sourceBusy: false,
    selectionNotice: '' as string,
    toast: '' as string,
    picking: false,

    payload: null as PayloadResult | null,
    payloadError: '' as string,
    payloadSearch: '',
    liveRefresh: false,
    changed: new Set<string>(),

    payloadView: 'payload' as PayloadView,
    hooksError: '' as string,
    hooksSearch: '',
    hooksOnlyCalled: false,
    /** Id of the hook listener whose source is being searched for. */
    hookSourceBusy: null as number | null,
    pluginsError: '' as string,
    /** Reading plugins needs the debugger, which the user attaches explicitly. */
    pluginsNeedDebugger: false,
    pluginsLoading: false,
    pluginsSearch: '',
    /** Id of the plugin whose source is being opened. */
    pluginSourceBusy: null as number | null,

    autoRefresh: true,
    consoleName: null as string | null,
    failures: [] as FailureLog[],
  });

  // Tree / payload objects can be large and never need deep reactivity.
  const payloadRoot = shallowRef<SerializedValue | null>(null);
  const hooks = shallowRef<NuxtHooksResult | null>(null);
  const plugins = shallowRef<NuxtPluginsResult | null>(null);

  const searchResult = computed(() =>
    payloadRoot.value && state.payloadSearch.trim()
      ? searchPaths(payloadRoot.value, state.payloadSearch)
      : { matches: new Set<string>(), ancestors: new Set<string>() },
  );

  let pollTimer: ReturnType<typeof setInterval> | undefined;
  let payloadTimer: ReturnType<typeof setInterval> | undefined;
  let polling = false;
  let toastTimer: ReturnType<typeof setTimeout> | undefined;

  const bridge = env.bridge;

  function logFailure(command: string, code: string, message: string) {
    state.failures.unshift({ time: Date.now(), command, code, message });
    if (state.failures.length > 100) state.failures.length = 100;
  }

  function toast(msg: string) {
    state.toast = msg;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (state.toast = ''), 3500);
  }

  /* ---------------------------- activation ---------------------------- */

  async function init() {
    state.origin = await env.getOrigin();
    const saved = await env.loadEnabledOrigin();
    // Enabled state follows the tab, but never carries over to a different origin.
    if (saved && state.origin && saved !== state.origin) await env.saveEnabledOrigin(null);
    state.enabled = !!state.origin && saved === state.origin;
    state.ready = true;
    if (state.enabled) await refreshAll();
    updateTimers();
  }

  async function enable() {
    if (!state.origin || state.enabled) return;
    await env.saveEnabledOrigin(state.origin);
    state.enabled = true;
    await refreshAll();
    updateTimers();
  }

  async function disable() {
    if (!state.enabled) return;
    state.enabled = false;
    state.picking = false;
    clearInterval(pickTimer);
    updateTimers();
    await env.saveEnabledOrigin(null);
    await bridge.uninstall();
    state.consoleName = null;
    state.selectionNotice = '';
    resetData();
  }

  function setEnabled(on: boolean) {
    return on ? enable() : disable();
  }

  /** The inspected page performed a full navigation: forget everything tied to the old page. */
  async function onPageNavigated() {
    state.ready = false;
    state.pageEpoch++;
    resetData();
    state.consoleName = null;
    state.selectionNotice = '';
    await init();
  }

  function resetData() {
    state.detect = null;
    state.roots = [];
    state.expanded = new Set();
    state.collapsed = new Set();
    treeDepth = DEFAULT_TREE_DEPTH;
    state.selected = null;
    state.details = null;
    state.sourceReport = null;
    state.payload = null;
    payloadRoot.value = null;
    state.changed = new Set();
    hooks.value = null;
    state.hooksError = '';
    plugins.value = null;
    state.pluginsError = '';
    state.pluginsNeedDebugger = false;
    state.fingerprint = '';
  }

  /* ---------------------------- inspection ---------------------------- */

  async function refreshAll(deep = true) {
    if (!state.enabled) return;
    if (state.tab === 'treeview') {
      state.graphRefresh++;
      return;
    }
    state.busy = true;
    try {
      const r = await bridge.send('DETECT_APPS', { deep });
      if (r.ok) {
        state.detect = r.data;
        state.fingerprint = r.data.fingerprint;
        state.noRuntime = r.data.apps.length === 0;
      } else {
        state.noRuntime = true;
      }
      if (!state.noRuntime) {
        await loadTree();
        await revalidateSelection();
      } else {
        state.roots = [];
      }
      await loadPayload();
      if (state.tab === 'payload' && state.payloadView === 'hooks') await loadHooks();
      if (state.tab === 'payload' && state.payloadView === 'plugins') await loadPlugins();
    } finally {
      state.busy = false;
    }
  }

  let treeDepth = DEFAULT_TREE_DEPTH;

  async function loadTree(deep = false) {
    const r = await bridge.send('GET_COMPONENT_TREE', {
      expanded: [...state.expanded],
      defaultDepth: treeDepth,
      query: state.query.trim() || undefined,
      filter: state.filterMatches,
      ...(deep ? { deep } : {}),
    });
    if (r.ok) {
      state.noRuntime = false;
      state.roots = r.data.roots;
      state.matchRefs = r.data.matchRefs ?? [];
      state.queryError = r.data.queryError ?? '';
      state.searchKinds = r.data.searchKinds ?? [];
      state.truncated = r.data.truncated;
      state.fingerprint = r.data.fingerprint;
    } else if (r.error.code === 'NO_VUE_RUNTIME') {
      state.roots = [];
      state.noRuntime = true;
    }
  }

  async function toggleExpanded(node: TreeNode) {
    const open = node.children !== null && !state.collapsed.has(node.ref);
    if (open) {
      state.collapsed.add(node.ref);
      return;
    }
    state.collapsed.delete(node.ref);
    if (node.children === null) {
      state.expanded.add(node.ref);
      await loadTree();
    }
  }

  async function expandAll() {
    treeDepth = EXPAND_ALL_DEPTH;
    state.collapsed = new Set();
    await loadTree();
  }

  function collapseAll() {
    treeDepth = DEFAULT_TREE_DEPTH;
    state.expanded = new Set();
    const refs = new Set<ComponentRef>();
    const walk = (nodes: TreeNode[]) => {
      for (const n of nodes) {
        if (n.childCount > 0) refs.add(n.ref);
        if (n.children) walk(n.children);
      }
    };
    walk(state.roots);
    state.collapsed = refs;
  }

  async function setQuery(q: string) {
    state.query = q;
    await loadTree();
  }

  async function setFilterMatches(on: boolean) {
    state.filterMatches = on;
    if (state.query.trim()) await loadTree();
  }

  /** Select the next/previous match, expanding any collapsed ancestors and scrolling the page to it. */
  async function stepMatch(dir: 1 | -1) {
    const refs = state.matchRefs;
    if (!refs.length) return;
    const cur = state.selected ? refs.indexOf(state.selected) : -1;
    const next = cur === -1 ? (dir === 1 ? 0 : refs.length - 1) : (cur + dir + refs.length) % refs.length;
    const ref = refs[next]!;
    const trail: ComponentRef[] = [];
    const find = (nodes: TreeNode[]): boolean => {
      for (const n of nodes) {
        if (n.ref === ref) return true;
        trail.push(n.ref);
        if (n.children && find(n.children)) return true;
        trail.pop();
      }
      return false;
    };
    find(state.roots);
    for (const a of trail) state.collapsed.delete(a);
    await select(ref);
    await bridge.send('HIGHLIGHT_COMPONENT', { ref, scrollIntoView: true });
  }

  async function select(ref: ComponentRef | null, notice = '') {
    state.selected = ref;
    state.selectionNotice = notice;
    state.details = null;
    state.sourceReport = null;
    await bridge.send('SET_SELECTION', { ref });
    if (ref) await loadDetails();
  }

  async function loadDetails() {
    if (!state.selected) return;
    const ref = state.selected;
    const r = await bridge.send('GET_COMPONENT', { ref });
    if (state.selected !== ref) return; // selection changed meanwhile
    if (r.ok) {
      state.details = r.data;
    } else if (r.error.code === 'STALE_REFERENCE') {
      await replaced();
    }
  }

  async function replaced() {
    const name = state.details?.name ?? 'The selected component';
    state.selected = null;
    state.details = null;
    state.selectionNotice = `${name} was unmounted or replaced (for example by a route change). Select another component.`;
    await bridge.send('SET_SELECTION', { ref: null });
  }

  async function revalidateSelection() {
    if (!state.selected) return;
    await loadDetails();
  }

  async function inspectSelectedElement() {
    const r = await bridge.send('SELECT_DOM_ELEMENT', {});
    if (!r.ok) {
      toast(r.error.message);
      return;
    }
    await revealComponent(r.data.ref, r.data.path);
    await bridge.send('HIGHLIGHT_COMPONENT', { ref: r.data.ref, scrollIntoView: true });
  }

  let pickTimer: ReturnType<typeof setInterval> | undefined;
  let pickBusy = false;

  async function pollPick() {
    if (pickBusy || !state.picking) return;
    pickBusy = true;
    try {
      const r = await bridge.send('TAKE_PICK', {});
      if (!r.ok) {
        stopPicking(false);
        return;
      }
      if (r.data.message) toast(r.data.message);
      if (r.data.picked) {
        stopPicking(false);
        await revealComponent(r.data.picked.ref, r.data.picked.path);
      } else if (!r.data.active) {
        stopPicking(false);
      }
    } finally {
      pickBusy = false;
    }
  }

  function stopPicking(notifyPage = true) {
    state.picking = false;
    clearInterval(pickTimer);
    pickTimer = undefined;
    if (notifyPage) void bridge.send('SET_PICK_MODE', { enabled: false });
  }

  /** Click an element on the live page to select its component and expand the tree to it. */
  async function togglePicking() {
    if (state.picking) return stopPicking();
    const r = await bridge.send('SET_PICK_MODE', { enabled: true });
    if (!r.ok) {
      toast(r.error.message);
      return;
    }
    state.picking = true;
    pickTimer = setInterval(() => void pollPick(), 250);
  }

  async function revealComponent(ref: ComponentRef, path: ComponentRef[], deep = false) {
    state.tab = 'components';
    updateTimers();
    state.query = '';
    for (const p of path) {
      state.expanded.add(p);
      state.collapsed.delete(p);
    }
    await loadTree(deep);
    await select(ref);
  }

  let hoverTimer: ReturnType<typeof setTimeout> | undefined;
  function hover(ref: ComponentRef | null) {
    clearTimeout(hoverTimer);
    hoverTimer = setTimeout(() => void bridge.send('HIGHLIGHT_COMPONENT', { ref, scrollIntoView: false, persist: true }), ref ? 120 : 0);
  }

  async function highlightSelected() {
    if (!state.selected) return;
    const r = await bridge.send('HIGHLIGHT_COMPONENT', { ref: state.selected, scrollIntoView: true });
    if (r.ok && r.data.highlighted === 0) toast('This component has no visible DOM element to highlight.');
  }

  async function countSelector(selector: string): Promise<{ count: number; error?: string } | null> {
    const r = await bridge.send('COUNT_SELECTOR', { selector });
    return r.ok ? r.data : null;
  }

  async function revealInElements() {
    if (!state.selected) return;
    const r = await bridge.send('REVEAL_IN_ELEMENTS', { ref: state.selected });
    if (!r.ok) toast(r.error.message);
  }

  /** Find the component's code by matching its build-time fingerprints against the loaded scripts and styles. */
  async function revealSource() {
    const ref = state.selected;
    if (!ref || state.sourceBusy) return;
    state.sourceBusy = true;
    try {
      const r = await bridge.send('GET_SOURCE_HINTS', { ref });
      if (!r.ok) return toast(r.error.message);
      const hints = r.data;
      if (!hasFingerprints(hints)) {
        state.sourceReport = { ref, hints, matches: [], searched: 0, opened: null };
        return toast('This component exposes nothing that can be searched for in the bundles.');
      }
      const resources = await env.getResources();
      const matches = await locateSource(resources, hints);
      if (state.selected !== ref) return; // selection changed while searching
      const target = primaryMatch(matches);
      state.sourceReport = { ref, hints, matches, searched: resources.length, opened: target };
      if (!target) return toast(`No match for <${hints.name}> in ${resources.length} loaded resources. It may live in a lazily loaded chunk that hasn't been requested yet.`);
      await openSource(target);
    } finally {
      state.sourceBusy = false;
    }
  }

  async function openSource(m: SourceMatch) {
    try {
      await env.openResource(m.url, m.line, m.column);
      toast(`Opened ${m.url.split('/').pop()}:${m.line}:${m.column} in Sources`);
    } catch (e) {
      toast(`Could not open Sources: ${(e as Error).message}`);
    }
  }

  /* ---------------------------- editing ---------------------------- */

  async function editProp(key: string, value: unknown) {
    const ref = state.selected;
    if (!ref) return;
    const r = await bridge.send('SET_COMPONENT_PROP', { ref, key, value });
    if (!r.ok) {
      if (r.error.code === 'STALE_REFERENCE') await replaced();
      else toast(r.error.message);
      return;
    }
    if (r.data.status === 'rejected') {
      toast(r.data.message);
      return;
    }
    await loadDetails();
    await sleep(VERIFY_DELAY_MS);
    const v = await bridge.send('VERIFY_COMPONENT_PROP', { ref, key });
    if (v.ok) {
      if (v.data.status === 'applied_overwritten' || v.data.status === 'rejected') toast(v.data.message);
    } else if (v.error.code === 'STALE_REFERENCE') {
      await replaced();
      return;
    }
    await loadDetails();
  }

  async function restoreProp(key?: string) {
    const ref = state.selected;
    if (!ref) return;
    const r = await bridge.send('RESET_COMPONENT_PROP', { ref, key });
    if (!r.ok) {
      if (r.error.code === 'STALE_REFERENCE') await replaced();
      else toast(r.error.message);
      return;
    }
    for (const x of r.data.restored) {
      if (x.status === 'rejected') toast(x.message);
    }
    await sleep(VERIFY_DELAY_MS);
    await loadDetails();
  }

  /* ---------------------------- payload ---------------------------- */

  async function loadPayload() {
    if (!state.enabled) return;
    const r = await bridge.send('GET_NUXT_PAYLOAD', {});
    if (!r.ok) {
      state.payload = null;
      payloadRoot.value = null;
      state.payloadError = r.error.message;
      return;
    }
    state.payloadError = '';
    const prev = payloadRoot.value;
    const sameSource = state.payload?.source === r.data.source;
    state.changed = prev && sameSource ? diffPaths(prev, r.data.payload) : new Set();
    state.payload = r.data;
    payloadRoot.value = r.data.payload;
    if (state.changed.size) setTimeout(() => (state.changed = new Set()), 2500);
  }

  /* ----------------------------- hooks ----------------------------- */

  /** Reads `nuxtApp.hooks`. The first call starts the monitor, so nothing is touched until the Hooks view is opened. */
  async function loadHooks(reset = false) {
    if (!state.enabled) return;
    const r = await bridge.send('GET_NUXT_HOOKS', { reset });
    if (!r.ok) {
      hooks.value = null;
      state.hooksError = r.error.message;
      return;
    }
    state.hooksError = '';
    hooks.value = r.data;
  }

  /** Find the listener's code by matching its function text against the loaded scripts and open it in Sources. */
  async function revealHookSource(id: number) {
    if (state.hookSourceBusy !== null) return;
    state.hookSourceBusy = id;
    try {
      const r = await bridge.send('GET_HOOK_SOURCE_HINTS', { id });
      if (!r.ok) return toast(r.error.message);
      if (!hasFingerprints(r.data)) return toast('This listener is a native or bound function and has no source text to search for.');
      const resources = await env.getResources();
      const target = primaryMatch(await locateSource(resources, r.data));
      if (!target) return toast(`No match for ${r.data.name} in ${resources.length} loaded resources. It may live in a lazily loaded chunk that hasn't been requested yet.`);
      await openSource(target);
    } finally {
      state.hookSourceBusy = null;
    }
  }

  /** Reads the Nuxt plugins through the debugger. It never attaches by itself: Chrome shows a banner while it is attached. */
  async function loadPlugins() {
    if (state.pluginsLoading) return;
    if (!env.sw) {
      state.pluginsError = 'The extension service worker is not available, so deep inspection cannot be used.';
      return;
    }
    state.pluginsLoading = true;
    try {
      plugins.value = await env.sw.call('nuxtPlugins', {}, 60_000);
      state.pluginsError = '';
      state.pluginsNeedDebugger = false;
    } catch (e) {
      plugins.value = null;
      const needs = (e as { code?: string }).code === 'NOT_ATTACHED';
      state.pluginsNeedDebugger = needs;
      state.pluginsError = needs ? '' : e instanceof Error ? e.message : String(e);
    } finally {
      state.pluginsLoading = false;
    }
  }

  /** Open the plugin where the debugger located it, else find its function text in the loaded scripts. */
  async function revealPluginSource(plugin: NuxtPluginInfo) {
    if (state.pluginSourceBusy !== null) return;
    state.pluginSourceBusy = plugin.id;
    try {
      if (plugin.location) {
        const { url, line, column } = plugin.location;
        try {
          await env.openResource(url, line, column);
          return toast(`Opened ${url.split('/').pop()}:${line}:${column} in Sources`);
        } catch (e) {
          toast(`Could not open Sources: ${(e as Error).message}`);
          return;
        }
      }
      if (!plugin.text) return toast(`${plugin.name} has no source text or location to open.`);
      const hints: SourceHints = {
        name: plugin.name,
        file: null,
        scopeId: null,
        cssModules: [],
        classTokens: [],
        scopeAttrs: [],
        functions: [{ label: `Nuxt plugin ${plugin.name}`, text: plugin.text, complete: plugin.textComplete }],
        dom: [],
      };
      const resources = await env.getResources();
      const target = primaryMatch(await locateSource(resources, hints));
      if (!target) return toast(`No match for ${plugin.name} in ${resources.length} loaded resources. It may live in a lazily loaded chunk that hasn't been requested yet.`);
      await openSource(target);
    } finally {
      state.pluginSourceBusy = null;
    }
  }

  function loadPayloadView() {
    if (state.payloadView === 'hooks') return loadHooks();
    if (state.payloadView === 'plugins') return loadPlugins();
    return loadPayload();
  }

  function setPayloadView(v: PayloadView) {
    state.payloadView = v;
    updateTimers();
    void loadPayloadView();
  }

  /** Resolves a redacted / truncated value by path; used for explicit reveal and lazy loading. */
  async function resolveValue(target: RevealTarget, path: string[]): Promise<SerializedValue | null> {
    const r = await bridge.send('REVEAL_VALUE', { target, path });
    if (r.ok) return r.data.value;
    if (r.error.code === 'STALE_REFERENCE') await replaced();
    else toast(r.error.message);
    return null;
  }

  /* ---------------------------- console ---------------------------- */

  async function setConsoleApi(enabled: boolean) {
    const r = await bridge.send('SET_CONSOLE_API', { enabled });
    if (r.ok) state.consoleName = r.data.name;
    else toast(r.error.message);
  }

  /* ---------------------------- change detection ---------------------------- */

  async function pollOnce() {
    if (polling || !state.enabled || !state.visible || !state.autoRefresh || state.noRuntime) return;
    polling = true;
    try {
      const r = await bridge.send('REFRESH', { selected: state.selected, fingerprint: state.fingerprint });
      if (!r.ok) return;
      state.detect = r.data;
      if (r.data.apps.length === 0) {
        state.noRuntime = true;
        state.roots = [];
        return;
      }
      if (!r.data.changed) return;
      state.fingerprint = r.data.fingerprint;
      const hadSelection = state.selected;
      const name = state.details?.name;
      await loadTree();
      if (hadSelection) {
        if (r.data.selectedValid === false) {
          state.selected = null;
          state.details = null;
          state.selectionNotice = `${name ?? 'The selected component'} was replaced after the page changed. Select another component.`;
          await bridge.send('SET_SELECTION', { ref: null });
        } else {
          await loadDetails();
        }
      }
      await loadPayload();
    } finally {
      polling = false;
    }
  }

  function updateTimers() {
    clearInterval(pollTimer);
    clearInterval(payloadTimer);
    pollTimer = payloadTimer = undefined;
    if (!state.enabled || !state.visible) return;
    if (state.autoRefresh && state.tab !== 'treeview') pollTimer = setInterval(() => void pollOnce(), POLL_MS);
    if (state.liveRefresh && state.tab === 'payload') {
      // Plugins are registered once at startup, so that view is refreshed by hand only.
      payloadTimer = setInterval(() => void (state.payloadView === 'hooks' ? loadHooks() : state.payloadView === 'payload' ? loadPayload() : undefined), PAYLOAD_POLL_MS);
    }
  }

  function setVisible(v: boolean) {
    state.visible = v;
    updateTimers();
    if (v && state.enabled && state.tab !== 'treeview') void pollOnce();
  }

  function setTab(t: Tab) {
    const previous = state.tab;
    state.tab = t;
    updateTimers();
    if (t === 'payload') void loadPayloadView();
    if (t === 'components' && previous === 'treeview' && state.enabled) void refreshAll();
  }

  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  const diagnostics = computed<Diagnostic[]>(() => state.detect?.diagnostics ?? []);

  return {
    state,
    payloadRoot,
    hooks,
    plugins,
    searchResult,
    diagnostics,
    graphBridge: bridge,
    copy: env.copy,
    toast,
    init,
    onPageNavigated,
    enable,
    disable,
    setEnabled,
    refreshAll,
    loadTree,
    toggleExpanded,
    expandAll,
    collapseAll,
    setQuery,
    setFilterMatches,
    stepMatch,
    select,
    revealComponent,
    inspectSelectedElement,
    togglePicking,
    hover,
    highlightSelected,
    revealInElements,
    countSelector,
    revealSource,
    openSource,
    editProp,
    restoreProp,
    loadPayload,
    loadHooks,
    revealHookSource,
    loadPlugins,
    revealPluginSource,
    setPayloadView,
    resolveValue,
    setConsoleApi,
    setVisible,
    setTab,
    updateTimers,
    logFailure,
  };
}

export type Store = ReturnType<typeof createStore>;
