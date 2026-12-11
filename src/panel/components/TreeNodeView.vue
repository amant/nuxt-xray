<script setup lang="ts">
import { computed, inject } from 'vue';
import Button from 'primevue/button';
import Tag from 'primevue/tag';
import type { TreeNode } from '../../shared/protocol';
import { storeKey } from '../viewerContext';

const props = defineProps<{ node: TreeNode }>();
const store = inject(storeKey)!;

const f = computed(() => props.node.flags);

// Actions work on the selection, so a row that is not selected yet becomes the selection first.
async function run(action: () => Promise<void>) {
  if (store.state.selected !== props.node.ref) await store.select(props.node.ref);
  await action();
}
</script>

<template>
    <div
      class="tn-label"
      :data-ref="node.ref"
      :class="{ matched: node.matched, unmounted: f.unmounted }"
      @mouseenter="store.hover(node.ref)"
      @mouseleave="store.hover(null)"
    >
      <span class="tn-name" :class="{ anon: node.anonymous }">&lt;{{ node.name }}&gt;</span>
      <span class="uid">#{{ node.uid }}</span>
      <Tag v-if="f.async" severity="secondary" value="async" />
      <Tag v-if="f.teleported" severity="secondary" value="teleport" />
      <Tag v-if="f.suspense" severity="secondary" :value="f.suspense === 'pending' ? 'suspense: pending' : 'suspense'" />
      <Tag v-if="f.keepAlive" severity="secondary" value="keep-alive" />
      <span class="tn-actions" @click.stop @keydown.stop>
        <Button size="small" severity="secondary" text class="mini" icon="pi pi-eye" :title="`Highlight & scroll <${node.name}>`" :aria-label="`Highlight & scroll ${node.name}`" @click="run(store.highlightSelected)" />
        <Button size="small" severity="secondary" text class="mini" icon="pi pi-code" :title="`Reveal <${node.name}> in Elements`" :aria-label="`Reveal ${node.name} in Elements`" @click="run(store.revealInElements)" />
        <Button
          size="small" severity="secondary" text class="mini"
          :icon="store.state.sourceBusy ? 'pi pi-spinner pi-spin' : 'pi pi-file'"
          :disabled="store.state.sourceBusy"
          :title="store.state.sourceBusy ? 'Searching…' : `Reveal Source: find <${node.name}> in the loaded bundles and open it in the Sources panel`"
          :aria-label="`Reveal Source of ${node.name}`"
          @click="run(store.revealSource)"
        />
      </span>
    </div>
</template>
