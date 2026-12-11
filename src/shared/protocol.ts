/**
 * Wire types shared by the DevTools panel and the page-context runtime.
 * Everything in here must be JSON-serialisable.
 */

import type { A11yCommandMap } from './accessibility-protocol';
import type { DiagCommandMap } from './diag-protocol';
import type { GtmCommandMap } from './gtm-protocol';
import type { SelectorModel, SelectorOptions } from './selector';

export const PROTOCOL_VERSION = 7;
export const RUNTIME_KEY = 'vue-nuxt-inspector.runtime';

/* ------------------------------------------------------------------ */
/* Serialised values                                                   */
/* ------------------------------------------------------------------ */

export type ReactiveKind = 'reactive' | 'readonly' | 'shallowReactive' | 'shallowReadonly';

interface Base {
  /** Present when the value is a Vue reactive proxy. */
  r?: ReactiveKind;
}

export type SerializedValue =
  | ({ t: 'null' } & Base)
  | ({ t: 'undefined' } & Base)
  | ({ t: 'boolean'; v: boolean } & Base)
  | ({ t: 'number'; v: number | string } & Base) // non-finite numbers are encoded as strings
  | ({ t: 'bigint'; v: string } & Base)
  | ({ t: 'string'; v: string; truncated?: number } & Base)
  | ({ t: 'symbol'; v: string } & Base)
  | ({ t: 'function'; name: string; arity: number } & Base)
  | ({ t: 'array'; length: number; items: SerializedValue[] | null } & Base)
  | ({ t: 'object'; ctor?: string; size: number; entries: Array<[string, SerializedValue]> | null } & Base)
  | ({ t: 'map'; size: number; entries: Array<[SerializedValue, SerializedValue]> | null } & Base)
  | ({ t: 'set'; size: number; items: SerializedValue[] | null } & Base)
  | ({ t: 'ref'; kind: 'ref' | 'shallowRef' | 'computed' | 'customRef'; value: SerializedValue } & Base)
  | ({ t: 'dom'; desc: string } & Base)
  | ({ t: 'vnode'; desc: string } & Base)
  | ({ t: 'component'; name: string } & Base)
  | ({ t: 'date'; v: string } & Base)
  | ({ t: 'regexp'; v: string } & Base)
  | ({ t: 'error'; name: string; message: string } & Base)
  | ({ t: 'circular'; path: string } & Base)
  | ({ t: 'redacted'; reason: string } & Base)
  | ({ t: 'unserializable'; reason: string } & Base);

/* ------------------------------------------------------------------ */
/* Errors / envelope                                                   */
/* ------------------------------------------------------------------ */

export type ErrorCode =
  | 'NO_VUE_RUNTIME'
  | 'STALE_REFERENCE'
  | 'NOT_FOUND'
  | 'INVALID_ARGUMENT'
  | 'UNSUPPORTED'
  | 'RUNTIME_ERROR'
  | 'RUNTIME_UNAVAILABLE'
  | 'NOT_APPROVED'
  /** An accessibility scan is already running (or its engine invocation has not settled). */
  | 'BUSY'
  /** The lazily loaded accessibility engine is not installed in this runtime generation. */
  | 'ENGINE_UNAVAILABLE';

export interface CommandError {
  code: ErrorCode;
  message: string;
  details?: unknown;
}

export type Result<T> = { ok: true; data: T } | { ok: false; error: CommandError };

/** Identifies the inspected context a request is meant for. */
export interface Scope {
  tabId: number;
  frame: 'top';
}

export interface RequestEnvelope<C extends CommandName = CommandName> {
  id: number;
  scope: Scope;
  command: C;
  payload: CommandMap[C]['req'];
}

/* ------------------------------------------------------------------ */
/* Domain types                                                        */
/* ------------------------------------------------------------------ */

/** Opaque reference to a component instance; scoped to tab, frame, session, app and mount lifecycle. */
export type ComponentRef = string;

export type Level = 'info' | 'warn' | 'error';

export interface Diagnostic {
  level: Level;
  code: string;
  message: string;
}

