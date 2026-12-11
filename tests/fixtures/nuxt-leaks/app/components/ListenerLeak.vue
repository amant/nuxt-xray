<script setup lang="ts">
import { onMounted, ref } from 'vue';

defineOptions({ name: 'ListenerLeak' });

const payload = ref<number[]>(Array.from({ length: 12_500 }, (_, i) => i + Math.random()));
const hits = ref(0);

onMounted(() => {
  // Intentionally never removed: the closure retains `payload` and the component state.
  window.addEventListener('resize', () => {
    hits.value += payload.value.length > 0 ? 1 : 0;
  });
  window.addEventListener('keydown', () => {
    hits.value += payload.value[0] ? 1 : 0;
  });
});
</script>

<template>
  <div class="listener-leak" data-testid="listener-leak-widget">
    ListenerLeak ({{ payload.length }} items, {{ hits }} hits)
  </div>
</template>
