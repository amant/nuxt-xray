import { computed, reactive, shallowRef } from 'vue';
import type { Bridge } from '../../bridge/client';
import type { GtmCallSite, GtmConsent, GtmContainer, GtmEvent, GtmMeta, GtmReadResult } from '../../shared/gtm-protocol';
import { preview, toPlain } from '../valueUtils';
import { correlate } from './correlate';
import { ROW_TYPES, type NavigationMarker, type PanelEvent, type PanelRequest, type Row, type RowType } from './model';
import { buildCsv, buildJson } from './report';
import { parseEntry, VENDORS, type GtmHarEntry, type VendorId } from './requests';

export type GtmView = 'timeline' | 'containers' | 'consent';
export type DetailTab = 'payload' | 'requests' | 'source' | 'raw';

export const GTM_VIEWS: { id: GtmView; label: string }[] = [
  { id: 'timeline', label: 'Timeline' },
  { id: 'containers', label: 'Containers & tags' },
  { id: 'consent', label: 'Consent' },
];

export interface GtmSettings {
  preserveLog: boolean;
  /** Additional data layer names to hook besides `dataLayer` and those announced by GTM loaders. */
  layers: string[];
}

export interface GtmEnv {
  bridge: Pick<Bridge, 'send'>;
  /** `null` when the DevTools network API is unavailable; requests are then not listed. */
  network: {
    onRequestFinished(cb: (e: GtmHarEntry) => void): () => void;
    getHAR(): Promise<GtmHarEntry[]>;
  } | null;
  copy(text: string): Promise<void>;
  download(filename: string, mime: string, content: string): void;
  getUrl?(): Promise<string | null>;
  openResource?(url: string, line: number, column: number): Promise<void>;
  loadSettings?(): Promise<Partial<GtmSettings> | null>;
  saveSettings?(s: GtmSettings): Promise<void>;
  now?(): number;
  /** Poll interval while the GTM tab is showing. */
  pollMs?: number;
  /** Poll interval while the inspector is on but another tab is showing (keeps the page buffer from overflowing). */
  idlePollMs?: number;
  toolVersion?: string;
}

const MAX_EVENTS = 5000;
const MAX_REQUESTS = 3000;
const MAX_HAR_KEYS = 20_000;
const MAX_EXTRA_LAYERS = 4;
const LAYER_NAME = /^[A-Za-z_$][\w$]{0,63}$/;
const START_RETRIES = 4;

const EMPTY_CONSENT: GtmConsent = { state: {}, source: 'none' };

export function parseLayerNames(text: string): { layers: string[]; invalid: string[] } {
  const layers: string[] = [];
  const invalid: string[] = [];
  for (const raw of text.split(/[\s,;]+/)) {
    const n = raw.trim();
    if (!n) continue;
    if (LAYER_NAME.test(n)) {
      if (!layers.includes(n) && n !== 'dataLayer') layers.push(n);
    } else invalid.push(n);
  }
  return { layers: layers.slice(0, MAX_EXTRA_LAYERS), invalid };
}

