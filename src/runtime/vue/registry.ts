import type { ComponentRef, Scope } from '../../shared/protocol';
import { isInstance } from './vnode';

export interface Parsed {
  tabId: number;
  frame: string;
  session: string;
  app: number;
  token: number;
  uid: number;
}

export class StaleReferenceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StaleReferenceError';
  }
}

/**
 * Hands out opaque component references. A reference encodes the tab, frame, runtime session, application
 * and a per-instance token, so it can never silently resolve to a different component. Instances are held
 * weakly so unmounted components can be garbage collected.
 */
export class Registry {
  readonly session = Math.random().toString(36).slice(2, 8);
  scope: Scope = { tabId: -1, frame: 'top' };
  private appCounter = 0;
  private tokenCounter = 0;
  private appIds = new WeakMap<object, number>();
  private tokens = new WeakMap<object, number>();
  private byToken = new Map<number, WeakRef<object>>();

  appNo(app: object): number {
    let n = this.appIds.get(app);
    if (!n) {
      n = ++this.appCounter;
      this.appIds.set(app, n);
    }
    return n;
  }

  appIdOf(instance: any): string {
    const app = instance?.appContext?.app ?? instance?.appContext ?? {};
    return `a${this.appNo(app)}`;
  }

  refFor(instance: any): ComponentRef {
    let t = this.tokens.get(instance);
    if (!t) {
      t = ++this.tokenCounter;
      this.tokens.set(instance, t);
      this.byToken.set(t, new WeakRef(instance));
    }
    const app = this.appNo(instance.appContext?.app ?? instance.appContext ?? {});
    return `${this.scope.tabId}:${this.scope.frame}:${this.session}:${app}:${t}:${instance.uid}`;
  }

  parse(ref: unknown): Parsed | null {
    if (typeof ref !== 'string') return null;
    const p = ref.split(':');
    if (p.length !== 6) return null;
    const [tab, frame, session, app, token, uid] = p;
    const parsed = { tabId: Number(tab), frame, session, app: Number(app), token: Number(token), uid: Number(uid) };
    return Object.values(parsed).some((v) => typeof v === 'number' && Number.isNaN(v)) ? null : parsed;
  }

  /** Resolve a reference to a live, mounted instance or throw {@link StaleReferenceError}. */
  resolve(ref: unknown): any {
    const p = this.parse(ref);
    if (!p) throw new StaleReferenceError('Malformed component reference');
    if (p.tabId !== this.scope.tabId || p.frame !== this.scope.frame) {
      throw new StaleReferenceError('Reference belongs to a different tab or frame');
    }
    if (p.session !== this.session) {
      throw new StaleReferenceError('Reference belongs to a previous page session');
    }
    const instance = this.byToken.get(p.token)?.deref() as any;
    if (!instance || !isInstance(instance) || instance.uid !== p.uid) {
      throw new StaleReferenceError('Component is no longer available');
    }
    if (instance.isUnmounted) throw new StaleReferenceError('Component has been unmounted');
    if (this.appNo(instance.appContext?.app ?? instance.appContext ?? {}) !== p.app) {
      throw new StaleReferenceError('Component belongs to a different application');
    }
    return instance;
  }

  isValid(ref: unknown): boolean {
    try {
      this.resolve(ref);
      return true;
    } catch {
      return false;
    }
  }

  /** Drop bookkeeping for collected or unmounted instances. */
  prune(): void {
    for (const [token, weak] of this.byToken) {
      const inst = weak.deref() as any;
      if (!inst || inst.isUnmounted) this.byToken.delete(token);
    }
  }

  clear(): void {
    this.byToken.clear();
  }
}
