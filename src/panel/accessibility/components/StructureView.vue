<script setup lang="ts">
import Button from 'primevue/button';
import Select from 'primevue/select';
import { computed } from 'vue';
import { INVENTORY_KINDS, formatLocator, type InventoryKind } from '../../../shared/accessibility-protocol';
import { time, useA11y } from '../useA11y';
import NodeActions from './NodeActions.vue';

const a = useA11y();
const { state, inventories } = a;

const LABELS: Record<InventoryKind, string> = {
  headings: 'Headings',
  landmarks: 'Landmarks',
  images: 'Images',
  controls: 'Interactive controls',
  forms: 'Form fields',
  aria: 'ARIA usage',
};
const FLAGS: Record<string, string> = {
  'empty-name': 'No accessible name',
  'skipped-level': 'Skipped heading level',
  'broken-reference': 'Broken ID reference',
};
const kinds = INVENTORY_KINDS.map((k) => ({ value: k, label: LABELS[k] }));
const inv = computed(() => inventories.value[state.inventoryKind] ?? null);
const flagLabel = (f: string) => FLAGS[f] ?? f;
</script>

<template>
  <div class="diag-view a11y-structure">
    <div class="a11y-filters">
      <Select v-model="state.inventoryKind" :options="kinds" option-label="label" option-value="value" aria-label="Inventory" />
      <Button size="small" class="mini" icon="pi pi-list" :label="inv ? 'Refresh' : 'Load'" :loading="state.inventoryBusy" :disabled="state.inventoryBusy || !state.enabled" @click="a.loadInventory()" />
    </div>
    <p class="hint">Names are computed from the DOM (accname algorithm), not read from Chrome's accessibility tree; they can differ in edge cases.</p>
    <p v-if="!inv" class="empty">Load the {{ LABELS[state.inventoryKind].toLowerCase() }} inventory to inspect it. Nothing is collected until you ask.</p>
    <template v-else>
      <p class="hint">
        {{ inv.total }} item(s) at {{ time(inv.createdAt) }}<span v-if="inv.truncated"> — showing the first {{ inv.items.length }}</span>.
      </p>
      <ol class="a11y-inventory" :aria-label="LABELS[inv.kind]">
        <li
          v-for="(it, i) in inv.items"
          :key="i"
          class="finding"
          :class="{ hidden: it.hidden }"
          :style="inv.kind === 'headings' && it.level ? { marginInlineStart: `${(it.level - 1) * 12}px` } : undefined"
        >
          <div class="a11y-node-head">
            <code>{{ it.tag }}<template v-if="it.level"> (h{{ it.level }})</template></code>
            <span v-if="it.role" class="pill info">{{ it.role }}</span>
            <span v-if="it.hidden" class="pill muted">hidden</span>
            <span v-if="it.inShadowRoot" class="pill muted">shadow DOM</span>
            <span v-for="f in it.flags" :key="f" class="pill warn">⚠ {{ flagLabel(f) }}</span>
          </div>
          <dl class="meta">
            <dt>Computed name</dt><dd>{{ it.name || '(empty)' }}</dd>
            <template v-if="it.description"><dt>Description</dt><dd>{{ it.description }}</dd></template>
            <template v-for="(v, k) in it.attributes" :key="k"><dt>{{ k }}</dt><dd><code>{{ v }}</code></dd></template>
          </dl>
          <NodeActions :target="it.target" :locator="it.locator" :label="it.name || formatLocator(it.locator)" component />
        </li>
      </ol>
    </template>
  </div>
</template>
