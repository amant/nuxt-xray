import type { FootprintBucket, FootprintRow } from '../../shared/diag-protocol';
import { isInstance, isVNode } from '../vue/vnode';
import { setupStateSource } from '../vue/component';

/**
 * Heuristic estimate of the JavaScript state owned by component instances. It walks props, attrs, setup state and data
 * (never calling getters, functions or computed values) and applies a V8-like size model. It is NOT a retained size:
 * closures, hidden classes, DOM and native memory are not measurable from JavaScript. Objects reachable from more than one
 * component are reported as shared and never added to any component's owned total.
 */

const SLOT = 8;
const SAMPLE_THRESHOLD = 2000;
const SAMPLE_SIZE = 200;
const MAX_OBJECTS = 400_000;
const MAX_DEPTH = 64;

interface Info {
  size: number;
  owner: number;
}

export interface FootprintInput {
  key: string;
  name: string;
  instance: any;
}

interface InstanceResult {
  owned: number;
  breakdown: Record<FootprintBucket, number>;
  counts: FootprintRow['counts'];
  extrapolated: boolean;
}

const tryGet = <T>(fn: () => T, fallback: T): T => {
  try {
    return fn();
  } catch {
    return fallback;
  }
};

function stringBytes(s: string): number {
  const probe = s.length > 1024 ? s.slice(0, 1024) : s;
  const wide = /[^\u0000-\u00ff]/.test(probe);
  return 16 + s.length * (wide ? 2 : 1);
}

function isDom(v: object): boolean {
  return typeof Node !== 'undefined' && v instanceof Node;
}

function isOpaque(v: object): boolean {
  if (v === window || (typeof document !== 'undefined' && v === document)) return true;
  return v instanceof WeakMap || v instanceof WeakSet || v instanceof Promise || (typeof EventTarget !== 'undefined' && v instanceof EventTarget);
}

function unwrap(v: any): any {
  const raw = tryGet(() => v.__v_raw, undefined);
  return raw && typeof raw === 'object' ? raw : v;
}

/** Value held by a ref without running getters: `_rawValue`/`_value` are plain fields on RefImpl, ShallowRef and computed. */
function refValue(ref: any): any {
  return tryGet(() => (ref._rawValue !== undefined ? ref._rawValue : ref._value), undefined);
}

function isRef(v: any): boolean {
  return tryGet(() => v.__v_isRef === true, false);
}

/** Shallow size of an object including the strings its own data properties point at (strings are counted per reference). */
function shallowSize(o: any): number {
  if (Array.isArray(o)) return 16 + SLOT * o.length;
  if (o instanceof ArrayBuffer) return 16 + o.byteLength;
  if (ArrayBuffer.isView(o)) return 32 + o.byteLength;
  if (o instanceof Map) return 40 + 24 * o.size;
  if (o instanceof Set) return 40 + 16 * o.size;
  if (o instanceof Date) return 24;
  if (o instanceof RegExp) return 48;
  const n = tryGet(() => Object.keys(o).length, 0);
  return 24 + SLOT * n + (n > 128 ? 16 * n : 0);
}

function childrenOf(o: any, sampled: { extra: number }): unknown[] {
  const out: unknown[] = [];
  if (Array.isArray(o)) {
    const len = o.length;
    const take = len > SAMPLE_THRESHOLD ? SAMPLE_SIZE : len;
    for (let i = 0; i < take; i++) out.push(o[i]);
    if (take < len) {
      let sum = 0;
      let objs = 0;
      for (let i = 0; i < take; i++) {
        const v = o[i];
        if (v && typeof v === 'object') {
          sum += shallowSize(v) + shallowStrings(v);
          objs++;
        } else if (typeof v === 'string') sum += stringBytes(v);
      }
      const avg = take ? sum / take : 0;
      sampled.extra = avg * (len - take);
      void objs;
    }
    return out;
  }
  if (o instanceof Map) {
    let i = 0;
    for (const [k, v] of o) {
      out.push(k, v);
      if (++i >= 5000) break;
    }
    return out;
  }
  if (o instanceof Set) {
    let i = 0;
    for (const v of o) {
      out.push(v);
      if (++i >= 5000) break;
    }
    return out;
  }
  if (ArrayBuffer.isView(o) || o instanceof ArrayBuffer) return out;
  for (const k of tryGet(() => Object.keys(o), [] as string[])) {
    if (k.startsWith('__v_')) continue;
    const d = tryGet(() => Object.getOwnPropertyDescriptor(o, k), undefined);
    if (!d || !('value' in d)) continue; // accessors may run user code
    out.push(d.value);
  }
  return out;
}

