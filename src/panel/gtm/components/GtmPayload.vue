<script setup lang="ts">
import { computed, inject, provide } from 'vue';
import type { SerializedValue } from '../../../shared/protocol';
import ValueNode from '../../components/ValueNode.vue';
import { childrenOf, unwrapRefs } from '../../valueUtils';
import { formatPath, gtmKey, viewerKey } from '../../viewerContext';

const props = defineProps<{ value: SerializedValue; prefix?: string }>();
const store = inject(gtmKey)!;
const none = computed(() => new Set<string>());

// Captured payloads are complete snapshots; nothing is resolved lazily from the page.
provide(viewerKey, {
  changed: none,
  matches: none,
  ancestors: none,
  searching: computed(() => false),
  autoExpandDepth: 2,
  resolve: async () => null,
  copy: (text, what) => void store.copyText(text, what),
  formatPath: (path) => formatPath(props.prefix ?? 'payload', path),
});

const top = computed(() => childrenOf(unwrapRefs(props.value).value));
</script>

<template>
  <div class="gtm-payload">
    <template v-if="top.length">
      <ValueNode v-for="c in top" :key="c.segment" :name="c.label" :value="c.value" :path="[c.segment]" :depth="1" />
    </template>
    <ValueNode v-else :value="value" :path="[]" :depth="1" />
  </div>
</template>
