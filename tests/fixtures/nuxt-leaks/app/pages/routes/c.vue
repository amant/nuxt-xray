<script setup lang="ts">
defineOptions({ name: 'RouteCPage' });
</script>

<template>
  <div data-testid="route-c">
    <h1>Route C</h1>
    <ListenerLeak />
    <LargeStateWidget />
    <NuxtLink to="/routes/a" data-testid="go-a">Go to A</NuxtLink>
    <NuxtLink to="/routes/b" data-testid="go-b">Go to B</NuxtLink>
  </div>
</template>
