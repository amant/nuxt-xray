<script setup lang="ts">
import { PROVENANCE_LABEL, type Provenance } from '../../shared/measure';
import Tag from 'primevue/tag';

defineProps<{ p: Provenance; title?: string }>();

const HELP: Record<Provenance, string> = {
  measured: 'Reported directly by a browser API.',
  estimated: 'Computed with a heuristic; treat as approximate.',
  inferred: 'Derived from other measurements; may be wrong.',
  unavailable: 'Not available in this context.',
};
</script>

<template>
  <Tag class="prov" :class="p" :severity="p === 'measured' ? 'success' : p === 'estimated' ? 'warn' : p === 'inferred' ? 'info' : 'secondary'" :title="title ?? HELP[p]" :value="PROVENANCE_LABEL[p]" />
</template>
