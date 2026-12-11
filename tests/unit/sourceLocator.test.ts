import { describe, expect, it } from 'vitest';
import { locateSource, primaryMatch, type ResourceLike } from '../../src/panel/sourceLocator';
import type { SourceHints } from '../../src/shared/protocol';

const res = (url: string, content: string): ResourceLike => ({ url, getContent: (cb) => cb(content) });

const SETUP = 'setup(e,{expose:t}){const n=ref(0);return t({n}),()=>h("section",{class:_.heroCarousel,role:"region"},e.title)}';
const bundle = `/* chunk */\nconst a=1;\nexport default {__name:"MieleHeroCarousel",${SETUP},__scopeId:"data-v-1593d5c4"};\nconst s={heroCarousel:"_miele-hero-carousel_10nd8_1"};`;

const hints: SourceHints = {
  name: 'MieleHeroCarousel',
  file: null,
  scopeId: 'data-v-1593d5c4',
  cssModules: [['$style', 'heroCarousel', '_miele-hero-carousel_10nd8_1']],
  classTokens: ['_miele-hero-carousel_10nd8_1'],
  scopeAttrs: ['data-v-1593d5c4'],
  functions: [{ label: 'setup()', text: SETUP, complete: true }],
  dom: [],
};

describe('locateSource', () => {
  it('finds the bundle by function text first, with a 1-based line and column', async () => {
    const matches = await locateSource(
      [
        res('https://x.test/_nuxt/other.js', 'console.log("unrelated")'),
        res('https://x.test/_nuxt/PUGsYF2L.js', bundle),
        res('https://x.test/_nuxt/entry.css', '._miele-hero-carousel_10nd8_1{display:block}[data-v-1593d5c4]{color:red}'),
        res('https://x.test/logo.png', bundle),
      ],
      hints,
    );
    const top = primaryMatch(matches)!;
    expect(top).toMatchObject({ url: 'https://x.test/_nuxt/PUGsYF2L.js', kind: 'function', line: 3 });
    expect(top.column).toBe(bundle.split('\n')[2].indexOf('setup(') + 1);
    expect(matches.some((m) => m.url.endsWith('entry.css') && m.isStyle)).toBe(true);
    expect(matches.every((m) => !m.url.endsWith('.png'))).toBe(true);
    expect(matches.every((m) => !m.url.endsWith('other.js'))).toBe(true);
  });

  it('falls back to scope id and CSS-module evidence when the function text is not found', async () => {
    const minifiedDifferently = bundle.replace(SETUP, 'setup(){return()=>null}');
    const matches = await locateSource([res('https://x.test/a.js', minifiedDifferently)], hints);
    expect(matches.map((m) => m.kind).sort()).toEqual(['classToken', 'cssModule', 'scopeId']);
    expect(primaryMatch(matches)!.url).toBe('https://x.test/a.js');
  });

  it('returns nothing when no fingerprint is present or a resource cannot be read', async () => {
    const broken: ResourceLike = { url: 'https://x.test/broken.js', getContent: () => { throw new Error('boom'); } };
    expect(await locateSource([broken, res('https://x.test/b.js', 'nope')], hints)).toEqual([]);
  });
});
