<script lang="ts">
// Module-level references keep removed DOM subtrees alive.
// Both the roots and every child element are retained.
const detached: HTMLElement[] = [];
let subtrees = 0;
</script>

<script setup lang="ts">
import { onMounted, ref } from 'vue';

defineOptions({ name: 'DetachedDomLeak' });

const host = ref<HTMLElement | null>(null);
const retainedCount = ref(0);

onMounted(() => {
  const root = document.createElement('div');
  for (let i = 0; i < 200; i++) {
    const el = document.createElement('span');
    el.textContent = `detached-${i}-${'x'.repeat(200)}`;
    root.appendChild(el);
    detached.push(el);
  }
  host.value?.appendChild(root);
  host.value?.removeChild(root);
  detached.push(root);
  retainedCount.value = ++subtrees;
});
</script>

<template>
  <div ref="host" class="detached-dom" data-testid="detached-dom-widget">
    DetachedDomLeak ({{ retainedCount }} detached subtrees retained)
  </div>
</template>
