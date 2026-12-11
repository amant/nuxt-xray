<script setup lang="ts">
import Button from 'primevue/button';
import { computed } from 'vue';
import { A11Y_COVERAGE_NOTES, IMPACTS, type Impact, type RuleOutcome } from '../../../shared/accessibility-protocol';
import { SCORE_DISCLAIMER, SCORE_FORMULA, type ScoreQualifier, type ScoreUnavailableReason } from '../../../shared/accessibility-model';
import { GUIDED_CHECKS } from '../guided';
import { useA11y } from '../useA11y';
import ImpactTag from './ImpactTag.vue';
import { vCount } from '../../motion/directives';

const a = useA11y();
const { state, summary, score, meta, completed, isScanning } = a;

const UNAVAILABLE: Record<ScoreUnavailableReason, string> = {
  'not-completed': 'The scan did not complete.',
  'no-evaluated-rules': 'No WCAG rule produced a definite pass or fail result.',
  'incomplete-evaluation': 'Not every result could be loaded, so the score would be misleading.',
};
const QUALIFIER: Record<ScoreQualifier, string> = {
  'unresolved-checks': 'Some WCAG rules need review and are not counted.',
  'element-scope': 'Covers only the selected element, not the page.',
  'unscanned-frames': 'Frames on the page were not scanned.',
};
const OUTCOMES: Array<{ id: RuleOutcome; label: string; cls: string }> = [
  { id: 'violation', label: 'Violations', cls: 'bad' },
  { id: 'incomplete', label: 'Needs review', cls: 'warn' },
  { id: 'pass', label: 'Passed', cls: 'ok' },
  { id: 'inapplicable', label: 'Not applicable', cls: 'muted' },
];

const manualProgress = computed(() => {
  const tested = GUIDED_CHECKS.filter((c) => {
    const o = state.manual[c.id];
    return o && o.status !== 'not-tested';
  }).length;
  const failed = GUIDED_CHECKS.filter((c) => state.manual[c.id]?.status === 'fail').length;
  return { tested, failed, total: GUIDED_CHECKS.length };
});

const whole = (n: number) => String(Math.round(n));
const show = (outcome: RuleOutcome, impact: Impact | 'all' = 'all') => a.showIssues({ outcome, impact });
</script>

<template>
  <div class="diag-view a11y-overview">
    <p v-if="!state.scan" class="empty">Run <strong>Scan page</strong> to check the inspected page with axe-core. Nothing runs until you ask.</p>
    <p v-else-if="isScanning || !completed" class="empty">{{ isScanning ? 'Scanning…' : 'No completed results.' }}</p>
    <template v-else-if="summary && score">
      <div class="cards">
        <section class="metric-card a11y-score" aria-labelledby="a11y-score-title">
          <div id="a11y-score-title" class="card-t">Automated-check score</div>
          <div class="card-v">
            <template v-if="score.value !== null"><span v-count="{ value: score.value, format: whole }">{{ score.value }}</span><small>/100</small></template>
            <template v-else>—</template>
          </div>
          <p class="hint"><strong>{{ SCORE_DISCLAIMER }}</strong></p>
          <p v-if="score.value === null && score.unavailableReason" class="hint">Unavailable: {{ UNAVAILABLE[score.unavailableReason] }}</p>
          <p v-else class="hint">{{ score.passing }} passing of {{ score.evaluated }} evaluated WCAG rules ({{ score.failing }} failing).</p>
          <ul v-if="score.qualifiers.length" class="a11y-qualifiers">
            <li v-for="q in score.qualifiers" :key="q">{{ QUALIFIER[q] }}</li>
          </ul>
          <details>
            <summary>How is this calculated?</summary>
            <p class="hint">{{ SCORE_FORMULA }}</p>
            <dl class="meta">
              <dt>Needs review</dt><dd>{{ score.unresolved }}</dd>
              <dt>Not applicable</dt><dd>{{ score.inapplicable }}</dd>
              <dt>Excluded (best practice / other)</dt><dd>{{ score.excluded }}</dd>
            </dl>
          </details>
        </section>
        <section v-for="o in OUTCOMES" :key="o.id" class="metric-card">
          <div class="card-t">{{ o.label }}</div>
          <div class="card-v">
            <button type="button" class="link-button" :class="['pill', o.cls]" :aria-label="`${summary.nodes[o.id]} ${o.label.toLowerCase()} nodes in ${summary.rules[o.id]} rules; show`" @click="show(o.id)">
              {{ summary.rules[o.id] }} rules
            </button>
          </div>
          <p v-if="o.id === 'violation' || o.id === 'incomplete'" class="hint">{{ summary.nodes[o.id] }} element(s)</p>
        </section>
      </div>

      <h3>Violations by impact</h3>
      <ul class="a11y-impacts">
        <li v-for="i in IMPACTS" :key="i">
          <ImpactTag :impact="i" />
          <button type="button" class="link-button" :disabled="!summary.violationsByImpact[i]" @click="show('violation', i)">{{ summary.violationsByImpact[i] }} element(s)</button>
          <span class="hint">· needs review: {{ summary.incompleteByImpact[i] }}</span>
        </li>
      </ul>
      <p v-if="summary.detailsTruncated" class="notice">Some element details were dropped to stay within limits; counts remain exact.</p>

      <h3>Manual review</h3>
      <p>
        {{ manualProgress.tested }} of {{ manualProgress.total }} guided checks recorded<span v-if="manualProgress.failed">, {{ manualProgress.failed }} failing</span>.
        <Button size="small" severity="secondary" class="mini" label="Open guided checks" @click="a.setView('guided')" />
      </p>

      <h3>Coverage</h3>
      <ul class="hint">
        <li v-if="meta">Open shadow roots scanned: {{ meta.coverage.openShadowRoots }}</li>
        <li v-if="meta && meta.coverage.unscannedFrames">Unscanned frames: {{ meta.coverage.unscannedFrames }}</li>
        <li v-for="n in meta?.coverage.notes ?? A11Y_COVERAGE_NOTES" :key="n">{{ n }}</li>
      </ul>
    </template>
  </div>
</template>
