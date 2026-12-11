<script setup lang="ts">
import Button from 'primevue/button';
import Checkbox from 'primevue/checkbox';
import { computed, inject, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { formatJson, highlightJson, lineColToOffset, minifyJson, parseJson, sizeLabel } from '../jsonEditor';
import { storeKey } from '../viewerContext';

const props = defineProps<{
  modelValue: string;
  /** Text the draft started from; drives the "modified" state and Revert. */
  original: string;
  label: string;
  lossy?: boolean;
  /** The server sent a partial value that can be loaded in full. */
  canLoad?: boolean;
  loading?: boolean;
}>();
const emit = defineEmits<{
  'update:modelValue': [text: string];
  apply: [];
  cancel: [];
  revert: [];
  'load-full': [];
}>();

const store = inject(storeKey, null);
const uid = Math.random().toString(36).slice(2, 8);
const statusId = `je-status-${uid}`;

const ack = ref(false);
const copied = ref(false);
const area = ref<HTMLTextAreaElement | null>(null);
const gutter = ref<HTMLElement | null>(null);
const overlay = ref<HTMLElement | null>(null);
let copiedTimer: ReturnType<typeof setTimeout> | undefined;

const parsed = computed(() => parseJson(props.modelValue));
const valid = computed(() => parsed.value.ok);
const errorLine = computed(() => (parsed.value.ok ? null : parsed.value.line));
const lineCount = computed(() => props.modelValue.split('\n').length);
const modified = computed(() => props.modelValue !== props.original);
const html = computed(() => highlightJson(props.modelValue, errorLine.value));
const size = computed(() => sizeLabel(props.modelValue));
const blocked = computed(() => !!props.lossy && !ack.value);
const canApply = computed(() => valid.value && modified.value && !blocked.value);
const applyTitle = computed(() => {
  if (!valid.value) return 'Fix the JSON error first';
  if (blocked.value) return 'Acknowledge the data-loss warning first';
  if (!modified.value) return 'No changes to apply';
  return 'Apply (Cmd/Ctrl+Enter)';
});

watch(() => [props.original, props.lossy], () => { ack.value = false; });

function setText(text: string) {
  emit('update:modelValue', text);
}
function format() {
  if (parsed.value.ok) setText(formatJson(parsed.value.value));
}
function minify() {
  if (parsed.value.ok) setText(minifyJson(parsed.value.value));
}
async function copy() {
  try {
    if (store) await store.copy(props.modelValue);
    else await navigator.clipboard.writeText(props.modelValue);
    copied.value = true;
    clearTimeout(copiedTimer);
    copiedTimer = setTimeout(() => { copied.value = false; }, 1500);
  } catch {
    copied.value = false;
  }
}
function syncScroll() {
  const ta = area.value;
  if (!ta) return;
  if (gutter.value) gutter.value.scrollTop = ta.scrollTop;
  if (overlay.value) {
    overlay.value.scrollTop = ta.scrollTop;
    overlay.value.scrollLeft = ta.scrollLeft;
  }
}
function tryApply() {
  if (canApply.value) emit('apply');
}
function onKeydown(e: KeyboardEvent) {
  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
    e.preventDefault();
    tryApply();
    return;
  }
  if (e.key !== 'Enter' || e.shiftKey || e.altKey || e.isComposing) return;
  const ta = e.target as HTMLTextAreaElement;
  // Keep the indentation of the current line, one level deeper after an opening bracket.
  e.preventDefault();
  const before = ta.value.slice(0, ta.selectionStart);
  const indent = /^[ \t]*/.exec(before.slice(before.lastIndexOf('\n') + 1))![0];
  const extra = /[{[]\s*$/.test(before) ? '  ' : '';
  ta.setRangeText(`\n${indent}${extra}`, ta.selectionStart, ta.selectionEnd, 'end');
  setText(ta.value);
}
function onEsc(e: KeyboardEvent) {
  e.stopPropagation();
  emit('cancel');
}
function jumpToError() {
  const p = parsed.value;
  if (p.ok || p.line === null || p.col === null || !area.value) return;
  void nextTick(() => {
    const ta = area.value!;
    const offset = lineColToOffset(props.modelValue, p.line!, p.col!);
    ta.focus();
    ta.setSelectionRange(offset, offset);
    const lh = parseFloat(getComputedStyle(ta).lineHeight) || 20;
    ta.scrollTop = Math.max(0, (p.line! - 1) * lh - ta.clientHeight / 2);
    syncScroll();
  });
}

function focus() {
  area.value?.focus();
}
defineExpose({ focus });
onMounted(() => {
  area.value?.setSelectionRange(0, 0);
  focus();
  if (area.value) area.value.scrollTop = 0;
});
onBeforeUnmount(() => clearTimeout(copiedTimer));
</script>

<template>
  <section class="je" :class="{ invalid: !valid }" :aria-label="`JSON editor for ${label}`" @keydown.esc="onEsc">
    <header class="je-bar">
      <span class="je-title"><i class="pi pi-code" aria-hidden="true" /> <span class="key">{{ label }}</span></span>
      <span class="je-tools">
        <button type="button" class="vbtn je-tool" :disabled="!valid" title="Pretty-print with 2-space indent" @click="format"><i class="pi pi-align-justify" aria-hidden="true" /> Format</button>
        <button type="button" class="vbtn je-tool" :disabled="!valid" title="Remove all whitespace" @click="minify"><i class="pi pi-arrows-h" aria-hidden="true" /> Minify</button>
        <button type="button" class="vbtn je-tool" title="Copy the draft" @click="copy"><i class="pi" :class="copied ? 'pi-check' : 'pi-copy'" aria-hidden="true" /> {{ copied ? 'Copied' : 'Copy' }}</button>
      </span>
    </header>

    <div v-if="blocked" class="je-banner" role="alert">
      <i class="pi pi-exclamation-triangle" aria-hidden="true" />
      <div class="je-banner-text">
        <strong>This value can't be shown exactly.</strong>
        It was truncated or contains non-JSON data (undefined, Set, Date, …). Applying replaces the original with the JSON below.
        <div class="je-banner-actions">
          <Button v-if="canLoad" size="small" severity="secondary" class="mini" :loading="loading" label="Load full value" @click="emit('load-full')" />
          <label class="je-ack"><Checkbox v-model="ack" binary :input-id="`je-ack-${uid}`" /> <span>I understand</span></label>
        </div>
      </div>
    </div>

    <div class="je-body">
      <div ref="gutter" class="je-gutter" aria-hidden="true">
        <div v-for="n in lineCount" :key="n" class="je-num" :class="{ 'je-err': n === errorLine }">{{ n }}</div>
      </div>
      <div class="je-code">
        <pre ref="overlay" class="je-overlay" aria-hidden="true" v-html="html" />
        <textarea
          ref="area" class="je-area" :value="modelValue" wrap="off" spellcheck="false" autocomplete="off" autocapitalize="off"
          :aria-label="`Edit ${label} as JSON`" :aria-invalid="!valid" :aria-describedby="statusId"
          @input="setText(($event.target as HTMLTextAreaElement).value)" @scroll="syncScroll" @keydown="onKeydown"
        />
      </div>
    </div>
    <div :id="statusId" class="je-status" :class="valid ? 'ok' : 'bad'" :role="valid ? 'status' : 'alert'">
      <template v-if="parsed.ok">
        <i class="pi pi-check-circle" aria-hidden="true" /> <span>Valid JSON</span>
        <span class="je-meta">{{ lineCount }} {{ lineCount === 1 ? 'line' : 'lines' }} · {{ size }}</span>
      </template>
      <template v-else>
        <i class="pi pi-times-circle" aria-hidden="true" />
        <span>{{ parsed.message }}</span>
        <button v-if="parsed.line !== null" type="button" class="link-button" title="Jump to the error" @click="jumpToError">Ln {{ parsed.line }}, Col {{ parsed.col }}</button>
      </template>
      <span v-if="modified" class="chip je-mod">modified</span>
    </div>

    <footer class="je-foot">
      <span class="hint je-keys"><kbd>Esc</kbd> cancel · <kbd>⌘</kbd>/<kbd>Ctrl</kbd>+<kbd>↵</kbd> apply</span>
      <span class="je-actions">
        <Button size="small" severity="secondary" class="mini" label="Revert" title="Discard changes to the draft" :disabled="!modified" @click="emit('revert')" />
        <Button size="small" severity="secondary" class="mini" label="Cancel" title="Close without applying (Escape)" @click="emit('cancel')" />
        <Button size="small" severity="primary" class="mini primary" label="Apply" :title="applyTitle" :disabled="!canApply" @click="tryApply" />
      </span>
    </footer>
  </section>
</template>