function shallowStrings(o: any): number {
  let n = 0;
  if (Array.isArray(o) || o instanceof Map || o instanceof Set || ArrayBuffer.isView(o) || o instanceof ArrayBuffer) return 0;
  for (const k of tryGet(() => Object.keys(o), [] as string[])) {
    const d = tryGet(() => Object.getOwnPropertyDescriptor(o, k), undefined);
    if (d && typeof d.value === 'string') n += stringBytes(d.value);
  }
  return n;
}

export class FootprintEstimator {
  private info = new WeakMap<object, Info>();
  private budget = MAX_OBJECTS;
  private truncated = false;
  private deadline = Infinity;

  /** Estimate all `inputs` in one go so objects shared between components can be detected. */
  estimate(inputs: FootprintInput[], timeBudgetMs = 250): { rows: FootprintRow[]; sharedTotal: number; truncated: boolean } {
    this.deadline = performance.now() + timeBudgetMs;
    const roots = inputs.map((inp) => this.rootsOf(inp.instance));

    // Pass 1: ownership. The first component to reach an object owns it; reaching it again from another one makes it shared.
    roots.forEach((r, idx) => {
      for (const { value } of r) this.claim(value, idx);
    });

    // Pass 2: sum exclusive sizes per component and bucket.
    const sharedSeen = new WeakSet<object>();
    let sharedTotal = 0;
    const results: InstanceResult[] = [];
    const sharedPerInstance: number[] = [];
    roots.forEach((r, idx) => {
      const res: InstanceResult = {
        owned: 0,
        breakdown: { props: 0, attrs: 0, setupState: 0, data: 0 },
        counts: { objects: 0, arrays: 0, largestArray: 0, domRefs: 0, functions: 0, refs: 0 },
        extrapolated: false,
      };
      let shared = 0;
      const visited = new WeakSet<object>();
      for (const { bucket, value } of r) {
        this.sum(value, idx, bucket, res, visited, (o, size) => {
          shared += size;
          if (!sharedSeen.has(o)) {
            sharedSeen.add(o);
            sharedTotal += size;
          }
        });
      }
      results.push(res);
      sharedPerInstance.push(shared);
    });

    const byKey = new Map<string, FootprintRow>();
    inputs.forEach((inp, idx) => {
      let row = byKey.get(inp.key);
      if (!row) {
        row = {
          key: inp.key,
          name: inp.name,
          instances: 0,
          ownedBytes: 0,
          sharedBytes: 0,
          breakdown: { props: 0, attrs: 0, setupState: 0, data: 0 },
          counts: { objects: 0, arrays: 0, largestArray: 0, domRefs: 0, functions: 0, refs: 0 },
          extrapolated: false,
          truncated: false,
        };
        byKey.set(inp.key, row);
      }
      const r = results[idx];
      row.instances++;
      row.ownedBytes += r.owned;
      row.sharedBytes += sharedPerInstance[idx];
      for (const b of Object.keys(r.breakdown) as FootprintBucket[]) row.breakdown[b] += r.breakdown[b];
      row.counts.objects += r.counts.objects;
      row.counts.arrays += r.counts.arrays;
      row.counts.largestArray = Math.max(row.counts.largestArray, r.counts.largestArray);
      row.counts.domRefs += r.counts.domRefs;
      row.counts.functions += r.counts.functions;
      row.counts.refs += r.counts.refs;
      row.extrapolated ||= r.extrapolated;
      row.truncated = this.truncated;
    });
    return { rows: [...byKey.values()].sort((a, b) => b.ownedBytes - a.ownedBytes), sharedTotal, truncated: this.truncated };
  }

