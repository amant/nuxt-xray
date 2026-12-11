<script setup lang="ts">
import { defineAsyncComponent, inject, onBeforeUnmount, ref, watch } from 'vue';
import Select from 'primevue/select';
import Button from 'primevue/button';
import Checkbox from 'primevue/checkbox';
import Message from 'primevue/message';
import Tabs from 'primevue/tabs';
import TabList from 'primevue/tablist';
import PrimeTab from 'primevue/tab';
import TabPanels from 'primevue/tabpanels';
import TabPanel from 'primevue/tabpanel';
import ToggleSwitch from 'primevue/toggleswitch';
import type { Tab } from './store';
import { a11yKey, diagKey, gtmKey, storeKey } from './viewerContext';
import ComponentsView from './components/ComponentsView.vue';
import DiagnosticsView from './components/DiagnosticsView.vue';
import PayloadView from './components/PayloadView.vue';
import DiagPanel from './views/DiagPanel.vue';
import AccessibilityPanel from './views/AccessibilityPanel.vue';
import GtmPanel from './views/GtmPanel.vue';
import Reveal from './motion/Reveal.vue';
import { vSwap } from './motion/directives';

const TreeView = defineAsyncComponent(() => import('./treeview/TreeView.vue'));
const store = inject(storeKey)!;
const diag = inject(diagKey, null);
const a11y = inject(a11yKey, null);
const gtm = inject(gtmKey, null);
const tabs: { id: Tab; label: string }[] = [
  { id: 'components', label: 'Inspector' },
  { id: 'payload', label: 'Nuxt' },
  { id: 'performance', label: 'Performance' },
  { id: 'accessibility', label: 'Accessibility' },
  { id: 'gtm', label: 'GTM' },
  { id: 'treeview', label: 'TreeView' },
  { id: 'diagnostics', label: 'Runtime info' },
];
// On very narrow docks seven tabs force sideways scrolling, so the current workspace becomes a labelled switcher.
const compact = ref(false);
const narrowQuery = typeof window !== 'undefined' && window.matchMedia ? window.matchMedia('(max-width: 439px)') : null;
const syncCompact = () => { compact.value = !!narrowQuery?.matches; };
syncCompact();
narrowQuery?.addEventListener?.('change', syncCompact);
onBeforeUnmount(() => narrowQuery?.removeEventListener?.('change', syncCompact));

function selectTab(value: string | number) {
  const tab = tabs.find((t) => t.id === value);
  if (tab) store.setTab(tab.id);
}

// Turning the inspector off removes the page runtime, so monitoring has to end with it.
watch(
  () => store.state.enabled,
  (on) => {
    if (!on && diag?.state.running) void diag.stop();
  },
);

// Accessibility follows the same per-tab consent; its overlays and focus listeners end when the tab is left.
watch(
  () => store.state.enabled,
  (on) => a11y?.setEnabled(on),
  { immediate: true },
);
// GTM hooks the page's dataLayer as soon as the inspector is on so events are kept while other tabs are showing.
watch(
  () => store.state.enabled,
  (on) => void gtm?.setEnabled(on),
  { immediate: true },
);
watch(
  () => store.state.tab,
  (tab) => gtm?.setActive(tab === 'gtm'),
  { immediate: true },
);
watch(
  () => store.state.tab,
  (tab, prev) => {
    if (prev === 'accessibility' && tab !== 'accessibility') void a11y?.setActive(false);
  },
);
</script>

<template>
  <Tabs class="app" :value="store.state.tab" @update:value="selectTab">
    <header class="app-head">
      <label v-if="compact" class="workspace-switch">
        <span>Workspace</span>
        <Select :model-value="store.state.tab" :options="tabs" option-label="label" option-value="id" aria-label="Workspace" size="small" @update:model-value="selectTab" />
      </label>
      <TabList v-else aria-label="Inspector panels" class="inspector-panels">
        <PrimeTab v-for="t in tabs" :key="t.id" :value="t.id">{{ t.label }}</PrimeTab>
      </TabList>
      <div class="head-actions">
        <label
          v-if="store.state.origin"
          class="check"
          title="Turn the inspector on or off for this tab. It is off by default and nothing is injected into the page while off."
        >
          <ToggleSwitch :model-value="store.state.enabled" aria-label="Enable inspector for this tab" @update:model-value="store.setEnabled($event)" />
          <span :key="String(store.state.enabled)" class="swap-text">{{ store.state.enabled ? 'Enabled for this tab' : 'Disabled for this tab' }}</span>
        </label>
        <template v-if="store.state.enabled">
          <Button size="small" severity="secondary" icon="pi pi-refresh" :loading="store.state.busy" @click="store.refreshAll()" label="Refresh" />
          <label class="check"><Checkbox v-model="store.state.autoRefresh" binary aria-label="Auto-refresh" @change="store.updateTimers()" /><span>Auto-refresh</span></label>
        </template>
      </div>
    </header>

    <main class="app-body">
      <Reveal kind="fade" mode="out-in" appear>
      <div v-if="!store.state.ready" key="loading" class="empty">Loading…</div>
      <div v-else-if="!store.state.origin" key="blocked" class="gate">
        <h3>This page can't be inspected</h3>
        <p>The inspector only works on regular web pages (http/https).</p>
      </div>
      <div v-else-if="!store.state.enabled" key="off" class="gate">
        <h3>Nuxt-XRay is off for this tab</h3>
        <p>
          Nothing has been injected into <code>{{ store.state.origin }}</code>. Turning it on injects a small script that reads Vue internals and may display page data
          (props, state, Nuxt payload). The GTM tab also wraps <code>dataLayer.push</code> to record tracking events and reads the DevTools network log for tracking requests.
          Accessibility checks read the page's DOM only when you start a scan or inspection,
          and load their bundled engine into the page at that point. Nothing is sent anywhere, and sensitive-looking values are redacted by default.
          It applies to this tab only, resets when the browser closes and turns off if the tab navigates to another origin.
          Turning it off removes the script and reverts any prop edits.
        </p>
        <Button class="primary" icon="pi pi-power-off" @click="store.enable()" label="Enable for this tab" />
        <img class="gate-art" src="/icons/nuxt-x-ray-heart.png" alt="Nuxt-XRay" />
      </div>
      <TabPanels v-else key="on" v-swap="store.state.tab" class="main-panels">
        <TabPanel value="components" ><ComponentsView /></TabPanel>
        <TabPanel value="treeview"><TreeView v-if="store.state.tab === 'treeview'" :key="store.state.pageEpoch" /></TabPanel>
        <TabPanel value="payload"><PayloadView v-if="store.state.tab === 'payload'" /></TabPanel>
        <TabPanel value="performance"><DiagPanel v-if="store.state.tab === 'performance' && diag" /></TabPanel>
        <TabPanel value="accessibility"><AccessibilityPanel v-if="store.state.tab === 'accessibility' && a11y" /></TabPanel>
        <TabPanel value="gtm"><GtmPanel v-if="store.state.tab === 'gtm' && gtm" /></TabPanel>
        <TabPanel value="diagnostics"><DiagnosticsView v-if="store.state.tab === 'diagnostics'" /></TabPanel>
      </TabPanels>
      </Reveal>
    </main>

    <Transition name="toast">
      <Message v-if="store.state.toast" class="toast" severity="info" role="status" aria-live="polite">{{ store.state.toast }}</Message>
    </Transition>
  </Tabs>
</template>
<style scoped>
.main-panels {
  padding: 0;
}

.inspector-panels .p-tab-active {
   height: 35px;
}
</style>
