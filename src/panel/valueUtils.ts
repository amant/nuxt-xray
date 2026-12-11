import type { SerializedValue } from '../shared/protocol';

export const SEP = '\u0000';
export const pathKey = (segments: string[]): string => segments.join(SEP);

/** Strip ref wrappers; returns the effective value and the wrapper kinds that were removed. */
export function unwrapRefs(v: SerializedValue): { value: SerializedValue; refs: string[] } {
  const refs: string[] = [];
  let cur = v;
  while (cur.t === 'ref') {
    refs.push(cur.kind);
    cur = cur.value;
  }
  return { value: cur, refs };
}

export function isContainer(v: SerializedValue): boolean {
  return v.t === 'object' || v.t === 'array' || v.t === 'map' || v.t === 'set';
}

/** Child nodes in display order, each with the path segment used for addressing it. */
export function childrenOf(v: SerializedValue): Array<{ segment: string; label: string; value: SerializedValue }> {
  switch (v.t) {
    case 'object':
      return (v.entries ?? []).map(([k, value]) => ({ segment: k, label: k, value }));
    case 'array':
      return (v.items ?? []).map((value, i) => ({ segment: String(i), label: String(i), value }));
    case 'set':
      return (v.items ?? []).map((value, i) => ({ segment: String(i), label: String(i), value }));
    case 'map':
      return (v.entries ?? []).map(([k, value]) => {
        const label = primitiveText(k);
        return { segment: label.startsWith('"') ? label.slice(1, -1) : label, label, value };
      });
    default:
      return [];
  }
}

export function isTruncated(v: SerializedValue): boolean {
  return (
    (v.t === 'object' && v.entries === null && v.size > 0) ||
    (v.t === 'array' && v.items === null && v.length > 0) ||
    (v.t === 'map' && v.entries === null && v.size > 0) ||
    (v.t === 'set' && v.items === null && v.size > 0) ||
    (v.t === 'array' && v.items !== null && v.items.length < v.length) ||
    (v.t === 'object' && v.entries !== null && v.entries.length < v.size)
  );
}

export function primitiveText(v: SerializedValue): string {
  switch (v.t) {
    case 'null':
      return 'null';
    case 'undefined':
      return 'undefined';
    case 'boolean':
      return String(v.v);
    case 'number':
      return String(v.v);
    case 'bigint':
      return `${v.v}n`;
    case 'string':
      return JSON.stringify(v.v) + (v.truncated ? `… (+${v.truncated} chars)` : '');
    case 'symbol':
      return `Symbol(${v.v})`;
    case 'function':
      return `ƒ ${v.name}()`;
    case 'dom':
      return v.desc;
    case 'vnode':
      return `VNode(${v.desc})`;
    case 'component':
      return `<${v.name}>`;
    case 'date':
      return v.v;
    case 'regexp':
      return v.v;
    case 'error':
      return `${v.name}: ${v.message}`;
    case 'circular':
      return `[Circular → ${v.path}]`;
    case 'redacted':
      return '••••••••';
    case 'unserializable':
      return `[${v.reason}]`;
    case 'ref':
      return primitiveText(v.value);
    default:
      return '';
  }
}

/** Single-line summary of any value. */
export function preview(v: SerializedValue, depth = 0): string {
  const { value } = unwrapRefs(v);
  switch (value.t) {
    case 'array': {
      if (!value.items || depth > 0) return `Array(${value.length})`;
      const inner = value.items.slice(0, 4).map((i) => preview(i, depth + 1));
      return `[${inner.join(', ')}${value.length > 4 ? ', …' : ''}]`;
    }
    case 'object': {
      const head = value.ctor ? `${value.ctor} ` : '';
      if (!value.entries || depth > 0) return `${head}{…${value.size}}`;
      const inner = value.entries.slice(0, 3).map(([k, x]) => `${k}: ${preview(x, depth + 1)}`);
      return `${head}{${inner.join(', ')}${value.size > 3 ? ', …' : ''}}`;
    }
    case 'map':
      return `Map(${value.size})`;
    case 'set':
      return `Set(${value.size})`;
    default:
      return primitiveText(value);
  }
}

