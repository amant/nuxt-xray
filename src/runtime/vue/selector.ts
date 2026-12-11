import { buildSelector, DEFAULT_SELECTOR_OPTIONS, type SelectorModel, type SelectorOptions, type SelectorSegment } from '../../shared/selector';

const TEST_ATTRS = ['data-testid', 'data-test', 'data-cy', 'data-qa'];
const MAX_DEPTH = 12;
const MAX_CLASSES = 8;

function segmentOf(el: Element): SelectorSegment {
  let testid: SelectorSegment['testid'] = null;
  for (const attr of TEST_ATTRS) {
    const value = el.getAttribute(attr);
    if (value) {
      testid = { attr, value };
      break;
    }
  }
  let nth = 1;
  for (let s = el.previousElementSibling; s; s = s.previousElementSibling) nth++;
  return {
    tag: el.tagName.toLowerCase(),
    id: el.id || null,
    classes: Array.from(el.classList).slice(0, MAX_CLASSES),
    testid,
    nth,
  };
}

/** Describes `el` and its ancestors (up to `<html>`'s child, or the nearest ancestor with an id). */
export function selectorModel(el: Element): SelectorModel {
  const segments: SelectorSegment[] = [];
  for (let n: Element | null = el; n && n !== n.ownerDocument.documentElement && segments.length < MAX_DEPTH; n = n.parentElement) {
    const seg = segmentOf(n);
    segments.unshift(seg);
    if (n !== el && seg.id) break;
  }
  return { segments };
}

function uniqueFor(el: Element, selector: string): boolean {
  try {
    const found = el.ownerDocument.querySelectorAll(selector);
    return found.length === 1 && found[0] === el;
  } catch {
    return false;
  }
}

/** Picks the shortest toggle combination that matches only `el`; falls back to the full path. */
export function suggestOptions(el: Element, model: SelectorModel): SelectorOptions {
  const none: SelectorOptions = { ...DEFAULT_SELECTOR_OPTIONS, tag: false, id: false, classes: false, testid: false, nth: false, ancestors: false };
  const own = model.segments[model.segments.length - 1]!;
  const candidates: SelectorOptions[] = [];
  if (own.id) candidates.push({ ...none, id: true });
  if (own.testid) candidates.push({ ...none, testid: true });
  candidates.push({ ...none, tag: true, classes: true });
  candidates.push({ ...none, tag: true, classes: true, nth: true });
  candidates.push({ ...none, tag: true, classes: true, id: true, testid: true, ancestors: true });
  candidates.push({ ...none, tag: true, nth: true, id: true, ancestors: true });
  for (const c of candidates) if (uniqueFor(el, buildSelector(model, c))) return c;
  return candidates[candidates.length - 1]!;
}

export function countMatches(selector: string): { count: number; error?: string } {
  try {
    return { count: document.querySelectorAll(selector).length };
  } catch (e) {
    return { count: 0, error: (e as Error).message };
  }
}
