<script setup lang="ts">
import Button from 'primevue/button';
import Tab from 'primevue/tab';
import TabList from 'primevue/tablist';
import Tabs from 'primevue/tabs';
import Tag from 'primevue/tag';
import { computed, inject } from 'vue';
import { toPlain } from '../../valueUtils';
import { gtmKey } from '../../viewerContext';
import type { Row } from '../model';
import { VENDORS } from '../requests';
import type { DetailTab } from '../store';
import GtmPayload from './GtmPayload.vue';
import { clock } from './format';
import { vChange } from '../../motion/directives';

const props = defineProps<{ row: Row }>();
const store = inject(gtmKey)!;

const tabs = computed(() => {
  const r = props.row;
  const list: { id: DetailTab; label: string }[] = [{ id: 'payload', label: r.request ? 'Parameters' : 'Payload' }];
  if (r.event) list.push({ id: 'requests', label: `Requests (${store.linkedRequests.value.length})` });
  else if (r.request) list.push({ id: 'requests', label: 'Triggered by' });
  list.push({ id: 'source', label: 'Source' }, { id: 'raw', label: 'Raw' });
  return list;
});
const tab = computed(() => (tabs.value.some((t) => t.id === store.state.detailTab) ? store.state.detailTab : 'payload'));

const raw = computed(() => {
  const r = props.row;
  if (r.event) return JSON.stringify(toPlain(r.event.payload).value, null, 2);
  if (r.request) return JSON.stringify({ ...r.request, params: Object.fromEntries(r.request.params) }, null, 2);
  return JSON.stringify(r.nav, null, 2);
});

const linkedEvent = computed(() => (props.row.link ? store.allRows.value.find((x) => x.id === props.row.link!.rowId) ?? null : null));

function setTab(v: string | number) {
  store.state.detailTab = v as DetailTab;
}
</script>

<template>
  <section v-change="row.id" class="gtm-detail" aria-label="Details">
    <header class="gtm-detail-head">
      <strong class="gtm-name">{{ row.name }}</strong>
      <Tag :value="row.type === 'request' ? 'request' : row.type" severity="secondary" />
      <Tag v-if="row.history" value="history · time unknown" severity="warn" title="Already on the page before capture started" />
      <Tag v-if="row.request?.failed" :value="row.request.status ? `HTTP ${row.request.status}` : 'blocked / failed'" severity="danger" />
      <span v-if="row.t !== null" class="hint">{{ clock(row.t) }}</span>
      <span class="spacer" />
      <Button size="small" severity="secondary" class="mini" icon="pi pi-copy" label="Copy" @click="store.copyText(raw, 'JSON')" />
    </header>

    <Tabs :value="tab" @update:value="setTab">
      <TabList aria-label="Detail sections">
        <Tab v-for="t in tabs" :key="t.id" :value="t.id">{{ t.label }}</Tab>
      </TabList>
    </Tabs>

    <div class="gtm-detail-body">
      <template v-if="tab === 'payload'">
        <GtmPayload v-if="row.event" :value="row.event.payload" />
        <template v-else-if="row.request">
          <p class="hint pad">
            {{ VENDORS[row.request.vendor] }} · {{ row.request.method }} <code>{{ row.request.url }}</code>
            <span v-if="row.request.batchIndex !== null"> · hit {{ row.request.batchIndex + 1 }} of a batched request</span>
          </p>
          <table class="gtm-params">
            <tbody>
              <tr v-for="([k, v], i) in row.request.params" :key="`${k}${i}`">
                <th scope="row">{{ k }}</th>
                <td>{{ v }}</td>
              </tr>
            </tbody>
          </table>
          <p v-if="!row.request.params.length" class="hint pad">No decoded parameters.</p>
        </template>
        <p v-else class="hint pad">{{ row.summary }}</p>
      </template>

      <template v-else-if="tab === 'requests'">
        <template v-if="row.event">
          <p v-if="!store.linkedRequests.value.length" class="hint pad">
            No tracking request was matched to this event. Requests are matched by event name and by time, so this is an inference.
          </p>
          <ul v-else class="gtm-links">
            <li v-for="q in store.linkedRequests.value" :key="q.id">
              <button type="button" class="link-button" @click="store.select(q.id)">{{ q.name }}</button>
              <span class="hint"> {{ q.summary }}</span>
              <Tag :value="q.link!.confidence === 'name-match' ? 'name match' : 'inferred by time'" severity="secondary" />
            </li>
          </ul>
        </template>
        <template v-else>
          <p v-if="!linkedEvent" class="hint pad">No dataLayer or gtag event was matched to this request (it may come from a tag that fired on page load or from history).</p>
          <p v-else class="pad">
            <button type="button" class="link-button" @click="store.select(linkedEvent.id)">{{ linkedEvent.name }}</button>
            <Tag :value="row.link!.confidence === 'name-match' ? 'name match' : 'inferred by time'" severity="secondary" />
            <span class="hint"> The link is inferred from timing and event names; GTM does not report which tag fired.</span>
          </p>
        </template>
      </template>

      <template v-else-if="tab === 'source'">
        <div class="pad gtm-source">
          <template v-if="row.event">
            <p v-if="row.event.site">
              Called from
              <button type="button" class="link-button" :title="row.event.site.url" @click="store.openCallSite(row.event.site)">
                {{ row.event.site.url.split('/').pop() || row.event.site.url }}:{{ row.event.site.line }}:{{ row.event.site.column }}
              </button>
              <span class="hint"> (opens in Sources)</span>
            </p>
            <p v-else class="hint">
              {{ row.history ? 'This item was already on the page before capture started, so its caller is unknown.' : 'The caller could not be determined (no page script frame in the stack).' }}
            </p>
            <p v-if="row.event.element">
              Element: <code>{{ row.event.element }}</code>
              <Button size="small" severity="secondary" class="mini" icon="pi pi-eye" label="Highlight" :disabled="row.history" @click="store.highlight(row)" />
              <Button v-if="store.state.highlighting" size="small" severity="secondary" class="mini" icon="pi pi-eye-slash" label="Clear highlight" @click="store.clearHighlight()" />
            </p>
            <p class="hint">Data layer: <code>{{ row.event.layer }}</code> · sequence {{ row.event.seq }}</p>
          </template>
          <template v-else-if="row.request">
            <p>
              Sent to <code>{{ row.request.host }}</code>
              <span v-if="row.request.trackingId"> for <code>{{ row.request.trackingId }}</code></span>
            </p>
            <p class="hint">Took {{ Math.round(row.request.durationMs) }} ms. Observed through the DevTools network log.</p>
          </template>
          <p v-else class="hint">{{ row.nav?.url }}</p>
        </div>
      </template>

      <pre v-else class="gtm-raw">{{ raw }}</pre>
    </div>
  </section>
</template>