export interface AppInfo {
  appId: string;
  vueVersion: string | null;
  containerDesc: string;
  rootRef: ComponentRef | null;
  nuxt: boolean;
  ssrHydrated: boolean | null;
  route: string | null;
  /** Which runtime references were available (diagnostic info). */
  discoveredVia: string[];
}

export interface Capabilities {
  vueDevtoolsHook: boolean;
  prodDevtools: boolean;
  vueParentComponentOnElements: boolean;
  nuxtLiveContext: boolean;
  nuxtHydrationData: boolean;
  nuxtLiveStrategy: string | null;
}

export interface DetectResult {
  session: string;
  apps: AppInfo[];
  capabilities: Capabilities;
  diagnostics: Diagnostic[];
  fingerprint: string;
}

export interface TreeNode {
  ref: ComponentRef;
  uid: number;
  appId: string;
  name: string;
  nameSource: 'name' | 'registered' | 'file' | 'anonymous';
  anonymous: boolean;
  /** `null` = not loaded (lazy); `[]` = no children. */
  children: TreeNode[] | null;
  childCount: number;
  flags: {
    async?: boolean;
    teleported?: boolean;
    suspense?: 'pending' | 'resolved';
    keepAlive?: boolean;
    functional?: boolean;
    unmounted?: boolean;
  };
  matched?: boolean;
}

/** How the Inspector search box interpreted its query (detected automatically). */
export type SearchMode = 'name' | 'tag' | 'css' | 'xpath' | 'text';

export interface TreeResult {
  roots: TreeNode[];
  /** Matching components in tree order (only when a query is active). */
  matchRefs?: ComponentRef[];
  /** Interpretations applied to the query, e.g. `['name', 'tag']`. */
  searchKinds?: SearchMode[];
  /** Set when the query is invalid for the chosen mode (bad selector or XPath). */
  queryError?: string;
  nodeCount: number;
  truncated: boolean;
  fingerprint: string;
}

export interface ElementInfo {
  tag: string;
  /** Ancestor chain used by the selector builder (absent for text nodes and disconnected elements). */
  selector?: { model: SelectorModel; suggested: SelectorOptions };
  desc: string;
  connected: boolean;
  visible: boolean;
  rect: { x: number; y: number; width: number; height: number } | null;
  teleported?: boolean;
}

export type EditStatus =
  | 'applied_retained'
  | 'applied_overwritten'
  | 'accepted_no_dom_change'
  | 'rejected'
  | 'restored';

export interface OverrideInfo {
  original: SerializedValue;
  edited: SerializedValue;
  status: EditStatus;
}

export interface PropEntry {
  key: string;
  value: SerializedValue;
  declared: boolean;
  declaredTypes: string[] | null;
  required: boolean;
  override: OverrideInfo | null;
}

export interface EmitEntry {
  /** Event name as declared, e.g. `update:modelValue` or `close`. */
  name: string;
  /** The component declares a validator function for this event. */
  validated: boolean;
  /** The parent passed a matching `onXxx` listener. */
  listened: boolean;
}

export interface SlotEntry {
  /** Slot name as passed by the parent, e.g. `default` or `header`. */
  name: string;
  /** Produced by the template compiler (wrapped with `withCtx`) rather than a hand-written render function. */
  compiled: boolean;
  /** Vue's slot stability flag: `static`, `dynamic` (depends on v-if/v-for/dynamic names) or `forwarded` (parent re-exposes its own slots). `null` when unknown. */
  mode: 'static' | 'dynamic' | 'forwarded' | null;
  /** Scoped-slot parameter names when they can be recovered, otherwise `null`. */
  params: string[] | null;
}

