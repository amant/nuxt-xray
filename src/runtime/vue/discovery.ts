import type { Registry } from './registry';
import { isInstance, isVNode } from './vnode';

export interface DiscoveredApp {
  appId: string;
  app: any;
  container: Element;
  version: string | null;
  rootInstance: any | null;
  via: string[];
}

const CANDIDATE_SELECTOR =
  '#__nuxt, #app, #root, #__layout, [data-v-app], [data-server-rendered], body > *, body > * > *';
const FULL_SCAN_LIMIT = 100000;

function read<T>(fn: () => T): T | undefined {
  try {
    return fn();
  } catch {
    return undefined;
  }
}

function inspectContainer(el: any, reg: Registry): DiscoveredApp | null {
  const vnode = read(() => el._vnode);
  const appFromEl = read(() => el.__vue_app__);
  const hasVNode = isVNode(vnode);
  if (!hasVNode && !appFromEl) return null;

  const via: string[] = [];
  if (appFromEl) via.push('__vue_app__');
  if (hasVNode) via.push('_vnode');

  const app =
    appFromEl ??
    read(() => vnode.appContext?.app) ??
    read(() => vnode.component?.appContext?.app) ??
    el; // last resort: key the app by its container
  if (typeof app !== 'object' && typeof app !== 'function') return null;

  const component = hasVNode ? read(() => vnode.component) : null;
  const rootInstance = isInstance(component) ? component : null;
  const version =
    read(() => (typeof app.version === 'string' ? app.version : null)) ??
    read(() => rootInstance?.appContext?.config?.version) ??
    null;

  return {
    appId: `a${reg.appNo(app)}`,
    app,
    container: el,
    version,
    rootInstance,
    via,
  };
}

/**
 * Find mounted Vue applications by looking for runtime references on DOM containers.
 * Never relies on the Vue DevTools hook or on `__vueParentComponent`.
 */
export function discoverApps(reg: Registry, deep = false): DiscoveredApp[] {
  const candidates = new Set<Element>();
  document.querySelectorAll(CANDIDATE_SELECTOR).forEach((e) => candidates.add(e));
  if (deep) {
    const all = document.querySelectorAll('*');
    for (let i = 0; i < all.length && i < FULL_SCAN_LIMIT; i++) candidates.add(all[i]);
  }
  const found = new Map<object, DiscoveredApp>();
  for (const el of candidates) {
    const info = inspectContainer(el, reg);
    if (!info) continue;
    const existing = found.get(info.app);
    if (existing) {
      for (const v of info.via) if (!existing.via.includes(v)) existing.via.push(v);
      continue;
    }
    found.set(info.app, info);
  }
  return [...found.values()];
}
