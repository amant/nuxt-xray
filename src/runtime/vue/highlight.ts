import { resolveName } from './component';
import { rootNodes } from './walk';
import { createOverlayBox, createOverlayLabel, placeOverlayBox, scrollIntoViewInstant } from '../../shared/dom-overlay';

const OVERLAY_ATTR = 'data-vue-nuxt-inspector-overlay';

const MARGIN_BG = 'rgba(246, 178, 107, 0.45)';
const PADDING_BG = 'rgba(147, 196, 125, 0.45)';
const CONTENT_BG = 'rgba(111, 168, 220, 0.45)';

function px(v: string): number {
  return parseFloat(v) || 0;
}

export class Highlighter {
  private overlays: HTMLElement[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;

  clear(): void {
    clearTimeout(this.timer);
    for (const o of this.overlays) o.remove();
    this.overlays = [];
  }

  private add(rect: { left: number; top: number; width: number; height: number }, background: string, outline: string): HTMLElement {
    const box = createOverlayBox(OVERLAY_ATTR, { background, outline });
    placeOverlayBox(box, rect as DOMRectReadOnly);
    document.documentElement.appendChild(box);
    this.overlays.push(box);
    return box;
  }

  private value(host: HTMLElement, text: string, pos: { x: number; y: number }, color: string): void {
    const t = document.createElement('span');
    t.textContent = text;
    Object.assign(t.style, {
      position: 'absolute',
      left: `${pos.x}px`,
      top: `${pos.y}px`,
      transform: 'translate(-50%, -50%)',
      font: '10px/12px monospace',
      color,
      whiteSpace: 'nowrap',
      pointerEvents: 'none',
    });
    host.appendChild(t);
  }

  /** Tooltip with the element's selector, size, margin and padding, placed below (or above) the box. */
  private addInfo(
    el: Element,
    r: DOMRect,
    fmt: (n: number) => string,
    m: { t: number; r: number; b: number; l: number },
    pd: { t: number; r: number; b: number; l: number },
  ): void {
    const sides = (v: { t: number; r: number; b: number; l: number }) => [v.t, v.r, v.b, v.l].map(fmt).join(' ');
    const cls = typeof el.className === 'string' ? el.className.trim().split(/\s+/).filter(Boolean).slice(0, 2) : [];
    const selector = `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''}${cls.map((c) => `.${c}`).join('')}`;
    const tip = createOverlayBox(OVERLAY_ATTR, { background: '#1e1e1e', outline: '1px solid #42b883' });
    tip.style.width = 'max-content';
    tip.style.maxWidth = '360px';
    tip.style.padding = '4px 8px';
    tip.style.font = '11px/16px monospace';
    tip.style.color = '#fff';
    tip.style.whiteSpace = 'pre';
    tip.style.overflow = 'hidden';
    tip.textContent = `${selector}  ${fmt(r.width)} × ${fmt(r.height)}\nmargin   ${sides(m)}\npadding  ${sides(pd)}`;
    const below = r.bottom + m.b + 8 + 62 < window.innerHeight;
    tip.style.left = `${Math.max(0, r.left)}px`;
    tip.style.top = below ? `${r.bottom + m.b + 6}px` : `${Math.max(0, r.top - m.t - 6 - 62)}px`;
    document.documentElement.appendChild(tip);
    this.overlays.push(tip);
  }

  /** Draws margin, border+padding and content layers for one element (DevTools-style box model). */
  private drawElement(el: Element, label: string | null): boolean {
    const r = el.getBoundingClientRect();
    if (!r.width && !r.height) return false;
    const cs = getComputedStyle(el);
    const m = { t: px(cs.marginTop), r: px(cs.marginRight), b: px(cs.marginBottom), l: px(cs.marginLeft) };
    const bd = { t: px(cs.borderTopWidth), r: px(cs.borderRightWidth), b: px(cs.borderBottomWidth), l: px(cs.borderLeftWidth) };
    const pd = { t: px(cs.paddingTop), r: px(cs.paddingRight), b: px(cs.paddingBottom), l: px(cs.paddingLeft) };
    const bands: HTMLElement[] = [];
    if (m.t > 0 || m.r > 0 || m.b > 0 || m.l > 0) {
      // Margin is drawn as four bands around the border box so inner layers stay visible.
      const outer = { left: r.left - m.l, top: r.top - m.t, width: r.width + m.l + m.r, height: r.height + m.t + m.b };
      bands.push(this.add({ left: outer.left, top: outer.top, width: outer.width, height: Math.max(0, m.t) }, MARGIN_BG, 'none'));
      bands.push(this.add({ left: outer.left, top: r.bottom, width: outer.width, height: Math.max(0, m.b) }, MARGIN_BG, 'none'));
      bands.push(this.add({ left: outer.left, top: r.top, width: Math.max(0, m.l), height: r.height }, MARGIN_BG, 'none'));
      bands.push(this.add({ left: r.right, top: r.top, width: Math.max(0, m.r), height: r.height }, MARGIN_BG, 'none'));
    }
    const padBox = { left: r.left + bd.l, top: r.top + bd.t, width: Math.max(0, r.width - bd.l - bd.r), height: Math.max(0, r.height - bd.t - bd.b) };
    const content = {
      left: padBox.left + pd.l,
      top: padBox.top + pd.t,
      width: Math.max(0, padBox.width - pd.l - pd.r),
      height: Math.max(0, padBox.height - pd.t - pd.b),
    };
    const border = this.add(r, PADDING_BG, '2px solid #42b883');
    this.add(content, CONTENT_BG, 'none');
    const fmt = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));
    // Side values, shown only when the band is thick enough to hold them.
    if (pd.t >= 12) this.value(border, fmt(pd.t), { x: r.width / 2, y: bd.t + pd.t / 2 }, '#274e13');
    if (pd.b >= 12) this.value(border, fmt(pd.b), { x: r.width / 2, y: r.height - bd.b - pd.b / 2 }, '#274e13');
    if (pd.l >= 18) this.value(border, fmt(pd.l), { x: bd.l + pd.l / 2, y: r.height / 2 }, '#274e13');
    if (pd.r >= 18) this.value(border, fmt(pd.r), { x: r.width - bd.r - pd.r / 2, y: r.height / 2 }, '#274e13');
    if (bands.length && m.t >= 12) this.value(bands[0], fmt(m.t), { x: (r.width + m.l + m.r) / 2, y: m.t / 2 }, '#7f4a00');
    if (bands.length && m.b >= 12) this.value(bands[1], fmt(m.b), { x: (r.width + m.l + m.r) / 2, y: m.b / 2 }, '#7f4a00');
    if (bands.length && m.l >= 18) this.value(bands[2], fmt(m.l), { x: m.l / 2, y: r.height / 2 }, '#7f4a00');
    if (bands.length && m.r >= 18) this.value(bands[3], fmt(m.r), { x: m.r / 2, y: r.height / 2 }, '#7f4a00');
    if (label) {
      border.appendChild(createOverlayLabel(label, r, '#42b883'));
      this.addInfo(el, r, fmt, m, pd);
    }
    return true;
  }

  /** Draw box-model overlays over the component's root elements. Returns the number of elements drawn. */
  show(instance: any, scrollIntoView: boolean, persist = false): number {
    this.clear();
    const nodes = rootNodes(instance);
    const name = resolveName(instance).name;
    const els: Element[] = [];
    const push = (el: Element | null) => {
      if (!el?.isConnected || els.includes(el)) return;
      // `display: contents` elements have no box of their own; highlight their children instead.
      if (getComputedStyle(el).display === 'contents') for (const c of Array.from(el.children)) push(c);
      else els.push(el);
    };
    for (const { node } of nodes) push((node.nodeType === 1 ? node : node.parentElement) as Element | null);
    return this.draw(els, `<${name}>`, scrollIntoView, persist);
  }

  /** Draw box-model overlays over a single DOM element. Returns the number of elements drawn. */
  showElement(el: Element, scrollIntoView: boolean, persist = false): number {
    this.clear();
    if (!el.isConnected) return 0;
    return this.draw([el], `<${el.tagName.toLowerCase()}>`, scrollIntoView, persist);
  }

  private draw(els: Element[], label: string, scrollIntoView: boolean, persist: boolean): number {
    if (scrollIntoView && els[0]) scrollIntoViewInstant(els[0]);
    let drawn = 0;
    for (const el of els) if (this.drawElement(el, drawn === 0 ? label : null)) drawn++;
    // Overlays are temporary debugging aids; hover highlights persist until cleared by the panel.
    if (drawn && !persist) this.timer = setTimeout(() => this.clear(), 4000);
    return drawn;
  }
}

export function firstElementOf(instance: any): Element | null {
  for (const { node } of rootNodes(instance)) {
    const el = (node.nodeType === 1 ? node : node.parentElement) as Element | null;
    if (el?.isConnected) return el;
  }
  return null;
}
