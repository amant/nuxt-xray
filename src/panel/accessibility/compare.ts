/**
 * Conservative snapshot comparison. Only snapshots with the same engine, rule selection, scope and page
 * state are compared; occurrences are matched by structural fingerprint, so selector churn and retention
 * caps make some matches uncertain rather than "fixed".
 */
import type { Impact, RuleOutcome } from '../../shared/accessibility-protocol';
import type { A11ySnapshot, SnapshotRule } from './snapshot';

export type OccurrenceStatus = 'new' | 'resolved' | 'persisting' | 'unconfirmed';

export interface OccurrenceDiff {
  ruleId: string;
  outcome: RuleOutcome;
  fp: string;
  status: OccurrenceStatus;
  impact: Impact;
  locator: string[] | null;
  /** Why the status is `unconfirmed`. */
  reason: string | null;
}

export interface RuleDiff {
  ruleId: string;
  outcome: RuleOutcome;
  help: string;
  before: number;
  after: number;
  status: 'new' | 'resolved' | 'persisting' | 'unconfirmed';
}

export interface Comparison {
  compatible: boolean;
  /** Reasons the snapshots cannot be compared. */
  incompatibilities: string[];
  /** Caveats that make some results uncertain. */
  caveats: string[];
  rules: RuleDiff[];
  occurrences: OccurrenceDiff[];
  counts: Record<OccurrenceStatus, number>;
  scoreDelta: number | null;
}

const COMPARED: readonly RuleOutcome[] = ['violation', 'incomplete'];

export function checkCompatibility(a: A11ySnapshot, b: A11ySnapshot): string[] {
  const out: string[] = [];
  if (a.schema !== b.schema) out.push('Different snapshot schema versions.');
  if (a.engine.name !== b.engine.name || a.engine.version !== b.engine.version) {
    out.push(`Different engine versions (${a.engine.version} vs ${b.engine.version}).`);
  }
  if (a.ruleSetSignature !== b.ruleSetSignature) out.push('Different standards preset or best-practice selection.');
  if (a.scope.kind !== b.scope.kind) out.push('One snapshot covers the page and the other a single element.');
  else if (a.scope.kind === 'element' && b.scope.kind === 'element') {
    if (!a.scope.locator || !b.scope.locator) out.push('Element-scope snapshots without locators cannot be matched to the same element.');
    else if (a.scope.locator.join('>>>') !== b.scope.locator.join('>>>')) out.push('The snapshots scanned different elements.');
  }
  if (a.stateHash !== b.stateHash) out.push('Different page path or page-state label.');
  return out;
}

function key(r: { id: string; outcome: RuleOutcome }) {
  return `${r.outcome}:${r.id}`;
}

