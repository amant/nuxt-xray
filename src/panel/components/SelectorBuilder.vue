<script setup lang="ts">
import { computed, inject, onBeforeUnmount, reactive, ref, watch } from 'vue';
import Button from 'primevue/button';
import { buildSelector, type SelectorModel, type SelectorOptions } from '../../shared/selector';
import { storeKey } from '../viewerContext';

const props = defineProps<{ model: SelectorModel; suggested: SelectorOptions }>();
const store = inject(storeKey)!;

const opts = reactive<SelectorOptions>({ ...props.suggested, disabledClasses: [...props.suggested.disabledClasses] });
const own = computed(() => props.model.segments[props.model.segments.length - 1]!);
const selector = computed(() => buildSelector(props.model, opts));
const depth = computed(() => props.model.segments.length);
const count = ref<{ count: number; error?: string } | null>(null);

type Flag = 'tag' | 'id' | 'classes' | 'testid' | 'nth' | 'ancestors';
const toggles = computed<{ key: Flag; label: string; available: boolean; title: string }[]>(() => [
  { key: 'tag', label: 'tag', available: true, title: 'Element name' },
  { key: 'id', label: '#id', available: props.model.segments.some((s) => s.id), title: 'Element id' },
  { key: 'classes', label: '.class', available: props.model.segments.some((s) => s.classes.length), title: 'Class names' },
  { key: 'testid', label: '[data-testid]', available: props.model.segments.some((s) => s.testid), title: 'Test attribute (data-testid, data-test, data-cy, data-qa)' },
  { key: 'nth', label: ':nth-child', available: true, title: 'Position among siblings' },
  { key: 'ancestors', label: 'ancestors', available: depth.value > 1, title: 'Include the parent chain' },
]);

function toggleClass(c: string) {
  const i = opts.disabledClasses.indexOf(c);
  if (i === -1) opts.disabledClasses.push(c);
  else opts.disabledClasses.splice(i, 1);
}
async function copySelector() {
  await store.copy(selector.value);
  store.toast('Copied selector');
}
function reset() {
  Object.assign(opts, props.suggested, { disabledClasses: [...props.suggested.disabledClasses] });
}

let timer: ReturnType<typeof setTimeout> | undefined;
let seq = 0;
watch(
  selector,
  (sel) => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const mine = ++seq;
      const r = await store.countSelector(sel);
      if (mine === seq) count.value = r;
    }, 150);
  },
  { immediate: true },
);
onBeforeUnmount(() => clearTimeout(timer));

const status = computed(() => {
  const c = count.value;
  if (!c) return null;
  if (c.error) return { cls: 'bad', text: 'invalid selector' };
  if (c.count === 1) return { cls: 'ok', text: 'matches 1 element' };
  return { cls: c.count === 0 ? 'bad' : 'warn', text: `matches ${c.count} elements` };
});
</script>

<template>
  <div class="sel-builder">
    <div class="sel-row">
      <code class="sel-code" aria-label="CSS selector">{{ selector }}</code>
      <Button size="small" severity="secondary" class="mini" label="copy" title="Copy selector" @click="copySelector" />
      <Button size="small" severity="secondary" class="mini" label="reset" title="Back to the suggested minimal unique selector" @click="reset" />
      <span v-if="status" class="sel-count" :class="status.cls" aria-live="polite">{{ status.text }}</span>
    </div>
    <div class="sel-toggles" role="group" aria-label="Selector parts">
      <button
        v-for="t in toggles"
        :key="t.key"
        type="button"
        class="sel-toggle"
        :title="t.title"
        :aria-pressed="opts[t.key]"
        :disabled="!t.available"
        @click="opts[t.key] = !opts[t.key]"
      >{{ t.label }}</button>
    </div>
    <div v-if="own.classes.length > 1" class="sel-toggles" role="group" aria-label="Classes">
      <button
        v-for="c in own.classes"
        :key="c"
        type="button"
        class="sel-toggle"
        :aria-pressed="opts.classes && !opts.disabledClasses.includes(c)"
        :disabled="!opts.classes"
        @click="toggleClass(c)"
      >.{{ c }}</button>
    </div>
  </div>
</template>
