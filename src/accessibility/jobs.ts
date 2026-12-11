/**
 * Asynchronous scan jobs behind a synchronous request/response bridge: `start` queues an engine run and
 * returns immediately; the panel polls `status` and pages through `results`.
 */
import {
  A11Y_COVERAGE_NOTES,
  A11Y_ENGINE_NAME,
  A11Y_LIMITS,
  EXCLUDED_TAGS,
  XRAY_OVERLAY_SELECTORS,
  getPreset,
  isTerminalStage,
  presetRunTags,
  type A11yCoverage,
  type A11yJobStage,
  type A11yJobStatus,
  type A11yResultPage,
  type A11yRuleResult,
  type A11yScanOptions,
  type A11yScanScope,
  type RuleOutcome,
} from '../shared/accessibility-protocol';
import { A11yError, ruleSetSignature, summarizeRules } from '../shared/accessibility-model';
import { normalizeResults, type AxeResultsLike } from './normalize';
import type { TargetRegistry } from './targets';

export interface AxeLike {
  version: string;
  run(context: unknown, options: unknown): Promise<unknown>;
  getRules(tags?: string[]): Array<{ ruleId: string; tags: string[] }>;
}

interface Job {
  status: A11yJobStatus;
  rules: A11yRuleResult[] | null;
}

export interface JobDeps {
  axe: AxeLike;
  targets: TargetRegistry;
  timeoutMs?: number;
  /** Terminal jobs kept for paging; older ones are released automatically. */
  maxRetained?: number;
}

/** Re-reads the stage after awaits (defeats stale control-flow narrowing). */
const stageOf = (job: Job): A11yJobStage => job.status.stage;

const OVERLAY_SELECTOR = XRAY_OVERLAY_SELECTORS.join(',');
const COVERAGE_NODE_LIMIT = 200_000;

/** Open shadow roots and frames inside `root`, skipping X-Ray overlays. */
export function measureCoverage(root: Element): A11yCoverage {
  let openShadowRoots = 0;
  let unscannedFrames = 0;
  let visited = 0;
  const stack: Element[] = [root];
  while (stack.length && visited++ < COVERAGE_NODE_LIMIT) {
    const el = stack.pop()!;
    if (el.matches(OVERLAY_SELECTOR)) continue;
    if (el.localName === 'iframe' || el.localName === 'frame') unscannedFrames++;
    const sr = el.shadowRoot;
    if (sr) {
      openShadowRoots++;
      for (const c of sr.children) stack.push(c);
    }
    for (const c of el.children) stack.push(c);
  }
  return { openShadowRoots, unscannedFrames, notes: [...A11Y_COVERAGE_NOTES] };
}

export function axeRunOptions(axe: AxeLike, runTags: string[]): Record<string, unknown> {
  const rules: Record<string, { enabled: false }> = {};
  for (const r of axe.getRules()) if (r.tags.some((t) => EXCLUDED_TAGS.includes(t))) rules[r.ruleId] = { enabled: false };
  return {
    runOnly: { type: 'tag', values: runTags },
    rules,
    reporter: 'v1',
    elementRef: true,
    selectors: true,
    ancestry: false,
    xpath: false,
    absolutePaths: false,
    // Frames are reported as unscanned; preloading would re-fetch stylesheets over the network.
    iframes: false,
    preload: false,
    performanceTimer: false,
  };
}

export class ScanJobs {
  private seq = 0;
  private readonly jobs = new Map<string, Job>();
  /** `true` from the engine invocation until its Promise settles, even after cancellation or timeout. */
  private engineBusy = false;
  private disposed = false;

  constructor(private readonly deps: JobDeps) {}

  activeScanId(): string | null {
    for (const [id, j] of this.jobs) if (!isTerminalStage(j.status.stage)) return id;
    return null;
  }

  start(options: A11yScanOptions, scopeEl: Element, scope: A11yScanScope): string {
    if (this.disposed) throw new A11yError('ENGINE_UNAVAILABLE', 'The accessibility engine was disposed.');
    if (this.activeScanId()) throw new A11yError('BUSY', 'A scan is already running. Cancel it or wait for it to finish.');
    if (this.engineBusy) {
      throw new A11yError('BUSY', 'The previous engine run has not finished yet; its results will be discarded. Try again shortly.');
    }
    const scanId = `scan-${++this.seq}`;
    const runTags = presetRunTags(options.preset, options.bestPractices);
    const now = Date.now();
    const job: Job = {
      rules: null,
      status: {
        scanId,
        stage: 'preparing',
        startedAt: now,
        updatedAt: now,
        error: null,
        summary: null,
        meta: {
          scanId,
          startedAt: now,
          finishedAt: null,
          engine: { name: A11Y_ENGINE_NAME, version: this.deps.axe.version },
          preset: options.preset,
          bestPractices: options.bestPractices,
          runTags,
          ruleSetSignature: ruleSetSignature(A11Y_ENGINE_NAME, this.deps.axe.version, runTags),
          scope,
          stateLabel: options.stateLabel,
          url: location.href,
          title: document.title.slice(0, 200),
          coverage: { openShadowRoots: 0, unscannedFrames: 0, notes: [...A11Y_COVERAGE_NOTES] },
        },
      },
    };
    this.jobs.set(scanId, job);
    this.prune();
    setTimeout(() => void this.run(job, scopeEl), 0);
    return scanId;
  }

