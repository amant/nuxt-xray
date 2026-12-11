<script setup lang="ts">
import { computed, inject, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import Button from 'primevue/button';
import InputText from 'primevue/inputtext';
import ToggleSwitch from 'primevue/toggleswitch';
import Splitter from 'primevue/splitter';
import SplitterPanel from 'primevue/splitterpanel';
import Tree from 'primevue/tree';
import type { TreeNode as PrimeTreeNode } from 'primevue/treenode';
import type { TreeNode } from '../../shared/protocol';
import { storeKey } from '../viewerContext';
import ComponentDetails from './ComponentDetails.vue';
import TreeNodeView from './TreeNodeView.vue';

const store = inject(storeKey)!;
const q = ref(store.state.query);
watch(() => store.state.query, (value) => { q.value = value; });
let timer: ReturnType<typeof setTimeout> | undefined;
function onInput() {
  clearTimeout(timer);
  timer = setTimeout(() => void store.setQuery(q.value), 250);
}
onBeforeUnmount(() => clearTimeout(timer));

const placeholder = 'Search components';
const searchedAs = computed(() => store.state.searchKinds.join(' + '));
const matchPosition = computed(() => {
  const i = store.state.selected ? store.state.matchRefs.indexOf(store.state.selected) : -1;
  return i === -1 ? '' : `${i + 1} / `;
});

const treeEl = ref<HTMLElement | null>(null);

// Side-docked panels show one readable pane at a time; the width where a property row stops fitting beside the tree.
const NARROW_PX = 600;
const root = ref<{ $el: HTMLElement } | null>(null);
const narrow = ref(false);
const showDetails = ref(false);
let observer: ResizeObserver | undefined;
let savedScroll = 0;
onMounted(() => {
  const el = root.value?.$el;
  if (!el || typeof ResizeObserver === 'undefined') return;
  observer = new ResizeObserver(([entry]) => { narrow.value = entry!.contentRect.width < NARROW_PX; });
  observer.observe(el);
});
onBeforeUnmount(() => observer?.disconnect());
// Details open on click, Enter or a page pick (all change the selection); refreshes keep the selection and so never switch panes.
watch(() => store.state.selected, (sel, prev) => {
  if (sel && sel !== prev && narrow.value) openDetails();
});
function openDetails() {
  if (!showDetails.value) savedScroll = treeEl.value?.scrollTop ?? 0;
  showDetails.value = true;
}
async function backToTree() {
  showDetails.value = false;
  await nextTick();
  if (treeEl.value) treeEl.value.scrollTop = savedScroll;
  const sel = store.state.selected;
  const label = [...(treeEl.value?.querySelectorAll<HTMLElement>('[data-ref]') ?? [])].find((e) => e.dataset.ref === sel);
  (label?.closest('[role="treeitem"]') as HTMLElement | null)?.focus();
}
const treeHidden = computed(() => narrow.value && showDetails.value);
const detailsHidden = computed(() => narrow.value && !showDetails.value);
// Keep the selected node in view, e.g. after picking an element on the live page.
watch(
  () => [store.state.selected, store.state.roots] as const,
  async ([sel]) => {
    if (!sel) return;
    await nextTick();
    const el = [...(treeEl.value?.querySelectorAll<HTMLElement>('[data-ref]') ?? [])].find((e) => e.dataset.ref === sel);
    el?.scrollIntoView?.({ block: 'nearest' });
  },
  { flush: 'post' },
);

const tree = computed(() => {
  const expanded: Record<string, boolean> = {};
  const originals = new Map<string, TreeNode>();
  const map = (node: TreeNode): PrimeTreeNode => {
    originals.set(node.ref, node);
    if (node.children !== null && !store.state.collapsed.has(node.ref)) expanded[node.ref] = true;
    return {
      key: node.ref,
      label: node.name,
      data: node,
      leaf: node.childCount === 0,
      children: node.children?.map(map),
    };
  };
  const nodes = store.state.roots.map(map);
  return { nodes, expanded, originals };
});
const selection = computed(() => store.state.selected ? { [store.state.selected]: true } : {});
function toggle(node: PrimeTreeNode) {
  const original = tree.value.originals.get(node.key);
  if (original) void store.toggleExpanded(original);
}
// The selection is controlled by the store, so activating the selected row again must still open its details.
function select(node: PrimeTreeNode) {
  if (!tree.value.originals.has(node.key)) return;
  void store.select(node.key);
  if (narrow.value) openDetails();
}
</script>

<template>
  <Splitter ref="root" class="inspector-split" :class="{ single: narrow }" state-key="xray.inspectorSplit" state-storage="local" :gutter-size="2" :step="2">
    <SplitterPanel :size="40" :min-size="15" class="tree-pane" :class="{ 'pane-hidden': treeHidden }">
      <div class="pane-toolbar">
        <InputText v-model="q" class="search" type="search" aria-label="Search components" :placeholder="placeholder" @input="onInput" />
        <template v-if="q.trim()">
          <label class="filter-toggle" title="Hide branches without a match instead of only marking matches">
            <ToggleSwitch :model-value="store.state.filterMatches" aria-label="Filter to matches" @update:model-value="store.setFilterMatches($event)" />
            <span>Filter to matches</span>
          </label>
          <Button size="small" severity="secondary" icon="pi pi-chevron-up" aria-label="Previous match" :disabled="!store.state.matchRefs.length" @click="store.stepMatch(-1)" />
          <Button size="small" severity="secondary" icon="pi pi-chevron-down" aria-label="Next match" :disabled="!store.state.matchRefs.length" @click="store.stepMatch(1)" />
          <span v-if="searchedAs" class="match-count" title="How the search text was interpreted. Prefix with css:, xpath:, tag:, text: or name: to force a mode.">as {{ searchedAs }}</span>
          <span class="match-count" aria-live="polite">{{ matchPosition }}{{ store.state.matchRefs.length }} match{{ store.state.matchRefs.length === 1 ? '' : 'es' }}</span>
        </template>
        <Button
          size="small"
          :severity="store.state.picking ? 'primary' : 'secondary'"
          icon="pi pi-bullseye"
          :title="store.state.picking ? 'Cancel picking' : 'Click an element on the page to select its component'"
          :aria-pressed="store.state.picking"
          :disabled="!store.state.roots.length"
          :aria-label="store.state.picking ? 'Cancel picking' : 'Pick from page'"
          @click="store.togglePicking()"
        />
        <Button size="small" severity="secondary" icon="pi pi-angle-double-down" title="Expand all" aria-label="Expand all" :disabled="!store.state.roots.length" @click="store.expandAll()" />
        <Button size="small" severity="secondary" icon="pi pi-angle-double-up" title="Collapse all" aria-label="Collapse all" :disabled="!store.state.roots.length" @click="store.collapseAll()" />
      </div>
      <div ref="treeEl" class="tree">
        <div v-if="store.state.noRuntime" class="empty">
          No accessible Vue runtime found. See <a href="#" @click.prevent="store.setTab('diagnostics')">Runtime info</a> for what was detected.
          <a href="#" @click.prevent="store.setTab('gtm')">GTM</a> and <a href="#" @click.prevent="store.setTab('accessibility')">Accessibility</a> still work on this page.
        </div>
        <div v-else-if="store.state.queryError" class="empty">{{ store.state.queryError }}</div>
        <div v-else-if="!store.state.roots.length" class="empty">
          {{ store.state.query ? 'No component matches your search.' : 'No mounted components.' }}
        </div>
        <Tree
          v-else
          :value="tree.nodes"
          :expanded-keys="{ ...tree.expanded }"
          :selection-keys="selection"
          selection-mode="single"
          :meta-key-selection="false"
          aria-label="Vue components"
          @node-expand="toggle"
          @node-collapse="toggle"
          :pt="{ nodeToggleButton: { 'aria-label': 'Toggle children' } }"
          @node-select="select"
          @node-unselect="select"
        >
          <template #nodetoggleicon="{ expanded }"><i class="pi pi-caret-right disclosure" :class="{ open: expanded }" aria-hidden="true" /></template>
          <template #default="{ node }">
            <TreeNodeView :node="node.data" />
          </template>
        </Tree>
        <div v-if="store.state.truncated" class="notice warn">The tree is large; only the first 5000 nodes were scanned. Narrow the search to find specific components.</div>
      </div>
    </SplitterPanel>
    <SplitterPanel :size="60" :min-size="15" class="detail-pane" :class="{ 'pane-hidden': detailsHidden }">
      <ComponentDetails :narrow="narrow" @back="backToTree" />
    </SplitterPanel>
  </Splitter>
</template>
<style scoped>
.inspector-split {
  border: 0;
}
</style>