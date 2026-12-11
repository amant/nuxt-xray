<script setup lang="ts">
import Button from 'primevue/button';
import { ref } from 'vue';
import Checkbox from 'primevue/checkbox';
import Panel from 'primevue/panel';
import { buildReport, exportReport, type ReportFormat } from '../diag/report';
import { useDiag } from './useDiag';

const { d } = useDiag();
const stripQueries = ref(true);
const includeRequests = ref(false);
const preview = ref('');

function opts() {
  return { stripQueries: stripQueries.value, includeRequests: includeRequests.value };
}
function save(format: ReportFormat) {
  const r = exportReport(d, format, opts());
  d.env.download(r.filename, r.mime, r.content);
}
function show() {
  const r = buildReport(d, opts());
  preview.value = `${r.summary.risk.toUpperCase()}: ${r.summary.headline}`;
}
</script>

<template>
  <div class="diag-view report-view">
    <Panel header="Export diagnostics">
    <p class="hint">Reports are generated locally. Storage and cookie values are never included.</p>
    <div class="row-actions pad">
      <label class="check"><Checkbox v-model="stripQueries" binary aria-label="Remove URL query strings" /><span>Remove URL query strings</span></label>
      <label class="check"><Checkbox v-model="includeRequests" binary aria-label="Include every network request" /><span>Include every network request (URL, status, size, timing)</span></label>
    </div>
    <div class="row-actions pad">
      <Button size="small" severity="primary" class="primary" @click="save('json')" label="Export JSON" />
      <Button size="small" severity="secondary" @click="save('html')" label="Export HTML" />
      <Button size="small" severity="secondary" @click="save('csv')" label="Export CSV" />
      <Button size="small" severity="secondary" class="mini" @click="show" label="Preview headline" />
    </div>
    <p v-if="preview" class="pad">{{ preview }}</p>
    </Panel>
  </div>
</template>