/** Convert to a plain JS value for copying/editing. Non-JSON data becomes a descriptive string and flips `lossy`. */
export function toPlain(v: SerializedValue): { value: unknown; lossy: boolean } {
  let lossy = false;
  const walk = (x: SerializedValue): unknown => {
    switch (x.t) {
      case 'null':
        return null;
      case 'undefined':
        lossy = true;
        return null;
      case 'boolean':
        return x.v;
      case 'number':
        if (typeof x.v === 'string') lossy = true;
        return typeof x.v === 'number' ? x.v : x.v;
      case 'string':
        if (x.truncated) lossy = true;
        return x.v;
      case 'ref':
        return walk(x.value);
      case 'array':
        if (!x.items || x.items.length < x.length) lossy = true;
        return (x.items ?? []).map(walk);
      case 'object': {
        if (!x.entries || x.entries.length < x.size) lossy = true;
        const o: Record<string, unknown> = {};
        for (const [k, val] of x.entries ?? []) Object.defineProperty(o, k, { value: walk(val), enumerable: true, writable: true, configurable: true });
        return o;
      }
      case 'set':
        lossy = true;
        return (x.items ?? []).map(walk);
      case 'date':
        lossy = true;
        return x.v;
      default:
        lossy = true;
        return primitiveText(x);
    }
  };
  return { value: walk(v), lossy };
}

export function toClipboardText(v: SerializedValue): string {
  const { value: eff } = unwrapRefs(v);
  if (eff.t === 'string') return eff.v;
  if (eff.t === 'redacted') return '';
  const plain = toPlain(eff);
  return typeof plain.value === 'string' ? plain.value : JSON.stringify(plain.value, null, 2) ?? '';
}

/** Paths whose value differs between two snapshots (including added/removed keys), as path keys. */
export function diffPaths(a: SerializedValue | null, b: SerializedValue, base: string[] = []): Set<string> {
  const out = new Set<string>();
  const walk = (x: SerializedValue | undefined, y: SerializedValue, path: string[]) => {
    const ux = x ? unwrapRefs(x).value : undefined;
    const uy = unwrapRefs(y).value;
    if (!ux || ux.t !== uy.t) {
      out.add(pathKey(path));
      return;
    }
    if (isContainer(uy)) {
      const ca = new Map(childrenOf(ux).map((c) => [c.segment, c.value]));
      const cb = childrenOf(uy);
      let changed = ca.size !== cb.length;
      for (const c of cb) {
        const prev = ca.get(c.segment);
        const before = out.size;
        walk(prev, c.value, [...path, c.segment]);
        if (out.size !== before) changed = true;
      }
      if (changed) out.add(pathKey(path));
      return;
    }
    if (primitiveText(ux) !== primitiveText(uy) && !(ux.t === 'redacted' && uy.t === 'redacted')) out.add(pathKey(path));
  };
  if (a) walk(a, b, base);
  return out;
}

/** Search property names and primitive values. Returns matching nodes and all their ancestors. */
export function searchPaths(root: SerializedValue, query: string): { matches: Set<string>; ancestors: Set<string> } {
  const q = query.trim().toLowerCase();
  const matches = new Set<string>();
  const ancestors = new Set<string>();
  if (!q) return { matches, ancestors };
  const walk = (v: SerializedValue, path: string[], label: string | null): boolean => {
    const { value } = unwrapRefs(v);
    let hit = label !== null && label.toLowerCase().includes(q);
    if (!isContainer(value) && value.t !== 'redacted') {
      if (primitiveText(value).toLowerCase().includes(q)) hit = true;
    }
    let below = false;
    for (const c of childrenOf(value)) {
      if (walk(c.value, [...path, c.segment], c.label)) below = true;
    }
    if (hit) matches.add(pathKey(path));
    if (below) ancestors.add(pathKey(path));
    return hit || below;
  };
  walk(root, [], null);
  return { matches, ancestors };
}
