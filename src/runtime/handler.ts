import {
  PROTOCOL_VERSION,
  type AppInfo,
  type Capabilities,
  type CommandError,
  type CommandMap,
  type CommandName,
  type DetectResult,
  type Diagnostic,
  type ErrorCode,
  type PayloadResult,
  type RequestEnvelope,
  type Result,
} from '../shared/protocol';
import { isA11yError } from '../shared/accessibility-model';
import { createAccessibilityAdapter } from './accessibility';
import { createDiag } from './diag';
import { createGtm } from './gtm';
import { HooksUnavailable, listenerSourceHints, openHooks, snapshotHooks, type HooksSession } from './nuxt/hooks';
import { findLiveNuxt, hasHydrationData, readSnapshot } from './nuxt/payload';
import {
  COMPONENT_LIMITS,
  PAYLOAD_LIMITS,
  resolvePath,
  serialize,
  type SerializeOptions,
} from './serialization/serialize';
import { buildDetails, declaredProp, buildSourceHints, resolveName, setupStateSource, exposedSource } from './vue/component';
import { discoverApps, type DiscoveredApp } from './vue/discovery';
import { createGraphRuntime } from './vue/graph';
import { firstElementOf, Highlighter } from './vue/highlight';
import { findOwner } from './vue/owner';
import { OverrideStore, resetProps, setProp, verifyProp } from './vue/props';
import { countMatches } from './vue/selector';
import { Registry, StaleReferenceError } from './vue/registry';
import { buildTree, fingerprint } from './vue/tree';

class CommandFailure extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

type Handler<C extends CommandName> = (req: CommandMap[C]['req'], env: HostEnv) => CommandMap[C]['res'];

/** Values that only exist in the DevTools eval context. */
export interface HostEnv {
  /** `$0`: the element currently selected in the Elements panel. */
  selected: unknown;
  /** DevTools' `inspect()` command line API. */
  inspect: ((v: unknown) => void) | null;
}

const CONSOLE_NAMES = ['$vni', '$vueNuxtInspector'];

/** Upper bound for `defaultDepth`; the node limit still keeps huge trees cheap. */
const MAX_TREE_DEPTH = 200;

export interface Runtime {
  readonly protocol: number;
  /** Random per runtime instance; lazily loaded modules only attach to the generation they were loaded for. */
  readonly generation: string;
  hasModule(name: string): boolean;
  /** Attach a lazily loaded module. Returns an error message, or `null` on success. */
  attachModule(name: string, mod: unknown): string | null;
  handle(requestJson: string, selected?: unknown, inspect?: unknown): string;
  dispose(): void;
}

function vueMajor(version: string | null): number | null {
  const m = version?.match(/^(\d+)\./);
  return m ? Number(m[1]) : null;
}

function hasVue2(): boolean {
  try {
    const els = document.querySelectorAll('#app, #root, body > *, body > * > *');
    for (const el of els) if ((el as any).__vue__) return true;
  } catch {
    /* ignore */
  }
  return false;
}

function routeOf(app: DiscoveredApp): string | null {
  try {
    const r = app.app?.config?.globalProperties?.$route;
    return typeof r?.fullPath === 'string' ? r.fullPath : null;
  } catch {
    return null;
  }
}

function describeContainer(el: Element): string {
  const id = el.id ? `#${el.id}` : '';
  return `<${el.tagName.toLowerCase()}${id}>`;
}

