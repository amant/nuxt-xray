import type { ComponentDetails, ElementInfo, SourceFunctionHint, SourceHints, TreeNode } from '../../shared/protocol';

type SourceHintFn = SourceFunctionHint;
import { describeNode, serializeNamed, COMPONENT_LIMITS } from '../serialization/serialize';
import type { Registry } from './registry';
import { selectorModel, suggestOptions } from './selector';
import type { OverrideStore } from './props';
import { childComponents, rootNodes } from './walk';
import { ShapeFlags } from './vnode';

export interface NameInfo {
  name: string;
  source: TreeNode['nameSource'];
  anonymous: boolean;
  file: string | null;
}

function tryGet<T>(fn: () => T, fallback: T): T {
  try {
    return fn();
  } catch {
    return fallback;
  }
}

function baseName(file: string): string {
  const base = file.split(/[\\/]/).pop() ?? file;
  return base.replace(/\.[a-z0-9]+$/i, '');
}

/** Resolve the best available component name. Production builds may have none: fall back to a stable label. */
export function resolveName(instance: any): NameInfo {
  const type = instance?.type;
  const file: string | null = tryGet(() => (typeof type?.__file === 'string' ? type.__file : null), null);
  const direct = tryGet(() => type?.name || type?.displayName || type?.__name, '') as string;
  if (direct) return { name: direct, source: 'name', anonymous: false, file };

  const registered = tryGet(() => {
    const locals = instance.parent?.type?.components ?? {};
    const globals = instance.appContext?.components ?? {};
    for (const table of [locals, globals]) {
      for (const k of Object.keys(table)) if (table[k] === type) return k;
    }
    return '';
  }, '');
  if (registered) return { name: registered, source: 'registered', anonymous: false, file };

  if (file) return { name: baseName(file), source: 'file', anonymous: false, file };
  return { name: 'Anonymous', source: 'anonymous', anonymous: true, file };
}

const MAX_FN_TEXT = 6000;
const HASHED_CLASS = /^_?[A-Za-z][\w-]*_[a-z0-9]{4,10}_\d+$|^[A-Za-z][\w-]*__[\w-]+___[\w-]{4,}$/;

function functionText(fn: unknown): string | null {
  if (typeof fn !== 'function') return null;
  const text = tryGet(() => Function.prototype.toString.call(fn), '');
  return text && !/\{\s*\[native code\]\s*\}\s*$/.test(text) ? text : null;
}

/** Collect fingerprints that the panel searches for in the loaded scripts and stylesheets. */
export function buildSourceHints(instance: any): SourceHints {
  const type = instance?.type;
  const info = resolveName(instance);

  const functions: SourceHintFn[] = [];
  const seen = new Set<string>();
  const addFn = (label: string, fn: unknown) => {
    const text = functionText(fn);
    if (!text || seen.has(text)) return;
    seen.add(text);
    functions.push({ label, text: text.length > MAX_FN_TEXT ? text.slice(0, MAX_FN_TEXT) : text, complete: text.length <= MAX_FN_TEXT });
  };
  const addType = (prefix: string, t: any) => {
    if (!t) return;
    if (typeof t === 'function') addFn(`${prefix}functional component`, t);
    else {
      addFn(`${prefix}setup()`, tryGet(() => t.setup, undefined));
      addFn(`${prefix}render()`, tryGet(() => t.render, undefined));
    }
  };
  addType('', type);
  addType('resolved async ', tryGet(() => type?.__asyncResolved, null));
  addFn('compiled render()', tryGet(() => instance?.render, undefined));

  const cssModules: SourceHints['cssModules'] = [];
  tryGet(() => {
    const mods = type?.__cssModules ?? {};
    for (const m of Object.keys(mods)) for (const k of Object.keys(mods[m] ?? {})) if (cssModules.length < 40) cssModules.push([m, k, String(mods[m][k])]);
    return 0;
  }, 0);

  const classTokens = new Set<string>();
  const scopeAttrs = new Set<string>();
  const dom: SourceHints['dom'] = [];
  for (const { node } of rootNodes(instance)) {
    if (node.nodeType !== 1) continue;
    const el = node as Element;
    const all = [el, ...Array.from(el.querySelectorAll('*')).slice(0, 60)];
    all.forEach((e, i) => {
      e.classList.forEach((c) => HASHED_CLASS.test(c) && classTokens.size < 30 && classTokens.add(c));
      for (const a of Array.from(e.attributes)) if (/^data-v-[0-9a-f]{6,}$/.test(a.name)) scopeAttrs.add(a.name);
      if (i === 0 && dom.length < 5) {
        const attrs: Record<string, string> = {};
        for (const a of Array.from(e.attributes)) if (/^(role|theme|aria-label|id|data-testid)$/.test(a.name)) attrs[a.name] = a.value.slice(0, 80);
        dom.push({ tag: e.tagName.toLowerCase(), attrs });
      }
    });
  }

  const scopeId = tryGet(() => (typeof type?.__scopeId === 'string' ? type.__scopeId : null), null) ?? ([...scopeAttrs][0] ?? null);
  return { name: info.name, file: info.file, scopeId, cssModules, classTokens: [...classTokens], scopeAttrs: [...scopeAttrs], functions, dom };
}

