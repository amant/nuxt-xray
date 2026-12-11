import { PROVENANCE_LABEL, type Provenance } from '../../shared/measure';
import type { DiagStore, SeriesKey } from './store';
import type { InvestigationResult } from './leakEngine';
import type { NetworkStats } from './network';
import { computeStats, type SeriesStats } from './series';

export type ReportFormat = 'json' | 'html' | 'csv';

export interface ReportOptions {
  /** Drop query strings from every URL in the report. Default `true`. */
  stripQueries: boolean;
  /** Include the individual network requests (redacted URLs, no bodies or headers). Default `false`. */
  includeRequests: boolean;
}
export const DEFAULT_REPORT_OPTIONS: ReportOptions = { stripQueries: true, includeRequests: false };

interface MetricRow {
  metric: string;
  value: string;
  provenance: Provenance;
  note?: string;
}

export interface ReportData {
  meta: {
    tool: string;
    schema: 1;
    generatedAt: string;
    page: string;
    monitoredSeconds: number | null;
    intervalMs: number;
    privacy: string;
    deepInspection: boolean;
    instrumentation: boolean;
  };
  summary: { risk: string; headline: string };
  metrics: MetricRow[];
  series: Record<string, SeriesStats>;
  capabilities: unknown;
  investigation: InvestigationResult | null;
  observations: Array<{ index: number; t: number; heapBytes: number | null; heapSource: string | null; gcApplied: boolean; attachedNodes: number | null; nodesInMemory: number | null }>;
  gcProbe: unknown;
  components: Array<{ name: string; active: number; observed: number; lingering: number; retainedAfterGc: number; collected: number; effects: number; footprintBytes: number | null; footprintProvenance: Provenance | null }>;
  snapshots: Array<{ label: string; takenAt: number; objects: number; selfSizeBytes: number; vueInstances: number | null; unmountedRetained: number | null; detachedNodes: number | null }>;
  comparisons: Array<{ from: string; to: string; components: Array<{ name: string; instances: string; unmountedRetained: number; retainedDeltaBytes: number; path: string | null }> }>;
  network: (Omit<NetworkStats, 'slowest' | 'largest' | 'failures'> & { slowest: unknown[]; largest: unknown[]; failures: unknown[] }) | null;
  requests: unknown[] | null;
  resources: unknown;
  storage: unknown;
  cookies: unknown;
  instrumentation: unknown;
  timeline: Array<{ t: string; kind: string; label: string; detail?: string; value?: number }>;
  limitations: string[];
}

export const LIMITATIONS = [
  'JavaScript heap is the V8 heap of the main frame; GPU, native, worker and cross-origin-frame memory are not included.',
  'Per-component memory is an estimate of the JavaScript state a component owns (props, attrs, setup state). It is not retained size; use a heap snapshot for retained sizes.',
  'CPU is not measured as utilisation. "Main-thread busy" comes from Chrome task time (deep inspection) or from long tasks above 50 ms (proxy).',
  'Component lifecycle before monitoring started is unavailable; first-seen instances are labelled "preexisting".',
  'Vue internals are accessed read-only through the same properties Vue DevTools uses and may change between Vue versions.',
  'A retained object is not necessarily a leak: caches, keep-alive and pools look similar. Ratings are suspicions backed by the listed evidence.',
  'Only the top frame is inspected. Iframes, shadow-root hosted apps and other tabs are not covered.',
];

