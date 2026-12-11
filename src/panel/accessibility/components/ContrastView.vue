<script setup lang="ts">
import { vFlash } from '../../motion/directives';
import InputText from 'primevue/inputtext';
import { computed, ref } from 'vue';
import { formatLocator, type A11yNodeResult, type A11yRuleResult } from '../../../shared/accessibility-protocol';
import { THRESHOLDS, contrast, formatRatio, parseColor, toHex } from '../contrast';
import { useA11y } from '../useA11y';
import NodeActions from './NodeActions.vue';

const a = useA11y();
const { results, completed } = a;

const fg = ref('#767676');
const bg = ref('#ffffff');
const fgC = computed(() => parseColor(fg.value));
const bgC = computed(() => parseColor(bg.value));
const result = computed(() => (fgC.value && bgC.value ? contrast(fgC.value, bgC.value) : null));

const isContrastRule = (r: A11yRuleResult) => r.id.startsWith('color-contrast');
const findings = computed(() => {
  const out: Array<{ rule: A11yRuleResult; node: A11yNodeResult }> = [];
  for (const r of results.value) {
    if (r.outcome !== 'violation' && r.outcome !== 'incomplete') continue;
    for (const n of r.nodes) if (n.contrast || isContrastRule(r)) out.push({ rule: r, node: n });
  }
  return out;
});
const total = computed(() => results.value.filter((r) => isContrastRule(r) && (r.outcome === 'violation' || r.outcome === 'incomplete')).reduce((s, r) => s + r.nodeCount, 0));

function load(n: A11yNodeResult) {
  if (n.contrast?.foreground) fg.value = n.contrast.foreground;
  if (n.contrast?.background) bg.value = n.contrast.background;
}
const pickerValue = (s: string) => {
  const c = parseColor(s);
  return c ? toHex(c) : '#000000';
};
const verdict = (ok: boolean) => (ok ? '✓ Pass' : '✗ Fail');
</script>

<template>
  <div class="diag-view a11y-contrast">
    <section aria-labelledby="a11y-calc-title">
      <h3 id="a11y-calc-title">Contrast calculator</h3>
      <div class="a11y-calc">
        <label>Foreground
          <InputText v-model="fg" size="small" aria-label="Foreground colour" :invalid="!fgC" />
          <input type="color" :value="pickerValue(fg)" aria-label="Pick foreground colour" @input="fg = ($event.target as HTMLInputElement).value" />
        </label>
        <label>Background
          <InputText v-model="bg" size="small" aria-label="Background colour" :invalid="!bgC" />
          <input type="color" :value="pickerValue(bg)" aria-label="Pick background colour" @input="bg = ($event.target as HTMLInputElement).value" />
        </label>
        <div v-if="result" class="a11y-swatch" :style="{ color: toHex(result.foreground), background: toHex(result.background) }" aria-hidden="true">Sample text Aa</div>
      </div>
      <p v-if="!fgC || !bgC" class="notice warn">Enter colours as hex (#rgb, #rrggbb, #rrggbbaa) or rgb()/rgba().</p>
      <template v-else-if="result">
        <p class="a11y-ratio" role="status">Ratio <strong v-flash="formatRatio(result.ratio)">{{ formatRatio(result.ratio) }}</strong></p>
        <p v-if="result.backgroundAssumedOverWhite" class="hint">The background is translucent; it was composited over white. Check the real backdrop.</p>
        <table class="a11y-thresholds">
          <caption class="hint">Ratios are truncated, never rounded up to meet a threshold.</caption>
          <thead><tr><th scope="col">Check</th><th scope="col">Required</th><th scope="col">Result</th></tr></thead>
          <tbody>
            <tr><th scope="row">AA normal text (1.4.3)</th><td>{{ THRESHOLDS.aaNormal }}:1</td><td :class="result.aaNormal ? 'ok' : 'bad'">{{ verdict(result.aaNormal) }}</td></tr>
            <tr><th scope="row">AA large text (1.4.3)</th><td>{{ THRESHOLDS.aaLarge }}:1</td><td :class="result.aaLarge ? 'ok' : 'bad'">{{ verdict(result.aaLarge) }}</td></tr>
            <tr><th scope="row">AAA normal text (1.4.6)</th><td>{{ THRESHOLDS.aaaNormal }}:1</td><td :class="result.aaaNormal ? 'ok' : 'bad'">{{ verdict(result.aaaNormal) }}</td></tr>
            <tr><th scope="row">AAA large text (1.4.6)</th><td>{{ THRESHOLDS.aaaLarge }}:1</td><td :class="result.aaaLarge ? 'ok' : 'bad'">{{ verdict(result.aaaLarge) }}</td></tr>
            <tr><th scope="row">Non-text: UI and graphics (1.4.11)</th><td>{{ THRESHOLDS.nonText }}:1</td><td :class="result.nonText ? 'ok' : 'bad'">{{ verdict(result.nonText) }}</td></tr>
          </tbody>
        </table>
        <p class="hint">Large text is at least 24px, or 18.66px bold. Non-text contrast is never checked automatically here; verify focus indicators and control boundaries manually.</p>
      </template>
    </section>

    <section aria-labelledby="a11y-contrast-findings">
      <h3 id="a11y-contrast-findings">Scan findings</h3>
      <p v-if="!completed" class="empty">Run a scan to list text-contrast findings.</p>
      <p v-else-if="!findings.length" class="empty">No text-contrast violations or items needing review in the latest scan.</p>
      <template v-else>
        <p class="hint">{{ total }} element(s); details shown for {{ findings.length }}.</p>
        <ol class="a11y-nodes">
          <li v-for="(f, i) in findings" :key="i" class="finding">
            <div class="a11y-node-head">
              <span :class="['pill', f.rule.outcome === 'violation' ? 'bad' : 'warn']">{{ f.rule.outcome === 'violation' ? 'Violation' : 'Needs review' }}</span>
              <code class="a11y-locator">{{ formatLocator(f.node.locator) }}</code>
            </div>
            <p v-if="f.node.contrast">
              <template v-if="f.node.contrast.ratio !== null">{{ f.node.contrast.ratio }}:1 (expected {{ f.node.contrast.expectedRatio ?? '?' }}:1)</template>
              <template v-else>Ratio could not be determined</template>
              · {{ f.node.contrast.foreground ?? '?' }} on {{ f.node.contrast.background ?? '?' }}
              <span v-if="f.node.contrast.fontSize">· {{ f.node.contrast.fontSize }} {{ f.node.contrast.fontWeight }}</span>
            </p>
            <p v-if="f.node.contrast?.reason" class="hint">Needs review because: {{ f.node.contrast.reason }}</p>
            <NodeActions :target="f.node.target" :locator="f.node.locator" :label="formatLocator(f.node.locator)" />
            <button v-if="f.node.contrast?.foreground && f.node.contrast?.background" type="button" class="link-button" @click="load(f.node)">Load into calculator</button>
          </li>
        </ol>
      </template>
    </section>
  </div>
</template>
