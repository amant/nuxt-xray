import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMemoryRepository } from '../../../src/panel/accessibility/repository';
import { createA11yStore } from '../../../src/panel/accessibility/store';
import type { A11yJobStage, A11yRuleResult, RuleOutcome } from '../../../src/shared/accessibility-protocol';
import { meta, node, rule } from './fixtures';

type Calls = Array<[string, unknown]>;

function fakeBridge(opts: { rules?: A11yRuleResult[]; stages?: A11yJobStage[]; generation?: () => string; failResults?: boolean } = {}) {
  const calls: Calls = [];
  const rules = opts.rules ?? [];
  let n = 0;
  let stages = [...(opts.stages ?? ['running', 'completed'])];
  let scanId = '';
  const ok = <T>(data: T) => Promise.resolve({ ok: true as const, data });
  const send = vi.fn((cmd: string, payload: any): Promise<any> => {
    calls.push([cmd, payload]);
    switch (cmd) {
      case 'A11Y_SCAN_START':
        scanId = `scan${++n}`;
        stages = [...(opts.stages ?? ['running', 'completed'])];
        return ok({ scanId });
      case 'A11Y_SCAN_STATUS': {
        const stage = stages.length > 1 ? stages.shift()! : stages[0];
        return ok({ scanId: payload.scanId, stage, startedAt: 0, updatedAt: 0, error: stage === 'failed' ? { code: 'X', message: 'boom' } : null, meta: stage === 'completed' ? meta({ scanId: payload.scanId, url: 'https://shop.example/' }) : null, summary: null });
      }
      case 'A11Y_SCAN_RESULTS': {
        if (opts.failResults && payload.outcome === 'pass') return Promise.resolve({ ok: false, error: { code: 'NOT_FOUND', message: 'gone' } });
        const all = rules.filter((r) => r.outcome === (payload.outcome as RuleOutcome));
        // Page size 1 to exercise paging.
        return ok({ scanId: payload.scanId, outcome: payload.outcome, offset: payload.offset, total: all.length, rules: all.slice(payload.offset, payload.offset + 1) });
      }
      case 'A11Y_HIGHLIGHT':
        return ok({ shown: payload.targets?.length ?? 3, capped: false, missing: 0 });
      case 'A11Y_COMPONENT_OF':
        return ok(payload.target === 't:#a' ? { ref: 'c1', name: 'ProductCard' } : null);
      case 'A11Y_SELECTED_ELEMENT':
        return ok({ target: 't:#sel', locator: ['#sel'], description: 'div#sel' });
      case 'A11Y_FOCUS_START':
        return ok({ active: true, startedAt: 1, records: [], dropped: 0 });
      case 'A11Y_FOCUS_STOP':
        return ok({ active: false, startedAt: 1, records: [], dropped: 0 });
      case 'A11Y_INVENTORY':
        return ok({ kind: payload.kind, scope: { kind: 'page' }, items: [], total: 0, truncated: false, createdAt: 1 });
      default:
        return ok({});
    }
  });
  const ensureAccessibility = vi.fn(async () => ({
    ok: true as const,
    data: { engineLoaded: true, engineVersion: '4.14.1', pageAxePresent: false, activeScanId: null, isTopFrame: true, generation: opts.generation?.() ?? 'g1' },
  }));
  return { bridge: { send, ensureAccessibility } as any, calls };
}

function setup(opts: Parameters<typeof fakeBridge>[0] & { url?: () => string } = {}) {
  const fb = fakeBridge(opts);
  const copied: string[] = [];
  const opened: string[] = [];
  let t = 1_000_000;
  const a = createA11yStore({
    bridge: fb.bridge,
    copy: async (s) => void copied.push(s),
    download: vi.fn(),
    getUrl: async () => opts.url?.() ?? 'https://shop.example/',
    openComponent: (ref) => void opened.push(ref),
    now: () => t,
    pollMs: 0,
    repository: createMemoryRepository(),
    toolVersion: 'test',
  });
  a.setEnabled(true);
  return { a, ...fb, copied, opened, advance: (ms: number) => (t += ms) };
}

const RULES = [
  rule('image-alt', 'violation', [node('#a', { impact: 'critical' }), node('#b', { impact: 'critical' })], { impact: 'critical' }),
  rule('label', 'violation', [node('#c')], { impact: 'serious' }),
  rule('region', 'violation', [node('#d', { impact: 'moderate' })], { impact: 'moderate', category: 'best-practice' }),
  rule('color-contrast', 'incomplete', [node('#e', { contrast: { foreground: null, background: null, ratio: null, expectedRatio: 4.5, fontSize: null, fontWeight: null, reason: 'bgImage' } })]),
  rule('document-title', 'pass', [node('html')]),
  rule('html-has-lang', 'pass', [node('html')]),
  rule('video-caption', 'inapplicable'),
];

let stores: Array<{ dispose(): void }> = [];
afterEach(() => {
  stores.forEach((s) => s.dispose());
  stores = [];
});

