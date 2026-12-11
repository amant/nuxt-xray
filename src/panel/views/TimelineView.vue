<script setup lang="ts">
import Button from 'primevue/button';
import InputText from 'primevue/inputtext';
import { computed, ref } from 'vue';
import DataTable from 'primevue/datatable';
import Column from 'primevue/column';
import Select from 'primevue/select';
import Tag from 'primevue/tag';
import { fmtTime } from '../diag/format';
import { useDiag } from './useDiag';

const { d } = useDiag();
const kind = ref('');
const label = ref('');
const events = computed(() => {
  void d.state.tick;
  return d.state.events.filter((e) => !kind.value || e.kind === kind.value).slice(-500).reverse();
});
const kinds = computed(() => [...new Set(d.state.events.map((e) => e.kind))].sort());
function mark() {
  d.addMarker(label.value.trim());
  label.value = '';
}
</script>

<template>
  <div class="diag-view">
    <div class="pane-toolbar">
      <Select v-model="kind" :options="[{ label: 'All events', value: '' }, ...kinds.map((value) => ({ label: value, value }))]" option-label="label" option-value="value" aria-label="Event kind" />
      <InputText v-model="label" class="search" placeholder="Marker label, e.g. 'opened cart'" aria-label="Marker label" @keydown.enter="mark" />
      <Button size="small" severity="secondary" class="mini" @click="mark" label="Add marker" />
    </div>
    <DataTable :value="events" size="small" striped-rows>
      <template #empty>No events yet.</template>
      <Column field="t" header="Time" sortable><template #body="{ data: e }">{{ fmtTime(e.t) }}</template></Column>
      <Column field="kind" header="Kind" sortable><template #body="{ data: e }"><Tag severity="secondary" :value="e.kind" /></template></Column>
      <Column field="label" header="Event" />
      <Column field="detail" header="Detail"><template #body="{ data: e }"><span class="hint">{{ e.detail ?? '' }}</span></template></Column>
    </DataTable>
  </div>
</template>
