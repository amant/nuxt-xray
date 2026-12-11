import type { Quadtree } from 'd3-quadtree';
import type { GraphNode } from '../../shared/protocol';

interface LabelView { x: number; y: number; scale: number }
const FONT = '11px ui-monospace, SFMono-Regular, Consolas, monospace';
const LIMIT = 96;

export function createLabels(canvas: HTMLCanvasElement) {
  const context = canvas.getContext('2d');
  if (!context) throw new Error('The graph label canvas is unavailable. Reopen TreeView to try again.');
  const ctx: CanvasRenderingContext2D = context;
  let width = 1;
  let height = 1;
  let ratio = 1;
  let hasLabels = false;
  const metrics = new Map<string, number>();
  const candidates = new Set<number>();
  const placed: { left: number; top: number; right: number; bottom: number }[] = [];

  function resize(w: number, h: number, dpr: number) {
    if (w === width && h === height && dpr === ratio) return;
    width = w;
    height = h;
    ratio = dpr;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.font = FONT;
    ctx.textBaseline = 'middle';
    hasLabels = false;
  }

  return {
    resize,
    draw(
      nodes: GraphNode[], positions: Float32Array, colors: string[], hubs: Float32Array,
      spatial: () => Quadtree<number>, view: LabelView, selected: number, radial: boolean,
      reserved: { left: number; top: number; right: number; bottom: number },
    ) {
      if (hasLabels) ctx.clearRect(0, 0, width, height);
      hasLabels = false;
      if (!positions.length) return;
      const count = positions.length / 2;
      candidates.clear();
      placed.length = 0;
      if (selected >= 0) candidates.add(selected);
      if (count <= 120) {
        for (let i = 0; i < count; i++) if (hubs[i]) candidates.add(i);
        for (let i = 0; i < count; i++) candidates.add(i);
      } else if (view.scale >= 0.38) {
        const index = spatial();
        // Sample the visible viewport, not the entire tree, even when nodes overlap.
        const cols = Math.min(12, Math.max(1, Math.floor(width / 85)));
        const rows = Math.min(8, Math.max(1, Math.floor(height / 46)));
        const stepX = width / cols, stepY = height / rows;
        for (let row = 0; row < rows; row++) {
          for (let col = 0; col < cols; col++) {
            const x = (col + 0.5) * stepX, y = (row + 0.5) * stepY;
            const i = index.find(view.x + (x - width / 2) / view.scale, view.y - (y - height / 2) / view.scale,
              Math.hypot(stepX, stepY) / (2 * view.scale));
            if (i !== undefined) candidates.add(i);
          }
        }
      }
      for (const i of candidates) {
        const node = nodes[i];
        if (!node || i >= count) continue;
        const px = positions[i * 2], py = positions[i * 2 + 1];
        const x = (px - view.x) * view.scale + width / 2;
        const y = (view.y - py) * view.scale + height / 2;
        if (x <= 0 || x >= width || y <= 36 || y >= height) continue;
        const name = node.label.replace(/^<([^<>]+)>$/, '$1');
        const text = name.length > 25 ? `${name.slice(0, 24)}…` : name;
        let size = metrics.get(text);
        if (size === undefined) {
          if (metrics.size >= 512) metrics.clear();
          metrics.set(text, size = Math.ceil(ctx.measureText(text).width));
        }
        const parent = node.parent;
        const preferLeft = radial ? (hubs[i] ? px > 0 : px < 0) : parent >= 0 && px < positions[parent * 2];
        for (const dx of preferLeft ? [-size - 10, 10] : [10, -size - 10]) {
          const left = Math.round(x + dx), top = Math.round(y - 7);
          const right = left + size, bottom = top + 14;
          const overlaps = (box: typeof reserved) => left - 3 < box.right && right + 3 > box.left &&
            top - 2 < box.bottom && bottom + 2 > box.top;
          if (left < 5 || right > width - 5 || overlaps(reserved) || placed.some(overlaps)) continue;
          ctx.fillStyle = i === selected ? '#e7f6ff' : colors[i];
          ctx.fillText(text, left, top + 7);
          hasLabels = true;
          placed.push({ left, top, right, bottom });
          break;
        }
        if (placed.length === LIMIT) break;
      }
    },
  };
}
