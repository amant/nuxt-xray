import type { Directive } from 'vue';
import { count, enter, flash, stagger } from './useMotion';

interface EnterOptions { y?: number; x?: number; delay?: number }

/** `v-enter` fades and rises an element in when it mounts. Value: optional `{ y, x, delay }`. */
export const vEnter: Directive<HTMLElement, EnterOptions | undefined> = {
  mounted(el, binding) {
    void enter(el, binding.value);
  },
};

/** `v-stagger` enters the first children one after another on mount. Value: optional child selector. */
export const vStagger: Directive<HTMLElement, string | undefined> = {
  mounted(el, binding) {
    stagger(el, binding.value);
  },
};

/**
 * `v-flash="key"` washes the element in accent colour whenever `key` changes. Add `.mount` to flash on
 * insertion too, which marks rows that arrive in a live list.
 */
export const vFlash: Directive<HTMLElement, unknown> = {
  mounted(el, binding) {
    if (binding.modifiers.mount) void flash(el);
  },
  updated(el, binding) {
    if (binding.value !== binding.oldValue) void flash(el);
  },
};

/**
 * `v-swap="key"` on a panel container animates its visible child when `key` changes, e.g. the active tab.
 * The children stay mounted and are toggled with display, so a mount hook would never fire for them.
 */
export const vSwap: Directive<HTMLElement, unknown> = {
  updated(el, binding) {
    if (binding.value === binding.oldValue) return;
    const active = [...el.children].find((c) => c instanceof HTMLElement && c.style.display !== 'none' && !c.hidden);
    void enter(active, { delay: 0 });
  },
};

/** `v-change="key"` re-enters the element whenever `key` changes, e.g. the details of a newly selected item. */
export const vChange: Directive<HTMLElement, unknown> = {
  updated(el, binding) {
    if (binding.value !== binding.oldValue) void enter(el, { y: 4 });
  },
};

interface CountValue { value: number | null | undefined; format: (n: number) => string }
interface CountState { done: boolean; to: number; cancel: () => void }
const states = new WeakMap<HTMLElement, CountState>();

/** `v-count="{ value, format }"` tweens a metric up from zero the first time it has a number. Later updates are plain text. */
export const vCount: Directive<HTMLElement, CountValue> = {
  mounted: sync,
  updated: sync,
  unmounted(el) {
    states.get(el)?.cancel();
    states.delete(el);
  },
};

function sync(el: HTMLElement, binding: { value: CountValue }) {
  const { value, format } = binding.value;
  const state = states.get(el) ?? { done: false, to: 0, cancel: () => {} };
  states.set(el, state);
  if (typeof value !== 'number' || !Number.isFinite(value)) return;
  state.to = value;
  if (state.done) return;
  state.done = true;
  state.cancel = count(el, () => state.to, format);
}
