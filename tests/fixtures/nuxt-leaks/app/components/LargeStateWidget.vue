<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue';

defineOptions({ name: 'LargeStateWidget' });

const rows = ref(
  Array.from({ length: 50_000 }, (_, i) => ({ id: i, name: `row-${i}`, value: Math.random(), meta: { group: i % 13, even: i % 2 === 0 } })),
);
const count = computed(() => rows.value.length);

// Released on unmount so nothing is retained afterwards.
onBeforeUnmount(() => {
  rows.value = [];
});
</script>

<template>
  <div class="large-state" data-testid="large-state-widget">
    LargeStateWidget ({{ count }} rows)
  </div>
</template>
