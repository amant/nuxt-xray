<script setup lang="ts">
import { computed } from 'vue';
import Card from 'primevue/card';
import type { Point } from '../diag/series';
import type { Provenance } from '../../shared/measure';
import ProvBadge from './ProvBadge.vue';

const props = withDefaults(
  defineProps<{
    title: string;
    points: readonly Point[];
    format: (n: number | null) => string;
    provenance?: Provenance;
    note?: string;
    markers?: Array<{ t: number; label: string }>;
    height?: number;
    zeroBased?: boolean;
    /** Changes whenever the underlying series changes (the series buffer is not reactive). */
    version?: number;
  }>(),
  { height: 70, zeroBased: false },
);

const W = 400;

const model = computed(() => {
  void props.version;
  const pts = props.points;
  const vals = pts.map((p) => p.v).filter((v): v is number => v !== null);
  if (!pts.length) return { segments: [] as string[], min: null, max: null, last: null, markerX: [] as Array<{ x: number; label: string }>, empty: true };
  let min = Math.min(...vals);
  let max = Math.max(...vals);
  if (props.zeroBased) min = Math.min(0, min);
  if (max === min) {
    max = min + 1;
  }
  const t0 = pts[0]!.t;
  const t1 = pts[pts.length - 1]!.t;
  const span = Math.max(1, t1 - t0);
  const x = (t: number) => ((t - t0) / span) * W;
  const y = (v: number) => props.height - 4 - ((v - min) / (max - min)) * (props.height - 8);
  const segments: string[] = [];
  let cur: string[] = [];
  for (const p of pts) {
    if (p.v === null) {
      if (cur.length) segments.push(cur.join(' '));
      cur = [];
    } else {
      cur.push(`${cur.length ? 'L' : 'M'}${x(p.t).toFixed(1)},${y(p.v).toFixed(1)}`);
    }
  }
  if (cur.length) segments.push(cur.join(' '));
  const markerX = (props.markers ?? []).filter((m) => m.t >= t0 && m.t <= t1).map((m) => ({ x: x(m.t), label: m.label }));
  return { segments, min: vals.length ? Math.min(...vals) : null, max: vals.length ? Math.max(...vals) : null, last: pts[pts.length - 1]!.v, markerX, empty: !vals.length };
});
</script>

<template>
  <Card class="chart"><template #content>
    <div class="chart-head">
      <b>{{ title }}</b>
      <ProvBadge v-if="provenance" :p="provenance" />
      <span class="chart-val">{{ format(model.last) }}</span>
    </div>
    <svg :viewBox="`0 0 ${W} ${height}`" preserveAspectRatio="none" :style="{ height: height + 'px' }" role="img" :aria-label="title">
      <line v-for="(m, i) in model.markerX" :key="i" :x1="m.x" :x2="m.x" y1="0" :y2="height" class="chart-marker"><title>{{ m.label }}</title></line>
      <path v-for="(s, i) in model.segments" :key="i" :d="s" class="chart-line" vector-effect="non-scaling-stroke" />
    </svg>
    <div class="chart-foot hint">
      <template v-if="model.empty">No data{{ note ? ` - ${note}` : '' }}</template>
      <template v-else>min {{ format(model.min) }} · max {{ format(model.max) }}<template v-if="note"> · {{ note }}</template></template>
    </div>
  </template></Card>
</template>
