<script setup lang="ts">
defineOptions({ name: 'RouteAPage' });
</script>

<template>
  <div data-testid="route-a">
    <h1>Route A</h1>
    <ListenerLeak />
    <HealthyWidget />
    <NuxtLink to="/routes/b" data-testid="go-b">Go to B</NuxtLink>
    <NuxtLink to="/routes/c" data-testid="go-c">Go to C</NuxtLink>
  </div>
</template>
