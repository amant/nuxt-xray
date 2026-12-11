<script setup lang="ts">
import { computed, inject, provide } from 'vue';
import type { RevealTarget } from '../../shared/protocol';
import { formatPath, storeKey, viewerKey } from '../viewerContext';

const props = defineProps<{ target: RevealTarget; prefix: string }>();
const store = inject(storeKey)!;
const empty = computed(() => new Set<string>());

provide(viewerKey, {
  changed: empty,
  matches: empty,
  ancestors: empty,
  searching: computed(() => false),
  autoExpandDepth: 0,
  resolve: (path) => store.resolveValue(props.target, path),
  copy: async (text, what) => {
    await store.copy(text);
    store.toast(`Copied ${what}`);
  },
  formatPath: (path) => formatPath(props.prefix, path),
});
</script>

<template>
  <slot />
</template>
