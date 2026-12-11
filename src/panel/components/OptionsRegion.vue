<script setup lang="ts">
import { nextTick } from 'vue';
import Reveal from '../motion/Reveal.vue';

/**
 * Inline region opened by an OptionsToggle with the same `id`. It stays mounted while closed so in-progress
 * input (and its blur/apply handlers) is never lost, and it sits in the flow instead of covering results.
 */
const props = defineProps<{ id: string; label: string }>();
const open = defineModel<boolean>('open', { required: true });

async function close() {
  open.value = false;
  await nextTick();
  document.getElementById(`${props.id}-trigger`)?.focus();
}
</script>

<template>
  <Reveal>
    <div v-show="open" :id="id" class="options-region" role="region" :aria-label="label" @keydown.esc.stop="close">
      <slot />
      <button type="button" class="vbtn options-close" :aria-label="`Close ${label.toLowerCase()}`" @click="close"><i class="pi pi-times" aria-hidden="true" /></button>
    </div>
  </Reveal>
</template>
