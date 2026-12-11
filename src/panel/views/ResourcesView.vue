<script setup lang="ts">
import Button from 'primevue/button';
import { computed } from 'vue';
import DataTable from 'primevue/datatable';
import Column from 'primevue/column';
import { fmtBytes, fmtMs, fmtNum } from '../diag/format';
import { redactUrl } from '../../shared/redact';
import { useDiag } from './useDiag';
import ProvBadge from './ProvBadge.vue';

const { d } = useDiag();
const r = computed(() => d.state.resources);
const short = (u: string) => {
  const s = redactUrl(u);
  return s.length > 90 ? `${s.slice(0, 50)}…${s.slice(-35)}` : s;
};
const oversized = computed(() => r.value?.images.filter((i) => i.oversized) ?? []);
const videoRows = computed(() => r.value?.videos.map((v) => ({
  ...v,
  bufferedLabel: v.buffered.map(([a, b]) => `${a.toFixed(0)}-${b.toFixed(0)}s`).join(', ') || '-',
})) ?? []);
</script>

<template>
  <div class="diag-view">
    <div class="pane-toolbar"><Button size="small" severity="secondary" class="mini" @click="d.refreshResources()" label="Refresh" /><span class="hint">Resource Timing and DOM data. Cross-origin sizes are hidden by the browser unless the server sends Timing-Allow-Origin.</span></div>
    <div v-if="!r" class="empty">No data yet.</div>
    <template v-else>
      <div v-for="n in r.notes" :key="n" class="notice">{{ n }}</div>
      <h4>By category <ProvBadge p="measured" /></h4>
      <DataTable :value="r.categories" data-key="category" size="small" striped-rows>
        <template #empty>No resources recorded.</template>
        <Column field="category" header="Category" />
        <Column field="count" header="Count" sortable />
        <Column field="transferBytes" header="Transfer" sortable><template #body="{ data: c }">{{ fmtBytes(c.transferBytes) }}</template></Column>
        <Column field="encodedBytes" header="Encoded" sortable><template #body="{ data: c }">{{ fmtBytes(c.encodedBytes) }}</template></Column>
        <Column field="decodedBytes" header="Decoded" sortable><template #body="{ data: c }">{{ fmtBytes(c.decodedBytes) }}</template></Column>
        <Column field="sizeUnknown" header="Size hidden" />
        <Column field="cached" header="Cached" />
      </DataTable>
      <p class="hint pad">Long tasks since load: {{ r.longTasksTotal.count }} ({{ fmtMs(r.longTasksTotal.busyMs) }}). Fonts: {{ r.fonts.loaded }} loaded / {{ r.fonts.faces }} faces ({{ r.fonts.families.join(', ') || 'none' }}).</p>

      <h4>Images <span class="count">{{ r.imageElements }}</span></h4>
      <DataTable v-if="oversized.length" :value="oversized.slice(0, 25)" size="small" striped-rows>
        <Column header="Oversized images"><template #body="{ data: i }"><code>{{ short(i.url) }}</code></template></Column>
        <Column header="Natural"><template #body="{ data: i }">{{ i.naturalWidth }}×{{ i.naturalHeight }}</template></Column>
        <Column header="Rendered"><template #body="{ data: i }">{{ i.renderedWidth }}×{{ i.renderedHeight }}</template></Column>
        <Column header="Decoded (est.)"><template #body="{ data: i }">{{ fmtBytes(i.decodedBytesEstimate) }}</template></Column>
      </DataTable>
      <p v-else class="hint pad">No oversized images detected.</p>

      <h4>Scripts <span class="count">{{ r.scripts.length }}</span></h4>
      <DataTable :value="r.scripts.slice(0, 60)" size="small" striped-rows>
        <template #empty>No scripts recorded.</template>
        <Column header="Script"><template #body="{ data: s }"><code>{{ s.inline ? '(inline)' : short(s.url) }}</code></template></Column>
        <Column header="Mode"><template #body="{ data: s }">{{ [s.module && 'module', s.async && 'async', s.defer && 'defer'].filter(Boolean).join(' ') || 'blocking' }}</template></Column>
        <Column header="Transfer"><template #body="{ data: s }">{{ fmtBytes(s.transferBytes) }}</template></Column>
        <Column header="Decoded"><template #body="{ data: s }">{{ fmtBytes(s.decodedBytes) }}</template></Column>
      </DataTable>

      <h4>Stylesheets <span class="count">{{ r.stylesheets.length }}</span></h4>
      <DataTable :value="r.stylesheets.slice(0, 40)" size="small" striped-rows>
        <template #empty>No stylesheets recorded.</template>
        <Column header="Stylesheet"><template #body="{ data: s }"><code>{{ s.inline ? '(inline)' : short(s.url) }}</code></template></Column>
        <Column header="Rules"><template #body="{ data: s }">{{ s.accessible ? fmtNum(s.rules) : 'cross-origin' }}</template></Column>
        <Column header="Transfer"><template #body="{ data: s }">{{ fmtBytes(s.transferBytes) }}</template></Column>
      </DataTable>

      <template v-if="r.videos.length">
        <h4>Video <span class="count">{{ r.videos.length }}</span></h4>
        <DataTable :value="videoRows" size="small" striped-rows>
          <Column header="Source"><template #body="{ data: v }"><code>{{ short(v.src) }}</code></template></Column>
          <Column header="Resolution"><template #body="{ data: v }">{{ v.videoWidth }}×{{ v.videoHeight }}</template></Column>
          <Column header="Paused"><template #body="{ data: v }">{{ v.paused ? 'yes' : 'no' }}</template></Column>
          <Column field="bufferedLabel" header="Buffered" />
        </DataTable>
      </template>
      <p v-if="r.truncated" class="hint pad">Lists are truncated.</p>
    </template>
  </div>
</template>
