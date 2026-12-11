// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { computeDominators, type HeapGraph } from '../../../src/analysis/heap';
import { buildGraph, e, n, type FxEdge, type FxNode } from './heapFixtures';

/** Rooted graph where every node is `{ size: 10 }` unless stated; root has size 0. */
function graphOf(edges: Record<string, (string | FxEdge)[]>, sizes: Record<string, number> = {}): { g: HeapGraph; idx: (k: string) => number } {
  const keys = ['root', ...new Set([...Object.keys(edges), ...Object.values(edges).flat().map((x) => (typeof x === 'string' ? x : x.to))].filter((k) => k !== 'root'))];
  const nodes: FxNode[] = keys.map((k) =>
    n(k, {
      type: k === 'root' ? 'synthetic' : 'object',
      size: k === 'root' ? 0 : (sizes[k] ?? 10),
      edges: (edges[k] ?? []).map((t) => (typeof t === 'string' ? e(t, 'property', 'p') : t)),
    }),
  );
  return { g: buildGraph(nodes), idx: (k) => keys.indexOf(k) };
}

describe('computeDominators', () => {
  it('diamond: the join node is dominated by the fork, not by either branch', () => {
    const { g, idx } = graphOf({ root: ['A'], A: ['B', 'C'], B: ['D'], C: ['D'] });
    const d = computeDominators(g);
    expect(d.idom[idx('D')]).toBe(idx('A'));
    expect(d.idom[idx('B')]).toBe(idx('A'));
    expect(d.idom[idx('A')]).toBe(idx('root'));
    expect(d.idom[idx('root')]).toBe(idx('root'));
    expect(d.retained[idx('D')]).toBe(10);
    expect(d.retained[idx('B')]).toBe(10);
    expect(d.retained[idx('A')]).toBe(40);
    expect(d.retained[idx('root')]).toBe(40);
  });

  it('cycle: members form a chain from the entry point', () => {
    const { g, idx } = graphOf({ root: ['A'], A: ['B'], B: ['C'], C: ['A'] }, { A: 1, B: 2, C: 4 });
    const d = computeDominators(g);
    expect(d.idom[idx('B')]).toBe(idx('A'));
    expect(d.idom[idx('C')]).toBe(idx('B'));
    expect(d.retained[idx('A')]).toBe(7);
    expect(d.retained[idx('B')]).toBe(6);
    expect(d.retained[idx('C')]).toBe(4);
  });

  it('shared child: dominated by the root, so neither parent retains it (nor its subtree)', () => {
    const { g, idx } = graphOf({ root: ['A', 'B'], A: ['S'], B: ['S'], S: ['T'] });
    const d = computeDominators(g);
    expect(d.idom[idx('S')]).toBe(idx('root'));
    expect(d.idom[idx('T')]).toBe(idx('S'));
    expect(d.retained[idx('A')]).toBe(10);
    expect(d.retained[idx('B')]).toBe(10);
    expect(d.retained[idx('S')]).toBe(20);
  });

  it('a single owner retains the whole private subtree', () => {
    const { g, idx } = graphOf({ root: ['A'], A: ['B', 'C'], B: ['D'] }, { D: 5 });
    const d = computeDominators(g);
    expect(d.retained[idx('B')]).toBe(15);
    expect(d.retained[idx('A')]).toBe(35);
  });

  it('ignores weak edges and non-root shortcut edges; unreachable nodes get retained 0', () => {
    const { g, idx } = graphOf({
      root: ['A', e('R', 'shortcut', 'user-root')],
      A: [e('W', 'weak', 'ref'), e('X', 'shortcut', 's')],
      W: ['Y'],
      R: ['Z'],
    });
    const d = computeDominators(g);
    for (const k of ['W', 'X', 'Y']) {
      expect(d.idom[idx(k)]).toBe(-1);
      expect(d.retained[idx(k)]).toBe(0);
    }
    expect(d.idom[idx('R')]).toBe(idx('root')); // shortcuts leaving the root are essential
    expect(d.idom[idx('Z')]).toBe(idx('R'));
    expect(d.reachableCount).toBe(4);
    expect(d.order[0]).toBe(idx('root'));
  });

  it('weak edge to an otherwise reachable node does not change its dominator', () => {
    const { g, idx } = graphOf({ root: ['A', 'B'], A: ['T'], B: [e('T', 'weak', 'w')] });
    const d = computeDominators(g);
    expect(d.idom[idx('T')]).toBe(idx('A'));
    expect(d.retained[idx('A')]).toBe(20);
  });

  it('reverse post-order lists every dominator before the nodes it dominates', () => {
    const { g } = graphOf({ root: ['A', 'B'], A: ['C', 'D'], B: ['D'], C: ['E'], D: ['E', 'A'] });
    const d = computeDominators(g);
    const position = new Map<number, number>();
    d.order.forEach((node, i) => position.set(node, i));
    for (const node of d.order) if (node !== 0) expect(position.get(d.idom[node])!).toBeLessThan(position.get(node)!);
  });

  it('matches a brute-force dominator computation on random graphs', () => {
    let seed = 12345;
    const rand = (): number => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 2 ** 32;
    };
    for (let trial = 0; trial < 150; trial++) {
      const count = 2 + Math.floor(rand() * 30);
      const types = ['property', 'property', 'property', 'weak', 'shortcut'];
      const nodes: FxNode[] = [];
      for (let i = 0; i < count; i++) {
        const out: FxEdge[] = [];
        const fan = Math.floor(rand() * 4);
        for (let k = 0; k < fan; k++) out.push(e(`n${Math.floor(rand() * count)}`, types[Math.floor(rand() * types.length)], `e${k}`));
        nodes.push(n(i === 0 ? 'n0' : `n${i}`, { type: i === 0 ? 'synthetic' : 'object', size: 1 + Math.floor(rand() * 9), edges: out }));
      }
      const g = buildGraph(nodes);
      const d = computeDominators(g);

      const essential = (from: number, edge: number): boolean => {
        const t = g.edgeTypeName(edge);
        return t !== 'weak' && (t !== 'shortcut' || from === 0);
      };
      const reach = (without: number): Set<number> => {
        const seen = new Set<number>();
        if (without === 0) return seen;
        const stack = [0];
        seen.add(0);
        while (stack.length) {
          const v = stack.pop()!;
          for (const edge of g.edgesOf(v)) {
            const t = g.edgeTarget(edge);
            if (t !== without && essential(v, edge) && !seen.has(t)) {
              seen.add(t);
              stack.push(t);
            }
          }
        }
        return seen;
      };
      const all = reach(-1);
      const dominates = new Map<number, Set<number>>(); // d → nodes it dominates (itself included)
      for (const dd of all) {
        const without = reach(dd);
        dominates.set(dd, new Set([...all].filter((v) => v === dd || !without.has(v))));
      }
      for (let v = 0; v < g.nodeCount; v++) {
        if (!all.has(v)) {
          expect(d.idom[v]).toBe(-1);
          expect(d.retained[v]).toBe(0);
          continue;
        }
        let expectedRetained = 0;
        for (const u of dominates.get(v)!) expectedRetained += g.selfSize(u);
        expect(d.retained[v], `trial ${trial} retained(${v})`).toBe(expectedRetained);
        if (v === 0) continue;
        // idom = the strict dominator that is itself dominated by all other strict dominators (smallest dominated set)
        const strict = [...all].filter((x) => x !== v && dominates.get(x)!.has(v));
        const expectedIdom = strict.reduce((best, x) => (dominates.get(x)!.size < dominates.get(best)!.size ? x : best));
        expect(d.idom[v], `trial ${trial} idom(${v})`).toBe(expectedIdom);
      }
    }
  });

  it('handles very deep chains without recursion', () => {
    const nodes: FxNode[] = [];
    const depth = 30000;
    for (let i = 0; i < depth; i++) nodes.push(n(`c${i}`, { type: i === 0 ? 'synthetic' : 'object', size: 1, edges: i + 1 < depth ? [e(`c${i + 1}`)] : [] }));
    const d = computeDominators(buildGraph(nodes));
    expect(d.retained[1]).toBe(depth - 1);
    expect(d.retained[0]).toBe(depth);
  });
});
