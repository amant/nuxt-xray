<script setup lang="ts">
import Button from 'primevue/button';
import InputText from 'primevue/inputtext';
import { computed, inject, nextTick, ref, watch } from 'vue';
import Checkbox from 'primevue/checkbox';
import type { PropEntry, SerializedValue } from '../../shared/protocol';
import { storeKey, viewerKey } from '../viewerContext';
import { isContainer, toPlain, unwrapRefs } from '../valueUtils';
import JsonEditor from './JsonEditor.vue';
import ValueNode from './ValueNode.vue';

const props = defineProps<{ prop: PropEntry; componentRef: string }>();
const store = inject(storeKey)!;
const viewer = inject(viewerKey, null);

const eff = computed(() => unwrapRefs(props.prop.value).value);

type Kind = 'boolean' | 'string' | 'number' | 'json' | 'locked' | 'readonly';
const kind = computed<Kind>(() => {
  const v = eff.value;
  const types = props.prop.declaredTypes;
  if (v.t === 'redacted') return 'locked';
  if (v.t === 'boolean') return 'boolean';
  if (v.t === 'string') return 'string';
  if (v.t === 'number' && typeof v.v === 'number') return 'number';
  if (v.t === 'undefined' || v.t === 'null') {
    if (types?.length === 1) {
      if (types[0] === 'Boolean') return 'boolean';
      if (types[0] === 'String') return 'string';
      if (types[0] === 'Number') return 'number';
    }
    return 'json';
  }
  if (isContainer(v)) return 'json';
  return 'readonly';
});

const draft = ref('');
const error = ref('');
const editingJson = ref(false);
// Values read as text first; the editor opens on Edit and closes on apply, cancel or Escape.
const editing = ref(false);
const editorEl = ref<HTMLElement | null>(null);
const rowEl = ref<HTMLElement | null>(null);
const canEdit = computed(() => kind.value === 'boolean' || kind.value === 'string' || kind.value === 'number');
async function startEdit() {
  resetDraft();
  editing.value = true;
  await nextTick();
  editorEl.value?.querySelector<HTMLElement>('input')?.focus();
}
function cancelEdit() {
  resetDraft();
  editing.value = false;
  void nextTick(() => rowEl.value?.querySelector<HTMLElement>('.prop-edit')?.focus());
}
const inlineEditor = computed(() => {
  const v = eff.value;
  return v.t === 'boolean' || (v.t === 'string' && !v.truncated) || (v.t === 'number' && typeof v.v === 'number');
});
const draftChanged = computed(() => {
  const v = eff.value;
  if (v.t === 'string') return draft.value !== v.v;
  if (v.t === 'number') return draft.value.trim() === '' || Number(draft.value) !== v.v;
  return false;
});

function resetDraft() {
  const v = eff.value;
  error.value = '';
  if (kind.value === 'string') draft.value = v.t === 'string' ? v.v : '';
  else if (kind.value === 'number') draft.value = v.t === 'number' ? String(v.v) : '';
  else if (kind.value === 'json') draft.value = jsonOriginal.value;
}
// The full value fetched on demand replaces the truncated one the editor started from.
const loaded = ref<SerializedValue | null>(null);
const loadingFull = ref(false);
const source = computed(() => loaded.value ?? props.prop.value);
const jsonOriginal = computed(() => (eff.value.t === 'undefined' ? 'null' : JSON.stringify(toPlain(source.value).value, null, 2)));
const lossy = computed(() => kind.value === 'json' && toPlain(source.value).lossy && eff.value.t !== 'undefined');
const canLoadFull = computed(() => !!viewer && !loaded.value);
async function loadFull() {
  if (!viewer) return;
  loadingFull.value = true;
  try {
    const v = await viewer.resolve([props.prop.key]);
    if (v) {
      loaded.value = v;
      resetDraft();
    }
  } finally {
    loadingFull.value = false;
  }
}
function closeJson() {
  resetDraft();
  editingJson.value = false;
  void nextTick(() => rowEl.value?.querySelector<HTMLElement>('.prop-edit')?.focus());
}

watch(() => [props.prop.value, props.componentRef], () => {
  loaded.value = null;
  resetDraft();
}, { immediate: true });

function apply() {
  error.value = '';
  if (kind.value === 'number') {
    const n = Number(draft.value);
    if (draft.value.trim() === '' || !Number.isFinite(n)) {
      error.value = 'Enter a finite number.';
      return;
    }
    void store.editProp(props.prop.key, n);
    editing.value = false;
  } else if (kind.value === 'string') {
    void store.editProp(props.prop.key, draft.value);
    editing.value = false;
  } else if (kind.value === 'json') {
    try {
      const parsed = JSON.parse(draft.value);
      void store.editProp(props.prop.key, parsed);
      closeJson();
    } catch (e) {
      error.value = `Invalid JSON: ${(e as Error).message}`;
    }
  }
}