  status(scanId: string): A11yJobStatus {
    return this.get(scanId).status;
  }

  results(scanId: string, outcome: RuleOutcome, offset: number, limit: number): A11yResultPage {
    const job = this.get(scanId);
    if (!job.rules) throw new A11yError('NOT_FOUND', `Scan ${scanId} has no results (${job.status.stage}).`);
    const matching = job.rules.filter((r) => r.outcome === outcome);
    return { scanId, outcome, offset, total: matching.length, rules: matching.slice(offset, offset + limit) };
  }

  cancel(scanId: string): boolean {
    const job = this.get(scanId);
    if (isTerminalStage(job.status.stage)) return false;
    this.finish(job, 'cancelled', null);
    return true;
  }

  release(scanId: string): boolean {
    const job = this.jobs.get(scanId);
    if (!job) return false;
    if (!isTerminalStage(job.status.stage)) this.finish(job, 'cancelled', null);
    this.jobs.delete(scanId);
    this.deps.targets.release(scanId);
    return true;
  }

  /** Cancels the active scan and releases every job with its element references (lease expiry). */
  releaseAll(): void {
    for (const id of [...this.jobs.keys()]) this.release(id);
  }

  dispose(): void {
    this.disposed = true;
    this.releaseAll();
  }

  private get(scanId: string): Job {
    const job = this.jobs.get(scanId);
    if (!job) throw new A11yError('NOT_FOUND', `Unknown or released scan: ${scanId}.`);
    return job;
  }

  private prune(): void {
    const max = this.deps.maxRetained ?? 5;
    const terminal = [...this.jobs.values()].filter((j) => isTerminalStage(j.status.stage));
    for (const j of terminal.slice(0, Math.max(0, terminal.length - max))) this.release(j.status.scanId);
  }

  private set(job: Job, stage: A11yJobStage): void {
    job.status = { ...job.status, stage, updatedAt: Date.now() };
  }

  private finish(job: Job, stage: A11yJobStage, error: { code: string; message: string } | null): void {
    const now = Date.now();
    job.status = { ...job.status, stage, error, updatedAt: now, meta: job.status.meta && { ...job.status.meta, finishedAt: now } };
  }

  private async run(job: Job, scopeEl: Element): Promise<void> {
    if (this.disposed || job.status.stage !== 'preparing') return;
    const meta = job.status.meta!;
    if (!scopeEl.isConnected) {
      this.finish(job, 'failed', { code: 'STALE_REFERENCE', message: 'The scan target was removed from the page before scanning.' });
      return;
    }
    meta.coverage = measureCoverage(scopeEl);
    this.set(job, 'running');

    const exclude = XRAY_OVERLAY_SELECTORS.map((s) => [s]);
    const context = meta.scope.kind === 'page' ? { exclude } : { include: [scopeEl], exclude };
    const timeoutMs = this.deps.timeoutMs ?? A11Y_LIMITS.scanTimeoutMs;
    const watchdog = setTimeout(() => {
      if (job.status.stage !== 'running') return;
      this.finish(job, 'timed-out', {
        code: 'TIMEOUT',
        message: `The engine did not finish within ${Math.round(timeoutMs / 1000)} s. Late results will be discarded; page JavaScript cannot be interrupted.`,
      });
    }, timeoutMs);

    let raw: unknown;
    let failure: unknown = null;
    this.engineBusy = true;
    try {
      raw = await this.deps.axe.run(context, axeRunOptions(this.deps.axe, meta.runTags));
    } catch (e) {
      failure = e;
    } finally {
      this.engineBusy = false;
      clearTimeout(watchdog);
    }

    // Cancelled, timed out, released or disposed meanwhile: discard late results.
    if (this.disposed || stageOf(job) !== 'running' || this.jobs.get(job.status.scanId) !== job) return;
    if (failure !== null) {
      this.finish(job, 'failed', { code: 'ENGINE_ERROR', message: failure instanceof Error ? failure.message : String(failure) });
      return;
    }
    this.set(job, 'processing');
    try {
      const rules = normalizeResults(raw as AxeResultsLike, {
        presetTags: getPreset(meta.preset).tags,
        refFor: (el) => this.deps.targets.ref(el, job.status.scanId),
      });
      job.rules = rules;
      job.status = { ...job.status, summary: summarizeRules(rules) };
      this.finish(job, 'completed', null);
    } catch (e) {
      this.deps.targets.release(job.status.scanId);
      this.finish(job, 'failed', { code: 'RUNTIME_ERROR', message: `Could not process results: ${(e as Error).message}` });
    }
  }
}
