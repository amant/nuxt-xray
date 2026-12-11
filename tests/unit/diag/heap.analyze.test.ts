// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  HeapSnapshotLoader,
  analyzeSnapshot,
  compareSnapshots,
  createHeapWorkerHandler,
  type HeapSnapshotAnalysis,
  type WorkerIn,
  type WorkerOut,
} from '../../../src/analysis/heap';
import { buildGraph, buildSnapshotText, e, n, oddballs, props, vueInstance, withRoots, type FxNode } from './heapFixtures';

const META = { id: 's1', label: 'test', takenAt: 1 };

function setIds(nodes: FxNode[], ids: Record<string, number>): FxNode[] {
  for (const node of nodes) if (node.key in ids) node.id = ids[node.key];
  return nodes;
}

const effectNode = (key: string) => n(key, { name: 'eS', size: 60, edges: props({ fn: 'null', deps: 'null', depsTail: 'null', scheduler: 'null', cleanup: 'null' }) });

/** A page with: retained unmounted component, healthy mounted component with a nested child, and several lookalikes. */
function vueFixture(): FxNode[] {
  return withRoots(
    n('win', {
      name: 'Window / https://example.test',
      edges: [
        e('keep', 'property', '__keep'),
        e('healthy', 'property', 'app'),
        e('lookalike1', 'property', 'l1'),
        e('lookalike2', 'property', 'l2'),
        e('stringBool', 'property', 'sb'),
        e('minified', 'property', 'm'),
        e('attachedDiv', 'property', 'attached'),
        e('div2', 'property', 'div2'),
      ],
    }),
    n('keep', { type: 'array', size: 16, edges: [e('leaked', 'element', 0)] }),
    ...oddballs(),
    ...vueInstance('leaked', {
      name: 'LeakyListener',
      unmounted: true,
      extraEdges: [e('eff1', 'property', 'effect'), e('div1', 'property', 'el'), e('notEff', 'property', 'x')],
    }),
    effectNode('eff1'),
    n('notEff', { size: 30, edges: props({ fn: 'null' }) }),
    n('div1', { type: 'native', name: '<div id="x">', size: 104, detached: 2 }),
    ...vueInstance('healthy', { nameProp: '__name', name: 'HealthyThing', mounted: true, extraEdges: [e('child', 'property', 'component'), e('eff2', 'property', 'effect2')] }),
    effectNode('eff2'),
    ...vueInstance('child', { name: 'ChildThing', file: 'src/components/Child.vue?vue&type=script', extraEdges: [e('eff3', 'property', 'effect2')] }),
    effectNode('eff3'),
    // lookalikes: missing `isUnmounted`; all core but only 3 secondary properties
    ...vueInstance('lookalike1', { name: 'NotVue', omit: ['isUnmounted'] }),
    ...vueInstance('lookalike2', { name: 'NotVue2', omit: ['uid', 'parent', 'root', 'next', 'effect', 'update', 'scope', 'render', 'proxy', 'exposed', 'provides', 'ctx', 'data', 'props', 'attrs', 'slots', 'refs', 'setupState', 'setupContext', 'propsOptions', 'emitsOptions', 'isDeactivated', 'asyncDep'] }),
    // `isUnmounted` pointing at the *string* "true" is not a boolean
    ...vueInstance('stringBool', { name: 'StringBool', extraEdges: [] }),
    // partial signature (medium) and anonymous, minified-looking definition
    ...vueInstance('minified', { omit: ['uid', 'parent', 'root', 'next', 'effect', 'update', 'scope', 'render', 'proxy', 'exposed', 'provides', 'ctx', 'data', 'props', 'attrs'], name: null }),
    n('attachedDiv', { type: 'native', name: '<div>', detached: 1 }),
    n('div2', { type: 'native', name: 'Detached <span>', detached: 0, size: 50 }),
  ).map((node) => {
    if (node.key === 'gc') return { ...node, edges: [e('win', 'element', 1)] };
    if (node.key === 'stringBool') {
      return { ...node, edges: node.edges!.map((ed) => (ed.name === 'isUnmounted' ? e('trueString', 'property', 'isUnmounted') : ed)) };
    }
    return node;
  });
}

function analyzed(nodes: FxNode[] = vueFixture(), extra: FxNode[] = [n('trueString', { type: 'string', name: 'true', size: 16 })]) {
  const g = buildGraph([...nodes, ...extra]);
  return analyzeSnapshot(g, META);
}

