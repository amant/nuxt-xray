import { describe, expect, it } from 'vitest';
import { correlate } from '../../../src/panel/gtm/correlate';
import type { PanelEvent } from '../../../src/panel/gtm/model';
import { parseEntry, type GtmHarEntry } from '../../../src/panel/gtm/requests';

const entry = (url: string, extra: Partial<GtmHarEntry['request']> = {}, status = 200, at = 1_700_000_000_000): GtmHarEntry => ({
  startedDateTime: new Date(at).toISOString(),
  time: 12,
  request: { method: 'GET', url, ...extra },
  response: { status },
});
let n = 0;
const parse = (e: GtmHarEntry) => parseEntry(e, () => ++n);

describe('request parsing', () => {
  it('decodes a GA4 collect hit', () => {
    const [r] = parse(entry('https://www.google-analytics.com/g/collect?v=2&tid=G-ABC123&en=add_to_cart&cid=1.2&ep.coupon=X&epn.value=9.5'));
    expect(r).toMatchObject({ vendor: 'ga4', name: 'add_to_cart', trackingId: 'G-ABC123', type: 'event', status: 200, failed: false });
    expect(r!.params).toContainEqual(['ep.coupon', 'X']);
    expect(r!.url).toBe('https://www.google-analytics.com/g/collect');
  });

  it('splits a batched GA4 POST into one request per hit', () => {
    const hits = parse(
      entry('https://region1.google-analytics.com/g/collect?v=2&tid=G-ABC123&en=page_view', {
        method: 'POST',
        postData: { text: 'en=scroll&epn.percent_scrolled=90\nen=click&ep.link_url=%2Fa' },
      }),
    );
    expect(hits.map((h) => h.name)).toEqual(['scroll', 'click']);
    expect(hits.map((h) => h.batchIndex)).toEqual([0, 1]);
    expect(hits.every((h) => h.trackingId === 'G-ABC123')).toBe(true);
  });

  it('recognises server-side GTM on a first-party host by path and parameters', () => {
    const [r] = parse(entry('https://metrics.shop.example/g/collect?v=2&tid=G-SS1&en=purchase'));
    expect(r).toMatchObject({ vendor: 'ga4', name: 'purchase', host: 'metrics.shop.example' });
  });

  it('decodes Universal Analytics, Meta, Google Ads and Floodlight hits', () => {
    expect(parse(entry('https://www.google-analytics.com/collect?v=1&t=event&tid=UA-1-1&ea=click'))[0]).toMatchObject({ vendor: 'ua', trackingId: 'UA-1-1' });
    expect(parse(entry('https://www.facebook.com/tr/?id=123&ev=Purchase&dl=https%3A%2F%2Fx'))[0]).toMatchObject({ vendor: 'meta', name: 'Purchase', trackingId: '123' });
    expect(parse(entry('https://googleads.g.doubleclick.net/pagead/viewthroughconversion/123/?label=x'))[0]?.vendor).toBe('googleads');
    expect(parse(entry('https://12345.fls.doubleclick.net/activityi;src=1;type=t;cat=c'))[0]?.vendor).toBe('floodlight');
  });

  it('reports GTM container loads as loads and ignores other requests', () => {
    expect(parse(entry('https://www.googletagmanager.com/gtm.js?id=GTM-ABC&l=dataLayer'))[0]).toMatchObject({ vendor: 'gtm', type: 'load', trackingId: 'GTM-ABC' });
    expect(parse(entry('https://example.com/app.js'))).toEqual([]);
    expect(parse(entry('chrome-extension://abc/x.js'))).toEqual([]);
  });

  it('flags blocked or failed requests', () => {
    const [r] = parse(entry('https://www.google-analytics.com/g/collect?v=2&tid=G-X&en=a', {}, 0));
    expect(r?.failed).toBe(true);
  });

  it('masks credential-like values', () => {
    const [r] = parse(entry('https://www.google-analytics.com/g/collect?v=2&tid=G-X&en=a&ep.t=eyJhbGciOi.eyJzdWIiOiIx.sig'));
    expect(r!.params.find(([k]) => k === 'ep.t')?.[1]).toBe('REDACTED');
  });
});

const ev = (seq: number, t: number | null, name: string, over: Partial<PanelEvent> = {}): PanelEvent => ({
  seq, t, origin: t === null ? 'history' : 'live', layer: 'dataLayer', kind: 'event', name, internal: false,
  payload: { t: 'null' }, site: null, element: null, uid: `0:${seq}`, epoch: 0, ...over,
});

describe('request ↔ event correlation', () => {
  const [pv] = parse(entry('https://www.google-analytics.com/g/collect?v=2&tid=G-X&en=purchase', {}, 200, 10_050));
  const [other] = parse(entry('https://www.google-analytics.com/g/collect?v=2&tid=G-X&en=scroll', {}, 200, 10_100));

  it('prefers a name match over a closer event', () => {
    const links = correlate([ev(1, 10_000, 'purchase'), ev(2, 10_040, 'unrelated')], [pv!]);
    expect(links.get(pv!.id)).toEqual({ uid: '0:1', confidence: 'name-match' });
  });

  it('falls back to the nearest earlier event and labels it as inferred', () => {
    const links = correlate([ev(1, 9_000, 'old'), ev(2, 10_000, 'view_item')], [other!]);
    expect(links.get(other!.id)).toEqual({ uid: '0:2', confidence: 'time-proximity' });
  });

  it('never links history items, internal events or distant events', () => {
    expect(correlate([ev(1, null, 'purchase'), ev(2, 10_000, 'gtm.click', { internal: true })], [pv!]).size).toBe(0);
    expect(correlate([ev(1, 1_000, 'purchase')], [pv!]).size).toBe(0);
  });
});
