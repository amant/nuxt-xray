// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { HeapSnapshotLoader, type HeapGraph } from '../../../src/analysis/heap';
import { buildGraph, buildSnapshotText, e, loadText, n, withRoots } from './heapFixtures';

const TRICKY = ['plain', 'caf\u00e9', 'quote " inside', 'back\\slash', 'line\nbreak\ttab', 'emoji \u{1F600} pair', 'brackets ] , } { [', 'slash/ok', '\u0001ctrl'];

function fixture() {
  return withRoots(
    n('win', { name: 'Window / https://example.test', edges: [e('arr', 'property', 'list'), e('s0', 'property', 'caf\u00e9')] }),
    n('arr', { type: 'array', size: 32, edges: TRICKY.map((_, i) => e(`s${i}`, 'element', i)) }),
    ...TRICKY.map((s, i) => n(`s${i}`, { type: 'string', name: s, size: 16 + i })),
  );
}

function fixtureWithRootLink() {
  const nodes = fixture();
  nodes[1].edges = [e('win', 'element', 1)];
  return nodes;
}

function snapshotOf(graph: HeapGraph) {
  const names: string[] = [];
  for (let i = 0; i < graph.nodeCount; i++) {
    const edges: string[] = [];
    for (const ed of graph.edgesOf(i)) edges.push(`${graph.edgeTypeName(ed)}:${graph.edgeName(ed)}>${graph.edgeTarget(ed)}`);
    names.push(`${graph.nodeTypeName(i)}|${graph.nodeNameString(i)}|${graph.nodeId(i)}|${graph.selfSize(i)}|${graph.detachedness(i)}|${edges.join(',')}`);
  }
  return names;
}

describe('HeapSnapshotLoader', () => {
  const text = buildSnapshotText(fixtureWithRootLink(), { escapeUnicode: false });
  const reference = snapshotOf(loadText(text));

  it('decodes nodes, edges and tricky strings', () => {
    const g = loadText(text);
    expect(g.nodeCount).toBe(2 + 1 + 1 + TRICKY.length);
    const strings = reference.filter((r) => r.startsWith('string|')).map((r) => r.split('|')[1]);
    expect(strings).toEqual(TRICKY);
    expect(g.edgeName(g.firstEdgeIndex(2))).toBe('list');
    expect(g.edgeTypeName(g.firstEdgeIndex(3))).toBe('element');
    expect(g.edgeTarget(g.firstEdgeIndex(1))).toBe(2);
  });

  it.each([
    ['raw unicode', { escapeUnicode: false }],
    ['\\u escapes (incl. surrogate pair)', { escapeUnicode: true }],
    ['pretty-printed, ignored sections, extra node field', { pretty: true, traceNodeId: true, escapeUnicode: true }],
  ])('gives identical results at every possible chunk boundary: %s', (_label, options) => {
    const t = buildSnapshotText(fixtureWithRootLink(), options);
    const expected = snapshotOf(loadText(t));
    for (let cut = 0; cut <= t.length; cut++) {
      const loader = new HeapSnapshotLoader();
      loader.push(t.slice(0, cut));
      loader.push(t.slice(cut));
      expect(snapshotOf(loader.finish())).toEqual(expected);
    }
    // 1- and 3-character chunks exercise several boundaries per token
    expect(snapshotOf(loadText(t, 1))).toEqual(expected);
    expect(snapshotOf(loadText(t, 3))).toEqual(expected);
    expect(expected.filter((r) => r.startsWith('string|')).map((r) => r.split('|')[1])).toEqual(TRICKY);
  });

  it('reads field layouts from meta (detachedness / trace_node_id are optional)', () => {
    const nodes = withRoots(n('a', { detached: 2, type: 'native' }));
    nodes[1].edges = [e('a', 'element', 1)];
    const withDetach = buildGraph(nodes);
    expect(withDetach.detachedness(2)).toBe(2);
    const without = buildGraph(nodes, { detachedness: false });
    expect(without.detachedness(2)).toBeUndefined();
    const traced = buildGraph(nodes, { traceNodeId: true });
    expect(traced.detachedness(2)).toBe(2);
    expect(traced.nodeId(2)).toBe(5);
  });

  it('offers retainers and edge sources on demand', () => {
    const g = loadText(text);
    const retainers = g.retainers(4); // first string: held by `win.café` and `arr[0]`
    expect(retainers.map((r) => r.from).sort()).toEqual([2, 3]);
    expect(g.edgeSource(g.firstEdgeIndex(3))).toBe(3);
    expect(g.edgeSource(g.firstEdgeIndex(1))).toBe(1);
  });

  describe('malformed input', () => {
    it('rejects truncated input with a clear error at every cut point', () => {
      for (let cut = 0; cut < text.length - 1; cut++) {
        const loader = new HeapSnapshotLoader();
        loader.push(text.slice(0, cut));
        expect(() => loader.finish(), `cut at ${cut}`).toThrow(/Truncated or malformed heap snapshot|Malformed heap snapshot/);
      }
    });

    it.each([
      ['not an object', '[1,2,3]', /must be a JSON object/],
      ['nodes before the header', '{"nodes":[1,2]}', /before the "snapshot" header/],
      ['negative / decimal numbers', text.replace('"nodes":[', '"nodes":[-'), /unexpected character/],
      ['trailing garbage', `${text}x`, /after the end/],
      ['bad escape', text.replace('plain', 'pl\\qin'), /invalid escape/],
      ['bad unicode escape', text.replace('plain', 'pl\\u00zzin'), /invalid \\u escape/],
      ['edge count mismatch', text.replace(/"edge_count":\d+/, '"edge_count":3'), /announces|holds/],
      ['missing header fields', '{"snapshot":{"meta":{}},"nodes":[]}', /node_fields/],
    ])('throws on %s', (_label, bad, pattern) => {
      const loader = new HeapSnapshotLoader();
      expect(() => {
        loader.push(bad);
        loader.finish();
      }).toThrow(pattern);
    });

    it('rejects edges pointing outside the node table', () => {
      const nodes = withRoots(n('a'));
      const t = buildSnapshotText(nodes);
      const bad = t.replace('"edges":[1,1,6]', '"edges":[1,1,600]');
      expect(bad).not.toBe(t);
      expect(() => loadText(bad)).toThrow(/invalid node offset/);
    });

    it('refuses use after finish', () => {
      const loader = new HeapSnapshotLoader();
      loader.push(text);
      loader.finish();
      expect(() => loader.push('x')).toThrow(/after finish/);
    });
  });

  it('tolerates reordered top-level keys and whitespace, and skips unknown sections', () => {
    const base = JSON.parse(text);
    const reordered = JSON.stringify({ strings: base.strings }) && `{ "trace_tree" : [[1,[2]],"]"] ,\n "snapshot" : ${JSON.stringify(base.snapshot)} , "samples":[] , "edges" : [ ${base.edges.join(' , ')} ] , "nodes":[${base.nodes.join(',')}], "locations": null, "strings":${JSON.stringify(base.strings)}\n}\n`;
    expect(snapshotOf(loadText(reordered, 7))).toEqual(reference);
  });

  it('reports progress', () => {
    const loader = new HeapSnapshotLoader();
    expect(loader.progress).toBe(0);
    const mid = text.indexOf('"edges":[') + 12;
    loader.push(text.slice(0, mid));
    expect(loader.progress).toBeGreaterThan(0);
    expect(loader.progress).toBeLessThan(1);
    loader.push(text.slice(mid));
    expect(loader.progress).toBe(1);
  });
});
