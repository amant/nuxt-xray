import type { GtmEvent } from '../../shared/gtm-protocol';
import type { Link } from './correlate';
import type { GtmRequest } from './requests';

/** An event as held by the panel: `seq` restarts with every page load, so `uid` adds the page epoch. */
export type PanelEvent = GtmEvent & { uid: string; epoch: number };

/** A tracking request as held by the panel (`epoch` is the page load it belongs to). */
export type PanelRequest = GtmRequest & { epoch: number };

export interface NavigationMarker {
  t: number;
  epoch: number;
  url: string;
}

export type RowType = 'event' | 'data' | 'gtag' | 'consent' | 'ga' | 'request' | 'navigation';

export const ROW_TYPES: { id: RowType; label: string }[] = [
  { id: 'event', label: 'dataLayer events' },
  { id: 'data', label: 'dataLayer data' },
  { id: 'gtag', label: 'gtag()' },
  { id: 'consent', label: 'Consent' },
  { id: 'ga', label: 'ga()' },
  { id: 'request', label: 'Network requests' },
  { id: 'navigation', label: 'Navigations' },
];

/** One line of the merged timeline. Sorted by page epoch, then navigation → history → time. */
export interface Row {
  id: string;
  epoch: number;
  group: 0 | 1 | 2;
  /** Sort key inside the group: `seq` for history, epoch ms otherwise. */
  order: number;
  /** Epoch ms; `null` for history items, whose time is unknown. */
  t: number | null;
  type: RowType;
  name: string;
  summary: string;
  vendor: string | null;
  history: boolean;
  internal: boolean;
  event: PanelEvent | null;
  request: PanelRequest | null;
  nav: NavigationMarker | null;
  /** Request rows: the event this request was inferred to come from. */
  link: (Link & { rowId: string }) | null;
  /** Event rows: number of requests linked to it. */
  linked: number;
}
