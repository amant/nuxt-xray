<script setup lang="ts">
const data = await new Promise<{ ok: boolean }>((r) => setTimeout(() => r({ ok: true }), 50));
</script>

<template>
  <section class="async-panel">async ready: {{ data.ok }}</section>
</template>
