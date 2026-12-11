import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it } from 'vitest';
import { compareSnapshots } from '../../../src/panel/accessibility/compare';
import { createA11yHistory } from '../../../src/panel/accessibility/history';
import { csvCell, exportSnapshot, renderCsv, renderHtml } from '../../../src/panel/accessibility/report';
import { SnapshotStorageError, createIdbRepository, createMemoryRepository, planRetention } from '../../../src/panel/accessibility/repository';
import { DEFAULT_CONTENT, buildSnapshot, sanitizeHelpUrl, sanitizeSnippet, sanitizeUrl, type A11ySnapshot, type ContentOptions, type SnapshotMeta } from '../../../src/panel/accessibility/snapshot';
import type { A11yRuleResult, ManualOutcome } from '../../../src/shared/accessibility-protocol';
import { meta, node, rule, scoreOf } from './fixtures';

let seq = 0;
function snap(rules: A11yRuleResult[], opts: { content?: Partial<ContentOptions>; manual?: ManualOutcome[]; m?: Parameters<typeof meta>[0]; savedAt?: number } = {}): A11ySnapshot {
  const m = meta(opts.m);
  return buildSnapshot({
    id: `id${++seq}`,
    savedAt: opts.savedAt ?? 1_700_000_000_000 + seq,
    toolVersion: '1.0.0',
    meta: m,
    rules,
    score: scoreOf(rules, m),
    manual: opts.manual ?? [],
    stateKey: 'k1',
    content: { ...DEFAULT_CONTENT, ...opts.content },
  });
}

const SECRET_NODE = node('#email', {
  snippet: '<input id="email" value="jane@example.com" data-user="42" onclick="steal()" aria-label="Email">Hello Jane</input>',
  any: [{ id: 'label', impact: 'critical', message: 'Form element has no label (jane@example.com)' }],
});

describe('snapshot sanitisation', () => {
  it('keeps only origin and path of URLs', () => {
    expect(sanitizeUrl('https://u:p@shop.example/cart?token=1#x')).toEqual({ origin: 'https://shop.example', path: '/cart' });
    expect(sanitizeUrl('javascript:alert(1)')).toBeNull();
    expect(sanitizeHelpUrl('https://dequeuniversity.com/rules/x#a')).toBe('https://dequeuniversity.com/rules/x');
    expect(sanitizeHelpUrl('http://dequeuniversity.com/x')).toBeNull();
    expect(sanitizeHelpUrl('https://evil.example/x')).toBeNull();
    expect(sanitizeHelpUrl('javascript:alert(1)')).toBeNull();
  });

  it('elides sensitive attribute values and text in snippets', () => {
    const s = sanitizeSnippet(SECRET_NODE.snippet);
    expect(s).not.toMatch(/jane|42|steal|Hello/);
    expect(s).toContain('id="email"');
  });

  it('omits details, title, label, notes and secrets by default', () => {
    const s = snap([rule('label', 'violation', [SECRET_NODE]), rule('region', 'pass', [node('main')])], {
      m: { stateLabel: 'Jane cart' },
      manual: [{ checkId: 'focus-order', status: 'fail', note: 'Jane private note', targets: [['#a']], updatedAt: 1, stateKey: 'old' }],
    });
    const json = JSON.stringify(s);
    expect(json).not.toMatch(/SECRET|token|user:pw|frag|Jane|jane|steal|private/);
    expect(s.page).toEqual({ origin: 'https://shop.example', path: '/cart' });
    expect(s.title).toBeNull();
    expect(s.rules.find((r) => r.outcome === 'pass')!.nodes).toEqual([]);
    expect(s.rules[0].nodes[0]).toMatchObject({ locator: ['#email'], messages: null, snippet: null, checks: ['label'] });
    expect(s.manual[0]).toMatchObject({ status: 'fail', stale: true, note: null, targets: [['#a']] });
  });

  it('includes opted-in content and drops locators/page when opted out', () => {
    const s = snap([rule('label', 'violation', [SECRET_NODE])], {
      content: { includeDetails: true, includeLocators: false, includePageIdentity: false, includeNotes: true, includeStateLabel: true },
      m: { stateLabel: 'checkout' },
      manual: [{ checkId: 'dialogs', status: 'pass', note: 'ok', targets: [['#a']], updatedAt: 1, stateKey: 'k1' }],
    });
    expect(s.page).toBeNull();
    expect(s.stateLabel).toBe('checkout');
    expect(s.rules[0].nodes[0].locator).toBeNull();
    expect(s.rules[0].nodes[0].messages).toHaveLength(1);
    expect(s.rules[0].nodes[0].snippet).not.toContain('jane');
    expect(s.manual[0]).toMatchObject({ note: 'ok', targets: null, stale: false });
  });
});

