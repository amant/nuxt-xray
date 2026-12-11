<script setup lang="ts">
import Button from 'primevue/button';
import Checkbox from 'primevue/checkbox';
import Column from 'primevue/column';
import DataTable from 'primevue/datatable';
import InputText from 'primevue/inputtext';
import Tag from 'primevue/tag';
import { computed, inject, ref } from 'vue';
import type { NuxtHookListener } from '../../shared/protocol';
import { fmtDuration, fmtNum } from '../diag/format';
import { diagKey, storeKey } from '../viewerContext';
import { vEnter, vFlash, vStagger } from '../motion/directives';

const store = inject(storeKey)!;
const diag = inject(diagKey, null);
const expandedRows = ref<Record<string, boolean>>({});

const h = computed(() => store.hooks.value);

const rows = computed(() => {
  const q = store.state.hooksSearch.trim().toLowerCase();
  return (h.value?.hooks ?? [])
    .filter((r) => (!store.state.hooksOnlyCalled || r.calls > 0 || r.listeners.some((l) => l.calls > 0)))
    .filter((r) => !q || r.name.toLowerCase().includes(q) || r.listeners.some((l) => l.name.toLowerCase().includes(q)))
    .map((r) => ({
      name: r.name,
      registered: r.listeners.filter((l) => !l.removed).length,
      calls: r.calls,
      totalMs: r.totalMs,
      avgMs: r.calls ? r.totalMs / r.calls : 0,
      maxMs: r.maxMs,
      lastMs: r.lastMs,
      listeners: r.listeners,
    }));
});

const totals = computed(() => {
  const list = h.value?.hooks ?? [];
  return {
    hooks: list.length,
    listeners: list.reduce((n, r) => n + r.listeners.filter((l) => !l.removed).length, 0),
    calls: list.reduce((n, r) => n + r.calls, 0),
  };
});

const plural = (n: number, word: string) => `${fmtNum(n)} ${word}${n === 1 ? '' : 's'}`;
const avg = (l: NuxtHookListener) => (l.calls ? l.totalMs / l.calls : 0);
const instrumented = computed(() => !!diag?.state.debugger.instrumented);
</script>

<template>
  <div v-enter class="hooks">
    <div class="pane-toolbar">
      <InputText v-model="store.state.hooksSearch" class="search" type="search" aria-label="Search hooks" placeholder="Search hook or listener names" />
      <label class="check" title="Hide hooks that were registered but never called">
        <Checkbox v-model="store.state.hooksOnlyCalled" binary aria-label="Only hooks that ran" />
        <span>Only hooks that ran</span>
      </label>
      <Button size="small" severity="secondary" icon="pi pi-refresh" label="Refresh hooks" title="Read the hooks again" @click="store.loadHooks()" />
      <Button size="small" severity="secondary" icon="pi pi-eraser" label="Reset counters" title="Zero all calls and durations; listeners stay registered" :disabled="!h" @click="store.loadHooks(true)" />
      <label class="check" title="Poll the hooks every second">
        <Checkbox v-model="store.state.liveRefresh" binary aria-label="Live refresh" @change="store.updateTimers()" />
        <span>Live refresh</span>
      </label>
      <Tag v-if="h" severity="info" :value="`${plural(totals.hooks, 'hook')} · ${plural(totals.listeners, 'listener')} · ${plural(totals.calls, 'call')}`" />
    </div>

    <div v-if="store.state.hooksError" class="empty" role="status">{{ store.state.hooksError }}</div>
    <template v-else-if="h">
      <div v-if="!h.capturedFromPageStart" class="notice" role="status">
        Counting began when this view was first opened, so hooks that ran during startup (such as <code>app:created</code> and <code>app:mounted</code>) are not included.
        <template v-if="diag">
          <Button
            size="small"
            severity="secondary"
            :label="instrumented ? 'Reload again with instrumentation' : 'Reload with instrumentation'"
            title="Reloads the page with a script that starts monitoring before the first hook runs. Needs deep inspection (chrome.debugger)."
            @click="diag.setInstrumentation(true)"
          />
        </template>
      </div>
      <div v-if="h.truncated" class="notice warn" role="status">Some hooks or listeners were not tracked because of internal limits.</div>
      <p class="hint hooks-note">
        Durations are wall-clock: an async listener includes the time it spends waiting. A hook's duration spans all of its listeners.
      </p>

      <DataTable
        v-model:expanded-rows="expandedRows"
        :value="rows"
        data-key="name"
        size="small"
        striped-rows
        sort-field="totalMs"
        :sort-order="-1"
        v-stagger="'tbody > tr'"
        class="hooks-table"
      >
        <template #empty>No hook matches the current filter.</template>
        <Column expander style="width: 3rem" />
        <Column field="name" header="Hook" sortable><template #body="{ data: r }"><code>{{ r.name }}</code></template></Column>
        <Column field="registered" header="Listeners" sortable />
        <Column field="calls" header="Calls" sortable><template #body="{ data: r }"><span v-flash="r.calls">{{ r.calls }}</span></template></Column>
        <Column field="totalMs" header="Total" sortable><template #body="{ data: r }">{{ fmtDuration(r.totalMs) }}</template></Column>
        <Column field="avgMs" header="Avg" sortable><template #body="{ data: r }">{{ fmtDuration(r.avgMs) }}</template></Column>
        <Column field="maxMs" header="Max" sortable><template #body="{ data: r }">{{ fmtDuration(r.maxMs) }}</template></Column>
        <Column field="lastMs" header="Last" sortable><template #body="{ data: r }">{{ fmtDuration(r.lastMs) }}</template></Column>
        <template #expansion="{ data: r }">
          <div class="hook-listeners">
            <div v-if="!r.listeners.length" class="hint">No listener has been registered for this hook.</div>
            <DataTable v-else :value="r.listeners" data-key="id" size="small" :pt="{ root: { 'aria-label': `Listeners of ${r.name}` } }">
              <Column header="Listener">
                <template #body="{ data: l }">
                  <code class="listener-name">{{ l.name }}</code>
                  <Tag v-if="l.removed" severity="secondary" value="removed" />
                  <div class="hint listener-preview" :title="l.preview">{{ l.preview }}</div>
                </template>
              </Column>
              <Column header="Calls"><template #body="{ data: l }">{{ fmtNum(l.calls) }}</template></Column>
              <Column header="Total"><template #body="{ data: l }">{{ fmtDuration(l.totalMs) }}</template></Column>
              <Column header="Avg"><template #body="{ data: l }">{{ fmtDuration(avg(l)) }}</template></Column>
              <Column header="Max"><template #body="{ data: l }">{{ fmtDuration(l.maxMs) }}</template></Column>
              <Column header="Errors"><template #body="{ data: l }"><span :class="{ error: l.errors }">{{ fmtNum(l.errors) }}</span></template></Column>
              <Column header="Source">
                <template #body="{ data: l }">
                  <Button
                    size="small"
                    severity="secondary"
                    icon="pi pi-external-link"
                    label="Open"
                    :aria-label="`Open source of ${l.name} in ${r.name}`"
                    :title="l.linkable ? 'Find this function in the loaded bundles and open it in Sources' : 'No source text is available for this function'"
                    :disabled="!l.linkable || store.state.hookSourceBusy !== null"
                    :loading="store.state.hookSourceBusy === l.id"
                    @click="store.revealHookSource(l.id)"
                  />
                </template>
              </Column>
            </DataTable>
          </div>
        </template>
      </DataTable>
    </template>
    <div v-else class="empty">Reading Nuxt hooks…</div>
  </div>
</template>
