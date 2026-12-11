import { reactive, readonly, ref, shallowRef, computed } from 'vue';
import { describe, expect, it } from 'vitest';
import { COMPONENT_LIMITS, resolvePath, serialize } from '../../src/runtime/serialization/serialize';
import { unflatten } from '../../src/runtime/nuxt/devalue';

describe('serialize', () => {
  it('handles primitives and special numbers', () => {
    expect(serialize(null)).toEqual({ t: 'null' });
    expect(serialize(undefined)).toEqual({ t: 'undefined' });
    expect(serialize(NaN)).toEqual({ t: 'number', v: 'NaN' });
    expect(serialize(10n)).toEqual({ t: 'bigint', v: '10' });
    expect(serialize(Symbol('s'))).toEqual({ t: 'symbol', v: 's' });
    expect(serialize(function foo(a: number, b: number) { return a + b; })).toEqual({ t: 'function', name: 'foo', arity: 2 });
  });

  it('detects circular references', () => {
    const a: any = { name: 'a' };
    a.self = a;
    const s: any = serialize(a);
    expect(s.entries.find((e: any) => e[0] === 'self')[1]).toEqual({ t: 'circular', path: '$' });
  });

  it('distinguishes reactive data and refs', () => {
    const s: any = serialize({ r: reactive({ a: 1 }), ro: readonly({ a: 1 }), plain: { a: 1 }, ref: ref(1), sh: shallowRef(2), c: computed(() => 3) });
    const get = (k: string) => s.entries.find((e: any) => e[0] === k)[1];
    expect(get('r').r).toBe('reactive');
    expect(get('ro').r).toBe('readonly');
    expect(get('plain').r).toBeUndefined();
    expect(get('ref')).toMatchObject({ t: 'ref', kind: 'ref', value: { t: 'number', v: 1 } });
    expect(get('sh').kind).toBe('shallowRef');
    expect(get('c').kind).toBe('computed');
  });

  it('describes DOM nodes and never throws on hostile getters or proxies', () => {
    const el = document.createElement('div');
    el.id = 'x';
    el.className = 'a b';
    expect(serialize(el)).toEqual({ t: 'dom', desc: '<div#x.a.b>' });
    const hostile = { get boom() { throw new Error('no'); } };
    expect(JSON.stringify(serialize(hostile))).toContain('getter threw');
    const proxy = new Proxy({}, { ownKeys() { throw new Error('trap'); } });
    expect(() => serialize(proxy)).not.toThrow();
  });

  it('enforces depth, item and string limits', () => {
    const deep = { a: { b: { c: { d: { e: { f: 1 } } } } } };
    expect(JSON.stringify(serialize(deep, { ...COMPONENT_LIMITS, maxDepth: 2 }))).toContain('"entries":null');
    const arr: any = serialize(Array.from({ length: 500 }, (_, i) => i));
    expect(arr.length).toBe(500);
    expect(arr.items).toHaveLength(COMPONENT_LIMITS.maxItems);
    const str: any = serialize('x'.repeat(5000));
    expect(str.truncated).toBe(3000);
  });

  it('redacts sensitive keys and token-like values', () => {
    const s = JSON.stringify(serialize({ password: 'p', nested: { apiKey: 'k', fine: 'v' }, jwt: 'eyJhbGciOi.eyJzdWIiOiIx.sig123', authorName: 'Ann' }));
    expect(s).not.toContain('"p"');
    expect(s).not.toContain('"k"');
    expect(s).not.toContain('eyJ');
    expect(s).toContain('"Ann"');
    expect(JSON.stringify(serialize({ password: 'p' }, { ...COMPONENT_LIMITS, redact: false }))).toContain('"p"');
  });

  it('resolves paths through refs, arrays and maps', () => {
    const root = { a: ref({ list: [{ x: 1 }, { x: 2 }] }), m: new Map([['k', { y: 1 }]]) };
    expect(resolvePath(root, ['a', 'list', '1', 'x'])).toEqual({ ok: true, value: 2 });
    expect(resolvePath(root, ['m', 'k', 'y'])).toEqual({ ok: true, value: 1 });
    expect(resolvePath(root, ['a', 'nope', 'z']).ok).toBe(false);
  });
});

describe('devalue unflatten', () => {
  it('revives special values and shared references', () => {
    const shared = { n: 1 };
    void shared;
    const v: any = unflatten([{ a: 1, b: 1, c: 2, d: -2, e: 3 }, { n: 4 }, ['Set', 4, 5], ['Map', 4, 5], 7, 'two']);
    expect(v.a).toBe(v.b);
    expect(v.c).toBeInstanceOf(Set);
    expect(v.d).toBeNaN();
    expect(v.e).toBeInstanceOf(Map);
  });

  it('never assigns __proto__ and preserves unknown types', () => {
    const v: any = unflatten(JSON.parse('[{"__proto__":1,"x":2},{"y":1},["Weird",3],"s"]'));
    expect(Object.getPrototypeOf(v)).toBe(Object.prototype);
    expect(Object.keys(v)).toContain('__proto__');
    expect(({} as any).y).toBeUndefined();
    expect(unflatten([['Weird', 1], 'v'])).toEqual({ $type: 'Weird', value: 'v' });
  });
});
