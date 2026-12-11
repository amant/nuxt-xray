/**
 * Recognises tracking requests from DevTools HAR entries and decodes them into events.
 * Matching is by path/parameters first and host second, so first-party / server-side GTM endpoints that keep the
 * standard paths (`/g/collect`, `/gtm.js`, …) are still recognised. Only URL parameters and request bodies are read;
 * headers and cookies never are.
 */
import { isSensitiveName } from '../../shared/redact';

export type VendorId = 'ga4' | 'ua' | 'googleads' | 'floodlight' | 'gtm' | 'meta' | 'tiktok' | 'pinterest' | 'linkedin' | 'bing' | 'adobe';

export const VENDORS: Record<VendorId, string> = {
  ga4: 'Google Analytics 4',
  ua: 'Universal Analytics',
  googleads: 'Google Ads',
  floodlight: 'Floodlight',
  gtm: 'Google Tag Manager',
  meta: 'Meta Pixel',
  tiktok: 'TikTok Pixel',
  pinterest: 'Pinterest Tag',
  linkedin: 'LinkedIn Insight',
  bing: 'Microsoft Ads (UET)',
  adobe: 'Adobe Analytics',
};

export type GtmRequestType = 'event' | 'pageview' | 'conversion' | 'load' | 'other';

export interface GtmHarEntry {
  startedDateTime: string;
  time: number;
  request: { method: string; url: string; postData?: { mimeType?: string; text?: string } };
  response: { status: number; statusText?: string };
  _resourceType?: string;
}

export interface GtmRequest {
  id: number;
  /** Epoch ms the request started. */
  t: number;
  vendor: VendorId;
  type: GtmRequestType;
  name: string;
  trackingId: string | null;
  method: string;
  status: number;
  /** No response, or an error status (an ad blocker or consent tooling often shows up as status 0). */
  failed: boolean;
  /** Origin + path; the query is shown as decoded parameters. */
  url: string;
  host: string;
  durationMs: number;
  params: Array<[string, string]>;
  /** Position inside a batched request (GA4 / UA send several hits in one POST). */
  batchIndex: number | null;
}

interface Hit {
  name: string;
  type: GtmRequestType;
  trackingId: string | null;
  params: Array<[string, string]>;
}

const MAX_VALUE = 500;
const MAX_PARAMS = 200;
const JWT_LIKE = /^eyJ[\w-]{5,}\.[\w-]{5,}\.[\w-]*$/;

/** Parameter values that look like credentials are masked everywhere. */
export function maskValue(name: string, value: string): string {
  if (isSensitiveName(name) || JWT_LIKE.test(value) || /^Bearer\s+\S+/i.test(value)) return 'REDACTED';
  return value.length > MAX_VALUE ? `${value.slice(0, MAX_VALUE)}…` : value;
}

function entriesOf(p: URLSearchParams): Array<[string, string]> {
  return [...p.entries()].slice(0, MAX_PARAMS);
}

function mergeParams(own: Array<[string, string]>, shared: Array<[string, string]>): Array<[string, string]> {
  const names = new Set(own.map(([k]) => k));
  return [...own, ...shared.filter(([k]) => !names.has(k))].slice(0, MAX_PARAMS);
}

