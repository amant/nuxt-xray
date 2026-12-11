/**
 * The lazily loaded accessibility engine, exercised through the real bridge loader, the real page runtime
 * and the real built bundle (axe-core included). jsdom cannot compute colour contrast, so contrast and
 * layout behaviour are covered by browser tests instead.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Bridge, type EvalFn } from '../../../src/bridge/client';
import { createRuntime, type Runtime } from '../../../src/runtime/handler';
import type { A11yJobStatus } from '../../../src/shared/accessibility-protocol';
import { RUNTIME_KEY, type CommandMap, type CommandName, type Result } from '../../../src/shared/protocol';

let bundle = '';
let outDir = '';

beforeAll(() => {
  // jsdom lacks pseudo-element styles and canvas, which axe's contrast checks probe; stub them to silence its virtual console.
  const getComputedStyle = window.getComputedStyle.bind(window);
  vi.spyOn(window, 'getComputedStyle').mockImplementation((el, pseudo) =>
    pseudo ? getComputedStyle(document.createElement('span')) : getComputedStyle(el),
  );
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  outDir = mkdtempSync(join(tmpdir(), 'xray-a11y-'));
  execFileSync(join(process.cwd(), 'node_modules/.bin/vite'), ['build', '--config', 'vite.accessibility.config.ts', '--outDir', outDir, '--emptyOutDir', '--logLevel', 'error'], {
    stdio: 'pipe',
  });
  bundle = readFileSync(join(outDir, 'accessibility.js'), 'utf8');
}, 120_000);

afterAll(() => {
  vi.restoreAllMocks();
  rmSync(outDir, { recursive: true, force: true });
});

const key = Symbol.for(RUNTIME_KEY);
const w = window as any;

const evalFn: EvalFn = async (expression) => {
  try {
    return { value: (0, eval)(expression) };
  } catch (e) {
    return { error: String(e) };
  }
};

function install(): Runtime {
  w[key]?.dispose();
  const rt = createRuntime();
  w[key] = rt;
  return rt;
}

function bridge(loadModuleSource = async () => bundle): Bridge {
  return new Bridge({ scope: { tabId: 3, frame: 'top' }, evalFn, loadRuntimeSource: async () => '', loadModuleSource });
}

async function ok<C extends CommandName>(b: Bridge, c: C, payload?: CommandMap[C]['req']): Promise<CommandMap[C]['res']> {
  const r = await b.send(c, payload as never);
  if (!r.ok) throw new Error(`${c}: ${r.error.code} ${r.error.message}`);
  return r.data;
}

async function settle(b: Bridge, scanId: string): Promise<A11yJobStatus> {
  for (let i = 0; i < 400; i++) {
    const s = await ok(b, 'A11Y_SCAN_STATUS', { scanId });
    if (!['preparing', 'running', 'processing'].includes(s.stage)) return s;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('scan did not settle');
}

const PAGE = { options: { preset: 'wcag22-aa', bestPractices: true, stateLabel: null }, target: { kind: 'page' } } as const;

function fixture() {
  document.title = 'Fixture';
  document.body.innerHTML = `
    <main>
      <h1>Shop</h1>
      <img id="hero" src="hero.png">
      <section id="form"><input id="q" type="text" value="secret-value"></section>
      <iframe title="ads" src="about:blank"></iframe>
      <div id="host"></div>
    </main>`;
  const root = document.getElementById('host')!.attachShadow({ mode: 'open' });
  root.innerHTML = '<button class="icon"></button>';
}

describe('accessibility engine loader', () => {
  beforeEach(() => {
    install();
    document.body.innerHTML = '<main><h1>x</h1></main>';
  });
  afterEach(() => {
    delete w.axe;
    delete w.define;
  });

  it('leaves the page without a window.axe and shadows page AMD loaders', async () => {
    const define = Object.assign(vi.fn(), { amd: {} });
    w.define = define;
    const b = bridge();
    const caps = await b.ensureAccessibility();
    expect(caps).toMatchObject({ ok: true, data: { engineLoaded: true, engineVersion: '4.14.1', pageAxePresent: false } });
    expect(Object.prototype.hasOwnProperty.call(window, 'axe')).toBe(false);
    expect(define).not.toHaveBeenCalled();
  });

  it('preserves a page-owned window.axe, including accessor descriptors', async () => {
    const pageAxe = { version: 'page' };
    const setter = vi.fn();
    Object.defineProperty(window, 'axe', { get: () => pageAxe, set: setter, configurable: true });
    const caps = await bridge().ensureAccessibility();
    expect(caps).toMatchObject({ ok: true, data: { engineLoaded: true, pageAxePresent: true } });
    expect(w.axe).toBe(pageAxe);
    expect(setter).not.toHaveBeenCalled();
  });

  it('only attaches to the runtime generation it was loaded for', async () => {
    const old = w[key] as Runtime;
    const b = bridge();
    install();
    expect(await b.loadModule('accessibility', old.generation)).toMatch(/page changed/);
    expect((await ok(b, 'A11Y_CAPABILITIES')).engineLoaded).toBe(false);
    expect(old.attachModule('accessibility', {})).toMatch(/disposed/);
  });

  it('reports a missing bundle as ENGINE_UNAVAILABLE and requires the engine for engine commands', async () => {
    const b = bridge(async () => {
      throw new Error('404');
    });
    expect(await b.ensureAccessibility()).toMatchObject({ ok: false, error: { code: 'ENGINE_UNAVAILABLE' } });
    expect(await b.send('A11Y_SCAN_START', PAGE)).toMatchObject({ ok: false, error: { code: 'ENGINE_UNAVAILABLE' } });
  });

  it('rejects mismatched bundles', () => {
    const rt = w[key] as Runtime;
    expect(rt.attachModule('accessibility', { protocol: 1, create: () => ({}) })).toMatch(/protocol/);
  });
});

describe('accessibility scan jobs', () => {
  let b: Bridge;

  beforeEach(async () => {
    install();
    fixture();
    b = bridge();
    expect((await b.ensureAccessibility()).ok).toBe(true);
  });

  it('scans asynchronously and returns bounded, normalised findings', async () => {
    const { scanId } = await ok(b, 'A11Y_SCAN_START', PAGE);
    expect((await ok(b, 'A11Y_CAPABILITIES')).activeScanId).toBe(scanId);
    const status = await settle(b, scanId);
    expect(status.stage).toBe('completed');
    expect(status.meta).toMatchObject({
      engine: { name: 'axe-core', version: '4.14.1' },
      preset: 'wcag22-aa',
      scope: { kind: 'page' },
      coverage: { openShadowRoots: 1, unscannedFrames: 1 },
    });
    expect(status.meta!.runTags).toContain('best-practice');
    expect(status.summary!.rules.violation).toBeGreaterThan(0);

    const page = await ok(b, 'A11Y_SCAN_RESULTS', { scanId, outcome: 'violation', offset: 0, limit: 50 });
    const byId = new Map(page.rules.map((r) => [r.id, r]));
    const img = byId.get('image-alt')!;
    expect(img).toMatchObject({ category: 'wcag', impact: 'critical', nodeCount: 1 });
    expect(img.criteria).toContain('1.1.1');
    expect(img.nodes[0].locator).toEqual(['#hero']);

    const button = byId.get('button-name')!;
    expect(button.nodes[0].locator).toEqual(['#host', 'button']);
    const label = byId.get('label')!;
    expect(label.nodes[0].snippet).not.toContain('secret-value');

    // Live references act on the scanned nodes.
    const inspect = vi.fn();
    const rt = w[key] as Runtime;
    const reveal = JSON.parse(
      rt.handle(JSON.stringify({ id: 1, scope: { tabId: 3, frame: 'top' }, command: 'A11Y_REVEAL', payload: { target: img.nodes[0].target } }), null, inspect),
    ).result as Result<unknown>;
    expect(reveal.ok).toBe(true);
    expect(inspect).toHaveBeenCalledWith(document.getElementById('hero'));

    // Every category stays distinct; best practices are labelled separately.
    const passes = await ok(b, 'A11Y_SCAN_RESULTS', { scanId, outcome: 'pass', offset: 0, limit: 50 });
    expect(passes.total).toBeGreaterThan(0);
    const all = [...page.rules, ...passes.rules];
    expect(all.some((r) => r.category === 'best-practice')).toBe(true);
    expect(all.every((r) => !r.tags.includes('experimental'))).toBe(true);
  }, 30_000);

  it('rejects overlapping scans and discards results of cancelled scans', async () => {
    const { scanId } = await ok(b, 'A11Y_SCAN_START', PAGE);
    expect(await b.send('A11Y_SCAN_START', PAGE)).toMatchObject({ ok: false, error: { code: 'BUSY' } });
    expect(await ok(b, 'A11Y_SCAN_CANCEL', { scanId })).toEqual({ cancelled: true });
    const status = await settle(b, scanId);
    expect(status.stage).toBe('cancelled');
    await new Promise((r) => setTimeout(r, 2000));
    expect((await ok(b, 'A11Y_SCAN_STATUS', { scanId })).stage).toBe('cancelled');
    expect(await b.send('A11Y_SCAN_RESULTS', { scanId, outcome: 'violation', offset: 0, limit: 10 })).toMatchObject({
      ok: false,
      error: { code: 'NOT_FOUND' },
    });
  }, 30_000);

  it('scans only the selected subtree and never falls back to the whole page', async () => {
    const rt = w[key] as Runtime;
    const call = (command: string, payload: unknown, selected: unknown) =>
      JSON.parse(rt.handle(JSON.stringify({ id: 2, scope: { tabId: 3, frame: 'top' }, command, payload }), selected)).result;

    expect(call('A11Y_SCAN_START', { ...PAGE, target: { kind: 'selected' } }, null)).toMatchObject({
      ok: false,
      error: { code: 'INVALID_ARGUMENT' },
    });
    const detached = document.createElement('div');
    expect(call('A11Y_SCAN_START', { ...PAGE, target: { kind: 'selected' } }, detached).error.code).toBe('STALE_REFERENCE');

    const started = call('A11Y_SCAN_START', { ...PAGE, target: { kind: 'selected' } }, document.getElementById('form'));
    expect(started.ok).toBe(true);
    const status = await settle(b, started.data.scanId);
    expect(status.meta!.scope).toEqual({ kind: 'element', locator: ['#form'], description: '<section#form>' });
    const page = await ok(b, 'A11Y_SCAN_RESULTS', { scanId: started.data.scanId, outcome: 'violation', offset: 0, limit: 50 });
    const ids = page.rules.map((r) => r.id);
    expect(ids).toContain('label');
    expect(ids).not.toContain('image-alt');
  }, 30_000);

  it('invalidates references on release, disposal and new runtime generations', async () => {
    const { scanId } = await ok(b, 'A11Y_SCAN_START', PAGE);
    await settle(b, scanId);
    const target = (await ok(b, 'A11Y_SCAN_RESULTS', { scanId, outcome: 'violation', offset: 0, limit: 50 })).rules[0].nodes[0].target!;
    expect((await ok(b, 'A11Y_COMPONENT_OF', { target }))).toBeNull();

    expect(await ok(b, 'A11Y_SCAN_RELEASE', { scanId })).toEqual({ released: true });
    expect(await b.send('A11Y_COMPONENT_OF', { target })).toMatchObject({ ok: false, error: { code: 'STALE_REFERENCE' } });
    expect(await b.send('A11Y_SCAN_STATUS', { scanId })).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });

    // A scan running while the runtime is disposed (navigation, disable) is dropped.
    const second = await ok(b, 'A11Y_SCAN_START', PAGE);
    install();
    expect(await b.send('A11Y_SCAN_STATUS', second)).toMatchObject({ ok: false, error: { code: 'ENGINE_UNAVAILABLE' } });
    expect((await b.ensureAccessibility()).ok).toBe(true);
    expect(await b.send('A11Y_COMPONENT_OF', { target })).toMatchObject({ ok: false, error: { code: 'STALE_REFERENCE' } });
  }, 30_000);

  it('serves inventory, tab order and focus recording from the bundled engine', async () => {
    vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue([new DOMRect(0, 0, 1, 1)] as unknown as DOMRectList);
    try {
      const headings = await ok(b, 'A11Y_INVENTORY', { kind: 'headings' });
      expect(headings).toMatchObject({ kind: 'headings', scope: { kind: 'page' }, total: 1, items: [{ name: 'Shop', level: 1 }] });
      expect(JSON.stringify(await ok(b, 'A11Y_INVENTORY', { kind: 'forms' }))).not.toContain('secret-value');

      const order = await ok(b, 'A11Y_TAB_ORDER', {});
      expect(order.stops.map((s) => s.locator.join(' >>> '))).toEqual(['#q', '#host >>> button']);

      await ok(b, 'A11Y_FOCUS_START', {});
      document.getElementById('q')!.focus();
      const rec = await ok(b, 'A11Y_FOCUS_STOP', {});
      expect(rec).toMatchObject({ active: false, records: [{ seq: 1, locator: ['#q'], estimatedIndex: 1 }] });
    } finally {
      vi.mocked(Element.prototype.getClientRects).mockRestore();
    }
  });

  it('validates payloads', async () => {
    expect(await b.send('A11Y_SCAN_START', { ...PAGE, options: { ...PAGE.options, preset: 'wcag9' as never } })).toMatchObject({
      ok: false,
      error: { code: 'INVALID_ARGUMENT' },
    });
    expect(await b.send('A11Y_SCAN_STATUS', { scanId: 'nope' })).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
    expect(await b.send('A11Y_SCAN_STATUS', { scanId: '<script>' })).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENT' } });
    expect(await b.send('A11Y_REVEAL', { target: 'old:1' })).toMatchObject({ ok: false, error: { code: 'STALE_REFERENCE' } });
  });
});
