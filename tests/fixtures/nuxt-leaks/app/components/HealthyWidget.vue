<script setup lang="ts">
import { computed, onMounted, onScopeDispose, onUnmounted, reactive, ref, watch, watchEffect } from 'vue';

defineOptions({ name: 'HealthyWidget' });

const count = ref(0);
const state = reactive({ label: 'healthy', items: [1, 2, 3] });
const doubled = computed(() => count.value * 2);
const log = ref<string[]>([]);

const stopWatch = watch(count, (value) => {
  log.value = [...log.value.slice(-4), `count=${value}`];
});
const stopEffect = watchEffect(() => {
  state.label = `healthy (${doubled.value})`;
});

let timer: ReturnType<typeof setInterval> | undefined;
const onResize = () => {
  state.items = [...state.items];
};
onMounted(() => {
  timer = setInterval(() => {
    count.value += 1;
  }, 1000);
  window.addEventListener('resize', onResize);
});

function release() {
  if (timer) clearInterval(timer);
  window.removeEventListener('resize', onResize);
  stopWatch();
  stopEffect();
}
onScopeDispose(release);
onUnmounted(release);
</script>

<template>
  <div class="healthy-widget" data-testid="healthy-widget">
    <span>{{ state.label }}</span>
    <button type="button" @click="count++">inc</button>
    <small>{{ log.length }} log entries</small>
  </div>
</template>
