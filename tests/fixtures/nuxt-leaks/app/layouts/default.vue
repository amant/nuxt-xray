<script setup lang="ts">
defineOptions({ name: 'DefaultLayout' });
</script>

<template>
  <div class="layout">
    <nav>
      <NuxtLink to="/" data-testid="nav-home">Home</NuxtLink>
      <NuxtLink to="/leaks" data-testid="nav-leaks">Leaks</NuxtLink>
      <NuxtLink to="/spa/leaks" data-testid="nav-spa-leaks">SPA leaks</NuxtLink>
      <NuxtLink to="/routes/a" data-testid="nav-route-a">Route A</NuxtLink>
    </nav>
    <main>
      <slot />
    </main>
  </div>
</template>

<style>
nav { display: flex; gap: 12px; margin-bottom: 16px; }
body { font-family: sans-serif; }
</style>
