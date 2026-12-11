/**
 * Wire types for the diagnostics commands handled by the page-context runtime (`src/runtime/diag`).
 * Everything is JSON-serialisable and deliberately small: component state, props, storage values and
 * request payloads are never part of any message.
 */
import type { Measure } from './measure';

export interface DiagOptions {
  /** Record click targets (tag, id, test id, first classes - never text or form values) for the timeline. */
  trackClicks: boolean;
  /** Keep weak references to observed component instances so detachment and retention can be observed. */
  trackLifecycle: boolean;
}

export const DEFAULT_DIAG_OPTIONS: DiagOptions = { trackClicks: true, trackLifecycle: true };

/* ------------------------------------------------------------------ */
/* Capabilities                                                        */
/* ------------------------------------------------------------------ */

export interface PageCapabilities {
  performanceMemory: boolean;
  measureUserAgentMemory: boolean;
  crossOriginIsolated: boolean;
  longTasks: boolean;
  longAnimationFrames: boolean;
  resourceTiming: boolean;
  navigationApi: boolean;
  weakRef: boolean;
  storageEstimate: boolean;
  /** `true` when the page was loaded with the instrumentation script (listeners/timers/observers). */
  instrumentation: boolean;
  isTopFrame: boolean;
  vue: {
    detected: boolean;
    apps: number;
    version: string | null;
    nuxt: boolean;
    ssrHydrated: boolean | null;
    /** Instances were reachable through the container `_vnode` references. */
    instancesAccessible: boolean;
    discoveredVia: string[];
  };
}

/* ------------------------------------------------------------------ */
/* Samples                                                             */
/* ------------------------------------------------------------------ */

export type TimelineKind =
  | 'navigation'
  | 'route'
  | 'click'
  | 'longtask'
  | 'component-discovered'
  | 'component-detached'
  | 'component-retained'
  | 'memory-warning'
  | 'heap-snapshot'
  | 'cpu-spike'
  | 'heap-sample'
  | 'network'
  | 'marker';

export interface TimelineEvent {
  /** Monotonic sequence number assigned by the producer (page runtime or panel). */
  seq: number;
  /** Epoch milliseconds. */
  t: number;
  kind: TimelineKind;
  label: string;
  detail?: string;
  /** Numeric magnitude (long task ms, component count, …). */
  value?: number;
}

export interface PageSample {
  t: number;
  /** `performance.now()` at the sample; used for long-task overlap math. */
  perfNow: number;
  url: string;
  route: string | null;
  visibility: DocumentVisibilityState;
  /** Deprecated Chromium-specific `performance.memory`. Quantised unless precise memory info is enabled. */
  performanceMemory: { used: number; total: number; limit: number } | null;
  /** Last completed `measureUserAgentSpecificMemory()`; separate from the JS heap numbers. */
  uaMemory: { bytes: number; measuredAt: number } | null;
  /** Long tasks (>50 ms) overlapping the interval since the previous sample. */
  longTasks: { count: number; busyMs: number; maxMs: number; intervalMs: number } | null;
  /** Instrumentation counters when the page was reloaded with instrumentation. */
  instrumentation: InstrumentationSnapshot | null;
  events: TimelineEvent[];
  /** Cursor to pass back so the next sample only returns newer events. */
  cursor: number;
}

/* ------------------------------------------------------------------ */
/* Component inventory & lifecycle                                     */
/* ------------------------------------------------------------------ */

/**
 * - `active`: found in the live component tree during the latest scan.
 * - `detached`: no longer in the tree, but Vue did not flag it unmounted (inferred: keep-alive, suspense, …).
 * - `unmounted`: Vue flagged `isUnmounted` (observed) and the object may still be collected.
 * - `suspected-retained`: unmounted and still strongly reachable some time after unmounting; not GC-verified.
 * - `retained-after-gc`: still reachable after a user-requested garbage collection.
 * - `collected`: the weak reference was cleared (confirmed collected).
 */
export type InstanceStatus = 'active' | 'detached' | 'unmounted' | 'suspected-retained' | 'retained-after-gc' | 'collected';

