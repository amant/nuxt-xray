/**
 * Saved/exported accessibility snapshots. Everything persisted or exported is built here from an explicit
 * allowlist; page content (markup previews, engine messages, titles, labels, notes) is opt-in.
 * This is not a privacy guarantee: pathnames, ids and classes in locators can still be sensitive.
 */
import {
  A11Y_LIMITS,
  RULE_OUTCOMES,
  type A11yCoverage,
  type A11yRuleResult,
  type A11yScanMeta,
  type A11yScanSummary,
  type ContrastData,
  type Impact,
  type Locator,
  type ManualOutcome,
  type ManualStatus,
  type RuleCategory,
  type RuleOutcome,
  type StandardPresetId,
} from '../../shared/accessibility-protocol';
import { A11Y_SCORE_VERSION, getPreset } from '../../shared/accessibility-protocol';
import { occurrenceFingerprint, summarizeRules, type A11yScore } from '../../shared/accessibility-model';

export const A11Y_SNAPSHOT_SCHEMA = 1;
export const TOOL_NAME = 'Nuxt-XRay';

export interface ContentOptions {
  /** Shadow-aware structural locators (may contain ids/classes). */
  includeLocators: boolean;
  /** Sanitised page origin and path (never query, fragment or credentials). */
  includePageIdentity: boolean;
  /** Bounded markup previews, engine check messages and the page title. */
  includeDetails: boolean;
  /** The user's page-state label. */
  includeStateLabel: boolean;
  /** Free-text notes on guided checks. */
  includeNotes: boolean;
}

export const DEFAULT_CONTENT: ContentOptions = {
  includeLocators: true,
  includePageIdentity: true,
  includeDetails: false,
  includeStateLabel: false,
  includeNotes: false,
};

export interface SnapshotNode {
  /** Hash of rule + structural locator; present even when locators are omitted. */
  fp: string;
  locator: Locator | null;
  impact: Impact;
  /** Engine check ids that fired (no messages unless details are included). */
  checks: string[];
  messages: string[] | null;
  snippet: string | null;
  contrast: Omit<ContrastData, 'reason'> & { reason: string | null } | null;
}

export interface SnapshotRule {
  id: string;
  outcome: RuleOutcome;
  category: RuleCategory;
  impact: Impact;
  tags: string[];
  criteria: string[];
  help: string;
  helpUrl: string | null;
  nodeCount: number;
  nodesTruncated: boolean;
  /** Node details are kept for violations and needs-review results only. */
  nodes: SnapshotNode[];
}

export interface SnapshotManual {
  checkId: string;
  status: ManualStatus;
  /** Judgement was made against a different page state than the scan. */
  stale: boolean;
  note: string | null;
  targets: Locator[] | null;
  updatedAt: number;
}

export interface A11ySnapshot {
  schema: typeof A11Y_SNAPSHOT_SCHEMA;
  tool: { name: string; version: string };
  id: string;
  name: string;
  savedAt: number;
  engine: { name: string; version: string };
  scoreVersion: number;
  preset: StandardPresetId;
  presetLabel: string;
  bestPractices: boolean;
  runTags: string[];
  ruleSetSignature: string;
  scope: { kind: 'page' } | { kind: 'element'; locator: Locator | null };
  page: { origin: string; path: string } | null;
  title: string | null;
  stateLabel: string | null;
  /** Hash identifying page path + state label, so states can be compared without storing the label. */
  stateHash: string;
  startedAt: number;
  finishedAt: number | null;
  coverage: A11yCoverage;
  summary: A11yScanSummary;
  score: A11yScore;
  content: ContentOptions;
  rules: SnapshotRule[];
  manual: SnapshotManual[];
}

export interface SnapshotInput {
  id: string;
  savedAt: number;
  toolVersion: string;
  meta: A11yScanMeta;
  rules: readonly A11yRuleResult[];
  score: A11yScore;
  manual: readonly ManualOutcome[];
  /** Current page-state key; manual outcomes made against another key are marked stale. */
  stateKey: string;
  content: ContentOptions;
}

