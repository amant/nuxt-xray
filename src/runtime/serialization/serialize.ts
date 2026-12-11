import type { ReactiveKind, SerializedValue } from '../../shared/protocol';

export interface SerializeOptions {
  maxDepth: number;
  maxKeys: number;
  maxItems: number;
  maxString: number;
  maxNodes: number;
  /** Redact likely sensitive keys / values. */
  redact: boolean;
  /** Skip redaction for the root value only (explicit user "reveal"). */
  revealRoot?: boolean;
}

export const COMPONENT_LIMITS: SerializeOptions = {
  maxDepth: 4,
  maxKeys: 100,
  maxItems: 100,
  maxString: 2000,
  maxNodes: 4000,
  redact: true,
};

export const PAYLOAD_LIMITS: SerializeOptions = {
  maxDepth: 8,
  maxKeys: 200,
  maxItems: 200,
  maxString: 5000,
  maxNodes: 25000,
  redact: true,
};

const SENSITIVE_KEYS = [
  'password',
  'passwd',
  'passphrase',
  'secret',
  'token',
  'apikey',
  'accesskey',
  'privatekey',
  'authorization',
  'bearer',
  'credential',
  'cookie',
  'sessionid',
  'csrf',
  'xsrf',
  'jwt',
  'cardnumber',
  'cvv',
  'cvc',
  'iban',
];
const SENSITIVE_EXACT = new Set(['auth', 'pin', 'ssn', 'otp', 'sid']);
const JWT_LIKE = /^eyJ[\w-]{5,}\.[\w-]{5,}\.[\w-]*$/;

export function sensitiveReason(key: string): string | null {
  const k = key.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (SENSITIVE_EXACT.has(k)) return `key "${key}" looks sensitive`;
  for (const s of SENSITIVE_KEYS) if (k.includes(s)) return `key "${key}" looks sensitive`;
  return null;
}

function safe<T>(fn: () => T, fallback: T): T {
  try {
    return fn();
  } catch {
    return fallback;
  }
}

export function getReactiveKind(v: any): ReactiveKind | undefined {
  if (v === null || typeof v !== 'object') return undefined;
  return safe<ReactiveKind | undefined>(() => {
    if (v.__v_isReadonly) return v.__v_isShallow ? 'shallowReadonly' : 'readonly';
    if (v.__v_isReactive) return v.__v_isShallow ? 'shallowReactive' : 'reactive';
    return undefined;
  }, undefined);
}

export function isRefLike(v: any): boolean {
  return v !== null && typeof v === 'object' && safe(() => v.__v_isRef === true, false);
}

export function refKind(v: any): 'ref' | 'shallowRef' | 'computed' | 'customRef' {
  return safe(() => {
    if ('effect' in v || ('fn' in v && 'setter' in v) || '_getter' in v) return 'computed';
    if (v.__v_isShallow) return 'shallowRef';
    return 'ref';
  }, 'ref' as const);
}

export function isDomNode(v: any): v is Node {
  return (
    v !== null &&
    typeof v === 'object' &&
    safe(() => typeof v.nodeType === 'number' && typeof v.nodeName === 'string', false)
  );
}

export function describeNode(n: Node): string {
  if (n.nodeType === 3) return '#text';
  if (n.nodeType === 8) return '<!---->';
  if (n.nodeType !== 1) return `#${n.nodeName.toLowerCase()}`;
  const el = n as Element;
  let s = `<${el.tagName.toLowerCase()}`;
  if (el.id) s += `#${el.id}`;
  const cls = typeof el.className === 'string' ? el.className.trim().split(/\s+/).filter(Boolean) : [];
  if (cls.length) s += '.' + cls.slice(0, 3).join('.') + (cls.length > 3 ? '…' : '');
  return s + '>';
}

function isVNode(v: any): boolean {
  return safe(() => v.__v_isVNode === true, false);
}

function isComponentInstance(v: any): boolean {
  return safe(() => typeof v.uid === 'number' && !!v.vnode && !!v.type && 'subTree' in v, false);
}

function isPublicInstance(v: any): any {
  return safe(() => {
    const i = v.$;
    return i && isComponentInstance(i) ? i : null;
  }, null);
}

