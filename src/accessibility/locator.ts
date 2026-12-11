import { A11Y_LIMITS, type Locator } from '../shared/accessibility-protocol';

const escapeIdent = (s: string): string =>
  typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
    ? CSS.escape(s)
    : s.replace(/^-?\d|[^\w-]/g, (c) => `\\${c.codePointAt(0)!.toString(16)} `);

type Root = Document | ShadowRoot;

function isUnique(root: Root, selector: string): boolean {
  try {
    return root.querySelectorAll(selector).length === 1;
  } catch {
    return false;
  }
}

function step(el: Element): string {
  const tag = el.localName;
  const parent = el.parentElement;
  if (!parent) return tag;
  let index = 0;
  let count = 0;
  for (const sib of parent.children) {
    if (sib.localName !== tag) continue;
    count++;
    if (sib === el) index = count;
  }
  return count > 1 ? `${tag}:nth-of-type(${index})` : tag;
}

/** Structural selector for `el`, unique within its own root (document or shadow root). */
function selectorWithin(el: Element, root: Root): string {
  if (el.id) {
    const sel = `#${escapeIdent(el.id)}`;
    if (isUnique(root, sel)) return sel;
  }
  const parts: string[] = [];
  // Inside a shadow root, top-level elements have no parent element, which ends the walk.
  for (let cur: Element | null = el; cur; cur = cur.parentElement) {
    if (cur !== el && cur.id) {
      const sel = `#${escapeIdent(cur.id)}`;
      if (isUnique(root, sel)) {
        parts.unshift(sel);
        break;
      }
    }
    parts.unshift(step(cur));
  }
  return parts.join(' > ');
}

/** Shadow-aware locator: one selector per root, outermost first (same shape as axe-core targets). */
export function locatorFor(el: Element): Locator {
  const segments: string[] = [];
  let node: Element = el;
  for (let i = 0; i < A11Y_LIMITS.locatorSegments; i++) {
    const root = node.getRootNode();
    segments.unshift(selectorWithin(node, root as Root));
    if (!(root instanceof ShadowRoot)) break;
    node = root.host;
  }
  return segments;
}

/** `true` when the element is inside a closed shadow root (unreachable for the engine). */
export function inClosedShadowRoot(el: Element): boolean {
  let node: Element = el;
  for (;;) {
    const root = node.getRootNode();
    if (!(root instanceof ShadowRoot)) return false;
    if (root.mode === 'closed') return true;
    node = root.host;
  }
}

/** Short human description such as `<button#buy.primary>`; no text content or attribute values. */
export function describeElement(el: Element): string {
  const id = el.id ? `#${el.id.slice(0, 40)}` : '';
  const cls = [...el.classList]
    .slice(0, 2)
    .map((c) => `.${c.slice(0, 30)}`)
    .join('');
  return `<${el.localName}${id}${cls}>`;
}
