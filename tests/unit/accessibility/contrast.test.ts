import { describe, expect, it } from 'vitest';
import { contrast, formatRatio, parseColor, toHex } from '../../../src/panel/accessibility/contrast';

const c = (s: string) => parseColor(s)!;

describe('contrast calculator', () => {
  it('parses hex and rgb syntaxes and rejects garbage', () => {
    expect(c('#fff')).toEqual({ r: 255, g: 255, b: 255, a: 1 });
    expect(c('#00000080').a).toBeCloseTo(0.5, 2);
    expect(c('rgb(10, 20, 30)')).toEqual({ r: 10, g: 20, b: 30, a: 1 });
    expect(c('rgb(10 20 30 / 0.5)').a).toBe(0.5);
    expect(parseColor('red; background:url(x)')).toBeNull();
    expect(parseColor('#12')).toBeNull();
  });

  it('computes WCAG ratios and never rounds up to pass', () => {
    expect(contrast(c('#000'), c('#fff')).ratio).toBeCloseTo(21, 5);
    // #777 on white is 4.48:1 — must fail AA normal even though it rounds to 4.5.
    const r = contrast(c('#777777'), c('#ffffff'));
    expect(r.ratio).toBeGreaterThan(4.47);
    expect(r.aaNormal).toBe(false);
    expect(r.aaLarge).toBe(true);
    expect(r.nonText).toBe(true);
    expect(formatRatio(4.4999)).toBe('4.49:1');
    expect(contrast(c('#767676'), c('#fff')).aaNormal).toBe(true);
  });

  it('composites translucent colours and flags translucent backgrounds', () => {
    const r = contrast(c('rgba(0,0,0,0.5)'), c('#ffffff'));
    expect(toHex(r.foreground)).toBe('#808080');
    expect(r.backgroundAssumedOverWhite).toBe(false);
    expect(contrast(c('#000'), c('rgba(0,0,0,0.2)')).backgroundAssumedOverWhite).toBe(true);
  });
});
