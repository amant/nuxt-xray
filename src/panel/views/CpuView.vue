<script setup lang="ts">
import { computed } from 'vue';
import DataTable from 'primevue/datatable';
import Column from 'primevue/column';
import { fmtMs, fmtPct, fmtTime } from '../diag/format';
import { useDiag } from './useDiag';
import LineChart from './LineChart.vue';

const { d, pts, markers } = useDiag();
const deep = computed(() => d.state.debugger.status === 'on');
const tasks = computed(() => {
  void d.state.tick;
  return d.state.events.filter((e) => e.kind === 'longtask' || e.kind === 'cpu-spike').slice(-100).reverse();
});
const lt = computed(() => d.state.sample?.longTasks ?? null);
</script>

<template>
  <div class="diag-view">
    <div class="charts">
      <LineChart :title="deep ? 'Main-thread busy %' : 'Long-task busy % (proxy)'" :points="pts('cpuBusy')" :format="(n) => fmtPct(n)" :provenance="deep ? 'measured' : 'inferred'" :markers="markers()" :version="d.state.tick" zero-based />
      <LineChart title="Long-task time per sample" :points="pts('longTaskMs')" :format="(n) => fmtMs(n)" provenance="measured" :markers="markers()" :version="d.state.tick" zero-based note="PerformanceObserver longtask" />
    </div>
    <p v-if="!d.state.capabilities?.longTasks" class="hint pad">The Long Tasks API is not available here, so only task timing from deep inspection can be shown.</p>
    <p v-if="lt" class="hint pad">Last interval: {{ lt.count }} long task(s), max {{ fmtMs(lt.maxMs) }}.</p>
    <h4>Long tasks and spikes</h4>
    <DataTable :value="tasks" data-key="seq" size="small" striped-rows>
      <template #empty>None recorded.</template>
      <Column field="t" header="Time" sortable><template #body="{ data: e }">{{ fmtTime(e.t) }}</template></Column>
      <Column field="kind" header="Kind" />
      <Column field="label" header="Detail" />
    </DataTable>
  </div>
</template>
