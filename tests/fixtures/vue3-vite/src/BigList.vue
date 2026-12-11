<script setup lang="ts">
import BigItem from './BigItem.vue';
defineProps<{ count: number }>();
</script>

<template>
  <ul class="big"><BigItem v-for="n in count" :key="n" :n="n" /></ul>
</template>
