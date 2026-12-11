<script setup lang="ts">
import { nextTick, reactive, ref } from 'vue';
import HealthyWidget from './HealthyWidget.vue';
import ListenerLeak from './ListenerLeak.vue';
import TimerLeak from './TimerLeak.vue';
import LargeStateWidget from './LargeStateWidget.vue';
import RepeatedCreation from './RepeatedCreation.vue';
import DetachedDomLeak from './DetachedDomLeak.vue';
import BoundedCache from './BoundedCache.vue';

defineOptions({ name: 'ScenarioLab' });

const scenarios = [
  { id: 'healthy', label: 'HealthyWidget', component: HealthyWidget },
  { id: 'listener-leak', label: 'ListenerLeak', component: ListenerLeak },
  { id: 'timer-leak', label: 'TimerLeak', component: TimerLeak },
  { id: 'large-state', label: 'LargeStateWidget', component: LargeStateWidget },
  { id: 'repeated-creation', label: 'RepeatedCreation', component: RepeatedCreation },
  { id: 'detached-dom', label: 'DetachedDomLeak', component: DetachedDomLeak },
  { id: 'bounded-cache', label: 'BoundedCache', component: BoundedCache },
];

const active = reactive<Record<string, boolean>>(Object.fromEntries(scenarios.map((s) => [s.id, false])));
const cycles = ref(1);

function toggle(id: string) {
  active[id] = !active[id];
}

async function cycle(id: string) {
  const count = Math.max(1, Math.floor(Number(cycles.value) || 1));
  for (let i = 0; i < count; i++) {
    active[id] = true;
    await nextTick();
    active[id] = false;
    await nextTick();
  }
}

async function cycleAll() {
  for (const scenario of scenarios) await cycle(scenario.id);
}
</script>

<template>
  <div class="scenario-lab" data-testid="scenario-lab">
    <label>
      Cycles
      <input v-model.number="cycles" type="number" min="1" data-testid="cycles" />
    </label>
    <button type="button" data-testid="cycle-all" @click="cycleAll">Cycle all</button>
    <div v-for="scenario in scenarios" :key="scenario.id" class="scenario-controls">
      <button type="button" :data-testid="`toggle-${scenario.id}`" @click="toggle(scenario.id)">
        {{ active[scenario.id] ? 'Unmount' : 'Mount' }} {{ scenario.label }}
      </button>
      <button type="button" :data-testid="`cycle-${scenario.id}`" @click="cycle(scenario.id)">
        Cycle {{ scenario.label }}
      </button>
    </div>
    <template v-for="scenario in scenarios" :key="`s-${scenario.id}`">
      <section v-if="active[scenario.id]" :data-testid="`scenario-${scenario.id}`">
        <component :is="scenario.component" />
      </section>
    </template>
  </div>
</template>
