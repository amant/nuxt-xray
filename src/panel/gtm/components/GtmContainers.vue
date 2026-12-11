<script setup lang="ts">
import Tag from 'primevue/tag';
import { computed, inject } from 'vue';
import { gtmKey } from '../../viewerContext';
import { VENDORS } from '../requests';
import { clock } from './format';

const store = inject(gtmKey)!;
const KIND: Record<string, string> = { gtm: 'GTM container', ga4: 'GA4 property', ads: 'Google Ads', ua: 'Universal Analytics', floodlight: 'Floodlight', gtag: 'gtag', other: 'Other' };

const layers = computed(() => store.state.meta?.layers ?? []);
</script>

<template>
  <div class="diag-view gtm-containers">
    <h4>Containers and tags found on the page</h4>
    <p class="hint pad">
      Found from the page's scripts, <code>window.google_tag_manager</code> and <code>gtag('config')</code> calls. GTM does not expose which tags a container
      contains or fired, so tags are inferred from the requests below.
    </p>
    <table v-if="store.containers.value.length" class="gtm-table">
      <thead>
        <tr><th scope="col">ID</th><th scope="col">Kind</th><th scope="col">Runtime</th><th scope="col">Found via</th><th scope="col">Data layer</th></tr>
      </thead>
      <tbody>
        <tr v-for="c in store.containers.value" :key="c.id">
          <td><code>{{ c.id }}</code></td>
          <td>{{ KIND[c.kind] ?? c.kind }}</td>
          <td><Tag :value="c.loaded ? 'running' : 'not detected'" :severity="c.loaded ? 'success' : 'secondary'" /></td>
          <td>{{ c.via.join(', ') }}</td>
          <td>{{ c.layer ?? 'dataLayer' }}</td>
        </tr>
      </tbody>
    </table>
    <p v-else class="empty">No Google Tag Manager or gtag containers detected.</p>

    <h4>Data layers</h4>
    <table v-if="layers.length" class="gtm-table">
      <thead><tr><th scope="col">Name</th><th scope="col">Items</th><th scope="col">Capture</th></tr></thead>
      <tbody>
        <tr v-for="l in layers" :key="l.name">
          <td><code>{{ l.name }}</code></td>
          <td>{{ l.length }}</td>
          <td><Tag :value="l.hooked ? 'hooked' : 'not hooked'" :severity="l.hooked ? 'success' : 'warn'" /></td>
        </tr>
      </tbody>
    </table>
    <p v-else class="empty">No data layer found yet.</p>

    <h4>Tracking vendors seen in network requests</h4>
    <table v-if="store.vendorsSeen.value.length" class="gtm-table">
      <thead><tr><th scope="col">Vendor</th><th scope="col">Requests</th><th scope="col">Failed or blocked</th><th scope="col">IDs</th><th scope="col">Hosts</th><th scope="col">Last</th></tr></thead>
      <tbody>
        <tr v-for="v in store.vendorsSeen.value" :key="v.vendor">
          <td>{{ VENDORS[v.vendor] }}</td>
          <td>{{ v.requests }}</td>
          <td><Tag v-if="v.failed" :value="String(v.failed)" severity="danger" /><span v-else>0</span></td>
          <td>{{ v.ids.join(', ') || '—' }}</td>
          <td>{{ v.hosts.join(', ') }}</td>
          <td>{{ clock(v.last) }}</td>
        </tr>
      </tbody>
    </table>
    <p v-else class="empty">No tracking requests seen since DevTools was opened.</p>
  </div>
</template>
