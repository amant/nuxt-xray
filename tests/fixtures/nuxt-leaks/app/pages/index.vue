<script setup lang="ts">
defineOptions({ name: 'IndexPage' });
</script>

<template>
  <div>
    <h1>Nuxt leaks fixture</h1>
    <HealthyWidget />
    <ul>
      <li><NuxtLink to="/leaks" data-testid="link-leaks">SSR scenario lab</NuxtLink></li>
      <li><NuxtLink to="/spa/leaks" data-testid="link-spa-leaks">SPA scenario lab</NuxtLink></li>
      <li><NuxtLink to="/routes/a" data-testid="link-route-a">Route transitions</NuxtLink></li>
    </ul>
  </div>
</template>