  private rootsOf(instance: any): Array<{ bucket: FootprintBucket; value: unknown }> {
    const out: Array<{ bucket: FootprintBucket; value: unknown }> = [];
    const add = (bucket: FootprintBucket, o: any) => {
      if (!o || typeof o !== 'object') return;
      for (const k of tryGet(() => Object.keys(o), [] as string[])) {
        if (k.startsWith('__') || k.startsWith('$')) continue;
        const v = tryGet(() => (bucket === 'setupState' ? Reflect.get(o, k) : o[k]), undefined);
        out.push({ bucket, value: v });
      }
    };
    add('props', unwrap(instance.props));
    add('attrs', instance.attrs);
    const setup = setupStateSource(instance);
    add('setupState', setup ? (tryGet(() => setup.__v_raw, undefined) ?? setup) : undefined);
    add('data', unwrap(instance.data));
    return out;
  }

  private visitable(v: unknown): v is object {
    if (!v || (typeof v !== 'object' && typeof v !== 'function')) return false;
    return true;
  }

  private resolve(v: any): any {
    let cur = v;
    for (let i = 0; i < 4 && cur && typeof cur === 'object'; i++) {
      if (isRef(cur)) cur = refValue(cur);
      else break;
    }
    return cur && typeof cur === 'object' ? unwrap(cur) : cur;
  }

  /** Pass 1. */
  private claim(root: unknown, owner: number): void {
    const stack: Array<[unknown, number]> = [[root, 0]];
    while (stack.length) {
      const [raw, depth] = stack.pop()!;
      const v = this.resolve(raw);
      if (!this.visitable(v) || typeof v === 'function' || depth > MAX_DEPTH) continue;
      if (isDom(v) || isOpaque(v) || isVNode(v) || isInstance(v)) continue;
      const known = this.info.get(v);
      if (known) {
        if (known.owner !== owner && known.owner !== -1) this.markShared(v);
        continue;
      }
      if (this.budget-- <= 0 || performance.now() > this.deadline) {
        this.truncated = true;
        return;
      }
      const sampled = { extra: 0 };
      const kids = childrenOf(v, sampled);
      this.info.set(v, { size: shallowSize(v) + shallowStrings(v) + sampled.extra, owner });
      for (const c of kids) stack.push([c, depth + 1]);
    }
  }

  private markShared(root: object): void {
    const stack: object[] = [root];
    while (stack.length) {
      const o = stack.pop()!;
      const i = this.info.get(o);
      if (!i || i.owner === -1) continue;
      i.owner = -1;
      for (const c of childrenOf(o, { extra: 0 })) {
        const v = this.resolve(c);
        if (this.visitable(v) && typeof v !== 'function') stack.push(v);
      }
    }
  }

  /** Pass 2. */
  private sum(
    root: unknown,
    owner: number,
    bucket: FootprintBucket,
    res: InstanceResult,
    visited: WeakSet<object>,
    onShared: (o: object, size: number) => void,
  ): void {
    const stack: Array<[unknown, number]> = [[root, 0]];
    while (stack.length) {
      const [raw, depth] = stack.pop()!;
      if (isRef(raw)) res.counts.refs++;
      const v = this.resolve(raw);
      if (typeof v === 'string') {
        // Strings held directly by a root are counted as part of that bucket (the property slot already accounts for the pointer).
        const b = stringBytes(v);
        res.owned += b;
        res.breakdown[bucket] += b;
        continue;
      }
      if (typeof v === 'function') {
        res.counts.functions++;
        continue;
      }
      if (!this.visitable(v) || depth > MAX_DEPTH) continue;
      if (isDom(v)) {
        res.counts.domRefs++;
        continue;
      }
      if (isOpaque(v) || isVNode(v) || isInstance(v) || visited.has(v)) continue;
      visited.add(v);
      const i = this.info.get(v);
      if (!i) continue;
      if (i.owner === -1) {
        onShared(v, i.size);
        for (const c of childrenOf(v, { extra: 0 })) stack.push([c, depth + 1]);
        continue;
      }
      if (i.owner !== owner) continue;
      res.owned += i.size;
      res.breakdown[bucket] += i.size;
      res.counts.objects++;
      if (Array.isArray(v)) {
        res.counts.arrays++;
        res.counts.largestArray = Math.max(res.counts.largestArray, v.length);
        if (v.length > SAMPLE_THRESHOLD) res.extrapolated = true;
      }
      for (const c of childrenOf(v, { extra: 0 })) stack.push([c, depth + 1]);
    }
  }
}
