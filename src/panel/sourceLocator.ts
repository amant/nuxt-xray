import type { SourceHints } from '../shared/protocol';

/** The subset of `chrome.devtools.inspectedWindow.Resource` that the locator needs. */
export interface ResourceLike {
  url: string;
  getContent(cb: (content: string | null | undefined, encoding?: string) => void): void;
}

export type MatchKind = 'function' | 'file' | 'scopeId' | 'cssModule' | 'classToken';

export interface SourceMatch {
  url: string;
  kind: MatchKind;
  /** What was found, for display. */
  detail: string;
  /** 1-based, ready for `panels.openResource`. */
  line: number;
  column: number;
  score: number;
  isStyle: boolean;
}

const SKIP = /\.(png|jpe?g|gif|webp|avif|svg|ico|woff2?|ttf|otf|eot|mp4|webm|mp3|wasm|map|json)(\?|#|$)/i;
const STYLE = /\.css(\?|#|$)/i;
const MAX_CONTENT = 8_000_000;
const MIN_USEFUL_FN = 30;

export function isCandidateResource(url: string): boolean {
  return /^https?:/.test(url) && !SKIP.test(url);
}

function position(text: string, index: number): { line: number; column: number } {
  let line = 1;
  let last = -1;
  for (let i = text.indexOf('\n'); i !== -1 && i < index; i = text.indexOf('\n', i + 1)) {
    line++;
    last = i;
  }
  return { line, column: index - last };
}

function read(r: ResourceLike): Promise<string> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v: string) => {
      if (!done) {
        done = true;
        resolve(v);
      }
    };
    try {
      r.getContent((c) => finish(typeof c === 'string' && c.length <= MAX_CONTENT ? c : ''));
    } catch {
      finish('');
    }
    setTimeout(() => finish(''), 5000);
  });
}

/** Find every place in one resource that corresponds to a fingerprint. */
export function scanText(url: string, text: string, hints: SourceHints): SourceMatch[] {
  const out: SourceMatch[] = [];
  const isStyle = STYLE.test(url);
  const add = (kind: MatchKind, detail: string, index: number, score: number) => {
    out.push({ url, kind, detail, ...position(text, index), score, isStyle });
  };

  if (!isStyle) {
    for (const fn of hints.functions) {
      const i = text.indexOf(fn.text);
      if (i === -1) continue;
      const useful = fn.text.length >= MIN_USEFUL_FN;
      add('function', fn.label, i, (useful ? 100 : 45) - (fn.complete ? 0 : 5));
    }
    if (hints.file) {
      const i = text.indexOf(hints.file);
      if (i !== -1) add('file', hints.file, i, 80);
    }
  }
  if (hints.scopeId) {
    const i = text.indexOf(hints.scopeId);
    if (i !== -1) add('scopeId', hints.scopeId, i, isStyle ? 45 : 65);
  }
  for (const [mod, key, hashed] of hints.cssModules) {
    const i = text.indexOf(hashed);
    if (i !== -1) add('cssModule', `${mod}.${key} → ${hashed}`, i, isStyle ? 50 : 55);
  }
  for (const token of hints.classTokens) {
    const i = text.indexOf(token);
    if (i !== -1) add('classToken', token, i, isStyle ? 50 : 40);
  }
  return out;
}

export function hasFingerprints(h: SourceHints): boolean {
  return !!(h.functions.length || h.file || h.scopeId || h.cssModules.length || h.classTokens.length);
}

/** Search all loaded scripts and stylesheets for a component's fingerprints; best matches first. */
export async function locateSource(resources: ResourceLike[], hints: SourceHints): Promise<SourceMatch[]> {
  const candidates = resources.filter((r) => isCandidateResource(r.url));
  const all: SourceMatch[] = [];
  for (let i = 0; i < candidates.length; i += 8) {
    const batch = await Promise.all(
      candidates.slice(i, i + 8).map(async (r) => scanText(r.url, await read(r), hints)),
    );
    for (const m of batch) all.push(...m);
  }
  // One row per resource and kind, keeping the earliest occurrence of the strongest evidence.
  const best = new Map<string, SourceMatch>();
  for (const m of all) {
    const k = `${m.url}|${m.kind}`;
    const cur = best.get(k);
    if (!cur || m.score > cur.score) best.set(k, m);
  }
  return [...best.values()].sort((a, b) => b.score - a.score || Number(a.isStyle) - Number(b.isStyle)).slice(0, 12);
}

/** The match to open automatically: the strongest evidence that lives in a script. */
export function primaryMatch(matches: SourceMatch[]): SourceMatch | null {
  return matches.find((m) => !m.isStyle) ?? matches[0] ?? null;
}
