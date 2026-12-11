/** Minimal knowledge of Vue 3 internals needed to walk the virtual DOM. Kept loose on purpose (`any`). */

export const ShapeFlags = {
  ELEMENT: 1,
  FUNCTIONAL_COMPONENT: 2,
  STATEFUL_COMPONENT: 4,
  TEXT_CHILDREN: 8,
  ARRAY_CHILDREN: 16,
  SLOTS_CHILDREN: 32,
  TELEPORT: 64,
  SUSPENSE: 128,
  COMPONENT_SHOULD_KEEP_ALIVE: 256,
  COMPONENT_KEPT_ALIVE: 512,
} as const;

export type VNodeKind = 'element' | 'text' | 'comment' | 'static' | 'fragment' | 'component' | 'teleport' | 'suspense' | 'unknown';

function symName(t: unknown): string | null {
  return typeof t === 'symbol' ? (t.description ?? '') : null;
}

export function isVNode(v: any): boolean {
  try {
    return !!v && v.__v_isVNode === true;
  } catch {
    return false;
  }
}

export function vnodeKind(vnode: any): VNodeKind {
  if (!vnode) return 'unknown';
  const type = vnode.type;
  const sf: number = vnode.shapeFlag | 0;
  if (sf & (ShapeFlags.STATEFUL_COMPONENT | ShapeFlags.FUNCTIONAL_COMPONENT)) return 'component';
  if (sf & ShapeFlags.TELEPORT) return 'teleport';
  if (sf & ShapeFlags.SUSPENSE) return 'suspense';
  if (sf & ShapeFlags.ELEMENT) return 'element';
  const s = symName(type);
  if (s !== null) {
    if (s === 'v-fgt' || s === 'Fragment') return 'fragment';
    if (s === 'v-txt' || s === 'Text') return 'text';
    if (s === 'v-cmt' || s === 'Comment') return 'comment';
    if (s === 'v-stc' || s === 'Static') return 'static';
  }
  if (typeof type === 'string') return 'element';
  return 'unknown';
}

export function vnodeChildren(vnode: any): any[] {
  const c = vnode?.children;
  return Array.isArray(c) ? c : [];
}

/** A child vnode of an array children list may be an unnormalised string in rare edge cases. */
export function asVNodes(list: any[]): any[] {
  return list.filter(isVNode);
}

export function suspenseBranches(vnode: any): { active: any; pending: any | null } {
  const s = vnode?.suspense;
  return { active: s?.activeBranch ?? vnode?.ssContent ?? null, pending: s?.pendingBranch ?? null };
}

export function isInstance(i: any): boolean {
  try {
    return !!i && typeof i.uid === 'number' && !!i.vnode && 'subTree' in i;
  } catch {
    return false;
  }
}
