import {
  isSwEvent,
  type SwCommand,
  type SwCommandMap,
  type SwErrorCode,
  type SwEvent,
  type SwMessage,
  type SwRequest,
} from '../../shared/sw-protocol';

export interface PortLike {
  postMessage(msg: unknown): void;
  onMessage: { addListener(cb: (msg: any) => void): void };
  onDisconnect: { addListener(cb: () => void): void };
  disconnect(): void;
}

export class SwClientError extends Error {
  constructor(
    readonly code: SwErrorCode | 'DISCONNECTED' | 'TIMEOUT',
    message: string,
  ) {
    super(message);
  }
}

interface Pending {
  resolve(v: unknown): void;
  reject(e: Error): void;
  timer: ReturnType<typeof setTimeout>;
}

/** Talks to the service worker over a long-lived port. Reconnects lazily after the worker was restarted. */
export class SwClient {
  private port: PortLike | null = null;
  private seq = 0;
  private pending = new Map<number, Pending>();
  private listeners = new Set<(e: SwEvent) => void>();

  constructor(
    private readonly connect: () => PortLike,
    private readonly tabId: number,
  ) {}

  onEvent(cb: (e: SwEvent) => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  private ensurePort(): PortLike {
    if (this.port) return this.port;
    const port = this.connect();
    port.onMessage.addListener((m: SwMessage) => {
      if (isSwEvent(m)) {
        if (m.tabId === this.tabId) for (const l of this.listeners) l(m);
        return;
      }
      const p = this.pending.get(m.id);
      if (!p) return;
      this.pending.delete(m.id);
      clearTimeout(p.timer);
      if (m.ok) p.resolve(m.data);
      else p.reject(new SwClientError(m.error.code, m.error.message));
    });
    port.onDisconnect.addListener(() => {
      if (this.port === port) this.port = null;
      for (const [id, p] of this.pending) {
        clearTimeout(p.timer);
        p.reject(new SwClientError('DISCONNECTED', 'The extension service worker restarted.'));
        this.pending.delete(id);
      }
    });
    this.port = port;
    return port;
  }

  call<C extends SwCommand>(cmd: C, args: SwCommandMap[C]['req'] = {} as never, timeoutMs = 30_000): Promise<SwCommandMap[C]['res']> {
    return new Promise((resolve, reject) => {
      const id = ++this.seq;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new SwClientError('TIMEOUT', `"${cmd}" timed out.`));
      }, timeoutMs);
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
      try {
        this.ensurePort().postMessage({ id, tabId: this.tabId, cmd, args } satisfies SwRequest);
      } catch (e) {
        this.pending.delete(id);
        clearTimeout(timer);
        this.port = null;
        reject(new SwClientError('DISCONNECTED', e instanceof Error ? e.message : String(e)));
      }
    });
  }

  /** Streams a heap snapshot: `onChunk` receives each text chunk in order. Resolves once Chrome finished writing it. */
  async snapshot(onChunk: (chunk: string) => void, onProgress?: (done: number, total: number) => void): Promise<{ bytes: number; chunks: number }> {
    const requestId = `snap-${Date.now()}-${++this.seq}`;
    const off = this.onEvent((e) => {
      if (e.event === 'snapshot-chunk' && e.requestId === requestId) onChunk(e.chunk);
      else if (e.event === 'snapshot-progress' && e.requestId === requestId) onProgress?.(e.done, e.total);
    });
    try {
      return await this.call('snapshot', { requestId }, 10 * 60_000);
    } finally {
      off();
    }
  }

  dispose(): void {
    this.port?.disconnect();
    this.port = null;
    this.listeners.clear();
  }
}
