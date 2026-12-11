import { hostOf, originOf, redactUrl } from '../../shared/redact';

/** Subset of a HAR entry as delivered by `chrome.devtools.network` (`onRequestFinished` / `getHAR`). Bodies and headers are ignored. */
export interface HarLikeEntry {
  startedDateTime: string;
  time: number;
  request: { method: string; url: string; httpVersion?: string; headersSize?: number; bodySize?: number };
  response: { status: number; statusText?: string; headersSize?: number; bodySize?: number; content?: { size?: number; mimeType?: string }; _transferSize?: number; httpVersion?: string };
  timings?: { wait?: number; receive?: number; blocked?: number; dns?: number; connect?: number; ssl?: number; send?: number };
  _resourceType?: string;
  _fromCache?: string;
  serverIPAddress?: string;
}

export type NetType = 'document' | 'script' | 'stylesheet' | 'image' | 'font' | 'media' | 'fetch' | 'xhr' | 'websocket' | 'other';

export interface NetRequest {
  id: number;
  /** Epoch ms. */
  start: number;
  end: number;
  /** URL with the query string and sensitive parts removed. */
  url: string;
  host: string;
  method: string;
  status: number;
  failed: boolean;
  type: NetType;
  /** Bytes over the wire including headers when the browser reports them; null when unknown. */
  transferSize: number | null;
  /** Decoded body size. */
  contentSize: number | null;
  durationMs: number;
  waitMs: number | null;
  protocol: string;
  fromCache: boolean;
  thirdParty: boolean;
}

const TYPE_MAP: Record<string, NetType> = {
  document: 'document',
  script: 'script',
  stylesheet: 'stylesheet',
  image: 'image',
  font: 'font',
  media: 'media',
  fetch: 'fetch',
  xhr: 'xhr',
  websocket: 'websocket',
};

const nz = (n: number | undefined): number | null => (typeof n === 'number' && n >= 0 ? n : null);

export function normalizeEntry(e: HarLikeEntry, id: number, pageOrigin: string): NetRequest {
  const start = Date.parse(e.startedDateTime);
  const status = e.response?.status ?? 0;
  const transfer = nz(e.response?._transferSize) ?? (() => {
    const h = nz(e.response?.headersSize);
    const b = nz(e.response?.bodySize);
    return h !== null || b !== null ? (h ?? 0) + (b ?? 0) : null;
  })();
  const url = e.request.url;
  const origin = originOf(url);
  const durationMs = Math.max(0, e.time ?? 0);
  return {
    id,
    start: Number.isFinite(start) ? start : Date.now(),
    end: (Number.isFinite(start) ? start : Date.now()) + durationMs,
    url: redactUrl(url, pageOrigin),
    host: hostOf(url),
    method: e.request.method,
    status,
    failed: status === 0 || status >= 400,
    type: TYPE_MAP[e._resourceType ?? ''] ?? 'other',
    transferSize: transfer,
    contentSize: nz(e.response?.content?.size),
    durationMs,
    waitMs: nz(e.timings?.wait),
    protocol: e.response?.httpVersion || e.request.httpVersion || '',
    fromCache: !!e._fromCache || (status === 304) || transfer === 0,
    thirdParty: !!origin && !!pageOrigin && origin !== pageOrigin,
  };
}

export interface NetworkStats {
  count: number;
  failed: number;
  transferBytes: number;
  /** Requests whose size the browser did not report (not part of `transferBytes`). */
  unknownSize: number;
  byType: Array<{ type: NetType; count: number; bytes: number }>;
  byHost: Array<{ host: string; count: number; bytes: number; thirdParty: boolean }>;
  slowest: NetRequest[];
  largest: NetRequest[];
  failures: NetRequest[];
  duplicates: Array<{ url: string; count: number; bytes: number }>;
  maxConcurrent: number;
  avgRequestsPerSec: number | null;
  cachedCount: number;
  thirdPartyCount: number;
  thirdPartyBytes: number;
  spanMs: number;
}

