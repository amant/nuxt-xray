<script setup lang="ts">
import { computed, inject, ref, watch } from 'vue';
import type { SerializedValue } from '../../shared/protocol';
import { viewerKey } from '../viewerContext';
import { childrenOf, isContainer, isTruncated, pathKey, preview, primitiveText, toClipboardText, unwrapRefs } from '../valueUtils';

const props = defineProps<{
  name?: string;
  value: SerializedValue;
  path: string[];
  depth: number;
  /** An ancestor matched the search, so everything below stays visible. */
  forceShow?: boolean;
  inline?: boolean;
}>();

const ctx = inject(viewerKey)!;

/** Replaces the server-provided value after an explicit reveal or lazy load. */
const override = ref<SerializedValue | null>(null);
const loadedByUser = ref(false);
const loading = ref(false);
// A bulk expand/collapse request is applied when a node mounts; PayloadView remounts the tree for each request.
const open = ref(ctx.expansionRequest?.value?.expanded ?? props.depth < ctx.autoExpandDepth);

const shown = computed(() => override.value ?? props.value);
const unwrapped = computed(() => unwrapRefs(shown.value));
const eff = computed(() => unwrapped.value.value);
const key = computed(() => pathKey(props.path));
const kids = computed(() => childrenOf(eff.value));
const container = computed(() => isContainer(eff.value));
const truncated = computed(() => isTruncated(eff.value));
const redacted = computed(() => eff.value.t === 'redacted');
const reactiveTag = computed(() => shown.value.r ?? eff.value.r);

const isMatch = computed(() => ctx.matches.value.has(key.value));
const forcedOpen = computed(() => ctx.ancestors.value.has(key.value));
const isChanged = computed(() => ctx.changed.value.has(key.value));
const searching = computed(() => ctx.searching.value);
const expanded = computed(() =>
  (forcedOpen.value && searching.value && ctx.expansionRequest?.value?.expanded !== false) || open.value,
);

// While searching, hide branches without any match.
const visible = computed(
  () => !searching.value || props.path.length === 0 || props.forceShow || isMatch.value || forcedOpen.value,
);

watch(
  () => props.value,
  async () => {
    if (!loadedByUser.value) {
      override.value = null;
      return;
    }
    override.value = await ctx.resolve(props.path); // keep revealed / loaded data fresh on refresh
  },
);

async function reveal() {
  loading.value = true;
  try {
    const v = await ctx.resolve(props.path);
    if (v) {
      override.value = v;
      loadedByUser.value = true;
      if (isContainer(unwrapRefs(v).value)) open.value = true;
    }
  } finally {
    loading.value = false;
  }
}

function hide() {
  override.value = null;
  loadedByUser.value = false;
}

const display = computed(() => (container.value ? preview(eff.value) : primitiveText(eff.value)));
// An expanded container shows its children, so its one-line preview is redundant (kept for empty ones).
const showPreview = computed(() => !(container.value && expanded.value && kids.value.length > 0));
const typeClass = computed(() => `t-${eff.value.t}`);

function toggle() {
  if (container.value) open.value = !open.value;
}

const canCopy = computed(() => !redacted.value);
</script>

<template>
  <div v-if="visible" class="vn" :class="{ inline }">
    <div class="row" :class="{ changed: isChanged, match: isMatch && searching }" @click="toggle">
      <button v-if="container" type="button" class="vbtn value-toggle" :aria-label="`${expanded ? 'Collapse' : 'Expand'} ${name ?? 'value'}`"
        :aria-expanded="expanded" @click.stop="toggle"><i class="pi pi-chevron-right chev" :class="{ open: expanded }" /></button>
      <span v-else-if="!inline" class="caret leaf" />
      <span v-if="name !== undefined" class="key">{{ name }}</span>
      <span v-if="name !== undefined" class="colon">:</span>
      <slot name="value">
        <span v-if="showPreview" class="val" :class="typeClass" :title="display">{{ display }}</span>
      </slot>
      <span v-if="reactiveTag" class="badge reactive" :title="`Vue ${reactiveTag} proxy`">{{ reactiveTag }}</span>
      <span v-for="(r, i) in unwrapped.refs" :key="i" class="badge ref">{{ r }}</span>
      <span v-if="redacted || truncated || (loadedByUser && override)" class="actions persistent" @click.stop>
        <button type="button" v-if="redacted" class="vbtn mini" :disabled="loading" title="Reveal this redacted value" @click="reveal">reveal</button>
        <button type="button" v-else-if="truncated" class="vbtn mini" :disabled="loading" title="Load the full value" @click="reveal">load</button>
        <button type="button" v-if="loadedByUser && !redacted && eff.t !== 'redacted' && override" class="vbtn mini" title="Hide again" @click="hide">hide</button>
      </span>
      <span class="actions" @click.stop>
        <slot name="actions" />
        <button type="button" v-if="canCopy" class="vbtn mini" title="Copy value" aria-label="Copy value" @click="ctx.copy(toClipboardText(shown), 'value')"><i class="pi pi-copy" /></button>
        <button type="button" class="vbtn mini" title="Copy property path" aria-label="Copy property path" @click="ctx.copy(ctx.formatPath(path), 'path')"><i class="pi pi-sitemap" /></button>
      </span>
    </div>
    <div v-if="container && expanded" class="children">
      <ValueNode
        v-for="c in kids"
        :key="c.segment"
        :name="c.label"
        :value="c.value"
        :path="[...path, c.segment]"
        :depth="depth + 1"
        :force-show="forceShow || (isMatch && searching)"
      />
      <div v-if="truncated && !searching" class="more">
        <template v-if="kids.length === 0">not loaded</template>
        <template v-else>showing {{ kids.length }} of {{ eff.t === 'array' ? eff.length : (eff as any).size }}</template>
        <button type="button" class="vbtn mini" :disabled="loading" @click="reveal">load</button>
      </div>
    </div>
  </div>
</template>
