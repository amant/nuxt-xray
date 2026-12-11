<script setup lang="ts">
import Button from 'primevue/button';
import InputText from 'primevue/inputtext';
import Message from 'primevue/message';
import Select from 'primevue/select';
import Tab from 'primevue/tab';
import TabList from 'primevue/tablist';
import TabPanel from 'primevue/tabpanel';
import TabPanels from 'primevue/tabpanels';
import Tabs from 'primevue/tabs';
import Tag from 'primevue/tag';
import ToggleSwitch from 'primevue/toggleswitch';
import RadioButton from 'primevue/radiobutton';
import { computed, onMounted, ref } from 'vue';
import { A11Y_LIMITS, DEFAULT_PRESET, STANDARD_PRESETS, getPreset, type StandardPresetId } from '../../shared/accessibility-protocol';
import { A11Y_VIEWS, stageLabel } from '../accessibility/store';
import { time, useA11y } from '../accessibility/useA11y';
import OverviewView from '../accessibility/components/OverviewView.vue';
import IssuesView from '../accessibility/components/IssuesView.vue';
import ContrastView from '../accessibility/components/ContrastView.vue';
import StructureView from '../accessibility/components/StructureView.vue';
import KeyboardView from '../accessibility/components/KeyboardView.vue';
import GuidedView from '../accessibility/components/GuidedView.vue';
import HistoryView from '../accessibility/components/HistoryView.vue';
import OptionsToggle from '../components/OptionsToggle.vue';
import OptionsRegion from '../components/OptionsRegion.vue';
import { vSwap } from '../motion/directives';

const a = useA11y();
const { state, meta, isScanning, completed } = a;

const presets = STANDARD_PRESETS.map((p) => ({ value: p.id, label: p.label }));
const preset = computed(() => getPreset(state.options.preset));
const scopeLabel = computed(() => {
  const s = meta.value?.scope;
  if (!s) return '';
  return s.kind === 'page' ? 'Whole page' : `Element: ${s.description}`;
});

const optionsOpen = ref(false);
const optionsSummary = computed(() => {
  const parts = [`${preset.value.label}${state.options.bestPractices ? ' + best practices' : ''}`];
  if (state.scope === 'selected') parts.push('selected element');
  if (state.stateLabel.trim()) parts.push(`“${state.stateLabel.trim()}”`);
  return parts.join(' · ');
});
const nonDefault = computed(() => state.options.preset !== DEFAULT_PRESET);

function selectView(v: string | number) {
  const view = A11Y_VIEWS.find((x) => x.id === v);
  if (view) void a.setView(view.id);
}

onMounted(() => void a.renewLease());
</script>