export class NetworkCollector {
  private items: NetRequest[] = [];
  private seq = 0;

  constructor(
    private pageOrigin: string,
    private readonly capacity = 5000,
  ) {}

  setOrigin(origin: string): void {
    this.pageOrigin = origin;
  }

  add(entry: HarLikeEntry): NetRequest {
    const r = normalizeEntry(entry, ++this.seq, this.pageOrigin);
    this.items.push(r);
    if (this.items.length > this.capacity) this.items.splice(0, this.items.length - this.capacity);
    return r;
  }

  clear(): void {
    this.items = [];
  }

  all(): readonly NetRequest[] {
    return this.items;
  }

  /** Requests per second for each 1-second bucket in `[now - windowSec, now]`. */
  rateSeries(now: number, windowSec: number): number[] {
    const buckets = new Array<number>(windowSec).fill(0);
    for (const r of this.items) {
      const age = Math.floor((now - r.start) / 1000);
      if (age >= 0 && age < windowSec) buckets[windowSec - 1 - age]++;
    }
    return buckets;
  }

  stats(topN = 10): NetworkStats {
    const items = this.items;
    const byType = new Map<NetType, { count: number; bytes: number }>();
    const byHost = new Map<string, { count: number; bytes: number; thirdParty: boolean }>();
    const dup = new Map<string, { count: number; bytes: number }>();
    let transfer = 0;
    let unknown = 0;
    let failed = 0;
    let cached = 0;
    let third = 0;
    let thirdBytes = 0;
    for (const r of items) {
      const bytes = r.transferSize ?? 0;
      if (r.transferSize === null) unknown++;
      transfer += bytes;
      if (r.failed) failed++;
      if (r.fromCache) cached++;
      if (r.thirdParty) {
        third++;
        thirdBytes += bytes;
      }
      const t = byType.get(r.type) ?? { count: 0, bytes: 0 };
      t.count++;
      t.bytes += bytes;
      byType.set(r.type, t);
      const h = byHost.get(r.host) ?? { count: 0, bytes: 0, thirdParty: r.thirdParty };
      h.count++;
      h.bytes += bytes;
      byHost.set(r.host, h);
      if (r.method === 'GET') {
        const d = dup.get(r.url) ?? { count: 0, bytes: 0 };
        d.count++;
        d.bytes += bytes;
        dup.set(r.url, d);
      }
    }
    // Peak concurrency by sweeping start/end events.
    const ev: Array<[number, number]> = [];
    for (const r of items) ev.push([r.start, 1], [Math.max(r.end, r.start), -1]);
    ev.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    let cur = 0;
    let max = 0;
    for (const [, d] of ev) {
      cur += d;
      max = Math.max(max, cur);
    }
    const first = items.length ? Math.min(...items.map((r) => r.start)) : 0;
    const last = items.length ? Math.max(...items.map((r) => r.end)) : 0;
    const span = last - first;
    return {
      count: items.length,
      failed,
      transferBytes: transfer,
      unknownSize: unknown,
      byType: [...byType].map(([type, v]) => ({ type, ...v })).sort((a, b) => b.bytes - a.bytes),
      byHost: [...byHost].map(([host, v]) => ({ host, ...v })).sort((a, b) => b.bytes - a.bytes || b.count - a.count).slice(0, topN),
      slowest: [...items].sort((a, b) => b.durationMs - a.durationMs).slice(0, topN),
      largest: [...items].sort((a, b) => (b.transferSize ?? 0) - (a.transferSize ?? 0)).slice(0, topN),
      failures: items.filter((r) => r.failed).slice(-topN),
      duplicates: [...dup]
        .filter(([, v]) => v.count > 1)
        .map(([url, v]) => ({ url, ...v }))
        .sort((a, b) => b.count - a.count)
        .slice(0, topN),
      maxConcurrent: max,
      avgRequestsPerSec: span >= 1000 ? items.length / (span / 1000) : null,
      cachedCount: cached,
      thirdPartyCount: third,
      thirdPartyBytes: thirdBytes,
      spanMs: span,
    };
  }
}
