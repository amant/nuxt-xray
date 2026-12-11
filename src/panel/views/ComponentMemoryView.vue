<script setup lang="ts">
import Button from 'primevue/button';
import InputText from 'primevue/inputtext';
import { computed, ref } from 'vue';
import DataTable from 'primevue/datatable';
import Column from 'primevue/column';
import Tag from 'primevue/tag';
import { fmtBytes, fmtNum, fmtTime } from '../diag/format';
import { useDiag } from './useDiag';
import ProvBadge from './ProvBadge.vue';

const { d } = useDiag();
const filter = ref('');
const selected = ref<string | null>(null);

const inv = computed(() => {
  void d.state.tick;
  return d.state.inventory;
});
const rows = computed(() => {
  const i = inv.value;
  if (!i) return [];
  const fp = new Map((i.footprints ?? []).map((f) => [f.key, f]));
  const q = filter.value.trim().toLowerCase();
  return i.components
    .filter((c) => !q || c.name.toLowerCase().includes(q))
    .map((c) => ({ ...c, lingering: c.detached + c.unmounted + c.suspectedRetained + c.retainedAfterGc, footprint: fp.get(c.key)?.ownedBytes ?? null, fp: fp.get(c.key) ?? null }));
});
const instances = computed(() => (inv.value && selected.value ? inv.value.instances.filter((x) => x.name === selected.value).slice(0, 200) : []));
const selectedRow = computed(() => rows.value.find((row) => row.name === selected.value) ?? null);
const STATUS_SEVERITY: Record<string, 'success' | 'secondary' | 'danger' | 'warn' | 'info'> = { active: 'success', collected: 'secondary', 'retained-after-gc': 'danger', 'suspected-retained': 'warn', unmounted: 'info', detached: 'info' };
</script>

<template>
  <div class="diag-view">
    <div class="pane-toolbar">
      <InputText v-model="filter" class="search" placeholder="Filter components" aria-label="Filter components" />
      <Button size="small" severity="secondary" class="mini" @click="d.refreshInventory(false)" label="Rescan" />
      <Button size="small" severity="secondary" class="mini" :disabled="d.state.footprintBusy" title="Walks props, attrs and setup state of every instance. Can take a moment on large apps." @click="d.refreshInventory(true)" :label="(d.state.footprintBusy ? 'Estimating…' : 'Estimate owned state size')" />
    </div>
    <div v-if="!inv" class="empty">No inventory yet. Start monitoring or press Rescan.</div>
    <template v-else>
      <div v-if="!inv.accessible" class="notice warn">No component instances are reachable in this page (no accessible Vue app). Component metrics are unavailable.</div>
      <div v-for="n in inv.notes" :key="n" class="notice">{{ n }}</div>
      <div class="notice">
        <b>Size is an estimate.</b> "Owned state" approximates the JavaScript props/attrs/setup state only this component reaches. Shared objects are counted once as shared and never
        added to a component. It is not retained size - use a heap snapshot for that. <ProvBadge p="estimated" />
      </div>
      <DataTable :value="rows" data-key="key" size="small" striped-rows sort-field="lingering" :sort-order="-1"
        selection-mode="single" :selection="selectedRow" :meta-key-selection="false"
        @row-select="selected = $event.data.name" @row-unselect="selected = null">
        <template #empty>No components.</template>
        <Column field="name" header="Component" sortable><template #body="{ data: c }"><span :class="{ anon: c.anonymous }">{{ c.name }}</span></template></Column>
        <Column field="active" header="Active" sortable><template #body="{ data: c }">{{ fmtNum(c.active) }}</template></Column>
        <Column field="totalObserved" header="Observed" sortable><template #body="{ data: c }">{{ fmtNum(c.totalObserved) }}<span v-if="c.preexisting" class="hint" title="Already mounted when monitoring started"> ({{ c.preexisting }} pre)</span></template></Column>
        <Column field="lingering" header="Lingering" sortable><template #body="{ data: c }"><span :class="{ 'risk-medium': c.lingering > 0 }">{{ fmtNum(c.lingering) }}</span></template></Column>
        <Column field="retainedAfterGc" header="Retained after GC" sortable><template #body="{ data: c }"><span :class="{ 'risk-high': c.retainedAfterGc > 0 }">{{ fmtNum(c.retainedAfterGc) }}</span></template></Column>
        <Column field="effects" header="Effects" sortable><template #body="{ data: c }">{{ fmtNum(c.effects) }}</template></Column>
        <Column field="domNodes" header="DOM nodes" sortable><template #body="{ data: c }">{{ fmtNum(c.domNodes) }}</template></Column>
        <Column field="footprint" header="Owned state (est.)" sortable>
          <template #body="{ data: c }">
            <template v-if="c.fp">{{ fmtBytes(c.fp.ownedBytes) }}<span v-if="c.fp.extrapolated || c.fp.truncated" class="hint" title="Sampled or capped; a lower bound"> ≥</span><span v-if="c.fp.sharedBytes" class="hint"> (+{{ fmtBytes(c.fp.sharedBytes) }} shared)</span></template>
            <span v-else class="hint">-</span>
          </template>
        </Column>
      </DataTable>
      <p v-if="inv.footprints && inv.sharedTotalBytes !== null" class="hint pad">Shared objects across components: {{ fmtBytes(inv.sharedTotalBytes) }} (estimated, counted once).</p>
      <template v-if="selected">
        <h4>Instances of {{ selected }}</h4>
        <DataTable :value="instances" data-key="id" size="small" striped-rows>
          <template #empty>No tracked instances (only a bounded sample of active instances is listed).</template>
          <Column field="id" header="Id" />
          <Column field="status" header="Status"><template #body="{ data: i }"><Tag :severity="STATUS_SEVERITY[i.status]" :value="i.status" /></template></Column>
          <Column field="parentName" header="Parent"><template #body="{ data: i }">{{ i.parentName ?? '-' }}</template></Column>
          <Column field="firstSeen" header="First seen"><template #body="{ data: i }">{{ fmtTime(i.firstSeen) }} <span class="hint">({{ i.mountEvidence }})</span></template></Column>
          <Column field="unmountedAt" header="Unmounted"><template #body="{ data: i }">{{ i.unmountedAt ? fmtTime(i.unmountedAt) : '-' }}</template></Column>
          <Column field="unmountEvidence" header="Evidence"><template #body="{ data: i }">{{ i.unmountEvidence ?? '-' }}</template></Column>
          <Column field="domNodes" header="DOM" />
          <Column field="effects" header="Effects" />
        </DataTable>
      </template>
    </template>
  </div>
</template>