export function createRuntime(): Runtime {
  const reg = new Registry();
  const overrides = new OverrideStore();
  const highlighter = new Highlighter();
  interface PickState {
    stop: () => void;
    picked: { ref: string; name: string; path: string[] } | null;
    message?: string;
  }
  let pick = null as PickState | null;
  let apps: DiscoveredApp[] = [];
  let selection: string | null = null;
  let consoleName: string | null = null;
  let hooksSession: HooksSession | null = null;

  const refreshApps = (deep = false) => (apps = discoverApps(reg, deep));
  const currentApps = (): DiscoveredApp[] => {
    // cheap re-discovery keeps references valid after client-side navigation / remounts
    refreshApps(false);
    return apps;
  };
  const requireApps = (): DiscoveredApp[] => {
    const list = currentApps();
    if (!list.length) throw new CommandFailure('NO_VUE_RUNTIME', 'No accessible Vue application was found on this page.');
    return list;
  };

  const fingerprintOf = (list: DiscoveredApp[]) =>
    `${fingerprint(list)}|${list.map(routeOf).join(',')}|${location.pathname}${location.search}`;

  /* ----------------------------- detection ----------------------------- */

  const payloadSummary = () => {
    const live = findLiveNuxt(apps);
    return { live, hydration: hasHydrationData() };
  };

  const detect = (deep: boolean): DetectResult => {
    refreshApps(deep);
    const { live, hydration } = payloadSummary();
    const diagnostics: Diagnostic[] = [];

    if (!apps.length) {
      diagnostics.push({
        level: 'error',
        code: 'NO_VUE_RUNTIME',
        message:
          'No accessible Vue 3 runtime was found. The page may not use Vue, the app may not have mounted yet, may live in an iframe or shadow root, or its containers expose no `_vnode` reference.',
      });
      if (hasVue2()) {
        diagnostics.push({ level: 'error', code: 'VUE2_UNSUPPORTED', message: 'A Vue 2 application was detected; Vue 2 is not supported.' });
      }
    }

    const infos: AppInfo[] = apps.map((a) => {
      const nuxt =
        !!live ||
        a.container.id === '__nuxt' ||
        hydration ||
        !!(() => {
          try {
            return a.app?.config?.globalProperties?.$nuxt;
          } catch {
            return null;
          }
        })();
      let ssr: boolean | null = null;
      const sr = live ? (() => { try { return live.payload.serverRendered; } catch { return undefined; } })() : undefined;
      if (typeof sr === 'boolean') ssr = sr;
      else if (hydration || a.container.hasAttribute('data-server-rendered')) ssr = true;

      const major = vueMajor(a.version);
      if (major !== null && major < 3) {
        diagnostics.push({ level: 'error', code: 'VUE_VERSION', message: `Vue ${a.version} is not supported (Vue 3+ required).` });
      }
      if (!a.rootInstance) {
        diagnostics.push({
          level: 'warn',
          code: 'NO_ROOT_INSTANCE',
          message: `Application ${a.appId} (${describeContainer(a.container)}) has no mounted root component (unmounted or still mounting).`,
        });
      }
      if (!a.via.includes('__vue_app__')) {
        diagnostics.push({
          level: 'info',
          code: 'PROD_BUILD',
          message: `${a.appId}: container does not expose __vue_app__ (typical for production builds); the app was resolved through the root vnode.`,
        });
      }
      return {
        appId: a.appId,
        vueVersion: a.version,
        containerDesc: describeContainer(a.container),
        rootRef: a.rootInstance ? reg.refFor(a.rootInstance) : null,
        nuxt,
        ssrHydrated: ssr,
        route: routeOf(a),
        discoveredVia: a.via,
      };
    });

    if (apps.length > 1) {
      diagnostics.push({ level: 'info', code: 'MULTI_APP', message: `${apps.length} Vue applications were found on this page.` });
    }

    if (live) {
      diagnostics.push({ level: 'info', code: 'NUXT_LIVE', message: `Live Nuxt context available via ${live.strategy}.` });
    } else if (hydration) {
      diagnostics.push({
        level: 'warn',
        code: 'NUXT_SNAPSHOT_ONLY',
        message: 'The live Nuxt context is not reachable. Only the serialized SSR hydration snapshot can be shown; it is not live state.',
      });
    } else if (apps.length) {
      diagnostics.push({ level: 'info', code: 'NOT_NUXT', message: 'No Nuxt runtime or hydration data detected (plain Vue application).' });
    }

    const w = window as any;
    const hook = !!w.__VUE_DEVTOOLS_GLOBAL_HOOK__;
    diagnostics.push({
      level: 'info',
      code: 'DEVTOOLS_HOOK',
      message: hook
        ? 'The Vue DevTools global hook is present (not required by this inspector).'
        : 'The Vue DevTools global hook is absent. This is fine: the inspector does not depend on it.',
    });

    let parentComponentHints = false;
    const first = apps[0]?.container;
    if (first) {
      const els = first.querySelectorAll('*');
      for (let i = 0; i < Math.min(els.length, 50) && !parentComponentHints; i++) {
        try {
          parentComponentHints = !!(els[i] as any).__vueParentComponent;
        } catch {
          /* ignore */
        }
      }
    }
    if (apps.length && !parentComponentHints) {
      diagnostics.push({
        level: 'info',
        code: 'NO_PARENT_COMPONENT_HINTS',
        message: 'Elements carry no __vueParentComponent references; DOM-to-component mapping uses the virtual DOM instead.',
      });
    }

    const capabilities: Capabilities = {
      vueDevtoolsHook: hook,
      prodDevtools: apps.some((a) => a.via.includes('__vue_app__')),
      vueParentComponentOnElements: parentComponentHints,
      nuxtLiveContext: !!live,
      nuxtHydrationData: hydration,
      nuxtLiveStrategy: live?.strategy ?? null,
    };
    return { session: reg.session, apps: infos, capabilities, diagnostics, fingerprint: fingerprintOf(apps) };
  };

  /* ----------------------------- payload ----------------------------- */

  const payloadRoot = (): { value: unknown; live: boolean; strategy: string; notes: string[] } | null => {
    const live = findLiveNuxt(currentApps());
    if (live) return { value: live.payload, live: true, strategy: live.strategy, notes: [] };
    const snap = readSnapshot();
    if (!snap) return null;
    return {
      value: snap.payload,
      live: false,
      strategy: snap.strategy,
      notes: [
        'This is a serialized SSR hydration snapshot, not live runtime state. Changes made after hydration are not reflected.',
        ...snap.notes,
      ],
    };
  };

  const PREFERRED_ORDER = ['data', 'state', 'config', 'serverRendered', 'error'];

  /* ----------------------------- console API ----------------------------- */

  const enableConsole = (): string | null => {
    const w = window as any;
    const marker = Symbol.for('vue-nuxt-inspector.console');
    const name = CONSOLE_NAMES.find((n) => !(n in w) || w[n]?.[marker]);
    if (!name) return null;
    const api = {
      [marker]: true,
      /** Live component instance currently selected in the panel. */
      component() {
        if (!selection) {
          console.warn('[vue-nuxt-inspector] No component is selected in the DevTools panel.');
          return undefined;
        }
        return reg.resolve(selection);
      },
      /** Print props, attrs and setup state of the selected component. */
      inspect() {
        const inst = this.component();
        if (!inst) return undefined;
        console.group(`<${resolveName(inst).name}> #${inst.uid}`);
        console.log('props', inst.props);
        console.log('attrs', inst.attrs);
        console.log('setupState', setupStateSource(inst));
        console.log('exposed', exposedSource(inst));
        console.log('instance', inst);
        console.groupEnd();
        return inst;
      },
      payload() {
        const root = payloadRoot();
        if (!root) {
          console.warn('[vue-nuxt-inspector] No Nuxt payload found.');
          return undefined;
        }
        console.log(root.live ? 'Nuxt payload (live)' : 'Nuxt payload (hydration snapshot)', root.value);
        return root.value;
      },
      refresh() {
        const r = detect(false);
        console.log(`[vue-nuxt-inspector] ${r.apps.length} app(s) found`, r.apps);
        return r.apps;
      },
      help() {
        console.log(`${name}.component() | .inspect() | .payload() | .refresh()`);
      },
    };
    Object.defineProperty(w, name, { value: api, configurable: true, enumerable: false, writable: true });
    consoleName = name;
    return name;
  };

  const disableConsole = () => {
    if (!consoleName) return;
    const w = window as any;
    if (w[consoleName]?.[Symbol.for('vue-nuxt-inspector.console')]) delete w[consoleName];
    consoleName = null;
  };

  /* ----------------------------- handlers ----------------------------- */

  const resolveSection = (target: CommandMap['REVEAL_VALUE']['req']['target']): { root: unknown; opts: SerializeOptions } => {
    if (target.kind === 'payload') {
      const p = payloadRoot();
      if (!p) throw new CommandFailure('NOT_FOUND', 'No Nuxt payload is available.');
      return { root: p.value, opts: PAYLOAD_LIMITS };
    }
    const inst = reg.resolve(target.ref);
    const root =
      target.section === 'props'
        ? inst.props
        : target.section === 'attrs'
          ? inst.attrs
          : target.section === 'data'
            ? inst.data
            : target.section === 'exposed'
              ? exposedSource(inst)
              : setupStateSource(inst);
    return { root, opts: COMPONENT_LIMITS };
  };

  const diag = createDiag(currentApps, routeOf);
  const gtm = createGtm();
  const generation = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  const graph = createGraphRuntime(reg, generation, (code, message) => { throw new CommandFailure(code, message); }, highlighter);
  const a11y = createAccessibilityAdapter({
    generation,
    componentOf: (el) => {
      try {
        const owner = findOwner(currentApps(), el);
        return owner ? { ref: reg.refFor(owner.instance), name: resolveName(owner.instance).name } : null;
      } catch {
        return null;
      }
    },
  });
  const handlers: { [C in CommandName]: Handler<C> } = {
    ...diag.handlers,
    ...a11y.handlers,
    ...gtm.handlers,
    ...graph.handlers,
    DETECT_APPS: (req) => detect(!!req.deep),

    REFRESH: (req) => {
      const base = detect(false);
      const changed = base.fingerprint !== req.fingerprint;
      if (changed) reg.prune();
      return {
        ...base,
        changed,
        selectedValid: req.selected ? reg.isValid(req.selected) : null,
      };
    },

    GET_COMPONENT_TREE: (req) => {
      const list = req.deep ? refreshApps(true) : requireApps();
      const tree = buildTree(reg, list, {
        expanded: new Set(req.expanded ?? []),
        defaultDepth: Math.max(0, Math.min(req.defaultDepth ?? 2, MAX_TREE_DEPTH)),
        query: req.query,
        filter: req.filter,
      });
      return { ...tree, fingerprint: fingerprintOf(list) };
    },

    GET_COMPONENT: (req) => buildDetails(reg, reg.resolve(req.ref), overrides),

    SELECT_DOM_ELEMENT: (_req, env) => {
      const node = env.selected as Node | null;
      if (!node || typeof (node as any).nodeType !== 'number') {
        throw new CommandFailure('INVALID_ARGUMENT', 'No element is selected in the Elements panel.');
      }
      const owner = findOwner(requireApps(), node);
      if (!owner) {
        throw new CommandFailure(
          'NOT_FOUND',
          'The selected element is not owned by any discoverable Vue component (it may be outside the Vue app).',
        );
      }
      const path: string[] = [];
      for (let i = owner.instance; i; i = i.parent) path.unshift(reg.refFor(i));
      return {
        ref: reg.refFor(owner.instance),
        name: resolveName(owner.instance).name,
        path,
        via: owner.via,
      };
    },

    HIGHLIGHT_COMPONENT: (req) => {
      if (!req.ref) {
        highlighter.clear();
        return { highlighted: 0 };
      }
      return { highlighted: highlighter.show(reg.resolve(req.ref), req.scrollIntoView !== false, req.persist === true) };
    },

    COUNT_SELECTOR: (req) => countMatches(String(req.selector ?? '')),

    SET_PICK_MODE: (req) => {
      pick?.stop();
      pick = null;
      if (!req.enabled) return { enabled: false };
      requireApps();
      const state: PickState = { stop: () => {}, picked: null };
      const isOurs = (t: EventTarget | null) => t instanceof Element && t.closest('[data-vue-nuxt-inspector-overlay]');
      const ownerOf = (t: EventTarget | null) => {
        if (!(t instanceof Node) || isOurs(t)) return null;
        return findOwner(currentApps(), t);
      };
      const onMove = (e: MouseEvent) => {
        const owner = ownerOf(e.target);
        if (owner) highlighter.show(owner.instance, false, true);
        else highlighter.clear();
      };
      const swallow = (e: Event) => {
        if (isOurs(e.target)) return;
        e.preventDefault();
        e.stopImmediatePropagation();
      };
      const onClick = (e: MouseEvent) => {
        swallow(e);
        const owner = ownerOf(e.target);
        if (!owner) {
          state.message = 'That element is not owned by any discoverable Vue component.';
          return;
        }
        const path: string[] = [];
        for (let i = owner.instance; i; i = i.parent) path.unshift(reg.refFor(i));
        state.picked = { ref: reg.refFor(owner.instance), name: resolveName(owner.instance).name, path };
        state.message = undefined;
        highlighter.show(owner.instance, false);
        stopPick();
      };
      const opts = { capture: true } as const;
      const swallowed = ['mousedown', 'mouseup', 'pointerdown', 'pointerup', 'auxclick', 'dblclick', 'contextmenu'] as const;
      document.addEventListener('mousemove', onMove, opts);
      document.addEventListener('click', onClick, opts);
      for (const t of swallowed) document.addEventListener(t, swallow, opts);
      state.stop = () => {
        document.removeEventListener('mousemove', onMove, opts);
        document.removeEventListener('click', onClick, opts);
        for (const t of swallowed) document.removeEventListener(t, swallow, opts);
      };
      const stopPick = () => state.stop();
      pick = state;
      return { enabled: true };
    },

    TAKE_PICK: () => {
      if (!pick) return { active: false, picked: null };
      const { picked, message } = pick;
      pick.message = undefined;
      if (picked) {
        pick = null;
        return { active: false, picked };
      }
      return { active: true, picked: null, message };
    },

    REVEAL_IN_ELEMENTS: (req, env) => {
      const inst = reg.resolve(req.ref);
      if (!env.inspect) throw new CommandFailure('UNSUPPORTED', 'DevTools inspect() is not available in this context.');
      const el = firstElementOf(inst);
      if (!el) throw new CommandFailure('NOT_FOUND', 'The component has no connected DOM element.');
      env.inspect(el);
      return { revealed: true };
    },

    GET_SOURCE_HINTS: (req) => buildSourceHints(reg.resolve(req.ref)),

    SET_COMPONENT_PROP: (req) => {
      const inst = reg.resolve(req.ref);
      return setProp(overrides, inst, req.key, req.value, declaredProp(inst, String(req.key)));
    },

    VERIFY_COMPONENT_PROP: (req) => {
      const inst = reg.resolve(req.ref);
      const r = verifyProp(overrides, inst, req.key);
      if (!r) throw new CommandFailure('NOT_FOUND', `No local change recorded for "${req.key}".`);
      return r;
    },

    RESET_COMPONENT_PROP: (req) => {
      const inst = reg.resolve(req.ref);
      const restored = resetProps(overrides, inst, req.key);
      if (req.key !== undefined && !restored.length) {
        throw new CommandFailure('NOT_FOUND', `No local change recorded for "${req.key}".`);
      }
      return { restored };
    },

    GET_NUXT_PAYLOAD: () => {
      const p = payloadRoot();
      if (!p) {
        throw new CommandFailure(
          'NOT_FOUND',
          'No Nuxt payload found: neither a live Nuxt context nor SSR hydration data is accessible.',
        );
      }
      const payload = serialize(p.value, PAYLOAD_LIMITS);
      let keys: string[] = [];
      if (payload.t === 'object' && payload.entries) {
        const present = payload.entries.map(([k]) => k);
        keys = [...PREFERRED_ORDER.filter((k) => present.includes(k)), ...present.filter((k) => !PREFERRED_ORDER.includes(k))];
      }
      const out: PayloadResult = {
        source: p.live ? 'live' : 'snapshot',
        strategy: p.strategy,
        notes: p.notes,
        payload,
        keys,
      };
      return out;
    },

    GET_NUXT_HOOKS: (req) => {
      const live = findLiveNuxt(currentApps());
      if (!live) {
        throw new CommandFailure('NOT_FOUND', 'Nuxt hooks need the live Nuxt app; only serialized SSR data is available on this page.');
      }
      try {
        const opened = openHooks(live.nuxtApp, live.strategy);
        if (hooksSession?.monitor !== opened.monitor) {
          // the page now has a different nuxtApp; keep `owned` for the monitor this runtime attached itself
          if (hooksSession?.owned) hooksSession.monitor.detach();
          hooksSession = opened;
        }
        return snapshotHooks(hooksSession, live.strategy, !!req.reset);
      } catch (e) {
        if (e instanceof HooksUnavailable) throw new CommandFailure('UNSUPPORTED', e.message);
        throw e;
      }
    },

    GET_HOOK_SOURCE_HINTS: (req) => {
      const hints = hooksSession ? listenerSourceHints(hooksSession.monitor, req.id) : null;
      if (!hints) throw new CommandFailure('NOT_FOUND', 'That hook listener is gone or the hooks were not read yet.');
      return hints;
    },

    REVEAL_VALUE: (req) => {
      const { root, opts } = resolveSection(req.target);
      const r = resolvePath(root, req.path);
      if (!r.ok) throw new CommandFailure('NOT_FOUND', r.reason);
      return { value: serialize(r.value, { ...opts, revealRoot: true }) };
    },

    SET_SELECTION: (req) => {
      selection = req.ref;
      return { ok: true };
    },

    SET_CONSOLE_API: (req) => {
      if (req.enabled) {
        const name = enableConsole();
        if (!name) throw new CommandFailure('UNSUPPORTED', 'All candidate console global names are already used by the page.');
        return { enabled: true, name };
      }
      disableConsole();
      return { enabled: false, name: null };
    },
  };

  const fail = (code: ErrorCode, message: string, details?: unknown): Result<never> => ({
    ok: false,
    error: { code, message, ...(details !== undefined ? { details } : {}) } as CommandError,
  });

  const execute = (envelope: RequestEnvelope, env: HostEnv): Result<unknown> => {
    const handler = handlers[envelope.command] as Handler<CommandName> | undefined;
    if (!handler) return fail('INVALID_ARGUMENT', `Unknown command "${String(envelope.command)}".`);
    const scope = envelope.scope;
    if (!scope || typeof scope.tabId !== 'number') return fail('INVALID_ARGUMENT', 'Missing request scope.');
    if (reg.scope.tabId === -1) reg.scope = { tabId: scope.tabId, frame: scope.frame };
    else if (reg.scope.tabId !== scope.tabId || reg.scope.frame !== scope.frame) {
      return fail('STALE_REFERENCE', 'Request targets a different tab or frame than this runtime session.');
    }
    try {
      return { ok: true, data: handler((envelope.payload ?? {}) as never, env) };
    } catch (e) {
      if (e instanceof StaleReferenceError) return fail('STALE_REFERENCE', e.message);
      if (e instanceof CommandFailure) return fail(e.code, e.message, e.details);
      if (isA11yError(e)) return fail(e.code, e.message);
      return fail('RUNTIME_ERROR', e instanceof Error ? e.message : String(e));
    }
  };

  return {
    protocol: PROTOCOL_VERSION,
    generation,
    hasModule: (name) => name === 'accessibility' && a11y.hasEngine(),
    attachModule: (name, mod) => (name === 'accessibility' ? a11y.attach(mod) : `Unknown module: ${name}`),
    handle(requestJson, selected, inspect) {
      let envelope: RequestEnvelope;
      let result: Result<unknown>;
      try {
        envelope = JSON.parse(requestJson);
        result = execute(envelope, {
          selected: selected ?? null,
          inspect: typeof inspect === 'function' ? (inspect as (v: unknown) => void) : null,
        });
      } catch (e) {
        result = fail('RUNTIME_ERROR', e instanceof Error ? e.message : String(e));
      }
      try {
        return JSON.stringify({ id: (envelope! as any)?.id ?? null, result });
      } catch (e) {
        return JSON.stringify({ id: null, result: fail('RUNTIME_ERROR', `Result is not serializable: ${(e as Error).message}`) });
      }
    },
    dispose() {
      graph.dispose();
      a11y.dispose();
      gtm.dispose();
      diag.dispose();
      for (const inst of overrides.instances()) resetProps(overrides, inst);
      pick?.stop();
      pick = null;
      if (hooksSession?.owned) hooksSession.monitor.detach();
      hooksSession = null;
      highlighter.clear();
      disableConsole();
      reg.clear();
      apps = [];
      selection = null;
    },
  };
}
