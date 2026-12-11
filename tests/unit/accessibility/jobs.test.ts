import { afterEach, describe, expect, it, vi } from 'vitest';
import { ScanJobs, type AxeLike } from '../../../src/accessibility/jobs';
import { normalizeResults, sanitizeSnippet, type AxeRuleLike } from '../../../src/accessibility/normalize';
import { TargetRegistry } from '../../../src/accessibility/targets';
import { DEFAULT_SCAN_OPTIONS } from '../../../src/shared/accessibility-protocol';

const emptyResults = { violations: [], incomplete: [], passes: [], inapplicable: [] };

function fakeAxe() {
  let resolve!: (v: unknown) => void;
  const axe: AxeLike = {
    version: '0.0.0',
    getRules: () => [],
    run: vi.fn(() => new Promise((r) => (resolve = r))),
  };
  return { axe, settle: () => resolve(emptyResults) };
}

describe('scan job watchdog', () => {
  afterEach(() => vi.useRealTimers());

  it('times out, keeps the engine locked until it settles, then discards late results', async () => {
    vi.useFakeTimers();
    const { axe, settle } = fakeAxe();
    const jobs = new ScanJobs({ axe, targets: new TargetRegistry('g'), timeoutMs: 1000 });
    const id = jobs.start(DEFAULT_SCAN_OPTIONS, document.documentElement, { kind: 'page' });
    await vi.advanceTimersByTimeAsync(1);
    expect(jobs.status(id).stage).toBe('running');
    await vi.advanceTimersByTimeAsync(1000);
    expect(jobs.status(id)).toMatchObject({ stage: 'timed-out', error: { code: 'TIMEOUT' } });
    expect(() => jobs.start(DEFAULT_SCAN_OPTIONS, document.documentElement, { kind: 'page' })).toThrow(/not finished/);

    settle();
    await vi.advanceTimersByTimeAsync(1);
    expect(jobs.status(id).stage).toBe('timed-out');
    expect(() => jobs.results(id, 'violation', 0, 10)).toThrow(/no results/);
    expect(() => jobs.start(DEFAULT_SCAN_OPTIONS, document.documentElement, { kind: 'page' })).not.toThrow();
  });
});

describe('result normalisation', () => {
  const node = (i: number) => ({ html: `<input value="pw${i}">`, target: [`#n${i}`], any: [], all: [], none: [] });
  const rule = (id: string, n: number): AxeRuleLike => ({
    id,
    impact: 'serious',
    tags: ['wcag2a'],
    description: '',
    help: '',
    helpUrl: '',
    nodes: Array.from({ length: n }, (_, i) => node(i)),
  });

  it('caps retained details by priority while keeping exact counts', () => {
    const rules = normalizeResults(
      { violations: [rule('v', 5)], incomplete: [rule('i', 5)], passes: [rule('p', 5)], inapplicable: [rule('n', 0)] },
      { presetTags: ['wcag2a'], refFor: () => null, nodesPerRule: 4, nodesPerScan: 6 },
    );
    expect(rules.map((r) => [r.id, r.outcome, r.nodeCount, r.nodes.length, r.nodesTruncated])).toEqual([
      ['v', 'violation', 5, 4, true],
      ['i', 'incomplete', 5, 2, true],
      ['p', 'pass', 5, 0, true],
      ['n', 'inapplicable', 0, 0, false],
    ]);
  });

  it('removes form values from previews and bounds them', () => {
    expect(sanitizeSnippet(`<input type="password" value='hunter2' data-x="1">`)).toBe(`<input type="password" value="…" data-x="1">`);
    expect(sanitizeSnippet('x'.repeat(1000))).toHaveLength(300);
  });

  it('extracts contrast data without inventing unknown colours', () => {
    const [r] = normalizeResults(
      {
        violations: [],
        incomplete: [
          {
            ...rule('color-contrast', 0),
            nodes: [{ html: '<p>', target: ['p'], any: [{ id: 'color-contrast', data: { fgColor: '#777', contrastRatio: 0, messageKey: 'bgImage' } }] }],
          },
        ],
        passes: [],
        inapplicable: [],
      },
      { presetTags: ['wcag2a'], refFor: () => null },
    );
    expect(r.nodes[0].contrast).toEqual({
      foreground: '#777',
      background: null,
      ratio: null,
      expectedRatio: null,
      fontSize: null,
      fontWeight: null,
      reason: 'bgImage',
    });
  });
});
