/**
 * Structural inventory (headings, landmarks, images, controls, forms, ARIA). DOM-derived inspection with
 * heuristic flags; it is not a native accessibility tree or a screen-reader transcript.
 */
import { isFocusable } from 'tabbable';
import { A11Y_LIMITS, type InventoryItem, type InventoryKind, type TargetRef } from '../shared/accessibility-protocol';
import { locatorFor } from './locator';
import { descriptionOf, inShadowRoot, isHidden, nameOf, rawAttributes, roleOf, walkFlatTree } from './semantics';

const LANDMARK_ROLES = new Set(['banner', 'navigation', 'main', 'complementary', 'contentinfo', 'search', 'form', 'region']);
const CONTROL_ROLES = new Set(['link', 'button', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'tab', 'treeitem']);
const FORM_ROLES = new Set([
  'textbox',
  'searchbox',
  'combobox',
  'listbox',
  'checkbox',
  'radio',
  'switch',
  'slider',
  'spinbutton',
]);
const IDREF_ATTRS = ['aria-labelledby', 'aria-describedby', 'aria-controls', 'aria-owns', 'aria-activedescendant', 'aria-details', 'aria-errormessage', 'for'];
const SECTIONING = 'article, aside, main, nav, section';

interface Candidate {
  el: Element;
  role: string | null;
}

/** Landmark role with HTML-AAM context rules that `getRole` does not apply. */
function landmarkRole(el: Element, role: string | null): string | null {
  if (!role || !LANDMARK_ROLES.has(role)) return null;
  if (el.hasAttribute('role')) return role;
  const tag = el.localName;
  if ((tag === 'header' || tag === 'footer') && el.parentElement?.closest(SECTIONING)) return null;
  // <section> and <form> are landmarks only when they have an accessible name.
  if ((tag === 'section' || tag === 'form') && !nameOf(el)) return null;
  return role;
}

function headingLevel(el: Element): number {
  const aria = Number.parseInt(el.getAttribute('aria-level') ?? '', 10);
  if (Number.isInteger(aria) && aria > 0) return aria;
  const m = /^h([1-6])$/.exec(el.localName);
  return m ? Number(m[1]) : 2;
}

const isDecorative = (el: Element, role: string | null): boolean =>
  role === 'presentation' || role === 'none' || (el.localName === 'img' && el.getAttribute('alt') === '');

function matches(kind: InventoryKind, el: Element, role: string | null): string | null | false {
  switch (kind) {
    case 'headings':
      return role === 'heading' ? role : false;
    case 'landmarks': {
      const r = landmarkRole(el, role);
      return r ?? false;
    }
    case 'images': {
      const tag = el.localName;
      if (tag === 'img' || tag === 'area' || role === 'img') return role;
      if (tag === 'input' && el.getAttribute('type') === 'image') return role;
      if (tag === 'svg' && !el.parentElement?.closest('svg')) return role;
      return false;
    }
    case 'controls':
      return role && CONTROL_ROLES.has(role) ? role : false;
    case 'forms':
      if (role && FORM_ROLES.has(role)) return role;
      return el.localName === 'fieldset' || el.localName === 'form' ? role : false;
    case 'aria':
      if (el.hasAttribute('role')) return role;
      for (const a of el.attributes) if (a.name.startsWith('aria-')) return role;
      return false;
  }
}

function brokenReference(el: Element): boolean {
  const root = el.getRootNode() as Document | ShadowRoot;
  for (const attr of IDREF_ATTRS) {
    if (attr === 'for' && el.localName !== 'label') continue;
    const v = el.getAttribute(attr);
    if (!v) continue;
    for (const id of v.trim().split(/\s+/)) if (id && !root.getElementById?.(id)) return true;
  }
  return false;
}

function hasLabelSource(el: Element): boolean {
  if (el.hasAttribute('aria-label') || el.hasAttribute('aria-labelledby') || el.hasAttribute('title')) return true;
  return ((el as HTMLInputElement).labels?.length ?? 0) > 0;
}

