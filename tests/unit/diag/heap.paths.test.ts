// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { buildRetainerTree, shortestRetainingPath, type RetentionHint } from '../../../src/analysis/heap';
import { buildGraph, e, n, withRoots, type FxEdge, type FxNode } from './heapFixtures';

function listenerLeakGraph() {
  const nodes = withRoots(
    n('handles', { type: 'synthetic', name: '(Global handles)', edges: [e('win', 'internal', 'global_object')] }),
    n('win', { name: 'Window [JSGlobalObject] / https://example.test', edges: [e('slow1', 'property', 'a'), e('listeners', 'property', 'listeners')] }),
    // a longer decoy path to the same target
    n('slow1', { edges: [e('slow2', 'property', 'b')] }),
    n('slow2', { edges: [e('slow3', 'property', 'c')] }),
    n('slow3', { edges: [e('slow4', 'property', 'd')] }),
    n('slow4', { edges: [e('slow5', 'property', 'e')] }),
    n('slow5', { edges: [e('target', 'property', 'deep')] }),
    n('listeners', { type: 'array', edges: [e('reg', 'element', 0)] }),
    n('reg', { type: 'native', name: 'blink::RegisteredEventListener', edges: [e('handler', 'property', 'callback')] }),
    n('handler', { type: 'closure', name: 'onResize', edges: [e('sys', 'internal', 'shared'), e('ctx', 'internal', 'context')] }),
    n('sys', { type: 'hidden', name: 'system / SharedFunctionInfo', edges: [] }),
    n('ctx', { name: 'system / Context / scope @1', edges: [e('target', 'context', 'inst')] }),
    n('target', { name: 'Object', edges: [] }),
  );
  nodes[1].edges = [e('handles', 'element', 10)];
  return buildGraph(nodes);
}

describe('retaining paths', () => {
  it('finds the shortest strong path and keeps steps faithful', () => {
    const g = listenerLeakGraph();
    const path = shortestRetainingPath(g, g.nodeCount - 1)!;
    expect(path.steps.map((s) => s.edge)).toEqual(['1', '10', 'global_object', 'listeners', '0', 'callback', 'context', 'inst']);
    expect(path.steps.map((s) => s.edgeType)).toEqual(['element', 'element', 'internal', 'property', 'element', 'property', 'internal', 'context']);
    expect(path.steps[0].node).toBe('(GC roots)');
    expect(path.steps[1].node).toBe('(Global handles)');
    expect(path.steps.at(-1)).toMatchObject({ node: 'Object', nodeType: 'object' });
    expect(path.hints).toEqual(expect.arrayContaining(['event-listener', 'closure', 'global', 'array-or-collection']));
    expect(path.summary).toContain('(Global handles)');
    expect(path.summary).toContain('Window');
    expect(path.summary).toContain('listeners');
    expect(path.summary.endsWith('(Object)')).toBe(true);
  });

  it('returns null for nodes that are only weakly reachable or unreachable', () => {
    const nodes = withRoots(n('a', { edges: [e('w', 'weak', 'x')] }), n('w'), n('lost'));
    nodes[1].edges = [e('a', 'element', 1)];
    const g = buildGraph(nodes);
    const tree = buildRetainerTree(g);
    expect(shortestRetainingPath(g, 3, tree)).toBeNull();
    expect(shortestRetainingPath(g, 4, tree)).toBeNull();
    expect(shortestRetainingPath(g, 2, tree)).not.toBeNull();
  });

  it('caps long paths (head + tail) and flags truncation', () => {
    const nodes: FxNode[] = withRoots();
    nodes[1].edges = [e('p0', 'element', 1)];
    const length = 120;
    for (let i = 0; i < length; i++) nodes.push(n(`p${i}`, { edges: i + 1 < length ? [e(`p${i + 1}`, 'property', `f${i}`)] : [] }));
    const g = buildGraph(nodes);
    const path = shortestRetainingPath(g, g.nodeCount - 1, undefined, { maxSteps: 40 })!;
    expect(path.steps).toHaveLength(40);
    expect(path.truncated).toBe(true);
    expect(path.steps.at(-1)!.edge).toBe(`f${length - 2}`);
    expect(path.summary).toContain('…');
  });

  it('collapses internal / system noise in the summary but not in steps', () => {
    const nodes = withRoots(
      n('a', { name: 'Holder', edges: [e('h1', 'internal', 'map')] }),
      n('h1', { type: 'hidden', name: 'system / Foo', edges: [e('h2', 'hidden', 3)] }),
      n('h2', { type: 'hidden', name: 'system / Bar', edges: [e('t', 'property', 'real')] }),
      n('t', { name: 'Thing' }),
    );
    nodes[1].edges = [e('a', 'element', 1)];
    const g = buildGraph(nodes);
    const path = shortestRetainingPath(g, 5)!;
    expect(path.steps).toHaveLength(5);
    expect(path.summary).toBe('(GC roots) → [1] (Holder) → … → real (Thing)');
    expect(path.truncated).toBe(true);
  });

  const hintCases: [RetentionHint, FxNode, string?][] = [
    ['event-listener', n('mid', { type: 'native', name: 'EventListener' })],
    ['event-listener', n('mid'), 'addEventListener'],
    ['timer', n('mid', { type: 'native', name: 'Timeout' })],
    ['timer', n('mid', { name: 'TimerHandler' })],
    ['closure', n('mid', { type: 'closure', name: 'fn' })],
    ['global', n('mid', { name: 'Window / https://x' })],
    ['observer', n('mid', { type: 'native', name: 'blink::ResizeObserver' })],
    ['websocket', n('mid', { type: 'native', name: 'WebSocket' })],
    ['detached-dom', n('mid', { type: 'native', name: '<div>', detached: 2 })],
    ['detached-dom', n('mid', { type: 'native', name: 'Detached HTMLDivElement' })],
    ['vue-effect', n('mid', { name: 'ReactiveEffect' })],
    ['vue-effect', n('mid'), 'deps'],
    ['module-scope', n('mid', { name: 'system / ScriptContext' })],
    ['array-or-collection', n('mid', { type: 'array', name: 'Array' })],
    ['array-or-collection', n('mid', { name: 'Map' })],
  ];
  it.each(hintCases)('derives hint %#: %s', (hint, mid, edgeName) => {
    const extra: FxEdge = e('target', 'property', edgeName ?? 'x');
    const nodes = withRoots(n('mid2'), { ...mid, edges: [extra] }, n('target', { name: 'Object' }));
    nodes[1].edges = [e(mid.key, 'element', 1)];
    const g = buildGraph(nodes);
    const path = shortestRetainingPath(g, g.nodeCount - 1)!;
    expect(path.hints).toContain(hint);
  });

  it('does not report hints for plain paths or because of the target itself', () => {
    const nodes = withRoots(n('a', { name: 'Holder', edges: [e('t', 'property', 'value')] }), n('t', { type: 'closure', name: 'EventListener' }));
    nodes[1].edges = [e('a', 'element', 1)];
    const g = buildGraph(nodes);
    expect(shortestRetainingPath(g, 3)!.hints).toEqual([]);
  });
});
