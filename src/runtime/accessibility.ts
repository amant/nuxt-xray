/**
 * Always-installed accessibility adapter. It answers capability/lease commands itself and forwards all
 * other accessibility commands to the lazily attached engine (`dist/accessibility.js`).
 */
import type { A11yEngine, A11yHost, A11yHostEnv, A11yModule, AdapterCommand, EngineCommand } from '../accessibility/types';
import { A11Y_LIMITS, type A11yCommandMap, type A11yCommandName } from '../shared/accessibility-protocol';
import { A11yError } from '../shared/accessibility-model';
import { PROTOCOL_VERSION } from '../shared/protocol';

type Handlers = { [C in A11yCommandName]: (req: A11yCommandMap[C]['req'], env: A11yHostEnv) => A11yCommandMap[C]['res'] };

export interface A11yAdapter {
  handlers: Handlers;
  hasEngine(): boolean;
  /** Attach the lazily loaded module. Returns an error message, or `null` on success (idempotent). */
  attach(mod: unknown): string | null;
  dispose(): void;
}

const ENGINE_COMMANDS: EngineCommand[] = [
  'A11Y_SCAN_START',
  'A11Y_SCAN_STATUS',
  'A11Y_SCAN_RESULTS',
  'A11Y_SCAN_CANCEL',
  'A11Y_SCAN_RELEASE',
  'A11Y_SELECTED_ELEMENT',
  'A11Y_INVENTORY',
  'A11Y_TAB_ORDER',
  'A11Y_HIGHLIGHT',
  'A11Y_CLEAR_OVERLAYS',
  'A11Y_REVEAL',
  'A11Y_COMPONENT_OF',
  'A11Y_FOCUS_START',
  'A11Y_FOCUS_READ',
  'A11Y_FOCUS_STOP',
];

function isModule(v: unknown): v is A11yModule {
  return typeof v === 'object' && v !== null && typeof (v as A11yModule).create === 'function';
}

export function createAccessibilityAdapter(host: A11yHost): A11yAdapter {
  let engine: A11yEngine | null = null;
  let disposed = false;
  let expiresAt = 0;
  let leaseTimer: ReturnType<typeof setTimeout> | undefined;

  const onLeaseTimer = () => {
    leaseTimer = undefined;
    if (Date.now() < expiresAt) {
      leaseTimer = setTimeout(onLeaseTimer, expiresAt - Date.now());
      return;
    }
    try {
      engine?.idle();
    } catch {
      /* ignore */
    }
  };

  const renew = (): number => {
    expiresAt = Date.now() + A11Y_LIMITS.leaseMs;
    leaseTimer ??= setTimeout(onLeaseTimer, A11Y_LIMITS.leaseMs);
    return expiresAt;
  };

  const requireEngine = (): A11yEngine => {
    if (!engine) throw new A11yError('ENGINE_UNAVAILABLE', 'The accessibility engine is not loaded in this page session.');
    return engine;
  };

  const adapterHandlers: Pick<Handlers, AdapterCommand> = {
    A11Y_CAPABILITIES: () => ({
      engineLoaded: !!engine,
      engineVersion: engine?.engineVersion ?? null,
      pageAxePresent: Object.prototype.hasOwnProperty.call(window, 'axe'),
      activeScanId: engine?.activeScanId() ?? null,
      isTopFrame: window === window.top,
      generation: host.generation,
    }),
    A11Y_LEASE: () => ({ expiresAt: renew() }),
  };

  const handlers = { ...adapterHandlers } as Handlers;
  for (const command of ENGINE_COMMANDS) {
    (handlers as Record<string, unknown>)[command] = (req: never, env: A11yHostEnv) => {
      const e = requireEngine();
      renew();
      return e.handle(command, req, env);
    };
  }

  return {
    handlers,
    hasEngine: () => !!engine,
    attach(mod) {
      if (disposed) return 'The page runtime was disposed while the engine was loading.';
      if (engine) return null;
      if (!isModule(mod)) return 'The accessibility bundle did not provide an engine module.';
      if (mod.protocol !== PROTOCOL_VERSION) {
        return `The accessibility bundle protocol (${mod.protocol}) does not match the runtime (${PROTOCOL_VERSION}).`;
      }
      try {
        engine = mod.create(host);
      } catch (e) {
        return `Could not start the accessibility engine: ${e instanceof Error ? e.message : String(e)}`;
      }
      return null;
    },
    dispose() {
      disposed = true;
      clearTimeout(leaseTimer);
      leaseTimer = undefined;
      try {
        engine?.dispose();
      } finally {
        engine = null;
      }
    },
  };
}
