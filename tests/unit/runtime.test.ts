import {
  createApp,
  defineAsyncComponent,
  defineComponent,
  Fragment,
  h,
  nextTick,
  reactive,
  ref,
  Suspense,
  Teleport,
  withCtx,
  type App,
} from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHooks } from 'hookable';
import { buildSelector } from '../../src/shared/selector';
import { createRuntime, type Runtime } from '../../src/runtime/handler';
import type { CommandMap, CommandName, Result, SerializedValue, TreeNode } from '../../src/shared/protocol';

export interface Harness {
  rt: Runtime;
  call<C extends CommandName>(c: C, payload?: CommandMap[C]['req'], selected?: unknown): Result<CommandMap[C]['res']>;
  ok<C extends CommandName>(c: C, payload?: CommandMap[C]['req'], selected?: unknown): CommandMap[C]['res'];
}

let seq = 0;
export function harness(): Harness {
  const rt = createRuntime();
  const call = <C extends CommandName>(command: C, payload: any = {}, selected?: unknown) =>
    JSON.parse(rt.handle(JSON.stringify({ id: ++seq, scope: { tabId: 7, frame: 'top' }, command, payload }), selected)).result as Result<
      CommandMap[C]['res']
    >;
  const ok = <C extends CommandName>(command: C, payload: any = {}, selected?: unknown) => {
    const r = call(command, payload, selected);
    if (!r.ok) throw new Error(`${command} failed: ${r.error.code} ${r.error.message}`);
    return r.data;
  };
  return { rt, call, ok };
}

/** Mimic a production build: Vue does not set these in prod unless __VUE_PROD_DEVTOOLS__ is on. */
function stripProdHints(root: Element) {
  delete (root as any).__vue_app__;
  document.querySelectorAll('*').forEach((el) => delete (el as any).__vueParentComponent);
}

const flatten = (nodes: TreeNode[]): TreeNode[] => nodes.flatMap((n) => [n, ...flatten(n.children ?? [])]);
const val = (s: SerializedValue | null | undefined): unknown => (s && 'v' in s ? s.v : undefined);

