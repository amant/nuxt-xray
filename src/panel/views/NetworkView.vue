<script setup lang="ts">
import InputText from 'primevue/inputtext';
import { computed, ref } from 'vue';
import Card from 'primevue/card';
import DataTable from 'primevue/datatable';
import Column from 'primevue/column';
import Select from 'primevue/select';
import Tag from 'primevue/tag';
import { fmtBytes, fmtMs, fmtNum, fmtRate } from '../diag/format';
import type { NetType } from '../diag/network';
import { useDiag } from './useDiag';
import LineChart from './LineChart.vue';

const { d, pts } = useDiag();
const typeFilter = ref<NetType | ''>('');
const query = ref('');
const stats = computed(() => {
  void d.state.netVersion;
  return d.net.value.stats(15);
});
const list = computed(() => {
  void d.state.netVersion;
  const q = query.value.trim().toLowerCase();
  return d.net.value
    .all()
    .filter((r) => (!typeFilter.value || r.type === typeFilter.value) && (!q || r.url.toLowerCase().includes(q)))
    .slice(-300)
    .reverse();
});
const short = (u: string) => (u.length > 90 ? `${u.slice(0, 50)}…${u.slice(-35)}` : u);
</script>

<template>
  <div class="diag-view">
    <div v-if="!d.env.network" class="notice warn">The DevTools network API is not available.</div>
    <div class="cards">
      <Card class="metric-card"><template #content><div class="card-t">Requests</div><div class="card-v">{{ fmtNum(stats.count) }}</div><div class="hint">{{ stats.failed }} failed · {{ stats.cachedCount }} cached</div></template></Card>
      <Card class="metric-card"><template #content><div class="card-t">Transferred</div><div class="card-v">{{ fmtBytes(stats.transferBytes) }}</div><div class="hint">{{ fmtBytes(stats.thirdPartyBytes) }} third-party</div></template></Card>
      <Card class="metric-card"><template #content><div class="card-t">Avg rate</div><div class="card-v">{{ fmtRate(stats.avgRequestsPerSec) }}</div><div class="hint">peak concurrency {{ stats.maxConcurrent }}</div></template></Card>
      <Card class="metric-card"><template #content><div class="card-t">Third-party</div><div class="card-v">{{ fmtNum(stats.thirdPartyCount) }}</div><div class="hint">requests to other origins</div></template></Card>
    </div>
    <div class="charts">
      <LineChart title="Requests / s" :points="pts('reqPerSec')" :format="(n) => fmtRate(n)" provenance="measured" :version="d.state.tick" zero-based />
      <LineChart title="Transfer / s" :points="pts('netBytesPerSec')" :format="(n) => fmtBytes(n) + '/s'" provenance="measured" :version="d.state.tick" zero-based />
    </div>

    <div class="split-tables">
      <div>
        <h4>By type</h4>
        <DataTable :value="stats.byType" data-key="type" size="small" striped-rows>
          <template #empty>No requests yet.</template>
          <Column field="type" header="Type" sortable />
          <Column field="count" header="Requests" sortable />
          <Column field="bytes" header="Bytes" sortable><template #body="{ data: t }">{{ fmtBytes(t.bytes) }}</template></Column>
        </DataTable>
      </div>
      <div>
        <h4>By host</h4>
        <DataTable :value="stats.byHost.slice(0, 15)" data-key="host" size="small" striped-rows>
          <template #empty>No requests yet.</template>
          <Column field="host" header="Host"><template #body="{ data: h }">{{ h.host }} <Tag v-if="h.thirdParty" severity="secondary" value="3rd party" /></template></Column>
          <Column field="count" header="Requests" sortable />
          <Column field="bytes" header="Bytes" sortable><template #body="{ data: h }">{{ fmtBytes(h.bytes) }}</template></Column>
        </DataTable>
      </div>
    </div>

    <h4>Largest</h4>
    <DataTable :value="stats.largest" data-key="id" size="small" striped-rows>
      <template #empty>No requests yet.</template>
      <Column header="URL"><template #body="{ data: r }"><code :title="r.url">{{ short(r.url) }}</code></template></Column>
      <Column field="type" header="Type" />
      <Column header="Size"><template #body="{ data: r }">{{ fmtBytes(r.transferSize) }}</template></Column>
      <Column header="Time"><template #body="{ data: r }">{{ fmtMs(r.durationMs) }}</template></Column>
    </DataTable>
    <h4>Slowest</h4>
    <DataTable :value="stats.slowest" data-key="id" size="small" striped-rows>
      <template #empty>No requests yet.</template>
      <Column header="URL"><template #body="{ data: r }"><code :title="r.url">{{ short(r.url) }}</code></template></Column>
      <Column field="type" header="Type" />
      <Column header="Time"><template #body="{ data: r }">{{ fmtMs(r.durationMs) }}</template></Column>
      <Column header="Wait"><template #body="{ data: r }">{{ fmtMs(r.waitMs) }}</template></Column>
    </DataTable>
    <h4>Failed <span class="count">{{ stats.failed }}</span></h4>
    <DataTable :value="stats.failures" data-key="id" size="small" striped-rows>
      <template #empty>No failed requests.</template>
      <Column header="URL"><template #body="{ data: r }"><code :title="r.url">{{ short(r.url) }}</code></template></Column>
      <Column header="Status"><template #body="{ data: r }"><span class="error">{{ r.status || 'failed' }}</span></template></Column>
    </DataTable>
    <h4>Repeated URLs <span class="count">{{ stats.duplicates.length }}</span></h4>
    <DataTable :value="stats.duplicates.slice(0, 15)" data-key="url" size="small" striped-rows>
      <template #empty>No repeated URLs.</template>
      <Column header="URL"><template #body="{ data: x }"><code :title="x.url">{{ short(x.url) }}</code></template></Column>
      <Column field="count" header="Times" />
      <Column header="Bytes"><template #body="{ data: x }">{{ fmtBytes(x.bytes) }}</template></Column>
    </DataTable>

    <h4>Requests</h4>
    <div class="pane-toolbar">
      <Select v-model="typeFilter" :options="[{ label: 'All types', value: '' }, ...stats.byType.map((t) => ({ label: t.type, value: t.type }))]" option-label="label" option-value="value" aria-label="Type filter" />
      <InputText v-model="query" class="search" placeholder="Filter URL" aria-label="Filter URL" />
    </div>
    <DataTable :value="list" data-key="id" size="small" striped-rows>
      <template #empty>No matching requests.</template>
      <Column header="URL"><template #body="{ data: r }"><code :title="r.url">{{ short(r.url) }}</code></template></Column>
      <Column field="method" header="Method" />
      <Column field="status" header="Status" sortable><template #body="{ data: r }"><span :class="{ error: r.failed }">{{ r.status }}</span></template></Column>
      <Column field="type" header="Type" sortable />
      <Column field="transferSize" header="Size" sortable><template #body="{ data: r }">{{ fmtBytes(r.transferSize) }}</template></Column>
      <Column field="durationMs" header="Time" sortable><template #body="{ data: r }">{{ fmtMs(r.durationMs) }}</template></Column>
    </DataTable>
  </div>
</template>
