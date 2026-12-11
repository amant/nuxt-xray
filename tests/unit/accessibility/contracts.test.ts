import axe from 'axe-core';
import { describe, expect, it } from 'vitest';
import {
  BEST_PRACTICE_TAG,
  EXCLUDED_TAGS,
  STANDARD_PRESETS,
  classifyRule,
  getPreset,
  presetRunTags,
  wcagCriteria,
  type A11yNodeResult,
  type A11yRuleResult,
  type RuleCategory,
  type RuleOutcome,
} from '../../../src/shared/accessibility-protocol';
import {
  A11yValidationError,
  computeScore,
  occurrenceFingerprint,
  ruleSetSignature,
  sanitizeLabel,
  summarizeRules,
  validateLocator,
  validatePaging,
  validateScanOptions,
  validateScanTarget,
  type ScoreInput,
} from '../../../src/shared/accessibility-model';

describe('standards presets', () => {
  const engineTags = new Set(axe.getRules().flatMap((r) => r.tags));

  it('only uses tags that exist in the pinned engine', () => {
    for (const p of STANDARD_PRESETS) for (const t of p.tags) expect(engineTags, `${p.id}: ${t}`).toContain(t);
    for (const t of [BEST_PRACTICE_TAG, ...EXCLUDED_TAGS]) expect(engineTags).toContain(t);
  });

  it('includes earlier-version tags in later presets', () => {
    expect(getPreset('wcag22-aa').tags).toEqual(expect.arrayContaining([...getPreset('wcag21-aa').tags, 'wcag22aa']));
    expect(getPreset('wcag21-aa').tags).toEqual(expect.arrayContaining([...getPreset('wcag20-aa').tags]));
    expect(getPreset('wcag22-aa').tags).not.toContain('wcag2aaa');
    expect(getPreset('wcag22-aaa').tags).toContain('wcag2aaa');
  });

  it('adds best practices only on request', () => {
    expect(presetRunTags('wcag22-aa', false)).not.toContain(BEST_PRACTICE_TAG);
    expect(presetRunTags('wcag22-aa', true)).toContain(BEST_PRACTICE_TAG);
  });

  it('classifies rules against the selected preset', () => {
    const aa = getPreset('wcag22-aa').tags;
    expect(classifyRule(['wcag2aa', 'wcag143'], aa)).toBe('wcag');
    expect(classifyRule(['wcag2aaa', 'wcag146'], aa)).toBe('other');
    expect(classifyRule([BEST_PRACTICE_TAG], aa)).toBe('best-practice');
  });

  it('parses success criteria from tags', () => {
    expect(wcagCriteria(['wcag1412', 'wcag143', 'wcag2aa', 'wcag412', 'wcag143'])).toEqual(['1.4.3', '1.4.12', '4.1.2']);
  });
});

describe('validation', () => {
  it('accepts valid scan options and sanitises the label', () => {
    expect(validateScanOptions({ preset: 'wcag21-aa', bestPractices: false, stateLabel: '  Cart\n\u0000open  ' })).toEqual({
      preset: 'wcag21-aa',
      bestPractices: false,
      stateLabel: 'Cart open',
    });
    expect(sanitizeLabel('   ')).toBeNull();
    expect(sanitizeLabel('x'.repeat(500))).toHaveLength(80);
  });

  it('rejects malformed payloads with typed errors', () => {
    expect(() => validateScanOptions({ preset: 'wcag30', bestPractices: true })).toThrow(A11yValidationError);
    expect(() => validateScanOptions({ preset: 'wcag22-aa' })).toThrow(/bestPractices/);
    expect(() => validateScanTarget({ kind: 'target', target: 'a b' })).toThrow(/target reference/);
    expect(() => validateScanTarget({ kind: 'frame' })).toThrow(/Unknown scan target/);
    expect(() => validateLocator([])).toThrow(A11yValidationError);
    expect(() => validateLocator(['#a', ''])).toThrow(A11yValidationError);
    expect(() => validatePaging(-1, 10)).toThrow(A11yValidationError);
    expect(validatePaging(0, 10_000)).toEqual({ offset: 0, limit: 50 });
  });
});