function flagsFor(kind: InventoryKind, el: Element, role: string | null, name: string, ctx: { prevLevel: number; level: number | null }): string[] {
  const flags: string[] = [];
  const decorative = isDecorative(el, role);
  const tabIndex = el.getAttribute('tabindex');
  switch (kind) {
    case 'headings':
      if (!name) flags.push('empty-name');
      if (ctx.level !== null && ctx.prevLevel > 0 && ctx.level > ctx.prevLevel + 1) flags.push('skipped-level');
      break;
    case 'landmarks':
      break;
    case 'images':
      if (decorative) flags.push('decorative');
      else if ((el.localName === 'img' || el.localName === 'area') && !el.hasAttribute('alt') && !name) flags.push('missing-alt');
      else if (!name && (role === 'img' || el.localName === 'input')) flags.push('empty-name');
      break;
    case 'controls':
      if (!name) flags.push('empty-name');
      if (tabIndex !== null && Number(tabIndex) > 0) flags.push('positive-tabindex');
      break;
    case 'forms':
      if (role && FORM_ROLES.has(role)) {
        // Browsers fall back to the placeholder as the name; flag that rather than a missing name.
        if (el.hasAttribute('placeholder') && !hasLabelSource(el)) flags.push('placeholder-only');
        else if (!name) flags.push('empty-name');
      }
      if (el.hasAttribute('required') || el.getAttribute('aria-required') === 'true') flags.push('required');
      if (el.getAttribute('aria-invalid') && el.getAttribute('aria-invalid') !== 'false') flags.push('invalid');
      break;
    case 'aria':
      if (brokenReference(el)) flags.push('broken-reference');
      if (el.getAttribute('aria-hidden') === 'true' && safeFocusable(el)) flags.push('aria-hidden-focusable');
      break;
  }
  return flags;
}

function safeFocusable(el: Element): boolean {
  try {
    return isFocusable(el, { displayCheck: 'none' });
  } catch {
    return false;
  }
}

export interface InventoryBuild {
  items: InventoryItem[];
  total: number;
  truncated: boolean;
}

export function buildInventory(
  kind: InventoryKind,
  root: Element,
  refFor: (el: Element) => TargetRef | null,
  limit: number = A11Y_LIMITS.inventoryItems,
): InventoryBuild {
  const candidates: Candidate[] = [];
  let total = 0;
  walkFlatTree(root, (el) => {
    const role = roleOf(el);
    const m = matches(kind, el, role);
    if (m === false) return;
    total++;
    if (candidates.length < limit) candidates.push({ el, role: kind === 'landmarks' ? m : role });
  });

  const items: InventoryItem[] = [];
  let prevLevel = 0;
  const landmarkCounts = new Map<string, number>();
  for (const { el, role } of candidates) {
    const name = nameOf(el);
    const level = kind === 'headings' ? headingLevel(el) : null;
    const hidden = isHidden(el);
    const flags = flagsFor(kind, el, role, name, { prevLevel, level });
    if (hidden) flags.push('hidden');
    if (level !== null && !hidden) prevLevel = level;
    if (kind === 'landmarks' && role) landmarkCounts.set(role, (landmarkCounts.get(role) ?? 0) + 1);
    items.push({
      target: refFor(el),
      locator: locatorFor(el),
      tag: el.localName,
      role,
      name,
      description: descriptionOf(el),
      level,
      attributes: rawAttributes(el),
      hidden,
      inShadowRoot: inShadowRoot(el),
      flags,
    });
  }
  if (kind === 'landmarks') {
    for (const item of items) {
      if (item.role && !item.name && (landmarkCounts.get(item.role) ?? 0) > 1) item.flags.push('unnamed-duplicate');
    }
  }
  return { items, total, truncated: total > items.length };
}
