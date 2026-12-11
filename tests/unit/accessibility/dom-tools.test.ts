import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createEngine } from '../../../src/accessibility/engine';
import { buildInventory } from '../../../src/accessibility/inventory';
import { estimateTabOrder, FocusRecorder } from '../../../src/accessibility/keyboard';
import type { AxeLike } from '../../../src/accessibility/jobs';
import { Highlighter } from '../../../src/runtime/vue/highlight';
import type { A11yEngine, A11yHostEnv } from '../../../src/accessibility/types';
import { A11Y_OVERLAY_ATTR, type InventoryKind } from '../../../src/shared/accessibility-protocol';

const env: A11yHostEnv = { selected: null, inspect: null };
const refFor = () => null;
const inventory = (kind: InventoryKind, root: Element = document.documentElement) => buildInventory(kind, root, refFor);
const summary = (kind: InventoryKind) => inventory(kind).items.map((i) => [i.locator.join(' >>> '), i.name, i.flags]);

function shadowHost(id: string, html: string): HTMLElement {
  const host = document.createElement('div');
  host.id = id;
  host.attachShadow({ mode: 'open' }).innerHTML = html;
  return host;
}

beforeEach(() => {
  document.body.innerHTML = '';
});

describe('structural inventory', () => {
  it('lists headings in rendered order across shadow roots and slots, with outline flags', () => {
    document.body.innerHTML = `<h1>Shop</h1><h3>Deals</h3><h2></h2><div ${A11Y_OVERLAY_ATTR}><h2>overlay</h2></div>`;
    const host = shadowHost('card', '<h2>Shadow</h2><slot></slot>');
    host.innerHTML = '<h3>Slotted</h3>';
    document.body.append(host);
    const closed = document.createElement('div');
    closed.attachShadow({ mode: 'closed' }).innerHTML = '<h2>Closed</h2>';
    document.body.append(closed);

    expect(summary('headings')).toEqual([
      ['html > body > h1', 'Shop', []],
      ['html > body > h3', 'Deals', ['skipped-level']],
      ['html > body > h2', '', ['empty-name']],
      ['#card >>> h2', 'Shadow', []],
      ['#card > h3', 'Slotted', []],
    ]);
    expect(inventory('headings').items[3]).toMatchObject({ level: 2, inShadowRoot: true, role: 'heading' });
  });

  it('applies landmark context rules that plain role mapping misses', () => {
    document.body.innerHTML = `
      <header id="top"></header>
      <article><header id="inner"></header></article>
      <section id="plain"></section><section id="named" aria-label="Offers"></section>
      <nav id="n1"></nav><nav id="n2"></nav><main></main>`;
    expect(summary('landmarks')).toEqual([
      ['#top', '', []],
      ['#named', 'Offers', []],
      ['#n1', '', ['unnamed-duplicate']],
      ['#n2', '', ['unnamed-duplicate']],
      ['html > body > main', '', []],
    ]);
    expect(inventory('landmarks').items.map((i) => i.role)).toEqual(['banner', 'region', 'navigation', 'navigation', 'main']);
  });

  it('flags images, form labelling and ARIA references without exposing values', () => {
    document.body.innerHTML = `
      <img id="a" src="x.png"><img id="b" alt="" src="x.png"><img id="c" alt="Logo" src="x.png">
      <label for="email">Email</label><input id="email" required value="secret@example.com">
      <input id="search" placeholder="Search" value="hunter2">
      <div id="d" aria-labelledby="nowhere">x</div><button id="e" aria-hidden="true">Hidden</button>`;
    expect(summary('images')).toEqual([
      ['#a', '', ['missing-alt']],
      ['#b', '', ['decorative']],
      ['#c', 'Logo', []],
    ]);
    const forms = inventory('forms');
    expect(forms.items.map((i) => [i.locator[0], i.name, i.flags])).toEqual([
      ['#email', 'Email', ['required']],
      ['#search', expect.any(String), ['placeholder-only']],
    ]);
    expect(JSON.stringify(forms)).not.toMatch(/secret|hunter2/);
    const aria = inventory('aria').items;
    expect(aria.find((i) => i.locator[0] === '#d')?.flags).toContain('broken-reference');
    expect(aria.find((i) => i.locator[0] === '#e')?.flags).toEqual(expect.arrayContaining(['aria-hidden-focusable', 'hidden']));
  });

  it('bounds retained items while counting the total', () => {
    document.body.innerHTML = Array.from({ length: 5 }, (_, i) => `<button>b${i}</button>`).join('');
    expect(buildInventory('controls', document.body, refFor, 2)).toMatchObject({ total: 5, truncated: true, items: [{ name: 'b0' }, { name: 'b1' }] });
  });
});

