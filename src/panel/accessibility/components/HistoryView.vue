<script setup lang="ts">
import Button from 'primevue/button';
import Checkbox from 'primevue/checkbox';
import Select from 'primevue/select';
import { computed, onMounted } from 'vue';
import { A11Y_LIMITS } from '../../../shared/accessibility-protocol';
import type { A11yReportFormat } from '../report';
import { getPreset } from '../../../shared/accessibility-protocol';
import { useA11y } from '../useA11y';

const a = useA11y();
const { completed } = a;
const h = a.history;
const hs = h.state;

onMounted(() => {
  if (h.available()) void h.refresh();
});

const FORMATS: A11yReportFormat[] = ['html', 'json', 'csv'];
const kib = (b: number) => `${(b / 1024).toFixed(b < 10240 ? 1 : 0)} KiB`;
const date = (t: number) => new Date(t).toLocaleString();
const options = computed(() => [
  ...(completed.value ? [{ value: 'live', label: 'Current scan (unsaved)' }] : []),
  ...h.list.value.map((m) => ({ value: m.id, label: `${m.name}${m.baseline ? ' (baseline)' : ''}` })),
]);
const size = computed(() => (completed.value ? h.currentSize() : null));
const used = computed(() => h.list.value.reduce((s, m) => s + m.bytes, 0));
const STATUS_LABEL = { new: 'New', resolved: 'Resolved', persisting: 'Persisting', unconfirmed: 'Unconfirmed' } as const;

function confirmDelete(id: string, name: string) {
  if (confirm(`Delete snapshot “${name}”?`)) void h.remove(id);
}
function confirmClear() {
  if (confirm('Delete every saved accessibility snapshot?')) void h.clear();
}
</script>

