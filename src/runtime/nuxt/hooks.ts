import type { NuxtHooksResult, SourceHints } from '../../shared/protocol';
import { attachHookMonitor, hookableProblem, HOOK_MONITOR_KEY, type HookMonitor } from '../../shared/nuxt-hook-monitor';

const MAX_FN_TEXT = 6000;

export class HooksUnavailable extends Error {}

export interface HooksSession {
  monitor: HookMonitor;
  /** Attached by this runtime (and so removed with it), not by the page-start instrumentation. */
  owned: boolean;
}

/** The monitor of `nuxtApp.hooks`, started on first use. Throws `HooksUnavailable` with a reason when it cannot be. */
export function openHooks(nuxtApp: any, strategy: string): HooksSession {
  let hooks: unknown;
  try {
    hooks = nuxtApp?.hooks;
  } catch {
    hooks = undefined;
  }
  const problem = hookableProblem(hooks);
  if (problem) throw new HooksUnavailable(problem);
  const existing = (hooks as any)[HOOK_MONITOR_KEY] as HookMonitor | undefined;
  if (existing?.version === 1) return { monitor: existing, owned: false };
  return { monitor: attachHookMonitor(hooks, { strategy, capturedFromPageStart: false }), owned: true };
}

export function snapshotHooks(session: HooksSession, strategy: string, reset: boolean): NuxtHooksResult {
  if (reset) session.monitor.reset();
  return { ...session.monitor.snapshot(), strategy };
}

/** Fingerprints of one listener so the panel can find it in the loaded bundles. */
export function listenerSourceHints(monitor: HookMonitor, id: number): SourceHints | null {
  const fn = monitor.listenerFunction(id);
  if (!fn) return null;
  let text = '';
  try {
    text = Function.prototype.toString.call(fn);
  } catch {
    /* ignore */
  }
  const name = fn.name || '(anonymous)';
  const usable = !!text && !/\{\s*\[native code\]\s*\}\s*$/.test(text);
  return {
    name,
    file: null,
    scopeId: null,
    cssModules: [],
    classTokens: [],
    scopeAttrs: [],
    functions: usable
      ? [{ label: `hook listener ${name}`, text: text.length > MAX_FN_TEXT ? text.slice(0, MAX_FN_TEXT) : text, complete: text.length <= MAX_FN_TEXT }]
      : [],
    dom: [],
  };
}
