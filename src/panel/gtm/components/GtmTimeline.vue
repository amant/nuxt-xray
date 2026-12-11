<script setup lang="ts">
import Splitter from 'primevue/splitter';
import SplitterPanel from 'primevue/splitterpanel';
import Tag from 'primevue/tag';
import { computed, inject, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { gtmKey } from '../../viewerContext';
import { VENDORS } from '../requests';
import type { Row } from '../model';
import GtmDetail from './GtmDetail.vue';
import { offset } from './format';

const store = inject(gtmKey)!;
const MAX_RENDERED = 1000;

const shown = computed(() => (store.rows.value.length > MAX_RENDERED ? store.rows.value.slice(-MAX_RENDERED) : store.rows.value));
const hiddenOlder = computed(() => store.rows.value.length - shown.value.length);
const hiddenBy = computed(() => {
  const search = !!store.state.search.trim();
  const filters = store.activeFilters.value > 0;
  return search && filters ? 'search and filters' : search ? 'search' : 'filters';
});
// Rows that arrive one by one get a short highlight; a bulk change (filters, resume, first load) does not.
const MAX_FRESH = 6;
const seen = new Set<string>();
let primed = false;
const fresh = ref(new Set<string>());
watch(
  shown,
  (list) => {
    const added = list.filter((r) => !seen.has(r.id));
    for (const r of added) seen.add(r.id);
    fresh.value = primed && added.length <= MAX_FRESH ? new Set(added.map((r) => r.id)) : new Set();
    primed = true;
  },
  { immediate: true },
);
const listEl = ref<HTMLElement | null>(null);
let stick = true;

const narrowQuery = window.matchMedia('(max-width: 900px)');
const layout = ref<'horizontal' | 'vertical'>(narrowQuery.matches ? 'vertical' : 'horizontal');
const onNarrowChange = (e: MediaQueryListEvent) => { layout.value = e.matches ? 'vertical' : 'horizontal'; };
narrowQuery.addEventListener('change', onNarrowChange);
onBeforeUnmount(() => narrowQuery.removeEventListener('change', onNarrowChange));

function onScroll() {
  const el = listEl.value;
  if (el) stick = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
}

watch(
  () => shown.value.length,
  async () => {
    if (!stick) return;
    await nextTick();
    const el = listEl.value;
    if (el) el.scrollTop = el.scrollHeight;
  },
);

const TYPE_LABEL: Record<string, string> = {
  event: 'event', data: 'data', gtag: 'gtag', consent: 'consent', ga: 'ga()', request: 'request', navigation: 'page',
};

function timeText(r: Row): string {
  if (r.type === 'navigation') return '';
  if (r.t === null) return 'history';
  const t = store.timing.value.get(r.id);
  return t ? offset(t.rel) : '';
}

function deltaText(r: Row): string {
  const d = store.timing.value.get(r.id)?.delta;
  return d === null || d === undefined ? '' : offset(d);
}

function move(delta: number) {
  const list = shown.value;
  if (!list.length) return;
  const i = list.findIndex((r) => r.id === store.state.selectedId);
  const next = list[Math.max(0, Math.min(list.length - 1, i < 0 ? 0 : i + delta))];
  if (next) {
    store.select(next.id);
    void nextTick(() => listEl.value?.querySelector<HTMLElement>(`[data-row="${CSS.escape(next.id)}"]`)?.focus());
  }
}

function severityOf(r: Row) {
  if (r.request?.failed) return 'danger';
  if (r.type === 'request') return 'info';
  if (r.type === 'consent') return 'warn';
  return 'secondary';
}
</script>

<template>
  <Splitter :key="layout" class="gtm-split" :layout="layout" state-key="xray.gtmSplit" state-storage="local" :gutter-size="4" :step="2">
    <SplitterPanel :size="60" :min-size="20" class="gtm-pane">
    <div ref="listEl" class="gtm-list" role="region" aria-label="Tracking timeline" @scroll="onScroll">
      <table class="gtm-table">
        <caption class="sr-only">Tracking events and requests, oldest first</caption>
        <thead>
          <tr>
            <th scope="col">Time</th>
            <th scope="col">Δ</th>
            <th scope="col">Type</th>
            <th scope="col">Name</th>
            <th scope="col">Details</th>
          </tr>
        </thead>
        <tbody>
          <tr v-if="hiddenOlder > 0">
            <td colspan="5" class="hint">{{ hiddenOlder }} older rows are not shown. Narrow the filters or export to see them.</td>
          </tr>
          <tr
            v-for="r in shown"
            :key="r.id"
            :data-row="r.id"
            :class="['gtm-row', `gtm-${r.type}`, { selected: r.id === store.state.selectedId, internal: r.internal, history: r.history, fresh: fresh.has(r.id) }]"
            tabindex="0"
            :aria-selected="r.id === store.state.selectedId"
            @click="store.select(r.id)"
            @keydown.enter.prevent="store.select(r.id)"
            @keydown.space.prevent="store.select(r.id)"
            @keydown.down.prevent="move(1)"
            @keydown.up.prevent="move(-1)"
          >
            <td class="gtm-time">{{ timeText(r) }}</td>
            <td class="gtm-delta">{{ deltaText(r) }}</td>
            <td><Tag :value="TYPE_LABEL[r.type]" :severity="severityOf(r)" /></td>
            <td class="gtm-name">
              {{ r.name }}
              <Tag v-if="r.vendor" :value="VENDORS[r.vendor as keyof typeof VENDORS]" severity="secondary" />
              <span v-if="r.linked" class="hint" :title="`${r.linked} request(s) matched to this event`"> → {{ r.linked }}</span>
              <span v-if="r.link" class="hint" :title="r.link.confidence === 'name-match' ? 'Matched by event name' : 'Inferred by time'">
                {{ r.link.confidence === 'name-match' ? ' ← event' : ' ← event (inferred)' }}
              </span>
            </td>
            <td class="gtm-summary">{{ r.summary }}</td>
          </tr>
        </tbody>
      </table>
      <div v-if="!shown.length" class="empty">
        <template v-if="store.counts.value.total">
          {{ store.counts.value.total }} captured row(s) are hidden by {{ hiddenBy }}.
          <button type="button" class="link-button" @click="store.clearFilters()">Clear {{ hiddenBy }}</button>
        </template>
        <template v-else-if="store.state.paused">The display is paused. Capture continues; new activity appears when you resume.</template>
        <template v-else>
          Nothing captured yet. Perform an action on the page (or reload it); dataLayer pushes, <code>gtag()</code> calls and tracking requests appear here.
        </template>
      </div>
    </div>
    </SplitterPanel>
    <SplitterPanel :size="40" :min-size="20" class="gtm-pane">
      <GtmDetail v-if="store.selectedRow.value" :row="store.selectedRow.value" />
      <section v-else class="gtm-detail empty" aria-label="Details">Select a row to see its payload, requests and source.</section>
    </SplitterPanel>
  </Splitter>
</template>
