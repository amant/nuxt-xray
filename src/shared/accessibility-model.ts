/**
 * Pure accessibility semantics shared by the page engine, the panel and persistence:
 * payload validation, result summaries, the X-Ray automated-check score and comparison identity.
 */
import {
  A11Y_LIMITS,
  A11Y_SCORE_VERSION,
  IMPACTS,
  INVENTORY_KINDS,
  RULE_OUTCOMES,
  isPresetId,
  type A11yCoverage,
  type A11yJobStage,
  type A11yRuleResult,
  type A11yScanOptions,
  type A11yScanScope,
  type A11yScanSummary,
  type A11yScanTargetRequest,
  type Impact,
  type InventoryKind,
  type Locator,
  type OutcomeCounts,
  type OverlayMode,
  type RuleCategory,
  type RuleOutcome,
  type StandardPresetId,
  type TargetRef,
} from './accessibility-protocol';

/* ------------------------------------------------------------------ */
/* Validation                                                          */
/* ------------------------------------------------------------------ */

export type A11yErrorCode = 'INVALID_ARGUMENT' | 'NOT_FOUND' | 'STALE_REFERENCE' | 'UNSUPPORTED' | 'BUSY' | 'ENGINE_UNAVAILABLE';
const A11Y_ERROR_CODES: ReadonlySet<string> = new Set<A11yErrorCode>([
  'INVALID_ARGUMENT',
  'NOT_FOUND',
  'STALE_REFERENCE',
  'UNSUPPORTED',
  'BUSY',
  'ENGINE_UNAVAILABLE',
]);

/** Typed failure raised by accessibility code; mapped to the matching protocol error by the runtime. */
export class A11yError extends Error {
  constructor(
    readonly code: A11yErrorCode,
    message: string,
  ) {
    super(message);
  }
}

/** Structural check, because the lazily loaded bundle has its own copy of `A11yError`. */
export function isA11yError(e: unknown): e is { code: A11yErrorCode; message: string } {
  return (
    typeof e === 'object' &&
    e !== null &&
    A11Y_ERROR_CODES.has((e as { code?: unknown }).code as string) &&
    typeof (e as { message?: unknown }).message === 'string'
  );
}

/** Thrown for malformed payloads. */
export class A11yValidationError extends A11yError {
  constructor(message: string) {
    super('INVALID_ARGUMENT', message);
  }
}

function fail(message: string): never {
  throw new A11yValidationError(message);
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g;

/** Single-line, bounded text for user-entered labels; empty input becomes `null`. */
export function sanitizeLabel(v: unknown, max: number = A11Y_LIMITS.stateLabelChars): string | null {
  if (v == null) return null;
  if (typeof v !== 'string') fail('Label must be a string.');
  const s = v.replace(CONTROL_CHARS, ' ').replace(/\s+/g, ' ').trim().slice(0, max).trim();
  return s || null;
}

export function validateScanOptions(raw: unknown): A11yScanOptions {
  if (!isRecord(raw)) fail('Scan options must be an object.');
  if (!isPresetId(raw.preset)) fail(`Unknown standards preset: ${String(raw.preset)}.`);
  if (typeof raw.bestPractices !== 'boolean') fail('bestPractices must be a boolean.');
  return { preset: raw.preset as StandardPresetId, bestPractices: raw.bestPractices, stateLabel: sanitizeLabel(raw.stateLabel) };
}

const ID_PATTERN = /^[A-Za-z0-9:_-]{1,64}$/;

export function validateTargetRef(raw: unknown): TargetRef {
  if (typeof raw !== 'string' || !ID_PATTERN.test(raw)) fail('Invalid target reference.');
  return raw;
}

export function validateScanId(raw: unknown): string {
  if (typeof raw !== 'string' || !ID_PATTERN.test(raw)) fail('Invalid scan id.');
  return raw;
}

export function validateLocator(raw: unknown): Locator {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > A11Y_LIMITS.locatorSegments) fail('Invalid locator.');
  return raw.map((s) => {
    if (typeof s !== 'string' || !s.trim() || s.length > A11Y_LIMITS.locatorSegmentChars) fail('Invalid locator segment.');
    return s;
  });
}

export function validateScanTarget(raw: unknown): A11yScanTargetRequest {
  if (!isRecord(raw)) fail('Scan target must be an object.');
  switch (raw.kind) {
    case 'page':
      return { kind: 'page' };
    case 'selected':
      return { kind: 'selected' };
    case 'target':
      return { kind: 'target', target: validateTargetRef(raw.target) };
    default:
      return fail(`Unknown scan target kind: ${String(raw.kind)}.`);
  }
}

export function validatePaging(offset: unknown, limit: unknown): { offset: number; limit: number } {
  if (!Number.isInteger(offset) || (offset as number) < 0) fail('offset must be a non-negative integer.');
  if (!Number.isInteger(limit) || (limit as number) < 1) fail('limit must be a positive integer.');
  return { offset: offset as number, limit: Math.min(limit as number, A11Y_LIMITS.pageSize) };
}

export function isRuleOutcome(v: unknown): v is RuleOutcome {
  return RULE_OUTCOMES.includes(v as RuleOutcome);
}

export function isInventoryKind(v: unknown): v is InventoryKind {
  return INVENTORY_KINDS.includes(v as InventoryKind);
}

export function isOverlayMode(v: unknown): v is OverlayMode {
  return v === 'none' || v === 'targets' || v === 'tab-order';
}

/* ------------------------------------------------------------------ */
/* Summaries                                                           */
/* ------------------------------------------------------------------ */

export function emptyOutcomeCounts(): OutcomeCounts {
  return { violation: 0, incomplete: 0, pass: 0, inapplicable: 0 };
}

