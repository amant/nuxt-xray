import { createApp, defineComponent, h, nextTick, reactive, ref, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createRuntime } from '../../../src/runtime/handler';
import type { InventoryResult, PageSample } from '../../../src/shared/diag-protocol';
import type { CommandMap, CommandName, Result } from '../../../src/shared/protocol';

interface Harness {
  rt: ReturnType<typeof createRuntime>;
  call<C extends CommandName>(c: C, payload?: CommandMap[C]['req']): Result<CommandMap[C]['res']>;
  ok<C extends CommandName>(c: C, payload?: CommandMap[C]['req']): CommandMap[C]['res'];
}

let seq = 0;
function harness(): Harness {
  const rt = createRuntime();
  const call = <C extends CommandName>(command: C, payload: any = {}) =>
    JSON.parse(rt.handle(JSON.stringify({ id: ++seq, scope: { tabId: 7, frame: 'top' }, command, payload }))).result as Result<CommandMap[C]['res']>;
  const ok = <C extends CommandName>(command: C, payload: any = {}) => {
    const r = call(command, payload);
    if (!r.ok) throw new Error(`${command} failed: ${r.error.code} ${r.error.message}`);
    return r.data;
  };
  return { rt, call, ok };
}

const Child = defineComponent({
  name: 'LeakyChild',
  props: { items: Array },
  setup() {
    const big = ref(Array.from({ length: 500 }, (_, i) => ({ id: i, label: `row ${i}` })));
    return { big };
  },
  render: () => h('li', 'child'),
});
const Quiet = defineComponent({ name: 'Quiet', setup: () => () => h('p', 'quiet') });

