/**
 * Messages between the DevTools panel and the extension service worker over a long-lived `chrome.runtime` port.
 * The service worker owns `chrome.debugger` (the only context that may use it) and `chrome.cookies`.
 */

export const SW_PORT_NAME = 'storefront-xray.sw';

export interface DebuggerMetrics {
  /** `Runtime.getHeapUsage` - V8 heap bytes, not quantised like `performance.memory`. */
  heapUsed: number;
  heapTotal: number;
  /** Seconds of main-thread task time since the page started (`Performance.getMetrics`). */
  taskDuration: number | null;
  scriptDuration: number | null;
  layoutDuration: number | null;
  recalcStyleDuration: number | null;
  /** Counts straight from the browser. */
  nodes: number | null;
  documents: number | null;
  jsEventListeners: number | null;
  /** Browser timestamp in seconds from `Performance.getMetrics` (monotonic). */
  timestamp: number | null;
}

export interface CookieMeta {
  name: string;
  domain: string;
  path: string;
  /** Bytes of name + value (UTF-8). The value itself never leaves the service worker. */
  bytes: number;
  secure: boolean;
  httpOnly: boolean;
  sameSite: string;
  session: boolean;
  expires: number | null;
}

export interface NuxtPluginInfo {
  /** Index within this result; stable only until the next read. */
  id: number;
  /** `_name`, else the function name, else `(anonymous)`. */
  name: string;
  parallel: boolean;
  dependsOn: string[];
  /** Primitive `env` flags such as `{ islands: false }`. */
  env: Record<string, string | number | boolean> | null;
  registersHooks: boolean;
  /** Where the debugger says the function starts (1-based); null when its script has no URL (inline / eval). */
  location: { url: string; line: number; column: number } | null;
  /** Start of the function text, for finding it in the loaded bundles when there is no location. */
  text: string | null;
  textComplete: boolean;
}

export interface NuxtPluginsResult {
  plugins: NuxtPluginInfo[];
  /** More plugins were found than are listed. */
  truncated: boolean;
}

export interface SwCommandMap {
  status: { req: Record<string, never>; res: { attached: boolean; instrumented: boolean } };
  attach: { req: Record<string, never>; res: { attached: true } };
  detach: { req: Record<string, never>; res: { attached: false } };
  metrics: { req: Record<string, never>; res: DebuggerMetrics };
  gc: { req: Record<string, never>; res: { done: true } };
  /** Chunks arrive as `snapshot-chunk` events carrying the same `requestId`. */
  snapshot: { req: { requestId: string }; res: { bytes: number; chunks: number } };
  instrument: { req: { enable: boolean }; res: { instrumented: boolean } };
  cookies: { req: { url: string }; res: { cookies: CookieMeta[] } };
  /** Object-syntax Nuxt plugins (`__nuxt_plugin` functions) found on the page heap. */
  nuxtPlugins: { req: Record<string, never>; res: NuxtPluginsResult };
}

export type SwCommand = keyof SwCommandMap;

export interface SwRequest<C extends SwCommand = SwCommand> {
  id: number;
  tabId: number;
  cmd: C;
  args: SwCommandMap[C]['req'];
}

export type SwErrorCode =
  | 'NOT_ATTACHED'
  | 'ATTACH_FAILED'
  | 'DEVTOOLS_CONFLICT'
  | 'PERMISSION_DENIED'
  | 'UNSUPPORTED'
  | 'FAILED';

export type SwResponse =
  | { id: number; ok: true; data: unknown }
  | { id: number; ok: false; error: { code: SwErrorCode; message: string } };

export type SwEvent =
  | { event: 'detached'; tabId: number; reason: string }
  | { event: 'snapshot-chunk'; tabId: number; requestId: string; chunk: string }
  | { event: 'snapshot-progress'; tabId: number; requestId: string; done: number; total: number };

export type SwMessage = SwResponse | SwEvent;

export const isSwEvent = (m: SwMessage): m is SwEvent => 'event' in m;
