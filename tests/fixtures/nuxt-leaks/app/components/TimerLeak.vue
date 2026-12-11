<script setup lang="ts">
import { onMounted, ref } from 'vue';

defineOptions({ name: 'TimerLeak' });

const payload = ref<number[]>(Array.from({ length: 12_500 }, (_, i) => i + Math.random()));
const ticks = ref(0);

onMounted(() => {
  // Intentionally never cleared: the callback retains `payload` and `ticks`.
  setInterval(() => {
    ticks.value += payload.value.length > 0 ? 1 : 0;
  }, 1000);
});
</script>

<template>
  <div class="timer-leak" data-testid="timer-leak-widget">
    TimerLeak ({{ payload.length }} items, {{ ticks }} ticks)
  </div>
</template>