</script>

<template>
  <div ref="rowEl" class="prop" :class="{ edited: !!prop.override }">
    <div class="prop-head">
      <span class="key">{{ prop.key }}</span>
      <span v-if="prop.required" class="chip" title="Required prop">required</span>
      <span v-if="prop.declaredTypes" class="chip type">{{ prop.declaredTypes.join(' | ') }}</span>
      <span v-else-if="!prop.declared" class="chip" title="Not declared in the component's props option">undeclared</span>
      <button v-if="prop.override" type="button" class="vbtn mini prop-restore" :aria-label="`Restore ${prop.key}`" title="Restore original value" @click="store.restoreProp(prop.key)"><i class="pi pi-undo" /></button>

      <ValueNode v-if="inlineEditor" inline :value="prop.value" :path="[prop.key]" :depth="1">
        <template v-if="editing" #value>
          <span ref="editorEl" class="editor" @keydown.esc.stop="cancelEdit">
            <label v-if="kind === 'boolean'" class="check">
              <Checkbox binary :model-value="eff.t === 'boolean' && eff.v" :aria-label="`Edit ${prop.key}`" @update:model-value="store.editProp(prop.key, $event); editing = false" />
              <span>{{ eff.t === 'boolean' ? String(eff.v) : 'unset' }}</span>
            </label>
            <template v-else>
              <InputText v-model="draft" class="text" :aria-label="`Edit ${prop.key}`" :invalid="!!error" :type="kind === 'number' ? 'number' : 'text'" step="any" @keydown.enter="apply" />
              <Button size="small" severity="primary" class="mini primary" title="Apply (Enter)" @click="apply" label="apply" />
              <Button size="small" severity="secondary" class="mini" title="Cancel (Escape)" @click="cancelEdit" label="cancel" />
              <span v-if="draftChanged" class="hint" role="status">Unapplied</span>
            </template>
          </span>
        </template>
        <template #actions>
          <button v-if="canEdit && !editing" type="button" class="vbtn mini prop-edit" :aria-label="`Edit ${prop.key}`" :title="`Edit ${prop.key}`" @click="startEdit"><i class="pi pi-pencil" /></button>
        </template>
      </ValueNode>
      <span v-else-if="kind !== 'json'" class="editor" @keydown.esc.stop="cancelEdit">
        <span v-if="kind === 'string' || kind === 'number'" ref="editorEl" class="prop-value">
          <template v-if="editing">
            <InputText v-model="draft" class="text" :aria-label="`Edit ${prop.key}`" :invalid="!!error" :type="kind === 'number' ? 'number' : 'text'" step="any" @keydown.enter="apply" />
            <Button size="small" severity="primary" class="mini primary" title="Apply (Enter)" @click="apply" label="apply" />
            <Button size="small" severity="secondary" class="mini" title="Cancel (Escape)" @click="cancelEdit" label="cancel" />
          </template>
        </span>
        <span v-else-if="kind === 'locked'" class="hint">redacted: reveal before editing</span>
        <span v-else-if="kind === 'readonly'" class="hint">not editable</span>
      </span>
    </div>

    <JsonEditor
      v-if="editingJson && kind === 'json'" v-model="draft" :original="jsonOriginal" :label="prop.key" :lossy="lossy" :can-load="canLoadFull" :loading="loadingFull"
      @apply="apply" @cancel="closeJson" @revert="resetDraft" @load-full="loadFull"
    />
    <div v-if="error" class="error" role="alert">{{ error }}</div>

    <ValueNode v-if="!inlineEditor" :value="prop.value" :path="[prop.key]" :depth="1">
      <template #actions>
        <button v-if="canEdit && !editing" type="button" class="vbtn mini prop-edit" :aria-label="`Edit ${prop.key}`" :title="`Edit ${prop.key}`" @click="startEdit"><i class="pi pi-pencil" /></button>
        <button
          v-else-if="kind === 'json'" type="button" class="vbtn mini prop-edit" :aria-pressed="editingJson"
          :aria-label="`Edit ${prop.key} as JSON`" :title="editingJson ? `Close JSON editor for ${prop.key}` : `Edit ${prop.key} as JSON`"
          @click="editingJson = !editingJson"
        ><i class="pi pi-pencil" /></button>
      </template>
    </ValueNode>
  </div>
</template>
