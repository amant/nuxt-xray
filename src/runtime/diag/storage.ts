import type { CookieSummary, StorageEntrySize, StorageSummary, WebStorageSummary } from '../../shared/diag-protocol';
import { isSensitiveName } from '../../shared/redact';

const LARGEST = 10;
const MAX_KEYS = 5000;

/** localStorage / sessionStorage sizes are UTF-16 code units x 2 bytes (key + value), the in-memory string representation. */
function measureWebStorage(get: () => Storage): WebStorageSummary {
  let storage: Storage;
  try {
    storage = get();
  } catch (e) {
    return { available: false, keys: 0, totalBytes: 0, largest: [], error: e instanceof Error ? e.message : String(e) };
  }
  const sizes: StorageEntrySize[] = [];
  let total = 0;
  const n = Math.min(storage.length, MAX_KEYS);
  for (let i = 0; i < n; i++) {
    const key = storage.key(i);
    if (key === null) continue;
    const value = storage.getItem(key) ?? '';
    const bytes = (key.length + value.length) * 2;
    total += bytes;
    sizes.push({ key, redacted: false, bytes });
  }
  sizes.sort((a, b) => b.bytes - a.bytes);
  const largest = sizes.slice(0, LARGEST).map((s) => (isSensitiveName(s.key) ? { key: '[redacted]', redacted: true, bytes: s.bytes } : s));
  return { available: true, keys: storage.length, totalBytes: total, largest, error: null };
}

/** Only `document.cookie` is readable from the page: HttpOnly cookies are invisible here. Values are measured, never returned. */
export function measureCookies(raw: string): CookieSummary {
  const names: CookieSummary['names'] = [];
  let bytes = 0;
  const encoder = new TextEncoder();
  for (const part of raw.split(';')) {
    const piece = part.trim();
    if (!piece) continue;
    const eq = piece.indexOf('=');
    const name = eq === -1 ? piece : piece.slice(0, eq);
    const size = encoder.encode(piece).length;
    bytes += size;
    if (names.length < 200) {
      const redacted = isSensitiveName(name);
      names.push({ name: redacted ? '[redacted]' : name, redacted, bytes: size });
    }
  }
  names.sort((a, b) => b.bytes - a.bytes);
  return { visibleCount: raw.split(';').filter((p) => p.trim()).length, visibleBytes: bytes, names };
}

let quota: StorageSummary['quota'] = null;
let quotaPending = false;

function refreshQuota(): void {
  if (quotaPending || typeof navigator.storage?.estimate !== 'function') return;
  quotaPending = true;
  navigator.storage
    .estimate()
    .then((e) => {
      quota = { usage: e.usage ?? 0, quota: e.quota ?? 0 };
    })
    .catch(() => undefined)
    .finally(() => {
      quotaPending = false;
    });
}

export function summarizeStorage(): StorageSummary {
  refreshQuota();
  let cookie = '';
  try {
    cookie = document.cookie;
  } catch {
    /* cookies disabled / sandboxed */
  }
  return {
    t: Date.now(),
    origin: location.origin,
    localStorage: measureWebStorage(() => window.localStorage),
    sessionStorage: measureWebStorage(() => window.sessionStorage),
    cookies: measureCookies(cookie),
    quota,
    notes: [],
  };
}
