import { cluster, hierarchy, tree, type HierarchyNode } from 'd3-hierarchy';
import type { Layout, LayoutBounds, LayoutReply, LayoutRequest } from './layoutTypes';
import { createPhysics, type Physics } from './physics';

function forest(parents: Int32Array): HierarchyNode<number> {
  const root = hierarchy(-1);
  const nodes: HierarchyNode<number>[] = [];
  for (let i = 0; i < parents.length; i++) {
    const node = hierarchy(i);
    const parent = parents[i] === -1 ? root : nodes[parents[i]];
    if (!parent) throw new Error('Invalid TreeView parent index.');
    node.parent = parent;
    Object.assign(node, { depth: parent.depth + 1 });
    (parent.children ??= []).push(node);
    nodes.push(node);
  }
  root.eachAfter((node) => {
    if (node.parent) Object.assign(node.parent, { height: Math.max(node.parent.height, node.height + 1) });
  });
  return root;
}

export function staticLayout(parents: Int32Array, layout: Exclude<Layout, 'force'>): Float32Array {
  const root = forest(parents);
  const positions = new Float32Array(parents.length * 2);
  const points = layout === 'cluster'
    ? cluster<number>().nodeSize([30, 78])(root)
    : layout === 'tidy'
      ? tree<number>().nodeSize([28, 78])(root)
      : tree<number>().separation((a, b) => a.parent === b.parent ? 1 : 2.8).size([2 * Math.PI, 1])(root);
  const radii = [0];
  if (layout === 'radial') {
    const widths: number[] = [];
    points.eachBefore((node) => { widths[node.depth] = (widths[node.depth] ?? 0) + 1; });
    const singleRoot = points.children?.length === 1;
    for (let depth = 1; depth < widths.length; depth++) {
      radii[depth] = depth === 1 && singleRoot ? 0 : Math.max(radii[depth - 1] + (depth < 4 ? 84 : 68), widths[depth] * 4);
    }
  }
  points.eachBefore((node) => {
    const { data, depth, x, y } = node;
    if (data === -1) return;
    if (layout === 'radial') {
      // Bow sibling arcs toward their hub without compressing the gap between levels.
      const parent = node.parent;
      const bow = parent && parent.depth > 1 ? 14 * (1 - Math.cos(x - parent.x)) : 0;
      const radius = radii[depth] - bow;
      positions[2 * data] = radius * Math.sin(x + 0.65);
      positions[2 * data + 1] = radius * Math.cos(x + 0.65);
    } else {
      positions[2 * data] = x;
      positions[2 * data + 1] = -y;
    }
  });
  return positions;
}

export function boundsOf(positions: Float32Array): LayoutBounds {
  if (!positions.length) return [0, 0, 0, 0];
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let i = 0; i < positions.length; i += 2) {
    x0 = Math.min(x0, positions[i]);
    x1 = Math.max(x1, positions[i]);
    y0 = Math.min(y0, positions[i + 1]);
    y1 = Math.max(y1, positions[i + 1]);
  }
  return [x0, y0, x1, y1];
}

const FRAME_MS = 1000 / 60;
const SLOW_POST_MS = 100;

interface Job {
  id: number;
  physics: Physics;
  animate: boolean;
  bounds?: LayoutBounds;
  clock: number;
  posted: number;
}

export function createLayoutRunner(post: (reply: LayoutReply) => void) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let job: Job | undefined;

  const stop = () => {
    clearTimeout(timer);
    timer = undefined;
  };
  const publish = (current: Job, settled: boolean) => {
    current.posted = performance.now();
    post({ id: current.id, positions: current.physics.positions(), settled, bounds: current.bounds });
  };
  const fail = (id: number, error: unknown) => {
    stop();
    job = undefined;
    post({ id, error: error instanceof Error ? error.message : String(error) });
  };
  const tick = () => {
    timer = undefined;
    const current = job;
    if (!current) return;
    try {
      const started = performance.now();
      const frames = Math.min(3, Math.max(1, Math.round((started - current.clock) / FRAME_MS)));
      current.clock = started;
      let settled = false;
      for (let i = 0; i < frames && !settled; i++) settled = current.physics.step();
      const now = performance.now();
      if (settled || current.animate || now - current.posted >= SLOW_POST_MS) publish(current, settled);
      if (!settled) timer = setTimeout(tick, Math.max(0, FRAME_MS - (now - started)));
    } catch (error) {
      fail(current.id, error);
    }
  };
  const wake = () => {
    if (job && timer === undefined) {
      job.clock = performance.now();
      timer = setTimeout(tick, 0);
    }
  };

  return (request: LayoutRequest) => {
    if ('cancel' in request) {
      stop();
      job = undefined;
      return;
    }
    if ('drag' in request) {
      if (job?.id === request.id && job.animate) { job.physics.pin(request.drag, request.x, request.y); wake(); }
      return;
    }
    if ('release' in request) {
      if (job?.id === request.id) { job.physics.release(); wake(); }
      return;
    }
    stop();
    const { id, layout, parents, seed, animate } = request;
    try {
      const anchors = layout === 'force' ? undefined : staticLayout(parents, layout);
      const physics = createPhysics({ parents, anchors, seed });
      job = { id, physics, animate, bounds: anchors && boundsOf(anchors), clock: performance.now(), posted: 0 };
      if (anchors && !animate) {
        const { bounds } = job;
        job = undefined;
        post({ id, positions: anchors, settled: true, bounds });
        return;
      }
      publish(job, false);
      timer = setTimeout(tick, 0);
    } catch (error) {
      fail(id, error);
    }
  };
}
