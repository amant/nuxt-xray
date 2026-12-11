import type { Confidence } from '../../shared/measure';

/**
 * Property-name signatures. Production builds minify class and variable names but never object property names,
 * so Vue 3 internals are recognised by the set of own properties of a plain object.
 *
 * Verified against Vue 3.5.44 (`createComponentInstance`, `ReactiveEffect`) and Chrome 156 snapshots.
 * V8 omits Smi-valued properties unless the snapshot is taken with `captureNumericValue` (then they appear as edges to
 * `smi number` nodes), so no signature depends on a Smi-valued property (`uid`, `suspenseId`, `flags`) being present.
 */

/** Mandatory core of a component internal instance; all six must be present. */
export const INSTANCE_CORE = ['vnode', 'type', 'appContext', 'isMounted', 'isUnmounted', 'subTree'] as const;

/** Secondary properties (26, fits one 32-bit mask together with the core); a minimum number must also match. */
export const INSTANCE_SECONDARY = [
  'uid',
  'parent',
  'root',
  'next',
  'effect',
  'update',
  'scope',
  'render',
  'proxy',
  'exposed',
  'provides',
  'ctx',
  'data',
  'props',
  'attrs',
  'slots',
  'refs',
  'setupState',
  'setupContext',
  'propsOptions',
  'emitsOptions',
  'isDeactivated',
  'asyncDep',
  'suspense',
  'emit',
  'accessCache',
] as const;

export const SECONDARY_HIGH = 14;
export const SECONDARY_MEDIUM = 8;
export const SECONDARY_MIN = 5;

/**
 * Reactive effect (Vue 3.5 `ReactiveEffect`/`ComputedRefImpl`: fn, deps, depsTail, flags, scheduler, …; Vue ≤ 3.4:
 * fn, trigger, scheduler, active, deps, _dirtyLevel, _trackId, …). `fn` and `deps` are mandatory plus two of the rest.
 */
export const EFFECT_REQUIRED = ['fn', 'deps'] as const;
export const EFFECT_OTHER = ['depsTail', 'flags', 'scheduler', 'active', 'trigger', '_dirtyLevel', '_trackId', 'allowRecurse'] as const;
export const EFFECT_MIN_OTHER = 2;

/** Component definition properties used to name an instance. */
export const NAME_PROPS = ['name', '__name', 'displayName', '__file'] as const;

const INSTANCE_NAMES: string[] = [...INSTANCE_CORE, ...INSTANCE_SECONDARY];
const CORE_MASK = (1 << INSTANCE_CORE.length) - 1;

export const CODE_TYPE = INSTANCE_NAMES.indexOf('type') + 1;
export const CODE_MOUNTED = INSTANCE_NAMES.indexOf('isMounted') + 1;
export const CODE_UNMOUNTED = INSTANCE_NAMES.indexOf('isUnmounted') + 1;
export const CODE_DEACTIVATED = INSTANCE_NAMES.indexOf('isDeactivated') + 1;

/** Per-string-index lookup: byte 0 = instance code (bit + 1), byte 1 = effect code, byte 2 = name-prop code. */
export function buildSignatureTable(strings: string[]): Uint32Array {
  const lookup = new Map<string, number>();
  const add = (name: string, shift: number, code: number): void => {
    lookup.set(name, (lookup.get(name) ?? 0) | (code << shift));
  };
  INSTANCE_NAMES.forEach((name, i) => add(name, 0, i + 1));
  [...EFFECT_REQUIRED, ...EFFECT_OTHER].forEach((name, i) => add(name, 8, i + 1));
  NAME_PROPS.forEach((name, i) => add(name, 16, i + 1));
  const table = new Uint32Array(strings.length);
  for (let i = 0; i < strings.length; i++) {
    const s = strings[i];
    if (s.length > 16) continue;
    const code = lookup.get(s);
    if (code !== undefined) table[i] = code;
  }
  return table;
}

export function popcount(x: number): number {
  let v = x >>> 0;
  v -= (v >>> 1) & 0x55555555;
  v = (v & 0x33333333) + ((v >>> 2) & 0x33333333);
  return (((v + (v >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

/** `null` when the property mask does not describe a Vue 3 component instance. */
export function classifyInstance(mask: number): Confidence | null {
  if ((mask & CORE_MASK) !== CORE_MASK) return null;
  const secondary = popcount(mask >>> INSTANCE_CORE.length);
  if (secondary >= SECONDARY_HIGH) return 'high';
  if (secondary >= SECONDARY_MEDIUM) return 'medium';
  if (secondary >= SECONDARY_MIN) return 'low';
  return null;
}

export function isEffectMask(mask: number): boolean {
  return (mask & 0b11) === 0b11 && popcount(mask >>> EFFECT_REQUIRED.length) >= EFFECT_MIN_OTHER;
}
