/**
 * Pure conversion of axe-core results into the bounded, JSON-only result model.
 * Live elements are only handed to `refFor`; they never end up in the output.
 */
import {
  A11Y_LIMITS,
  classifyRule,
  normalizeImpact,
  wcagCriteria,
  type A11yNodeResult,
  type A11yRuleResult,
  type CheckMessage,
  type ContrastData,
  type Locator,
  type RuleOutcome,
  type TargetRef,
} from '../shared/accessibility-protocol';

/** The subset of axe-core's v1 reporter output that is read. */
export interface AxeCheckLike {
  id: string;
  impact?: string | null;
  message?: string;
  data?: unknown;
}
export interface AxeNodeLike {
  html?: string;
  impact?: string | null;
  target: unknown[];
  failureSummary?: string;
  any?: AxeCheckLike[];
  all?: AxeCheckLike[];
  none?: AxeCheckLike[];
  element?: Element;
}
export interface AxeRuleLike {
  id: string;
  impact?: string | null;
  tags: string[];
  description: string;
  help: string;
  helpUrl: string;
  nodes: AxeNodeLike[];
}
export interface AxeResultsLike {
  violations: AxeRuleLike[];
  incomplete: AxeRuleLike[];
  passes: AxeRuleLike[];
  inapplicable: AxeRuleLike[];
}

export interface NormalizeOptions {
  presetTags: readonly string[];
  refFor(el: Element): TargetRef | null;
  nodesPerRule?: number;
  nodesPerScan?: number;
}

const CATEGORIES: Array<[keyof AxeResultsLike, RuleOutcome]> = [
  ['violations', 'violation'],
  ['incomplete', 'incomplete'],
  ['passes', 'pass'],
  ['inapplicable', 'inapplicable'],
];

const CONTRAST_CHECKS = new Set(['color-contrast', 'color-contrast-enhanced']);

const clip = (s: string, max: number): string => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

/** Bounded markup preview with form values removed; displayed as text, never rendered. */
export function sanitizeSnippet(html: string): string {
  return clip(
    html
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
      .replace(/(\svalue\s*=\s*)("[^"]*"|'[^']*'|[^\s>]+)/gi, '$1"…"'),
    A11Y_LIMITS.snippetChars,
  );
}

/** axe-core target (`[sel]` or `[[host, inner]]` for shadow DOM) as a shadow-aware locator. */
export function locatorFromTarget(target: unknown[]): Locator {
  const out: string[] = [];
  for (const level of target ?? []) {
    if (typeof level === 'string') out.push(level);
    else if (Array.isArray(level)) for (const s of level) if (typeof s === 'string') out.push(s);
  }
  return out;
}

function messages(checks: AxeCheckLike[] | undefined): CheckMessage[] {
  return (checks ?? []).map((c) => ({
    id: String(c.id),
    impact: normalizeImpact(c.impact),
    message: clip(String(c.message ?? ''), A11Y_LIMITS.messageChars),
  }));
}

const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
const num = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? parseFloat(v) : NaN;
  return Number.isFinite(n) && n > 0 ? n : null;
};

export function contrastOf(node: AxeNodeLike): ContrastData | null {
  for (const c of [...(node.any ?? []), ...(node.all ?? []), ...(node.none ?? [])]) {
    if (!CONTRAST_CHECKS.has(c.id) || typeof c.data !== 'object' || c.data === null) continue;
    const d = c.data as Record<string, unknown>;
    return {
      foreground: str(d.fgColor),
      background: str(d.bgColor),
      ratio: num(d.contrastRatio),
      expectedRatio: num(d.expectedContrastRatio),
      fontSize: str(d.fontSize),
      fontWeight: str(d.fontWeight),
      reason: str(d.messageKey),
    };
  }
  return null;
}

export function normalizeResults(results: AxeResultsLike, opts: NormalizeOptions): A11yRuleResult[] {
  const perRule = opts.nodesPerRule ?? A11Y_LIMITS.nodesPerRule;
  let budget = opts.nodesPerScan ?? A11Y_LIMITS.nodesPerScan;
  const out: A11yRuleResult[] = [];
  // Categories are processed in priority order so violations get the retention budget first.
  for (const [key, outcome] of CATEGORIES) {
    for (const rule of results[key] ?? []) {
      const keep = Math.max(0, Math.min(perRule, budget, rule.nodes.length));
      budget -= keep;
      const nodes: A11yNodeResult[] = rule.nodes.slice(0, keep).map((n) => ({
        target: n.element ? opts.refFor(n.element) : null,
        locator: locatorFromTarget(n.target),
        snippet: sanitizeSnippet(String(n.html ?? '')),
        impact: normalizeImpact(n.impact ?? rule.impact),
        failureSummary: n.failureSummary ? clip(n.failureSummary, A11Y_LIMITS.messageChars * 4) : null,
        any: messages(n.any),
        all: messages(n.all),
        none: messages(n.none),
        contrast: contrastOf(n),
      }));
      out.push({
        id: rule.id,
        outcome,
        category: classifyRule(rule.tags, opts.presetTags),
        impact: normalizeImpact(rule.impact),
        tags: [...rule.tags],
        criteria: wcagCriteria(rule.tags),
        description: rule.description,
        help: rule.help,
        helpUrl: rule.helpUrl,
        nodeCount: rule.nodes.length,
        nodes,
        nodesTruncated: keep < rule.nodes.length,
      });
    }
  }
  return out;
}
