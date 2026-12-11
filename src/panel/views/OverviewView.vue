<script setup lang="ts">
import { computed } from 'vue';
import Card from 'primevue/card';
import { fmtBytes, fmtNum, fmtPct } from '../diag/format';
import { useDiag } from './useDiag';
import LineChart from './LineChart.vue';
import ProvBadge from './ProvBadge.vue';
import FindingList from './FindingList.vue';
import { vCount, vFlash } from '../motion/directives';

const { d, pts, markers } = useDiag();
const st = (k: Parameters<typeof pts>[0]) => {
  void d.state.tick;
  return d.series[k].stats();
};
const fmtReq = (n: number | null) => `${fmtNum(n)} req`;
const heap = computed(() => st('heap'));
const cpu = computed(() => st('cpuBusy'));
const netStats = computed(() => {
  void d.state.netVersion;
  return d.net.value.stats(5);
});
const inv = computed(() => d.state.inventory);
const live = computed(() => (inv.value?.accessible ? inv.value.components.reduce((a, c) => a + c.active, 0) : null));
const deep = computed(() => d.state.debugger.status === 'on');
</script>

<template>
  <div class="diag-view">
    <div v-if="!d.state.running" class="notice">
      Monitoring is stopped. <b>Start monitoring</b> samples memory, CPU proxy, components and network every {{ d.state.intervalMs / 1000 }} s. Nothing runs in the page until you start.
      Debugger attachment and instrumentation are optional; find them under <b>Recording options</b>.
    </div>
    <div v-if="!d.state.runtimeOk && d.state.running" class="notice warn">The page runtime did not answer. Reload the page or toggle the inspector off and on.</div>

    <div class="cards">
      <Card class="metric-card"><template #content>
        <div class="card-t">JS heap <ProvBadge :p="heap.current === null ? 'unavailable' : 'measured'" /></div>
        <div v-count="{ value: heap.current, format: fmtBytes }" class="card-v">{{ fmtBytes(heap.current) }}</div>
        <div class="hint">{{ d.state.heapSource === 'debugger' ? 'Runtime.getHeapUsage' : d.state.heapSource === 'performance.memory' ? 'performance.memory (coarse)' : 'no source' }} · trend {{ heap.trend ?? 'n/a' }}</div>
      </template></Card>
      <Card class="metric-card"><template #content>
        <div class="card-t">{{ deep ? 'Main-thread busy' : 'Long-task busy (proxy)' }} <ProvBadge :p="cpu.current === null ? 'unavailable' : deep ? 'measured' : 'inferred'" /></div>
        <div v-count="{ value: cpu.current, format: fmtPct }" class="card-v">{{ fmtPct(cpu.current) }}</div>
        <div class="hint">Not CPU utilisation · peak {{ fmtPct(cpu.max) }}</div>
      </template></Card>
      <Card class="metric-card"><template #content>
        <div class="card-t">Live components <ProvBadge :p="inv?.accessible ? 'measured' : 'unavailable'" /></div>
        <div v-count="{ value: live, format: fmtNum }" class="card-v">{{ fmtNum(live) }}</div>
        <div class="hint">{{ inv ? `${fmtNum(inv.attachedDomNodes)} attached DOM nodes` : 'no scan yet' }}</div>
      </template></Card>
      <Card class="metric-card"><template #content>
        <div class="card-t">Network <ProvBadge :p="netStats.count ? 'measured' : 'unavailable'" /></div>
        <div v-count="{ value: netStats.count, format: fmtReq }" class="card-v">{{ fmtReq(netStats.count) }}</div>
        <div class="hint">{{ fmtBytes(netStats.transferBytes) }} · {{ netStats.failed }} failed</div>
      </template></Card>
      <Card class="metric-card"><template #content>
        <div class="card-t">Memory risk <ProvBadge p="inferred" /></div>
        <div v-flash="d.state.result?.overall" class="card-v" :class="`risk-${d.state.result?.overall ?? 'unknown'}`">{{ d.state.result?.overall ?? 'unknown' }}</div>
        <div class="hint">{{ d.state.result ? `${d.state.result.cycles} observation(s)` : 'run a leak investigation (Memory)' }}</div>
      </template></Card>
    </div>

    <div class="charts">
      <LineChart title="JS heap" :points="pts('heap')" :format="(n) => fmtBytes(n)" :provenance="heap.current === null ? 'unavailable' : 'measured'" :markers="markers()" :version="d.state.tick" :note="d.state.heapSource === 'performance.memory' ? 'coarse' : ''" />
      <LineChart :title="deep ? 'Main-thread busy %' : 'Long-task busy % (proxy)'" :points="pts('cpuBusy')" :format="(n) => fmtPct(n)" :provenance="deep ? 'measured' : 'inferred'" :markers="markers()" :version="d.state.tick" zero-based />
    </div>

    <h4>Findings</h4>
    <FindingList v-if="d.state.result" :result="d.state.result" :limit="3" />
    <p v-else class="hint pad">
      No investigation yet. A single heap increase is never reported as a leak.
      <button type="button" class="link-button" @click="d.setView('memory')">Open Memory</button> to record a baseline and repeat the suspect interaction.
    </p>

    <h4>What is and is not measured</h4>
    <ul class="caps">
      <li>Heap: <b>{{ deep ? 'exact (debugger)' : d.state.capabilities?.performanceMemory ? 'performance.memory (coarse)' : 'unavailable' }}</b></li>
      <li>Deep inspection (GC, heap snapshots, task time): <b>{{ deep ? 'on' : 'off' }}</b></li>
      <li>Instrumentation (listeners, timers, observers): <b>{{ d.state.capabilities?.instrumentation ? 'installed' : 'not installed' }}</b></li>
      <li>Vue: <b>{{ d.state.capabilities?.vue.detected ? `${d.state.capabilities.vue.version ?? 'unknown version'}${d.state.capabilities.vue.nuxt ? ' + Nuxt' : ''}` : 'not detected' }}</b></li>
    </ul>
  </div>
</template>
