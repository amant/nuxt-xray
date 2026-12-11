/**
 * CSS selector model shared by the page runtime (which describes an element) and the panel (which lets the
 * user toggle parts of the selector on and off). Pure functions only: no DOM access.
 */

export interface SelectorSegment {
  tag: string;
  id: string | null;
  classes: string[];
  /** First of `data-testid` / `data-test` / `data-cy` / `data-qa` found on the element. */
  testid: { attr: string; value: string } | null;
  /** 1-based `:nth-child` position among element siblings. */
  nth: number;
}

export interface SelectorModel {
  /** Outermost ancestor first, the element itself last. */
  segments: SelectorSegment[];
}

export interface SelectorOptions {
  tag: boolean;
  id: boolean;
  classes: boolean;
  /** Individual classes (of any segment) switched off even when `classes` is on. */
  disabledClasses: string[];
  testid: boolean;
  nth: boolean;
  /** Include the ancestor chain; when off only the element's own segment is used. */
  ancestors: boolean;
}

export function escapeIdent(value: string): string {
  return value.replace(/[^\w\u00a0-\uffff-]/g, (c) => `\\${c}`).replace(/^(-?)(\d)/, (_m, dash: string, d: string) => `${dash}\\3${d} `);
}

const escapeAttr = (v: string) => `"${v.replace(/["\\]/g, '\\$&').replace(/\n/g, '\\a ')}"`;

function segmentParts(s: SelectorSegment, o: SelectorOptions): string {
  let out = o.tag ? s.tag : '';
  if (o.id && s.id) out += `#${escapeIdent(s.id)}`;
  if (o.classes) for (const c of s.classes) if (!o.disabledClasses.includes(c)) out += `.${escapeIdent(c)}`;
  if (o.testid && s.testid) out += `[${s.testid.attr}=${escapeAttr(s.testid.value)}]`;
  if (o.nth) out += `:nth-child(${s.nth})`;
  return out;
}

/** Builds the selector for `model` honouring the toggles. Never returns an empty string. */
export function buildSelector(model: SelectorModel, o: SelectorOptions): string {
  const segs = o.ancestors ? model.segments : model.segments.slice(-1);
  let out = '';
  let gap = false;
  segs.forEach((s, i) => {
    const parts = segmentParts(s, o);
    const last = i === segs.length - 1;
    if (!parts && !last) {
      gap = true; // a skipped ancestor turns the following child combinator into a descendant one
      return;
    }
    const piece = parts || '*';
    out += out ? (gap ? ' ' : ' > ') + piece : piece;
    gap = false;
  });
  return out || '*';
}

export const DEFAULT_SELECTOR_OPTIONS: SelectorOptions = {
  tag: true,
  id: true,
  classes: true,
  disabledClasses: [],
  testid: true,
  nth: false,
  ancestors: false,
};
