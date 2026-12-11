<script setup lang="ts">
import Button from 'primevue/button';
import { computed, inject } from 'vue';
import Panel from 'primevue/panel';
import { storeKey } from '../viewerContext';
import PropRow from './PropRow.vue';
import SelectorBuilder from './SelectorBuilder.vue';
import ValueNode from './ValueNode.vue';
import ValueSection from './ValueSection.vue';
import { vChange } from '../motion/directives';

defineProps<{ narrow?: boolean }>();
const emit = defineEmits<{ back: [] }>();
const store = inject(storeKey)!;
const d = computed(() => store.state.details);
const overrides = computed(() => d.value?.props.filter((p) => p.override).length ?? 0);
const hasOverrides = computed(() => overrides.value > 0);
// Ordinary facts read as one quiet line; only abnormal states get an emphasised tag.
const facts = computed(() => {
  const st = d.value?.status;
  if (!st) return '';
  return [
    st.mounted ? 'mounted' : '',
    st.visible ? 'visible' : 'hidden',
    st.async ? 'async' : '',
    st.teleported ? 'teleported' : '',
    st.suspense ? `suspense: ${st.suspense}` : '',
    st.functional ? 'functional' : '',
  ].filter(Boolean).join(' · ');
});
</script>

<template>
  <div v-change="d?.ref" class="details">
    <div v-if="store.state.selectionNotice && !d" class="notice warn">{{ store.state.selectionNotice }}</div>
    <div v-else-if="!d" class="empty">Select a component in the tree, or use <b>Pick from page</b> and click an element on the inspected page.</div>

    <template v-else>
      <header class="d-head">
        <Button v-if="narrow" size="small" severity="secondary" text icon="pi pi-arrow-left" label="Components" aria-label="Back to components" @click="emit('back')" />
        <div class="d-title">
          <span class="d-name">&lt;{{ d.name }}&gt;</span>
          <span class="uid">#{{ d.uid }}</span>
          <span v-if="d.anonymous" class="chip">anonymous</span>
          <span v-if="hasOverrides" class="pill warn" role="status">{{ overrides }} prop{{ overrides === 1 ? '' : 's' }} edited</span>
        </div>
        <div class="d-actions">
          <Button v-if="hasOverrides" size="small" severity="secondary" icon="pi pi-undo" label="Restore props" title="Restore every edited prop to its original value" @click="store.restoreProp()" />
        </div>
      </header>

      <Panel v-if="store.state.sourceReport && store.state.sourceReport.ref === d.ref" class="source">
        <template #header><h4>
          Source
          <span class="count">{{ store.state.sourceReport.matches.length }} match(es) in {{ store.state.sourceReport.searched }} resources</span>
          <Button size="small" severity="secondary" class="mini" @click="store.state.sourceReport = null" label="close" />
        </h4></template>
        <div v-if="!store.state.sourceReport.matches.length" class="notice warn">
          Nothing found. The component may be in a chunk that has not been loaded yet, or its code may be inlined elsewhere. Try again after the component's route/section has loaded.
        </div>
        <div v-for="m in store.state.sourceReport.matches" :key="m.url + m.kind" class="src-row">
          <span class="pill" :class="m.score >= 80 ? 'ok' : m.score >= 55 ? 'info' : 'muted'">{{ m.kind }}</span>
          <a href="#" :title="m.url" @click.prevent="store.openSource(m)">{{ m.url.split('/').pop() }}:{{ m.line }}:{{ m.column }}</a>
          <code class="hint">{{ m.detail.length > 70 ? m.detail.slice(0, 70) + '…' : m.detail }}</code>
        </div>
        <dl class="meta">
          <dt>Fingerprints</dt>
          <dd>
            <span v-if="store.state.sourceReport.hints.scopeId" class="chip">{{ store.state.sourceReport.hints.scopeId }}</span>
            <span v-for="c in store.state.sourceReport.hints.classTokens.slice(0, 4)" :key="c" class="chip">{{ c }}</span>
            <span class="chip">{{ store.state.sourceReport.hints.functions.length }} function(s)</span>
            <span v-if="store.state.sourceReport.hints.file" class="chip">{{ store.state.sourceReport.hints.file }}</span>
          </dd>
        </dl>
      </Panel>

      <Panel toggleable>
        <template #toggleicon="{ collapsed }"><i class="pi pi-caret-right disclosure" :class="{ open: !collapsed }" aria-hidden="true" /></template>
        <template #header><h4>
          Props <span class="count">{{ d.props.length }}</span>
        </h4></template>
        <ValueSection :target="{ kind: 'component', ref: d.ref, section: 'props' }" prefix="props">
          <PropRow v-for="p in d.props" :key="`${d.ref}|${p.key}`" :prop="p" :component-ref="d.ref" />
        </ValueSection>
        <div v-if="!d.props.length" class="hint pad">No props.</div>
      </Panel>

      <Panel v-if="d.emits?.length" toggleable>
        <template #toggleicon="{ collapsed }"><i class="pi pi-caret-right disclosure" :class="{ open: !collapsed }" aria-hidden="true" /></template>
        <template #header><h4>Emits <span class="count">{{ d.emits.length }}</span></h4></template>
        <div v-for="e in d.emits" :key="e.name" class="emit-row">
          <code>{{ e.name }}</code>
          <span v-if="e.validated" class="chip" title="The component declares a validator for this event">validated</span>
          <span class="pill" :class="e.listened ? 'ok' : 'muted'" :title="e.listened ? 'The parent listens to this event' : 'No listener attached by the parent'">{{ e.listened ? 'listened' : 'no listener' }}</span>
        </div>
      </Panel>

      <Panel v-if="d.slots?.length" toggleable>
        <template #toggleicon="{ collapsed }"><i class="pi pi-caret-right disclosure" :class="{ open: !collapsed }" aria-hidden="true" /></template>
        <template #header><h4>Slots <span class="count">{{ d.slots.length }}</span></h4></template>
        <div v-for="s in d.slots" :key="s.name" class="emit-row">
          <code>{{ s.name }}</code>
          <span class="pill ok" title="The parent provided content for this slot">provided</span>
          <span class="pill" :class="s.compiled ? 'info' : 'muted'" :title="s.compiled ? 'Compiled from a template (v-slot / #name)' : 'Hand-written render function'">{{ s.compiled ? 'compiled' : 'render fn' }}</span>
          <span v-if="s.mode && s.mode !== 'static'" class="chip" :title="s.mode === 'dynamic' ? 'Depends on v-if / v-for / dynamic slot names' : 'Forwarded from the parent\'s own slots'">{{ s.mode }}</span>
          <template v-if="s.params">
            <span v-if="!s.params.length" class="hint">no params</span>
            <span v-for="p in s.params" :key="p" class="chip" title="Scoped slot parameter">{{ p }}</span>
          </template>
          <span v-else class="hint" title="Compiled slots are wrapped, so parameter names are not recoverable">params unknown</span>
        </div>
      </Panel>

      <div v-if="!d.exposed" class="notice warn">The page runtime is outdated, so defineExpose is unavailable. Reload the inspected page.</div>

      <Panel v-for="s in ([['attrs', 'Attributes', d.attrs], ['setupState', 'Setup state', d.setupState], ['exposed', 'defineExpose', d.exposed ?? []], ['data', 'Data (options API)', d.data]] as const)" :key="s[0]" v-show="s[2].length || (s[0] !== 'data' && s[0] !== 'exposed')" toggleable>
        <template #toggleicon="{ collapsed }"><i class="pi pi-caret-right disclosure" :class="{ open: !collapsed }" aria-hidden="true" /></template>
        <template #header><h4>{{ s[1] }} <span class="count">{{ s[2].length }}</span></h4></template>
        <ValueSection :target="{ kind: 'component', ref: d.ref, section: s[0] }" :prefix="s[0]">
          <ValueNode v-for="e in s[2]" :key="e.key" :name="e.key" :value="e.value" :path="[e.key]" :depth="1" />
        </ValueSection>
        <div v-if="!s[2].length" class="hint pad">None available.</div>
      </Panel>

      <Panel header="Metadata" toggleable collapsed>
        <template #toggleicon="{ collapsed }"><i class="pi pi-caret-right disclosure" :class="{ open: !collapsed }" aria-hidden="true" /></template>
        <dl class="meta">
          <dt>Runtime id</dt><dd><code>{{ d.ref }}</code></dd>
          <dt>Application</dt><dd>{{ d.appId }}</dd>
          <dt>Name source</dt><dd>{{ d.nameSource }}<span v-if="d.file"> · {{ d.file }}</span></dd>
          <dt>Status</dt>
          <dd>
            <span v-if="!d.status.mounted" class="pill bad">not mounted</span>
            <span v-if="!d.status.active" class="pill warn">deactivated</span>
            <span class="quiet">{{ facts }}</span>
          </dd>
          <dt>Parent</dt>
          <dd>
            <a v-if="d.parent" href="#" @click.prevent="store.select(d.parent.ref)">&lt;{{ d.parent.name }}&gt;</a>
            <span v-else class="hint">root component</span>
          </dd>
          <dt>Children</dt>
          <dd>
            <template v-if="d.children.length">
              <a v-for="c in d.children.slice(0, 30)" :key="c.ref" href="#" class="child-link" @click.prevent="store.select(c.ref)">&lt;{{ c.name }}&gt;</a>
              <span v-if="d.children.length > 30" class="hint">+{{ d.children.length - 30 }} more</span>
            </template>
            <span v-else class="hint">none</span>
          </dd>
          <dt>DOM</dt>
          <dd>
            <div v-if="!d.elements.length" class="hint">renders no element</div>
            <div v-for="(e, i) in d.elements" :key="i" class="el">
              <code>{{ e.desc }}</code>
              <span class="hint">{{ e.visible ? 'visible' : 'hidden' }}</span>
              <span v-if="e.teleported" class="chip">teleported</span>
              <span v-if="e.rect" class="hint">{{ e.rect.width }}×{{ e.rect.height }} @ {{ e.rect.x }},{{ e.rect.y }}</span>
              <SelectorBuilder v-if="e.selector" :key="`${d.ref}|${i}`" :model="e.selector.model" :suggested="e.selector.suggested" />
            </div>
          </dd>
        </dl>
        <div v-for="n in d.notes" :key="n" class="notice">{{ n }}</div>
      </Panel>
    </template>
  </div>
</template>
