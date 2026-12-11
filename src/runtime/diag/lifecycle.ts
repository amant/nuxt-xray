import type {
  ComponentRow,
  GcProbeResult,
  InstanceRow,
  InstanceStatus,
} from '../../shared/diag-protocol';
import { resolveName } from '../vue/component';
import type { DiscoveredApp } from '../vue/discovery';
import { forEachInstance } from '../vue/walk';
import type { EventLog } from './events';

const SCAN_LIMIT = 30_000;
const MAX_RECORDS = 40_000;
const MAX_ROWS_PER_COMPONENT_DETACHED = 60;
const MAX_ACTIVE_SAMPLE = 100;

interface Record_ {
  id: string;
  uid: number;
  key: string;
  name: string;
  anonymous: boolean;
  appId: string;
  parentId: string | null;
  parentName: string | null;
  /** Weak on purpose: the tracker must never keep an instance alive. */
  ref: WeakRef<object>;
  status: InstanceStatus;
  firstSeen: number;
  lastSeen: number;
  mountEvidence: 'observed' | 'preexisting';
  unmountedAt: number | null;
  unmountEvidence: InstanceRow['unmountEvidence'];
  effects: number;
  cleanups: number;
  domNodes: number;
}

interface KeyAgg {
  name: string;
  anonymous: boolean;
  /** Counters that survive record pruning. */
  totalObserved: number;
  preexisting: number;
  collected: number;
  firstMount: number | null;
  lastUnmount: number | null;
}

export interface LifecycleOptions {
  /** Unmounted instances still alive this long after unmounting are flagged `suspected-retained`. */
  retainAfterMs: number;
}

/**
 * Observation-based lifecycle tracking for component instances. Works without any Vue hook: every scan walks the
 * live component tree and compares it with what was seen before. Instances are held through `WeakRef` only.
 *
 * Evidence levels: a mount is `observed` only if the instance first appeared after the first scan; DOM removal is never
 * treated as unmount (only Vue's own `isUnmounted` flag is); "collected" only when the weak reference was cleared.
 */
export class LifecycleTracker {
  private recs = new Map<string, Record_>();
  private ids = new WeakMap<object, string>();
  private typeIds = new WeakMap<object, number>();
  private aggs = new Map<string, KeyAgg>();
  private seq = 0;
  private typeSeq = 0;
  private scans = 0;
  private gcChecked = false;
  opts: LifecycleOptions = { retainAfterMs: 10_000 };

  get scanCount(): number {
    return this.scans;
  }

  private keyOf(instance: any, name: string, anonymous: boolean): string {
    if (!anonymous) return name;
    const type = instance?.type;
    let id = 0;
    if (type && (typeof type === 'object' || typeof type === 'function')) {
      id = this.typeIds.get(type) ?? 0;
      if (!id) {
        id = ++this.typeSeq;
        this.typeIds.set(type, id);
      }
    }
    return `Anonymous#${id}`;
  }

  private agg(key: string, name: string, anonymous: boolean): KeyAgg {
    let a = this.aggs.get(key);
    if (!a) {
      a = { name, anonymous, totalObserved: 0, preexisting: 0, collected: 0, firstMount: null, lastUnmount: null };
      this.aggs.set(key, a);
    }
    return a;
  }

