import { asVNodes, isInstance, isVNode, suspenseBranches, vnodeChildren, vnodeKind } from './vnode';

export interface ChildEntry {
  instance: any;
  teleported: boolean;
  suspense?: 'pending' | 'resolved';
}

export interface RootNode {
  node: Node;
  teleported: boolean;
}

const MAX_VNODE_DEPTH = 400;

/**
 * Nearest component descendants of `instance` found by walking its sub tree.
 * Handles fragments, Teleport, Suspense (both branches) and nested elements.
 */
export function childComponents(instance: any): ChildEntry[] {
  const out: ChildEntry[] = [];
  for (const child of walkChildComponents(instance)) if (child) out.push(child);
  return out;
}

/** Yield between VNodes so callers can bound traversal work even in large DOM-only subtrees. */
export function* walkChildComponents(instance: any, maxDepth = MAX_VNODE_DEPTH): Generator<ChildEntry | null> {
  const seen = new WeakSet<object>();
  const stack: { nodes: any[]; index: number; depth: number; teleported: boolean; suspense: ChildEntry['suspense']; checkVNode?: boolean }[] = [
    { nodes: [instance?.subTree], index: 0, depth: 0, teleported: false, suspense: undefined },
  ];
  while (stack.length) {
    const frame = stack[stack.length - 1];
    if (frame.index >= frame.nodes.length) {
      stack.pop();
      continue;
    }
    const vnode = frame.nodes[frame.index++];
    const { teleported, suspense } = frame;
    const depth = frame.depth + 1;
    if (!vnode || typeof vnode !== 'object' || seen.has(vnode) || (frame.checkVNode && !isVNode(vnode))) {
      yield null;
      continue;
    }
    seen.add(vnode);
    const kind = vnodeKind(vnode);
    switch (kind) {
      case 'component':
        yield isInstance(vnode.component) ? { instance: vnode.component, teleported, ...(suspense ? { suspense } : {}) } : null;
        continue;
      case 'suspense': {
        const { active, pending } = suspenseBranches(vnode);
        if (depth <= maxDepth) {
          if (pending && pending !== active) stack.push({ nodes: [pending], index: 0, depth, teleported, suspense: 'pending' });
          stack.push({ nodes: [active], index: 0, depth, teleported, suspense: 'resolved' });
        }
        break;
      }
      case 'teleport':
      case 'element':
      case 'fragment':
        if (depth <= maxDepth) {
          stack.push({ nodes: vnodeChildren(vnode), index: 0, depth, teleported: teleported || kind === 'teleport', suspense, checkVNode: true });
        }
        break;
    }
    yield null;
  }
}

/** DOM nodes that make up the root of `instance` (multi-root aware). Follows nested components and Suspense. */
export function rootNodes(instance: any): RootNode[] {
  const out: RootNode[] = [];
  const seen = new WeakSet<object>();
  const visit = (vnode: any, teleported: boolean, depth: number) => {
    if (!vnode || typeof vnode !== 'object' || depth > MAX_VNODE_DEPTH || seen.has(vnode)) return;
    seen.add(vnode);
    switch (vnodeKind(vnode)) {
      case 'element':
      case 'static':
        if (vnode.el) out.push({ node: vnode.el, teleported });
        return;
      case 'text':
        if (vnode.el && typeof vnode.el.textContent === 'string' && vnode.el.textContent.trim()) {
          out.push({ node: vnode.el, teleported });
        }
        return;
      case 'fragment':
        for (const c of asVNodes(vnodeChildren(vnode))) visit(c, teleported, depth + 1);
        return;
      case 'component':
        if (isInstance(vnode.component)) visit(vnode.component.subTree, teleported, depth + 1);
        return;
      case 'teleport':
        for (const c of asVNodes(vnodeChildren(vnode))) visit(c, true, depth + 1);
        return;
      case 'suspense':
        visit(suspenseBranches(vnode).active, teleported, depth + 1);
        return;
      default:
        return;
    }
  };
  visit(instance?.subTree, false, 0);
  return out;
}

/** Visit every DOM node rendered directly by `instance` (not by nested components). */
export function forEachOwnedNode(instance: any, cb: (node: Node) => void): void {
  const seen = new WeakSet<object>();
  const visit = (vnode: any, depth: number) => {
    if (!vnode || typeof vnode !== 'object' || depth > MAX_VNODE_DEPTH || seen.has(vnode)) return;
    seen.add(vnode);
    switch (vnodeKind(vnode)) {
      case 'element':
        if (vnode.el) cb(vnode.el);
        for (const c of asVNodes(vnodeChildren(vnode))) visit(c, depth + 1);
        return;
      case 'text':
      case 'static':
        if (vnode.el) cb(vnode.el);
        return;
      case 'fragment':
      case 'teleport':
        for (const c of asVNodes(vnodeChildren(vnode))) visit(c, depth + 1);
        return;
      case 'suspense': {
        const { active, pending } = suspenseBranches(vnode);
        visit(active, depth + 1);
        if (pending && pending !== active) visit(pending, depth + 1);
        return;
      }
      default:
        return;
    }
  };
  visit(instance?.subTree, 0);
}

/** Depth-first iteration over a component subtree with cycle detection and a hard node cap. */
export function forEachInstance(
  root: any,
  cb: (instance: any, depth: number) => void | false,
  limit = 50000,
): { visited: number; truncated: boolean } {
  const seen = new WeakSet<object>();
  let visited = 0;
  let truncated = false;
  const visit = (inst: any, depth: number) => {
    if (truncated || !isInstance(inst) || seen.has(inst)) return;
    if (visited >= limit) {
      truncated = true;
      return;
    }
    seen.add(inst);
    visited++;
    if (cb(inst, depth) === false) return;
    for (const c of childComponents(inst)) visit(c.instance, depth + 1);
  };
  visit(root, 0);
  return { visited, truncated };
}