/** `before` is the baseline, `after` the newer snapshot. */
export function compareSnapshots(before: A11ySnapshot, after: A11ySnapshot): Comparison {
  const counts: Record<OccurrenceStatus, number> = { new: 0, resolved: 0, persisting: 0, unconfirmed: 0 };
  const incompatibilities = checkCompatibility(before, after);
  if (incompatibilities.length) {
    return { compatible: false, incompatibilities, caveats: [], rules: [], occurrences: [], counts, scoreDelta: null };
  }

  const caveats: string[] = [];
  if (before.summary.detailsTruncated || after.summary.detailsTruncated) {
    caveats.push('Some node details were truncated; occurrences missing from a truncated rule are reported as unconfirmed, not resolved.');
  }
  if (before.coverage.unscannedFrames || after.coverage.unscannedFrames) caveats.push('Frame contents were not scanned in at least one snapshot.');
  caveats.push('Occurrences are matched by rule and structural locator; markup changes can make an unchanged issue look new and resolved.');

  const outcomesOf = (s: A11ySnapshot) => {
    const m = new Map<string, Set<RuleOutcome>>();
    for (const r of s.rules) {
      let set = m.get(r.id);
      if (!set) m.set(r.id, (set = new Set()));
      set.add(r.outcome);
    }
    return m;
  };
  const beforeOutcomes = outcomesOf(before);
  const afterOutcomes = outcomesOf(after);
  const index = (s: A11ySnapshot) => new Map(s.rules.filter((r) => COMPARED.includes(r.outcome)).map((r) => [key(r), r]));
  const b = index(before);
  const a = index(after);

  const rules: RuleDiff[] = [];
  const occurrences: OccurrenceDiff[] = [];
  const push = (o: OccurrenceDiff) => {
    occurrences.push(o);
    counts[o.status]++;
  };

  for (const k of new Set([...b.keys(), ...a.keys()])) {
    const rb = b.get(k);
    const ra = a.get(k);
    const ref = (ra ?? rb) as SnapshotRule;
    // A rule gone from `after` is only resolved when `after` evaluated it conclusively (pass or not applicable);
    // a violation that turned into "needs review" is not a fix.
    const outAfter = afterOutcomes.get(ref.id);
    const movedToReview = ref.outcome === 'violation' && !!outAfter?.has('incomplete');
    const evaluatedAfter = !!outAfter && (outAfter.has('pass') || outAfter.has('inapplicable')) && !movedToReview;
    const evaluatedBefore = !!beforeOutcomes.get(ref.id)?.size;
    // Fingerprints depend on rule and locator only, so the same occurrence keeps its fingerprint across outcomes.
    const reviewFps = new Set(movedToReview ? (a.get(`incomplete:${ref.id}`)?.nodes ?? []).map((n) => n.fp) : []);
    let ruleStatus: RuleDiff['status'];
    if (rb && ra) ruleStatus = 'persisting';
    else if (rb) ruleStatus = evaluatedAfter ? 'resolved' : 'unconfirmed';
    else ruleStatus = evaluatedBefore ? 'new' : 'unconfirmed';
    rules.push({ ruleId: ref.id, outcome: ref.outcome, help: ref.help, before: rb?.nodeCount ?? 0, after: ra?.nodeCount ?? 0, status: ruleStatus });

    const nb = new Map((rb?.nodes ?? []).map((n) => [n.fp, n]));
    const na = new Map((ra?.nodes ?? []).map((n) => [n.fp, n]));
    for (const [fp, n] of nb) {
      if (na.has(fp)) push({ ruleId: ref.id, outcome: ref.outcome, fp, status: 'persisting', impact: n.impact, locator: n.locator, reason: null });
      else if (ra?.nodesTruncated) push({ ruleId: ref.id, outcome: ref.outcome, fp, status: 'unconfirmed', impact: n.impact, locator: n.locator, reason: 'Details truncated in the newer snapshot.' });
      else if (reviewFps.has(fp)) push({ ruleId: ref.id, outcome: ref.outcome, fp, status: 'unconfirmed', impact: n.impact, locator: n.locator, reason: 'This element now needs review instead of failing.' });
      else if (!ra && movedToReview) push({ ruleId: ref.id, outcome: ref.outcome, fp, status: 'unconfirmed', impact: n.impact, locator: n.locator, reason: 'The rule now needs review in the newer snapshot.' });
      else if (!ra && !evaluatedAfter) push({ ruleId: ref.id, outcome: ref.outcome, fp, status: 'unconfirmed', impact: n.impact, locator: n.locator, reason: 'Rule not evaluated in the newer snapshot.' });
      else push({ ruleId: ref.id, outcome: ref.outcome, fp, status: 'resolved', impact: n.impact, locator: n.locator, reason: null });
    }
    for (const [fp, n] of na) {
      if (nb.has(fp)) continue;
      if (rb?.nodesTruncated) push({ ruleId: ref.id, outcome: ref.outcome, fp, status: 'unconfirmed', impact: n.impact, locator: n.locator, reason: 'Details truncated in the baseline.' });
      else push({ ruleId: ref.id, outcome: ref.outcome, fp, status: 'new', impact: n.impact, locator: n.locator, reason: null });
    }
  }

  rules.sort((x, y) => x.ruleId.localeCompare(y.ruleId) || x.outcome.localeCompare(y.outcome));
  const scoreDelta = before.score.value !== null && after.score.value !== null ? after.score.value - before.score.value : null;
  return { compatible: true, incompatibilities: [], caveats, rules, occurrences, counts, scoreDelta };
}