export interface ComponentDetails {
  ref: ComponentRef;
  uid: number;
  name: string;
  nameSource: TreeNode['nameSource'];
  anonymous: boolean;
  file: string | null;
  appId: string;
  parent: { ref: ComponentRef; name: string } | null;
  children: Array<{ ref: ComponentRef; name: string }>;
  status: {
    mounted: boolean;
    unmounted: boolean;
    active: boolean;
    visible: boolean;
    async: boolean;
    teleported: boolean;
    suspense: 'pending' | 'resolved' | null;
    functional: boolean;
  };
  elements: ElementInfo[];
  props: PropEntry[];
  /** Events declared through `defineEmits()` / `emits`. */
  emits: EmitEntry[];
  /** Slots the parent passed to this component (declarations from `defineSlots()` do not exist at runtime). */
  slots: SlotEntry[];
  attrs: Array<{ key: string; value: SerializedValue }>;
  setupState: Array<{ key: string; value: SerializedValue }>;
  data: Array<{ key: string; value: SerializedValue }>;
  /** Values published through `defineExpose()`. */
  exposed: Array<{ key: string; value: SerializedValue }>;
  notes: string[];
}

export interface EditResult {
  status: EditStatus;
  /** `false` until `VERIFY_COMPONENT_PROP` has observed the post-render state. */
  verified: boolean;
  key: string;
  original: SerializedValue | null;
  edited: SerializedValue | null;
  readback: SerializedValue | null;
  message: string;
}

export interface SourceFunctionHint {
  label: string;
  /** Exact `Function.prototype.toString()` text (cut to a prefix when `complete` is false); it appears verbatim in the bundle. */
  text: string;
  complete: boolean;
}

/** Build-time fingerprints of a component, used to triangulate its location in bundled assets. */
export interface SourceHints {
  name: string;
  /** `__file`, only present in non-production builds. */
  file: string | null;
  /** Vue SFC scope id such as `data-v-1593d5c4`. */
  scopeId: string | null;
  /** CSS-module class maps: `{ $style: { hero: '_hero_10nd8_1' } }` flattened to `[module, className, hashedName]`. */
  cssModules: Array<[string, string, string]>;
  /** Hash-like class tokens found on the component's own DOM elements (for example `_miele-hero-carousel_10nd8_1`). */
  classTokens: string[];
  /** `data-v-*` attributes found on the component's DOM elements. */
  scopeAttrs: string[];
  functions: SourceFunctionHint[];
  /** Selected observations (tag names, roles, theme attributes) that help a human read the result. */
  dom: Array<{ tag: string; attrs: Record<string, string> }>;
}

export type PayloadSource = 'live' | 'snapshot';

export interface PayloadResult {
  source: PayloadSource;
  strategy: string;
  notes: string[];
  payload: SerializedValue;
  /** Top-level payload keys, in display order. */
  keys: string[];
}

export interface NuxtHookListener {
  /** Stable for the lifetime of the monitor; used to ask for the listener's source. */
  id: number;
  name: string;
  /** Start of the function text with whitespace collapsed. */
  preview: string;
  calls: number;
  errors: number;
  /** Wall-clock time including awaited work of async listeners. */
  totalMs: number;
  maxMs: number;
  lastMs: number;
  /** No longer registered (unsubscribed, `hookOnce` consumed, or cleared). */
  removed: boolean;
  /** The function has real source text that can be searched for in the loaded bundles. */
  linkable: boolean;
}

export interface NuxtHookRow {
  name: string;
  /** Number of `callHook` / `callHookParallel` invocations, including calls with no listeners. */
  calls: number;
  totalMs: number;
  maxMs: number;
  lastMs: number;
  /** Epoch ms of the last call, or null when it was never called while monitored. */
  lastAt: number | null;
  listeners: NuxtHookListener[];
}

export interface NuxtHooksResult {
  strategy: string;
  /** Epoch ms when monitoring started. */
  attachedAt: number;
  /** Attached by the page-start instrumentation script, so earlier hooks such as `app:created` are included. */
  capturedFromPageStart: boolean;
  /** Epoch ms of the first monitored hook call. */
  firstCallAt: number | null;
  hooks: NuxtHookRow[];
  truncated: boolean;
}

/* ------------------------------------------------------------------ */
/* Command contract                                                    */
/* ------------------------------------------------------------------ */

export type RevealTarget =
  | { kind: 'payload' }
  | { kind: 'component'; ref: ComponentRef; section: 'props' | 'attrs' | 'setupState' | 'data' | 'exposed' };

export type GraphSource = 'components' | 'dom';
export interface GraphNode {
  id: string;
  parent: number;
  label: string;
  ref?: ComponentRef;
}

