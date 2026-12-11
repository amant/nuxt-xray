<script setup lang="ts">
import Button from 'primevue/button';
import type { Locator, TargetRef } from '../../../shared/accessibility-protocol';
import { useA11y } from '../useA11y';

const props = defineProps<{ target: TargetRef | null; locator: Locator; label: string; component?: boolean }>();
const a = useA11y();
const { liveActions } = a;
</script>

<template>
  <span class="node-actions">
    <Button size="small" severity="secondary" class="mini" icon="pi pi-eye" label="Highlight" :aria-label="`Highlight ${props.label}`" :disabled="!liveActions || !props.target" @click="a.highlight(props.target)" />
    <Button size="small" severity="secondary" class="mini" icon="pi pi-code" label="Reveal" :aria-label="`Reveal ${props.label} in Elements`" title="Reveal in the Elements panel" :disabled="!liveActions || !props.target" @click="a.reveal(props.target)" />
    <Button size="small" severity="secondary" class="mini" icon="pi pi-copy" label="Locator" :aria-label="`Copy locator of ${props.label}`" title="Copy the shadow-aware locator" @click="a.copyLocator(props.locator)" />
    <Button
      v-if="props.component"
      size="small"
      severity="secondary"
      class="mini"
      icon="pi pi-sitemap"
      label="Component"
      :aria-label="`Open the Vue component owning ${props.label}`"
      title="Open the owning Vue component in the Inspector (Vue pages only)"
      :disabled="!liveActions || !props.target"
      @click="a.openComponent(props.target)"
    />
  </span>
</template>
