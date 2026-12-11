/**
 * Minimal, defensive reader for the `devalue` format that Nuxt uses for `#__NUXT_DATA__`.
 * Unknown types are preserved as `{ $type, value }` instead of throwing, and `__proto__` is never assigned.
 */

const UNDEFINED = -1;
const NAN = -2;
const POSITIVE_INFINITY = -3;
const NEGATIVE_INFINITY = -4;
const NEGATIVE_ZERO = -5;
const HOLE = -6;

function setOwn(target: object, key: string, value: unknown): void {
  Object.defineProperty(target, key, { value, enumerable: true, configurable: true, writable: true });
}

export function unflatten(parsed: unknown): unknown {
  if (typeof parsed === 'number') return special(parsed);
  if (!Array.isArray(parsed) || parsed.length === 0) throw new Error('Invalid input');
  const values: any[] = parsed;
  const hydrated = new Map<number, unknown>();

  function special(n: number): unknown {
    switch (n) {
      case UNDEFINED:
        return undefined;
      case NAN:
        return NaN;
      case POSITIVE_INFINITY:
        return Infinity;
      case NEGATIVE_INFINITY:
        return -Infinity;
      case NEGATIVE_ZERO:
        return -0;
      default:
        throw new Error('Invalid input');
    }
  }

  function hydrate(index: number): unknown {
    if (index < 0) {
      if (index === HOLE) return undefined;
      return special(index);
    }
    if (hydrated.has(index)) return hydrated.get(index);
    const value = values[index];

    if (!value || typeof value !== 'object') {
      hydrated.set(index, value);
      return value;
    }

    if (Array.isArray(value)) {
      if (typeof value[0] === 'string') {
        const type = value[0];
        switch (type) {
          case 'Date':
            hydrated.set(index, new Date(value[1]));
            break;
          case 'Set': {
            const set = new Set<unknown>();
            hydrated.set(index, set);
            for (let i = 1; i < value.length; i++) set.add(hydrate(value[i]));
            break;
          }
          case 'Map': {
            const map = new Map<unknown, unknown>();
            hydrated.set(index, map);
            for (let i = 1; i < value.length; i += 2) map.set(hydrate(value[i]), hydrate(value[i + 1]));
            break;
          }
          case 'RegExp':
            try {
              hydrated.set(index, new RegExp(value[1], value[2]));
            } catch {
              hydrated.set(index, String(value[1]));
            }
            break;
          case 'Object':
            hydrated.set(index, hydrate(value[1]));
            break;
          case 'BigInt':
            hydrated.set(index, BigInt(value[1]));
            break;
          case 'null': {
            const obj = Object.create(null);
            hydrated.set(index, obj);
            for (let i = 1; i < value.length; i += 2) setOwn(obj, value[i], hydrate(value[i + 1]));
            break;
          }
          // Nuxt revivers: refs/reactive wrappers collapse to their plain value
          case 'Ref':
          case 'Reactive':
          case 'ShallowRef':
          case 'ShallowReactive':
            hydrated.set(index, hydrate(value[1]));
            break;
          case 'EmptyRef':
          case 'EmptyShallowRef': {
            let v: unknown;
            try {
              const raw = hydrate(value[1]);
              v = typeof raw === 'string' ? JSON.parse(raw) : raw;
            } catch {
              v = undefined;
            }
            hydrated.set(index, v);
            break;
          }
          case 'NuxtError':
            hydrated.set(index, hydrate(value[1]));
            break;
          default:
            hydrated.set(index, { $type: type, value: value.length > 1 ? hydrate(value[1]) : undefined });
        }
        return hydrated.get(index);
      }

      const arr: unknown[] = new Array(value.length);
      hydrated.set(index, arr);
      for (let i = 0; i < value.length; i++) {
        const n = value[i];
        if (n === HOLE) continue;
        arr[i] = hydrate(n);
      }
      return arr;
    }

    const obj: Record<string, unknown> = {};
    hydrated.set(index, obj);
    for (const key of Object.keys(value)) setOwn(obj, key, hydrate(value[key]));
    return obj;
  }

  return hydrate(0);
}
