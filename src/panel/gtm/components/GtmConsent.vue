<script setup lang="ts">
import Tag from 'primevue/tag';
import { computed, inject } from 'vue';
import { toPlain } from '../../valueUtils';
import { gtmKey } from '../../viewerContext';
import { clock } from './format';

const store = inject(gtmKey)!;
const entries = computed(() => Object.entries(store.consent.value.state));
const SOURCE = { events: 'replayed from recorded consent commands', google_tag_data: "read from Google's internal consent store (best effort)", none: 'unknown' } as const;

function describe(payload: Parameters<typeof toPlain>[0]): string {
  const v = toPlain(payload).value;
  return typeof v === 'object' && v ? JSON.stringify(v) : String(v);
}
</script>

<template>
  <div class="diag-view gtm-consent">
    <h4>Current consent state</h4>
    <p class="hint pad">Source: {{ SOURCE[store.consent.value.source] }}.</p>
    <table v-if="entries.length" class="gtm-table">
      <thead><tr><th scope="col">Type</th><th scope="col">State</th></tr></thead>
      <tbody>
        <tr v-for="[k, v] in entries" :key="k">
          <td><code>{{ k }}</code></td>
          <td><Tag :value="v" :severity="v === 'granted' ? 'success' : v === 'denied' ? 'danger' : 'secondary'" /></td>
        </tr>
      </tbody>
    </table>
    <p v-else class="empty">No Consent Mode commands were seen. The page may not use Consent Mode, or its default was set before capture started and could not be read.</p>

    <h4>Consent commands</h4>
    <table v-if="store.consentRows.value.length" class="gtm-table">
      <thead><tr><th scope="col">Time</th><th scope="col">Command</th><th scope="col">Values</th></tr></thead>
      <tbody>
        <tr v-for="r in store.consentRows.value" :key="r.id">
          <td class="gtm-time">{{ r.t === null ? 'history' : clock(r.t) }}</td>
          <td>{{ r.name }}</td>
          <td class="gtm-summary">{{ r.event ? describe(r.event.payload) : '' }}</td>
        </tr>
      </tbody>
    </table>
    <p v-else class="empty">No consent commands captured.</p>
  </div>
</template>