function componentName(i: any): string {
  return safe(() => i.type?.name || i.type?.__name || `Anonymous#${i.uid}`, 'Anonymous');
}

function rawOf(v: any): any {
  return safe(() => v.__v_raw || v, v);
}

interface Ctx {
  o: SerializeOptions;
  nodes: number;
  stack: Map<unknown, string>;
}

/** Serialise an arbitrary runtime value to a JSON-safe structure. Never throws. */
export function serialize(value: unknown, options: SerializeOptions = COMPONENT_LIMITS): SerializedValue {
  const ctx: Ctx = { o: options, nodes: 0, stack: new Map() };
  try {
    return ser(value, ctx, 0, '$', !!options.revealRoot);
  } catch (e) {
    return { t: 'unserializable', reason: errMsg(e) };
  }
}

/** Serialise `value` as the property `key` of its container, applying key-based redaction. */
export function serializeNamed(key: string, value: unknown, options: SerializeOptions = COMPONENT_LIMITS): SerializedValue {
  if (options.redact && !options.revealRoot) {
    const reason = sensitiveReason(key);
    if (reason) return { t: 'redacted', reason };
  }
  return serialize(value, options);
}

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function ser(v: any, ctx: Ctx, depth: number, path: string, reveal = false): SerializedValue {
  const o = ctx.o;
  if (++ctx.nodes > o.maxNodes) return { t: 'unserializable', reason: 'serialization budget exceeded' };

  switch (typeof v) {
    case 'undefined':
      return { t: 'undefined' };
    case 'boolean':
      return { t: 'boolean', v };
    case 'number':
      return { t: 'number', v: Number.isFinite(v) ? (Object.is(v, -0) ? '-0' : v) : String(v) };
    case 'bigint':
      return { t: 'bigint', v: v.toString() };
    case 'symbol':
      return { t: 'symbol', v: v.description ?? '' };
    case 'function':
      return {
        t: 'function',
        name: safe(() => v.name || 'anonymous', 'anonymous'),
        arity: safe(() => v.length, 0),
      };
    case 'string': {
      if (o.redact && !reveal && (JWT_LIKE.test(v) || /^Bearer\s+\S+/i.test(v))) {
        return { t: 'redacted', reason: 'value looks like a token' };
      }
      return v.length > o.maxString
        ? { t: 'string', v: v.slice(0, o.maxString), truncated: v.length - o.maxString }
        : { t: 'string', v };
    }
  }
  if (v === null) return { t: 'null' };

  // objects from here on
  const r = getReactiveKind(v);
  const tag = <T extends SerializedValue>(x: T): T => (r ? ({ ...x, r } as T) : x);

  if (isRefLike(v)) {
    const kind = refKind(v);
    const inner = safe<{ ok: boolean; v?: unknown; e?: unknown }>(
      () => ({ ok: true, v: v.value }),
      { ok: false },
    );
    return tag({
      t: 'ref',
      kind,
      value: inner.ok ? ser(inner.v, ctx, depth + 1, path, reveal) : { t: 'unserializable', reason: 'reading .value threw' },
    });
  }
  if (isDomNode(v)) return { t: 'dom', desc: describeNode(v) };
  if (isVNode(v)) return { t: 'vnode', desc: safe(() => describeVNodeType(v.type), 'VNode') };
  if (isComponentInstance(v)) return { t: 'component', name: componentName(v) };
  const pub = isPublicInstance(v);
  if (pub) return { t: 'component', name: componentName(pub) };

  if (safe(() => v === v.window, false)) return { t: 'unserializable', reason: 'Window' };
  if (v instanceof Date) return { t: 'date', v: safe(() => v.toISOString(), 'Invalid Date') };
  if (v instanceof RegExp) return { t: 'regexp', v: String(v) };
  if (v instanceof Error) return { t: 'error', name: v.name, message: v.message };
  if (v instanceof Promise) return { t: 'object', ctor: 'Promise', size: 0, entries: null };
  if (v instanceof WeakMap || v instanceof WeakSet) {
    return { t: 'object', ctor: v.constructor.name, size: 0, entries: null };
  }
  if (safe(() => ArrayBuffer.isView(v) || v instanceof ArrayBuffer, false)) {
    return {
      t: 'object',
      ctor: safe(() => v.constructor.name, 'Buffer'),
      size: safe(() => v.byteLength, 0),
      entries: null,
    };
  }

  const id = rawOf(v);
  const seenAt = ctx.stack.get(id);
  if (seenAt !== undefined) return { t: 'circular', path: seenAt };

  ctx.stack.set(id, path);
  try {
    if (Array.isArray(v)) {
      const length = v.length;
      if (depth >= o.maxDepth) return tag({ t: 'array', length, items: null });
      const items: SerializedValue[] = [];
      for (let i = 0; i < Math.min(length, o.maxItems); i++) {
        items.push(ser(safe(() => v[i], undefined), ctx, depth + 1, `${path}[${i}]`));
      }
      return tag({ t: 'array', length, items });
    }

    if (v instanceof Map) {
      const size = v.size;
      if (depth >= o.maxDepth) return tag({ t: 'map', size, entries: null });
      const entries: Array<[SerializedValue, SerializedValue]> = [];
      let i = 0;
      for (const [k, val] of v) {
        if (i++ >= o.maxItems) break;
        const kSer = ser(k, ctx, depth + 1, `${path}<key>`);
        const redacted = o.redact && typeof k === 'string' && sensitiveReason(k);
        entries.push([kSer, redacted ? { t: 'redacted', reason: 'key looks sensitive' } : ser(val, ctx, depth + 1, `${path}.get(${String(k)})`)]);
      }
      return tag({ t: 'map', size, entries });
    }

    if (v instanceof Set) {
      const size = v.size;
      if (depth >= o.maxDepth) return tag({ t: 'set', size, items: null });
      const items: SerializedValue[] = [];
      let i = 0;
      for (const val of v) {
        if (i >= o.maxItems) break;
        items.push(ser(val, ctx, depth + 1, `${path}[${i++}]`));
      }
      return tag({ t: 'set', size, items });
    }

    const keys = safe(() => Object.keys(v), [] as string[]);
    const ctor = safe(() => {
      const c = Object.getPrototypeOf(v)?.constructor?.name;
      return c && c !== 'Object' ? (c as string) : undefined;
    }, undefined);
    if (depth >= o.maxDepth) return tag({ t: 'object', ctor, size: keys.length, entries: null });
    const entries: Array<[string, SerializedValue]> = [];
    for (const k of keys.slice(0, o.maxKeys)) {
      if (o.redact) {
        const reason = sensitiveReason(k);
        if (reason) {
          entries.push([k, { t: 'redacted', reason }]);
          continue;
        }
      }
      let val: unknown;
      let ok = true;
      try {
        val = v[k];
      } catch {
        ok = false;
      }
      entries.push([k, ok ? ser(val, ctx, depth + 1, `${path}.${k}`) : { t: 'unserializable', reason: 'getter threw' }]);
    }
    return tag({ t: 'object', ctor, size: keys.length, entries });
  } finally {
    ctx.stack.delete(id);
  }
}