describe('analyzeSnapshot: Vue component instances', () => {
  const a = analyzed(
    vueFixture().map((node) => (node.key === 'win' ? { ...node, edges: [...node.edges!, e('trueString', 'property', 'ts')] } : node)),
  );
  const byName = (name: string) => a.vue.instances.find((i) => i.name === name)!;

  it('recognises instances by property signature and rejects lookalikes', () => {
    expect(a.vue.detected).toBe(true);
    expect(a.vue.instances.map((i) => i.name).sort()).toEqual(['Anonymous', 'ChildThing', 'HealthyThing', 'LeakyListener', 'StringBool'].sort());
    expect(a.vue.totalInstances).toBe(5);
    expect(a.vue.instanceIds).toHaveLength(5);
    expect(a.vue.method).toMatch(/property signature/);
  });

  it('reads unmounted / mounted flags from the true/false oddball nodes', () => {
    expect(byName('LeakyListener')).toMatchObject({ unmounted: true, mounted: true, deactivated: false });
    expect(byName('HealthyThing')).toMatchObject({ unmounted: false, mounted: true });
    // a *string* node named "true" is not a boolean
    expect(byName('StringBool').unmounted).toBeNull();
    expect(a.vue.unmountedRetained).toBe(1);
  });

  it('computes confidence, names and name sources', () => {
    expect(byName('LeakyListener').confidence).toBe('high');
    expect(byName('Anonymous')).toMatchObject({ confidence: 'medium', nameSource: 'anonymous' });
    expect(byName('HealthyThing').nameSource).toBe('name'); // from __name
    expect(byName('ChildThing').nameSource).toBe('name');
  });

  it('names components from __file when no name property exists', () => {
    const g = buildGraph([
      ...withRoots(n('win', { edges: [e('keep', 'property', 'k')] }), n('keep', { type: 'array', edges: [e('i', 'element', 0)] }), ...oddballs(), ...vueInstance('i', { name: null, file: 'C:\\app\\src\\Foo.vue?x' })),
    ].map((node) => (node.key === 'gc' ? { ...node, edges: [e('win', 'element', 1)] } : node)));
    const r = analyzeSnapshot(g, META).vue.instances[0];
    expect(r).toMatchObject({ name: 'Foo.vue', nameSource: 'file' });
  });

  it('keeps an instance whose component name comes from displayName', () => {
    const g = buildGraph(
      withRoots(n('win', { edges: [e('i', 'property', 'k')] }), ...oddballs(), ...vueInstance('i', { name: 'Shown', nameProp: 'displayName' })).map((node) =>
        node.key === 'gc' ? { ...node, edges: [e('win', 'element', 1)] } : node,
      ),
    );
    expect(analyzeSnapshot(g, META).vue.instances[0].name).toBe('Shown');
  });

  it('attributes memory without double counting nested instances', () => {
    const healthy = byName('HealthyThing');
    const child = byName('ChildThing');
    expect(child.selfFootprint).toBe(child.retainedSize);
    expect(healthy.retainedSize).toBeGreaterThan(child.retainedSize);
    expect(healthy.selfFootprint).toBe(healthy.retainedSize - child.retainedSize);
    expect(healthy.dominatedInstances).toBe(1);
    expect(child.dominatedInstances).toBe(0);
    const topLevel = a.vue.instances.filter((i) => ['HealthyThing', 'LeakyListener', 'StringBool', 'Anonymous'].includes(i.name));
    expect(a.vue.attributedSize).toBe(topLevel.reduce((sum, i) => sum + i.retainedSize, 0));
  });

  it('counts effect-like objects and detached DOM owned by an instance', () => {
    expect(byName('LeakyListener')).toMatchObject({ effects: 1, detachedDom: 1 });
    // the `fn`-only lookalike is not an effect; eff2/eff3 belong to healthy / child respectively
    expect(byName('HealthyThing').effects).toBe(1);
    expect(byName('ChildThing').effects).toBe(1);
    expect(a.vue.reactiveEffects).toBe(3);
  });

  it('computes a retaining path for retained unmounted instances', () => {
    const leaked = byName('LeakyListener');
    expect(leaked.path).not.toBeNull();
    expect(leaked.path!.summary).toContain('__keep');
    expect(leaked.path!.hints).toEqual(expect.arrayContaining(['array-or-collection']));
  });

  it('aggregates components', () => {
    const leaky = a.vue.components.find((c) => c.name === 'LeakyListener')!;
    expect(leaky).toMatchObject({ instances: 1, unmountedRetained: 1, active: 0, effects: 1, detachedDom: 1 });
    expect(leaky.instanceIds).toHaveLength(1);
    expect(leaky.unmountedIds).toEqual(leaky.instanceIds);
    expect(leaky.avgSelfFootprint).toBe(leaky.selfFootprint);
    expect(leaky.typeNodeIds).toHaveLength(1);
    const sorted = [...a.vue.components].sort((x, y) => y.selfFootprint - x.selfFootprint);
    expect(a.vue.components.map((c) => c.name)).toEqual(sorted.map((c) => c.name));
  });

  it('bounds the instance list and reports it', () => {
    const g = buildGraph([...vueFixture(), n('trueString', { type: 'string', name: 'true' })]);
    const small = analyzeSnapshot(g, META, { maxInstances: 2 });
    expect(small.vue.instances).toHaveLength(2);
    expect(small.vue.truncated).toBe(true);
    expect(small.vue.instances.some((i) => i.unmounted === true)).toBe(true);
    expect(small.vue.totalInstances).toBe(5);
    expect(small.vue.notes.join(' ')).toMatch(/truncated/);
  });

  it('warns when there is no Vue instance', () => {
    const r = analyzeSnapshot(buildGraph(withRoots(n('a'))), META);
    expect(r.vue.detected).toBe(false);
    expect(r.warnings.join(' ')).toMatch(/No Vue 3/);
  });

  it('ignores instances only reachable through weak references', () => {
    const nodes = withRoots(n('win', { edges: [e('i', 'weak', 'w')] }), ...oddballs(), ...vueInstance('i', { name: 'Ghost' })).map((node) =>
      node.key === 'gc' ? { ...node, edges: [e('win', 'element', 1)] } : node,
    );
    const r = analyzeSnapshot(buildGraph(nodes), META);
    expect(r.vue.totalInstances).toBe(0);
  });
});

