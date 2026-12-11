<script setup lang="ts">
import Button from 'primevue/button';
import { computed, ref } from 'vue';
import Select from 'primevue/select';
import Tabs from 'primevue/tabs';
import TabList from 'primevue/tablist';
import Tab from 'primevue/tab';
import TabPanels from 'primevue/tabpanels';
import TabPanel from 'primevue/tabpanel';
import ToggleSwitch from 'primevue/toggleswitch';
import Tag from 'primevue/tag';
import Message from 'primevue/message';
import type { DiagView } from '../diag/store';
import { useDiag } from './useDiag';
import OverviewView from './OverviewView.vue';
import ComponentMemoryView from './ComponentMemoryView.vue';
import MemoryView from './MemoryView.vue';
import CpuView from './CpuView.vue';
import NetworkView from './NetworkView.vue';
import ResourcesView from './ResourcesView.vue';
import StorageView from './StorageView.vue';
import TimelineView from './TimelineView.vue';
import ReportsView from './ReportsView.vue';
import OptionsToggle from '../components/OptionsToggle.vue';
import OptionsRegion from '../components/OptionsRegion.vue';
import { vSwap } from '../motion/directives';

const { d } = useDiag();
const views: Array<{ id: DiagView; label: string }> = [
  { id: 'overview', label: 'Overview' },
  { id: 'components', label: 'Components' },
  { id: 'memory', label: 'Memory' },
  { id: 'cpu', label: 'CPU' },
  { id: 'network', label: 'Network' },
  { id: 'resources', label: 'Resources' },
  { id: 'storage', label: 'Storage' },
  { id: 'timeline', label: 'Timeline' },
  { id: 'reports', label: 'Reports' },
];
const deep = computed(() => d.state.debugger);
const INTERVALS = [500, 1000, 2000, 5000, 10000];
const DEFAULT_INTERVAL = 1000;
const optionsOpen = ref(false);
const optionsSummary = computed(() => {
  const changed = [
    d.state.intervalMs !== DEFAULT_INTERVAL && `${d.state.intervalMs / 1000} s`,
    deep.value.status === 'on' && 'debugger',
    deep.value.instrumented && 'instrumented',
  ].filter(Boolean);
  return changed.join(' · ');
});
const status = computed(() => (d.state.paused ? 'Paused' : 'Monitoring'));

function selectView(value: string | number) {
  const view = views.find((v) => v.id === value);
  if (view) d.setView(view.id);
}
async function toggleDeep(enabled: boolean) {
  if (enabled) await d.enableDeep();
  else await d.disableDeep();
}
</script>

<template>
  <Tabs class="diag-panel" :value="d.state.view" @update:value="selectView">
    <div class="diag-toolbar" role="toolbar" aria-label="Performance monitoring">
      <Button v-if="!d.state.running" size="small" class="primary" icon="pi pi-play" label="Start monitoring" @click="d.start()" />
      <template v-else>
        <Button v-if="!d.state.paused" size="small" severity="secondary" icon="pi pi-pause" label="Pause" @click="d.pause()" />
        <Button v-else size="small" class="primary" icon="pi pi-play" label="Resume" @click="d.resume()" />
        <Button size="small" severity="secondary" icon="pi pi-stop" label="Stop" @click="d.stop()" />
      </template>
      <span class="toolbar-status" role="status">
        <Tag v-if="d.state.running" :severity="d.state.paused ? 'warn' : 'success'" :value="status" />
        <Tag v-if="deep.status === 'on'" severity="info" value="Debugger attached" />
        <Tag v-else-if="deep.status === 'attaching'" severity="secondary" value="Attaching debugger…" />
        <Tag v-if="deep.instrumented" severity="info" value="Instrumented" />
      </span>
      <OptionsToggle v-model:open="optionsOpen" controls="perf-options" label="Recording options" icon="pi pi-sliders-h" :summary="optionsSummary" />
      <span class="spacer" />
      <Button
        size="small"
        severity="danger"
        text
        icon="pi pi-trash"
        label="Reset"
        title="Clear charts, events, investigation and snapshots"
        aria-label="Reset collected data"
        @click="d.reset()"
      />
    </div>
    <OptionsRegion id="perf-options" v-model:open="optionsOpen" label="Recording options">
      <label class="option">
        <span class="option-label">Sampling interval</span>
        <Select :model-value="d.state.intervalMs" :options="INTERVALS.map((value) => ({ value, label: `${value / 1000} s` }))" option-label="label" option-value="value" aria-label="Sampling interval" @update:model-value="d.setInterval($event)" />
        <span class="hint">How often memory, CPU proxy, components and network are sampled while monitoring.</span>
      </label>
      <div class="option">
        <label class="check">
          <ToggleSwitch :model-value="deep.status === 'on'" :disabled="deep.status === 'attaching'" aria-label="Deep inspection" aria-describedby="perf-deep-help" @update:model-value="toggleDeep" />
          <span class="option-label">Deep inspection{{ deep.status === 'on' ? ' (debugger attached)' : '' }}</span>
        </label>
        <span id="perf-deep-help" class="hint">
          Attaches <code>chrome.debugger</code> to this tab for exact heap numbers, forced GC, task timing and heap snapshots.
          Chrome shows a "started debugging this browser" banner while attached.
        </span>
      </div>
      <div class="option">
        <Button
          size="small"
          :severity="deep.instrumented ? 'primary' : 'secondary'"
          :label="deep.instrumented ? 'Reload without instrumentation' : 'Reload with instrumentation'"
          aria-describedby="perf-instrument-help"
          @click="d.setInstrumentation(!deep.instrumented)"
        />
        <span id="perf-instrument-help" class="hint">
          Reloads the page now with a script that tracks listeners, timers and observers registered from then on. Adds overhead; off by default.
        </span>
      </div>
    </OptionsRegion>
    <div v-if="deep.status === 'error'" class="notice warn" role="alert">Deep inspection unavailable: {{ deep.error }}</div>
    <TabList aria-label="Performance panels"><Tab v-for="v in views" :key="v.id" :value="v.id">{{ v.label }}</Tab></TabList>
    <TabPanels v-swap="d.state.view" class="diag-body">
      <TabPanel value="overview"><OverviewView v-if="d.state.view === 'overview'" /></TabPanel>
      <TabPanel value="components"><ComponentMemoryView v-if="d.state.view === 'components'" /></TabPanel>
      <TabPanel value="memory"><MemoryView v-if="d.state.view === 'memory'" /></TabPanel>
      <TabPanel value="cpu"><CpuView v-if="d.state.view === 'cpu'" /></TabPanel>
      <TabPanel value="network"><NetworkView v-if="d.state.view === 'network'" /></TabPanel>
      <TabPanel value="resources"><ResourcesView v-if="d.state.view === 'resources'" /></TabPanel>
      <TabPanel value="storage"><StorageView v-if="d.state.view === 'storage'" /></TabPanel>
      <TabPanel value="timeline"><TimelineView v-if="d.state.view === 'timeline'" /></TabPanel>
      <TabPanel value="reports"><ReportsView v-if="d.state.view === 'reports'" /></TabPanel>
    </TabPanels>
    <Transition name="toast">
      <Message v-if="d.state.toast" class="toast" severity="info" role="status" aria-live="polite">{{ d.state.toast }}</Message>
    </Transition>
  </Tabs>
</template>
