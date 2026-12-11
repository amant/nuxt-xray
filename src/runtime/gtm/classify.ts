import type { ConsentValue, GtmContainerKind, GtmEventKind } from '../../shared/gtm-protocol';

export interface Classified {
  kind: GtmEventKind;
  name: string;
  internal: boolean;
  /** The value to serialise (`Arguments` are converted to arrays). */
  value: unknown;
  /** `gtm.element` when it is a DOM element. */
  element: Element | null;
  /** `gtag('consent', 'default' | 'update', settings)`. */
  consent: { command: string; settings: Record<string, ConsentValue> } | null;
  /** Measurement / ads IDs configured through `gtag('config', id)`. */
  configId: string | null;
  /** Value of `gtm.start`, a reliable timestamp for history items. */
  startedAt: number | null;
}

const GTAG_COMMANDS = new Set(['config', 'event', 'set', 'js', 'consent', 'get']);

export const isArguments = (v: unknown): boolean => Object.prototype.toString.call(v) === '[object Arguments]';

const isElement = (v: unknown): v is Element => typeof Element !== 'undefined' && v instanceof Element;

function consentOf(args: unknown[]): Classified['consent'] {
  const settings = args[2];
  if (typeof args[1] !== 'string' || typeof settings !== 'object' || settings === null) return null;
  const out: Record<string, ConsentValue> = {};
  for (const [k, v] of Object.entries(settings)) if (typeof v === 'string') out[k] = v;
  return { command: args[1], settings: out };
}

export function classifyPush(item: unknown): Classified {
  const base = { internal: false, element: null, consent: null, configId: null, startedAt: null } as const;

  const argv = isArguments(item) ? Array.from(item as ArrayLike<unknown>) : Array.isArray(item) && typeof item[0] === 'string' && GTAG_COMMANDS.has(item[0]) ? (item as unknown[]) : null;
  if (argv) {
    const command = String(argv[0]);
    if (command === 'consent') {
      return { ...base, kind: 'consent', name: `consent ${String(argv[1] ?? '')}`.trim(), value: argv, consent: consentOf(argv) };
    }
    const id = typeof argv[1] === 'string' ? argv[1] : '';
    return {
      ...base,
      kind: 'gtag',
      name: command === 'js' ? 'js' : `${command} ${id}`.trim(),
      value: argv,
      configId: command === 'config' && /^[A-Za-z]{1,3}-[A-Za-z0-9-]+$/.test(id) ? id : null,
    };
  }

  if (typeof item === 'object' && item !== null && !Array.isArray(item)) {
    const o = item as Record<string, unknown>;
    let ev: unknown;
    let el: unknown;
    let start: unknown;
    try {
      ev = o.event;
      el = o['gtm.element'];
      start = o['gtm.start'];
    } catch {
      /* hostile getters are treated as absent */
    }
    const startedAt = typeof start === 'number' && Number.isFinite(start) ? start : null;
    if (typeof ev === 'string' && ev) {
      return { ...base, kind: 'event', name: ev, internal: ev.startsWith('gtm.'), value: item, element: isElement(el) ? el : null, startedAt };
    }
    let keys: string[] = [];
    try {
      keys = Object.keys(o);
    } catch {
      /* ignore */
    }
    return { ...base, kind: 'data', name: keys.length ? keys.slice(0, 3).join(', ') + (keys.length > 3 ? ', …' : '') : '{}', value: item, startedAt };
  }

  if (typeof item === 'function') return { ...base, kind: 'data', name: 'function', value: item };
  return { ...base, kind: 'data', name: Array.isArray(item) ? 'array' : typeof item, value: item };
}

/** Compact, single-line description of an element for the list and the highlight label. */
export function describeElement(el: Element): string {
  const tag = el.tagName.toLowerCase();
  const id = el.id ? `#${el.id.slice(0, 40)}` : '';
  const cls = typeof el.className === 'string' ? el.className.trim().split(/\s+/).filter(Boolean).slice(0, 3) : [];
  return `${tag}${id}${cls.length ? `.${cls.join('.')}` : ''}`.slice(0, 120);
}

export function containerKind(id: string): GtmContainerKind {
  const p = /^([A-Za-z]+)-/.exec(id)?.[1]?.toUpperCase();
  switch (p) {
    case 'GTM':
      return 'gtm';
    case 'G':
      return 'ga4';
    case 'AW':
      return 'ads';
    case 'UA':
      return 'ua';
    case 'DC':
      return 'floodlight';
    case 'GT':
      return 'gtag';
    default:
      return 'other';
  }
}

/** First `http(s)`/`file` frame in a stack that is not the injected runtime (which has no URL). */
export function callSiteFromStack(stack: string): { url: string; line: number; column: number } | null {
  for (const line of stack.split('\n').slice(1)) {
    if (line.includes('chrome-extension://') || /\beval at\b/.test(line)) continue;
    const m = /(\b(?:https?|file):\/\/[^\s)]+?):(\d+):(\d+)\)?\s*$/.exec(line);
    if (m) return { url: m[1].replace(/#.*$/, ''), line: Number(m[2]), column: Number(m[3]) };
  }
  return null;
}
