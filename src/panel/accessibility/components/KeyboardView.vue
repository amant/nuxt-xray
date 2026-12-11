<script setup lang="ts">
import Button from 'primevue/button';
import { computed } from 'vue';
import { formatLocator } from '../../../shared/accessibility-protocol';
import { time, useA11y } from '../useA11y';
import NodeActions from './NodeActions.vue';

const a = useA11y();
const { state, tabOrder, focusRecords, liveActions } = a;
const positive = computed(() => tabOrder.value?.stops.filter((s) => s.positiveTabIndex).length ?? 0);
</script>

<template>
  <div class="diag-view a11y-keyboard">
    <section aria-labelledby="a11y-tab-title">
      <h3 id="a11y-tab-title">Estimated tab order</h3>
      <p class="hint">Computed from DOM order and tabindex. Real browser behaviour can differ; record focus below to compare.</p>
      <div class="a11y-filters">
        <Button size="small" class="mini" icon="pi pi-sort-numeric-down" :label="tabOrder ? 'Recompute' : 'Compute tab order'" :loading="state.tabOrderBusy" :disabled="state.tabOrderBusy || !state.enabled" @click="a.loadTabOrder()" />
        <Button
          v-if="state.overlay !== 'tab-order'"
          size="small"
          severity="secondary"
          class="mini"
          icon="pi pi-eye"
          label="Show on page"
          :disabled="!tabOrder || !liveActions"
          @click="a.showTabOrderOverlay()"
        />
        <Button v-else size="small" severity="secondary" class="mini" label="Hide overlay" @click="a.clearOverlays()" />
      </div>
      <template v-if="tabOrder">
        <p class="hint">
          {{ tabOrder.total }} stop(s) at {{ time(tabOrder.createdAt) }}<span v-if="tabOrder.truncated"> — showing {{ tabOrder.stops.length }}</span>.
          <span v-if="positive" class="pill warn">⚠ {{ positive }} positive tabindex</span>
        </p>
        <ol class="a11y-taborder">
          <li v-for="s in tabOrder.stops" :key="s.index" class="finding">
            <span class="a11y-index">{{ s.index + 1 }}</span>
            <code>{{ s.tag }}</code>
            <span v-if="s.role" class="pill info">{{ s.role }}</span>
            <span>{{ s.name || '(no name)' }}</span>
            <span v-if="s.positiveTabIndex" class="pill warn">⚠ tabindex={{ s.tabIndex }}</span>
            <span v-if="s.inShadowRoot" class="pill muted">shadow DOM</span>
            <NodeActions :target="s.target" :locator="s.locator" :label="s.name || formatLocator(s.locator)" />
          </li>
        </ol>
      </template>
    </section>

    <section aria-labelledby="a11y-focus-title">
      <h3 id="a11y-focus-title">Focus recording</h3>
      <p class="hint">Records which element receives focus while you use the page. No keystrokes or values are recorded.</p>
      <div class="a11y-filters">
        <Button v-if="!state.focus.active" size="small" class="mini" icon="pi pi-circle-fill" label="Start recording" :disabled="!state.enabled" @click="a.startFocusRecording()" />
        <Button v-else size="small" severity="danger" class="mini" icon="pi pi-stop" label="Stop recording" @click="a.stopFocusRecording()" />
        <Button size="small" severity="secondary" class="mini" label="Clear" :disabled="!focusRecords.length" @click="a.clearFocusRecords()" />
        <span v-if="state.focus.active" class="pill bad" role="status">● Recording since {{ time(state.focus.startedAt) }}</span>
      </div>
      <p v-if="state.focus.dropped" class="notice">{{ state.focus.dropped }} earlier focus change(s) were dropped (limit reached).</p>
      <p v-if="!focusRecords.length" class="empty">No focus changes recorded.</p>
      <table v-else class="a11y-focus">
        <thead><tr><th scope="col">#</th><th scope="col">Element</th><th scope="col">Estimated position</th><th scope="col">Actions</th></tr></thead>
        <tbody>
          <tr v-for="r in focusRecords" :key="r.seq">
            <td>{{ r.seq }}</td>
            <td><code>{{ r.tag }}</code> {{ r.name || '(no name)' }}</td>
            <td>{{ r.estimatedIndex === null ? 'not in estimated order' : r.estimatedIndex + 1 }}</td>
            <td><NodeActions :target="r.target" :locator="r.locator" :label="r.name || formatLocator(r.locator)" /></td>
          </tr>
        </tbody>
      </table>
    </section>
  </div>
</template>
