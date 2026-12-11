import { animate } from 'motion/mini';
import { COUNT_DURATION, DURATION, EASE_OUT, OFFSET, REDUCED_MAX_DURATION, STAGGER, STAGGER_CAP } from './tokens';

type Keyframes = Record<string, string | number | Array<string | number>>;

export interface PlayOptions {
  duration?: number;
  delay?: number;
  ease?: readonly number[];
}

let reducedQuery: MediaQueryList | null | undefined;
/** Read live so an OS setting change applies to the next animation without a reload. */
export function prefersReducedMotion(): boolean {
  if (reducedQuery === undefined) {
    reducedQuery = typeof window !== 'undefined' && window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
  }
  return !!reducedQuery?.matches;
}

/** False where there is nothing to animate with: no Web Animations (jsdom) or a hidden document. */
export function canAnimate(el: Element | null | undefined): el is HTMLElement {
  return !!el && typeof el.animate === 'function' && typeof document !== 'undefined' && document.visibilityState !== 'hidden';
}

const kebab = (key: string) => key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

/**
 * Runs keyframes on an element and clears the inline styles the animation commits afterwards, so the
 * stylesheet (hover, selected, toast positioning) keeps control. Resolves when finished or cancelled.
 */
export function play(el: Element | null | undefined, keyframes: Keyframes, options: PlayOptions = {}): Promise<void> {
  if (!canAnimate(el)) return Promise.resolve();
  let frames = keyframes;
  let duration = options.duration ?? DURATION.base;
  let delay = options.delay ?? 0;
  if (prefersReducedMotion()) {
    frames = Object.fromEntries(Object.entries(keyframes).filter(([key]) => key === 'opacity'));
    if (!Object.keys(frames).length) return Promise.resolve();
    duration = Math.min(duration, REDUCED_MAX_DURATION);
    delay = Math.min(delay, REDUCED_MAX_DURATION);
  }
  const style = el.style;
  return new Promise<void>((resolve) => {
    const finish = () => {
      for (const key of Object.keys(frames)) style.removeProperty(kebab(key));
      resolve();
    };
    try {
      const controls = animate(el, frames as never, { duration, delay, ease: (options.ease ?? EASE_OUT) as never });
      controls.then(finish, finish);
    } catch {
      finish();
    }
  });
}

export function enter(el: Element | null | undefined, options: PlayOptions & { y?: number; x?: number } = {}) {
  const { y = OFFSET, x = 0, ...rest } = options;
  const transform = x || y ? [`translate(${x}px, ${y}px)`, 'translate(0px, 0px)'] : undefined;
  return play(el, { opacity: [0, 1], ...(transform ? { transform } : {}) }, rest);
}

export function leave(el: Element | null | undefined, options: PlayOptions & { y?: number } = {}) {
  const { y = OFFSET * 0.6, ...rest } = options;
  return play(el, { opacity: [1, 0], transform: ['translateY(0px)', `translateY(${y}px)`] }, { duration: DURATION.fast, ...rest });
}

/** A brief accent wash that settles back to whatever background the element normally has. */
export function flash(el: Element | null | undefined) {
  return play(el, { backgroundColor: ['color-mix(in srgb, var(--accent) 24%, transparent)', 'color-mix(in srgb, var(--accent) 0%, transparent)'] }, { duration: 0.7 });
}

/** Children of `parent` enter one after another; anything past the cap joins the last step. */
export function stagger(parent: Element | null | undefined, selector?: string) {
  if (!canAnimate(parent) || prefersReducedMotion()) return;
  const items = selector ? parent.querySelectorAll(selector) : parent.children;
  for (let i = 0; i < items.length; i++) void enter(items[i], { delay: Math.min(i, STAGGER_CAP) * STAGGER });
}

/** Tweens text from 0 to a number. `to` is re-read each frame so a refresh during the tween is not lost. */
export function count(el: HTMLElement, to: () => number, format: (n: number) => string): () => void {
  if (!canAnimate(el) || prefersReducedMotion()) return () => {};
  let frame = 0;
  const start = performance.now();
  const step = (now: number) => {
    const t = Math.min(1, (now - start) / (COUNT_DURATION * 1000));
    const eased = 1 - Math.pow(1 - t, 3);
    el.textContent = format(to() * eased);
    frame = t < 1 ? requestAnimationFrame(step) : 0;
  };
  frame = requestAnimationFrame(step);
  return () => {
    if (frame) cancelAnimationFrame(frame);
  };
}