export interface InstanceRow {
  /** Stable within the monitoring session, e.g. `i42`. */
  id: string;
  uid: number;
  name: string;
  anonymous: boolean;
  appId: string;
  parentId: string | null;
  parentName: string | null;
  status: InstanceStatus;
  firstSeen: number;
  lastSeen: number;
  /** `observed`: the mount happened while monitoring. `preexisting`: first seen already mounted. */
  mountEvidence: 'observed' | 'preexisting';
  unmountedAt: number | null;
  /** `vue-flag`: `isUnmounted` was observed. `absent-from-tree`: only inferred from disappearing. */
  unmountEvidence: 'vue-flag' | 'absent-from-tree' | null;
  domNodes: number;
  /** Reactive effects registered on the component's effect scope (watchers, `watchEffect`, …). */
  effects: number;
  cleanups: number;
}

export interface ComponentRow {
  /** Stable key: the component name, or `Anonymous#<definition id>`. */
  key: string;
  name: string;
  anonymous: boolean;
  active: number;
  totalObserved: number;
  detached: number;
  unmounted: number;
  suspectedRetained: number;
  retainedAfterGc: number;
  collected: number;
  preexisting: number;
  effects: number;
  domNodes: number;
  firstMount: number | null;
  lastUnmount: number | null;
}

export type FootprintBucket = 'props' | 'attrs' | 'setupState' | 'data';

export interface FootprintRow {
  key: string;
  name: string;
  instances: number;
  /** Bytes attributed only to this component's instances (objects reached from no other component). */
  ownedBytes: number;
  /** Bytes of objects reachable from more than one component; reported once globally, never added to owned. */
  sharedBytes: number;
  breakdown: Record<FootprintBucket, number>;
  counts: { objects: number; arrays: number; largestArray: number; domRefs: number; functions: number; refs: number };
  /** Some structures were sampled or the walk hit a limit, so `ownedBytes` is a lower bound or extrapolated. */
  extrapolated: boolean;
  truncated: boolean;
}

export interface InventoryResult {
  t: number;
  apps: number;
  accessible: boolean;
  instanceCount: number;
  truncated: boolean;
  components: ComponentRow[];
  /** Non-active instances (bounded) plus a sample of active ones. */
  instances: InstanceRow[];
  footprints: FootprintRow[] | null;
  /** Attached DOM nodes (elements, text, comments) in the main document; shadow roots are not traversed. */
  attachedDomNodes: number;
  sharedTotalBytes: number | null;
  notes: string[];
}

export interface GcProbeResult {
  checked: number;
  collected: number;
  retained: number;
  /** Names of components still retained after GC, with counts. */
  retainedByComponent: Array<{ name: string; count: number }>;
}

/* ------------------------------------------------------------------ */
/* Resources                                                           */
/* ------------------------------------------------------------------ */

export type ResourceCategory = 'script' | 'stylesheet' | 'image' | 'font' | 'media' | 'fetch' | 'xhr' | 'document' | 'other';

export interface ResourceCategoryStats {
  category: ResourceCategory;
  count: number;
  transferBytes: number;
  encodedBytes: number;
  decodedBytes: number;
  /** Entries whose size is hidden (cross-origin without Timing-Allow-Origin) or served from cache. */
  sizeUnknown: number;
  cached: number;
}

export interface ResourceEntryInfo {
  url: string;
  category: ResourceCategory;
  initiator: string;
  start: number;
  duration: number;
  transferSize: number | null;
  encodedSize: number | null;
  decodedSize: number | null;
  cached: boolean;
  protocol: string;
}

export interface ImageInfo {
  url: string;
  naturalWidth: number;
  naturalHeight: number;
  renderedWidth: number;
  renderedHeight: number;
  /** Decoded pixel buffer estimate: natural width x height x 4 bytes (RGBA). */
  decodedBytesEstimate: number;
  oversized: boolean;
  loading: string;
  inViewport: boolean;
}

export interface VideoInfo {
  src: string;
  videoWidth: number;
  videoHeight: number;
  duration: number | null;
  paused: boolean;
  readyState: number;
  networkState: number;
  buffered: Array<[number, number]>;
  transferBytes: number | null;
}

