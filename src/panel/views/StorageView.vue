<script setup lang="ts">
import Button from 'primevue/button';
import { computed } from 'vue';
import DataTable from 'primevue/datatable';
import Column from 'primevue/column';
import Tag from 'primevue/tag';
import { fmtBytes, fmtNum } from '../diag/format';
import { useDiag } from './useDiag';
import ProvBadge from './ProvBadge.vue';

const { d } = useDiag();
const s = computed(() => d.state.storage);
const stores = computed(() => (s.value ? [{ name: 'localStorage', v: s.value.localStorage }, { name: 'sessionStorage', v: s.value.sessionStorage }] : []));
</script>

<template>
  <div class="diag-view">
    <div class="pane-toolbar"><Button size="small" severity="secondary" class="mini" @click="d.refreshStorage()" label="Refresh" /></div>
    <div v-if="!s" class="empty">No data yet.</div>
    <template v-else>
      <div v-for="n in s.notes" :key="n" class="notice">{{ n }}</div>
      <div v-if="s.quota" class="notice">
        Origin storage estimate (all types, including IndexedDB and caches): <b>{{ fmtBytes(s.quota.usage) }}</b> of {{ fmtBytes(s.quota.quota) }} <ProvBadge p="estimated" title="navigator.storage.estimate() is deliberately imprecise" />
      </div>
      <div v-for="st in stores" :key="st.name">
        <h4>{{ st.name }} <ProvBadge :p="st.v.available ? 'measured' : 'unavailable'" /></h4>
        <p v-if="!st.v.available" class="hint pad">{{ st.v.error ?? 'Unavailable' }}</p>
        <template v-else>
          <p class="hint pad">{{ fmtNum(st.v.keys) }} keys · {{ fmtBytes(st.v.totalBytes) }} (UTF-16: (key + value length) × 2)</p>
          <DataTable :value="st.v.largest" data-key="key" size="small" striped-rows>
            <template #empty>No storage entries.</template>
            <Column field="key" header="Key"><template #body="{ data: e }"><code>{{ e.key }}</code> <Tag v-if="e.redacted" severity="secondary" value="redacted" /></template></Column>
            <Column field="bytes" header="Size" sortable><template #body="{ data: e }">{{ fmtBytes(e.bytes) }}</template></Column>
          </DataTable>
        </template>
      </div>
      <h4>Cookies <ProvBadge p="measured" /></h4>
      <p class="hint pad">Visible to the page (<code>document.cookie</code>, no HttpOnly): {{ s.cookies.visibleCount }} cookies, {{ fmtBytes(s.cookies.visibleBytes) }}.</p>
      <DataTable :value="s.cookies.names.slice(0, 30)" data-key="name" size="small" striped-rows>
        <template #empty>No visible cookies.</template>
        <Column field="name" header="Name"><template #body="{ data: c }"><code>{{ c.name }}</code> <Tag v-if="c.redacted" severity="secondary" value="redacted" /></template></Column>
        <Column field="bytes" header="Size" sortable><template #body="{ data: c }">{{ fmtBytes(c.bytes) }}</template></Column>
      </DataTable>
      <div class="row-actions pad">
        <Button size="small" severity="secondary" class="mini" @click="d.loadCookies()" label="Load all cookie metadata (incl. HttpOnly)…" />
        <span class="hint">Asks for the optional cookies permission for this site. Values are never read.</span>
      </div>
      <div v-if="d.state.cookiesError" class="notice warn">{{ d.state.cookiesError }}</div>
      <DataTable v-if="d.state.cookies" :value="d.state.cookies" size="small" striped-rows>
        <template #empty>No cookies returned.</template>
        <Column field="name" header="Name"><template #body="{ data: c }"><code>{{ c.name }}</code></template></Column>
        <Column field="domain" header="Domain" />
        <Column field="path" header="Path" />
        <Column field="bytes" header="Size" sortable><template #body="{ data: c }">{{ fmtBytes(c.bytes) }}</template></Column>
        <Column header="Flags"><template #body="{ data: c }">{{ [c.secure && 'Secure', c.httpOnly && 'HttpOnly', c.sameSite && c.sameSite !== 'unspecified' && `SameSite=${c.sameSite}`].filter(Boolean).join(' ') }}</template></Column>
        <Column header="Expires"><template #body="{ data: c }">{{ c.session ? 'session' : c.expires ? new Date(c.expires * 1000).toLocaleDateString() : '-' }}</template></Column>
      </DataTable>
    </template>
  </div>
</template>
