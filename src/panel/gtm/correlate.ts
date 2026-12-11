import type { PanelEvent } from './model';
import type { GtmRequest } from './requests';

export type Confidence = 'name-match' | 'time-proximity';

export interface Link {
  /** `PanelEvent.uid` of the linked event. */
  uid: string;
  confidence: Confidence;
}

/** A request may start slightly before the event's timestamp is observed; tolerate small clock jitter. */
const JITTER_MS = 100;
const NAME_WINDOW_MS = 5000;
const PROXIMITY_WINDOW_MS = 1500;

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

/** `event add_to_cart` → `addtocart`; other commands (`config G-X`) never name an event. */
function eventName(e: PanelEvent): string | null {
  if (e.kind === 'event') return norm(e.name);
  if (e.kind === 'gtag' && e.name.startsWith('event ')) return norm(e.name.slice('event '.length));
  return null;
}

/**
 * Links each tracking request to the dataLayer/gtag event that most plausibly caused it. A name match
 * (`en=purchase` ↔ `{event: 'purchase'}`) is strong; otherwise the closest earlier non-internal event within a short
 * window is an *inference*, labelled as such. History items have no timestamp and are never linked.
 */
export function correlate(events: readonly PanelEvent[], requests: readonly GtmRequest[]): Map<number, Link> {
  const live = events.filter((e) => e.origin === 'live' && e.t !== null && (e.kind === 'event' || e.kind === 'gtag') && !e.internal);
  const links = new Map<number, Link>();
  for (const r of requests) {
    if (r.type === 'load' || r.type === 'other') continue;
    const wanted = norm(r.name);
    let byName: PanelEvent | null = null;
    let nearest: PanelEvent | null = null;
    for (const e of live) {
      const dt = r.t - (e.t as number);
      if (dt < -JITTER_MS || dt > NAME_WINDOW_MS) continue;
      if (eventName(e) === wanted && (!byName || (e.t as number) > (byName.t as number))) byName = e;
      if (dt <= PROXIMITY_WINDOW_MS && eventName(e) !== null && (!nearest || (e.t as number) > (nearest.t as number))) nearest = e;
    }
    if (byName) links.set(r.id, { uid: byName.uid, confidence: 'name-match' });
    else if (nearest) links.set(r.id, { uid: nearest.uid, confidence: 'time-proximity' });
  }
  return links;
}