export function isAsyncComponent(instance: any): boolean {
  // `defineAsyncComponent` wrappers have `__asyncLoader`; `async setup()` components leave `asyncDep` / `asyncResolved`.
  return tryGet(() => !!(instance.type?.__asyncLoader || instance.asyncDep || instance.asyncResolved), false);
}

function isFunctional(instance: any): boolean {
  return tryGet(() => typeof instance.type === 'function', false);
}

function isKeepAlive(instance: any): boolean {
  return tryGet(() => !!instance.type?.__isKeepAlive, false);
}

export function nodeVisible(node: Node): boolean {
  const el = (node.nodeType === 1 ? node : node.parentElement) as Element | null;
  if (!el || !el.isConnected) return false;
  try {
    if (el.getClientRects().length === 0) return false;
    const style = getComputedStyle(el);
    return style.visibility !== 'hidden' && style.display !== 'none';
  } catch {
    return false;
  }
}

export function elementInfo(node: Node, teleported: boolean): ElementInfo {
  const el = (node.nodeType === 1 ? node : node.parentElement) as Element | null;
  let rect: ElementInfo['rect'] = null;
  try {
    if (el) {
      const r = el.getBoundingClientRect();
      rect = { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) };
    }
  } catch {
    /* ignore */
  }
  let selector: ElementInfo['selector'];
  if (el && el === node && el.isConnected) {
    try {
      const model = selectorModel(el);
      selector = { model, suggested: suggestOptions(el, model) };
    } catch {
      /* selector is a convenience only */
    }
  }
  return {
    tag: node.nodeType === 1 ? (node as Element).tagName.toLowerCase() : '#text',
    ...(selector ? { selector } : {}),
    desc: describeNode(node),
    connected: node.isConnected,
    visible: nodeVisible(node),
    rect,
    ...(teleported ? { teleported } : {}),
  };
}

/** Compact HTML snapshot of a component's root nodes; used to detect visible effects of an edit. */
export function snapshotHtml(instance: any): string {
  const parts: string[] = [];
  let total = 0;
  for (const { node } of rootNodes(instance)) {
    const html = node.nodeType === 1 ? (node as Element).outerHTML : (node.textContent ?? '');
    parts.push(html);
    total += html.length;
    if (total > 200_000) break;
  }
  return parts.join('\n');
}

export function toTreeFlags(
  reg: Registry,
  instance: any,
  entry?: { teleported: boolean; suspense?: 'pending' | 'resolved' },
): TreeNode['flags'] {
  void reg;
  const f: TreeNode['flags'] = {};
  if (isAsyncComponent(instance)) f.async = true;
  if (entry?.teleported) f.teleported = true;
  if (entry?.suspense) f.suspense = entry.suspense;
  if (isKeepAlive(instance)) f.keepAlive = true;
  if (isFunctional(instance)) f.functional = true;
  if (instance.isUnmounted) f.unmounted = true;
  return f;
}