/* ------------------------------------------------------------------ */
/* Primitive sanitisers                                                */
/* ------------------------------------------------------------------ */

/** Origin + path only: credentials, query string and fragment are always removed. */
export function sanitizeUrl(raw: string): { origin: string; path: string } | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  return { origin: `${u.protocol}//${u.host}`, path: clip(u.pathname, 500) };
}

const HELP_HOSTS = ['dequeuniversity.com', 'www.w3.org'];

/** Only https links to known documentation hosts survive into reports. */
export function sanitizeHelpUrl(raw: string): string | null {
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:' || u.username || u.password) return null;
    if (!HELP_HOSTS.some((h) => u.hostname === h || u.hostname.endsWith(`.${h}`))) return null;
    u.hash = '';
    return u.href;
  } catch {
    return null;
  }
}

const SENSITIVE_ATTRS = /\s(value|data-[\w-]+|href|src|srcset|action|style|placeholder|content|title|alt|aria-label|aria-valuetext|on\w+)\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi;

/**
 * Best-effort reduction of a markup preview: attribute values that commonly carry user data are elided and
 * text between tags is dropped. Heuristic only.
 */
export function sanitizeSnippet(raw: string): string {
  return clip(
    raw
      .replace(SENSITIVE_ATTRS, (_m, name: string) => ` ${name}="…"`)
      .replace(/>([^<]+)</g, (_m, text: string) => (text.trim() ? '>…<' : '><'))
      .replace(/\s+/g, ' ')
      .trim(),
    A11Y_LIMITS.snippetChars,
  );
}

function clip(s: string, max: number): string {
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

/** Small stable non-cryptographic hash (FNV-1a, 2×32 bit) for fingerprints. */
export function hash(s: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193 ^ s.length;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193);
    h2 = Math.imul(h2 ^ c, 0x5bd1e995);
  }
  return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
}