<template>
  <Tabs class="diag-panel a11y-panel" :value="state.view" @update:value="selectView">
    <div class="diag-toolbar" role="toolbar" aria-label="Accessibility scan">
      <Button v-if="isScanning" size="small" severity="danger" icon="pi pi-times" label="Cancel" @click="a.cancel()" />
      <Button
        v-else
        size="small"
        class="primary"
        :icon="state.scan ? 'pi pi-refresh' : 'pi pi-play'"
        :label="`${state.scan ? 'Rescan' : 'Scan'} ${state.scope === 'page' ? 'page' : 'selected element'}`"
        :title="state.scope === 'page' ? undefined : 'Scans the element selected in the Elements panel ($0) and its subtree'"
        @click="a.scan(state.scope)"
      />
      <OptionsToggle v-model:open="optionsOpen" controls="a11y-options" label="Scan options" icon="pi pi-sliders-h" :summary="optionsSummary" />
    </div>
    <OptionsRegion id="a11y-options" v-model:open="optionsOpen" label="Scan options">
      <fieldset class="option option-fieldset" :disabled="isScanning">
        <legend class="option-label">Scope</legend>
        <label class="check"><RadioButton v-model="state.scope" input-id="a11y-scope-page" value="page" name="a11y-scope" :disabled="isScanning" /><span>Whole page</span></label>
        <label class="check"><RadioButton v-model="state.scope" input-id="a11y-scope-selected" value="selected" name="a11y-scope" :disabled="isScanning" /><span>Element selected in the Elements panel (<code>$0</code>)</span></label>
        <span class="hint">An element scan covers that subtree only and has no page score.</span>
      </fieldset>
      <label class="option">
        <span class="option-label">Standard</span>
        <Select
          :model-value="state.options.preset"
          :options="presets"
          option-label="label"
          option-value="value"
          aria-label="Standard preset"
          :disabled="isScanning"
          @update:model-value="a.setPreset($event as StandardPresetId)"
        />
        <span v-if="preset.note" class="hint">{{ preset.label }}: {{ preset.note }}</span>
        <span v-else-if="nonDefault" class="hint">Default is {{ getPreset(DEFAULT_PRESET).label }}.</span>
      </label>
      <div class="option">
        <label class="check">
          <ToggleSwitch v-model="state.options.bestPractices" aria-label="Include best practices" :disabled="isScanning" />
          <span class="option-label">Best practices</span>
        </label>
        <span class="hint">Best-practice rules are reported separately and never change the score.</span>
      </div>
      <label class="option">
        <span class="option-label">State label</span>
        <InputText v-model="state.stateLabel" size="small" :maxlength="A11Y_LIMITS.stateLabelChars" placeholder="e.g. cart with 2 items" aria-label="Page state label" />
        <span class="hint">Optional name for the page state you are scanning. Kept in memory; saved only with a snapshot.</span>
      </label>
    </OptionsRegion>

    <div class="a11y-status">
      <span v-if="state.scan" class="status-line" role="status" aria-live="polite">
        <Tag
          :key="state.scan.stage"
          :class="{ 'is-busy': isScanning }"
          :severity="state.scan.stage === 'completed' ? 'success' : isScanning ? 'info' : 'warn'"
          :value="state.loadingResults ? 'Loading results' : stageLabel(state.scan.stage)"
        />
        <span v-if="meta">{{ time(meta.finishedAt ?? meta.startedAt) }}</span>
        <span v-if="meta">{{ meta.engine.name }} {{ meta.engine.version }}</span>
        <span v-if="meta">{{ getPreset(meta.preset).label }}{{ meta.bestPractices ? ' + best practices' : '' }}</span>
        <span v-if="scopeLabel">{{ scopeLabel }}</span>
        <span v-if="meta?.stateLabel">State: “{{ meta.stateLabel }}”</span>
      </span>
      <span v-else class="hint" role="status">
        Checks {{ state.scope === 'page' ? 'this page' : 'the selected element' }} for accessibility issues with axe-core{{ state.engineVersion ? ` ${state.engineVersion}` : '' }}. Nothing runs until you start.
      </span>
      <template v-if="completed && !isScanning && state.view !== 'history'">
        <span class="spacer" />
        <Button
          size="small"
          severity="secondary"
          icon="pi pi-save"
          label="Save snapshot"
          title="Save a sanitised snapshot locally (IndexedDB)"
          :disabled="!a.history.available()"
          @click="a.history.save()"
        />
        <Button size="small" severity="secondary" icon="pi pi-download" label="Export report" title="Open History &amp; reports to export JSON, HTML or CSV" @click="a.setView('history')" />
      </template>
    </div>
    <div v-if="state.scan?.error" class="notice warn" role="alert">Scan {{ stageLabel(state.scan.stage).toLowerCase() }}: {{ state.scan.error.message }}</div>
    <div v-if="state.error" class="notice warn" role="alert">{{ state.error }}</div>
    <div v-if="state.stale" class="notice warn">Results may be out of date: {{ state.staleReason }}</div>
    <div v-else-if="state.refsLost" class="notice warn">Element references were released; rescan to highlight or reveal elements.</div>
    <div v-if="meta && meta.coverage.unscannedFrames > 0" class="notice warn">
      {{ meta.coverage.unscannedFrames }} frame(s) were not scanned; their content is outside these results.
    </div>
    <div v-if="state.pageAxePresent" class="notice">The page has its own <code>window.axe</code>; X-Ray uses an isolated copy and does not touch it.</div>

    <TabList aria-label="Accessibility views"><Tab v-for="v in A11Y_VIEWS" :key="v.id" :value="v.id">{{ v.label }}</Tab></TabList>
    <TabPanels v-swap="state.view" class="diag-body">
      <TabPanel value="overview"><OverviewView v-if="state.view === 'overview'" /></TabPanel>
      <TabPanel value="issues"><IssuesView v-if="state.view === 'issues'" /></TabPanel>
      <TabPanel value="contrast"><ContrastView v-if="state.view === 'contrast'" /></TabPanel>
      <TabPanel value="structure"><StructureView v-if="state.view === 'structure'" /></TabPanel>
      <TabPanel value="keyboard"><KeyboardView v-if="state.view === 'keyboard'" /></TabPanel>
      <TabPanel value="guided"><GuidedView v-if="state.view === 'guided'" /></TabPanel>
      <TabPanel value="history"><HistoryView v-if="state.view === 'history'" /></TabPanel>
    </TabPanels>
    <Transition name="toast">
      <Message v-if="state.toast" class="toast" severity="info" role="status" aria-live="polite">{{ state.toast }}</Message>
    </Transition>
  </Tabs>
</template>
