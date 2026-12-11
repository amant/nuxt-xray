/**
 * DOM-derived semantics shared by the inventory, tab-order and focus tools. Names and roles come from
 * `dom-accessibility-api`; they approximate, but are not, the browser's native accessibility tree.
 */
import { computeAccessibleDescription, computeAccessibleName, getRole, isInaccessible } from 'dom-accessibility-api';
import { XRAY_OVERLAY_SELECTORS } from '../shared/accessibility-protocol';

const NAME_CHARS = 300;
const OVERLAY_SELECTOR = XRAY_OVERLAY_SELECTORS.join(',');

// jsdom cannot compute pseudo-element styles and logs an error for every attempt.
const pseudoSupported = typeof navigator === 'undefined' || !/jsdom/i.test(navigator.userAgent);

const clip = (s: string, max: number): string => {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};

export function isOverlay(el: Element): boolean {
  return el.matches(OVERLAY_SELECTOR);
}

export function roleOf(el: Element): string | null {
  try {
    return getRole(el);
  } catch {
    return null;
  }
}

export function nameOf(el: Element): string {
  try {
    return clip(computeAccessibleName(el, { computedStyleSupportsPseudoElements: pseudoSupported }), NAME_CHARS);
  } catch {
    return '';
  }
}

export function descriptionOf(el: Element): string {
  try {
    return clip(computeAccessibleDescription(el, { computedStyleSupportsPseudoElements: pseudoSupported }), NAME_CHARS);
  } catch {
    return '';
  }
}

export function isHidden(el: Element): boolean {
  try {
    return isInaccessible(el);
  } catch {
    return false;
  }
}

export function inShadowRoot(el: Element): boolean {
  return el.getRootNode() instanceof ShadowRoot;
}

/** Flat-tree children: shadow content for hosts, assigned elements for slots, light children otherwise. */
function flatChildren(el: Element): Element[] {
  if (el.shadowRoot) return [...el.shadowRoot.children];
  if (el.localName === 'slot' && el.getRootNode() instanceof ShadowRoot) {
    const assigned = (el as HTMLSlotElement).assignedElements?.() ?? [];
    if (assigned.length) return assigned;
  }
  return [...el.children];
}

const WALK_LIMIT = 200_000;

/**
 * Visits `root` and its descendants in flat-tree (rendered) order across open shadow roots, skipping
 * X-Ray overlays. Each element is visited once; light children of a shadow host are reached through
 * the slot they are assigned to (unassigned ones are not rendered and are skipped).
 */
export function walkFlatTree(root: Element, visit: (el: Element) => void): void {
  const stack: Element[] = [root];
  const seen = new Set<Element>();
  let n = 0;
  while (stack.length && n++ < WALK_LIMIT) {
    const el = stack.pop()!;
    if (seen.has(el) || isOverlay(el)) continue;
    seen.add(el);
    visit(el);
    const kids = flatChildren(el);
    for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i]!);
  }
}

const ATTR_ALLOW = new Set([
  'id',
  'role',
  'alt',
  'title',
  'for',
  'type',
  'tabindex',
  'lang',
  'scope',
  'headers',
  'name',
  'required',
  'disabled',
  'readonly',
  'autocomplete',
  'placeholder',
  'inert',
  'hidden',
]);
const ATTR_VALUE_CHARS = 200;
const ATTR_MAX = 30;

/** Allowlisted raw attributes (never `value`, `href`, `src` or event handlers), bounded. */
export function rawAttributes(el: Element): Record<string, string> {
  const out: Record<string, string> = {};
  let n = 0;
  for (const a of el.attributes) {
    if (n >= ATTR_MAX) break;
    if (!ATTR_ALLOW.has(a.name) && !a.name.startsWith('aria-')) continue;
    out[a.name] = clip(a.value, ATTR_VALUE_CHARS);
    n++;
  }
  return out;
}