export function declaredProp(instance: any, key: string): { declared: boolean; types: string[] | null; required: boolean } {
  return tryGet(
    () => {
      const options = instance.propsOptions?.[0] ?? instance.type?.props;
      let opt: any = Array.isArray(options) ? (options.includes(key) ? {} : undefined) : options?.[key];
      if (opt === undefined) {
        // normalised options are camelized; raw options may not be
        const camel = key.replace(/-(\w)/g, (_, c) => c.toUpperCase());
        opt = Array.isArray(options) ? (options.includes(camel) ? {} : undefined) : options?.[camel];
      }
      if (opt === undefined) return { declared: false, types: null, required: false };
      const rawType = opt === null || typeof opt === 'function' || Array.isArray(opt) ? opt : opt.type;
      const list = rawType == null || rawType === true ? [] : Array.isArray(rawType) ? rawType : [rawType];
      const types = list.map((t: any) => (typeof t === 'function' ? t.name : String(t))).filter(Boolean);
      return { declared: true, types: types.length ? types : null, required: !!(opt && opt.required) };
    },
    { declared: false, types: null, required: false },
  );
}

function readEntries(obj: any, keys: string[], skip: (k: string) => boolean = () => false) {
  const out: Array<{ key: string; value: ReturnType<typeof serializeNamed> }> = [];
  for (const key of keys) {
    if (skip(key)) continue;
    let v: unknown;
    try {
      v = obj[key];
    } catch {
      out.push({ key, value: { t: 'unserializable', reason: 'getter threw' } });
      continue;
    }
    out.push({ key, value: serializeNamed(key, v, COMPONENT_LIMITS) });
  }
  return out;
}

export function ownKeys(obj: any): string[] {
  return tryGet(() => (obj && typeof obj === 'object' ? Object.keys(obj) : []), []);
}

/** The object that holds the setup bindings. Dev builds expose raw refs; production only the unwrapped proxy. */
export function setupStateSource(instance: any): any {
  return tryGet(() => instance.devtoolsRawSetupState ?? instance.setupState, undefined);
}

/** Properties published via `defineExpose()` / `expose()`, with refs unwrapped like a template ref would see them. */
export function exposedSource(instance: any): any {
  const exposed = tryGet(() => instance.exposed, undefined);
  if (!exposed || typeof exposed !== 'object') return undefined;
  return new Proxy(exposed, {
    get: (t, k, r) => {
      const v = Reflect.get(t, k, r);
      return v && typeof v === 'object' && v.__v_isRef === true ? v.value : v;
    },
  });
}

/** Events declared by the component, plus whether the parent attached a listener for each. */
export function declaredEmits(instance: any): ComponentDetails['emits'] {
  return tryGet(
    () => {
      const options = instance.emitsOptions ?? instance.type?.emits;
      const names: string[] = Array.isArray(options) ? options.filter((n) => typeof n === 'string') : ownKeys(options);
      const vnodeProps = instance.vnode?.props ?? {};
      const camel = (s: string) => s.replace(/-(\w)/g, (_, c) => c.toUpperCase());
      const handlerKey = (s: string) => `on${s.charAt(0).toUpperCase()}${s.slice(1)}`;
      return names.map((name) => ({
        name,
        validated: !Array.isArray(options) && typeof options[name] === 'function',
        listened: [name, camel(name)].some((n) => typeof vnodeProps[handlerKey(n)] !== 'undefined'),
      }));
    },
    [],
  );
}

const SLOT_MODES = { 1: 'static', 2: 'dynamic', 3: 'forwarded' } as const;

/** Best-effort scoped-slot parameter names from the function source. Compiled slots are wrapped, so they yield `null`. */
function slotParams(fn: unknown): string[] | null {
  return tryGet(() => {
    if (typeof fn !== 'function' || (fn as any)._c || (fn as any)._n) return null;
    if (fn.length === 0) return [];
    const src = Function.prototype.toString.call(fn).slice(0, 400);
    const m = /^(?:async\s+)?(?:function\s*\w*\s*)?\(?\s*\{([^}]*)\}/.exec(src);
    if (!m) return null;
    return m[1]
      .split(',')
      .map((s) => s.split(/[:=]/)[0].trim())
      .filter((s) => /^[\w$]+$/.test(s))
      .slice(0, 20);
  }, null);
}

