import type { CookieMeta, DebuggerMetrics, NuxtPluginInfo, SwCommandMap, SwErrorCode, SwEvent } from '../shared/sw-protocol';

/** The subset of `chrome.debugger` used here, so tests can substitute a fake. */
export interface DebuggerApi {
  attach(target: { tabId: number }, version: string): Promise<void>;
  detach(target: { tabId: number }): Promise<void>;
  sendCommand(target: { tabId: number }, method: string, params?: Record<string, unknown>): Promise<any>;
  getTargets(): Promise<Array<{ tabId?: number; attached: boolean }>>;
}

export interface CookiesApi {
  getAll(filter: { url: string }): Promise<Array<{ name: string; value: string; domain: string; path: string; secure: boolean; httpOnly: boolean; sameSite: string; session: boolean; expirationDate?: number }>>;
  hasPermission(): Promise<boolean>;
}

export class SwError extends Error {
  constructor(
    readonly code: SwErrorCode,
    message: string,
  ) {
    super(message);
  }
}

const PROTOCOL_VERSION = '1.3';
const MAX_PLUGINS = 200;
const MAX_PLUGIN_TEXT = 6000;

/** Runs in the page: describes the plugins of a filtered function array without shipping the functions themselves. */
const DESCRIBE_PLUGINS = `function (max, maxText) {
  var flags = function (env) {
    if (!env || typeof env !== 'object') return null;
    var out = {}, any = false;
    for (var k in env) {
      var v = env[k];
      if (typeof v === 'boolean' || typeof v === 'number' || typeof v === 'string') { out[k] = v; any = true; }
    }
    return any ? out : null;
  };
  var items = [];
  for (var i = 0; i < this.length && i < max; i++) {
    var f = this[i], text = '';
    try { text = Function.prototype.toString.call(f); } catch (e) {}
    var native = /\\{\\s*\\[native code\\]\\s*\\}\\s*$/.test(text);
    items.push({
      name: typeof f._name === 'string' && f._name ? f._name : (f.name || ''),
      parallel: f.parallel === true,
      dependsOn: Array.isArray(f.dependsOn) ? f.dependsOn.filter(function (d) { return typeof d === 'string'; }) : [],
      env: flags(f.env),
      registersHooks: !!f.hooks,
      text: text && !native ? text.slice(0, maxText) : null,
      textComplete: text.length <= maxText
    });
  }
  return { total: this.length, items: items };
}`;

const SELECT_PLUGINS = `function () {
  return Array.prototype.filter.call(this, function (f) {
    try { return f.__nuxt_plugin === true; } catch (e) { return false; }
  });
}`;

interface Session {
  instrumentScriptId: string | null;
  /** Domains enabled lazily so an idle session adds no overhead. */
  heapEnabled: boolean;
  perfEnabled: boolean;
}

const utf8Bytes = (s: string): number => new TextEncoder().encode(s).length;

/**
 * Owns the per-tab Chrome DevTools Protocol sessions. Attaching happens only on an explicit user action and shows
 * Chrome's "is debugging this browser" banner; detaching removes it.
 */
export class DebuggerSessions {
  private sessions = new Map<number, Session>();
  private snapshotChunks = new Map<number, { requestId: string; bytes: number; chunks: number }>();
  /** `Debugger.scriptParsed` ids to URLs while a plugin read is running. */
  private scriptUrls = new Map<number, Map<string, string>>();

  constructor(
    private readonly api: DebuggerApi,
    private readonly cookiesApi: CookiesApi,
    private readonly emit: (e: SwEvent) => void,
    private readonly loadInstrumentScript: () => Promise<string>,
  ) {}

