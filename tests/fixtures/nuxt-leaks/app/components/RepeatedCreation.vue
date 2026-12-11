<script lang="ts">
import type { ComponentInternalInstance } from 'vue';

// Module-level registry: every creation is retained forever.
const retained: Array<{ instance: ComponentInternalInstance | null; data: number[] }> = [];
</script>

<script setup lang="ts">
import { getCurrentInstance } from 'vue';

defineOptions({ name: 'RepeatedCreation' });

retained.push({
  instance: getCurrentInstance(),
  data: Array.from({ length: 6_250 }, (_, i) => i + Math.random()),
});
const created = retained.length;
</script>

<template>
  <div class="repeated-creation" data-testid="repeated-creation-widget">
    RepeatedCreation (instance #{{ created }})
  </div>
</template>
