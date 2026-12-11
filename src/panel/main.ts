import { createApp } from 'vue';
import { Bridge } from '../bridge/client';
import { chromeEval, loadModuleSource, loadRuntimeSource } from '../bridge/chrome';
import HeapWorker from '../analysis/heap/workerEntry?worker';
import { SW_PORT_NAME } from '../shared/sw-protocol';
import App from './App.vue';
import { createIdbRepository } from './accessibility/repository';
import { createA11yStore } from './accessibility/store';
import { createDiagStore } from './diag/store';
import { downloadBlob } from './download';
import { createGtmStore, type GtmSettings } from './gtm/store';
import { HeapClient, type WorkerLike } from './diag/heapClient';
import type { HarLikeEntry } from './diag/network';
import { SwClient } from './diag/swClient';
import { createStore, type PanelEnv } from './store';
import { a11yKey, diagKey, gtmKey, storeKey } from './viewerContext';
import { installDesignSystem } from './designSystem';
import 'primeicons/primeicons.css';
import './styles.css';

// Per-tab opt-in, kept for the browser session only (chrome.storage.session); absent means disabled.
const STORAGE_KEY = 'enabledTabs';
const tabId = chrome.devtools.inspectedWindow.tabId;

async function getOrigin(): Promise<string | null> {
  const out = await chromeEval('location.protocol + "//" + location.host');
  if (typeof out.value !== 'string') return null;
  return /^https?:\/\//.test(out.value) ? out.value : null;
}

async function copy(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
  }
}

const bridge = new Bridge({
  scope: { tabId, frame: 'top' },
  evalFn: chromeEval,
  loadRuntimeSource,
  loadModuleSource,
  onError: (command, code, message) => store.logFailure(command, code, message),
});

const sw = new SwClient(() => chrome.runtime.connect({ name: SW_PORT_NAME }) as never, tabId);

const store = createStore({
  bridge,
  sw: { call: (c, a, t) => sw.call(c, a, t) },
  getOrigin,
  async loadEnabledOrigin() {
    const r = await chrome.storage.session.get(STORAGE_KEY);
    const origin = (r[STORAGE_KEY] as Record<string, string> | undefined)?.[tabId];
    return typeof origin === 'string' ? origin : null;
  },
  async saveEnabledOrigin(origin) {
    const r = await chrome.storage.session.get(STORAGE_KEY);
    const map = { ...(r[STORAGE_KEY] as Record<string, string> | undefined) };
    if (origin) map[tabId] = origin;
    else delete map[tabId];
    await chrome.storage.session.set({ [STORAGE_KEY]: map });
  },
  copy,
  getResources: () => new Promise((resolve) => chrome.devtools.inspectedWindow.getResources((r) => resolve(r as never))),
  openResource: (url, line, column) =>
    new Promise((resolve, reject) =>
      chrome.devtools.panels.openResource(url, line, column, () => {
        const err = chrome.runtime.lastError;
        if (err) reject(new Error(err.message));
        else resolve();
      }),
    ),
} satisfies PanelEnv);

const heap = new HeapClient(() => new HeapWorker() as unknown as WorkerLike);
const CONFIG_KEY = 'diagLeakConfig';

const diag = createDiagStore({
  bridge,
  sw: { call: (c, a, t) => sw.call(c, a, t), snapshot: (onChunk, onProgress) => sw.snapshot(onChunk, onProgress), onEvent: (cb) => sw.onEvent(cb) },
  heap: { analyze: (m, f, p) => heap.analyze(m, f, p), compare: (a, b) => heap.compare(a, b) },
  network: {
    onRequestFinished(cb) {
      const l = (e: unknown) => cb(e as HarLikeEntry);
      chrome.devtools.network.onRequestFinished.addListener(l);
      return () => chrome.devtools.network.onRequestFinished.removeListener(l);
    },
    getHAR: () => new Promise((resolve) => chrome.devtools.network.getHAR((log) => resolve(((log as { entries?: unknown[] } | undefined)?.entries ?? []) as HarLikeEntry[]))),
  },
  getOrigin,
  async getUrl() {
    const out = await chromeEval('location.href');
    return typeof out.value === 'string' ? out.value : null;
  },
  async loadConfig() {
    const r = await chrome.storage.local.get(CONFIG_KEY);
    return (r[CONFIG_KEY] as never) ?? null;
  },
  async saveConfig(cfg) {
    await chrome.storage.local.set({ [CONFIG_KEY]: cfg });
  },
  requestPermissions: (req) => new Promise((resolve) => chrome.permissions.request(req as chrome.permissions.Permissions, (ok) => resolve(!!ok))),
  download: downloadBlob,
});

const a11y = createA11yStore({
  bridge,
  copy,
  download: downloadBlob,
  repository: createIdbRepository(),
  toolVersion: chrome.runtime.getManifest().version,
  async getUrl() {
    const out = await chromeEval('location.href');
    return typeof out.value === 'string' ? out.value : null;
  },
  async openComponent(ref) {
    store.setTab('components');
    await store.select(ref);
  },
});

const GTM_SETTINGS_KEY = 'gtmSettings';

const gtm = createGtmStore({
  bridge,
  copy,
  download: downloadBlob,
  toolVersion: chrome.runtime.getManifest().version,
  network: {
    onRequestFinished(cb) {
      const l = (e: unknown) => cb(e as never);
      chrome.devtools.network.onRequestFinished.addListener(l);
      return () => chrome.devtools.network.onRequestFinished.removeListener(l);
    },
    getHAR: () => new Promise((resolve) => chrome.devtools.network.getHAR((log) => resolve(((log as { entries?: unknown[] } | undefined)?.entries ?? []) as never))),
  },
  async getUrl() {
    const out = await chromeEval('location.href');
    return typeof out.value === 'string' ? out.value : null;
  },
  openResource: (url, line, column) =>
    new Promise((resolve, reject) =>
      chrome.devtools.panels.openResource(url, line, column, () => {
        const err = chrome.runtime.lastError;
        if (err) reject(new Error(err.message));
        else resolve();
      }),
    ),
  async loadSettings() {
    const r = await chrome.storage.local.get(GTM_SETTINGS_KEY);
    return (r[GTM_SETTINGS_KEY] as Partial<GtmSettings> | undefined) ?? null;
  },
  async saveSettings(s) {
    await chrome.storage.local.set({ [GTM_SETTINGS_KEY]: s });
  },
});

document.documentElement.dataset.theme = chrome.devtools.panels.themeName === 'dark' ? 'dark' : 'light';

(window as unknown as { __vni: { setVisible(v: boolean): void } }).__vni = {
  setVisible: (v) => {
    store.setVisible(v);
    diag.setVisible(v);
    void a11y.setVisible(v);
    gtm.setVisible(v);
  },
};

chrome.devtools.network.onNavigated.addListener(() => {
  void store.onPageNavigated();
  void diag.onPageNavigated();
  a11y.onPageNavigated();
  void gtm.onPageNavigated();
});

const app = createApp(App).provide(storeKey, store).provide(diagKey, diag).provide(a11yKey, a11y).provide(gtmKey, gtm);
installDesignSystem(app);
app.mount('#app');
void store.init();
void diag.init();