describe('analyzeSnapshot: detached DOM and classes', () => {
  it('uses detachedness = 2 and the "Detached " name prefix, not attached nodes', () => {
    const a = analyzed();
    expect(a.detached.usedDetachednessField).toBe(true);
    expect(a.detached.count).toBe(2);
    expect(a.detached.totalSelfSize).toBe(104 + 50);
    expect(a.detached.ids.sort()).toEqual([...a.detached.ids].sort());
    expect(a.detached.ids).toHaveLength(2);
    expect(a.detached.top[0].name).toBe('<div id="x">');
    expect(a.detached.top[0].path).not.toBeNull();
    expect(a.detached.top[0].path!.hints).toContain('array-or-collection');
  });

  it('falls back to the name prefix and warns when the snapshot has no detachedness field', () => {
    const g = buildGraph([...vueFixture(), n('trueString', { type: 'string', name: 'true' })], { detachedness: false });
    const a = analyzeSnapshot(g, META);
    expect(a.detached.usedDetachednessField).toBe(false);
    expect(a.detached.count).toBe(1);
    expect(a.warnings.join(' ')).toMatch(/detachedness/);
  });

  it('aggregates classes without double counting nested objects of one class', () => {
    const nodes = withRoots(
      n('A', { name: 'Thing', size: 10, edges: [e('B', 'property', 'b')] }),
      n('B', { name: 'Thing', size: 10, edges: [e('C', 'property', 'c')] }),
      n('C', { name: 'Thing', size: 10 }),
      n('E1', { type: 'native', name: '<div id="a">', size: 5 }),
      n('E2', { type: 'native', name: '<div id="b">', size: 5 }),
      n('S1', { type: 'string', name: 'one', size: 7 }),
      n('S2', { type: 'string', name: 'two', size: 7 }),
    );
    nodes[1].edges = ['A', 'E1', 'E2', 'S1', 'S2'].map((k, i) => e(k, 'element', i));
    const a = analyzeSnapshot(buildGraph(nodes), META);
    const thing = a.classes.find((c) => c.name === 'Thing')!;
    expect(thing).toMatchObject({ count: 3, selfSize: 30, retainedSize: 30, kind: 'object' });
    expect(a.classes.find((c) => c.name === '<div>')).toMatchObject({ count: 2, selfSize: 10, kind: 'native' });
    expect(a.classes.find((c) => c.name === '(string)')).toMatchObject({ count: 2, selfSize: 14 });
    expect(a.totalSelfSize).toBe(30 + 10 + 14);
    expect(analyzeSnapshot(buildGraph(nodes), META, { maxClasses: 2 }).classes).toHaveLength(2);
  });

  it('reports progress phases', () => {
    const phases: string[] = [];
    analyzeSnapshot(buildGraph(vueFixture().concat(n('trueString', { type: 'string', name: 'true' }))), META, { onProgress: (p, f) => phases.push(`${p}:${f}`) });
    expect(phases[0]).toBe('dominators:0');
    expect(phases.at(-1)).toBe('done:1');
  });
});