  /** Walk the live tree. Returns the number of live instances and whether the scan was cut short. */
  scan(apps: DiscoveredApp[], now: number, log: EventLog): { live: number; truncated: boolean } {
    const first = this.scans === 0;
    this.scans++;
    const seen = new Set<string>();
    let truncated = false;
    let live = 0;
    const discovered = new Map<string, number>();

    for (const app of apps) {
      if (!app.rootInstance) continue;
      const r = forEachInstance(
        app.rootInstance,
        (inst) => {
          live++;
          let id = this.ids.get(inst);
          let rec = id ? this.recs.get(id) : undefined;
          if (!rec) {
            const info = resolveName(inst);
            const key = this.keyOf(inst, info.name, info.anonymous);
            id = `i${++this.seq}`;
            const parent = inst.parent;
            const parentId = parent ? (this.ids.get(parent) ?? null) : null;
            rec = {
              id,
              uid: inst.uid,
              key,
              name: info.anonymous ? key : info.name,
              anonymous: info.anonymous,
              appId: `a${this.appNo(app)}`,
              parentId,
              parentName: parentId ? (this.recs.get(parentId)?.name ?? null) : null,
              ref: new WeakRef(inst),
              status: 'active',
              firstSeen: now,
              lastSeen: now,
              mountEvidence: first ? 'preexisting' : 'observed',
              unmountedAt: null,
              unmountEvidence: null,
              effects: 0,
              cleanups: 0,
              domNodes: 0,
            };
            this.ids.set(inst, id);
            this.recs.set(id, rec);
            const a = this.agg(key, rec.name, info.anonymous);
            a.totalObserved++;
            if (first) a.preexisting++;
            else {
              a.firstMount ??= now;
              discovered.set(key, (discovered.get(key) ?? 0) + 1);
            }
          } else if (rec.status !== 'active') {
            rec.status = 'active';
            rec.unmountedAt = null;
            rec.unmountEvidence = null;
          }
          rec.lastSeen = now;
          const scope = inst.scope;
          rec.effects = Array.isArray(scope?.effects) ? scope.effects.length : 0;
          rec.cleanups = Array.isArray(scope?.cleanups) ? scope.cleanups.length : 0;
          seen.add(rec.id);
        },
        SCAN_LIMIT,
      );
      truncated ||= r.truncated;
    }

    for (const [key, n] of discovered) log.push('component-discovered', `${key} ×${n}`, { value: n, t: now });

    if (!truncated) this.reconcile(seen, now, log);
    this.prune();
    return { live, truncated };
  }

  private appCounters = new WeakMap<object, number>();
  private appSeq = 0;
  private appNo(app: DiscoveredApp): number {
    const key = app.app as object;
    let n = this.appCounters.get(key);
    if (!n) {
      n = ++this.appSeq;
      this.appCounters.set(key, n);
    }
    return n;
  }

  /** Update every record that was not part of the latest scan. */
  private reconcile(seen: Set<string>, now: number, log: EventLog): void {
    const detached = new Map<string, number>();
    const retained = new Map<string, number>();
    for (const rec of this.recs.values()) {
      if (seen.has(rec.id) || rec.status === 'collected') continue;
      const inst = rec.ref.deref() as any;
      if (!inst) {
        rec.status = 'collected';
        this.agg(rec.key, rec.name, rec.anonymous).collected++;
        continue;
      }
      if (rec.status === 'active') {
        const flagged = inst.isUnmounted === true;
        rec.status = flagged ? 'unmounted' : 'detached';
        rec.unmountEvidence = flagged ? 'vue-flag' : 'absent-from-tree';
        rec.unmountedAt = now;
        this.agg(rec.key, rec.name, rec.anonymous).lastUnmount = now;
        detached.set(rec.key, (detached.get(rec.key) ?? 0) + 1);
      } else if (rec.status === 'detached' && inst.isUnmounted === true) {
        rec.status = 'unmounted';
        rec.unmountEvidence = 'vue-flag';
      }
      if (rec.status === 'unmounted' && rec.unmountedAt !== null && now - rec.unmountedAt >= this.opts.retainAfterMs) {
        rec.status = 'suspected-retained';
        retained.set(rec.key, (retained.get(rec.key) ?? 0) + 1);
      }
    }
    for (const [key, n] of detached) log.push('component-detached', `${key} ×${n} left the tree`, { value: n, t: now });
    for (const [key, n] of retained) {
      log.push('component-retained', `${key} ×${n} still reachable after unmount`, {
        value: n,
        t: now,
        detail: `Unmounted more than ${Math.round(this.opts.retainAfterMs / 1000)} s ago and not yet garbage collected. Not GC-verified.`,
      });
    }
  }

  /** Drop collected records (counters survive in `aggs`) when the table grows too large. */
  private prune(): void {
    if (this.recs.size <= MAX_RECORDS) return;
    for (const [id, rec] of this.recs) {
      if (rec.status === 'collected') this.recs.delete(id);
      if (this.recs.size <= MAX_RECORDS * 0.8) break;
    }
  }