describe('estimated tab order', () => {
  it('follows tabindex, radio-group, disabled, inert and shadow rules', () => {
    document.body.innerHTML = `
      <button id="first">First</button>
      <a id="pos" href="#" tabindex="2">Positive</a>
      <input type="radio" name="g" id="r1"><input type="radio" name="g" id="r2" checked>
      <button disabled>Off</button><div inert><button>Inert</button></div>
      <span tabindex="-1">Skip</span>
      <div ${A11Y_OVERLAY_ATTR}><button>Overlay</button></div>`;
    document.body.append(shadowHost('host', '<button>In shadow</button>'));
    const { stops } = estimateTabOrder(document.documentElement, refFor, 'none');
    expect(stops.map((s) => [s.index, s.locator.join(' >>> '), s.positiveTabIndex])).toEqual([
      [1, '#pos', true],
      [2, '#first', false],
      [3, '#r2', false],
      [4, '#host >>> button', false],
    ]);
    const scoped = estimateTabOrder(document.getElementById('host')!, refFor, 'none');
    expect(scoped.stops.map((s) => s.name)).toEqual(['In shadow']);
  });
});

describe('focus recording', () => {
  it('records user focus changes with their estimated position and stops cleanly', () => {
    document.body.innerHTML = '<button id="a">A</button><button id="b">B</button><input id="c" value="secret">';
    const [a, b, c] = ['a', 'b', 'c'].map((id) => document.getElementById(id) as HTMLElement);
    const index = new Map<Element, number>([[a!, 1], [b!, 2]]);
    const rec = new FocusRecorder({ refFor, releaseRefs: () => {}, estimatedIndex: (el) => index.get(el) ?? null, limit: 2 });

    rec.start();
    b!.focus();
    a!.focus();
    c!.dispatchEvent(new FocusEvent('focusin', { bubbles: true })); // synthetic: ignored
    c!.focus();
    const r = rec.read(0);
    expect(r).toMatchObject({ active: true, dropped: 1 });
    expect(r.records.map((x) => [x.seq, x.locator[0], x.estimatedIndex])).toEqual([
      [2, '#a', 1],
      [3, '#c', null],
    ]);
    expect(rec.read(2).records.map((x) => x.seq)).toEqual([3]);
    expect(JSON.stringify(r)).not.toContain('secret');

    expect(rec.stop().active).toBe(false);
    b!.focus();
    expect(rec.read(0).records).toHaveLength(2);
  });
});

