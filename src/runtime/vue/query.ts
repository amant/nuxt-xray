import type { SearchMode } from '../../shared/protocol';

const MAX_ELEMENTS = 5000;
const OVERLAY_SELECTOR = '[data-vue-nuxt-inspector-overlay]';

export interface ElementQueryResult {
  elements: Element[];
  error?: string;
}

const toElement = (n: Node | null): Element | null => {
  if (!n) return null;
  if (n.nodeType === 1) return n as Element;
  if (n.nodeType === 2) return (n as Attr).ownerElement;
  return n.parentElement;
};

/** Finds page elements for the DOM-based search modes (tag, CSS selector, XPath, text content). */
export function queryElements(mode: Exclude<SearchMode, 'name'>, raw: string, doc: Document = document): ElementQueryResult {
  const q = raw.trim();
  const found = new Set<Element>();
  const add = (el: Element | null) => {
    if (el && found.size < MAX_ELEMENTS && !el.closest(OVERLAY_SELECTOR)) found.add(el);
  };
  try {
    switch (mode) {
      case 'tag': {
        const tag = q.replace(/^</, '').replace(/>$/, '').trim();
        if (!tag) break;
        for (const el of Array.from(doc.getElementsByTagName(tag))) add(el);
        break;
      }
      case 'css':
        for (const el of Array.from(doc.querySelectorAll(q))) add(el);
        break;
      case 'xpath': {
        const snap = doc.evaluate(q, doc, null, 7 /* ORDERED_NODE_SNAPSHOT_TYPE */, null);
        for (let i = 0; i < snap.snapshotLength; i++) add(toElement(snap.snapshotItem(i)));
        break;
      }
      case 'text': {
        const needle = q.toLowerCase();
        const walker = doc.createTreeWalker(doc.body ?? doc.documentElement, 4 /* SHOW_TEXT */);
        for (let n = walker.nextNode(); n; n = walker.nextNode()) {
          const parent = n.parentElement;
          if (!parent || /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/.test(parent.tagName)) continue;
          if ((n.nodeValue ?? '').toLowerCase().includes(needle)) add(parent);
        }
        break;
      }
    }
  } catch (e) {
    return { elements: [], error: `Invalid ${mode === 'css' ? 'CSS selector' : mode === 'xpath' ? 'XPath' : mode} query: ${(e as Error).message}` };
  }
  return { elements: [...found] };
}

export type QueryKind = 'name' | 'tag' | 'css' | 'xpath' | 'text';

export interface QueryPlan {
  /** Tried together; a component matches if any strategy matches it. */
  kinds: QueryKind[];
  value: string;
  /** Explicit prefix or XPath syntax: invalid queries are reported instead of silently falling back. */
  strict: boolean;
}

/**
 * Works out how to interpret a search string without a mode switch:
 * `//x` XPath, `"x"` text, `.a > b` / `#id` / `[attr]` CSS, a lone word name + tag, anything else CSS then text.
 * `css:`, `xpath:`, `tag:`, `text:` and `name:` prefixes force a mode.
 */
export function planQuery(raw: string): QueryPlan {
  const q = raw.trim();
  const prefixed = /^(name|tag|css|xpath|text):\s*(.*)$/is.exec(q);
  if (prefixed) return { kinds: [prefixed[1]!.toLowerCase() as QueryKind], value: prefixed[2]!, strict: true };
  if (/^[(\s]*\.{0,2}\/{1,2}/.test(q)) return { kinds: ['xpath'], value: q, strict: true };
  const quoted = /^(["'])(.*)\1$/s.exec(q);
  if (quoted) return { kinds: ['text'], value: quoted[2]!, strict: false };
  if (/^#?\d+$/.test(q)) return { kinds: ['name'], value: q, strict: false };
  if (/^<?[a-z][\w-]*>?$/i.test(q)) return { kinds: ['name', 'tag'], value: q, strict: false };
  if (/[.#[\]>+~:*,=]|\s/.test(q)) return { kinds: ['css'], value: q, strict: false };
  return { kinds: ['name'], value: q, strict: false };
}