export interface GraphSession {
  generation: string;
  session: string;
}

export type GraphProgress =
  | { state: 'pending' | 'unchanged' }
  | { state: 'ready'; count: number; roots: number[]; truncated: boolean };

export interface CommandMap extends DiagCommandMap, A11yCommandMap, GtmCommandMap {
  GRAPH_OPEN: { req: { source: GraphSource; session: string }; res: GraphSession };
  GRAPH_CAPTURE: { req: GraphSession & { force: boolean }; res: GraphProgress };
  GRAPH_READ: { req: GraphSession & { offset: number }; res: GraphNode[] };
  GRAPH_CLOSE: { req: GraphSession; res: null };
  GRAPH_OWNER: {
    req: GraphSession & { id: string };
    res: { ref: ComponentRef; path: ComponentRef[] } | { reason: string };
  };
  /** Highlights the selected node on the page (component roots or the DOM element) and scrolls it into view. */
  GRAPH_HIGHLIGHT: { req: GraphSession & { id: string }; res: { highlighted: number } };
  DETECT_APPS: { req: { deep?: boolean }; res: DetectResult };
  GET_COMPONENT_TREE: {
    req: { expanded?: ComponentRef[]; defaultDepth?: number; query?: string; filter?: boolean; deep?: boolean };
    res: TreeResult;
  };
  GET_COMPONENT: { req: { ref: ComponentRef }; res: ComponentDetails };
  SELECT_DOM_ELEMENT: {
    req: Record<string, never>;
    res: { ref: ComponentRef; name: string; path: ComponentRef[]; via: 'vdom' | 'vueParentComponent' };
  };
  /** How many page elements a CSS selector matches (for the selector builder). */
  COUNT_SELECTOR: { req: { selector: string }; res: { count: number; error?: string } };
  HIGHLIGHT_COMPONENT: {
    req: { ref: ComponentRef | null; scrollIntoView?: boolean; persist?: boolean };
    res: { highlighted: number };
  };
  /** Starts/stops "pick from page" mode: the next click on the live page selects the owning component. */
  SET_PICK_MODE: { req: { enabled: boolean }; res: { enabled: boolean } };
  /** Returns (and clears) the component picked on the page since the last call. */
  TAKE_PICK: {
    req: Record<string, never>;
    res: { active: boolean; picked: { ref: ComponentRef; name: string; path: ComponentRef[] } | null; message?: string };
  };
  REVEAL_IN_ELEMENTS: { req: { ref: ComponentRef }; res: { revealed: boolean } };
  /** Fingerprints used by the panel to find the component's code in the loaded bundles. */
  GET_SOURCE_HINTS: { req: { ref: ComponentRef }; res: SourceHints };
  SET_COMPONENT_PROP: { req: { ref: ComponentRef; key: string; value: unknown }; res: EditResult };
  VERIFY_COMPONENT_PROP: { req: { ref: ComponentRef; key: string }; res: EditResult };
  RESET_COMPONENT_PROP: { req: { ref: ComponentRef; key?: string }; res: { restored: EditResult[] } };
  GET_NUXT_PAYLOAD: { req: Record<string, never>; res: PayloadResult };
  /** Hooks of `nuxtApp.hooks` with listeners, calls and durations. Starts monitoring on first use; `reset` zeroes the counters. */
  GET_NUXT_HOOKS: { req: { reset?: boolean }; res: NuxtHooksResult };
  /** Fingerprints of one hook listener, searched for in the loaded bundles like a component's setup function. */
  GET_HOOK_SOURCE_HINTS: { req: { id: number }; res: SourceHints };
  REVEAL_VALUE: {
    req: { target: RevealTarget; path: string[] };
    res: { value: SerializedValue };
  };
  REFRESH: {
    req: { selected?: ComponentRef | null; fingerprint?: string };
    res: DetectResult & { changed: boolean; selectedValid: boolean | null };
  };
  SET_SELECTION: { req: { ref: ComponentRef | null }; res: { ok: true } };
  SET_CONSOLE_API: {
    req: { enabled: boolean };
    res: { enabled: boolean; name: string | null };
  };
}

export type CommandName = keyof CommandMap;