describe('compareSnapshots', () => {
  const instanceNodes = (ids: Record<string, number>, unmounted: string[], detached: Record<string, number>) => {
    const keep = Object.keys(ids);
    const nodes: FxNode[] = withRoots(
      n('win', { edges: keep.map((k, i) => e(k, 'property', `k${i}`)).concat(Object.keys(detached).map((k) => e(k, 'property', k))) }),
      ...oddballs(),
    );
    nodes[1].edges = [e('win', 'element', 1)];
    keep.forEach((k, i) => nodes.push(...vueInstance(k, { name: 'Leaky', unmounted: unmounted.includes(k), typeKey: i === 0 ? undefined : `${keep[0]}:type` })));
    for (const d of Object.keys(detached)) nodes.push(n(d, { type: 'native', name: '<p>', detached: 2, size: 100 }));
    return setIds(nodes, { ...ids, ...detached });
  };

  const before = analyzeSnapshot(buildGraph(instanceNodes({ a1: 101, a2: 103 }, ['a2'], { d1: 501 })), { id: 'b', label: 'before', takenAt: 1 });
  const after = analyzeSnapshot(buildGraph(instanceNodes({ a1: 101, a2: 103, a3: 105, a4: 107 }, ['a2', 'a3'], { d1: 501, d2: 503 })), { id: 'a', label: 'after', takenAt: 2 });

  it('computes survivors and new retained unmounted instances by node id', () => {
    const cmp = compareSnapshots(before, after);
    const leaky = cmp.components.find((c) => c.name === 'Leaky')!;
    expect(leaky).toMatchObject({
      instancesBefore: 2,
      instancesAfter: 4,
      unmountedRetainedBefore: 1,
      unmountedRetainedAfter: 2,
      survivors: 2,
      newRetainedUnmounted: 1,
    });
    expect(leaky.examplePath).not.toBeNull();
    expect(leaky.selfFootprintAfter).toBeGreaterThan(leaky.selfFootprintBefore);
    expect(cmp.nodeCountDelta).toBe(after.nodeCount - before.nodeCount);
    expect(cmp.before.label).toBe('before');
    expect(cmp.after.id).toBe('a');
  });

  it('computes class and detached deltas', () => {
    const cmp = compareSnapshots(before, after);
    const objects = cmp.classes.find((c) => c.name === 'Object')!;
    expect(objects.countAfter).toBeGreaterThan(objects.countBefore);
    expect(cmp.classes.every((c) => c.countAfter !== c.countBefore || c.selfSizeAfter !== c.selfSizeBefore || c.retainedSizeAfter !== c.retainedSizeBefore)).toBe(true);
    expect(cmp.detached).toMatchObject({ before: 1, after: 2, persisting: 1, added: 1 });
    expect(cmp.detached.topNew.map((r) => r.nodeId)).toEqual([503]);
  });

  it('is JSON serialisable (worker transfer)', () => {
    expect(JSON.parse(JSON.stringify(compareSnapshots(before, after)))).toEqual(compareSnapshots(before, after));
    expect(JSON.parse(JSON.stringify(after))).toEqual(after);
  });
});

