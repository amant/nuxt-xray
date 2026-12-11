/**
 * Contract between the always-installed runtime adapter (`src/runtime/accessibility.ts`) and the lazily
 * loaded engine bundle (`src/accessibility/index.ts`). Type-only on the runtime side, so no engine code
 * ends up in `runtime.js`.
 */
import type { A11yCommandMap, A11yCommandName } from '../shared/accessibility-protocol';

export interface A11yHostEnv {
  /** `$0` from the DevTools eval context. */
  selected: unknown;
  /** DevTools `inspect()`. */
  inspect: ((v: unknown) => void) | null;
}

export interface A11yHost {
  /** Runtime generation; targets and jobs are scoped to it. */
  generation: string;
  /** Vue owner of an element, when the page has an inspectable Vue runtime. Never throws. */
  componentOf(el: Element): { ref: string; name: string } | null;
}

/** Commands answered by the adapter itself, even without the engine. */
export type AdapterCommand = 'A11Y_CAPABILITIES' | 'A11Y_LEASE';
export type EngineCommand = Exclude<A11yCommandName, AdapterCommand>;

export interface A11yEngine {
  readonly engineVersion: string;
  activeScanId(): string | null;
  handle<C extends EngineCommand>(command: C, req: A11yCommandMap[C]['req'], env: A11yHostEnv): A11yCommandMap[C]['res'];
  /**
   * The panel stopped renewing its lease: remove overlays and listeners, cancel/release scans and drop
   * every element reference. The engine itself stays loaded for the next lease.
   */
  idle(): void;
  dispose(): void;
}

export interface A11yModule {
  /** Must equal the runtime's protocol version. */
  protocol: number;
  create(host: A11yHost): A11yEngine;
}
