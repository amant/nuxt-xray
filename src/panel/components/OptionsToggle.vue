<script setup lang="ts">
import Button from 'primevue/button';

/** Trigger for an inline options region (see OptionsRegion). The summary keeps non-default settings visible while closed. */
defineProps<{ label: string; controls: string; summary?: string; icon?: string }>();
const open = defineModel<boolean>('open', { required: true });
</script>

<template>
  <Button
    :id="`${controls}-trigger`"
    size="small"
    severity="secondary"
    :outlined="!open"
    class="options-toggle"
    :aria-expanded="open"
    :aria-controls="controls"
    @click="open = !open"
    @keydown.esc="open && (open = false)"
  >
    <i v-if="icon" class="pi" :class="icon" aria-hidden="true" />
    <span>{{ label }}</span>
    <span v-if="summary" class="options-summary">{{ summary }}</span>
    <i class="pi pi-chevron-down options-chevron" :class="{ open }" aria-hidden="true" />
  </Button>
</template>
