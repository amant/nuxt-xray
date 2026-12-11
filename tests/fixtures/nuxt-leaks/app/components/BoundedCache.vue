<script lang="ts">
const MAX_ENTRIES = 5;
// Legitimate LRU cache: capped, so repeated mounts evict old entries.
const cache = new Map<string, { id: string; data: number[] }>();

function getCached(key: string) {
  const hit = cache.get(key);
  if (hit) {
    cache.delete(key);
    cache.set(key, hit);
    return hit;
  }
  const entry = { id: key, data: Array.from({ length: 6_250 }, (_, i) => i + Math.random()) };
  cache.set(key, entry);
  while (cache.size > MAX_ENTRIES) {
    cache.delete(cache.keys().next().value as string);
  }
  return entry;
}

let counter = 0;
</script>

<script setup lang="ts">
defineOptions({ name: 'BoundedCache' });

const entry = getCached(`key-${counter++ % 8}`);
</script>

<template>
  <div class="bounded-cache" data-testid="bounded-cache-widget">
    BoundedCache ({{ entry.id }}, {{ entry.data.length }} items)
  </div>
</template>
