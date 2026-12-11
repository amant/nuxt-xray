import type { GtmContainer, GtmConsent } from '../../shared/gtm-protocol';
import { csvCell } from '../accessibility/report';
import { toPlain } from '../valueUtils';
import type { Row } from './model';
import { VENDORS } from './requests';

/** Identifier-like parameter / field names. Their values are masked in exports (the UI shows them for debugging). */
const IDENTIFIER_NAME =
  /^(cid|uid|_ga(_.*)?|_gl|_gcl_.*|gclid|dclid|gbraid|wbraid|fbp|fbc|client_?id|user_?id|visitor_?id|external_?id|em|ph|fn|ln|ud(\[.*\]|\..*)?|email|e-?mail|phone|tel|ip|ipaddress|sid|session_?id|ep\.(email|user_?id|phone)|up\.(email|user_?id|phone)|uip)$/i;
const EMAIL_VALUE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const EMAIL_INLINE = /[^\s@,;:'"{}[\]]+@[^\s@,;'"{}[\]]+\.[^\s@,;'"{}[\]]+/g;
const MASK = 'MASKED';

export function maskIdentifier(name: string, value: string): string {
  return IDENTIFIER_NAME.test(name) || EMAIL_VALUE.test(value) ? MASK : value;
}

function maskDeep(v: unknown, key = '', depth = 0): unknown {
  if (typeof v === 'string') return maskIdentifier(key, v);
  if (v === null || typeof v !== 'object') return IDENTIFIER_NAME.test(key) && v !== undefined && v !== null ? MASK : v;
  if (depth > 8) return '…';
  if (Array.isArray(v)) return v.map((x) => maskDeep(x, key, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v)) {
    Object.defineProperty(out, k, { value: maskDeep(x, k, depth + 1), enumerable: true, writable: true, configurable: true });
  }
  return out;
}

/** Script locations are reduced to origin + path (no query or fragment). */
function cleanUrl(url: string): string {
  try {
    const u = new URL(url);
    return `${u.origin}${u.pathname}`;
  } catch {
    return url.split(/[?#]/)[0] ?? '';
  }
}

export interface ExportInput {
  pageUrl: string | null;
  rows: Row[];
  containers: GtmContainer[];
  consent: GtmConsent;
  dropped: number;
  toolVersion?: string;
  exportedAt?: number;
}

function iso(t: number | null): string | null {
  return t === null ? null : new Date(t).toISOString();
}

function rowRecord(r: Row): Record<string, unknown> {
  const base = { id: r.id, type: r.type, name: r.name, time: iso(r.t), pageLoad: r.epoch };
  if (r.event) {
    const e = r.event;
    return {
      ...base,
      origin: e.origin,
      layer: e.layer,
      kind: e.kind,
      internal: e.internal,
      payload: maskDeep(toPlain(e.payload).value),
      source: e.site ? { url: cleanUrl(e.site.url), line: e.site.line, column: e.site.column } : null,
      element: e.element,
      requests: r.linked,
    };
  }
  if (r.request) {
    const q = r.request;
    return {
      ...base,
      vendor: VENDORS[q.vendor],
      requestType: q.type,
      trackingId: q.trackingId,
      method: q.method,
      status: q.status,
      url: q.url,
      params: Object.fromEntries(q.params.map(([k, v]) => [k, maskIdentifier(k, v)])),
      inferredFrom: r.link ? { row: r.link.rowId, confidence: r.link.confidence } : null,
    };
  }
  return { ...base, url: r.nav ? cleanUrl(r.nav.url) : null };
}

export function buildJson(input: ExportInput): string {
  return JSON.stringify(
    {
      tool: 'Nuxt-XRay · GTM',
      version: input.toolVersion ?? null,
      exportedAt: iso(input.exportedAt ?? Date.now()),
      page: input.pageUrl ? cleanUrl(input.pageUrl) : null,
      note: 'Identifier-like values (client IDs, click IDs, e-mail addresses) are masked and URLs are reduced to origin and path. Request-to-event links are inferred.',
      droppedEvents: input.dropped,
      containers: input.containers.map((c) => ({ id: c.id, kind: c.kind, loaded: c.loaded, via: c.via, layer: c.layer })),
      consent: input.consent,
      timeline: input.rows.map(rowRecord),
    },
    null,
    2,
  );
}

export const CSV_HEADER = ['Time', 'Type', 'Name', 'Vendor', 'Tracking ID', 'Status', 'Source', 'Summary'];

export function buildCsv(rows: Row[]): string {
  const lines = [CSV_HEADER.map(csvCell).join(',')];
  for (const r of rows) {
    const q = r.request;
    const site = r.event?.site;
    lines.push(
      [
        iso(r.t) ?? (r.history ? 'history' : ''),
        r.type,
        r.name,
        q ? VENDORS[q.vendor] : '',
        q?.trackingId ?? '',
        q ? q.status : '',
        site ? `${cleanUrl(site.url)}:${site.line}:${site.column}` : '',
        r.summary.replace(EMAIL_INLINE, MASK),
      ]
        .map(csvCell)
        .join(','),
    );
  }
  return lines.join('\n');
}
