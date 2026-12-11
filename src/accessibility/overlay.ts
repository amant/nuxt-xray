/**
 * Accessibility overlays: optional, non-interactive, aria-hidden and pointer-transparent boxes over
 * findings or the estimated tab order. They follow scrolling/resizing and are removed on mode change,
 * scans, lease expiry and disposal.
 */
import { A11Y_LIMITS, A11Y_OVERLAY_ATTR, type OverlayMode } from '../shared/accessibility-protocol';
import { createOverlayBox, createOverlayLabel, placeOverlayBox } from '../shared/dom-overlay';

export interface OverlayEntry {
  el: Element;
  /** Badge text (tab-order number); omitted for plain finding boxes. */
  label?: string;
  emphasis?: 'selected' | 'warning';
}

const STYLES = {
  targets: { background: 'rgba(220, 38, 38, 0.12)', outline: '2px solid #dc2626', badge: '#b91c1c' },
  'tab-order': { background: 'rgba(37, 99, 235, 0.08)', outline: '2px solid #2563eb', badge: '#1d4ed8' },
  selected: { background: 'rgba(29, 78, 216, 0.18)', outline: '3px solid #1d4ed8', badge: '#1d4ed8' },
  warning: { background: 'rgba(194, 65, 12, 0.12)', outline: '2px dashed #c2410c', badge: '#c2410c' },
} as const;

interface Drawn {
  el: Element;
  box: HTMLElement;
}

const raf: (cb: () => void) => unknown =
  typeof requestAnimationFrame === 'function' ? (cb) => requestAnimationFrame(cb) : (cb) => setTimeout(cb, 16);

export class OverlayManager {
  private container: HTMLElement | null = null;
  private drawn: Drawn[] = [];
  private pending = false;
  private currentMode: OverlayMode = 'none';

  private readonly onViewportChange = (): void => {
    if (this.pending) return;
    this.pending = true;
    raf(() => {
      this.pending = false;
      this.reposition();
    });
  };

  get mode(): OverlayMode {
    return this.currentMode;
  }

  get count(): number {
    return this.drawn.length;
  }

  /** Replaces all overlays. Elements that are disconnected or have no box are reported as missing. */
  show(mode: Exclude<OverlayMode, 'none'>, entries: OverlayEntry[]): { shown: number; capped: boolean; missing: number } {
    this.clear();
    const cap = A11Y_LIMITS.overlayIndicators;
    const container = document.createElement('div');
    container.setAttribute(A11Y_OVERLAY_ATTR, '');
    container.setAttribute('aria-hidden', 'true');
    Object.assign(container.style, { position: 'fixed', left: '0', top: '0', width: '0', height: '0', pointerEvents: 'none', zIndex: '2147483647' });

    let missing = 0;
    for (const entry of entries) {
      if (this.drawn.length >= cap) break;
      if (!entry.el.isConnected) {
        missing++;
        continue;
      }
      const rect = entry.el.getBoundingClientRect();
      if (!rect.width && !rect.height) {
        missing++;
        continue;
      }
      const style = STYLES[entry.emphasis ?? mode];
      const box = createOverlayBox(A11Y_OVERLAY_ATTR, style);
      placeOverlayBox(box, rect);
      if (entry.label) box.appendChild(createOverlayLabel(entry.label, rect, style.badge));
      container.appendChild(box);
      this.drawn.push({ el: entry.el, box });
    }
    const capped = entries.length - missing > this.drawn.length;
    if (this.drawn.length) {
      document.documentElement.appendChild(container);
      this.container = container;
      this.currentMode = mode;
      window.addEventListener('scroll', this.onViewportChange, { capture: true, passive: true });
      window.addEventListener('resize', this.onViewportChange, { passive: true });
    }
    return { shown: this.drawn.length, capped, missing };
  }

  reposition(): void {
    for (const d of this.drawn) placeOverlayBox(d.box, d.el.isConnected ? d.el.getBoundingClientRect() : null);
  }

  /** Removes overlays and listeners; returns whether anything was shown. */
  clear(): boolean {
    const had = !!this.container;
    window.removeEventListener('scroll', this.onViewportChange, { capture: true });
    window.removeEventListener('resize', this.onViewportChange);
    this.container?.remove();
    this.container = null;
    this.drawn = [];
    this.currentMode = 'none';
    return had;
  }
}