describe('runtime inspector', () => {
  let hx: Harness;
  let app: App;
  let container: HTMLElement;
  const state = reactive({ open: false, label: 'hello', noise: 0 });

  const Toggle = defineComponent({
    name: 'ToggleBox',
    props: { open: { type: Boolean, default: false }, label: String, config: Object, token: String },
    emits: { close: null, 'update:open': (v: unknown) => typeof v === 'boolean', 'row-click': null },
    setup(_props, { expose }) {
      expose({ reset: () => {}, count: ref(7) });
      return { clicks: ref(3) };
    },
    render(this: any) {
      return h('section', { class: ['box', this.open && 'is-open'] }, [this.label, this.open ? ' (open)' : ' (closed)', String(this.clicks)]);
    },
  });
  const MultiRoot = defineComponent({ name: 'MultiRoot', setup: () => () => h(Fragment, [h('i', 'one'), h('b', 'two')]) });
  const Modal = defineComponent({ name: 'Modal', setup: () => () => h('div', { class: 'modal' }, 'modal') });
  const Nameless = defineComponent({ setup: () => () => h('p', { id: 'nameless' }, 'x') });
  const slotSpy = vi.fn(() => h('i', 'slot'));
  const Page = defineComponent({
    name: 'Page',
    setup() {
      return () =>
        h('main', [
          h('span', { id: 'noise' }, String(state.noise)),
          h(Toggle, { open: state.open, label: state.label, config: { a: 1 }, token: 'sekret', onClose: () => {}, onRowClick: () => {} }),
          h(MultiRoot, null, { default: slotSpy, header: ({ title, count }: any) => [title, count] }),
          h(Teleport, { to: 'body' }, [h(Modal, null, { _: 2, footer: withCtx(() => []) } as any)]),
          h('div', { id: 'plain' }, [h('em', { id: 'deep' }, 'deep text')]),
          h(Nameless),
        ]);
    },
  });

  beforeEach(() => {
    document.body.innerHTML = '<div id="__nuxt"></div>';
    container = document.getElementById('__nuxt')!;
    state.open = false;
    state.label = 'hello';
    state.noise = 0;
    app = createApp(Page);
    app.mount(container);
    stripProdHints(container);
    hx = harness();
  });

  afterEach(() => {
    app.unmount();
    hx.rt.dispose();
    delete (window as any).__NUXT__;
  });

  function captureGraph(session: CommandMap['GRAPH_OPEN']['res'], force = false) {
    let result = hx.ok('GRAPH_CAPTURE', { ...session, force });
    while (result.state === 'pending') result = hx.ok('GRAPH_CAPTURE', { ...session, force });
    if (result.state !== 'ready') throw new Error('Expected a changed graph.');
    const nodes: CommandMap['GRAPH_READ']['res'] = [];
    while (nodes.length < result.count) nodes.push(...hx.ok('GRAPH_READ', { ...session, offset: nodes.length }));
    return { ...result, nodes };
  }

  it('keeps Vue ancestry across Teleport and returns stable component refs in a multi-app forest', () => {
    const extra = document.body.appendChild(document.createElement('div'));
    const second = createApp(Toggle);
    second.mount(extra);
    try {
      const session = hx.ok('GRAPH_OPEN', { source: 'components', session: 'components' });
      const graph = captureGraph(session);
      expect(graph.roots.map((i) => graph.nodes[i].label)).toEqual(['Page', 'ToggleBox']);
      const modal = graph.nodes.find((node) => node.label === 'Modal')!;
      expect(graph.nodes[modal.parent].label).toBe('Page');
      expect(hx.ok('GRAPH_OWNER', { ...session, id: modal.id })).toEqual({
        ref: modal.ref, path: [graph.nodes[0].ref, modal.ref],
      });
      expect(captureGraph(session, true).nodes).toEqual(graph.nodes);
    } finally {
      second.unmount();
      extra.remove();
    }
  });

  it('scrolls the page to the selected TreeView node', () => {
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    const dom = hx.ok('GRAPH_OPEN', { source: 'dom', session: 'dom' });
    const domGraph = captureGraph(dom);
    const target = domGraph.nodes.find((node) => node.label === '<div>' && node.parent >= 0) ?? domGraph.nodes[0];
    hx.ok('GRAPH_HIGHLIGHT', { ...dom, id: target.id });
    expect(scroll).toHaveBeenCalledTimes(1);
    scroll.mockClear();
    const comps = hx.ok('GRAPH_OPEN', { source: 'components', session: 'components' });
    const graph = captureGraph(comps);
    hx.ok('GRAPH_HIGHLIGHT', { ...comps, id: graph.nodes[0].id });
    expect(scroll).toHaveBeenCalledTimes(1);
  });

  it('deduplicates nested app containers, tracks DOM-only changes, and discards cancelled sessions', async () => {
    const nested = container.querySelector('#plain')!.appendChild(document.createElement('aside'));
    const second = createApp({ render: () => h('strong') });
    second.mount(nested);
    try {
      const session = hx.ok('GRAPH_OPEN', { source: 'dom', session: 'dom' });
      const graph = captureGraph(session);
      expect(graph.roots).toEqual([0]);
      const strong = graph.nodes.find((node) => node.label === '<strong>')!;
      expect(graph.nodes[strong.parent].label).toBe('<aside>');
      expect(graph.nodes[graph.nodes[strong.parent].parent].label).toBe('<div>');
      expect(graph.nodes.filter((node) => node.label === '<aside>')).toHaveLength(1);
      expect(graph.nodes.map((node) => node.label)).not.toContain('<body>');
      expect(graph.nodes.filter((node) => node.label === '<div>')).toHaveLength(2);
      expect(hx.ok('GRAPH_OWNER', { ...session, id: strong.id })).toHaveProperty('ref');
      expect(hx.ok('GRAPH_OWNER', { ...session, id: graph.nodes[0].id })).toHaveProperty('reason');
      expect(hx.ok('GRAPH_CAPTURE', { ...session, force: false }).state).toBe('unchanged');
      const added = nested.appendChild(document.createElement('u'));
      await Promise.resolve();
      const next = captureGraph(session);
      expect(next.nodes).toContainEqual(strong);
      const node = next.nodes.find((row) => row.label === '<u>')!;
      added.remove();
      expect(hx.ok('GRAPH_OWNER', { ...session, id: node.id })).toEqual({ reason: 'This element was removed.' });
      hx.ok('GRAPH_CLOSE', session);
      expect(hx.call('GRAPH_CAPTURE', { ...session, force: false })).toMatchObject({ error: { code: 'STALE_REFERENCE' } });
    } finally {
      second.unmount();
      nested.remove();
    }
  });

  it('caps snapshots independently of Inspector and returns bounded pages', () => {
    const fragment = document.createDocumentFragment();
    for (let i = 0; i < 25_005; i++) fragment.appendChild(document.createElement('small'));
    container.appendChild(fragment);
    const interrupted = hx.ok('GRAPH_OPEN', { source: 'dom', session: 'interrupted' });
    expect(hx.ok('GRAPH_CAPTURE', { ...interrupted, force: false }).state).toBe('pending');
    const replacement = hx.ok('GRAPH_OPEN', { source: 'dom', session: 'replacement' });
    expect(hx.call('GRAPH_CAPTURE', { ...interrupted, force: false })).toMatchObject({ error: { code: 'STALE_REFERENCE' } });
    const graph = captureGraph(replacement);
    expect(graph).toMatchObject({ count: 25_000, truncated: true });
    expect(hx.ok('GRAPH_READ', { ...replacement, offset: 0 })).toHaveLength(512);
    expect(graph.nodes.every((node, i) => node.parent < i)).toBe(true);
  });

  const findNode = (name: string) => {
    const tree = hx.ok('GET_COMPONENT_TREE', { defaultDepth: 10 });
    const n = flatten(tree.roots).find((x) => x.name === name);
    if (!n) throw new Error(`node ${name} not found`);
    return n;
  };

  it('discovers apps without __vue_app__ or the devtools hook (AC-01)', () => {
    const r = hx.ok('DETECT_APPS');
    expect(r.apps).toHaveLength(1);
    expect(r.apps[0].vueVersion).toMatch(/^3\./);
    expect(r.apps[0].discoveredVia).toEqual(['_vnode']);
    expect(r.capabilities.vueDevtoolsHook).toBe(false);
    expect(r.diagnostics.some((d) => d.code === 'PROD_BUILD')).toBe(true);
  });

  it('reports a clear diagnostic when no Vue runtime exists', () => {
    app.unmount();
    document.body.innerHTML = '<div id="x"></div>';
    const r = hx.ok('DETECT_APPS', { deep: true });
    expect(r.apps).toHaveLength(0);
    expect(r.diagnostics[0]).toMatchObject({ level: 'error', code: 'NO_VUE_RUNTIME' });
    const tree = hx.call('GET_COMPONENT_TREE');
    expect(tree.ok).toBe(false);
    app = createApp(Page); // keep afterEach happy
    document.body.innerHTML = '<div id="__nuxt"></div>';
    app.mount(document.getElementById('__nuxt')!);
  });

  it('builds the tree through fragments and Teleport, labels anonymous components (AC-02)', () => {
    const tree = hx.ok('GET_COMPONENT_TREE', { defaultDepth: 10 });
    const names = flatten(tree.roots).map((n) => n.name);
    expect(names).toEqual(expect.arrayContaining(['Page', 'ToggleBox', 'MultiRoot', 'Modal', 'Anonymous']));
    expect(findNode('Modal').flags.teleported).toBe(true);
    const anon = findNode('Anonymous');
    expect(anon.anonymous).toBe(true);
    expect(anon.uid).toBeGreaterThan(0);
  });

  it('expands lazily and supports search', () => {
    const shallow = hx.ok('GET_COMPONENT_TREE', { defaultDepth: 0 });
    expect(shallow.roots[0].children).toBeNull();
    expect(shallow.roots[0].childCount).toBeGreaterThan(0);
    const expanded = hx.ok('GET_COMPONENT_TREE', { defaultDepth: 0, expanded: [shallow.roots[0].ref] });
    expect(expanded.roots[0].children!.length).toBe(shallow.roots[0].childCount);
    expect(expanded.roots[0].children![0].children).toBeNull();
    const found = hx.ok('GET_COMPONENT_TREE', { query: 'modal' });
    expect(flatten(found.roots).map((n) => n.name)).toEqual(['Page', 'Modal']);
  });

  it('describes the rendered element with a toggleable, unique-by-default CSS selector', () => {
    document.getElementById('plain')!.setAttribute('data-testid', 'plain-box');
    const page = findNode('Page');
    const d = hx.ok('GET_COMPONENT', { ref: findNode('ToggleBox').ref });
    const info = d.elements[0]!.selector!;
    const own = info.model.segments.at(-1)!;
    expect(own).toMatchObject({ tag: 'section', classes: ['box'] });
    expect(info.model.segments.length).toBeGreaterThan(1);
    const sel = buildSelector(info.model, info.suggested);
    expect(document.querySelectorAll(sel)).toHaveLength(1);
    expect(sel).toBe('section.box');

    const o = { ...info.suggested, nth: true, tag: false, classes: false };
    expect(buildSelector(info.model, o)).toBe(`:nth-child(${own.nth})`);
    expect(buildSelector(info.model, { ...o, ancestors: true, id: true })).toMatch(/^#__nuxt:nth-child\(\d+\)( > :nth-child\(\d+\))+$/);
    expect(hx.ok('COUNT_SELECTOR', { selector: 'section.box' }).count).toBe(1);
    expect(hx.ok('COUNT_SELECTOR', { selector: '[' }).error).toBeTruthy();
    expect(page.uid).toBeGreaterThan(0);
  });

  it('searches by tag, CSS selector, XPath and text, with or without pruning', () => {
    const names = (q: any) => flatten(hx.ok('GET_COMPONENT_TREE', q).roots).map((n) => n.name);
    expect(names({ query: 'tag:b' })).toEqual(['Page', 'MultiRoot']);
    expect(names({ query: '.modal' })).toEqual(['Page', 'Modal']);
    expect(names({ query: '//section' })).toEqual(['Page', 'ToggleBox']);
    expect(names({ query: 'HELLO' })).toEqual(['Page', 'ToggleBox']);

    const kept = hx.ok('GET_COMPONENT_TREE', { query: '.modal', filter: false, defaultDepth: 0 });
    const all = flatten(kept.roots);
    expect(all.map((n) => n.name)).toEqual(expect.arrayContaining(['Page', 'ToggleBox', 'MultiRoot', 'Modal']));
    expect(all.filter((n) => n.matched).map((n) => n.name)).toEqual(['Modal']);
    expect(kept.matchRefs).toEqual([all.find((n) => n.name === 'Modal')!.ref]);

    expect(names({ query: 'tag:section' })).toEqual(['Page', 'ToggleBox']);
    expect(names({ query: '"deep text"' })).toEqual(['Page']);
    expect(names({ query: 'closed' })).toEqual(['Page', 'ToggleBox']); // no name/tag match: falls back to text
    expect(names({ query: 'toggle' })).toEqual(['Page', 'ToggleBox']);
    const bad = hx.ok('GET_COMPONENT_TREE', { query: 'css:[' });
    expect(bad.queryError).toMatch(/Invalid CSS selector/);
    expect(bad.roots).toEqual([]);
  });

  it('shows props, attrs and metadata; redacts sensitive values; marks reactive data (AC-03)', () => {
    const node = findNode('ToggleBox');
    const d = hx.ok('GET_COMPONENT', { ref: node.ref });
    const open = d.props.find((p) => p.key === 'open')!;
    expect(val(open.value)).toBe(false);
    expect(open.declaredTypes).toEqual(['Boolean']);
    expect(d.props.find((p) => p.key === 'token')!.value.t).toBe('redacted');
    expect(d.parent?.name).toBe('Page');
    expect(d.elements[0].tag).toBe('section');
    expect(d.status.mounted).toBe(true);
    expect(d.setupState.find((s) => s.key === 'clicks')).toBeTruthy();
    expect(d.emits).toEqual([
      { name: 'close', validated: false, listened: true },
      { name: 'update:open', validated: true, listened: false },
      { name: 'row-click', validated: false, listened: true },
    ]);
    expect(hx.ok('GET_COMPONENT', { ref: findNode('MultiRoot').ref }).emits).toEqual([]);
    expect(d.slots).toEqual([]);
    expect(hx.ok('GET_COMPONENT', { ref: findNode('MultiRoot').ref }).slots).toEqual([
      { name: 'default', compiled: false, mode: null, params: [] },
      { name: 'header', compiled: false, mode: null, params: ['title', 'count'] },
    ]);
    expect(hx.ok('GET_COMPONENT', { ref: findNode('Modal').ref }).slots).toEqual([{ name: 'footer', compiled: true, mode: 'dynamic', params: null }]);
    expect(slotSpy).not.toHaveBeenCalled();
    expect(d.exposed.map((e) => e.key)).toEqual(['reset', 'count']);
    expect(val(d.exposed.find((e) => e.key === 'count')!.value)).toBe(7);
    expect(hx.ok('GET_COMPONENT', { ref: findNode('MultiRoot').ref }).exposed).toEqual([]);

    const multi = hx.ok('GET_COMPONENT', { ref: findNode('MultiRoot').ref });
    expect(multi.elements.map((e) => e.tag)).toEqual(['i', 'b']);

    const revealed = hx.ok('REVEAL_VALUE', { target: { kind: 'component', ref: node.ref, section: 'props' }, path: ['token'] });
    expect(val(revealed.value)).toBe('sekret');
  });

  it('edits a boolean prop, observes the DOM, and verifies retention (AC-04)', async () => {
    const { ref } = findNode('ToggleBox');
    const set = hx.ok('SET_COMPONENT_PROP', { ref, key: 'open', value: true });
    expect(set.status).toBe('applied_retained');
    expect(set.verified).toBe(false);
    await nextTick();
    expect(container.querySelector('section')!.className).toContain('is-open');
    const verified = hx.ok('VERIFY_COMPONENT_PROP', { ref, key: 'open' });
    expect(verified.status).toBe('applied_retained');
    expect(verified.verified).toBe(true);
    const d = hx.ok('GET_COMPONENT', { ref });
    expect(d.props.find((p) => p.key === 'open')!.override?.status).toBe('applied_retained');
  });

  it('reports when a parent overwrites the edit (AC-05)', async () => {
    const { ref } = findNode('ToggleBox');
    hx.ok('SET_COMPONENT_PROP', { ref, key: 'label', value: 'edited' });
    await nextTick();
    state.label = 'from-parent';
    await nextTick();
    const v = hx.ok('VERIFY_COMPONENT_PROP', { ref, key: 'label' });
    expect(v.status).toBe('applied_overwritten');
    expect(val(v.readback)).toBe('from-parent');
  });

  it('reports accepted-without-DOM-change when the prop is unused', async () => {
    const { ref } = findNode('ToggleBox');
    hx.ok('SET_COMPONENT_PROP', { ref, key: 'config', value: { a: 2 } });
    await nextTick();
    expect(hx.ok('VERIFY_COMPONENT_PROP', { ref, key: 'config' }).status).toBe('accepted_no_dom_change');
  });

  it('rejects invalid edits', () => {
    const { ref } = findNode('ToggleBox');
    const wrongType = hx.ok('SET_COMPONENT_PROP', { ref, key: 'open', value: 'yes' });
    expect(wrongType.status).toBe('rejected');
    expect(hx.ok('SET_COMPONENT_PROP', { ref, key: 'nope', value: 1 }).status).toBe('rejected');
    expect(hx.ok('SET_COMPONENT_PROP', { ref, key: '__proto__', value: 1 }).status).toBe('rejected');
    const polluted = JSON.parse('{"__proto__":{"x":1}}');
    expect(hx.ok('SET_COMPONENT_PROP', { ref, key: 'config', value: polluted }).status).toBe('rejected');
    expect(({} as any).x).toBeUndefined();
  });

  it('restores individual and all edits (AC-10)', async () => {
    const { ref } = findNode('ToggleBox');
    hx.ok('SET_COMPONENT_PROP', { ref, key: 'open', value: true });
    hx.ok('SET_COMPONENT_PROP', { ref, key: 'label', value: 'x' });
    await nextTick();
    const one = hx.ok('RESET_COMPONENT_PROP', { ref, key: 'open' });
    expect(one.restored[0].status).toBe('restored');
    await nextTick();
    expect(container.querySelector('section')!.className).not.toContain('is-open');
    const all = hx.ok('RESET_COMPONENT_PROP', { ref });
    expect(all.restored.map((r) => r.key)).toEqual(['label']);
    const missing = hx.call('RESET_COMPONENT_PROP', { ref, key: 'open' });
    expect(missing.ok).toBe(false);
  });

  it('maps a selected DOM element to its owning component without __vueParentComponent (AC-06)', () => {
    const deep = document.getElementById('deep')!;
    const r = hx.ok('SELECT_DOM_ELEMENT', {}, deep);
    expect(r.name).toBe('Page');
    expect(r.via).toBe('vdom');
    expect(r.path).toHaveLength(1);

    const section = container.querySelector('section')!;
    const t = hx.ok('SELECT_DOM_ELEMENT', {}, section);
    expect(t.name).toBe('ToggleBox');
    expect(t.path).toHaveLength(2);

    const modal = document.querySelector('.modal')!;
    expect(hx.ok('SELECT_DOM_ELEMENT', {}, modal).name).toBe('Modal');

    const outside = document.createElement('div');
    document.body.appendChild(outside);
    expect(hx.call('SELECT_DOM_ELEMENT', {}, outside).ok).toBe(false);
    expect(hx.call('SELECT_DOM_ELEMENT', {}, null).ok).toBe(false);
  });

  it('highlights and clears', () => {
    const { ref } = findNode('ToggleBox');
    hx.ok('HIGHLIGHT_COMPONENT', { ref, scrollIntoView: false });
    hx.ok('HIGHLIGHT_COMPONENT', { ref: null });
    expect(document.querySelector('[data-vue-nuxt-inspector-overlay]')).toBeNull();
  });

  it('returns STALE_REFERENCE for unmounted components and foreign scopes', async () => {
    const root = flatten(hx.ok('GET_COMPONENT_TREE', { defaultDepth: 10 }).roots);
    const modal = root.find((n) => n.name === 'Modal')!;
    app.unmount();
    const r = hx.call('GET_COMPONENT', { ref: modal.ref });
    expect(r).toMatchObject({ ok: false, error: { code: 'STALE_REFERENCE' } });

    const other = hx.rt.handle(JSON.stringify({ id: 1, scope: { tabId: 99, frame: 'top' }, command: 'DETECT_APPS', payload: {} }));
    expect(JSON.parse(other).result.error.code).toBe('STALE_REFERENCE');
    app = createApp(Page);
    app.mount(container);
  });

  it('detects navigation-style changes through REFRESH and invalidates the selection', async () => {
    const first = hx.ok('REFRESH', {});
    const same = hx.ok('REFRESH', { fingerprint: first.fingerprint });
    expect(same.changed).toBe(false);
    const { ref } = findNode('Modal');
    app.unmount();
    app = createApp(Page);
    app.mount(container);
    const after = hx.ok('REFRESH', { fingerprint: first.fingerprint, selected: ref });
    expect(after.selectedValid).toBe(false);
  });

  it('handles Suspense and async components', async () => {
    app.unmount();
    const Async = defineAsyncComponent(() => Promise.resolve(defineComponent({ name: 'Lazy', setup: () => () => h('u', 'lazy') })));
    const Inner = defineComponent({
      name: 'AsyncSetup',
      async setup() {
        await Promise.resolve();
        return () => h('i', 'ready');
      },
    });
    app = createApp({ name: 'Shell', render: () => h(Suspense, null, { default: () => h('div', [h(Inner), h(Async)]), fallback: () => h('p', 'loading') }) });
    app.mount(container);
    await new Promise((r) => setTimeout(r, 20));
    const names = flatten(hx.ok('GET_COMPONENT_TREE', { defaultDepth: 10 }).roots).map((n) => n.name);
    expect(names).toEqual(expect.arrayContaining(['Shell', 'AsyncSetup', 'Lazy']));
    const nodes = flatten(hx.ok('GET_COMPONENT_TREE', { defaultDepth: 10 }).roots);
    expect(nodes.find((n) => n.name === 'AsyncSetup')!.flags.suspense).toBe('resolved');
    expect(nodes.some((n) => n.flags.async)).toBe(true);
  });

  it('keeps tree traversal bounded for large trees', () => {
    app.unmount();
    const Leaf = defineComponent({ name: 'Leaf', setup: () => () => h('i') });
    app = createApp({ name: 'Big', render: () => h('div', Array.from({ length: 6000 }, (_, i) => h(Leaf, { key: i }))) });
    app.mount(container);
    const t = hx.ok('GET_COMPONENT_TREE', { defaultDepth: 5 });
    expect(t.truncated).toBe(true);
    expect(t.nodeCount).toBeLessThanOrEqual(5000);
  });

  describe('Nuxt payload', () => {
    it('reads the live payload from $nuxt (AC-07)', () => {
      const nuxt = { payload: reactive({ serverRendered: true, data: { page: { id: 1 } }, state: { count: ref(2) }, config: { public: { apiToken: 'abc' } } }) };
      app.config.globalProperties.$nuxt = nuxt;
      const r = hx.ok('GET_NUXT_PAYLOAD');
      expect(r.source).toBe('live');
      expect(r.strategy).toContain('$nuxt');
      expect(r.keys.slice(0, 4)).toEqual(['data', 'state', 'config', 'serverRendered']);
      expect(JSON.stringify(r.payload)).not.toContain('abc');
      expect(JSON.stringify(r.payload)).toContain('"redacted"');
      const nuxtDetect = hx.ok('DETECT_APPS');
      expect(nuxtDetect.apps[0]).toMatchObject({ nuxt: true, ssrHydrated: true });
      expect(nuxtDetect.capabilities.nuxtLiveContext).toBe(true);
      const reveal = hx.ok('REVEAL_VALUE', { target: { kind: 'payload' }, path: ['config', 'public', 'apiToken'] });
      expect(val(reveal.value)).toBe('abc');
    });

    it('falls back to a clearly-labelled snapshot (AC-08)', () => {
      (window as any).__NUXT__ = { config: { public: { site: 'x' }, app: { baseURL: '/' } }, serverRendered: true };
      document.body.insertAdjacentHTML(
        'beforeend',
        // devalue: root object with data -> {hello: 'world', when: Date, n: undefined}
        `<script type="application/json" id="__NUXT_DATA__">${JSON.stringify([
          { data: 1, state: 2 },
          { hello: 3, when: 4, n: -1 },
          ['Reactive', 5],
          'world',
          ['Date', '2024-01-02T00:00:00.000Z'],
          { count: 6 },
          7,
        ])}</script>`,
      );
      const r = hx.ok('GET_NUXT_PAYLOAD');
      expect(r.source).toBe('snapshot');
      expect(r.notes.join(' ')).toMatch(/not live/i);
      expect(r.keys).toEqual(expect.arrayContaining(['data', 'state', 'config', 'serverRendered']));
      const data = (r.payload as any).entries.find((e: any) => e[0] === 'data')[1];
      expect(data.entries.find((e: any) => e[0] === 'hello')[1].v).toBe('world');
      const state = (r.payload as any).entries.find((e: any) => e[0] === 'state')[1];
      expect(state.entries[0][1].v).toBe(7);
      expect(hx.ok('DETECT_APPS').diagnostics.some((d) => d.code === 'NUXT_SNAPSHOT_ONLY')).toBe(true);
    });

    it('errors when there is no payload at all', () => {
      expect(hx.call('GET_NUXT_PAYLOAD').ok).toBe(false);
    });
  });

  describe('Nuxt hooks', () => {
    it('lists hooks and listeners with timings and resolves a listener to source hints', async () => {
      const hooks = createHooks();
      function nuxtMountedProbe() {
        return 'mounted-marker-' + Math.random();
      }
      hooks.hook('app:mounted', nuxtMountedProbe);
      app.config.globalProperties.$nuxt = { payload: {}, hooks };

      const first = hx.ok('GET_NUXT_HOOKS');
      expect(first.capturedFromPageStart).toBe(false);
      expect(first.hooks.find((h) => h.name === 'app:mounted')!.listeners[0]).toMatchObject({ name: 'nuxtMountedProbe', calls: 0 });

      await hooks.callHook('app:mounted');
      const row = hx.ok('GET_NUXT_HOOKS').hooks.find((h) => h.name === 'app:mounted')!;
      expect(row.calls).toBe(1);
      expect(row.listeners[0]).toMatchObject({ calls: 1, linkable: true });

      const hints = hx.ok('GET_HOOK_SOURCE_HINTS', { id: row.listeners[0].id });
      expect(hints.name).toBe('nuxtMountedProbe');
      expect(hints.functions[0].text).toContain('mounted-marker-');

      expect(hx.ok('GET_NUXT_HOOKS', { reset: true }).hooks.find((h) => h.name === 'app:mounted')!.calls).toBe(0);
      expect(hx.call('GET_HOOK_SOURCE_HINTS', { id: 9999 }).ok).toBe(false);
    });

    it('restores the original listeners when the runtime is disposed', () => {
      const hooks = createHooks();
      const fn = () => {};
      hooks.hook('x', fn);
      app.config.globalProperties.$nuxt = { payload: {}, hooks };
      hx.ok('GET_NUXT_HOOKS');
      hx.ok('GET_NUXT_HOOKS');
      expect((hooks as any)._hooks.x[0]).not.toBe(fn);
      hx.rt.dispose();
      expect((hooks as any)._hooks.x[0]).toBe(fn);
    });

    it('reports why hooks are unavailable', () => {
      expect(hx.call('GET_NUXT_HOOKS').ok).toBe(false);
      app.config.globalProperties.$nuxt = { payload: {}, hooks: { hook() {} } };
      const r = hx.call('GET_NUXT_HOOKS');
      expect(r.ok === false && r.error.code).toBe('UNSUPPORTED');
    });
  });

  describe('console integration', () => {
    it('is opt-in and does not clobber page globals', () => {
      expect((window as any).$vni).toBeUndefined();
      (window as any).$vni = 'page-owned';
      const r = hx.ok('SET_CONSOLE_API', { enabled: true });
      expect(r.name).toBe('$vueNuxtInspector');
      expect((window as any).$vni).toBe('page-owned');
      expect(typeof (window as any).$vueNuxtInspector.payload).toBe('function');
      hx.ok('SET_CONSOLE_API', { enabled: false });
      expect((window as any).$vueNuxtInspector).toBeUndefined();
      delete (window as any).$vni;
    });
  });

  describe('GET_SOURCE_HINTS', () => {
    it('collects function text, scope ids, CSS-module classes and DOM markers', () => {
      const Hero = defineComponent({
        name: 'MieleHeroCarousel',
        __scopeId: 'data-v-1593d5c4',
        __cssModules: { $style: { heroCarousel: '_miele-hero-carousel_10nd8_1' } },
        setup: () => () => h('section', { 'data-v-1593d5c4': '', class: ['_miele-hero-carousel_10nd8_1', 'plain'], role: 'region', 'aria-label': "What's new" }),
      } as any);
      const inner = document.createElement('div');
      document.body.appendChild(inner);
      const second = createApp(Hero);
      second.mount(inner);
      try {
        const node = flatten(hx.ok('GET_COMPONENT_TREE', { defaultDepth: 10 }).roots).find((n) => n.name === 'MieleHeroCarousel')!;
        const hints = hx.ok('GET_SOURCE_HINTS', { ref: node.ref });
        expect(hints.scopeId).toBe('data-v-1593d5c4');
        expect(hints.cssModules).toEqual([['$style', 'heroCarousel', '_miele-hero-carousel_10nd8_1']]);
        expect(hints.classTokens).toEqual(['_miele-hero-carousel_10nd8_1']);
        expect(hints.dom[0]).toMatchObject({ tag: 'section', attrs: { role: 'region', 'aria-label': "What's new" } });
        const setup = hints.functions.find((f) => f.label === 'setup()')!;
        expect(setup.text).toBe(String((Hero as any).setup));
        expect(setup.complete).toBe(true);
      } finally {
        second.unmount();
      }
    });
  });
});
