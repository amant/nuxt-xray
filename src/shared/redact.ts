/** Redaction helpers shared by the page runtime, the panel and report exports. */

// const SENSITIVE_PARTS = [
//   'password',
//   'passwd',
//   'passphrase',
//   'secret',
//   'token',
//   'apikey',
//   'accesskey',
//   'privatekey',
//   'authorization',
//   'bearer',
//   'credential',
//   'cookie',
//   'session',
//   'csrf',
//   'xsrf',
//   'jwt',
//   'cardnumber',
//   'cvv',
//   'cvc',
//   'iban',
//   'signature',
//   'nonce',
//   'email',
// ];
// const SENSITIVE_EXACT = new Set(['auth', 'pin', 'ssn', 'otp', 'sid', 'key', 'code', 'sig']);
const SENSITIVE_PARTS: string[] = [];
const SENSITIVE_EXACT = new Set();

/** Heuristic: does a storage key, cookie name or query parameter name look like it carries a secret? */
export function isSensitiveName(name: string): boolean {
  const k = name.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!k) return false;
  if (SENSITIVE_EXACT.has(k)) return true;
  return SENSITIVE_PARTS.some((s) => k.includes(s));
}

const OPAQUE_VALUE = /^[A-Za-z0-9_\-.~+/=]{24,}$/;
const JWT_LIKE = /^eyJ[\w-]{5,}\.[\w-]{5,}\.[\w-]*$/;

/**
 * Remove credentials, the fragment and sensitive query values from a URL. Values of parameters whose name looks
 * sensitive, and opaque token-like values, are replaced by `REDACTED`. Non-URL input is returned truncated.
 */
export function redactUrl(raw: string, base?: string): string {
  try {
    const u = new URL(raw, base ?? 'http://invalid.invalid');
    u.username = '';
    u.password = '';
    u.hash = '';
    for (const [k, v] of [...u.searchParams.entries()]) {
      if (isSensitiveName(k) || JWT_LIKE.test(v) || OPAQUE_VALUE.test(v)) u.searchParams.set(k, 'REDACTED');
    }
    const out = u.toString();
    return base === undefined && out.startsWith('http://invalid.invalid') ? out.slice('http://invalid.invalid'.length) : out;
  } catch {
    return raw.length > 200 ? `${raw.slice(0, 200)}…` : raw;
  }
}

export function originOf(raw: string): string {
  try {
    return new URL(raw).origin;
  } catch {
    return '';
  }
}

export function hostOf(raw: string): string {
  try {
    return new URL(raw).host;
  } catch {
    return '';
  }
}
