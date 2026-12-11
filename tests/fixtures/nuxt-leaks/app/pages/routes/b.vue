<script setup lang="ts">
defineOptions({ name: 'RouteBPage' });
</script>

<template>
  <div data-testid="route-b">
    <h1>Route B</h1>
    <ListenerLeak />
    <BoundedCache />
    <NuxtLink to="/routes/a" data-testid="go-a">Go to A</NuxtLink>
    <NuxtLink to="/routes/c" data-testid="go-c">Go to C</NuxtLink>
  </div>
</template>
