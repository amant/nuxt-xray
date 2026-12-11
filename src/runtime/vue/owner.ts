import type { DiscoveredApp } from './discovery';
import { forEachInstance, forEachOwnedNode } from './walk';

export interface OwnerResult {
  instance: any;
  via: 'vdom' | 'vueParentComponent';
}

const NODE_LIMIT = 300000;

/**
 * Map DOM nodes to the component whose render function produced them, using the live virtual DOM.
 * `__vueParentComponent` is only used as a fallback hint because production builds don't set it.
 */
export function buildOwnerMap(apps: DiscoveredApp[]): { map: WeakMap<Node, any>; truncated: boolean } {
  const map = new WeakMap<Node, any>();
  let nodes = 0;
  let truncated = false;
  for (const app of apps) {
    if (!app.rootInstance) continue;
    const r = forEachInstance(app.rootInstance, (inst) => {
      forEachOwnedNode(inst, (n) => {
        if (nodes++ < NODE_LIMIT) map.set(n, inst);
        else truncated = true;
      });
      if (truncated) return false;
    });
    truncated = truncated || r.truncated;
  }
  return { map, truncated };
}

export function findOwner(apps: DiscoveredApp[], start: Node): OwnerResult | null {
  return findOwnerIn(buildOwnerMap(apps).map, start);
}

/** Like {@link findOwner} but reuses an owner map, so many nodes can be resolved cheaply. */
export function findOwnerIn(map: WeakMap<Node, any>, start: Node): OwnerResult | null {
  let n: Node | null = start;
  while (n) {
    const hit = map.get(n);
    if (hit) return { instance: hit, via: 'vdom' };
    n = n.parentNode ?? (n as ShadowRoot).host ?? null;
  }
  n = start;
  while (n) {
    try {
      const hint = (n as any).__vueParentComponent;
      if (hint && typeof hint.uid === 'number') return { instance: hint, via: 'vueParentComponent' };
    } catch {
      /* ignore */
    }
    n = n.parentNode ?? (n as ShadowRoot).host ?? null;
  }
  return null;
}
