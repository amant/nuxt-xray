<script setup lang="ts">
import Button from 'primevue/button';
import Select from 'primevue/select';
import Textarea from 'primevue/textarea';
import { computed } from 'vue';
import { A11Y_LIMITS, formatLocator, type ManualStatus } from '../../../shared/accessibility-protocol';
import { GUIDED_CHECKS, understandingUrl, type GuidedCheck } from '../guided';
import { useA11y } from '../useA11y';

const a = useA11y();
const { state } = a;

const STATUSES: Array<{ value: ManualStatus; label: string }> = [
  { value: 'not-tested', label: 'Not tested' },
  { value: 'pass', label: '✓ Pass' },
  { value: 'fail', label: '✗ Fail' },
  { value: 'not-applicable', label: 'Not applicable' },
];
const TOOL_VIEW = { structure: 'Structure', keyboard: 'Keyboard', contrast: 'Contrast', issues: 'Issues' } as const;

const groups = computed(() => {
  const m = new Map<string, GuidedCheck[]>();
  for (const c of GUIDED_CHECKS) m.set(c.group, [...(m.get(c.group) ?? []), c]);
  return [...m];
});
const outcome = (id: string) => state.manual[id];
const statusOf = (id: string): ManualStatus => outcome(id)?.status ?? 'not-tested';
function confirmReset() {
  if (confirm('Clear every guided-check result and note?')) a.resetManual();
}
</script>

<template>
  <div class="diag-view a11y-guided">
    <p class="hint">
      Automated checks cannot confirm these. Record your own judgement; results are kept in memory for this panel and saved only with a snapshot.
      Judgements are tied to the page state (URL, navigation and state label) and are marked stale when it changes.
    </p>
    <Button size="small" severity="secondary" class="mini" label="Reset all" :disabled="!Object.keys(state.manual).length" @click="confirmReset" />
    <section v-for="[group, checks] in groups" :key="group" :aria-label="group">
      <h3>{{ group }}</h3>
      <details v-for="c in checks" :key="c.id" class="a11y-check finding">
        <summary>
          <span :class="['pill', statusOf(c.id) === 'pass' ? 'ok' : statusOf(c.id) === 'fail' ? 'bad' : 'muted']">{{ STATUSES.find((s) => s.value === statusOf(c.id))?.label }}</span>
          {{ c.title }}
          <span v-if="a.isManualStale(outcome(c.id))" class="pill warn" title="Recorded for a different page state">⚠ stale</span>
        </summary>
        <ol>
          <li v-for="(s, i) in c.steps" :key="i">{{ s }}</li>
        </ol>
        <p><strong>Fails when:</strong> {{ c.failWhen }}</p>
        <p class="hint">
          WCAG:
          <template v-for="(cr, i) in c.criteria" :key="cr.sc">
            <a :href="understandingUrl(cr.name)" target="_blank" rel="noopener noreferrer">{{ cr.sc }} {{ cr.name }} ({{ cr.level }})</a><template v-if="i < c.criteria.length - 1">, </template>
          </template>
        </p>
        <p v-if="c.tools.length" class="hint">
          Tools:
          <button v-for="t in c.tools" :key="t" type="button" class="link-button" @click="a.setView(t)">{{ TOOL_VIEW[t] }}</button>
        </p>
        <div class="a11y-filters">
          <label class="check">Result
            <Select :model-value="statusOf(c.id)" :options="STATUSES" option-label="label" option-value="value" :aria-label="`Result for ${c.title}`" @update:model-value="a.setManual(c.id, { status: $event })" />
          </label>
          <Button size="small" severity="secondary" class="mini" icon="pi pi-link" label="Attach $0" title="Attach the element selected in the Elements panel" :disabled="!state.enabled" @click="a.attachSelectedElement(c.id)" />
        </div>
        <label class="a11y-note">Note
          <Textarea
            :model-value="outcome(c.id)?.note ?? ''"
            :maxlength="A11Y_LIMITS.noteChars"
            rows="2"
            auto-resize
            :aria-label="`Note for ${c.title}`"
            @update:model-value="a.setManual(c.id, { note: $event ?? '' })"
          />
        </label>
        <ul v-if="outcome(c.id)?.targets.length" class="a11y-targets">
          <li v-for="(t, i) in outcome(c.id)!.targets" :key="i">
            <code>{{ formatLocator(t) }}</code>
            <button type="button" class="link-button" :aria-label="`Detach ${formatLocator(t)}`" @click="a.detachTarget(c.id, i)">Detach</button>
          </li>
        </ul>
      </details>
    </section>
  </div>
</template>
