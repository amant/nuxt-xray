/**
 * Wire types for the GTM / tracking commands handled by the page-context runtime (`src/runtime/gtm`).
 * Everything is JSON-serialisable. Payloads are serialised (and redacted) in the page.
 */
import type { SerializedValue } from './protocol';

export const GTM_LIMITS = {
  /** Events kept in the page-side ring buffer. */
  buffer: 1000,
  /** Maximum events returned by one `GTM_READ`. */
  readBatch: 100,
  /** Maximum distinct data layers hooked at once. */
  layers: 5,
  /** Hooks are re-checked this often while active (page replaced `dataLayer`, GTM re-wrapped `push`, `ga` loaded). */
  recheckMs: 500,
  /** The highlight overlay removes itself after this long. */
  highlightMs: 2500,
} as const;

export const DEFAULT_LAYER = 'dataLayer';

/**
 * - `event`: a `{ event: '…' }` push
 * - `data`: a push without an event name (ecommerce object, variable merge, function)
 * - `gtag`: a `gtag(...)` command (`Arguments` object) except consent
 * - `consent`: `gtag('consent', 'default' | 'update', …)`
 * - `ga`: a legacy analytics.js `ga(...)` call
 */
export type GtmEventKind = 'event' | 'data' | 'gtag' | 'consent' | 'ga';

export interface GtmCallSite {
  /** Full script URL as the browser knows it (needed to open it in the Sources panel). */
  url: string;
  line: number;
  column: number;
}

export interface GtmEvent {
  /** Monotonic per page runtime. */
  seq: number;
  /** Epoch ms. `null` for history items that were already on the page before the hook was installed. */
  t: number | null;
  /** `history` items existed in the array when capture started; their time and caller are unknown. */
  origin: 'live' | 'history';
  layer: string;
  kind: GtmEventKind;
  /** Event name, or a derived label such as `config G-XXXX`, `consent update`, `ga send`. */
  name: string;
  /** A GTM-generated event (`gtm.js`, `gtm.dom`, `gtm.click`, …). */
  internal: boolean;
  payload: SerializedValue;
  site: GtmCallSite | null;
  /** Description of `gtm.element` when present; the element can be highlighted while the page holds it. */
  element: string | null;
}

export type GtmContainerKind = 'gtm' | 'ga4' | 'ads' | 'ua' | 'floodlight' | 'gtag' | 'other';

export interface GtmContainer {
  id: string;
  kind: GtmContainerKind;
  /** How it was found: `script`, `google_tag_manager`, `gtag config`. */
  via: string[];
  /** The container object exists on `window.google_tag_manager` (i.e. the library actually ran). */
  loaded: boolean;
  /** Data layer name from the loader's `l=` parameter, when present. */
  layer: string | null;
}

export type ConsentValue = 'granted' | 'denied' | string;

export interface GtmConsent {
  state: Record<string, ConsentValue>;
  /** `events` = replayed from recorded consent commands; `google_tag_data` = read from Google's internal store (best effort). */
  source: 'events' | 'google_tag_data' | 'none';
}

export interface GtmLayerInfo {
  name: string;
  length: number;
  hooked: boolean;
}

export interface GtmMeta {
  containers: GtmContainer[];
  consent: GtmConsent;
  layers: GtmLayerInfo[];
  /** Legacy analytics.js global name when `ga()` is wrapped. */
  gaObject: string | null;
  /** Events evicted from the page buffer before this read could return them. */
  dropped: number;
}

export interface GtmReadResult {
  events: GtmEvent[];
  /** Pass back as the next `cursor`. */
  cursor: number;
  /** More events are waiting; read again without delay. */
  more: boolean;
  meta: GtmMeta;
}

export interface GtmCommandMap {
  /** Idempotently installs the hooks and imports history. Adding `layers` hooks additional data layer names. */
  GTM_START: { req: { layers?: string[] }; res: GtmReadResult };
  GTM_READ: { req: { cursor: number }; res: GtmReadResult };
  /** Highlights (and scrolls to) the element of an event, or clears the overlay when `seq` is `null`. */
  GTM_HIGHLIGHT: { req: { seq: number | null }; res: { highlighted: boolean } };
  GTM_CLEAR: { req: Record<string, never>; res: { cleared: true } };
  /** Removes the hooks and forgets everything. */
  GTM_STOP: { req: Record<string, never>; res: { stopped: true } };
}

export type GtmCommandName = keyof GtmCommandMap;