/** Slots the parent passed in. Slot functions are inspected but never invoked. */
export function declaredSlots(instance: any): ComponentDetails['slots'] {
  return tryGet(() => {
    const slots = instance.slots;
    if (!slots || typeof slots !== 'object') return [];
    const raw = instance.vnode?.children;
    const hasObjectSlots = (instance.vnode?.shapeFlag & ShapeFlags.SLOTS_CHILDREN) !== 0 && raw && typeof raw === 'object';
    const mode = hasObjectSlots ? ((SLOT_MODES as Record<number, 'static' | 'dynamic' | 'forwarded'>)[raw._] ?? null) : null;
    return Object.keys(slots)
      .filter((k) => k !== '_' && k !== '$stable' && !k.startsWith('__'))
      .map((name) => {
        // instance.slots wraps hand-written slots too, so judge "compiled" on the raw vnode children.
        const src = hasObjectSlots ? raw[name] : undefined;
        return { name, compiled: !!(src && (src._c || src._n)), mode, params: slotParams(src) };
      });
  }, []);
}

export function buildDetails(reg: Registry, instance: any, overrides: OverrideStore): ComponentDetails {
  const name = resolveName(instance);
  const parent = instance.parent && instance.parent.uid !== undefined ? instance.parent : null;
  const kids = childComponents(instance);
  const entry = parent ? childComponents(parent).find((c) => c.instance === instance) : undefined;
  const elements = rootNodes(instance);

  const propKeys = ownKeys(instance.props);
  const ov = overrides.forInstance(instance);
  const props = propKeys.map((key) => {
    const d = declaredProp(instance, key);
    const o = ov?.get(key);
    return {
      key,
      value: serializeNamed(key, tryGet(() => instance.props[key], undefined), COMPONENT_LIMITS),
      declared: d.declared,
      declaredTypes: d.types,
      required: d.required,
      override: o
        ? {
            original: serializeNamed(key, o.original, COMPONENT_LIMITS),
            edited: serializeNamed(key, o.edited, COMPONENT_LIMITS),
            status: o.status,
          }
        : null,
    };
  });

  const setupSrc = setupStateSource(instance);
  const setupKeys = ownKeys(setupSrc).filter((k) => !k.startsWith('__') && !k.startsWith('$'));
  const exposedSrc = exposedSource(instance);
  const notes: string[] = [];

  if (name.anonymous) notes.push('Component name was removed or minified; showing the runtime identifier instead.');

  const data = tryGet(() => instance.data, undefined);

  return {
    ref: reg.refFor(instance),
    uid: instance.uid,
    name: name.name,
    nameSource: name.source,
    anonymous: name.anonymous,
    file: name.file,
    appId: reg.appIdOf(instance),
    parent: parent ? { ref: reg.refFor(parent), name: resolveName(parent).name } : null,
    children: kids.map((k) => ({ ref: reg.refFor(k.instance), name: resolveName(k.instance).name })),
    status: {
      mounted: !!instance.isMounted && !instance.isUnmounted,
      unmounted: !!instance.isUnmounted,
      active: !instance.isDeactivated,
      visible: elements.some((e) => nodeVisible(e.node)),
      async: isAsyncComponent(instance),
      teleported: !!entry?.teleported,
      suspense: entry?.suspense ?? null,
      functional: isFunctional(instance),
    },
    elements: elements.slice(0, 20).map((e) => elementInfo(e.node, e.teleported)),
    props,
    emits: declaredEmits(instance),
    slots: declaredSlots(instance),
    attrs: readEntries(instance.attrs, ownKeys(instance.attrs)),
    setupState: readEntries(setupSrc, setupKeys),
    data: readEntries(data, ownKeys(data)),
    exposed: readEntries(exposedSrc, ownKeys(exposedSrc)),
    notes,
  };
}
