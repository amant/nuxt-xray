/**
 * Entry of the lazily loaded accessibility bundle (`dist/accessibility.js`). Evaluated by the bridge's
 * module loader, which preserves any page-owned `window.axe` and hands this module to the runtime.
 */
import axe from 'axe-core';
import { PROTOCOL_VERSION } from '../shared/protocol';
import { createEngine } from './engine';
import type { AxeLike } from './jobs';
import type { A11yModule } from './types';

const mod: A11yModule = {
  protocol: PROTOCOL_VERSION,
  create: (host) => createEngine(host, axe as unknown as AxeLike),
};

export default mod;