  /** Forward `chrome.debugger.onEvent` here. */
  onEvent(tabId: number | undefined, method: string, params: any): void {
    if (tabId === undefined) return;
    if (method === 'Debugger.scriptParsed') {
      const urls = this.scriptUrls.get(tabId);
      if (urls && params?.scriptId && params?.url) urls.set(String(params.scriptId), String(params.url));
      return;
    }
    const snap = this.snapshotChunks.get(tabId);
    if (!snap) return;
    if (method === 'HeapProfiler.addHeapSnapshotChunk') {
      const chunk = String(params?.chunk ?? '');
      snap.bytes += chunk.length;
      snap.chunks++;
      this.emit({ event: 'snapshot-chunk', tabId, requestId: snap.requestId, chunk });
    } else if (method === 'HeapProfiler.reportHeapSnapshotProgress') {
      this.emit({ event: 'snapshot-progress', tabId, requestId: snap.requestId, done: params?.done ?? 0, total: params?.total ?? 0 });
    }
  }

  /** Forward `chrome.debugger.onDetach` here (user closed the banner, tab closed, DevTools took over, …). */
  onDetach(tabId: number | undefined, reason: string): void {
    if (tabId === undefined) return;
    this.sessions.delete(tabId);
    this.snapshotChunks.delete(tabId);
    this.scriptUrls.delete(tabId);
    this.emit({ event: 'detached', tabId, reason });
  }

  async isAttached(tabId: number): Promise<boolean> {
    if (this.sessions.has(tabId)) return true;
    try {
      const t = (await this.api.getTargets()).find((x) => x.tabId === tabId);
      return !!t?.attached;
    } catch {
      return false;
    }
  }

  private async session(tabId: number): Promise<Session> {
    const s = this.sessions.get(tabId);
    if (!s) throw new SwError('NOT_ATTACHED', 'The debugger is not attached to this tab. Start deep inspection first.');
    return s;
  }

  private async send<T = any>(tabId: number, method: string, params?: Record<string, unknown>): Promise<T> {
    try {
      return (await this.api.sendCommand({ tabId }, method, params)) as T;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (/detached|not attached|no target/i.test(msg)) {
        this.sessions.delete(tabId);
        throw new SwError('NOT_ATTACHED', 'The debugger session ended.');
      }
      throw new SwError('FAILED', msg);
    }
  }

  async status(tabId: number): Promise<SwCommandMap['status']['res']> {
    const attached = await this.isAttached(tabId);
    return { attached, instrumented: !!this.sessions.get(tabId)?.instrumentScriptId };
  }

  async attach(tabId: number): Promise<SwCommandMap['attach']['res']> {
    if (this.sessions.has(tabId)) return { attached: true };
    try {
      await this.api.attach({ tabId }, PROTOCOL_VERSION);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (/already attached/i.test(msg)) {
        // Attached by this extension in an earlier service-worker run: adopt. Attached by DevTools: cannot be shared.
        const t = (await this.api.getTargets().catch(() => [])).find((x) => x.tabId === tabId);
        if (!t?.attached) throw new SwError('ATTACH_FAILED', msg);
        try {
          await this.api.sendCommand({ tabId }, 'Runtime.getHeapUsage');
        } catch {
          throw new SwError(
            'DEVTOOLS_CONFLICT',
            'Another debugger (for example Chrome DevTools\' own debugger or another extension) holds this tab. Close it and try again.',
          );
        }
      } else if (/cannot (access|attach)|chrome-extension|chrome:\/\//i.test(msg)) {
        throw new SwError('ATTACH_FAILED', `Chrome does not allow debugging this page: ${msg}`);
      } else {
        throw new SwError('ATTACH_FAILED', msg);
      }
    }
    this.sessions.set(tabId, { instrumentScriptId: null, heapEnabled: false, perfEnabled: false });
    return { attached: true };
  }

  async detach(tabId: number): Promise<SwCommandMap['detach']['res']> {
    const s = this.sessions.get(tabId);
    this.sessions.delete(tabId);
    this.snapshotChunks.delete(tabId);
    if (s) {
      try {
        if (s.instrumentScriptId) await this.api.sendCommand({ tabId }, 'Page.removeScriptToEvaluateOnNewDocument', { identifier: s.instrumentScriptId });
      } catch {
        /* the tab may be gone */
      }
      try {
        await this.api.detach({ tabId });
      } catch {
        /* already detached */
      }
    }
    return { attached: false };
  }