const stripQuery = (u: string): string => u.replace(/\?[^#\s]*/, '');

export function buildReport(store: DiagStore, opts: ReportOptions = DEFAULT_REPORT_OPTIONS): ReportData {
  const s = store.state;
  const u = (url: string): string => (opts.stripQueries ? stripQuery(url) : url);
  const stat = (k: SeriesKey) => store.series[k].stats();
  const heap = stat('heap');
  const cpu = stat('cpuBusy');
  const inv = s.inventory;
  const netStats = store.net.value.stats(10);
  const metrics: MetricRow[] = [];
  const mb = (n: number | null) => (n === null ? 'n/a' : `${(n / 1024 / 1024).toFixed(2)} MB`);

  metrics.push({
    metric: 'JS heap (current)',
    value: mb(heap.current),
    provenance: heap.current === null ? 'unavailable' : 'measured',
    note: s.heapSource === 'debugger' ? 'Runtime.getHeapUsage' : s.heapSource === 'performance.memory' ? 'performance.memory (deprecated, quantised)' : 'No heap source available',
  });
  metrics.push({ metric: 'JS heap (min / max)', value: `${mb(heap.min)} / ${mb(heap.max)}`, provenance: heap.min === null ? 'unavailable' : 'measured' });
  metrics.push({
    metric: s.debugger.status === 'on' ? 'Main-thread busy %' : 'Long-task busy % (proxy)',
    value: cpu.current === null ? 'n/a' : `${cpu.current.toFixed(1)}%`,
    provenance: cpu.current === null ? 'unavailable' : s.debugger.status === 'on' ? 'measured' : 'inferred',
    note: s.debugger.status === 'on' ? 'Performance.getMetrics TaskDuration delta' : 'Only tasks longer than 50 ms are visible. Not CPU utilisation.',
  });
  metrics.push({ metric: 'Live component instances', value: inv?.accessible ? String(inv.instanceCount) : 'n/a', provenance: inv?.accessible ? 'measured' : 'unavailable', note: inv?.accessible ? undefined : 'No accessible Vue instance tree' });
  metrics.push({ metric: 'Attached DOM nodes', value: inv ? String(inv.attachedDomNodes) : 'n/a', provenance: inv ? 'measured' : 'unavailable' });
  metrics.push({ metric: 'Network requests', value: String(netStats.count), provenance: s.running ? 'measured' : 'unavailable', note: 'Since DevTools was opened / monitoring started' });
  metrics.push({ metric: 'Transferred bytes', value: mb(netStats.transferBytes), provenance: netStats.count ? 'measured' : 'unavailable', note: `${netStats.unknownSize} requests without size` });
  metrics.push({ metric: 'Footprint (largest component)', value: inv?.footprints?.[0] ? `${inv.footprints[0].name}: ${mb(inv.footprints[0].ownedBytes)}` : 'n/a', provenance: inv?.footprints ? 'estimated' : 'unavailable', note: 'Heuristic owned-state size, not retained size' });

  const risk = s.result?.overall ?? 'unknown';
  const top = s.result?.findings.find((f) => f.risk === 'high' || f.risk === 'medium');
  const headline = top
    ? `${top.subject}: ${top.risk} risk (${top.confidence} confidence) - ${top.summary}`
    : s.result
      ? 'No retention evidence found in the recorded cycles.'
      : 'No leak investigation was run; memory ratings are unknown.';

  const comps = (inv?.components ?? []).map((c) => {
    const fp = inv?.footprints?.find((f) => f.key === c.key);
    return {
      name: c.name,
      active: c.active,
      observed: c.totalObserved,
      lingering: c.detached + c.unmounted + c.suspectedRetained + c.retainedAfterGc,
      retainedAfterGc: c.retainedAfterGc,
      collected: c.collected,
      effects: c.effects,
      footprintBytes: fp ? fp.ownedBytes : null,
      footprintProvenance: fp ? ('estimated' as const) : null,
    };
  });

  const started = s.startedAt;
  const url = s.url ? u(s.url) : s.origin ?? '';
  return {
    meta: {
      tool: 'Nuxt-XRay diagnostics',
      schema: 1,
      generatedAt: new Date().toISOString(),
      page: url,
      monitoredSeconds: started ? Math.round((Date.now() - started) / 1000) : null,
      intervalMs: s.intervalMs,
      privacy: `Component state, props, storage values, cookie values, request bodies and headers are never collected. ${opts.stripQueries ? 'Query strings are removed.' : 'Sensitive query values are redacted.'}`,
      deepInspection: s.debugger.status === 'on',
      instrumentation: s.debugger.instrumented,
    },
    summary: { risk, headline },
    metrics,
    series: Object.fromEntries((Object.keys(store.series) as SeriesKey[]).map((k) => [k, stat(k)])),
    capabilities: s.capabilities,
    investigation: s.result,
    observations: s.investigation.observations.map((o) => ({
      index: o.index,
      t: o.t,
      heapBytes: o.heap?.value ?? null,
      heapSource: o.heap?.source ?? null,
      gcApplied: o.gcApplied,
      attachedNodes: o.attachedNodes,
      nodesInMemory: o.nodesInMemory,
    })),
    gcProbe: s.gcProbe,
    components: comps,
    snapshots: s.snapshots.map((x) => ({
      label: x.label,
      takenAt: x.analysis.takenAt,
      objects: x.analysis.nodeCount,
      selfSizeBytes: x.analysis.totalSelfSize,
      vueInstances: x.analysis.vue.detected ? x.analysis.vue.components.reduce((a, c) => a + c.instances, 0) : null,
      unmountedRetained: x.analysis.vue.detected ? x.analysis.vue.components.reduce((a, c) => a + c.unmountedRetained, 0) : null,
      detachedNodes: x.analysis.detached.count ?? null,
    })),
    comparisons: s.comparisons.map((c) => ({
      from: c.before.label,
      to: c.after.label,
      components: c.components
        .filter((x) => x.unmountedRetainedAfter > 0 || x.instancesAfter !== x.instancesBefore)
        .slice(0, 15)
        .map((x) => ({
          name: x.name,
          instances: `${x.instancesBefore} → ${x.instancesAfter}`,
          unmountedRetained: x.unmountedRetainedAfter,
          retainedDeltaBytes: x.selfFootprintAfter - x.selfFootprintBefore,
          path: x.examplePath?.summary ?? null,
        })),
    })),
    network: s.running || netStats.count ? { ...netStats, slowest: netStats.slowest.map((r) => ({ ...r, url: u(r.url) })), largest: netStats.largest.map((r) => ({ ...r, url: u(r.url) })), failures: netStats.failures.map((r) => ({ ...r, url: u(r.url) })) } : null,
    requests: opts.includeRequests ? store.net.value.all().map((r) => ({ ...r, url: u(r.url) })) : null,
    resources: s.resources
      ? {
          categories: s.resources.categories,
          decodedImageBytesEstimate: s.resources.decodedImageBytesEstimate,
          scripts: s.resources.scripts.map((x) => ({ ...x, url: u(x.url) })).slice(0, 50),
          images: s.resources.images.filter((i) => i.oversized).slice(0, 25).map((i) => ({ ...i, url: u(i.url) })),
          notes: s.resources.notes,
        }
      : null,
    storage: s.storage,
    cookies: s.cookies,
    instrumentation: s.instrumentation,
    timeline: s.events
      .slice()
      .sort((a, b) => a.t - b.t)
      .map((e) => ({ t: new Date(e.t).toISOString(), kind: e.kind, label: e.label, ...(e.detail ? { detail: e.detail } : {}), ...(e.value !== undefined ? { value: e.value } : {}) })),
    limitations: LIMITATIONS,
  };
}

/* ------------------------------------------------------------------ */
/* Renderers                                                           */
/* ------------------------------------------------------------------ */

export const renderJson = (r: ReportData): string => JSON.stringify(r, null, 2);

const esc = (v: unknown): string =>
  String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const csvCell = (v: unknown): string => {
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // neutralise spreadsheet formulas
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function renderCsv(r: ReportData): string {
  const rows: unknown[][] = [['section', 'name', 'value', 'provenance', 'note']];
  for (const m of r.metrics) rows.push(['metric', m.metric, m.value, PROVENANCE_LABEL[m.provenance], m.note ?? '']);
  for (const c of r.components) rows.push(['component', c.name, `active=${c.active} observed=${c.observed} lingering=${c.lingering} retainedAfterGc=${c.retainedAfterGc}`, c.footprintProvenance ? 'Estimated' : '', c.footprintBytes === null ? '' : `${c.footprintBytes} bytes`]);
  for (const f of r.investigation?.findings ?? []) rows.push(['finding', f.subject, `${f.risk} (${f.confidence})`, 'Inferred', f.signals.map((s) => `${s.id}: ${s.evidence}`).join(' | ')]);
  for (const e of r.timeline) rows.push(['timeline', e.kind, e.label, '', e.t]);
  return rows.map((row) => row.map(csvCell).join(',')).join('\n');
}

export function renderHtml(r: ReportData): string {
  const table = (head: string[], body: unknown[][]) =>
    `<table><thead><tr>${head.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${body.map((row) => `<tr>${row.map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
  const badge = (p: Provenance) => `<span class="b ${p}">${esc(PROVENANCE_LABEL[p])}</span>`;
  const findings = r.investigation?.findings ?? [];
  const fmtMB = (n: number | null) => (n === null ? 'n/a' : `${(n / 1024 / 1024).toFixed(2)} MB`);
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Nuxt-XRay report</title>
<style>
body{font:14px/1.45 system-ui,sans-serif;margin:24px auto;max-width:1000px;color:#1b1f24;padding:0 16px}
h1{font-size:22px}h2{margin-top:28px;border-bottom:1px solid #d0d7de;padding-bottom:4px;font-size:17px}
table{border-collapse:collapse;width:100%;margin:8px 0}th,td{border:1px solid #d0d7de;padding:4px 8px;text-align:left;vertical-align:top}th{background:#f6f8fa}
.b{font-size:11px;padding:1px 6px;border-radius:8px;background:#eaeef2}.measured{background:#dafbe1}.estimated{background:#fff8c5}.inferred{background:#ddf4ff}.unavailable{background:#ffebe9}
.risk-high{color:#cf222e;font-weight:600}.risk-medium{color:#9a6700;font-weight:600}.risk-low{color:#1a7f37}.risk-unknown{color:#57606a}
.muted{color:#57606a}code{background:#f6f8fa;padding:0 3px}
</style></head><body>
<h1>Nuxt-XRay diagnostics report</h1>
<p class="muted">${esc(r.meta.page)} · generated ${esc(r.meta.generatedAt)} · monitored ${esc(r.meta.monitoredSeconds ?? 'n/a')} s · interval ${esc(r.meta.intervalMs)} ms · deep inspection ${r.meta.deepInspection ? 'on' : 'off'} · instrumentation ${r.meta.instrumentation ? 'on' : 'off'}</p>
<p>${esc(r.meta.privacy)}</p>
<h2>Summary</h2>
<p class="risk-${esc(r.summary.risk)}">Overall memory risk: ${esc(r.summary.risk)}</p><p>${esc(r.summary.headline)}</p>
<h2>Metrics</h2>
<table><thead><tr><th>Metric</th><th>Value</th><th>Provenance</th><th>Note</th></tr></thead><tbody>${r.metrics.map((m) => `<tr><td>${esc(m.metric)}</td><td>${esc(m.value)}</td><td>${badge(m.provenance)}</td><td>${esc(m.note ?? '')}</td></tr>`).join('')}</tbody></table>
<h2>Leak investigation</h2>
${
  r.investigation
    ? `<p>${esc(r.investigation.cycles)} cycle(s) recorded · garbage collection ${r.investigation.gcVerified ? 'forced before every observation' : 'not applied to every observation'}.</p>${r.investigation.notes.map((n) => `<p class="muted">${esc(n)}</p>`).join('')}${
        findings.length
          ? findings
              .map(
                (f) => `<h3 class="risk-${esc(f.risk)}">${esc(f.subject)} - ${esc(f.risk)} risk (${esc(f.confidence)} confidence)</h3><p>${esc(f.summary)}</p><ul>${f.signals.map((s) => `<li><b>${esc(s.id)} ${esc(s.title)}</b>${s.strong ? ' <span class="b measured">verified</span>' : ''}: ${esc(s.evidence)}</li>`).join('')}</ul>${f.nextSteps.length ? `<p class="muted">Next: ${esc(f.nextSteps.join(' '))}</p>` : ''}`,
              )
              .join('')
          : '<p>No retention evidence was found.</p>'
      }`
    : '<p class="muted">No investigation was run.</p>'
}
${r.observations.length ? table(['#', 'Heap', 'Source', 'GC', 'Attached nodes', 'Nodes in memory'], r.observations.map((o) => [o.index, fmtMB(o.heapBytes), o.heapSource ?? '', o.gcApplied ? 'yes' : 'no', o.attachedNodes ?? 'n/a', o.nodesInMemory ?? 'n/a'])) : ''}
<h2>Components</h2>
${table(['Component', 'Active', 'Observed', 'Lingering', 'Retained after GC', 'Collected', 'Effects', 'Owned-state estimate'], r.components.slice(0, 100).map((c) => [c.name, c.active, c.observed, c.lingering, c.retainedAfterGc, c.collected, c.effects, c.footprintBytes === null ? 'n/a' : `${fmtMB(c.footprintBytes)} (estimated)`]))}
${r.snapshots.length ? `<h2>Heap snapshots</h2>${table(['Snapshot', 'Objects', 'Self size', 'Vue instances', 'Unmounted retained', 'Detached nodes'], r.snapshots.map((x) => [x.label, x.objects, fmtMB(x.selfSizeBytes), x.vueInstances ?? 'n/a', x.unmountedRetained ?? 'n/a', x.detachedNodes ?? 'n/a']))}` : ''}
${r.comparisons.map((c) => `<h3>${esc(c.from)} → ${esc(c.to)}</h3>${table(['Component', 'Instances', 'Unmounted retained', 'Footprint delta', 'Retaining path'], c.components.map((x) => [x.name, x.instances, x.unmountedRetained, fmtMB(x.retainedDeltaBytes), x.path ?? '']))}`).join('')}
${r.network ? `<h2>Network</h2><p>${esc(r.network.count)} requests · ${fmtMB(r.network.transferBytes)} transferred · ${esc(r.network.failed)} failed · peak concurrency ${esc(r.network.maxConcurrent)}</p>${table(['Type', 'Requests', 'Bytes'], r.network.byType.map((t) => [t.type, t.count, t.bytes]))}` : ''}
<h2>Timeline</h2>
${table(['Time', 'Kind', 'Event'], r.timeline.slice(-200).map((e) => [e.t, e.kind, e.label]))}
<h2>Limitations</h2><ul>${r.limitations.map((l) => `<li>${esc(l)}</li>`).join('')}</ul>
</body></html>`;
}

export function exportReport(store: DiagStore, format: ReportFormat, opts: ReportOptions = DEFAULT_REPORT_OPTIONS): { filename: string; mime: string; content: string } {
  const data = buildReport(store, opts);
  const stamp = data.meta.generatedAt.replace(/[:.]/g, '-');
  switch (format) {
    case 'json':
      return { filename: `storefront-xray-${stamp}.json`, mime: 'application/json', content: renderJson(data) };
    case 'csv':
      return { filename: `storefront-xray-${stamp}.csv`, mime: 'text/csv', content: renderCsv(data) };
    default:
      return { filename: `storefront-xray-${stamp}.html`, mime: 'text/html', content: renderHtml(data) };
  }
}

export { computeStats };
