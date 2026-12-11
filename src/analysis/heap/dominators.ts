import { HeapGraph, ROOT_NODE } from './graph';

export interface DominatorResult {
  /** Immediate dominator of every node (the root maps to itself); `-1` for nodes unreachable through strong edges. */
  idom: Int32Array;
  /** Retained size per node: its own size plus everything it dominates. `0` for unreachable nodes. */
  retained: Float64Array;
  /** Reachable nodes in reverse post-order: every node comes after its dominator (root first). */
  order: Uint32Array;
  reachableCount: number;
}

/**
 * Dominator tree and retained sizes over the nodes reachable from the root via essential edges
 * (everything except `weak` edges and `shortcut` edges that do not leave the root, like DevTools).
 *
 * Cooper–Harvey–Kennedy iteration on reverse post-order, driven by an "affected" worklist so that only nodes with a
 * changed predecessor are revisited. Entirely iterative (no recursion): safe for very deep graphs.
 */
export function computeDominators(graph: HeapGraph): DominatorResult {
  const n = graph.nodeCount;
  const { firstEdge, edgeType, edgeTo, nodeSelfSize } = graph;
  const weak = graph.et.weak;
  const shortcut = graph.et.shortcut;
  const root = ROOT_NODE;

  // 1. iterative DFS → post order
  const visited = new Uint8Array(n);
  const postNum = new Int32Array(n).fill(-1);
  const postOrder = new Uint32Array(n);
  const cursor = firstEdge.slice(0, n);
  const stack = new Uint32Array(n);
  let sp = 0;
  let reach = 0;
  visited[root] = 1;
  stack[sp++] = root;
  while (sp > 0) {
    const v = stack[sp - 1];
    let e = cursor[v];
    const end = firstEdge[v + 1];
    let descended = false;
    while (e < end) {
      const t = edgeType[e];
      if (t !== weak && (t !== shortcut || v === root)) {
        const to = edgeTo[e];
        if (!visited[to]) {
          visited[to] = 1;
          cursor[v] = e + 1;
          stack[sp++] = to;
          descended = true;
          break;
        }
      }
      e++;
    }
    if (!descended) {
      cursor[v] = e;
      postNum[v] = reach;
      postOrder[reach++] = v;
      sp--;
    }
  }
  const r = reach;

  // 2. predecessors (by post-order number) of every reachable node
  const predStart = new Uint32Array(r + 1);
  for (let p = 0; p < r; p++) {
    const v = postOrder[p];
    const end = firstEdge[v + 1];
    for (let e = firstEdge[v]; e < end; e++) {
      const t = edgeType[e];
      if (t === weak || (t === shortcut && v !== root)) continue;
      const q = postNum[edgeTo[e]];
      if (q !== p) predStart[q + 1]++;
    }
  }
  for (let p = 0; p < r; p++) predStart[p + 1] += predStart[p];
  const preds = new Uint32Array(predStart[r]);
  const fill = predStart.slice(0, r);
  for (let p = 0; p < r; p++) {
    const v = postOrder[p];
    const end = firstEdge[v + 1];
    for (let e = firstEdge[v]; e < end; e++) {
      const t = edgeType[e];
      if (t === weak || (t === shortcut && v !== root)) continue;
      const q = postNum[edgeTo[e]];
      if (q !== p) preds[fill[q]++] = p;
    }
  }

  // 3. dominators
  const rootPost = r - 1;
  const doms = new Int32Array(r).fill(-1);
  doms[rootPost] = rootPost;
  const affected = new Uint8Array(r);
  const markSuccessors = (p: number): void => {
    const v = postOrder[p];
    const end = firstEdge[v + 1];
    for (let e = firstEdge[v]; e < end; e++) {
      const t = edgeType[e];
      if (t === weak || (t === shortcut && v !== root)) continue;
      affected[postNum[edgeTo[e]]] = 1;
    }
  };
  markSuccessors(rootPost);
  let changed: boolean;
  do {
    changed = false;
    for (let p = rootPost - 1; p >= 0; p--) {
      if (!affected[p]) continue;
      affected[p] = 0;
      if (doms[p] === rootPost) continue; // cannot move any closer to the root
      let nd = -1;
      for (let k = predStart[p]; k < predStart[p + 1]; k++) {
        const q = preds[k];
        if (doms[q] === -1) continue;
        if (nd === -1) nd = q;
        else {
          let a = q;
          let b = nd;
          while (a !== b) {
            while (a < b) a = doms[a];
            while (b < a) b = doms[b];
          }
          nd = a;
        }
      }
      if (nd !== doms[p]) {
        doms[p] = nd;
        changed = true;
        markSuccessors(p);
      }
    }
  } while (changed);

  // 4. retained sizes: every dominator-tree descendant has a lower post-order number than its dominator
  const retainedPost = new Float64Array(r);
  for (let p = 0; p < r; p++) retainedPost[p] = nodeSelfSize[postOrder[p]];
  for (let p = 0; p < rootPost; p++) {
    if (doms[p] >= 0) retainedPost[doms[p]] += retainedPost[p];
  }

  const idom = new Int32Array(n).fill(-1);
  const retained = new Float64Array(n);
  const order = new Uint32Array(r);
  for (let p = 0; p < r; p++) {
    const v = postOrder[p];
    retained[v] = retainedPost[p];
    idom[v] = postOrder[doms[p]];
    order[r - 1 - p] = v;
  }
  return { idom, retained, order, reachableCount: r };
}