const metaRow = (id: string, savedAt: number, bytes: number, baseline = false) => ({ id, savedAt, bytes, baseline }) as SnapshotMeta;

describe('retention', () => {
  it('evicts oldest first, baseline last, and rejects oversized snapshots', () => {
    const list = [metaRow('a', 1, 10, true), metaRow('b', 2, 10), metaRow('c', 3, 10)];
    expect(planRetention(list, 5, { maxSnapshots: 3, maxBytes: 100 }).map((m) => m.id)).toEqual(['b']);
    expect(planRetention(list, 5, { maxSnapshots: 10, maxBytes: 30 }).map((m) => m.id)).toEqual(['b']);
    expect(planRetention(list, 25, { maxSnapshots: 10, maxBytes: 30 }).map((m) => m.id)).toEqual(['b', 'c', 'a']);
    expect(planRetention(list, 5, { maxSnapshots: 10, maxBytes: 100 })).toEqual([]);
    expect(() => planRetention(list, 101, { maxSnapshots: 10, maxBytes: 100 })).toThrow(SnapshotStorageError);
  });
});

describe.each([
  ['memory', () => createMemoryRepository({ maxSnapshots: 2, maxBytes: 1e7 })],
  ['indexeddb', () => createIdbRepository(new IDBFactory(), 'test', { maxSnapshots: 2, maxBytes: 1e7 })],
])('%s repository', (_name, make) => {
  it('saves, lists newest first, evicts, sets baseline, deletes and clears', async () => {
    const repo = make();
    const s1 = snap([], { savedAt: 1 });
    const s2 = snap([], { savedAt: 2 });
    const s3 = snap([], { savedAt: 3 });
    await repo.save(s1);
    await repo.save(s2);
    await repo.setBaseline(s1.id);
    const r = await repo.save(s3);
    expect(r.evicted.map((m) => m.id)).toEqual([s2.id]);
    expect((await repo.list()).map((m) => [m.id, m.baseline])).toEqual([
      [s3.id, false],
      [s1.id, true],
    ]);
    expect((await repo.get(s1.id))?.id).toBe(s1.id);
    expect(await repo.get(s2.id)).toBeNull();
    await repo.delete(s1.id);
    expect((await repo.list()).map((m) => m.id)).toEqual([s3.id]);
    await repo.clear();
    expect(await repo.list()).toEqual([]);
  });
});

describe('IndexedDB availability', () => {
  it('reports unavailable storage', async () => {
    const repo = createIdbRepository(undefined);
    await expect(repo.list()).rejects.toMatchObject({ code: 'UNAVAILABLE' });
  });
});

describe('comparison', () => {
  const v = (locs: string[], extra: Partial<A11yRuleResult> = {}) => rule('image-alt', 'violation', locs.map((l) => node(l)), extra);

  it('classifies new, resolved and persisting occurrences', () => {
    const before = snap([v(['#a', '#b']), rule('label', 'pass', [node('#x')])]);
    const after = snap([v(['#b', '#c']), rule('label', 'pass', [node('#x')])]);
    const c = compareSnapshots(before, after);
    expect(c.compatible).toBe(true);
    expect(c.counts).toEqual({ new: 1, resolved: 1, persisting: 1, unconfirmed: 0 });
  });

  it('never reports resolved for truncated, unevaluated or needs-review results', () => {
    const before = snap([v(['#a', '#b'])]);
    expect(compareSnapshots(before, snap([v(['#b'], { nodesTruncated: true, nodeCount: 50 })])).counts).toMatchObject({ resolved: 0, unconfirmed: 1 });
    expect(compareSnapshots(before, snap([])).counts).toMatchObject({ resolved: 0, unconfirmed: 2 });
    const review = snap([rule('image-alt', 'incomplete', [node('#a')])]);
    const c = compareSnapshots(before, review);
    expect(c.counts.resolved).toBe(0);
    expect(c.occurrences.filter((o) => o.outcome === 'violation').every((o) => o.status === 'unconfirmed')).toBe(true);
    // Genuinely fixed: the rule now passes.
    expect(compareSnapshots(before, snap([rule('image-alt', 'pass', [node('#a')])])).counts).toMatchObject({ resolved: 2 });
  });

  it('refuses incompatible snapshots', () => {
    const a = snap([]);
    expect(compareSnapshots(a, snap([], { m: { ruleSetSignature: 'other' } })).compatible).toBe(false);
    expect(compareSnapshots(a, snap([], { m: { engine: { name: 'axe-core', version: '4.9.0' } } })).compatible).toBe(false);
    expect(compareSnapshots(a, snap([], { m: { url: 'https://shop.example/other' } })).compatible).toBe(false);
    expect(compareSnapshots(a, snap([], { m: { stateLabel: 'logged in' } })).compatible).toBe(false);
    // Hidden page identity still compares by hash.
    expect(compareSnapshots(a, snap([], { content: { includePageIdentity: false } })).compatible).toBe(true);
  });
});

