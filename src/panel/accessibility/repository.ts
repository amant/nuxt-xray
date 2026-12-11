/**
 * Saved accessibility snapshots in extension-origin IndexedDB. Retention is enforced inside a single
 * read-write transaction, so concurrent panel instances cannot exceed the limits.
 */
import { A11Y_LIMITS } from '../../shared/accessibility-protocol';
import { metaOf, snapshotBytes, type A11ySnapshot, type SnapshotMeta } from './snapshot';

export interface RetentionLimits {
  maxSnapshots: number;
  maxBytes: number;
}

export const DEFAULT_RETENTION: RetentionLimits = { maxSnapshots: A11Y_LIMITS.maxSnapshots, maxBytes: A11Y_LIMITS.maxSnapshotBytes };

export class SnapshotStorageError extends Error {
  constructor(
    readonly code: 'OVERSIZED' | 'QUOTA' | 'UNAVAILABLE' | 'FAILED',
    message: string,
  ) {
    super(message);
    this.name = 'SnapshotStorageError';
  }
}

export interface SaveResult {
  meta: SnapshotMeta;
  /** Older snapshots removed to stay within the limits. */
  evicted: SnapshotMeta[];
}

export interface SnapshotRepository {
  list(): Promise<SnapshotMeta[]>;
  get(id: string): Promise<A11ySnapshot | null>;
  save(snapshot: A11ySnapshot): Promise<SaveResult>;
  delete(id: string): Promise<void>;
  clear(): Promise<void>;
  /** Marks one snapshot as the named baseline (or none). */
  setBaseline(id: string | null): Promise<void>;
}

/**
 * Oldest-first eviction until both limits hold after adding `incomingBytes`. The baseline is evicted last.
 * Throws when a single snapshot can never fit.
 */
export function planRetention(existing: readonly SnapshotMeta[], incomingBytes: number, limits: RetentionLimits = DEFAULT_RETENTION): SnapshotMeta[] {
  if (incomingBytes > limits.maxBytes) {
    throw new SnapshotStorageError(
      'OVERSIZED',
      `This snapshot is ${(incomingBytes / 1048576).toFixed(1)} MiB, more than the ${(limits.maxBytes / 1048576).toFixed(0)} MiB history limit. It was not saved.`,
    );
  }
  const order = [...existing].sort((a, b) => Number(a.baseline) - Number(b.baseline) || a.savedAt - b.savedAt);
  let count = existing.length;
  let bytes = existing.reduce((n, m) => n + m.bytes, 0);
  const evict: SnapshotMeta[] = [];
  for (const m of order) {
    if (count + 1 <= limits.maxSnapshots && bytes + incomingBytes <= limits.maxBytes) break;
    evict.push(m);
    count--;
    bytes -= m.bytes;
  }
  return evict;
}

const sortMeta = (list: SnapshotMeta[]) => list.sort((a, b) => b.savedAt - a.savedAt);

export function createMemoryRepository(limits: RetentionLimits = DEFAULT_RETENTION): SnapshotRepository {
  const metas = new Map<string, SnapshotMeta>();
  const data = new Map<string, string>();
  return {
    async list() {
      return sortMeta([...metas.values()].map((m) => ({ ...m })));
    },
    async get(id) {
      const raw = data.get(id);
      return raw ? (JSON.parse(raw) as A11ySnapshot) : null;
    },
    async save(snapshot) {
      const bytes = snapshotBytes(snapshot);
      const evicted = planRetention([...metas.values()], bytes, limits);
      for (const m of evicted) {
        metas.delete(m.id);
        data.delete(m.id);
      }
      const meta = metaOf(snapshot, bytes);
      metas.set(meta.id, meta);
      data.set(meta.id, JSON.stringify(snapshot));
      return { meta, evicted };
    },
    async delete(id) {
      metas.delete(id);
      data.delete(id);
    },
    async clear() {
      metas.clear();
      data.clear();
    },
    async setBaseline(id) {
      for (const m of metas.values()) m.baseline = m.id === id;
    },
  };
}

const META = 'meta';
const DATA = 'data';

function req<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new DOMException('Transaction aborted', 'AbortError'));
    tx.onerror = () => reject(tx.error);
  });
}