  async metrics(tabId: number): Promise<DebuggerMetrics> {
    const s = await this.session(tabId);
    if (!s.perfEnabled) {
      await this.send(tabId, 'Performance.enable');
      s.perfEnabled = true;
    }
    const [heap, perf] = await Promise.all([this.send(tabId, 'Runtime.getHeapUsage'), this.send(tabId, 'Performance.getMetrics')]);
    const m = new Map<string, number>((perf?.metrics ?? []).map((x: { name: string; value: number }) => [x.name, x.value]));
    const pick = (n: string): number | null => (m.has(n) ? (m.get(n) as number) : null);
    return {
      heapUsed: heap?.usedSize ?? 0,
      heapTotal: heap?.totalSize ?? 0,
      taskDuration: pick('TaskDuration'),
      scriptDuration: pick('ScriptDuration'),
      layoutDuration: pick('LayoutDuration'),
      recalcStyleDuration: pick('RecalcStyleDuration'),
      nodes: pick('Nodes'),
      documents: pick('Documents'),
      jsEventListeners: pick('JSEventListeners'),
      timestamp: pick('Timestamp'),
    };
  }

  async gc(tabId: number): Promise<SwCommandMap['gc']['res']> {
    const s = await this.session(tabId);
    if (!s.heapEnabled) {
      await this.send(tabId, 'HeapProfiler.enable');
      s.heapEnabled = true;
    }
    await this.send(tabId, 'HeapProfiler.collectGarbage');
    return { done: true };
  }

  async snapshot(tabId: number, requestId: string): Promise<SwCommandMap['snapshot']['res']> {
    const s = await this.session(tabId);
    if (this.snapshotChunks.has(tabId)) throw new SwError('FAILED', 'A heap snapshot is already in progress for this tab.');
    if (!s.heapEnabled) {
      await this.send(tabId, 'HeapProfiler.enable');
      s.heapEnabled = true;
    }
    const state = { requestId, bytes: 0, chunks: 0 };
    this.snapshotChunks.set(tabId, state);
    try {
      await this.send(tabId, 'HeapProfiler.collectGarbage');
      await this.send(tabId, 'HeapProfiler.takeHeapSnapshot', { reportProgress: true, treatGlobalObjectsAsRoots: true, captureNumericValue: false });
    } finally {
      this.snapshotChunks.delete(tabId);
    }
    return { bytes: state.bytes, chunks: state.chunks };
  }

  async instrument(tabId: number, enable: boolean): Promise<SwCommandMap['instrument']['res']> {
    const s = await this.session(tabId);
    if (enable) {
      if (!s.instrumentScriptId) {
        const source = await this.loadInstrumentScript();
        await this.send(tabId, 'Page.enable');
        const r = await this.send<{ identifier: string }>(tabId, 'Page.addScriptToEvaluateOnNewDocument', { source, runImmediately: false });
        s.instrumentScriptId = r.identifier;
      }
    } else if (s.instrumentScriptId) {
      await this.send(tabId, 'Page.removeScriptToEvaluateOnNewDocument', { identifier: s.instrumentScriptId });
      s.instrumentScriptId = null;
    }
    await this.send(tabId, 'Page.reload', { ignoreCache: false });
    return { instrumented: enable };
  }

  async cookies(url: string): Promise<SwCommandMap['cookies']['res']> {
    if (!(await this.cookiesApi.hasPermission())) {
      throw new SwError('PERMISSION_DENIED', 'The optional "cookies" permission has not been granted.');
    }
    const all = await this.cookiesApi.getAll({ url });
    const cookies: CookieMeta[] = all.map((c) => ({
      name: c.name,
      domain: c.domain,
      path: c.path,
      bytes: utf8Bytes(c.name) + utf8Bytes(c.value),
      secure: c.secure,
      httpOnly: c.httpOnly,
      sameSite: c.sameSite,
      session: c.session,
      expires: typeof c.expirationDate === 'number' ? Math.round(c.expirationDate * 1000) : null,
    }));
    return { cookies };
  }

