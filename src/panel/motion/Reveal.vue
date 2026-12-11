<script setup lang="ts">
import { DURATION } from './tokens';
import { canAnimate, enter, leave, play } from './useMotion';

/**
 * Animates its single child in and out, for both v-if and v-show. `height` kind (default) opens and closes a
 * disclosure; `fade` kind only fades and nudges, for content whose neighbours should not reflow smoothly.
 */
const props = withDefaults(defineProps<{ kind?: 'height' | 'fade'; appear?: boolean }>(), { kind: 'height', appear: false });

function onEnter(el: Element, done: () => void) {
  if (props.kind === 'fade' || !canAnimate(el)) {
    void enter(el).then(done);
    return;
  }
  const target = el as HTMLElement;
  const height = target.scrollHeight;
  target.style.overflow = 'hidden';
  void play(target, { height: ['0px', `${height}px`], opacity: [0, 1] }, { duration: DURATION.base }).then(() => {
    target.style.removeProperty('overflow');
    done();
  });
}

function onLeave(el: Element, done: () => void) {
  if (props.kind === 'fade' || !canAnimate(el)) {
    void leave(el).then(done);
    return;
  }
  const target = el as HTMLElement;
  const height = target.offsetHeight;
  target.style.overflow = 'hidden';
  void play(target, { height: [`${height}px`, '0px'], opacity: [1, 0] }, { duration: DURATION.fast }).then(() => {
    target.style.removeProperty('overflow');
    done();
  });
}
</script>

<template>
  <Transition :css="false" :appear="appear" @enter="onEnter" @leave="onLeave"><slot /></Transition>
</template>