  /** Call after the user asked for a garbage collection through the debugger. */
  probeGc(): GcProbeResult {
    this.gcChecked = true;
    let checked = 0;
    let collected = 0;
    let retained = 0;
    const byName = new Map<string, number>();
    for (const rec of this.recs.values()) {
      if (rec.status === 'active' || rec.status === 'collected') continue;
      checked++;
      if (!rec.ref.deref()) {
        rec.status = 'collected';
        this.agg(rec.key, rec.name, rec.anonymous).collected++;
        collected++;
      } else {
        rec.status = 'retained-after-gc';
        retained++;
        byName.set(rec.key, (byName.get(rec.key) ?? 0) + 1);
      }
    }
    return {
      checked,
      collected,
      retained,
      retainedByComponent: [...byName].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count),
    };
  }

  get gcVerified(): boolean {
    return this.gcChecked;
  }

  /** Live instance objects for footprint estimation. Strong references live only for the duration of the call. */
  aliveInstances(limit: number): Array<{ key: string; name: string; instance: any; rec: Record_ }> {
    const out: Array<{ key: string; name: string; instance: any; rec: Record_ }> = [];
    for (const rec of this.recs.values()) {
      if (rec.status === 'collected') continue;
      const instance = rec.ref.deref();
      if (!instance) continue;
      out.push({ key: rec.key, name: rec.name, instance, rec });
      if (out.length >= limit) break;
    }
    return out;
  }

  setDomNodes(id: string, n: number): void {
    const r = this.recs.get(id);
    if (r) r.domNodes = n;
  }

  components(): ComponentRow[] {
    const rows = new Map<string, ComponentRow>();
    const row = (key: string, a: KeyAgg): ComponentRow => {
      let r = rows.get(key);
      if (!r) {
        r = {
          key,
          name: a.name,
          anonymous: a.anonymous,
          active: 0,
          totalObserved: a.totalObserved,
          detached: 0,
          unmounted: 0,
          suspectedRetained: 0,
          retainedAfterGc: 0,
          collected: a.collected,
          preexisting: a.preexisting,
          effects: 0,
          domNodes: 0,
          firstMount: a.firstMount,
          lastUnmount: a.lastUnmount,
        };
        rows.set(key, r);
      }
      return r;
    };
    for (const [key, a] of this.aggs) row(key, a);
    for (const rec of this.recs.values()) {
      const r = row(rec.key, this.aggs.get(rec.key)!);
      r.domNodes += rec.domNodes;
      switch (rec.status) {
        case 'active':
          r.active++;
          r.effects += rec.effects;
          break;
        case 'detached':
          r.detached++;
          break;
        case 'unmounted':
          r.unmounted++;
          break;
        case 'suspected-retained':
          r.suspectedRetained++;
          break;
        case 'retained-after-gc':
          r.retainedAfterGc++;
          break;
        default:
          break;
      }
    }
    return [...rows.values()].sort((a, b) => b.active - a.active || a.name.localeCompare(b.name));
  }

  /** Every non-active instance (bounded per component) plus a sample of the active ones. */
  instances(): InstanceRow[] {
    const out: InstanceRow[] = [];
    const nonActive = new Map<string, number>();
    let active = 0;
    for (const rec of this.recs.values()) {
      if (rec.status === 'collected') continue;
      if (rec.status === 'active') {
        if (active++ >= MAX_ACTIVE_SAMPLE) continue;
      } else {
        const n = (nonActive.get(rec.key) ?? 0) + 1;
        nonActive.set(rec.key, n);
        if (n > MAX_ROWS_PER_COMPONENT_DETACHED) continue;
      }
      out.push({
        id: rec.id,
        uid: rec.uid,
        name: rec.name,
        anonymous: rec.anonymous,
        appId: rec.appId,
        parentId: rec.parentId,
        parentName: rec.parentName,
        status: rec.status,
        firstSeen: rec.firstSeen,
        lastSeen: rec.lastSeen,
        mountEvidence: rec.mountEvidence,
        unmountedAt: rec.unmountedAt,
        unmountEvidence: rec.unmountEvidence,
        domNodes: rec.domNodes,
        effects: rec.effects,
        cleanups: rec.cleanups,
      });
    }
    return out;
  }

  clear(): void {
    this.recs.clear();
    this.aggs.clear();
    this.scans = 0;
    this.gcChecked = false;
  }
}
