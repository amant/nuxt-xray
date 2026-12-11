<script setup lang="ts">
import Button from 'primevue/button';
import InputText from 'primevue/inputtext';
import { computed, inject, provide, ref, shallowRef, watch } from 'vue';
import Checkbox from 'primevue/checkbox';
import { formatPath, storeKey, viewerKey } from '../viewerContext';
import ValueNode from './ValueNode.vue';
import Tag from 'primevue/tag';
import SelectButton from 'primevue/selectbutton';
import NuxtHooksView from './NuxtHooksView.vue';
import NuxtPluginsView from './NuxtPluginsView.vue';
import type { PayloadView } from '../store';
import { vEnter } from '../motion/directives';

const store = inject(storeKey)!;
const expansionRequest = shallowRef<{ expanded: boolean } | null>(null);
// Bumping the key remounts the tree in its requested state, far cheaper than toggling thousands of nodes in place.
const treeKey = ref(0);

function expandAll(expanded: boolean) {
  expansionRequest.value = { expanded };
  treeKey.value++;
}

watch(() => store.state.payloadSearch, () => {
  expansionRequest.value = null;
  treeKey.value++;
});

provide(viewerKey, {
  changed: computed(() => store.state.changed),
  matches: computed(() => store.searchResult.value.matches),
  ancestors: computed(() => store.searchResult.value.ancestors),
  searching: computed(() => !!store.state.payloadSearch.trim()),
  autoExpandDepth: 1,
  expansionRequest,
  resolve: (path) => store.resolveValue({ kind: 'payload' }, path),
  copy: async (text, what) => {
    await store.copy(text);
    store.toast(`Copied ${what}`);
  },
  formatPath: (path) => formatPath('payload', path),
});

const p = computed(() => store.state.payload);
const searching = computed(() => !!store.state.payloadSearch.trim());

const sections = computed(() => {
  const root = store.payloadRoot.value;
  if (!root || root.t !== 'object' || !root.entries) return [];
  const map = new Map(root.entries);
  return (p.value?.keys ?? []).map((k) => ({ key: k, value: map.get(k)! })).filter((s) => s.value);
});
const views: { label: string; value: PayloadView }[] = [
  { label: 'Payload', value: 'payload' },
  { label: 'Hooks', value: 'hooks' },
  { label: 'Plugins', value: 'plugins' },
];
const noMatches = computed(() => searching.value && !!sections.value.length && !store.searchResult.value.matches.size);
</script>

<template>
  <div class="payload">
    <div class="payload-views">
      <SelectButton
        :model-value="store.state.payloadView"
        :options="views"
        option-label="label"
        option-value="value"
        :allow-empty="false"
        aria-label="Nuxt data view"
        @update:model-value="(v: PayloadView) => v && store.setPayloadView(v)"
      />
    </div>

    <NuxtHooksView v-if="store.state.payloadView === 'hooks'" />
    <NuxtPluginsView v-else-if="store.state.payloadView === 'plugins'" />
    <template v-else>
      <div v-enter class="pane-toolbar">
        <InputText v-model="store.state.payloadSearch" class="search" type="search" aria-label="Search payload" placeholder="Search property names and values" />
        <Button size="small" severity="secondary" icon="pi pi-angle-double-down" title="Expand all" aria-label="Expand all" :disabled="!sections.length" @click="expandAll(true)" />
        <Button size="small" severity="secondary" icon="pi pi-angle-double-up" title="Collapse all" aria-label="Collapse all" :disabled="!sections.length" @click="expandAll(false)" />
        <Tag
          v-if="p"
          :severity="p.source === 'snapshot' ? 'warn' : 'info'"
          :value="p.source === 'snapshot' ? 'Source: SSR snapshot' : 'Source: live payload'"
          :title="p.source === 'snapshot' ? 'Serialized hydration data; it does not change' : 'useNuxtApp().payload read from the running app'"
        />
        <Button size="small" severity="secondary" icon="pi pi-refresh" title="Read the Nuxt payload again (the header Refresh updates every tab)" @click="store.loadPayload()" label="Refresh payload" />
        <label v-if="p?.source !== 'snapshot'" class="check" title="Poll the live payload every second">
          <Checkbox v-model="store.state.liveRefresh" binary aria-label="Live refresh" @change="store.updateTimers()" />
          <span>Live refresh</span>
        </label>
      </div>

      <div v-if="p && p.source === 'snapshot'" class="notice warn">
        Showing the serialized SSR hydration data (read-only snapshot). Values changed after hydration, and anything fetched on the client, are not reflected.
        <div v-for="n in p.notes.slice(1)" :key="n">{{ n }}</div>
      </div>

      <div v-if="store.state.payloadError" class="empty">{{ store.state.payloadError }}</div>
      <div v-else-if="!p" class="empty">No Nuxt payload loaded. This page may not be a Nuxt app; use <b>Refresh payload</b> after it finishes loading.</div>
      <div v-else-if="!sections.length" class="empty">The Nuxt payload is empty.</div>
      <div v-else-if="noMatches" class="empty" role="status">
        No payload property matches “{{ store.state.payloadSearch.trim() }}”.
        <button type="button" class="link-button" @click="store.state.payloadSearch = ''">Clear search</button>
      </div>

      <div v-if="p" v-enter class="payload-body">
        <section v-for="s in sections" :key="`${treeKey}:${s.key}`" class="payload-section">
          <ValueNode :name="s.key" :value="s.value" :path="[s.key]" :depth="0" />
        </section>
      </div>
    </template>
  </div>
</template>