function storageError(e: unknown): SnapshotStorageError {
  if (e instanceof SnapshotStorageError) return e;
  const name = (e as { name?: string } | null)?.name;
  if (name === 'QuotaExceededError') return new SnapshotStorageError('QUOTA', 'The browser refused to store more data (storage quota exceeded). Nothing was saved.');
  return new SnapshotStorageError('FAILED', `History storage failed: ${(e as Error)?.message ?? String(e)}`);
}

export function createIdbRepository(idb: IDBFactory | undefined = globalThis.indexedDB, dbName = 'storefront-xray-a11y', limits: RetentionLimits = DEFAULT_RETENTION): SnapshotRepository {
  let dbp: Promise<IDBDatabase> | null = null;
  const open = (): Promise<IDBDatabase> => {
    if (!idb) return Promise.reject(new SnapshotStorageError('UNAVAILABLE', 'IndexedDB is not available; snapshots cannot be saved.'));
    dbp ??= new Promise<IDBDatabase>((resolve, reject) => {
      const r = idb.open(dbName, 1);
      r.onupgradeneeded = () => {
        r.result.createObjectStore(META, { keyPath: 'id' });
        r.result.createObjectStore(DATA, { keyPath: 'id' });
      };
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
      r.onblocked = () => reject(new SnapshotStorageError('UNAVAILABLE', 'History storage is blocked by another panel instance.'));
    }).catch((e) => {
      dbp = null;
      throw storageError(e);
    });
    return dbp;
  };

  async function run<T>(mode: IDBTransactionMode, fn: (tx: IDBTransaction) => Promise<T>): Promise<T> {
    try {
      const db = await open();
      const tx = db.transaction([META, DATA], mode);
      const finished = done(tx);
      let out: T;
      try {
        out = await fn(tx);
      } catch (e) {
        try {
          tx.abort();
        } catch {
          /* already finished */
        }
        await finished.catch(() => {});
        throw e;
      }
      await finished;
      return out;
    } catch (e) {
      throw storageError(e);
    }
  }

  return {
    list: () => run('readonly', async (tx) => sortMeta(await req(tx.objectStore(META).getAll() as IDBRequest<SnapshotMeta[]>))),
    get: (id) =>
      run('readonly', async (tx) => {
        const row = (await req(tx.objectStore(DATA).get(id))) as { id: string; json: string } | undefined;
        return row ? (JSON.parse(row.json) as A11ySnapshot) : null;
      }),
    save: (snapshot) => {
      const json = JSON.stringify(snapshot);
      const bytes = new TextEncoder().encode(json).length;
      // Fail fast before opening a transaction.
      if (bytes > limits.maxBytes) return Promise.reject(planRetentionError(bytes, limits));
      return run('readwrite', async (tx) => {
        const metas = tx.objectStore(META);
        const data = tx.objectStore(DATA);
        const existing = (await req(metas.getAll())) as SnapshotMeta[];
        const evicted = planRetention(existing, bytes, limits);
        for (const m of evicted) {
          metas.delete(m.id);
          data.delete(m.id);
        }
        const meta = metaOf(snapshot, bytes);
        metas.put(meta);
        data.put({ id: meta.id, json });
        return { meta, evicted };
      });
    },
    delete: (id) =>
      run('readwrite', async (tx) => {
        tx.objectStore(META).delete(id);
        tx.objectStore(DATA).delete(id);
      }),
    clear: () =>
      run('readwrite', async (tx) => {
        tx.objectStore(META).clear();
        tx.objectStore(DATA).clear();
      }),
    setBaseline: (id) =>
      run('readwrite', async (tx) => {
        const metas = tx.objectStore(META);
        for (const m of (await req(metas.getAll())) as SnapshotMeta[]) {
          if (m.baseline !== (m.id === id)) metas.put({ ...m, baseline: m.id === id });
        }
      }),
  };
}

function planRetentionError(bytes: number, limits: RetentionLimits): SnapshotStorageError {
  try {
    planRetention([], bytes, limits);
  } catch (e) {
    return e as SnapshotStorageError;
  }
  return new SnapshotStorageError('OVERSIZED', 'Snapshot too large.');
}