export function createGtmStore(env: GtmEnv) {
  const now = env.now ?? Date.now;
  const state = reactive({
    enabled: false,
    visible: true,
    active: false,
    paused: false,
    preserveLog: false,
    layers: [] as string[],
    error: '',
    /** Hooks are installed and reading works. */
    started: false,
    search: '',
    hiddenTypes: [] as RowType[],
    vendor: 'all' as VendorId | 'all',
    hideInternal: false,
    view: 'timeline' as GtmView,
    detailTab: 'payload' as DetailTab,
    selectedId: null as string | null,
    /** Page-load counter; runtime `seq`s restart with every load. */
    epoch: 0,
    url: null as string | null,
    dropped: 0,
    trimmed: 0,
    pending: 0,
    meta: null as GtmMeta | null,
    toast: '',
    highlighting: false,
  });

  const events = shallowRef<PanelEvent[]>([]);
  const requests = shallowRef<PanelRequest[]>([]);
  const navs = shallowRef<NavigationMarker[]>([]);
  let pendingEvents: PanelEvent[] = [];
  let pendingRequests: PanelRequest[] = [];

  let cursor = 0;
  let nextRequestId = 0;
  let token = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let toastTimer: ReturnType<typeof setTimeout> | undefined;
  let polling = false;
  let offNet: (() => void) | undefined;
  const harSeen = new Set<string>();
  const searchText = new WeakMap<object, string>();

  /* ------------------------------ ingestion ------------------------------ */

  function addEvents(list: PanelEvent[]) {
    if (!list.length) return;
    if (state.paused) {
      pendingEvents.push(...list);
      state.pending = pendingEvents.length + pendingRequests.length;
      return;
    }
    const all = events.value.concat(list);
    if (all.length > MAX_EVENTS) state.trimmed += all.length - MAX_EVENTS;
    events.value = all.length > MAX_EVENTS ? all.slice(-MAX_EVENTS) : all;
  }

  function addRequests(list: PanelRequest[]) {
    if (!list.length) return;
    if (state.paused) {
      pendingRequests.push(...list);
      state.pending = pendingEvents.length + pendingRequests.length;
      return;
    }
    const all = requests.value.concat(list);
    if (all.length > MAX_REQUESTS) state.trimmed += all.length - MAX_REQUESTS;
    requests.value = all.length > MAX_REQUESTS ? all.slice(-MAX_REQUESTS) : all;
  }

  function applyRead(data: GtmReadResult) {
    const fresh: PanelEvent[] = [];
    for (const e of data.events as GtmEvent[]) {
      if (e.seq <= cursor) continue;
      cursor = e.seq;
      fresh.push({ ...e, uid: `${state.epoch}:${e.seq}`, epoch: state.epoch });
    }
    if (data.cursor > cursor) cursor = data.cursor;
    state.meta = data.meta;
    if (data.meta.dropped > 0) state.dropped += data.meta.dropped;
    addEvents(fresh);
  }

  function ingestHar(e: GtmHarEntry) {
    const key = `${e.startedDateTime}|${e.request?.method}|${e.request?.url}`;
    if (harSeen.has(key)) return;
    if (harSeen.size > MAX_HAR_KEYS) harSeen.clear();
    harSeen.add(key);
    const parsed = parseEntry(e, () => ++nextRequestId);
    if (parsed.length) addRequests(parsed.map((r) => ({ ...r, epoch: state.epoch })));
  }

  /* ------------------------------ page I/O ------------------------------ */

  async function start(): Promise<boolean> {
    if (!state.enabled) return false;
    const my = token;
    const r = await env.bridge.send('GTM_START', { layers: state.layers }, () => my === token && state.enabled);
    if (my !== token || !state.enabled) return false;
    if (!r.ok) {
      state.error = r.error.message;
      return false;
    }
    state.error = '';
    state.started = true;
    applyRead(r.data);
    if (r.data.more) void pump();
    return true;
  }

  async function startWithRetry() {
    for (let i = 0; i < START_RETRIES; i++) {
      if (await start()) return;
      if (!state.enabled) return;
      await new Promise((res) => setTimeout(res, 400 * (i + 1)));
    }
  }

  async function pump() {
    if (polling || !state.enabled) return;
    polling = true;
    const my = token;
    try {
      for (let i = 0; i < 20; i++) {
        const r = await env.bridge.send('GTM_READ', { cursor }, () => my === token && state.enabled);
        if (my !== token || !state.enabled) return;
        if (!r.ok) {
          state.error = r.error.message;
          return;
        }
        state.error = '';
        state.started = true;
        applyRead(r.data);
        if (!r.data.more) return;
      }
    } finally {
      polling = false;
    }
  }

  function schedule() {
    clearTimeout(timer);
    if (!state.enabled || !state.visible) return;
    const ms = state.active ? (env.pollMs ?? 1000) : (env.idlePollMs ?? 5000);
    timer = setTimeout(async () => {
      await pump();
      schedule();
    }, ms);
  }

  /* ------------------------------ lifecycle ------------------------------ */

  function reset() {
    token++;
    cursor = 0;
    events.value = [];
    requests.value = [];
    navs.value = [];
    pendingEvents = [];
    pendingRequests = [];
    harSeen.clear();
    Object.assign(state, {
      started: false,
      error: '',
      selectedId: null,
      dropped: 0,
      trimmed: 0,
      pending: 0,
      meta: null,
      paused: false,
      highlighting: false,
    });
  }

  async function setEnabled(on: boolean) {
    if (on === state.enabled) return;
    if (!on) {
      state.enabled = false;
      clearTimeout(timer);
      offNet?.();
      offNet = undefined;
      reset();
      return;
    }
    const saved = await env.loadSettings?.().catch(() => null);
    if (saved) {
      if (typeof saved.preserveLog === 'boolean') state.preserveLog = saved.preserveLog;
      if (Array.isArray(saved.layers)) state.layers = parseLayerNames(saved.layers.join(',')).layers;
    }
    state.enabled = true;
    state.url = (await env.getUrl?.().catch(() => null)) ?? null;
    if (env.network && !offNet) {
      offNet = env.network.onRequestFinished((e) => ingestHar(e));
      try {
        for (const e of await env.network.getHAR()) ingestHar(e);
      } catch {
        /* HAR unavailable */
      }
    }
    await startWithRetry();
    schedule();
  }

  function setVisible(v: boolean) {
    state.visible = v;
    if (v) {
      void pump();
      schedule();
    } else clearTimeout(timer);
  }

  function setActive(active: boolean) {
    state.active = active;
    if (active) void pump();
    schedule();
  }

  /** Full navigation: the page runtime (and its sequence numbers) are gone. */
  async function onPageNavigated() {
    token++;
    cursor = 0;
    polling = false;
    state.epoch++;
    state.started = false;
    state.meta = null;
    state.highlighting = false;
    state.url = (await env.getUrl?.().catch(() => null)) ?? null;
    if (state.preserveLog) {
      navs.value = navs.value.concat({ t: now(), epoch: state.epoch, url: state.url ?? '' });
    } else {
      events.value = [];
      requests.value = [];
      navs.value = [];
      pendingEvents = [];
      pendingRequests = [];
      state.selectedId = null;
      state.dropped = 0;
      state.trimmed = 0;
      state.pending = 0;
    }
    if (state.enabled) void startWithRetry();
  }

  /* ------------------------------ user actions ------------------------------ */

  function toast(message: string) {
    state.toast = message;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (state.toast = ''), 3000);
  }

  function pause() {
    state.paused = true;
  }

  function resume() {
    state.paused = false;
    const e = pendingEvents;
    const r = pendingRequests;
    pendingEvents = [];
    pendingRequests = [];
    state.pending = 0;
    addEvents(e);
    addRequests(r);
  }

  async function clear() {
    token++;
    events.value = [];
    requests.value = [];
    navs.value = [];
    pendingEvents = [];
    pendingRequests = [];
    state.selectedId = null;
    state.dropped = 0;
    state.trimmed = 0;
    state.pending = 0;
    if (state.enabled) await env.bridge.send('GTM_CLEAR', {});
    if (state.enabled) void pump();
  }

  async function persist() {
    await env.saveSettings?.({ preserveLog: state.preserveLog, layers: [...state.layers] });
  }

  function setPreserveLog(v: boolean) {
    state.preserveLog = v;
    void persist();
  }

  /** Returns the names that were not valid identifiers. */
  async function setLayers(text: string): Promise<string[]> {
    const { layers, invalid } = parseLayerNames(text);
    state.layers = layers;
    void persist();
    if (state.enabled) await start();
    return invalid;
  }

  function select(id: string | null) {
    state.selectedId = id;
  }

  async function highlight(row: Row) {
    if (!row.event?.element) return;
    if (row.event.epoch !== state.epoch) return toast('That element belonged to a previous page load.');
    const r = await env.bridge.send('GTM_HIGHLIGHT', { seq: row.event.seq });
    if (!r.ok) return toast(r.error.message);
    state.highlighting = r.data.highlighted;
    if (!r.data.highlighted) toast('The element is no longer on the page.');
  }

  async function clearHighlight() {
    state.highlighting = false;
    if (state.enabled) await env.bridge.send('GTM_HIGHLIGHT', { seq: null });
  }

  async function openCallSite(site: GtmCallSite) {
    if (!env.openResource) return;
    try {
      await env.openResource(site.url, site.line, site.column);
      toast(`Opened ${site.url.split('/').pop() || site.url}:${site.line}:${site.column} in Sources`);
    } catch (e) {
      toast(`Could not open Sources: ${(e as Error).message}`);
    }
  }

  async function copyText(text: string, what: string) {
    try {
      await env.copy(text);
      toast(`Copied ${what}`);
    } catch {
      toast('Copy failed');
    }
  }

  /* ------------------------------ derived data ------------------------------ */

  const links = computed(() => correlate(events.value, requests.value));

  const allRows = computed<Row[]>(() => {
    const out: Row[] = [];
    const linkedCount = new Map<string, number>();
    for (const [, l] of links.value) linkedCount.set(`e:${l.uid}`, (linkedCount.get(`e:${l.uid}`) ?? 0) + 1);
    for (const n of navs.value) {
      out.push({
        id: `n:${n.epoch}`, epoch: n.epoch, group: 0, order: n.t, t: n.t, type: 'navigation', name: 'Page navigation',
        summary: n.url, vendor: null, history: false, internal: false, event: null, request: null, nav: n, link: null, linked: 0,
      });
    }
    for (const e of events.value) {
      const id = `e:${e.uid}`;
      const history = e.origin === 'history';
      out.push({
        id, epoch: e.epoch, group: history ? 1 : 2, order: history || e.t === null ? e.seq : e.t, t: e.t, type: e.kind, name: e.name,
        summary: preview(e.payload).slice(0, 200), vendor: null, history, internal: e.internal, event: e, request: null, nav: null,
        link: null, linked: linkedCount.get(id) ?? 0,
      });
    }
    for (const r of requests.value) {
      const l = links.value.get(r.id);
      out.push({
        id: `r:${r.id}`, epoch: r.epoch, group: 2, order: r.t, t: r.t, type: 'request', name: r.name,
        summary: `${VENDORS[r.vendor]} · ${r.trackingId ?? r.host} · ${r.failed ? (r.status ? `HTTP ${r.status}` : 'blocked / failed') : r.status}`,
        vendor: r.vendor, history: false, internal: false, event: null, request: r, nav: null,
        link: l ? { ...l, rowId: `e:${l.uid}` } : null, linked: 0,
      });
    }
    return out.sort((a, b) => a.epoch - b.epoch || a.group - b.group || a.order - b.order);
  });

  function haystack(row: Row): string {
    const key = (row.event ?? row.request ?? row.nav) as object;
    let s = searchText.get(key);
    if (s === undefined) {
      const extra = row.event
        ? JSON.stringify(toPlain(row.event.payload).value)
        : row.request
          ? `${row.request.host} ${row.request.params.map(([k, v]) => `${k}=${v}`).join(' ')}`
          : '';
      s = `${row.name} ${row.summary} ${row.type} ${row.vendor ? VENDORS[row.vendor as VendorId] : ''} ${extra}`.toLowerCase();
      searchText.set(key, s);
    }
    return s;
  }

  const rows = computed<Row[]>(() => {
    const q = state.search.trim().toLowerCase();
    const hidden = new Set(state.hiddenTypes);
    return allRows.value.filter((r) => {
      if (hidden.has(r.type)) return false;
      if (state.hideInternal && r.internal) return false;
      if (state.vendor !== 'all' && r.vendor !== state.vendor && r.type !== 'navigation') return false;
      return !q || r.type === 'navigation' || haystack(r).includes(q);
    });
  });

  /** Number of non-default row filters (search excluded), shown on the closed Filters control. */
  const activeFilters = computed(() => (state.hiddenTypes.length ? 1 : 0) + (state.vendor !== 'all' ? 1 : 0) + (state.hideInternal ? 1 : 0));

  function clearFilters() {
    state.search = '';
    state.hiddenTypes = [];
    state.vendor = 'all';
    state.hideInternal = false;
  }

  /** Offset from the first timed row of the same page load, and the gap to the previous visible timed row. */
  const timing = computed(() => {
    const out = new Map<string, { rel: number; delta: number | null }>();
    const base = new Map<number, number>();
    for (const r of allRows.value) if (r.t !== null && !base.has(r.epoch)) base.set(r.epoch, r.t);
    let prev: { epoch: number; t: number } | null = null;
    for (const r of rows.value) {
      if (r.t === null || r.type === 'navigation') continue;
      out.set(r.id, { rel: r.t - (base.get(r.epoch) ?? r.t), delta: prev && prev.epoch === r.epoch ? r.t - prev.t : null });
      prev = { epoch: r.epoch, t: r.t };
    }
    return out;
  });

  const selectedRow = computed(() => (state.selectedId ? (allRows.value.find((r) => r.id === state.selectedId) ?? null) : null));

  const linkedRequests = computed(() => {
    const s = selectedRow.value;
    if (!s?.event) return [] as Row[];
    return allRows.value.filter((r) => r.link?.rowId === s.id);
  });

  const counts = computed(() => ({
    events: events.value.length,
    requests: requests.value.length,
    shown: rows.value.length,
    total: allRows.value.length,
  }));

  const vendorsSeen = computed(() => {
    const m = new Map<VendorId, { vendor: VendorId; requests: number; failed: number; ids: string[]; hosts: string[]; last: number }>();
    for (const r of requests.value) {
      const v = m.get(r.vendor) ?? { vendor: r.vendor, requests: 0, failed: 0, ids: [], hosts: [], last: 0 };
      v.requests++;
      if (r.failed) v.failed++;
      if (r.trackingId && !v.ids.includes(r.trackingId)) v.ids.push(r.trackingId);
      if (!v.hosts.includes(r.host)) v.hosts.push(r.host);
      v.last = Math.max(v.last, r.t);
      m.set(r.vendor, v);
    }
    return [...m.values()].sort((a, b) => b.requests - a.requests);
  });

  const containers = computed<GtmContainer[]>(() => state.meta?.containers ?? []);

  /** Latest consent state, replayed from recorded commands when the page runtime could not read it itself. */
  const consent = computed<GtmConsent>(() => state.meta?.consent ?? EMPTY_CONSENT);

  const consentRows = computed(() => allRows.value.filter((r) => r.type === 'consent'));

  /* ------------------------------ export ------------------------------ */

  function exportInput() {
    return {
      pageUrl: state.url,
      rows: rows.value,
      containers: containers.value,
      consent: consent.value,
      dropped: state.dropped,
      toolVersion: env.toolVersion,
      exportedAt: now(),
    };
  }

  function stamp(): string {
    return new Date(now()).toISOString().replace(/[:.]/g, '-').slice(0, 19);
  }

  function exportJson() {
    env.download(`gtm-events-${stamp()}.json`, 'application/json', buildJson(exportInput()));
    toast('Exported the visible rows as JSON (identifiers masked)');
  }

  function exportCsv() {
    env.download(`gtm-events-${stamp()}.csv`, 'text/csv', buildCsv(rows.value));
    toast('Exported the visible rows as CSV (identifiers masked)');
  }

  function dispose() {
    clearTimeout(timer);
    clearTimeout(toastTimer);
    offNet?.();
    offNet = undefined;
    token++;
  }

  return {
    state,
    events,
    requests,
    rows,
    allRows,
    activeFilters,
    clearFilters,
    timing,
    selectedRow,
    linkedRequests,
    counts,
    vendorsSeen,
    containers,
    consent,
    consentRows,
    links,
    rowTypes: ROW_TYPES,
    setEnabled,
    setVisible,
    setActive,
    onPageNavigated,
    pump,
    pause,
    resume,
    clear,
    setPreserveLog,
    setLayers,
    select,
    highlight,
    clearHighlight,
    openCallSite,
    copyText,
    exportJson,
    exportCsv,
    dispose,
  };
}

export type GtmStore = ReturnType<typeof createGtmStore>;
