import type { A11yNodeResult, A11yRuleResult, A11yScanMeta, Impact, RuleOutcome } from '../../../src/shared/accessibility-protocol';
import { computeScore } from '../../../src/shared/accessibility-model';

export function node(locator: string, extra: Partial<A11yNodeResult> = {}): A11yNodeResult {
  return { target: `t:${locator}`, locator: [locator], snippet: `<div id="${locator}">`, impact: 'serious', failureSummary: null, any: [], all: [], none: [], contrast: null, ...extra };
}

export function rule(id: string, outcome: RuleOutcome, nodes: A11yNodeResult[] = [], extra: Partial<A11yRuleResult> = {}): A11yRuleResult {
  return {
    id,
    outcome,
    category: 'wcag',
    impact: (nodes[0]?.impact ?? 'serious') as Impact,
    tags: ['wcag2a'],
    criteria: ['1.1.1'],
    description: `${id} description`,
    help: `${id} help`,
    helpUrl: `https://dequeuniversity.com/rules/axe/4.10/${id}`,
    nodeCount: nodes.length,
    nodes,
    nodesTruncated: false,
    ...extra,
  };
}

export function meta(extra: Partial<A11yScanMeta> = {}): A11yScanMeta {
  return {
    scanId: 's1',
    startedAt: 1000,
    finishedAt: 2000,
    engine: { name: 'axe-core', version: '4.14.1' },
    preset: 'wcag22-aa',
    bestPractices: true,
    runTags: ['wcag2a'],
    ruleSetSignature: 'sig',
    scope: { kind: 'page' },
    stateLabel: null,
    url: 'https://user:pw@shop.example/cart?token=SECRET#frag',
    title: 'Cart – Jane Doe',
    coverage: { openShadowRoots: 0, unscannedFrames: 0, notes: [] },
    ...extra,
  };
}

export function scoreOf(rules: A11yRuleResult[], m: A11yScanMeta = meta()) {
  return computeScore({ stage: 'completed', evaluationComplete: true, scope: m.scope, coverage: m.coverage, rules });
}