function describeVNodeType(type: any): string {
  if (typeof type === 'string') return type;
  if (typeof type === 'symbol') return type.description ?? 'symbol';
  return type?.name || type?.__name || 'Component';
}

/** Navigate into `root` following `path`, unwrapping refs on the way. */
export function resolvePath(root: unknown, path: string[]): { ok: true; value: unknown } | { ok: false; reason: string } {
  let cur: any = root;
  for (const seg of path) {
    if (isRefLike(cur)) cur = safe(() => cur.value, undefined);
    if (cur === null || cur === undefined) return { ok: false, reason: `"${seg}" is not reachable` };
    try {
      if (Array.isArray(cur)) cur = cur[Number(seg)];
      else if (cur instanceof Map) {
        let found: unknown;
        let hit = false;
        for (const [k, val] of cur) if (String(k) === seg) { found = val; hit = true; break; }
        if (!hit) return { ok: false, reason: `map key "${seg}" not found` };
        cur = found;
      } else if (cur instanceof Set) cur = [...cur][Number(seg)];
      else if (typeof cur === 'object') cur = cur[seg];
      else return { ok: false, reason: `cannot read "${seg}" of a primitive` };
    } catch (e) {
      return { ok: false, reason: errMsg(e) };
    }
  }
  return { ok: true, value: cur };
}
