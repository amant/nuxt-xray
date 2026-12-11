/**
 * Minimal page-overlay primitive shared by the Inspector highlighter and the accessibility overlays.
 * Boxes are fixed-position, aria-hidden, pointer-transparent and tagged with a marker attribute so
 * every X-Ray tool can exclude them.
 */

export interface BoxStyle {
  background: string;
  outline: string;
}

export function createOverlayBox(markerAttr: string, style: BoxStyle): HTMLElement {
  const box = document.createElement('div');
  box.setAttribute(markerAttr, '');
  box.setAttribute('aria-hidden', 'true');
  Object.assign(box.style, {
    position: 'fixed',
    background: style.background,
    outline: style.outline,
    pointerEvents: 'none',
    zIndex: '2147483647',
    boxSizing: 'border-box',
    margin: '0',
    padding: '0',
  });
  return box;
}

/** Positions `box` over `rect`; returns `false` (and hides the box) for an empty rectangle. */
export function placeOverlayBox(box: HTMLElement, rect: DOMRectReadOnly | null): boolean {
  if (!rect || (!rect.width && !rect.height)) {
    box.style.display = 'none';
    return false;
  }
  Object.assign(box.style, {
    display: '',
    left: `${rect.left}px`,
    top: `${rect.top}px`,
    width: `${rect.width}px`,
    height: `${rect.height}px`,
  });
  return true;
}

export function createOverlayLabel(text: string, rect: DOMRectReadOnly, color: string): HTMLElement {
  const label = document.createElement('span');
  label.textContent = text;
  Object.assign(label.style, {
    position: 'absolute',
    left: '0',
    top: rect.top > 20 ? '-20px' : '0',
    font: '11px/18px monospace',
    background: color,
    color: '#fff',
    padding: '0 6px',
    whiteSpace: 'nowrap',
  });
  return label;
}

/** Scrolls without smooth animation so overlays can be placed immediately afterwards. */
export function scrollIntoViewInstant(el: Element): void {
  try {
    el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' as ScrollBehavior });
  } catch {
    el.scrollIntoView();
  }
}
