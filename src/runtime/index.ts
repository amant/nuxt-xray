import { RUNTIME_KEY } from '../shared/protocol';
import { createRuntime } from './handler';

/**
 * Installed once per page by the DevTools panel via `inspectedWindow.eval`.
 * The runtime hangs off a `Symbol.for` key so it can never collide with page globals.
 */
(() => {
  const key = Symbol.for(RUNTIME_KEY);
  const w = window as any;
  try {
    w[key]?.dispose?.();
  } catch {
    /* ignore */
  }
  Object.defineProperty(w, key, {
    value: createRuntime(),
    configurable: true,
    enumerable: false,
    writable: true,
  });
})();