<template>
  <div class="diag-view a11y-history">
    <div v-if="hs.error" class="notice warn" role="alert">{{ hs.error }}</div>
    <div v-if="hs.notice" class="notice" role="status">{{ hs.notice }}</div>

    <section aria-labelledby="a11y-content-title">
      <h3 id="a11y-content-title">What is included</h3>
      <p class="notice warn">
        Saved snapshots and reports stay on this computer, but may contain page details. Review the preview before sharing.
        Page URLs are reduced to origin and path; query strings, fragments, form values and screenshots are never included.
      </p>
      <div class="a11y-content-options">
        <label class="check"><Checkbox v-model="hs.content.includePageIdentity" binary /> Page origin and path</label>
        <label class="check"><Checkbox v-model="hs.content.includeLocators" binary /> Element locators (may contain ids and classes)</label>
        <label class="check"><Checkbox v-model="hs.content.includeDetails" binary /> Markup previews, check messages and page title</label>
        <label class="check"><Checkbox v-model="hs.content.includeStateLabel" binary /> Page-state label</label>
        <label class="check"><Checkbox v-model="hs.content.includeNotes" binary /> Guided-check notes and attached elements</label>
      </div>
    </section>

    <section aria-labelledby="a11y-export-title">
      <h3 id="a11y-export-title">Current scan</h3>
      <p v-if="!completed" class="empty">Run a scan to completion to save or export it.</p>
      <template v-else>
        <p class="hint">Estimated snapshot size: {{ size !== null ? kib(size) : '—' }}</p>
        <div class="a11y-filters">
          <Button size="small" class="mini" icon="pi pi-save" label="Save snapshot" :disabled="hs.busy || !h.available()" @click="h.save()" />
          <Button v-for="f in FORMATS" :key="f" size="small" severity="secondary" class="mini" icon="pi pi-download" :label="`Export ${f.toUpperCase()}`" @click="h.exportReport(f)" />
          <Button v-for="f in FORMATS" :key="`p-${f}`" size="small" severity="secondary" class="mini" :label="`Preview ${f.toUpperCase()}`" @click="h.preview(f)" />
        </div>
        <details v-if="hs.preview" open>
          <summary>Preview ({{ hs.previewFormat.toUpperCase() }})</summary>
          <pre class="a11y-preview" tabindex="0" aria-label="Report preview">{{ hs.preview }}</pre>
        </details>
      </template>
    </section>

    <section aria-labelledby="a11y-saved-title">
      <h3 id="a11y-saved-title">Saved snapshots</h3>
      <p v-if="!h.available()" class="empty">Snapshot history is not available in this context.</p>
      <template v-else>
        <p class="hint">
          {{ h.list.value.length }} of {{ A11Y_LIMITS.maxSnapshots }} snapshots · {{ kib(used) }} of {{ kib(A11Y_LIMITS.maxSnapshotBytes) }}.
          The oldest snapshots are removed first when a limit is reached; the baseline is removed last.
        </p>
        <p v-if="!h.list.value.length" class="empty">No saved snapshots.</p>
        <table v-else class="a11y-snapshots">
          <thead>
            <tr><th scope="col">Name</th><th scope="col">Page</th><th scope="col">Standard</th><th scope="col">Score</th><th scope="col">Violations</th><th scope="col">Size</th><th scope="col">Actions</th></tr>
          </thead>
          <tbody>
            <tr v-for="m in h.list.value" :key="m.id">
              <td>{{ m.name }}<span v-if="m.baseline" class="pill info">baseline</span><div class="hint">{{ date(m.savedAt) }}</div></td>
              <td>{{ m.page ?? '—' }}<span v-if="m.scopeKind === 'element'" class="hint"> (element)</span></td>
              <td>{{ getPreset(m.preset).label }}</td>
              <td>{{ m.score ?? '—' }}</td>
              <td>{{ m.violations }} <span class="hint">/ {{ m.incomplete }} review</span></td>
              <td>{{ kib(m.bytes) }}</td>
              <td class="row-actions">
                <Button size="small" severity="secondary" class="mini" :label="m.baseline ? 'Unset baseline' : 'Set baseline'" @click="h.setBaseline(m.baseline ? null : m.id)" />
                <Button v-for="f in FORMATS" :key="f" size="small" severity="secondary" class="mini" :label="f.toUpperCase()" :aria-label="`Export ${m.name} as ${f.toUpperCase()}`" @click="h.exportReport(f, m.id)" />
                <Button size="small" severity="danger" class="mini" icon="pi pi-trash" :aria-label="`Delete ${m.name}`" @click="confirmDelete(m.id, m.name)" />
              </td>
            </tr>
          </tbody>
        </table>
        <Button v-if="h.list.value.length" size="small" severity="danger" class="mini" label="Delete all" @click="confirmClear" />
      </template>
    </section>

    <section aria-labelledby="a11y-compare-title">
      <h3 id="a11y-compare-title">Compare</h3>
      <div class="a11y-filters">
        <label class="check">Before <Select v-model="hs.compareFrom" :options="options" option-label="label" option-value="value" placeholder="Choose" aria-label="Compare from" /></label>
        <label class="check">After <Select v-model="hs.compareTo" :options="options" option-label="label" option-value="value" placeholder="Choose" aria-label="Compare to" /></label>
        <Button size="small" class="mini" label="Compare" :disabled="!hs.compareFrom || !hs.compareTo || hs.compareFrom === hs.compareTo" @click="h.compare()" />
      </div>
      <template v-if="h.comparison.value">
        <div v-if="!h.comparison.value.compatible" class="notice warn" role="alert">
          These snapshots cannot be compared:
          <ul><li v-for="r in h.comparison.value.incompatibilities" :key="r">{{ r }}</li></ul>
        </div>
        <template v-else>
          <ul v-if="h.comparison.value.caveats.length" class="notice">
            <li v-for="c in h.comparison.value.caveats" :key="c">{{ c }}</li>
          </ul>
          <p role="status">
            <span class="pill bad">{{ h.comparison.value.counts.new }} new</span>
            <span class="pill ok">{{ h.comparison.value.counts.resolved }} resolved</span>
            <span class="pill muted">{{ h.comparison.value.counts.persisting }} persisting</span>
            <span class="pill warn">{{ h.comparison.value.counts.unconfirmed }} unconfirmed</span>
            <span v-if="h.comparison.value.scoreDelta !== null"> · score {{ h.comparison.value.scoreDelta > 0 ? '+' : '' }}{{ h.comparison.value.scoreDelta }}</span>
          </p>
          <table class="a11y-diff">
            <thead><tr><th scope="col">Rule</th><th scope="col">Outcome</th><th scope="col">Before</th><th scope="col">After</th><th scope="col">Status</th></tr></thead>
            <tbody>
              <tr v-for="r in h.comparison.value.rules" :key="`${r.outcome}:${r.ruleId}`">
                <td>{{ r.help }} <code class="hint">{{ r.ruleId }}</code></td>
                <td>{{ r.outcome === 'incomplete' ? 'needs review' : r.outcome }}</td>
                <td>{{ r.before }}</td>
                <td>{{ r.after }}</td>
                <td>{{ STATUS_LABEL[r.status] }}</td>
              </tr>
            </tbody>
          </table>
        </template>
      </template>
    </section>
  </div>
</template>
