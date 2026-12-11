/**
 * Local accessibility reports, generated from a sanitised snapshot only. HTML is fully escaped, has no
 * scripts or remote assets, and only links to vetted https documentation; CSV neutralises formulas.
 */
import { SCORE_DISCLAIMER, SCORE_FORMULA } from '../../shared/accessibility-model';
import { formatLocator, type Impact } from '../../shared/accessibility-protocol';
import type { Comparison } from './compare';
import { GUIDED_CHECKS } from './guided';
import { sanitizeHelpUrl, type A11ySnapshot } from './snapshot';

export type A11yReportFormat = 'json' | 'html' | 'csv';

export const REPORT_NOTICE =
  'Automated checks cover only part of WCAG. "Needs review" results are not passes, and manual checks are human judgements recorded by the tester. No result in this report is a conformance claim.';

const SCORE_REASON: Record<string, string> = {
  'not-completed': 'the scan did not complete',
  'no-evaluated-rules': 'no WCAG rule could be conclusively evaluated',
  'incomplete-evaluation': 'not every result could be collected',
};

const QUALIFIER: Record<string, string> = {
  'unresolved-checks': 'some WCAG rules need review and are excluded',
  'element-scope': 'only a single element was scanned; this is not a page score',
  'unscanned-frames': 'frame contents were not scanned',
};

export function describeScore(s: A11ySnapshot['score']): string {
  const base =
    s.value === null
      ? `Unavailable (${SCORE_REASON[s.unavailableReason ?? ''] ?? 'unknown reason'})`
      : `${s.value} / 100 (${s.passing} passing of ${s.evaluated} evaluated WCAG rules)`;
  const q = s.qualifiers.map((x) => QUALIFIER[x] ?? x);
  return q.length ? `${base}; ${q.join('; ')}` : base;
}

const esc = (v: unknown): string =>
  String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

/** Quotes every cell and prefixes values a spreadsheet could interpret as a formula. */
export function csvCell(v: unknown): string {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r|%]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""').replace(/\r?\n/g, ' ')}"`;
}

const IMPACT_LABEL: Record<Impact, string> = { critical: 'Critical', serious: 'Serious', moderate: 'Moderate', minor: 'Minor', unknown: 'Unknown impact' };
const OUTCOME_LABEL = { violation: 'Violation', incomplete: 'Needs review', pass: 'Passed', inapplicable: 'Not applicable' } as const;
const MANUAL_LABEL = { 'not-tested': 'Not tested', pass: 'Pass', fail: 'Fail', 'not-applicable': 'Not applicable' } as const;

const iso = (t: number | null) => (t ? new Date(t).toISOString() : '');

function manualTitle(id: string): string {
  return GUIDED_CHECKS.find((c) => c.id === id)?.title ?? id;
}

export function renderJson(s: A11ySnapshot, comparison: Comparison | null = null): string {
  return JSON.stringify(
    {
      notice: REPORT_NOTICE,
      scoreDisclaimer: SCORE_DISCLAIMER,
      scoreFormula: SCORE_FORMULA,
      snapshot: s,
      comparison,
    },
    null,
    2,
  );
}

export function renderCsv(s: A11ySnapshot): string {
  const rows: unknown[][] = [
    ['section', 'rule', 'outcome', 'category', 'impact', 'criteria', 'nodes', 'locator', 'checks', 'contrast_ratio', 'expected_ratio', 'help', 'help_url'],
  ];
  for (const r of s.rules) {
    if (!r.nodes.length) {
      rows.push(['rule', r.id, OUTCOME_LABEL[r.outcome], r.category, IMPACT_LABEL[r.impact], r.criteria.join(' '), r.nodeCount, '', '', '', '', r.help, r.helpUrl ?? '']);
      continue;
    }
    for (const n of r.nodes) {
      rows.push([
        'occurrence',
        r.id,
        OUTCOME_LABEL[r.outcome],
        r.category,
        IMPACT_LABEL[n.impact],
        r.criteria.join(' '),
        r.nodeCount,
        n.locator ? formatLocator(n.locator) : `#${n.fp}`,
        n.checks.join(' '),
        n.contrast?.ratio ?? '',
        n.contrast?.expectedRatio ?? '',
        r.help,
        r.helpUrl ?? '',
      ]);
    }
  }
  for (const m of s.manual) {
    rows.push(['manual', m.checkId, MANUAL_LABEL[m.status] + (m.stale ? ' (stale)' : ''), 'manual', '', '', '', (m.targets ?? []).map(formatLocator).join(' | '), m.note ?? '', '', '', manualTitle(m.checkId), '']);
  }
  rows.push(['meta', 'score', describeScore(s.score), '', '', '', '', '', '', '', '', SCORE_DISCLAIMER, '']);
  rows.push(['meta', 'notice', REPORT_NOTICE, '', '', '', '', '', '', '', '', '', '']);
  return rows.map((row) => row.map(csvCell).join(',')).join('\n');
}

