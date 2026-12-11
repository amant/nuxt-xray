<script setup lang="ts">
import type { InvestigationResult } from '../diag/leakEngine';
import Panel from 'primevue/panel';
import Tag from 'primevue/tag';

withDefaults(defineProps<{ result: InvestigationResult; limit?: number }>(), { limit: 100 });
</script>

<template>
  <div>
    <div v-for="n in result.notes" :key="n" class="notice">{{ n }}</div>
    <p v-if="!result.findings.length" class="hint pad">No retention evidence found in {{ result.cycles }} observation(s).</p>
    <Panel v-for="f in result.findings.slice(0, limit)" :key="f.scope + f.subject" class="finding" :class="`risk-${f.risk}`">
      <template #header>
        <b>{{ f.subject }}</b>
        <Tag :severity="f.risk === 'high' ? 'danger' : f.risk === 'medium' ? 'warn' : f.risk === 'low' ? 'success' : 'secondary'" :value="`${f.risk} risk`" />
        <Tag severity="secondary" :value="`${f.confidence} confidence`" />
        <Tag severity="secondary" :value="f.scope" />
      </template>
      <p>{{ f.summary }}</p>
      <ul>
        <li v-for="s in f.signals" :key="s.id"><b>{{ s.id }} · {{ s.title }}</b> <span v-if="s.strong" class="prov measured" title="Verified after garbage collection or by a heap snapshot">verified</span>: {{ s.evidence }}</li>
      </ul>
      <p v-if="f.nextSteps.length" class="hint">Next: {{ f.nextSteps.join(' ') }}</p>
    </Panel>
  </div>
</template>
