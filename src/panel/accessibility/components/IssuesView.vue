<script setup lang="ts">
import { vChange } from '../../motion/directives';
import Button from 'primevue/button';
import InputText from 'primevue/inputtext';
import Select from 'primevue/select';
import { computed, ref, watch } from 'vue';
import { IMPACTS, formatLocator, type A11yNodeResult } from '../../../shared/accessibility-protocol';
import { sanitizeHelpUrl } from '../snapshot';
import { ruleKey } from '../store';
import { useA11y } from '../useA11y';
import ImpactTag from './ImpactTag.vue';
import NodeActions from './NodeActions.vue';

const a = useA11y();
const { state, filteredRules, selectedRule, completed, liveActions } = a;

const RULES_STEP = 100;
const NODES_STEP = 25;
const rulesShown = ref(RULES_STEP);
const nodesShown = ref(NODES_STEP);
watch(() => ({ ...state.filters }), () => (rulesShown.value = RULES_STEP));
watch(() => state.selectedRule, () => (nodesShown.value = NODES_STEP));

const outcomes = [
  { value: 'violation', label: 'Violations' },
  { value: 'incomplete', label: 'Needs review' },
  { value: 'pass', label: 'Passed' },
  { value: 'inapplicable', label: 'Not applicable' },
];
const impacts = [{ value: 'all', label: 'All impacts' }, ...IMPACTS.map((i) => ({ value: i, label: i }))];
const categories = [
  { value: 'all', label: 'All categories' },
  { value: 'wcag', label: 'WCAG' },
  { value: 'best-practice', label: 'Best practice' },
  { value: 'other', label: 'Other' },
];

const rules = computed(() => filteredRules.value.slice(0, rulesShown.value));
const nodes = computed(() => selectedRule.value?.nodes.slice(0, nodesShown.value) ?? []);
const help = computed(() => (selectedRule.value ? sanitizeHelpUrl(selectedRule.value.helpUrl) : null));
const nodeLabel = (n: A11yNodeResult) => formatLocator(n.locator) || 'element';
const checks = (n: A11yNodeResult) => [...n.any, ...n.all, ...n.none];
</script>

<template>
  <div class="diag-view a11y-issues">
    <p v-if="!completed" class="empty">No completed scan. Run a scan to list issues.</p>
    <template v-else>
      <div class="a11y-filters" role="search">
        <InputText v-model="state.filters.search" size="small" placeholder="Search rule, tag or WCAG criterion" aria-label="Search rules" />
        <Select v-model="state.filters.outcome" :options="outcomes" option-label="label" option-value="value" aria-label="Outcome" />
        <Select v-model="state.filters.impact" :options="impacts" option-label="label" option-value="value" aria-label="Impact" />
        <Select v-model="state.filters.category" :options="categories" option-label="label" option-value="value" aria-label="Category" />
        <Button size="small" severity="secondary" class="mini" icon="pi pi-eye" label="Highlight all" :disabled="!liveActions || !filteredRules.length" @click="a.highlightRules()" />
        <Button size="small" severity="secondary" class="mini" label="Clear highlights" :disabled="state.overlay === 'none'" @click="a.clearOverlays()" />
      </div>
      <p v-if="state.overlayInfo" class="hint" role="status">
        Highlighted {{ state.overlayInfo.shown }}<span v-if="state.overlayInfo.capped"> (capped)</span><span v-if="state.overlayInfo.missing">, {{ state.overlayInfo.missing }} no longer on the page</span>.
      </p>

      <div class="a11y-split">
        <div class="a11y-rule-list">
          <p v-if="!filteredRules.length" class="empty">No rules match these filters.</p>
          <ul v-else role="list" aria-label="Rules">
            <li v-for="r in rules" :key="ruleKey(r)">
              <button type="button" class="a11y-rule" :aria-pressed="state.selectedRule === ruleKey(r)" @click="state.selectedRule = ruleKey(r)">
                <ImpactTag :impact="r.impact" />
                <span class="a11y-rule-help">{{ r.help }}</span>
                <span class="hint">{{ r.id }} · {{ r.nodeCount }} element(s){{ r.category !== 'wcag' ? ` · ${r.category}` : '' }}</span>
              </button>
            </li>
          </ul>
          <Button v-if="filteredRules.length > rulesShown" size="small" severity="secondary" class="mini" :label="`Show more (${filteredRules.length - rulesShown} left)`" @click="rulesShown += RULES_STEP" />
        </div>

        <section v-if="selectedRule" v-change="state.selectedRule" class="a11y-rule-detail" aria-label="Rule details">
          <h3>{{ selectedRule.help }}</h3>
          <p>{{ selectedRule.description }}</p>
          <dl class="meta">
            <dt>Rule</dt><dd><code>{{ selectedRule.id }}</code></dd>
            <dt>Impact</dt><dd><ImpactTag :impact="selectedRule.impact" /></dd>
            <dt>WCAG</dt><dd>{{ selectedRule.criteria.join(', ') || '—' }}</dd>
            <dt>Tags</dt><dd>{{ selectedRule.tags.join(', ') }}</dd>
            <dt>Elements</dt><dd>{{ selectedRule.nodeCount }}<span v-if="selectedRule.nodesTruncated" class="hint"> (details shown for {{ selectedRule.nodes.length }})</span></dd>
          </dl>
          <p v-if="help"><a :href="help" target="_blank" rel="noopener noreferrer">Rule documentation</a></p>
          <Button size="small" severity="secondary" class="mini" icon="pi pi-eye" label="Highlight rule" :disabled="!liveActions" @click="a.highlightRules([selectedRule])" />
          <ol class="a11y-nodes">
            <li v-for="(n, i) in nodes" :key="i" class="finding">
              <div class="a11y-node-head">
                <ImpactTag :impact="n.impact" />
                <code class="a11y-locator">{{ nodeLabel(n) }}</code>
              </div>
              <NodeActions :target="n.target" :locator="n.locator" :label="nodeLabel(n)" component />
              <pre class="a11y-snippet">{{ n.snippet }}</pre>
              <p v-if="n.failureSummary" class="a11y-summary">{{ n.failureSummary }}</p>
              <ul v-else-if="checks(n).length" class="hint">
                <li v-for="c in checks(n)" :key="c.id">{{ c.message }}</li>
              </ul>
              <p v-if="n.contrast" class="hint">
                Contrast {{ n.contrast.ratio ?? '?' }}:1 (expected {{ n.contrast.expectedRatio ?? '?' }}:1) — {{ n.contrast.foreground ?? '?' }} on {{ n.contrast.background ?? '?' }}
                <span v-if="n.contrast.reason">· {{ n.contrast.reason }}</span>
              </p>
            </li>
          </ol>
          <Button v-if="selectedRule.nodes.length > nodesShown" size="small" severity="secondary" class="mini" :label="`Show more (${selectedRule.nodes.length - nodesShown} left)`" @click="nodesShown += NODES_STEP" />
        </section>
        <p v-else class="hint a11y-rule-detail">Select a rule to see the affected elements.</p>
      </div>
    </template>
  </div>
</template>
