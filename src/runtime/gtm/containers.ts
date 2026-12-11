import type { ConsentValue, GtmConsent, GtmContainer } from '../../shared/gtm-protocol';
import { containerKind } from './classify';

const ID_KEY = /^(GTM|G|AW|UA|DC|GT)-[A-Z0-9-]+$/i;

interface ScriptHit {
  id: string;
  layer: string | null;
  via: string;
}

function scriptHits(): ScriptHit[] {
  const out: ScriptHit[] = [];
  let scripts: NodeListOf<HTMLScriptElement>;
  try {
    scripts = document.querySelectorAll('script[src]');
  } catch {
    return out;
  }
  for (const s of scripts) {
    try {
      const u = new URL(s.src, location.href);
      // Server-side/first-party loaders keep the path but not the host, so match on the path alone.
      if (!/\/(gtm\.js|gtag\/js)$/.test(u.pathname)) continue;
      const id = u.searchParams.get('id');
      if (id && ID_KEY.test(id)) out.push({ id, layer: u.searchParams.get('l'), via: 'script' });
    } catch {
      /* ignore malformed URLs */
    }
  }
  return out;
}

/** Data layer names announced by loader scripts (`gtm.js?id=…&l=myLayer`). */
export function detectLayerNames(): string[] {
  return [...new Set(scriptHits().flatMap((h) => (h.layer ? [h.layer] : [])))];
}

export function detectContainers(configured: Iterable<string>): GtmContainer[] {
  const map = new Map<string, GtmContainer>();
  const add = (id: string, via: string, extra: { loaded?: boolean; layer?: string | null } = {}) => {
    const c = map.get(id) ?? { id, kind: containerKind(id), via: [], loaded: false, layer: null };
    if (!c.via.includes(via)) c.via.push(via);
    if (extra.loaded) c.loaded = true;
    if (extra.layer) c.layer = extra.layer;
    map.set(id, c);
  };
  for (const h of scriptHits()) add(h.id, h.via, { layer: h.layer });
  try {
    const gtm = (window as any).google_tag_manager;
    if (gtm && typeof gtm === 'object') for (const key of Object.keys(gtm)) if (ID_KEY.test(key)) add(key, 'google_tag_manager', { loaded: true });
  } catch {
    /* ignore */
  }
  for (const id of configured) add(id, 'gtag config');
  return [...map.values()];
}

/** Best-effort read of Google's internal consent store (`google_tag_data.ics`); the shape is not a public API. */
export function readGoogleConsent(): Record<string, ConsentValue> {
  const out: Record<string, ConsentValue> = {};
  try {
    const entries = (window as any).google_tag_data?.ics?.entries;
    if (entries && typeof entries === 'object') {
      for (const [type, v] of Object.entries<any>(entries)) {
        const val = v?.update ?? v?.default;
        if (typeof val === 'boolean') out[type] = val ? 'granted' : 'denied';
      }
    }
  } catch {
    /* ignore */
  }
  return out;
}

export function mergeConsent(fromEvents: Record<string, ConsentValue>): GtmConsent {
  if (Object.keys(fromEvents).length) return { state: { ...fromEvents }, source: 'events' };
  const g = readGoogleConsent();
  return Object.keys(g).length ? { state: g, source: 'google_tag_data' } : { state: {}, source: 'none' };
}