  /**
   * Finds Nuxt plugins on the page heap. Nuxt does not keep its plugin list, but `defineNuxtPlugin({...})` returns a function
   * tagged `__nuxt_plugin` that the application module keeps alive, and the debugger can read where each function starts.
   */
  async nuxtPlugins(tabId: number): Promise<SwCommandMap['nuxtPlugins']['res']> {
    await this.session(tabId);
    const group = 'storefront-xray-plugins';
    const urls = new Map<string, string>();
    this.scriptUrls.set(tabId, urls);
    try {
      // Enabling the Debugger domain replays `scriptParsed` for every script that is already loaded.
      await this.send(tabId, 'Debugger.enable');
      const proto = await this.send<{ result: { objectId?: string } }>(tabId, 'Runtime.evaluate', { expression: 'Function.prototype', objectGroup: group });
      if (!proto.result?.objectId) return { plugins: [], truncated: false };
      const all = await this.send<{ objects: { objectId?: string } }>(tabId, 'Runtime.queryObjects', { prototypeObjectId: proto.result.objectId, objectGroup: group });
      if (!all.objects?.objectId) return { plugins: [], truncated: false };
      const picked = await this.send<{ result: { objectId?: string } }>(tabId, 'Runtime.callFunctionOn', {
        objectId: all.objects.objectId,
        functionDeclaration: SELECT_PLUGINS,
        objectGroup: group,
      });
      const listId = picked.result?.objectId;
      if (!listId) return { plugins: [], truncated: false };

      const described = await this.send<{ result: { value?: { total: number; items: Array<Omit<NuxtPluginInfo, 'id' | 'location'>> } } }>(tabId, 'Runtime.callFunctionOn', {
        objectId: listId,
        functionDeclaration: DESCRIBE_PLUGINS,
        arguments: [{ value: MAX_PLUGINS }, { value: MAX_PLUGIN_TEXT }],
        returnByValue: true,
      });
      const { total = 0, items = [] } = described.result?.value ?? {};
      const entries = (await this.send<{ result: Array<{ name: string; value?: { objectId?: string } }> }>(tabId, 'Runtime.getProperties', { objectId: listId, ownProperties: true })).result;
      const fnIds = new Map<number, string>();
      for (const e of entries) if (/^\d+$/.test(e.name) && e.value?.objectId) fnIds.set(Number(e.name), e.value.objectId);

      const plugins: NuxtPluginInfo[] = [];
      for (let i = 0; i < items.length; i++) {
        let location: NuxtPluginInfo['location'] = null;
        const objectId = fnIds.get(i);
        if (objectId) {
          const props = await this.send<{ internalProperties?: Array<{ name: string; value?: { value?: { scriptId?: string; lineNumber?: number; columnNumber?: number } } }> }>(tabId, 'Runtime.getProperties', { objectId, ownProperties: true });
          const loc = props.internalProperties?.find((p) => p.name === '[[FunctionLocation]]')?.value?.value;
          const url = loc?.scriptId ? urls.get(loc.scriptId) : undefined;
          if (url && typeof loc?.lineNumber === 'number') location = { url, line: loc.lineNumber + 1, column: (loc.columnNumber ?? 0) + 1 };
        }
        plugins.push({ ...items[i], name: items[i].name || '(anonymous)', id: i, location });
      }
      plugins.sort((a, b) => a.name.localeCompare(b.name));
      return { plugins, truncated: total > items.length };
    } finally {
      this.scriptUrls.delete(tabId);
      await this.send(tabId, 'Runtime.releaseObjectGroup', { objectGroup: group }).catch(() => undefined);
      await this.send(tabId, 'Debugger.disable').catch(() => undefined);
    }
  }
}
