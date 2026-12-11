<script setup lang="ts">
import { ref } from 'vue';

defineProps<{ product: { title: string; price: number; token: string; tags: string[] }; featured: boolean; label: string }>();
const clicks = ref(0);
function reset() { clicks.value = 0; }
defineExpose({ clicks, reset });
</script>

<template>
  <article class="card" :data-featured="featured" @click="clicks++">
    <h2 class="card-title">{{ product.title }}</h2>
    <span class="badge-featured" v-if="featured">FEATURED</span>
    <span class="clicks">{{ clicks }}</span>
    <small>{{ label }}</small>
  </article>
</template>

<style scoped>
.card { border: 1px solid #ccc; }
</style>
