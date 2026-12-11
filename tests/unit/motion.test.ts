import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, nextTick, ref, withDirectives } from 'vue';
import { vCount } from '../../src/panel/motion/directives';
import { canAnimate, enter, play, prefersReducedMotion } from '../../src/panel/motion/useMotion';

const proto = Element.prototype as unknown as { animate?: unknown };

// The helper caches its MediaQueryList, so one stable object is shared and toggled per test.
let reduce = false;
const query = { get matches() { return reduce; }, media: '' };
beforeEach(() => {
  reduce = false;
  vi.stubGlobal('matchMedia', () => query);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete proto.animate;
  document.body.innerHTML = '';
});

describe('motion helpers', () => {
  it('do nothing where Web Animations are missing', async () => {
    const el = document.createElement('div');
    expect(canAnimate(el)).toBe(false);
    await expect(enter(el)).resolves.toBeUndefined();
    expect(el.style.opacity).toBe('');
  });

  it('read prefers-reduced-motion live and skip transform-only animation under it', async () => {
    const animate = vi.fn();
    proto.animate = animate;
    expect(prefersReducedMotion()).toBe(false);
    reduce = true;
    expect(prefersReducedMotion()).toBe(true);
    await play(document.createElement('div'), { transform: ['translateY(6px)', 'none'] });
    expect(animate).not.toHaveBeenCalled();
  });
});

describe('v-count', () => {
  let frames: FrameRequestCallback[];
  beforeEach(() => {
    frames = [];
    proto.animate = () => ({});
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb));
    vi.stubGlobal('cancelAnimationFrame', () => {});
  });

  function mount() {
    const value = ref<number | null>(null);
    const format = (n: number) => `${Math.round(n)} req`;
    const Host = defineComponent({
      setup: () => () => withDirectives(h('div', { id: 'v' }, value.value === null ? 'n/a' : format(value.value)), [[vCount, { value: value.value, format }]]),
    });
    const target = document.createElement('div');
    document.body.appendChild(target);
    createApp(Host).mount(target);
    return { value, el: () => document.getElementById('v')! };
  }

  it('waits for a number, tweens up from zero once, then stays plain text', async () => {
    const { value, el } = mount();
    expect(frames).toHaveLength(0);
    expect(el().textContent).toBe('n/a');

    vi.spyOn(performance, 'now').mockReturnValue(0);
    value.value = 40;
    await nextTick();
    expect(frames).toHaveLength(1);
    frames.shift()!(0);
    expect(el().textContent).toBe('0 req');
    frames.shift()!(10_000);
    expect(el().textContent).toBe('40 req');

    value.value = 90;
    await nextTick();
    expect(frames).toHaveLength(0);
    expect(el().textContent).toBe('90 req');
  });

  it('does not tween under reduced motion', async () => {
    reduce = true;
    const { value, el } = mount();
    value.value = 40;
    await nextTick();
    expect(frames).toHaveLength(0);
    expect(el().textContent).toBe('40 req');
  });
});
