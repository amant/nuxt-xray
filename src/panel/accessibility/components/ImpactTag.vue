<script setup lang="ts">
import Tag from 'primevue/tag';
import type { Impact } from '../../../shared/accessibility-protocol';

defineProps<{ impact: Impact }>();
const SEVERITY: Record<Impact, string> = { critical: 'danger', serious: 'warn', moderate: 'info', minor: 'secondary', unknown: 'contrast' };
const LABEL: Record<Impact, string> = { critical: 'Critical', serious: 'Serious', moderate: 'Moderate', minor: 'Minor', unknown: 'Unknown impact' };
const ICON: Record<Impact, string> = { critical: 'pi pi-times-circle', serious: 'pi pi-exclamation-triangle', moderate: 'pi pi-exclamation-circle', minor: 'pi pi-info-circle', unknown: 'pi pi-question-circle' };
</script>

<template>
  <Tag class="impact-tag" :severity="SEVERITY[impact]" :icon="ICON[impact]" :value="LABEL[impact]" />
</template>