function rule(id: string, outcome: RuleOutcome, category: RuleCategory = 'wcag', extra: Partial<A11yRuleResult> = {}): A11yRuleResult {
  return {
    id,
    outcome,
    category,
    impact: 'serious',
    tags: [],
    criteria: [],
    description: '',
    help: '',
    helpUrl: '',
    nodeCount: 0,
    nodes: [],
    nodesTruncated: false,
    ...extra,
  };
}

const base: Omit<ScoreInput, 'rules'> = {
  stage: 'completed',
  evaluationComplete: true,
  scope: { kind: 'page' },
  coverage: { unscannedFrames: 0 },
};

describe('score', () => {
  it('fails a rule as a whole and excludes unresolved, best-practice and inapplicable rules', () => {
    const s = computeScore({
      ...base,
      rules: [
        rule('a', 'pass'),
        rule('b', 'pass'),
        rule('b', 'violation'),
        rule('c', 'pass'),
        rule('c', 'incomplete'),
        rule('d', 'inapplicable'),
        rule('e', 'violation', 'best-practice'),
        rule('f', 'pass'),
      ],
    });
    expect(s).toMatchObject({ passing: 2, failing: 1, unresolved: 1, evaluated: 3, inapplicable: 1, excluded: 1, value: 67 });
    expect(s.qualifiers).toEqual(['unresolved-checks']);
  });

  it('is unavailable without evaluated rules or a completed, complete evaluation', () => {
    expect(computeScore({ ...base, rules: [rule('a', 'incomplete'), rule('b', 'inapplicable')] })).toMatchObject({
      value: null,
      unavailableReason: 'no-evaluated-rules',
    });
    expect(computeScore({ ...base, stage: 'cancelled', rules: [rule('a', 'pass')] }).unavailableReason).toBe('not-completed');
    expect(computeScore({ ...base, evaluationComplete: false, rules: [rule('a', 'pass')] }).unavailableReason).toBe(
      'incomplete-evaluation',
    );
  });

  it('qualifies element-scope and frame-limited results', () => {
    const s = computeScore({
      ...base,
      scope: { kind: 'element', locator: ['main'], description: 'main' },
      coverage: { unscannedFrames: 2 },
      rules: [rule('a', 'pass')],
    });
    expect(s.value).toBe(100);
    expect(s.qualifiers).toEqual(['element-scope', 'unscanned-frames']);
  });
});

describe('summaries and identity', () => {
  const node: A11yNodeResult = {
    target: null,
    locator: ['#x'],
    snippet: '',
    impact: 'critical',
    failureSummary: null,
    any: [],
    all: [],
    none: [],
    contrast: null,
  };

  it('keeps exact counts when node details are truncated', () => {
    const s = summarizeRules([
      rule('a', 'violation', 'wcag', { nodeCount: 5, nodes: [node, node], nodesTruncated: true }),
      rule('b', 'incomplete', 'wcag', { nodeCount: 1, nodes: [{ ...node, impact: 'unknown' }] }),
      rule('c', 'pass', 'wcag', { nodeCount: 7 }),
    ]);
    expect(s.nodes).toEqual({ violation: 5, incomplete: 1, pass: 7, inapplicable: 0 });
    expect(s.violationsByImpact).toMatchObject({ critical: 2, serious: 3 });
    expect(s.incompleteByImpact).toMatchObject({ unknown: 1, serious: 0 });
    expect(s.detailsTruncated).toBe(true);
  });

  it('derives stable identities from rule selection and structural locators', () => {
    expect(ruleSetSignature('axe-core', '4.14.1', ['wcag2aa', 'wcag2a', 'wcag2a'])).toBe('axe-core@4.14.1|wcag2a,wcag2aa');
    expect(occurrenceFingerprint('label', ['my-el', ' input#q '])).toBe(occurrenceFingerprint('label', ['my-el', 'input#q']));
    expect(occurrenceFingerprint('label', ['my-el', 'input#q'])).not.toBe(occurrenceFingerprint('label', ['my-el input#q']));
  });
});
