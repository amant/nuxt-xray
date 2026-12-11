<script setup lang="ts">
import Button from 'primevue/button';
import InputText from 'primevue/inputtext';
import { computed, ref } from 'vue';
import Checkbox from 'primevue/checkbox';
import Select from 'primevue/select';
import DataTable from 'primevue/datatable';
import Column from 'primevue/column';
import { fmtBytes, fmtNum, fmtSigned } from '../diag/format';
import { DEFAULT_LEAK_CONFIG, type LeakConfig } from '../diag/leakEngine';
import { useDiag } from './useDiag';
import LineChart from './LineChart.vue';
import ProvBadge from './ProvBadge.vue';
import FindingList from './FindingList.vue';

const { d, pts, markers } = useDiag();
const deep = computed(() => d.state.debugger.status === 'on');
const useGc = ref(true);
const beforeId = ref('');
const afterId = ref('');
const showConfig = ref(false);
const inv = computed(() => d.state.investigation);
const obs = computed(() => inv.value.observations);
const comparisons = computed(() => d.state.comparisons);
const snapshotRows = computed(() => d.state.snapshots.map((s) => ({
  ...s,
  instances: s.analysis.vue.detected ? fmtNum(s.analysis.vue.components.reduce((a, c) => a + c.instances, 0)) : 'not detected',
  retained: s.analysis.vue.components.reduce((a, c) => a + c.unmountedRetained, 0),
})));
const liveComponents = (o: (typeof obs.value)[number]) => fmtNum(Object.values(o.components).reduce((a, c) => a + c.active, 0));

const delta = (o: (typeof obs.value)[number]) => {
  const a = o.heap?.value;
  const b = obs.value[0]?.heap?.value;
  return o.index && typeof a === 'number' && typeof b === 'number' ? fmtSigned(a - b, (v) => fmtBytes(v)) : '-';
};

async function compare() {
  if (!beforeId.value || !afterId.value || beforeId.value === afterId.value) {
    d.toast('Pick two different snapshots (before, then after).');
    return;
  }
  await d.compareSnapshots(beforeId.value, afterId.value);
}
const CONFIG_FIELDS: Array<{ key: keyof LeakConfig; label: string; step?: number }> = [
  { key: 'minCycles', label: 'Cycles needed for High' },
  { key: 'highMinSignals', label: 'Distinct signals for High' },
  { key: 'heapToleranceBytes', label: 'Heap noise floor (bytes)', step: 1024 },
  { key: 'heapToleranceRatio', label: 'Heap noise ratio', step: 0.01 },
  { key: 'heapStepToleranceBytes', label: 'Heap step noise (bytes)', step: 1024 },
  { key: 'detachedNodeTolerance', label: 'Detached node tolerance' },
  { key: 'instanceTolerance', label: 'Instance tolerance' },
  { key: 'plateauWindow', label: 'Plateau window (cycles)' },
  { key: 'retainedToleranceBytes', label: 'Snapshot retained tolerance (bytes)', step: 1024 },
];
const setCfg = (key: keyof LeakConfig, e: Event) => {
  const v = Number((e.target as HTMLInputElement).value);
  if (Number.isFinite(v) && v >= 0) void d.updateConfig({ [key]: v } as Partial<LeakConfig>);
};
</script>