export function renderHtml(s: A11ySnapshot, comparison: Comparison | null = null): string {
  const link = (url: string | null, text: string) => {
    const safe = url ? sanitizeHelpUrl(url) : null;
    return safe ? `<a href="${esc(safe)}" rel="noreferrer noopener" target="_blank">${esc(text)}</a>` : esc(text);
  };
  const sum = s.summary;
  const section = (outcome: keyof typeof OUTCOME_LABEL) => {
    const rules = s.rules.filter((r) => r.outcome === outcome);
    if (!rules.length) return `<h2>${OUTCOME_LABEL[outcome]}</h2><p class="muted">None.</p>`;
    return `<h2>${OUTCOME_LABEL[outcome]} (${rules.length} rules)</h2>${rules
      .map(
        (r) => `<section class="rule ${esc(r.impact)}"><h3>${esc(r.id)} <span class="tag">${esc(IMPACT_LABEL[r.impact])}</span> <span class="tag">${esc(r.category)}</span></h3>
<p>${link(r.helpUrl, r.help)}</p>
<p class="muted">${r.nodeCount} element(s)${r.criteria.length ? ` · WCAG ${esc(r.criteria.join(', '))}` : ''}${r.nodesTruncated ? ' · details truncated' : ''}</p>
${
  r.nodes.length
    ? `<ul>${r.nodes
        .map(
          (n) =>
            `<li><code>${esc(n.locator ? formatLocator(n.locator) : `#${n.fp}`)}</code> <span class="tag">${esc(IMPACT_LABEL[n.impact])}</span>${n.contrast?.ratio ? ` · ratio ${esc(n.contrast.ratio)}:1 (needs ${esc(n.contrast.expectedRatio ?? '?')}:1)` : ''}${
              n.messages?.length ? `<ul>${n.messages.map((m) => `<li>${esc(m)}</li>`).join('')}</ul>` : ''
            }${n.snippet ? `<pre>${esc(n.snippet)}</pre>` : ''}</li>`,
        )
        .join('')}</ul>`
    : ''
}</section>`,
      )
      .join('')}`;
  };
  const cmp = comparison
    ? comparison.compatible
      ? `<h2>Comparison with baseline</h2><p>${comparison.counts.new} new · ${comparison.counts.resolved} resolved · ${comparison.counts.persisting} persisting · ${comparison.counts.unconfirmed} unconfirmed${
          comparison.scoreDelta !== null ? ` · score change ${comparison.scoreDelta > 0 ? '+' : ''}${comparison.scoreDelta}` : ''
        }</p><ul>${comparison.caveats.map((c) => `<li class="muted">${esc(c)}</li>`).join('')}</ul>`
      : `<h2>Comparison with baseline</h2><p>Not comparable:</p><ul>${comparison.incompatibilities.map((c) => `<li>${esc(c)}</li>`).join('')}</ul>`
    : '';

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<meta name="referrer" content="no-referrer">
<title>Accessibility report - Nuxt-XRay</title>
<style>
body{font:14px/1.5 system-ui,sans-serif;margin:2rem;max-width:72rem;color:#1f2937}
h1{font-size:1.5rem}h2{margin-top:2rem;border-bottom:1px solid #d1d5db}h3{font-size:1rem;margin:.5rem 0}
.muted{color:#4b5563}.tag{font-size:.75rem;border:1px solid #9ca3af;border-radius:4px;padding:0 .3rem;font-weight:400}
.rule{border-left:4px solid #9ca3af;padding:.25rem .75rem;margin:.75rem 0}.rule.critical{border-color:#991b1b}.rule.serious{border-color:#b45309}
pre{white-space:pre-wrap;background:#f3f4f6;padding:.5rem;font-size:.8rem}code{overflow-wrap:anywhere}
table{border-collapse:collapse}td,th{border:1px solid #d1d5db;padding:.25rem .5rem;text-align:left}
.notice{background:#fffbeb;border:1px solid #b45309;padding:.75rem}
</style></head><body>
<h1>Accessibility report</h1>
<p class="notice">${esc(REPORT_NOTICE)}</p>
<table><tbody>
<tr><th>Page</th><td>${esc(s.page ? `${s.page.origin}${s.page.path}` : 'omitted')}</td></tr>
${s.title ? `<tr><th>Title</th><td>${esc(s.title)}</td></tr>` : ''}
${s.stateLabel ? `<tr><th>Page state</th><td>${esc(s.stateLabel)}</td></tr>` : ''}
<tr><th>Scope</th><td>${s.scope.kind === 'page' ? 'Whole page' : `Element ${esc(s.scope.locator ? formatLocator(s.scope.locator) : '(locator omitted)')}`}</td></tr>
<tr><th>Standard</th><td>${esc(s.presetLabel)}${s.bestPractices ? ' + best practices (labelled separately)' : ''}</td></tr>
<tr><th>Engine</th><td>${esc(s.engine.name)} ${esc(s.engine.version)}</td></tr>
<tr><th>Scanned</th><td>${esc(iso(s.startedAt))}</td></tr>
<tr><th>Generated by</th><td>${esc(s.tool.name)} ${esc(s.tool.version)}</td></tr>
</tbody></table>
<h2>Score</h2>
<p><strong>${esc(describeScore(s.score))}</strong></p>
<p class="muted">${esc(SCORE_DISCLAIMER)} ${esc(SCORE_FORMULA)}</p>
<p>${s.score.failing} failing · ${s.score.unresolved} need review · ${s.score.inapplicable} not applicable · ${s.score.excluded} excluded (best practices / other)</p>
<h2>Summary</h2>
<table><thead><tr><th></th><th>Rules</th><th>Elements</th></tr></thead><tbody>
${(['violation', 'incomplete', 'pass', 'inapplicable'] as const).map((o) => `<tr><th>${OUTCOME_LABEL[o]}</th><td>${sum.rules[o]}</td><td>${sum.nodes[o]}</td></tr>`).join('')}
</tbody></table>
${sum.detailsTruncated ? '<p class="muted">Some element details were truncated; counts remain exact.</p>' : ''}
<h2>Coverage</h2><ul>
<li>${s.coverage.openShadowRoots} open shadow root(s) included</li>
<li>${s.coverage.unscannedFrames} frame(s) not scanned</li>
${s.coverage.notes.map((n) => `<li>${esc(n)}</li>`).join('')}
</ul>
${cmp}
${section('violation')}
${section('incomplete')}
<h2>Manual checks</h2>
${
  s.manual.length
    ? `<table><thead><tr><th>Check</th><th>Status</th><th>Elements</th><th>Note</th></tr></thead><tbody>${s.manual
        .map(
          (m) =>
            `<tr><td>${esc(manualTitle(m.checkId))}</td><td>${esc(MANUAL_LABEL[m.status])}${m.stale ? ' (stale: recorded for another page state)' : ''}</td><td>${esc((m.targets ?? []).map(formatLocator).join(', '))}</td><td>${esc(m.note ?? '')}</td></tr>`,
        )
        .join('')}</tbody></table>`
    : '<p class="muted">No manual checks recorded. Automated results alone do not establish conformance.</p>'
}
<h2>Passed rules</h2><p class="muted">${esc(s.rules.filter((r) => r.outcome === 'pass').map((r) => r.id).join(', ') || 'None')}</p>
<h2>Not applicable</h2><p class="muted">${esc(s.rules.filter((r) => r.outcome === 'inapplicable').map((r) => r.id).join(', ') || 'None')}</p>
</body></html>`;
}

export function exportSnapshot(s: A11ySnapshot, format: A11yReportFormat, comparison: Comparison | null = null): { filename: string; mime: string; content: string } {
  const stamp = new Date(s.savedAt).toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const base = `storefront-xray-a11y-${stamp}`;
  switch (format) {
    case 'json':
      return { filename: `${base}.json`, mime: 'application/json', content: renderJson(s, comparison) };
    case 'html':
      return { filename: `${base}.html`, mime: 'text/html', content: renderHtml(s, comparison) };
    case 'csv':
      return { filename: `${base}.csv`, mime: 'text/csv', content: renderCsv(s) };
  }
}