export interface StylesheetInfo {
  url: string;
  inline: boolean;
  rules: number | null;
  /** `null` for cross-origin sheets whose rules cannot be read. */
  accessible: boolean;
  transferBytes: number | null;
  decodedBytes: number | null;
}

export interface ScriptInfo {
  url: string;
  inline: boolean;
  async: boolean;
  defer: boolean;
  module: boolean;
  transferBytes: number | null;
  decodedBytes: number | null;
}

export interface ResourceSummary {
  t: number;
  categories: ResourceCategoryStats[];
  entries: ResourceEntryInfo[];
  scripts: ScriptInfo[];
  stylesheets: StylesheetInfo[];
  images: ImageInfo[];
  videos: VideoInfo[];
  fonts: { loaded: number; faces: number; families: string[] };
  imageElements: number;
  videoElements: number;
  /** Total of the estimated decoded RGBA buffers of images currently in the DOM. */
  decodedImageBytesEstimate: number;
  longTasksTotal: { count: number; busyMs: number };
  truncated: boolean;
  notes: string[];
}

/* ------------------------------------------------------------------ */
/* Storage                                                             */
/* ------------------------------------------------------------------ */

export interface StorageEntrySize {
  key: string;
  redacted: boolean;
  /** UTF-16 bytes: (key length + value length) x 2. */
  bytes: number;
}

export interface WebStorageSummary {
  available: boolean;
  keys: number;
  totalBytes: number;
  largest: StorageEntrySize[];
  error: string | null;
}

export interface CookieSummary {
  /** `document.cookie` only lists cookies that are not HttpOnly. */
  visibleCount: number;
  /** Encoded `name=value` bytes of the visible cookies (UTF-8). */
  visibleBytes: number;
  names: Array<{ name: string; redacted: boolean; bytes: number }>;
}

export interface StorageSummary {
  t: number;
  origin: string;
  localStorage: WebStorageSummary;
  sessionStorage: WebStorageSummary;
  cookies: CookieSummary;
  /** `navigator.storage.estimate()` for the whole origin (all storage types). */
  quota: { usage: number; quota: number } | null;
  notes: string[];
}

/* ------------------------------------------------------------------ */
/* Instrumentation (optional "Reload with Instrumentation")            */
/* ------------------------------------------------------------------ */

export type InstrumentationKind = 'listener' | 'interval' | 'observer' | 'websocket';

export interface InstrumentationRow {
  kind: InstrumentationKind;
  /** Event type, observer class, or `setInterval`. */
  type: string;
  /** Long-lived target class (`Window`, `Document`, `MediaQueryList`, …) or empty. */
  target: string;
  /** Script that registered it (first non-extension stack frame, truncated). */
  site: string;
  registered: number;
  removed: number;
  live: number;
}

export interface InstrumentationSnapshot {
  installedAt: number;
  totalRegistered: number;
  totalRemoved: number;
  live: number;
  rows: InstrumentationRow[];
  truncated: boolean;
}

/* ------------------------------------------------------------------ */
/* Command contract                                                    */
/* ------------------------------------------------------------------ */

export interface DiagCommandMap {
  /** Start (idempotently) observers and take a sample. */
  DIAG_SAMPLE: { req: { options?: DiagOptions; cursor?: number }; res: PageSample };
  DIAG_CAPABILITIES: { req: Record<string, never>; res: PageCapabilities };
  DIAG_INVENTORY: { req: { footprint?: boolean }; res: InventoryResult };
  DIAG_RESOURCES: { req: Record<string, never>; res: ResourceSummary };
  DIAG_STORAGE: { req: Record<string, never>; res: StorageSummary };
  /** Dereference the weak references after a user-requested GC. */
  DIAG_GC_PROBE: { req: Record<string, never>; res: GcProbeResult };
  DIAG_INSTRUMENTATION: { req: Record<string, never>; res: InstrumentationSnapshot | null };
  /** Stop observers and drop all lifecycle bookkeeping. */
  DIAG_STOP: { req: Record<string, never>; res: { stopped: boolean } };
  DIAG_RESET: { req: Record<string, never>; res: { reset: boolean } };
}

export type DiagCommandName = keyof DiagCommandMap;

export type { Measure };

export const INSTRUMENT_KEY = 'storefront-xray.instrument';