<template>
  <div class="diag-view">
    <div class="charts">
      <LineChart title="JS heap" :points="pts('heap')" :format="(n) => fmtBytes(n)" :provenance="d.state.heapSource ? 'measured' : 'unavailable'" :markers="markers()" :version="d.state.tick" :note="d.state.heapSource === 'performance.memory' ? 'coarse performance.memory' : ''" />
      <LineChart title="Attached DOM nodes" :points="pts('attachedNodes')" :format="(n) => fmtNum(n)" provenance="measured" :version="d.state.tick" />
      <LineChart title="Nodes in memory (incl. detached)" :points="pts('nodesInMemory')" :format="(n) => fmtNum(n)" :provenance="deep ? 'measured' : 'unavailable'" :version="d.state.tick" :note="deep ? '' : 'needs deep inspection'" />
      <LineChart title="JS event listeners" :points="pts('jsListeners')" :format="(n) => fmtNum(n)" :provenance="deep ? 'measured' : 'unavailable'" :version="d.state.tick" :note="deep ? '' : 'needs deep inspection'" />
      <LineChart title="Live component instances" :points="pts('instances')" :format="(n) => fmtNum(n)" provenance="measured" :version="d.state.tick" />
      <LineChart title="measureUserAgentSpecificMemory" :points="pts('uaMemory')" :format="(n) => fmtBytes(n)" :provenance="d.state.capabilities?.measureUserAgentMemory ? 'measured' : 'unavailable'" :version="d.state.tick" note="needs cross-origin isolation" />
    </div>

    <section>
      <h4>Garbage collection</h4>
      <div class="row-actions pad">
        <Button size="small" severity="secondary" class="mini" :disabled="!deep" :title="deep ? 'Force a GC, then check which unmounted components are still reachable' : 'Enable deep inspection first'" @click="d.runGc()" label="Run GC and probe" />
        <Button size="small" severity="primary" v-if="!deep" class="mini primary" @click="d.enableDeep()" label="Enable deep inspection" />
        <span v-if="!deep" class="hint">Forced GC needs the debugger. Without it, retention can only be suspected, not verified.</span>
      </div>
      <div v-if="d.state.gcProbe" class="notice">
        Heap {{ fmtBytes(d.state.gcProbe.heapBefore) }} → {{ fmtBytes(d.state.gcProbe.heapAfter) }}.
        {{ d.state.gcProbe.checked }} unmounted instance(s) checked: <b>{{ d.state.gcProbe.collected }}</b> collected, <b :class="{ 'risk-high': d.state.gcProbe.retained }">{{ d.state.gcProbe.retained }}</b> still reachable
        <template v-if="d.state.gcProbe.retainedByComponent.length"> ({{ d.state.gcProbe.retainedByComponent.map((r) => `${r.name} ×${r.count}`).join(', ') }})</template>.
        <ProvBadge p="measured" title="Weak references dereferenced after a forced GC" />
      </div>
    </section>

    <section>
      <h4>Leak investigation</h4>
      <p class="hint pad">
        Record a <b>baseline</b>, repeat the suspect interaction (open and close a route, modal or list), then press <b>Mark cycle</b>. Repeat at least {{ d.state.config.minCycles }} times.
        With garbage collection before each observation, growth that persists is strong evidence; without it, results are capped at medium confidence.
      </p>
      <div class="row-actions pad">
        <label class="check" :title="deep ? '' : 'Needs deep inspection'"><Checkbox v-model="useGc" binary aria-label="Force GC before each observation" :disabled="!deep" /><span>Force GC before each observation</span></label>
        <Button size="small" severity="primary" class="mini primary" :disabled="inv.busy" @click="d.startBaseline(useGc && deep)" :label="(obs.length ? 'Restart: new baseline' : 'Start baseline')" />
        <Button size="small" severity="secondary" class="mini" :disabled="inv.busy || !obs.length" @click="d.markCycle(useGc && deep)" :label="`Mark cycle ${obs.length}`" />
        <Button size="small" severity="secondary" class="mini" :disabled="!obs.length" @click="d.resetInvestigation()" label="Clear" />
        <span v-if="inv.busy" class="hint">{{ inv.step || 'Working…' }}</span>
      </div>
      <DataTable v-if="obs.length" :value="obs" data-key="index" size="small" striped-rows>
        <Column header="#"><template #body="{ data: o }">{{ o.index === 0 ? 'base' : o.index }}</template></Column>
        <Column header="Heap"><template #body="{ data: o }">{{ fmtBytes(o.heap?.value ?? null) }}</template></Column>
        <Column header="Δ vs baseline"><template #body="{ data: o }">{{ delta(o) }}</template></Column>
        <Column header="GC"><template #body="{ data: o }">{{ o.gcApplied ? 'yes' : 'no' }}</template></Column>
        <Column header="Attached nodes"><template #body="{ data: o }">{{ fmtNum(o.attachedNodes) }}</template></Column>
        <Column header="Nodes in memory"><template #body="{ data: o }">{{ fmtNum(o.nodesInMemory) }}</template></Column>
        <Column header="Live comps"><template #body="{ data: o }">{{ liveComponents(o) }}</template></Column>
      </DataTable>
      <FindingList v-if="d.state.result" :result="d.state.result" />
    </section>

    <section>
      <h4>Heap snapshots <ProvBadge p="measured" title="Parsed from a real V8 heap snapshot" /></h4>
      <p class="hint pad">Snapshots are parsed locally in a worker and never leave your machine. They pause the page for a moment and are only taken when you ask. Retained sizes come from the dominator tree.</p>
      <div class="row-actions pad">
        <Button size="small" severity="primary" class="mini primary" :disabled="d.state.snapshotBusy" @click="d.takeSnapshot()" :label="(d.state.snapshotBusy ? 'Working…' : 'Take snapshot')" />
        <span v-if="d.state.snapshotBusy" class="hint">{{ d.state.snapshotProgress }}</span>
        <template v-if="d.state.snapshots.length >= 2">
          <Select v-model="beforeId" :options="d.state.snapshots" option-label="label" option-value="id" placeholder="Before…" aria-label="Before snapshot" />
          <Select v-model="afterId" :options="d.state.snapshots" option-label="label" option-value="id" placeholder="After…" aria-label="After snapshot" />
          <Button size="small" severity="secondary" class="mini" @click="compare" label="Compare" />
        </template>
      </div>
      <DataTable v-if="d.state.snapshots.length" :value="snapshotRows" data-key="id" size="small" striped-rows>
        <Column field="label" header="Snapshot" />
        <Column header="Objects"><template #body="{ data: s }">{{ fmtNum(s.analysis.nodeCount) }}</template></Column>
        <Column header="Self size"><template #body="{ data: s }">{{ fmtBytes(s.analysis.totalSelfSize) }}</template></Column>
        <Column field="instances" header="Vue instances" />
        <Column header="Unmounted retained"><template #body="{ data: s }"><span :class="{ 'risk-high': s.retained > 0 }">{{ s.analysis.vue.detected ? fmtNum(s.retained) : 'n/a' }}</span></template></Column>
        <Column header="Detached nodes"><template #body="{ data: s }">{{ fmtNum(s.analysis.detached.count) }}</template></Column>
      </DataTable>
      <div v-for="(c, i) in comparisons" :key="i" class="cmp">
        <h5>{{ c.before.label }} → {{ c.after.label }}: {{ fmtSigned(c.totalSelfSizeDelta, (v) => fmtBytes(v)) }}, {{ fmtSigned(c.nodeCountDelta) }} objects, detached DOM {{ c.detached.before }} → {{ c.detached.after }}</h5>
        <div v-for="n in c.notes" :key="n" class="hint pad">{{ n }}</div>
        <DataTable :value="c.components.filter((x) => x.unmountedRetainedAfter || x.instancesAfter !== x.instancesBefore).slice(0, 25)" data-key="name" size="small" striped-rows>
          <template #empty>No changed or retained components.</template>
          <Column field="name" header="Component" />
          <Column header="Instances"><template #body="{ data: x }">{{ x.instancesBefore }} → {{ x.instancesAfter }}</template></Column>
          <Column header="Unmounted retained"><template #body="{ data: x }">{{ x.unmountedRetainedBefore }} → {{ x.unmountedRetainedAfter }}</template></Column>
          <Column field="newRetainedUnmounted" header="New retained" />
          <Column header="Footprint Δ"><template #body="{ data: x }">{{ fmtSigned(x.selfFootprintAfter - x.selfFootprintBefore, (v) => fmtBytes(v)) }}</template></Column>
          <Column header="Retaining path (example)"><template #body="{ data: x }"><code>{{ x.examplePath?.summary ?? '-' }}</code></template></Column>
        </DataTable>
      </div>
    </section>

    <section>
      <h4><Button size="small" severity="secondary" class="mini" @click="showConfig = !showConfig" :label="`${showConfig ? 'Hide' : 'Show'} detection thresholds`" /></h4>
      <div v-if="showConfig" class="cfg pad">
        <label v-for="f in CONFIG_FIELDS" :key="f.key"><span>{{ f.label }}</span><InputText type="number" :aria-label="f.label" :step="f.step ?? 1" min="0" :model-value="String(d.state.config[f.key])" @change="setCfg(f.key, $event)" /></label>
        <Button size="small" severity="secondary" class="mini" @click="d.resetConfig()" :label="`Reset to defaults (${DEFAULT_LEAK_CONFIG.minCycles} cycles, ${DEFAULT_LEAK_CONFIG.highMinSignals} signals)`" />
      </div>
    </section>
  </div>
</template>
