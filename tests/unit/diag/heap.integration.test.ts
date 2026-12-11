// @vitest-environment node
/**
 * Real-browser integration test: snapshots a page running the *minified production* Vue build.
 * Skipped when Chrome is not installed (set CHROME_PATH to override the default macOS location).
 *
 * What Chrome 156 (V8 14.x) snapshots look like, as verified while writing the analyser:
 *  - node_fields: type,name,id,self_size,edge_count,detachedness; edge_fields: type,name_or_index,to_node.
 *  - Booleans / null / undefined are shared `native` oddball nodes named `true` / `false` / `null` / `undefined`
 *    (self size 0); `isUnmounted: true` is a property edge to the `true` oddball. String nodes are never booleans.
 *  - Smis are omitted, unless `captureNumericValue: true`, which turns them into edges to `smi number` nodes whose
 *    value cannot be read. So signatures never depend on `uid`/`flags`; property *names* are never mangled by minifiers.
 *  - detachedness: 0 unknown, 1 attached, 2 detached. DOM nodes are `native` nodes named like `<p id="x">`; the
 *    `Detached ` prefix of older Chrome versions is not used any more, so the detachedness field is the source of truth.
 *  - Contexts are `object` nodes named `system / Context / scope @N`; variable edges have type `context`.
 *  - Retention from JS globals goes (GC roots) → (Global handles) → system / NativeContext → [internal global_object]
 *    Window → property → …; event listeners are native `EventListener` / `V8EventListener` nodes.
 *  - A listener closure that only captures *data* does not retain the component instance; the closure has to
 *    capture the instance (or its proxy) for it to leak, which is what the Leaky component below does.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium, type Browser, type CDPSession, type Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { HeapSnapshotLoader, analyzeSnapshot, compareSnapshots, type HeapSnapshotAnalysis, type VueInstanceRecord } from '../../../src/analysis/heap';

const CHROME = process.env.CHROME_PATH ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const hasChrome = existsSync(CHROME);
const VUE_PROD = join(process.cwd(), 'node_modules/vue/dist/vue.global.prod.js');

const PAGE_SCRIPT = `
const { createApp, ref, h, defineComponent, onMounted, getCurrentInstance } = Vue;
window.__keep = [];
const Healthy = defineComponent({ name: 'HealthyThing', setup() {
  const n = ref(1);
  const timer = setInterval(() => { n.value++; }, 1000);
  Vue.onBeforeUnmount(() => clearInterval(timer));
  const onResize = () => n.value++;
  window.addEventListener('resize', onResize);
  Vue.onBeforeUnmount(() => window.removeEventListener('resize', onResize));
  return () => h('p', 'healthy ' + n.value);
} });
const Leaky = defineComponent({ name: 'LeakyListener', setup() {
  const inst = getCurrentInstance();
  const big = new Array(500).fill('payload');
  window.addEventListener('resize', () => big.length + (inst ? 1 : 0));
  return () => h('p', 'leaky');
} });
const Retained = defineComponent({ name: 'RetainedInstance', setup() {
  window.__keep.push(getCurrentInstance());
  return () => h('p', 'retained');
} });
const DetachedHolder = defineComponent({ name: 'DetachedHolder', setup() {
  onMounted(() => { window.__node = document.getElementById('dd'); });
  return () => h('p', { id: 'dd' }, 'detached');
} });
const show = ref(false);
const leakyOnly = ref(false);
const App = { setup() {
  return () => h('div', [
    show.value ? h('div', [h(Healthy), h(Leaky), h(Retained), h(DetachedHolder)]) : null,
    leakyOnly.value ? h(Leaky) : null,
  ]);
} };
window.__show = show;
window.__leakyOnly = leakyOnly;
window.__app = createApp(App).mount('#app');
`;

const tick = (page: Page) => page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => setTimeout(r, 20))));

async function snapshot(cdp: CDPSession, label: string): Promise<{ analysis: HeapSnapshotAnalysis; parseMs: number; analyzeMs: number; bytes: number }> {
  await cdp.send('HeapProfiler.collectGarbage');
  const loader = new HeapSnapshotLoader();
  let bytes = 0;
  let parseMs = 0;
  const onChunk = (e: { chunk: string }): void => {
    const t = performance.now();
    bytes += e.chunk.length;
    loader.push(e.chunk);
    parseMs += performance.now() - t;
  };
  cdp.on('HeapProfiler.addHeapSnapshotChunk', onChunk);
  await cdp.send('HeapProfiler.takeHeapSnapshot', { reportProgress: false, captureNumericValue: true });
  cdp.off('HeapProfiler.addHeapSnapshotChunk', onChunk);
  let t = performance.now();
  const graph = loader.finish();
  parseMs += performance.now() - t;
  t = performance.now();
  const analysis = analyzeSnapshot(graph, { id: label, label, takenAt: Date.now() });
  return { analysis, parseMs, analyzeMs: performance.now() - t, bytes };
}

const byName = (a: HeapSnapshotAnalysis, name: string): VueInstanceRecord[] => a.vue.instances.filter((i) => i.name === name);

describe.skipIf(!hasChrome)('heap analysis against real Chrome snapshots (minified Vue production build)', () => {
  let browser: Browser;
  let page: Page;
  let cdp: CDPSession;

  beforeAll(async () => {
    browser = await chromium.launch({ executablePath: CHROME, headless: true });
    page = await browser.newPage();
    cdp = await page.context().newCDPSession(page);
    await cdp.send('HeapProfiler.enable');
    await page.setContent('<div id="app"></div>');
    await page.addScriptTag({ content: readFileSync(VUE_PROD, 'utf8') });
    await page.addScriptTag({ content: PAGE_SCRIPT });
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
  });

  let first: Awaited<ReturnType<typeof snapshot>>;

  it('detects retained unmounted components, healthy ones are collected, detached DOM is reported', async () => {
    await page.evaluate(() => {
      (window as unknown as { __show: { value: boolean } }).__show.value = true;
    });
    await tick(page);
    await page.evaluate(() => {
      (window as unknown as { __show: { value: boolean } }).__show.value = false;
    });
    await tick(page);

    first = await snapshot(cdp, 'one-cycle');
    const { analysis: a } = first;

    // minified production Vue is still recognised by property signature
    expect(a.vue.detected).toBe(true);
    const app = a.vue.instances.find((i) => i.mounted === true && i.unmounted === false);
    expect(app).toBeTruthy();
    expect(app!.confidence).toBe('high');

    const leaky = byName(a, 'LeakyListener');
    expect(leaky.length).toBeGreaterThanOrEqual(1);
    expect(leaky[0].unmounted).toBe(true);
    expect(leaky[0].path).not.toBeNull();
    expect(leaky[0].path!.hints).toEqual(expect.arrayContaining(['event-listener']));
    expect(leaky[0].path!.hints.some((h) => h === 'closure' || h === 'global')).toBe(true);
    expect(leaky[0].retainedSize).toBeGreaterThan(0);

    const kept = byName(a, 'RetainedInstance');
    expect(kept).toHaveLength(1);
    expect(kept[0].unmounted).toBe(true);
    expect(kept[0].path!.summary).toContain('__keep');
    expect(kept[0].path!.hints).toEqual(expect.arrayContaining(['global']));

    expect(byName(a, 'HealthyThing').filter((i) => i.unmounted === true)).toHaveLength(0);
    const healthyAggregate = a.vue.components.find((c) => c.name === 'HealthyThing');
    expect(healthyAggregate?.unmountedRetained ?? 0).toBe(0);

    const leakyAggregate = a.vue.components.find((c) => c.name === 'LeakyListener')!;
    const retainedAggregate = a.vue.components.find((c) => c.name === 'RetainedInstance')!;
    expect(leakyAggregate.unmountedRetained).toBeGreaterThanOrEqual(1);
    expect(retainedAggregate.unmountedRetained).toBe(1);
    expect(a.vue.unmountedRetained).toBeGreaterThanOrEqual(2);

    expect(a.detached.usedDetachednessField).toBe(true);
    expect(a.detached.count).toBeGreaterThan(0);
    expect(a.detached.top.some((d) => d.path !== null)).toBe(true);
    expect(a.detached.ids.length).toBe(a.detached.count);
    expect(a.classes.length).toBeGreaterThan(10);

    // reasonable speed for a ~5-10 MB snapshot
    expect(first.parseMs + first.analyzeMs).toBeLessThan(15_000);
    console.info(`[heap-integration] ${a.nodeCount} nodes, ${(first.bytes / 1e6).toFixed(1)} MB, parse ${first.parseMs.toFixed(0)} ms, analyse ${first.analyzeMs.toFixed(0)} ms`);
  }, 60_000);

  it('compares two real snapshots: leaked instances grow with repeated mount/unmount cycles', async () => {
    for (let i = 0; i < 5; i++) {
      await page.evaluate(() => {
        (window as unknown as { __leakyOnly: { value: boolean } }).__leakyOnly.value = true;
      });
      await tick(page);
      await page.evaluate(() => {
        (window as unknown as { __leakyOnly: { value: boolean } }).__leakyOnly.value = false;
      });
      await tick(page);
    }
    const second = await snapshot(cdp, 'six-cycles');
    const before = first.analysis;
    const after = second.analysis;

    const cmp = compareSnapshots(before, after);
    const leaky = cmp.components.find((c) => c.name === 'LeakyListener')!;
    expect(leaky).toBeTruthy();
    expect(leaky.instancesAfter).toBeGreaterThan(leaky.instancesBefore);
    expect(leaky.unmountedRetainedAfter - leaky.unmountedRetainedBefore).toBeGreaterThanOrEqual(5);
    expect(leaky.newRetainedUnmounted).toBeGreaterThanOrEqual(5);
    expect(leaky.survivors).toBeGreaterThanOrEqual(1);
    expect(leaky.selfFootprintAfter).toBeGreaterThan(leaky.selfFootprintBefore);
    expect(leaky.examplePath).not.toBeNull();

    const healthy = cmp.components.find((c) => c.name === 'HealthyThing');
    expect(healthy?.newRetainedUnmounted ?? 0).toBe(0);
    const retained = cmp.components.find((c) => c.name === 'RetainedInstance');
    expect(retained?.newRetainedUnmounted ?? 0).toBe(0);

    expect(cmp.detached.persisting).toBeGreaterThanOrEqual(1);
    expect(cmp.classes.length).toBeGreaterThan(0);
  }, 60_000);
});
