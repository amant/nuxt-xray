import { describe, expect, it } from 'vitest';
import { Series, computeStats } from '../../../src/panel/diag/series';
import { analyzeLeaks, DEFAULT_LEAK_CONFIG, type CycleObservation } from '../../../src/panel/diag/leakEngine';
import { measured } from '../../../src/shared/measure';

describe('Series', () => {
  it('keeps gaps as gaps, not zeros', () => {
    const s = new Series();
    s.push(0, 10);
    s.push(1000, null);
    s.push(2000, 30);
    const st = s.stats();
    expect(st).toMatchObject({ count: 3, gaps: 1, min: 10, max: 30, avg: 20, current: 30 });
  });

  it('classifies trends and decimates while keeping peaks', () => {
    expect(computeStats([0, 1, 2, 3, 4].map((i) => ({ t: i * 1000, v: 100 + i * 50 }))).trend).toBe('rising');
    expect(computeStats([0, 1, 2, 3, 4].map((i) => ({ t: i * 1000, v: 100 }))).trend).toBe('flat');
    const s = new Series(10);
    for (let i = 0; i < 11; i++) s.push(i * 1000, i === 3 ? 999 : 1);
    expect(s.length).toBeLessThanOrEqual(10);
    expect(Math.max(...s.all().map((p) => p.v ?? 0))).toBe(999);
  });

  it('reports no statistics for an empty or all-gap window', () => {
    const st = computeStats([{ t: 0, v: null }]);
    expect(st).toMatchObject({ current: null, min: null, avg: null, trend: null, gaps: 1 });
  });
});

const MB = 1024 * 1024;
function obs(index: number, over: Omit<Partial<CycleObservation>, 'heap'> & { heap?: number } = {}): CycleObservation {
  const { heap, ...rest } = over;
  return {
    index,
    t: index * 1000,
    heap: heap === undefined ? null : measured(heap, 'bytes', 'test'),
    gcApplied: true,
    attachedNodes: 1000,
    nodesInMemory: 1000,
    components: {},
    instrumentation: null,
    ...rest,
  };
}
const comp = (name: string, c: Partial<{ active: number; lingering: number; retainedAfterGc: number; effects: number }>) => ({
  name,
  active: 0,
  lingering: 0,
  retainedAfterGc: 0,
  effects: 0,
  domNodes: 0,
  ...c,
});

describe('analyzeLeaks', () => {
  it('is Unknown with fewer than two observations', () => {
    expect(analyzeLeaks([obs(0)]).overall).toBe('unknown');
  });

  it('never rates a single heap increase as High', () => {
    const r = analyzeLeaks([obs(0, { heap: 10 * MB }), obs(1, { heap: 14 * MB })]);
    expect(r.findings.every((f) => f.risk !== 'high')).toBe(true);
  });

  it('rates a healthy component Low / not flagged', () => {
    const r = analyzeLeaks([0, 1, 2, 3].map((i) => obs(i, { heap: 10 * MB + i * 1024, components: { Healthy: comp('Healthy', {}) } })));
    expect(r.findings).toHaveLength(0);
    expect(r.overall).toBe('low');
  });

  it('flags instances still retained after GC across three cycles as High with signals and reasons', () => {
    const r = analyzeLeaks(
      [0, 1, 2, 3].map((i) =>
        obs(i, { heap: 10 * MB + i * MB, components: { Leaky: comp('Leaky', { lingering: i, retainedAfterGc: i }) } }),
      ),
    );
    const f = r.findings.find((x) => x.subject === 'Leaky')!;
    expect(f.risk).toBe('high');
    expect(f.signals.map((s) => s.id)).toEqual(expect.arrayContaining(['B', 'D']));
    expect(f.confidence).toBe('high');
    expect(r.findings.find((x) => x.scope === 'page')?.signals.map((s) => s.id)).toContain('A');
  });

  it('caps at Medium before minCycles and when nothing is GC-verified', () => {
    const two = analyzeLeaks([0, 1, 2].map((i) => obs(i, { components: { X: comp('X', { lingering: i, retainedAfterGc: i }) } })));
    expect(two.findings.find((f) => f.subject === 'X')?.risk).toBe('medium');
    const noGc = analyzeLeaks([0, 1, 2, 3].map((i) => obs(i, { gcApplied: false, components: { X: comp('X', { lingering: i }) } })));
    const f = noGc.findings.find((x) => x.subject === 'X')!;
    expect(f.risk).toBe('medium');
    expect(f.signals.some((s) => s.strong)).toBe(false);
  });

  it('treats growth that levels off as a bounded cache (Low)', () => {
    const counts = [0, 3, 6, 6, 6];
    const r = analyzeLeaks(counts.map((n, i) => obs(i, { heap: 10 * MB + n * MB, components: { Cache: comp('Cache', { active: n }) } })));
    expect(r.findings.every((f) => f.risk === 'low')).toBe(true);
    expect(r.overall).toBe('low');
  });

  it('flags pile-up of live instances together with verified heap growth', () => {
    const r = analyzeLeaks([0, 1, 2, 3].map((i) => obs(i, { heap: 10 * MB + i * MB, components: { Pile: comp('Pile', { active: i * 5 }) } })));
    expect(r.findings.find((f) => f.subject === 'Pile')?.signals.map((s) => s.id)).toContain('F');
    expect(r.overall === 'medium' || r.overall === 'high').toBe(true);
  });

  it('uses heap snapshot evidence as a strong signal and honours configured thresholds', () => {
    const base = [0, 1, 2, 3].map((i) => obs(i, { components: { Held: comp('Held', { lingering: i }) } }));
    const snap = [{ comparison: 1, component: 'Held', retainedDelta: 2 * MB, instanceDelta: 3, unmountedRetained: 3, detachedNodesHeld: 40, pathSummary: 'window → listener → Held' }];
    const r = analyzeLeaks(base, DEFAULT_LEAK_CONFIG, snap);
    expect(r.findings[0].risk).toBe('high');
    expect(r.findings[0].signals.map((s) => s.id)).toEqual(expect.arrayContaining(['B', 'G', 'C']));
    const strict = analyzeLeaks(base, { ...DEFAULT_LEAK_CONFIG, highMinSignals: 5 }, snap);
    expect(strict.findings[0].risk).toBe('medium');
  });

  it('flags growing instrumented listeners at their registration site', () => {
    const key = 'listener|resize|Window|site.js:1';
    const r = analyzeLeaks(
      [0, 1, 2, 3].map((i) => obs(i, { instrumentation: { [key]: { label: 'resize on Window (site.js:1)', kind: 'listener', live: i, registered: i, removed: 0 } } })),
    );
    const f = r.findings.find((x) => x.scope === 'instrumentation')!;
    expect(f.risk).toBe('high');
  });
});