describe('worker handler', () => {
  function run(messages: WorkerIn[]): WorkerOut[] {
    const out: WorkerOut[] = [];
    const handle = createHeapWorkerHandler((m) => out.push(m));
    for (const m of messages) handle(m);
    return out;
  }
  const text = buildSnapshotText(vueFixture().concat(n('trueString', { type: 'string', name: 'true' })));
  const chunks = text.match(/[\s\S]{1,97}/g)!;

  it('streams chunks, analyses and returns only the summary', () => {
    const out = run([{ type: 'begin', id: 'x', label: 'L', takenAt: 5 }, ...chunks.map((data): WorkerIn => ({ type: 'chunk', data })), { type: 'end' }]);
    const analysis = out.find((m): m is Extract<WorkerOut, { type: 'analysis' }> => m.type === 'analysis')!.analysis;
    expect(analysis).toMatchObject({ id: 'x', label: 'L', takenAt: 5 });
    expect(analysis.vue.totalInstances).toBe(5);
    expect(out.filter((m) => m.type === 'progress').length).toBeGreaterThan(0);
    expect(out.some((m) => m.type === 'error')).toBe(false);
    expect(JSON.stringify(analysis).length).toBeLessThan(200_000);
  });

  it('answers compare requests', () => {
    const analysis = run([{ type: 'begin', id: 'x', label: 'L', takenAt: 5 }, { type: 'chunk', data: text }, { type: 'end' }]).find((m) => m.type === 'analysis') as { analysis: HeapSnapshotAnalysis };
    const out = run([{ type: 'compare', before: analysis.analysis, after: analysis.analysis }]);
    expect(out).toHaveLength(1);
    expect(out[0].type).toBe('comparison');
  });

  it('reports errors for malformed input, a missing begin, and truncated snapshots', () => {
    expect(run([{ type: 'end' }])).toEqual([{ type: 'error', message: expect.stringMatching(/without a "begin"/) }]);
    const bad = run([{ type: 'begin', id: 'x', label: 'L', takenAt: 0 }, { type: 'chunk', data: '[1]' }]);
    expect(bad.at(-1)).toMatchObject({ type: 'error', message: expect.stringMatching(/JSON object/) });
    const cut = run([{ type: 'begin', id: 'x', label: 'L', takenAt: 0 }, { type: 'chunk', data: text.slice(0, text.length - 40) }, { type: 'end' }]);
    expect(cut.at(-1)).toMatchObject({ type: 'error', message: expect.stringMatching(/Truncated/) });
  });

  it('ignores chunks after cancel and can restart', () => {
    const out = run([
      { type: 'begin', id: 'x', label: 'L', takenAt: 0 },
      { type: 'chunk', data: text.slice(0, 50) },
      { type: 'cancel' },
      { type: 'chunk', data: text.slice(50) },
      { type: 'begin', id: 'y', label: 'L2', takenAt: 0 },
      { type: 'chunk', data: text },
      { type: 'end' },
    ]);
    expect(out.filter((m) => m.type === 'error')).toHaveLength(0);
    expect((out.find((m) => m.type === 'analysis') as { analysis: HeapSnapshotAnalysis }).analysis.id).toBe('y');
  });

  it('does not register itself outside a worker (importing the module is side-effect free)', () => {
    expect((globalThis as { onmessage?: unknown }).onmessage).toBeUndefined();
  });
});

describe('scale', () => {
  it('parses and analyses a 150k-node synthetic graph quickly', () => {
    const count = 150_000;
    let seed = 7;
    const rand = (): number => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 2 ** 32;
    };
    const nodes: FxNode[] = [n('root', { type: 'synthetic', size: 0, edges: [e('n1', 'element', 0)] })];
    for (let i = 1; i < count; i++) {
      const out = [];
      if (i + 1 < count) out.push(e(`n${i + 1}`, 'property', 'next'));
      if (rand() < 0.5) out.push(e(`n${1 + Math.floor(rand() * (count - 1))}`, 'property', 'x'));
      nodes.push(n(`n${i}`, { name: i % 3 ? 'Object' : 'Foo', size: 16, edges: out }));
    }
    const text = buildSnapshotText(nodes);
    const t0 = performance.now();
    const loader = new HeapSnapshotLoader();
    for (let i = 0; i < text.length; i += 65536) loader.push(text.slice(i, i + 65536));
    const g = loader.finish();
    const a = analyzeSnapshot(g, META);
    expect(performance.now() - t0).toBeLessThan(5000);
    expect(a.nodeCount).toBe(count);
    expect(a.totalSelfSize).toBe(16 * (count - 1));
  }, 60_000);
});