describe('accessibility panel store', () => {
  it('does nothing while disabled', async () => {
    const { a, calls } = setup();
    stores.push(a);
    a.setEnabled(false);
    await a.scan('page');
    expect(calls).toEqual([]);
  });

  it('scans, pages every outcome and computes summary and score', async () => {
    const { a, calls } = setup({ rules: RULES });
    stores.push(a);
    await a.scan('page');
    expect(a.completed.value).toBe(true);
    expect(a.results.value).toHaveLength(RULES.length);
    expect(calls.filter(([c]) => c === 'A11Y_SCAN_RESULTS').length).toBeGreaterThan(4);
    expect(a.summary.value?.nodes.violation).toBe(4);
    // WCAG: 2 passing, 2 failing → 50; best-practice excluded; needs-review not counted.
    expect(a.score.value).toMatchObject({ value: 50, passing: 2, failing: 2, unresolved: 1, excluded: 1 });
    expect(a.filteredRules.value.map((r) => r.id)).toEqual(['image-alt', 'label', 'region']);
    a.showIssues({ outcome: 'violation', impact: 'serious' });
    expect(a.state.view).toBe('issues');
    expect(a.filteredRules.value.map((r) => r.id)).toEqual(['label']);
    a.state.filters.impact = 'all';
    a.state.filters.category = 'wcag';
    a.state.filters.search = 'IMAGE';
    expect(a.filteredRules.value.map((r) => r.id)).toEqual(['image-alt']);
  });

  it('marks the score unavailable when results are incomplete', async () => {
    const { a } = setup({ rules: RULES, failResults: true });
    stores.push(a);
    await a.scan('page');
    expect(a.score.value?.value).toBeNull();
    expect(a.score.value?.unavailableReason).toBe('incomplete-evaluation');
    expect(a.state.error).toMatch(/Could not load all results/);
  });

  it('reports failed scans', async () => {
    const { a } = setup({ stages: ['running', 'failed'] });
    stores.push(a);
    await a.scan('selected');
    expect(a.completed.value).toBe(false);
    expect(a.state.error).toBe('boom');
    expect(a.score.value).toBeNull();
  });

  it('releases the previous scan when rescanning', async () => {
    const { a, calls } = setup({ rules: RULES });
    stores.push(a);
    await a.scan('page');
    await a.rescan();
    expect(calls).toContainEqual(['A11Y_SCAN_RELEASE', { scanId: 'scan1' }]);
    expect(a.state.scan?.scanId).toBe('scan2');
  });

  it('runs live actions and links components', async () => {
    const { a, calls, copied, opened } = setup({ rules: RULES });
    stores.push(a);
    await a.scan('page');
    await a.highlightRules();
    expect(a.state.overlay).toBe('targets');
    expect([...calls].reverse().find(([c]) => c === 'A11Y_HIGHLIGHT')?.[1]).toMatchObject({ targets: ['t:#a', 't:#b', 't:#c', 't:#d'] });
    await a.copyLocator(['#host', 'button']);
    expect(copied).toEqual(['#host >>> button']);
    await a.openComponent('t:#a');
    expect(opened).toEqual(['c1']);
    await a.openComponent('t:#b');
    expect(a.state.toast).toMatch(/No Vue component/);
    await a.setView('overview');
    await a.setActive(false);
    expect(a.state.overlay).toBe('none');
    expect(calls.at(-1)?.[0]).toBe('A11Y_CLEAR_OVERLAYS');
  });

  it('marks results stale and references lost on navigation, and manual results stale', async () => {
    const { a } = setup({ rules: RULES });
    stores.push(a);
    await a.scan('page');
    a.setManual('focus-order', { status: 'fail', note: 'x'.repeat(5000) });
    expect(a.state.manual['focus-order'].note).toHaveLength(2000);
    expect(a.isManualStale(a.state.manual['focus-order'])).toBe(false);
    a.onPageNavigated();
    expect(a.state.stale).toBe(true);
    expect(a.state.refsLost).toBe(true);
    expect(a.liveActions.value).toBe(false);
    expect(a.isManualStale(a.state.manual['focus-order'])).toBe(true);
    // Results survive for review and export.
    expect(a.results.value).toHaveLength(RULES.length);
  });

  it('detects SPA URL changes, runtime reloads and lease expiry', async () => {
    let url = 'https://shop.example/';
    let gen = 'g1';
    const s = setup({ rules: RULES, url: () => url, generation: () => gen });
    stores.push(s.a);
    await s.a.scan('page');
    url = 'https://shop.example/checkout';
    await s.a.renewLease();
    expect(s.a.state.staleReason).toMatch(/URL changed/);

    url = 'https://shop.example/';
    await s.a.rescan();
    expect(s.a.state.stale).toBe(false);
    await s.a.setVisible(false);
    s.advance(60_000);
    await s.a.setVisible(true);
    expect(s.a.state.refsLost).toBe(true);
    expect(s.a.state.staleReason).toMatch(/released element references/);

    await s.a.rescan();
    gen = 'g2';
    await s.a.loadInventory('headings');
    expect(s.a.state.refsLost).toBe(true);
    expect(s.a.state.staleReason).toMatch(/reloaded/);
  });

  it('quiesces focus recording when hidden', async () => {
    const { a, calls } = setup();
    stores.push(a);
    await a.startFocusRecording();
    expect(a.state.focus.active).toBe(true);
    await a.setVisible(false);
    expect(a.state.focus.active).toBe(false);
    expect(calls.at(-1)?.[0]).toBe('A11Y_FOCUS_STOP');
  });

  it('attaches the selected element once and clears everything on disable', async () => {
    const { a } = setup({ rules: RULES });
    stores.push(a);
    await a.scan('page');
    await a.attachSelectedElement('dialogs');
    await a.attachSelectedElement('dialogs');
    expect(a.state.manual.dialogs.targets).toEqual([['#sel']]);
    expect(a.state.toast).toMatch(/already attached/);
    a.setEnabled(false);
    expect(a.state.scan).toBeNull();
    expect(a.results.value).toEqual([]);
    expect(a.state.manual).toEqual({});
  });

  it('saves a snapshot of the completed scan through history', async () => {
    const { a } = setup({ rules: RULES });
    stores.push(a);
    expect(await a.history.save()).toBeNull();
    await a.scan('page');
    const m = await a.history.save();
    expect(m?.violations).toBe(4);
    expect(a.history.list.value).toHaveLength(1);
  });
});
