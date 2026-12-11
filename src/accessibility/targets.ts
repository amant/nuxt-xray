import { A11Y_LIMITS, type TargetRef } from '../shared/accessibility-protocol';
import { A11yError } from '../shared/accessibility-model';

interface Entry {
  el: Element;
  owner: string;
}

/**
 * Short-lived opaque references to live elements. References are scoped to the runtime generation,
 * grouped by owner (a scan, the `$0` selection, an inventory) and released with it.
 */
export class TargetRegistry {
  private seq = 0;
  private readonly entries = new Map<TargetRef, Entry>();
  private readonly byElement = new Map<string, Map<Element, TargetRef>>();

  constructor(
    private readonly generation: string,
    private readonly limit: number = A11Y_LIMITS.liveTargets,
  ) {}

  get size(): number {
    return this.entries.size;
  }

  /** Reference for `el` under `owner`; `null` once the live-reference budget is exhausted. */
  ref(el: Element, owner: string): TargetRef | null {
    let perOwner = this.byElement.get(owner);
    const existing = perOwner?.get(el);
    if (existing) return existing;
    if (this.entries.size >= this.limit) return null;
    const ref = `${this.generation}:${(++this.seq).toString(36)}`;
    this.entries.set(ref, { el, owner });
    if (!perOwner) this.byElement.set(owner, (perOwner = new Map()));
    perOwner.set(el, ref);
    return ref;
  }

  /** The live element, re-checked for connectivity and document identity on every use. */
  resolve(ref: TargetRef): Element {
    if (!ref.startsWith(`${this.generation}:`)) {
      throw new A11yError('STALE_REFERENCE', 'The element reference belongs to a previous page session; scan again.');
    }
    const e = this.entries.get(ref);
    if (!e) throw new A11yError('STALE_REFERENCE', 'The element reference was released; scan again.');
    if (!e.el.isConnected || e.el.ownerDocument !== document) {
      throw new A11yError('STALE_REFERENCE', 'The element is no longer in the page (it may have been replaced); scan again.');
    }
    return e.el;
  }

  release(owner: string): void {
    const perOwner = this.byElement.get(owner);
    if (!perOwner) return;
    for (const ref of perOwner.values()) this.entries.delete(ref);
    this.byElement.delete(owner);
  }

  clear(): void {
    this.entries.clear();
    this.byElement.clear();
  }
}
