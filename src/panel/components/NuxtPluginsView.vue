<script setup lang="ts">
import { vEnter, vStagger } from '../motion/directives';
import Button from 'primevue/button';
import Column from 'primevue/column';
import DataTable from 'primevue/datatable';
import InputText from 'primevue/inputtext';
import Tag from 'primevue/tag';
import { computed, inject } from 'vue';
import type { NuxtPluginInfo } from '../../shared/sw-protocol';
import { diagKey, storeKey } from '../viewerContext';

const store = inject(storeKey)!;
const diag = inject(diagKey, null);

const result = computed(() => store.plugins.value);

const rows = computed(() => {
  const q = store.state.pluginsSearch.trim().toLowerCase();
  return (result.value?.plugins ?? []).filter((p) => !q || p.name.toLowerCase().includes(q) || p.dependsOn.some((d) => d.toLowerCase().includes(q)));
});

const envText = (p: NuxtPluginInfo) => (p.env ? Object.entries(p.env).map(([k, v]) => `${k}: ${v}`).join(', ') : '');
const sourceTitle = (p: NuxtPluginInfo) =>
  p.location
    ? `Open ${p.location.url.split('/').pop()}:${p.location.line} in Sources`
    : p.text
      ? 'Find this function in the loaded bundles and open it in Sources'
      : 'No source location or text is available for this plugin';

async function enableAndRead() {
  if (diag && (await diag.enableDeep())) await store.loadPlugins();
}
</script>

<template>
  <div v-enter class="plugins">
    <div class="pane-toolbar">
      <InputText v-model="store.state.pluginsSearch" class="search" type="search" aria-label="Search plugins" placeholder="Search plugin names" />
      <Button
        size="small"
        severity="secondary"
        icon="pi pi-refresh"
        label="Refresh plugins"
        title="Read the Nuxt plugins again"
        :loading="store.state.pluginsLoading"
        :disabled="store.state.pluginsNeedDebugger"
        @click="store.loadPlugins()"
      />
      <Tag v-if="result" severity="info" :value="`${result.plugins.length} plugin${result.plugins.length === 1 ? '' : 's'}`" />
    </div>

    <div v-if="store.state.pluginsNeedDebugger" class="empty" role="status">
      Nuxt does not keep its plugin list, so plugins are found through deep inspection (chrome.debugger). Chrome shows a debugging banner while it is on.
      <Button v-if="diag" size="small" severity="secondary" icon="pi pi-search" label="Enable deep inspection" @click="enableAndRead()" />
    </div>
    <div v-else-if="store.state.pluginsError" class="empty" role="status">{{ store.state.pluginsError }}</div>
    <template v-else-if="result">
      <div v-if="result.truncated" class="notice warn" role="status">Only the first plugins are listed because of internal limits.</div>
      <p class="hint hooks-note">
        Listed alphabetically; the startup order is not recoverable. Only plugins written as <code>defineNuxtPlugin({ … })</code> objects can be found; plain
        <code>defineNuxtPlugin(fn)</code> plugins are not tagged by Nuxt, and plugins from chunks that are not loaded yet are missing.
      </p>
      <DataTable v-stagger="'tbody > tr'" :value="rows" data-key="id" size="small" striped-rows class="plugins-table" :pt="{ root: { 'aria-label': 'Nuxt plugins' } }">
        <template #empty>{{ result.plugins.length ? 'No plugin matches the search.' : 'No object-syntax Nuxt plugin was found on this page.' }}</template>
        <Column field="name" header="Plugin" sortable><template #body="{ data: p }"><code>{{ p.name }}</code></template></Column>
        <Column field="parallel" header="Parallel"><template #body="{ data: p }">{{ p.parallel ? 'yes' : '' }}</template></Column>
        <Column header="Depends on"><template #body="{ data: p }">{{ p.dependsOn.join(', ') }}</template></Column>
        <Column header="Hooks"><template #body="{ data: p }">{{ p.registersHooks ? 'yes' : '' }}</template></Column>
        <Column header="Env"><template #body="{ data: p }">{{ envText(p) }}</template></Column>
        <Column header="Source">
          <template #body="{ data: p }">
            <Button
              size="small"
              severity="secondary"
              icon="pi pi-external-link"
              label="Open"
              :aria-label="`Open source of plugin ${p.name}`"
              :title="sourceTitle(p)"
              :disabled="(!p.location && !p.text) || store.state.pluginSourceBusy !== null"
              :loading="store.state.pluginSourceBusy === p.id"
              @click="store.revealPluginSource(p)"
            />
          </template>
        </Column>
      </DataTable>
    </template>
    <div v-else class="empty">{{ store.state.pluginsLoading ? 'Reading Nuxt plugins…' : 'No plugins read yet.' }}</div>
  </div>
</template>