describe('runtime diagnostics', () => {
  let hx: Harness;
  let app: App;
  let container: HTMLElement;
  const state = reactive({ show: true });

  beforeEach(() => {
    state.show = true;
    container = document.createElement('div');
    container.id = 'app';
    document.body.appendChild(container);
    app = createApp({
      render: () => h('main', [h(Quiet), state.show ? h(Child) : null]),
    });
    app.mount(container);
    hx = harness();
  });
  afterEach(() => {
    hx.ok('DIAG_STOP');
    hx.rt.dispose();
    app.unmount();
    container.remove();
  });

  it('reports capabilities without throwing', () => {
    const caps = hx.ok('DIAG_CAPABILITIES');
    expect(caps.vue.detected).toBe(true);
    expect(caps.vue.instancesAccessible).toBe(true);
    expect(caps.instrumentation).toBe(false);
    expect(caps.weakRef).toBe(true);
  });

  it('returns a sample with a cursor and only newer events afterwards', () => {
    const a = hx.ok('DIAG_SAMPLE', {});
    expect(a.url).toContain('http');
    expect(a.instrumentation).toBeNull();
    const b = hx.ok('DIAG_SAMPLE', { cursor: a.cursor });
    expect(b.cursor).toBeGreaterThanOrEqual(a.cursor);
    expect(b.events.every((e: PageSample['events'][number]) => e.seq > a.cursor)).toBe(true);
  });

  it('marks first-seen components as preexisting and observes later mounts and unmounts', async () => {
    const first = hx.ok('DIAG_INVENTORY', {});
    const child0 = first.components.find((c) => c.name === 'LeakyChild')!;
    expect(child0.active).toBe(1);
    expect(child0.preexisting).toBe(1);

    state.show = false;
    await nextTick();
    const second = hx.ok('DIAG_INVENTORY', {});
    const child1 = second.components.find((c) => c.name === 'LeakyChild')!;
    expect(child1.active).toBe(0);
    expect(child1.unmounted + child1.detached + child1.suspectedRetained + child1.collected).toBe(1);
    expect(second.instances.find((i) => i.name === 'LeakyChild')?.unmountEvidence).toBe('vue-flag');

    state.show = true;
    await nextTick();
    const third = hx.ok('DIAG_INVENTORY', {});
    const child2 = third.components.find((c) => c.name === 'LeakyChild')!;
    expect(child2.active).toBe(1);
    expect(child2.totalObserved).toBe(2);
    const instance = third.instances.find((i) => i.name === 'LeakyChild' && i.status === 'active');
    expect(instance?.mountEvidence).toBe('observed');
  });

  it('observes a component that mounts and unmounts between two polls', async () => {
    hx.ok('DIAG_SAMPLE', { options: { trackLifecycle: true, trackClicks: false } });
    state.show = false;
    await nextTick();
    state.show = true;
    await nextTick();
    state.show = false;
    await nextTick();
    await new Promise((r) => setTimeout(r, 120));
    const inv = hx.ok('DIAG_INVENTORY', {});
    const child = inv.components.find((c) => c.name === 'LeakyChild')!;
    expect(child.totalObserved).toBeGreaterThanOrEqual(2);
    expect(child.active).toBe(0);
  });

  it('keeps unmounted instances out of the active count and reports a GC probe', async () => {
    hx.ok('DIAG_INVENTORY', {});
    state.show = false;
    await nextTick();
    hx.ok('DIAG_INVENTORY', {});
    const probe = hx.ok('DIAG_GC_PROBE');
    expect(probe.checked).toBe(1);
    expect(probe.collected + probe.retained).toBe(1);
  });

  it('estimates per-component footprint as owned bytes with provenance-friendly counts', () => {
    const inv: InventoryResult = hx.ok('DIAG_INVENTORY', { footprint: true });
    const fp = inv.footprints!.find((f) => f.key === 'LeakyChild')!;
    expect(fp.instances).toBe(1);
    expect(fp.ownedBytes).toBeGreaterThan(500 * 8);
    expect(fp.counts.arrays).toBeGreaterThanOrEqual(1);
    expect(fp.counts.largestArray).toBe(500);
    expect(fp.breakdown.setupState).toBeGreaterThan(0);
    const quiet = inv.footprints!.find((f) => f.key === 'Quiet');
    expect(quiet?.ownedBytes ?? 0).toBeLessThan(fp.ownedBytes);
  });

  it('attributes objects reachable from several components to the shared total instead of either owner', () => {
    const shared = { rows: Array.from({ length: 300 }, (_, i) => ({ i })) };
    const A = defineComponent({ name: 'SharerA', props: { v: Object }, render: () => h('i') });
    const B = defineComponent({ name: 'SharerB', props: { v: Object }, render: () => h('i') });
    const app2 = createApp({ render: () => h('div', [h(A, { v: shared }), h(B, { v: shared })]) });
    const el = document.createElement('div');
    el.id = 'app2';
    document.body.appendChild(el);
    app2.mount(el);
    try {
      const inv = hx.ok('DIAG_INVENTORY', { footprint: true });
      const a = inv.footprints!.find((f) => f.key === 'SharerA')!;
      expect(a.ownedBytes).toBeLessThan(300 * 8);
      expect(a.sharedBytes).toBeGreaterThan(300 * 8);
      expect(inv.sharedTotalBytes).toBeGreaterThan(300 * 8);
    } finally {
      app2.unmount();
      el.remove();
    }
  });

  it('summarises resources and storage without exposing values', () => {
    localStorage.setItem('token', 'super-secret-value');
    document.cookie = 'sid=abc123; path=/';
    const res = hx.ok('DIAG_RESOURCES');
    expect(Array.isArray(res.notes)).toBe(true);
    const st = hx.ok('DIAG_STORAGE');
    expect(JSON.stringify(st)).not.toContain('super-secret-value');
    expect(JSON.stringify(st)).not.toContain('abc123');
    localStorage.clear();
  });

  it('DIAG_RESET clears lifecycle bookkeeping', () => {
    hx.ok('DIAG_INVENTORY', {});
    hx.ok('DIAG_RESET');
    const inv = hx.ok('DIAG_INVENTORY', {});
    expect(inv.components.find((c) => c.name === 'LeakyChild')?.totalObserved).toBe(1);
  });
});