function bodyLines(body: string | undefined): string[] {
  return (body ?? '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
}

function flattenJson(v: unknown, prefix: string, out: Array<[string, string]>, depth = 0): void {
  if (out.length >= MAX_PARAMS) return;
  if (v !== null && typeof v === 'object' && depth < 3) {
    for (const [k, x] of Object.entries(v)) flattenJson(x, prefix ? `${prefix}.${k}` : k, out, depth + 1);
  } else out.push([prefix, v === null || v === undefined ? '' : String(v)]);
}

function parseJson(body: string | undefined): unknown {
  try {
    return body ? JSON.parse(body) : undefined;
  } catch {
    return undefined;
  }
}

const has = (u: URL, name: string) => u.searchParams.has(name);
const path = (u: URL) => u.pathname.toLowerCase();
const hostIs = (u: URL, ...suffixes: string[]) => suffixes.some((s) => u.hostname === s || u.hostname.endsWith(`.${s}`));

interface Loader {
  vendor: VendorId;
  test(u: URL): boolean;
}

const LOADERS: Loader[] = [
  { vendor: 'gtm', test: (u) => /\/(gtm\.js|gtag\/js|ns\.html)$/.test(path(u)) && has(u, 'id') },
  { vendor: 'ua', test: (u) => hostIs(u, 'google-analytics.com') && /\/(analytics|ga)\.js$/.test(path(u)) },
  { vendor: 'meta', test: (u) => /\/fbevents\.js$/.test(path(u)) },
  { vendor: 'tiktok', test: (u) => hostIs(u, 'tiktok.com') && /\/pixel\/events\.js$/.test(path(u)) },
  { vendor: 'pinterest', test: (u) => /\/ct\/core\.js$/.test(path(u)) },
  { vendor: 'linkedin', test: (u) => /insight\.min\.js$/.test(path(u)) },
  { vendor: 'bing', test: (u) => hostIs(u, 'bat.bing.com') && /\/bat\.js$/.test(path(u)) },
];

export function identifyVendor(u: URL): { vendor: VendorId; load: boolean } | null {
  for (const l of LOADERS) if (l.test(u)) return { vendor: l.vendor, load: true };
  const p = path(u);
  if (p.endsWith('/g/collect') || (p.endsWith('/collect') && u.searchParams.get('v') === '2' && /^G-/i.test(u.searchParams.get('tid') ?? ''))) return { vendor: 'ga4', load: false };
  if (hostIs(u, 'google-analytics.com') && /\/((r|j)\/)?collect$|\/batch$/.test(p)) return { vendor: 'ua', load: false };
  if (hostIs(u, 'fls.doubleclick.net') || /\/activityi[;/]/.test(p)) return { vendor: 'floodlight', load: false };
  if (p.startsWith('/pagead/') && hostIs(u, 'googleadservices.com', 'doubleclick.net', 'google.com')) return { vendor: 'googleads', load: false };
  if (p === '/ccm/collect' && hostIs(u, 'google.com')) return { vendor: 'googleads', load: false };
  if (hostIs(u, 'facebook.com') && /^\/tr\/?$/.test(p)) return { vendor: 'meta', load: false };
  if (hostIs(u, 'tiktok.com') && p.startsWith('/api/v2/pixel')) return { vendor: 'tiktok', load: false };
  if (hostIs(u, 'pinterest.com') && p.startsWith('/v3')) return { vendor: 'pinterest', load: false };
  if (hostIs(u, 'linkedin.com') && p === '/collect') return { vendor: 'linkedin', load: false };
  if (hostIs(u, 'bat.bing.com') && p.startsWith('/action/')) return { vendor: 'bing', load: false };
  if (/\/b\/ss\/[^/]+\//.test(p)) return { vendor: 'adobe', load: false };
  return null;
}

function loadHit(vendor: VendorId, u: URL): Hit {
  const id = u.searchParams.get('id');
  const file = u.pathname.split('/').filter(Boolean).pop() ?? 'script';
  return { name: `load ${file}`, type: 'load', trackingId: vendor === 'gtm' ? id : null, params: entriesOf(u.searchParams) };
}

function decodeGa4(u: URL, body: string | undefined): Hit[] {
  const shared = entriesOf(u.searchParams);
  const lines = bodyLines(body);
  const sets = lines.length ? lines.map((l) => mergeParams(entriesOf(new URLSearchParams(l)), shared)) : [shared];
  return sets.map((params) => {
    const get = (k: string) => params.find(([n]) => n === k)?.[1];
    const en = get('en') ?? 'event';
    return { name: en, type: en === 'page_view' ? 'pageview' : 'event', trackingId: get('tid') ?? null, params };
  });
}

function decodeUa(u: URL, body: string | undefined): Hit[] {
  const shared = entriesOf(u.searchParams);
  const lines = bodyLines(body);
  const sets = lines.length ? lines.map((l) => mergeParams(entriesOf(new URLSearchParams(l)), shared)) : [shared];
  return sets.map((params) => {
    const get = (k: string) => params.find(([n]) => n === k)?.[1];
    const t = get('t') ?? 'hit';
    const name = t === 'event' ? `event ${get('ec') ?? ''} / ${get('ea') ?? ''}`.trim() : t;
    return { name, type: t === 'pageview' || t === 'screenview' ? 'pageview' : 'event', trackingId: get('tid') ?? null, params };
  });
}

function decodeGoogleAds(u: URL): Hit {
  const p = path(u);
  const id = /\/(?:view)?(?:through)?conversion\/(\d+)/.exec(p)?.[1] ?? /\/1p-conversion\/(\d+)/.exec(p)?.[1];
  const params = entriesOf(u.searchParams);
  let name = 'ads request';
  let type: GtmRequestType = 'other';
  if (p.includes('viewthroughconversion')) [name, type] = ['remarketing (view-through)', 'other'];
  else if (p.includes('conversion')) [name, type] = ['conversion', 'conversion'];
  else if (p === '/ccm/collect') [name, type] = ['conversion measurement ping', 'other'];
  else if (p.includes('user-list')) [name, type] = ['audience', 'other'];
  return { name, type, trackingId: id ? `AW-${id}` : null, params };
}

function decodeFloodlight(u: URL): Hit {
  const params = entriesOf(u.searchParams);
  for (const seg of u.pathname.split(';').slice(1)) {
    const i = seg.indexOf('=');
    if (i > 0) params.push([seg.slice(0, i), decodeURIComponent(seg.slice(i + 1))]);
  }
  const get = (k: string) => params.find(([n]) => n === k)?.[1];
  const src = get('src');
  return { name: `activity ${get('type') ?? ''}/${get('cat') ?? ''}`, type: 'conversion', trackingId: src ? `DC-${src}` : null, params };
}

function decodeMeta(u: URL, body: string | undefined): Hit {
  const params = mergeParams(body && !body.startsWith('{') ? entriesOf(new URLSearchParams(body)) : [], entriesOf(u.searchParams));
  const get = (k: string) => params.find(([n]) => n === k)?.[1];
  const ev = get('ev') ?? 'event';
  return { name: ev, type: ev === 'PageView' ? 'pageview' : 'event', trackingId: get('id') ?? null, params };
}

function decodeTikTok(u: URL, body: string | undefined): Hit {
  const json = parseJson(body) as Record<string, any> | undefined;
  const params = entriesOf(u.searchParams);
  if (json) flattenJson(json, '', params);
  const name = typeof json?.event === 'string' ? json.event : 'event';
  const id = json?.context?.pixel?.code ?? json?.sdkid ?? null;
  return { name, type: name === 'Pageview' || name === 'PageView' ? 'pageview' : 'event', trackingId: typeof id === 'string' ? id : null, params };
}

function decodeSimple(vendor: VendorId, u: URL): Hit {
  const params = entriesOf(u.searchParams);
  const get = (k: string) => params.find(([n]) => n === k)?.[1];
  switch (vendor) {
    case 'pinterest': {
      const ev = get('event') ?? 'event';
      return { name: ev, type: ev === 'pagevisit' ? 'pageview' : 'event', trackingId: get('tid') ?? null, params };
    }
    case 'linkedin':
      return { name: get('conversionId') ? 'conversion' : 'pageview', type: get('conversionId') ? 'conversion' : 'pageview', trackingId: get('pid') ?? null, params };
    case 'bing': {
      const ev = get('ea') ?? get('evt') ?? 'event';
      return { name: ev, type: get('evt') === 'pageLoad' ? 'pageview' : 'event', trackingId: get('ti') ?? null, params };
    }
    default: {
      const rsid = /\/b\/ss\/([^/]+)\//.exec(u.pathname)?.[1] ?? null;
      const link = get('pe');
      return { name: get('pageName') ?? link ?? 'hit', type: link ? 'event' : 'pageview', trackingId: rsid, params };
    }
  }
}

export function decodeHits(vendor: VendorId, load: boolean, u: URL, body: string | undefined): Hit[] {
  if (load) return [loadHit(vendor, u)];
  switch (vendor) {
    case 'ga4':
      return decodeGa4(u, body);
    case 'ua':
      return decodeUa(u, body);
    case 'googleads':
      return [decodeGoogleAds(u)];
    case 'floodlight':
      return [decodeFloodlight(u)];
    case 'meta':
      return [decodeMeta(u, body)];
    case 'tiktok':
      return [decodeTikTok(u, body)];
    default:
      return [decodeSimple(vendor, u)];
  }
}

/** Turns a HAR entry into zero (not a tracking request) or more tracking requests (batched hits). */
export function parseEntry(e: GtmHarEntry, nextId: () => number): GtmRequest[] {
  let u: URL;
  try {
    u = new URL(e.request.url);
  } catch {
    return [];
  }
  if (!/^https?:$/.test(u.protocol)) return [];
  const found = identifyVendor(u);
  if (!found) return [];
  const start = Date.parse(e.startedDateTime);
  const status = e.response?.status ?? 0;
  const hits = decodeHits(found.vendor, found.load, u, e.request.postData?.text);
  return hits.map((h, i) => ({
    id: nextId(),
    t: Number.isFinite(start) ? start : Date.now(),
    vendor: found.vendor,
    type: h.type,
    name: h.name,
    trackingId: h.trackingId,
    method: e.request.method,
    status,
    failed: status === 0 || status >= 400,
    url: `${u.origin}${u.pathname}`.slice(0, 300),
    host: u.host,
    durationMs: Math.max(0, e.time ?? 0),
    params: h.params.map(([k, v]) => [k, maskValue(k, v)] as [string, string]),
    batchIndex: hits.length > 1 ? i : null,
  }));
}