const COLOR = /^(#[0-9a-f]{3,8}|rgba?\([\d.,\s%]+\))$/i;
const safeColor = (v: string | null) => (v && COLOR.test(v.trim()) ? v.trim() : null);
const safeNum = (v: number | null) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const safeShort = (v: string | null) => (v && /^[\w.\s%-]{1,40}$/.test(v) ? v : null);

/* ------------------------------------------------------------------ */
/* Snapshot construction                                               */
/* ------------------------------------------------------------------ */

const DETAIL_OUTCOMES: readonly RuleOutcome[] = ['violation', 'incomplete'];

export function buildSnapshot(input: SnapshotInput): A11ySnapshot {
  const { meta, content } = input;
  const page = sanitizeUrl(meta.url);
  const stateLabel = content.includeStateLabel ? meta.stateLabel : null;
  const rules: SnapshotRule[] = [];
  for (const outcome of RULE_OUTCOMES) {
    for (const r of input.rules) {
      if (r.outcome !== outcome) continue;
      const keepNodes = DETAIL_OUTCOMES.includes(r.outcome);
      rules.push({
        id: r.id,
        outcome: r.outcome,
        category: r.category,
        impact: r.impact,
        tags: r.tags.filter((t) => /^[\w.-]{1,40}$/.test(t)),
        criteria: r.criteria,
        help: clip(r.help, 300),
        helpUrl: sanitizeHelpUrl(r.helpUrl),
        nodeCount: r.nodeCount,
        nodesTruncated: r.nodesTruncated,
        nodes: keepNodes
          ? r.nodes.map((n) => ({
              fp: hash(occurrenceFingerprint(r.id, n.locator)),
              locator: content.includeLocators ? n.locator : null,
              impact: n.impact,
              checks: [...n.any, ...n.all, ...n.none].map((c) => c.id).filter((id) => /^[\w-]{1,80}$/.test(id)),
              messages: content.includeDetails ? [...n.any, ...n.all, ...n.none].map((c) => clip(c.message, A11Y_LIMITS.messageChars)) : null,
              snippet: content.includeDetails ? sanitizeSnippet(n.snippet) : null,
              contrast: n.contrast
                ? {
                    foreground: safeColor(n.contrast.foreground),
                    background: safeColor(n.contrast.background),
                    ratio: safeNum(n.contrast.ratio),
                    expectedRatio: safeNum(n.contrast.expectedRatio),
                    fontSize: safeShort(n.contrast.fontSize),
                    fontWeight: safeShort(n.contrast.fontWeight),
                    reason: n.contrast.reason && /^[\w-]{1,60}$/.test(n.contrast.reason) ? n.contrast.reason : null,
                  }
                : null,
            }))
          : [],
      });
    }
  }

  return {
    schema: A11Y_SNAPSHOT_SCHEMA,
    tool: { name: TOOL_NAME, version: input.toolVersion },
    id: input.id,
    name: `${getPreset(meta.preset).label} · ${meta.scope.kind === 'page' ? 'page' : 'element'} · ${new Date(input.savedAt).toISOString().slice(0, 16).replace('T', ' ')}`,
    savedAt: input.savedAt,
    engine: { name: meta.engine.name, version: meta.engine.version },
    scoreVersion: A11Y_SCORE_VERSION,
    preset: meta.preset,
    presetLabel: getPreset(meta.preset).label,
    bestPractices: meta.bestPractices,
    runTags: [...meta.runTags],
    ruleSetSignature: meta.ruleSetSignature,
    scope: meta.scope.kind === 'page' ? { kind: 'page' } : { kind: 'element', locator: content.includeLocators ? meta.scope.locator : null },
    page: content.includePageIdentity ? page : null,
    title: content.includeDetails ? clip(meta.title, 200) : null,
    stateLabel,
    stateHash: hash(`${page?.origin ?? ''}${page?.path ?? ''}|${meta.stateLabel ?? ''}`),
    startedAt: meta.startedAt,
    finishedAt: meta.finishedAt,
    coverage: { openShadowRoots: meta.coverage.openShadowRoots, unscannedFrames: meta.coverage.unscannedFrames, notes: [...meta.coverage.notes] },
    summary: summarizeRules(input.rules),
    score: input.score,
    content: { ...content },
    rules,
    manual: input.manual
      .filter((m) => m.status !== 'not-tested' || m.note)
      .map((m) => ({
        checkId: m.checkId,
        status: m.status,
        stale: m.stateKey !== input.stateKey,
        note: content.includeNotes && m.note ? clip(m.note, A11Y_LIMITS.noteChars) : null,
        targets: content.includeLocators && m.targets.length ? m.targets : null,
        updatedAt: m.updatedAt,
      })),
  };
}

/** UTF-8 byte size of the serialised snapshot, used for retention. */
export function snapshotBytes(s: A11ySnapshot): number {
  return new TextEncoder().encode(JSON.stringify(s)).length;
}

export interface SnapshotMeta {
  id: string;
  name: string;
  savedAt: number;
  bytes: number;
  baseline: boolean;
  preset: StandardPresetId;
  scopeKind: 'page' | 'element';
  page: string | null;
  score: number | null;
  violations: number;
  incomplete: number;
}

export function metaOf(s: A11ySnapshot, bytes: number, baseline = false): SnapshotMeta {
  return {
    id: s.id,
    name: s.name,
    savedAt: s.savedAt,
    bytes,
    baseline,
    preset: s.preset,
    scopeKind: s.scope.kind,
    page: s.page ? `${s.page.origin}${s.page.path}` : null,
    score: s.score.value,
    violations: s.summary.nodes.violation,
    incomplete: s.summary.nodes.incomplete,
  };
}
