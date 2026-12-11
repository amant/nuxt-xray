import type { EditResult, EditStatus } from '../../shared/protocol';
import { COMPONENT_LIMITS, serializeNamed } from '../serialization/serialize';
import { snapshotHtml } from './component';

export interface Override {
  key: string;
  original: unknown;
  edited: unknown;
  status: EditStatus;
  verified: boolean;
  preHtml: string;
}

/** Local, in-memory record of edited props. Never persisted across navigation or reloads. */
export class OverrideStore {
  private map = new WeakMap<object, Map<string, Override>>();
  private touched = new Set<WeakRef<object>>();

  forInstance(instance: object): Map<string, Override> | undefined {
    return this.map.get(instance);
  }

  get(instance: object, key: string): Override | undefined {
    return this.map.get(instance)?.get(key);
  }

  set(instance: object, o: Override): void {
    let m = this.map.get(instance);
    if (!m) {
      this.map.set(instance, (m = new Map()));
      this.touched.add(new WeakRef(instance));
    }
    m.set(o.key, o);
  }

  /** Live instances that currently have at least one override. */
  instances(): object[] {
    const out: object[] = [];
    for (const ref of this.touched) {
      const inst = ref.deref();
      if (!inst) this.touched.delete(ref);
      else if (this.map.get(inst)?.size) out.push(inst);
    }
    return out;
  }

  delete(instance: object, key: string): void {
    const m = this.map.get(instance);
    m?.delete(key);
  }
}

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_JSON_DEPTH = 20;

/** Only plain JSON data is accepted from the editor. */
export function validateJsonValue(value: unknown, depth = 0): string | null {
  if (depth > MAX_JSON_DEPTH) return 'value is nested too deeply';
  if (value === null) return null;
  switch (typeof value) {
    case 'string':
    case 'boolean':
      return null;
    case 'number':
      return Number.isFinite(value) ? null : 'numbers must be finite';
    case 'object':
      break;
    default:
      return `values of type ${typeof value} cannot be set`;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const err = validateJsonValue(item, depth + 1);
      if (err) return err;
    }
    return null;
  }
  for (const k of Object.keys(value as object)) {
    if (FORBIDDEN_KEYS.has(k)) return `key "${k}" is not allowed`;
    const err = validateJsonValue((value as any)[k], depth + 1);
    if (err) return err;
  }
  return null;
}

function matchesType(value: unknown, type: string): boolean {
  switch (type) {
    case 'String':
      return typeof value === 'string';
    case 'Number':
      return typeof value === 'number';
    case 'Boolean':
      return typeof value === 'boolean';
    case 'Array':
      return Array.isArray(value);
    case 'Object':
      return typeof value === 'object' && value !== null && !Array.isArray(value);
    case 'Function':
    case 'Symbol':
    case 'BigInt':
    case 'Date':
      return false;
    default:
      // custom constructors / validators: accept structured data, the component decides what to do with it
      return typeof value === 'object' && value !== null;
  }
}

export function checkAgainstDeclaredTypes(value: unknown, types: string[] | null): string | null {
  if (!types || value === null) return null;
  if (types.some((t) => matchesType(value, t))) return null;
  return `expected ${types.join(' | ')}`;
}

export function deepEqual(a: unknown, b: unknown, depth = 0): boolean {
  if (Object.is(a, b)) return true;
  if (depth > MAX_JSON_DEPTH || typeof a !== 'object' || typeof b !== 'object' || !a || !b) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  return ka.every((k) => deepEqual((a as any)[k], (b as any)[k], depth + 1));
}

function propsHas(props: any, key: string): boolean {
  try {
    return !!props && Object.prototype.hasOwnProperty.call(props, key);
  } catch {
    return false;
  }
}

function result(
  key: string,
  status: EditStatus,
  message: string,
  original: unknown,
  edited: unknown,
  readback: unknown,
  verified = false,
  has = { original: true, edited: true, readback: true },
): EditResult {
  const s = (v: unknown) => serializeNamed(key, v, COMPONENT_LIMITS);
  return {
    status,
    verified,
    key,
    original: has.original ? s(original) : null,
    edited: has.edited ? s(edited) : null,
    readback: has.readback ? s(readback) : null,
    message,
  };
}

const NONE = { original: false, edited: false, readback: false };

export function setProp(
  store: OverrideStore,
  instance: any,
  key: string,
  value: unknown,
  declared: { declared: boolean; types: string[] | null },
): EditResult {
  if (typeof key !== 'string' || !key || FORBIDDEN_KEYS.has(key)) {
    return result(String(key), 'rejected', 'Invalid property name.', null, null, null, true, NONE);
  }
  const props = instance.props;
  if (!propsHas(props, key)) {
    return result(key, 'rejected', `"${key}" is not an existing prop of this component.`, null, null, null, true, NONE);
  }
  const invalid = validateJsonValue(value) ?? checkAgainstDeclaredTypes(value, declared.types);
  if (invalid) return result(key, 'rejected', `Rejected: ${invalid}.`, null, value, null, true, { original: false, edited: false, readback: false });

  const existing = store.get(instance, key);
  const original = existing ? existing.original : props[key];
  const preHtml = existing ? existing.preHtml : snapshotHtml(instance);

  try {
    const ok = Reflect.set(props, key, value);
    if (!ok) throw new Error('props object refused the assignment (read-only)');
  } catch (e) {
    return result(key, 'rejected', `Rejected by Vue runtime: ${(e as Error).message}`, original, value, props[key], true);
  }

  const readback = props[key];
  const retained = deepEqual(readback, value);
  const status: EditStatus = retained ? 'applied_retained' : 'applied_overwritten';
  store.set(instance, { key, original, edited: value, status, verified: !retained, preHtml });
  return result(
    key,
    status,
    retained
      ? 'Applied. Waiting for the next render to verify the change was retained.'
      : 'Applied, but the value was immediately overwritten by the parent.',
    original,
    value,
    readback,
    !retained,
  );
}

/** Called after Vue has had a chance to re-render: decides whether the edit survived and had a visible effect. */
export function verifyProp(store: OverrideStore, instance: any, key: string): EditResult | null {
  const o = store.get(instance, key);
  if (!o) return null;
  const readback = instance.props?.[key];
  let status: EditStatus;
  let message: string;
  if (!deepEqual(readback, o.edited)) {
    status = 'applied_overwritten';
    message = 'The parent re-rendered and overwrote the edited value. The override was not retained.';
  } else if (snapshotHtml(instance) !== o.preHtml) {
    status = 'applied_retained';
    message = 'Applied and retained; the rendered output changed.';
  } else {
    status = 'accepted_no_dom_change';
    message = 'Value retained, but it produced no visible DOM change in this component.';
  }
  o.status = status;
  o.verified = true;
  return result(key, status, message, o.original, o.edited, readback, true);
}

export function resetProps(store: OverrideStore, instance: any, key?: string): EditResult[] {
  const map = store.forInstance(instance);
  const keys = key !== undefined ? [key] : map ? [...map.keys()] : [];
  const out: EditResult[] = [];
  for (const k of keys) {
    const o = store.get(instance, k);
    if (!o) continue;
    try {
      const ok = Reflect.set(instance.props, k, o.original);
      if (!ok) throw new Error('props object refused the assignment (read-only)');
    } catch (e) {
      out.push(result(k, 'rejected', `Could not restore: ${(e as Error).message}`, o.original, o.edited, instance.props[k], true));
      continue;
    }
    store.delete(instance, k);
    out.push(result(k, 'restored', 'Restored the previous value.', o.original, o.edited, instance.props[k], true));
  }
  return out;
}