export function emptyImpactCounts(): Record<Impact, number> {
  return Object.fromEntries(IMPACTS.map((i) => [i, 0])) as Record<Impact, number>;
}

/** Aggregates exact counts from rule results; uses `nodeCount`, so retention caps never change totals. */
export function summarizeRules(rules: readonly A11yRuleResult[]): A11yScanSummary {
  const summary: A11yScanSummary = {
    rules: emptyOutcomeCounts(),
    nodes: emptyOutcomeCounts(),
    violationsByImpact: emptyImpactCounts(),
    incompleteByImpact: emptyImpactCounts(),
    detailsTruncated: false,
  };
  for (const r of rules) {
    summary.rules[r.outcome]++;
    summary.nodes[r.outcome] += r.nodeCount;
    if (r.nodesTruncated) summary.detailsTruncated = true;
    if (r.outcome !== 'violation' && r.outcome !== 'incomplete') continue;
    const byImpact = r.outcome === 'violation' ? summary.violationsByImpact : summary.incompleteByImpact;
    for (const n of r.nodes) byImpact[n.impact]++;
    // Nodes dropped by retention caps are attributed to the rule's impact.
    byImpact[r.impact] += Math.max(0, r.nodeCount - r.nodes.length);
  }
  return summary;
}

/* ------------------------------------------------------------------ */
/* Score                                                               */
/* ------------------------------------------------------------------ */

export type ScoreUnavailableReason = 'not-completed' | 'no-evaluated-rules' | 'incomplete-evaluation';
export type ScoreQualifier = 'unresolved-checks' | 'element-scope' | 'unscanned-frames';

export interface A11yScore {
  version: number;
  /** 0-100, or `null` when unavailable. */
  value: number | null;
  unavailableReason: ScoreUnavailableReason | null;
  /** WCAG rules with no violation and no unresolved result, and at least one pass. */
  passing: number;
  /** WCAG rules with at least one violation. */
  failing: number;
  /** WCAG rules with needs-review results and no violation: not counted as passing or evaluated. */
  unresolved: number;
  /** Denominator: `passing + failing`. */
  evaluated: number;
  inapplicable: number;
  /** Best-practice and other non-preset rules, excluded from the score. */
  excluded: number;
  qualifiers: ScoreQualifier[];
}

export const SCORE_DISCLAIMER = 'X-Ray automated-check score - not a compliance assessment.';
export const SCORE_FORMULA =
  'round(100 × passing WCAG rules ÷ (passing + failing WCAG rules)); equal rule weights. Rules needing review, best practices, manual checks and not-applicable rules are excluded.';

export interface ScoreInput {
  stage: A11yJobStage;
  /** `false` when the engine did not evaluate every selected rule (e.g. errored rules). */
  evaluationComplete: boolean;
  scope: A11yScanScope;
  coverage: Pick<A11yCoverage, 'unscannedFrames'>;
  rules: ReadonlyArray<Pick<A11yRuleResult, 'id' | 'outcome' | 'category'>>;
}

/** X-Ray automated-check score v1 (see `SCORE_FORMULA`). */
export function computeScore(input: ScoreInput): A11yScore {
  const byRule = new Map<string, { category: RuleCategory; outcomes: Set<RuleOutcome> }>();
  for (const r of input.rules) {
    let e = byRule.get(r.id);
    if (!e) byRule.set(r.id, (e = { category: r.category, outcomes: new Set() }));
    e.outcomes.add(r.outcome);
    if (r.category === 'wcag') e.category = 'wcag';
  }

  let passing = 0;
  let failing = 0;
  let unresolved = 0;
  let inapplicable = 0;
  let excluded = 0;
  for (const { category, outcomes } of byRule.values()) {
    if (category !== 'wcag') {
      excluded++;
    } else if (outcomes.has('violation')) {
      failing++;
    } else if (outcomes.has('incomplete')) {
      unresolved++;
    } else if (outcomes.has('pass')) {
      passing++;
    } else {
      inapplicable++;
    }
  }

  const evaluated = passing + failing;
  const qualifiers: ScoreQualifier[] = [];
  if (unresolved > 0) qualifiers.push('unresolved-checks');
  if (input.scope.kind === 'element') qualifiers.push('element-scope');
  if (input.coverage.unscannedFrames > 0) qualifiers.push('unscanned-frames');

  let unavailableReason: ScoreUnavailableReason | null = null;
  if (input.stage !== 'completed') unavailableReason = 'not-completed';
  else if (!input.evaluationComplete) unavailableReason = 'incomplete-evaluation';
  else if (evaluated === 0) unavailableReason = 'no-evaluated-rules';

  return {
    version: A11Y_SCORE_VERSION,
    value: unavailableReason ? null : Math.round((100 * passing) / evaluated),
    unavailableReason,
    passing,
    failing,
    unresolved,
    evaluated,
    inapplicable,
    excluded,
    qualifiers,
  };
}

/* ------------------------------------------------------------------ */
/* Identity                                                            */
/* ------------------------------------------------------------------ */

/** Identifies the exact rule selection; snapshots are only compared when signatures match. */
export function ruleSetSignature(engineName: string, engineVersion: string, runTags: readonly string[]): string {
  return `${engineName}@${engineVersion}|${[...new Set(runTags)].sort().join(',')}`;
}

export function normalizeLocator(locator: Locator): string {
  return locator.map((s) => s.trim().replace(/\s+/g, ' ')).join(' >>> ');
}

/**
 * Structural identity of a finding occurrence across snapshots. Derived from rule and shadow-aware
 * locator only (never live references), so selector churn can still make matches uncertain.
 */
export function occurrenceFingerprint(ruleId: string, locator: Locator): string {
  return `${ruleId}|${normalizeLocator(locator)}`;
}