describe('engine DOM tools lifecycle', () => {
  let engine: A11yEngine;
  const axe: AxeLike = { version: 't', getRules: () => [], run: () => new Promise(() => {}) };

  beforeEach(() => {
    // jsdom has no layout; give every element a box so visibility checks and overlays work.
    vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue([new DOMRect(0, 0, 10, 10)] as unknown as DOMRectList);
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(5, 6, 10, 10));
    engine = createEngine({ generation: 'g1', componentOf: () => null }, axe);
    document.body.innerHTML = '<h1>T</h1><button id="a">A</button><button id="b" tabindex="3">B</button>';
  });
  afterEach(() => {
    engine.dispose();
    vi.restoreAllMocks();
  });

  const overlayEls = () => document.querySelectorAll(`[${A11Y_OVERLAY_ATTR}]`);

  it('draws non-interactive tab-order overlays and removes them before scans', () => {
    expect(() => engine.handle('A11Y_HIGHLIGHT', { mode: 'tab-order' }, env)).toThrow(/tab order/);
    const order = engine.handle('A11Y_TAB_ORDER', {}, env);
    expect(order.stops.map((s) => s.locator[0])).toEqual(['#b', '#a']);
    expect(engine.handle('A11Y_HIGHLIGHT', { mode: 'tab-order' }, env)).toEqual({ shown: 2, capped: false, missing: 0 });
    const container = document.querySelector(`[${A11Y_OVERLAY_ATTR}]`) as HTMLElement;
    expect(container.getAttribute('aria-hidden')).toBe('true');
    expect(container.style.pointerEvents).toBe('none');
    expect(container.textContent).toBe('1 · tabindex>02');

    // Overlays never appear in inventories.
    expect(engine.handle('A11Y_INVENTORY', { kind: 'controls' }, env).total).toBe(2);
    engine.handle('A11Y_SCAN_START', { options: { preset: 'wcag22-aa', bestPractices: false, stateLabel: null }, target: { kind: 'page' } }, env);
    expect(overlayEls()).toHaveLength(0);
  });

  it('reports stale finding targets as missing and rejects a stale scroll target', () => {
    const { items } = engine.handle('A11Y_INVENTORY', { kind: 'controls' }, env);
    const [a, b] = items.map((i) => i.target!);
    document.getElementById('b')!.remove();
    expect(engine.handle('A11Y_HIGHLIGHT', { mode: 'targets', targets: [a!, b!, 'g0:1'] }, env)).toEqual({ shown: 1, capped: false, missing: 2 });
    expect(() => engine.handle('A11Y_HIGHLIGHT', { mode: 'targets', scrollTo: b }, env)).toThrow(/no longer in the page/);
    expect(() => engine.handle('A11Y_HIGHLIGHT', { mode: 'flash' as never }, env)).toThrow(/overlay mode/);
    expect(() => engine.handle('A11Y_INVENTORY', { kind: 'tables' as never }, env)).toThrow(/inventory kind/);
    expect(engine.handle('A11Y_CLEAR_OVERLAYS', {}, env)).toEqual({ cleared: true });
    expect(overlayEls()).toHaveLength(0);
  });

  it('on lease expiry removes overlays and focus listeners and invalidates references', () => {
    const removeSpy = vi.spyOn(document, 'removeEventListener');
    const { items } = engine.handle('A11Y_INVENTORY', { kind: 'controls' }, env);
    engine.handle('A11Y_HIGHLIGHT', { mode: 'targets', targets: [items[0]!.target!] }, env);
    engine.handle('A11Y_FOCUS_START', {}, env);
    expect(() => engine.handle('A11Y_FOCUS_READ', { since: -1 }, env)).toThrow(/since/);

    engine.idle();
    expect(overlayEls()).toHaveLength(0);
    expect(removeSpy).toHaveBeenCalledWith('focusin', expect.any(Function), true);
    expect(engine.handle('A11Y_FOCUS_READ', {}, env)).toMatchObject({ active: false, records: [] });
    expect(() => engine.handle('A11Y_REVEAL', { target: items[0]!.target! }, env)).toThrow(/released/);
    // The engine stays usable for the next lease.
    expect(engine.handle('A11Y_INVENTORY', { kind: 'headings' }, env).total).toBe(1);
  });
});

describe('Inspector highlighter on the shared overlay primitive', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('keeps its labelled, self-removing component box', () => {
    vi.useFakeTimers();
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 40, 100, 50));
    const el = document.createElement('div');
    document.body.append(el);
    const instance = { type: { name: 'ProductCard' }, subTree: { type: 'div', shapeFlag: 1, el } };

    expect(new Highlighter().show(instance, false)).toBe(1);
    const box = document.querySelector('[data-vue-nuxt-inspector-overlay]') as HTMLElement;
    expect(box.getAttribute('aria-hidden')).toBe('true');
    expect(box.style).toMatchObject({ position: 'fixed', left: '10px', top: '40px', width: '100px', height: '50px', pointerEvents: 'none' });
    expect(box.textContent).toBe('<ProductCard>');
    vi.advanceTimersByTime(4000);
    expect(document.querySelector('[data-vue-nuxt-inspector-overlay]')).toBeNull();
  });

  it('draws margin, padding and content layers with their values', () => {
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(50, 50, 200, 100));
    const el = document.createElement('div');
    el.style.margin = '20px';
    el.style.padding = '10px 30px';
    document.body.append(el);
    const instance = { type: { name: 'Card' }, subTree: { type: 'div', shapeFlag: 1, el } };

    const hl = new Highlighter();
    hl.show(instance, false, true);
    const boxes = [...document.querySelectorAll<HTMLElement>('[data-vue-nuxt-inspector-overlay]')];
    // 4 margin bands + border/padding box + content box + info tooltip
    expect(boxes).toHaveLength(7);
    expect(boxes[0]!.style).toMatchObject({ left: '30px', top: '30px', width: '240px', height: '20px' });
    expect(boxes[5]!.style).toMatchObject({ left: '80px', top: '60px', width: '140px', height: '80px' });
    expect(boxes[6]!.textContent).toContain('margin   20 20 20 20');
    expect(boxes[6]!.textContent).toContain('padding  10 30 10 30');
    hl.clear();
  });
});