describe('reports', () => {
  const hostile = rule('x"><script>alert(1)</script>', 'violation', [node('<img src=x onerror=alert(1)>')], {
    help: '<b>bold</b> & "quoted"',
    helpUrl: 'javascript:alert(1)',
  });

  it('escapes HTML, has a restrictive CSP and no scripts or unsafe links', () => {
    const html = renderHtml(snap([hostile], { content: { includeDetails: true } }));
    expect(html).toContain("default-src 'none'");
    expect(html).not.toMatch(/<script|<img|javascript:|<[^>]*\son\w+=/i);
    expect(html).toContain('&lt;b&gt;bold&lt;/b&gt; &amp; &quot;quoted&quot;');
    expect(html).toContain('not a compliance assessment');
  });

  it('neutralises spreadsheet formulas in CSV', () => {
    expect(csvCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
    expect(csvCell('+1')).toBe(`"'+1"`);
    expect(csvCell('@SUM')).toBe(`"'@SUM"`);
    expect(csvCell('plain')).toBe('"plain"');
    const csv = renderCsv(snap([rule('r', 'violation', [node('=cmd|x')])]));
    expect(csv).toContain(`"'=cmd|x"`);
  });

  it('names exports by format', () => {
    const s = snap([]);
    expect(exportSnapshot(s, 'csv').filename).toMatch(/^storefront-xray-a11y-.+\.csv$/);
    expect(exportSnapshot(s, 'html').mime).toMatch(/text\/html/);
    expect(JSON.parse(exportSnapshot(s, 'json').content).snapshot.id).toBe(s.id);
  });
});

describe('history', () => {
  function setup(repo = createMemoryRepository()) {
    const downloads: string[] = [];
    const toasts: string[] = [];
    const rules = [rule('image-alt', 'violation', [node('#a')])];
    let live: ReturnType<Parameters<typeof createA11yHistory>[0]['live']> = { meta: meta(), rules, score: scoreOf(rules), manual: [], stateKey: 'k1' };
    const h = createA11yHistory({ repository: repo, toolVersion: '1.0.0', live: () => live, download: (f) => downloads.push(f), now: () => 1_700_000_000_000, toast: (m) => toasts.push(m) });
    return { h, downloads, toasts, setLive: (v: typeof live) => (live = v) };
  }

  it('saves, exports with the baseline comparison, and compares live', async () => {
    const { h, downloads } = setup();
    const m = await h.save();
    expect(m).not.toBeNull();
    expect(h.list.value).toHaveLength(1);
    await h.setBaseline(m!.id);
    await h.exportReport('json');
    expect(downloads[0]).toMatch(/\.json$/);
    await h.compare(m!.id, 'live');
    expect(h.comparison.value?.counts.persisting).toBe(1);
    h.preview('html');
    expect(h.state.preview).toContain('<!doctype html>');
  });

  it('reports storage failures instead of success', async () => {
    const repo = createMemoryRepository();
    repo.save = async () => {
      throw new SnapshotStorageError('QUOTA', 'Browser storage is full.');
    };
    const { h, toasts } = setup(repo);
    expect(await h.save()).toBeNull();
    expect(h.state.error).toBe('Browser storage is full.');
    expect(toasts.some((t) => t.startsWith('Saved'))).toBe(false);
  });

  it('refuses to save without a completed scan', async () => {
    const { h, setLive, toasts } = setup();
    setLive(null);
    expect(await h.save()).toBeNull();
    expect(toasts[0]).toMatch(/Run a scan/);
  });
});
