import { quadtree } from 'd3-quadtree';

export interface PhysicsInit {
  parents: Int32Array;
  /** Target positions (x, y per node). Without them the graph is free: repulsion plus link springs. */
  anchors?: Float32Array;
  /** Starting positions; NaN pairs are unknown nodes, which spawn next to their parent. */
  seed?: Float32Array;
}

const DAMPING = 0.9;
const FREE_DAMPING = 0.78;
const ANCHOR_STIFFNESS = 0.035;
const LINK_STIFFNESS = 0.1;
const LINK_LENGTH = 28;
const REPULSION = 4;
const REPULSION_RANGE = 180;
const THETA = 1.1;
const GRAVITY = 0.008;
const MAX_STEP = 40;
const MAX_FLING = 14;
const FOLLOW = 0.35;
const REST_SPEED = 0.04;
const REST_DISTANCE = 0.5;
const REST_STEPS = 8;
// After this many steps a free graph cools (forces fade out) and every graph gains friction, so each simulation comes to rest.
const COOL_AFTER = 120;
const COOLING = 0.97;

// d3-quadtree cells are either internal (four children, `length`) or leaves (`data`, chained by `next`).
interface Cell {
  length?: number;
  data?: number;
  next?: Cell;
  value: number;
  cx: number;
  cy: number;
  [child: number]: Cell | undefined;
}

export function createPhysics({ parents, anchors, seed }: PhysicsInit) {
  const count = parents.length;
  const x = new Float64Array(count);
  const y = new Float64Array(count);
  const px = new Float64Array(count);
  const py = new Float64Array(count);
  const ax = new Float64Array(count);
  const ay = new Float64Array(count);
  // Link-weighted mass: hubs move less than the leaves hanging off them.
  const mass = new Float64Array(count);
  const rest = new Float64Array(count);
  let jitterState = 1;
  const jiggle = () => {
    jitterState = (jitterState * 1664525 + 1013904223) >>> 0;
    return (jitterState / 4294967296 - 0.5) * 1e-3;
  };

  let linkCount = 0;
  for (let i = 0; i < count; i++) {
    const parent = parents[i];
    if (parent >= i) throw new Error('Invalid TreeView parent index.');
    if (parent >= 0) { linkCount++; mass[parent]++; mass[i]++; }
  }
  const from = new Int32Array(linkCount);
  const to = new Int32Array(linkCount);
  for (let i = 0, cursor = 0; i < count; i++) {
    if (parents[i] < 0) continue;
    from[cursor] = parents[i];
    to[cursor++] = i;
  }
  if (anchors) {
    for (let i = 0; i < linkCount; i++) {
      rest[i] = Math.hypot(anchors[to[i] * 2] - anchors[from[i] * 2], anchors[to[i] * 2 + 1] - anchors[from[i] * 2 + 1]);
    }
  } else rest.fill(LINK_LENGTH);

  for (let i = 0; i < count; i++) mass[i] = Math.max(1, mass[i]);

  for (let i = 0; i < count; i++) {
    const known = seed && Number.isFinite(seed[i * 2]) && Number.isFinite(seed[i * 2 + 1]);
    if (known) {
      x[i] = seed![i * 2];
      y[i] = seed![i * 2 + 1];
    } else if (parents[i] >= 0) {
      const angle = i * Math.PI * (3 - Math.sqrt(5));
      const reach = anchors ? 2 : LINK_LENGTH / 2;
      x[i] = x[parents[i]] + Math.cos(angle) * reach;
      y[i] = y[parents[i]] + Math.sin(angle) * reach;
    } else if (anchors) {
      x[i] = anchors[i * 2];
      y[i] = anchors[i * 2 + 1];
    } else {
      const radius = 10 * Math.sqrt(0.5 + i);
      const angle = i * Math.PI * (3 - Math.sqrt(5));
      x[i] = radius * Math.cos(angle);
      y[i] = radius * Math.sin(angle);
    }
    px[i] = x[i];
    py[i] = y[i];
  }

  // Rest tolerances follow the graph's size so a huge layout settles as quickly as a small one.
  let extent = 0;
  if (anchors) for (let i = 0; i < anchors.length; i++) extent = Math.max(extent, Math.abs(anchors[i]));
  const tolerance = Math.max(1, extent / 1000);
  // Springs to anchors are linear, so they stay stable at any distance; only free graphs need a speed limit.
  const speedLimit = anchors ? Infinity : MAX_STEP;

  let pinned = -1;
  let targetX = 0;
  let targetY = 0;
  let age = 0;
  let quiet = 0;
  let asleep = false;

  function repel() {
    const tree = quadtree<number>().x((i) => x[i]).y((i) => y[i]);
    tree.addAll(Array.from({ length: count }, (_, i) => i));
    tree.visitAfter((node) => {
      const cell = node as unknown as Cell;
      let value = 0, cx = 0, cy = 0;
      if (cell.length) {
        for (let q = 0; q < 4; q++) {
          const child = cell[q];
          if (child?.value) { value += child.value; cx += child.value * child.cx; cy += child.value * child.cy; }
        }
        cell.cx = cx / value;
        cell.cy = cy / value;
      } else {
        cell.cx = x[cell.data!];
        cell.cy = y[cell.data!];
        for (let leaf: Cell | undefined = cell; leaf; leaf = leaf.next) value++;
      }
      cell.value = value;
    });
    const reach = REPULSION_RANGE * REPULSION_RANGE;
    const openness = THETA * THETA;
    for (let i = 0; i < count; i++) {
      if (i === pinned) continue;
      const xi = x[i], yi = y[i];
      tree.visit((node, x0, _y0, x1) => {
        const cell = node as unknown as Cell;
        if (!cell.value) return true;
        const width = x1 - x0;
        if (cell.length) {
          const dx = cell.cx - xi, dy = cell.cy - yi;
          const distance = dx * dx + dy * dy;
          if (width * width / openness >= distance) return false;
          if (distance < reach) {
            const pull = REPULSION * cell.value / Math.max(distance, 16);
            ax[i] -= dx * pull;
            ay[i] -= dy * pull;
          }
          return true;
        }
        for (let leaf: Cell | undefined = cell; leaf; leaf = leaf.next) {
          if (leaf.data === i) continue;
          let dx = x[leaf.data!] - xi, dy = y[leaf.data!] - yi;
          if (dx === 0) dx = jiggle();
          if (dy === 0) dy = jiggle();
          const distance = dx * dx + dy * dy;
          if (distance >= reach) continue;
          const pull = REPULSION / Math.max(distance, 16);
          ax[i] -= dx * pull;
          ay[i] -= dy * pull;
        }
        return false;
      });
    }
  }

  function accelerate(temperature: number) {
    ax.fill(0);
    ay.fill(0);
    for (let i = 0; i < linkCount; i++) {
      const a = from[i], b = to[i];
      let dx = x[b] - x[a], dy = y[b] - y[a];
      let length = Math.hypot(dx, dy);
      if (length === 0) { dx = jiggle(); dy = jiggle(); length = Math.hypot(dx, dy); }
      const pull = LINK_STIFFNESS * (length - rest[i]) / length;
      ax[a] += dx * pull / mass[a];
      ay[a] += dy * pull / mass[a];
      ax[b] -= dx * pull / mass[b];
      ay[b] -= dy * pull / mass[b];
    }
    if (anchors) {
      for (let i = 0; i < count; i++) {
        ax[i] += (anchors[i * 2] - x[i]) * ANCHOR_STIFFNESS;
        ay[i] += (anchors[i * 2 + 1] - y[i]) * ANCHOR_STIFFNESS;
      }
    } else {
      for (let i = 0; i < count; i++) {
        ax[i] -= x[i] * GRAVITY;
        ay[i] -= y[i] * GRAVITY;
      }
      repel();
      for (let i = 0; i < count; i++) {
        ax[i] *= temperature;
        ay[i] *= temperature;
      }
    }
  }

  function wake() {
    asleep = false;
    quiet = 0;
    age = 0;
  }

  function release() {
    if (pinned < 0) return;
    // Keep the drag velocity (capped) so letting go flings the node and the tree springs back.
    const vx = x[pinned] - px[pinned], vy = y[pinned] - py[pinned];
    const speed = Math.hypot(vx, vy);
    const scale = speed > MAX_FLING ? MAX_FLING / speed : 1;
    px[pinned] = x[pinned] - vx * scale;
    py[pinned] = y[pinned] - vy * scale;
    pinned = -1;
    wake();
  }

  /** Advances one Verlet step and returns true once the graph is at rest. */
  function step(): boolean {
    if (asleep && pinned < 0) return true;
    const overtime = Math.max(0, age - COOL_AFTER);
    accelerate(pinned >= 0 ? 1 : COOLING ** overtime);
    const friction = (anchors ? DAMPING : FREE_DAMPING) - Math.min(0.45, overtime * 0.004);
    let fastest = 0;
    let farthest = 0;
    for (let i = 0; i < count; i++) {
      const previousX = x[i], previousY = y[i];
      if (i === pinned) {
        let dx = (targetX - x[i]) * FOLLOW, dy = (targetY - y[i]) * FOLLOW;
        const travel = Math.hypot(dx, dy);
        if (travel > MAX_STEP) { dx *= MAX_STEP / travel; dy *= MAX_STEP / travel; }
        x[i] += dx;
        y[i] += dy;
      } else {
        let vx = (x[i] - px[i]) * friction + ax[i];
        let vy = (y[i] - py[i]) * friction + ay[i];
        const speed = Math.hypot(vx, vy);
        if (speed > speedLimit) { vx *= speedLimit / speed; vy *= speedLimit / speed; }
        x[i] += vx;
        y[i] += vy;
        fastest = Math.max(fastest, Math.abs(vx) + Math.abs(vy));
        if (anchors) farthest = Math.max(farthest, Math.abs(anchors[i * 2] - x[i]) + Math.abs(anchors[i * 2 + 1] - y[i]));
      }
      px[i] = previousX;
      py[i] = previousY;
    }
    age++;
    if (pinned >= 0) { quiet = 0; return false; }
    quiet = fastest < REST_SPEED * tolerance && farthest < REST_DISTANCE * tolerance ? quiet + 1 : 0;
    if (quiet < REST_STEPS) return false;
    if (anchors) for (let i = 0; i < count; i++) { x[i] = anchors[i * 2]; y[i] = anchors[i * 2 + 1]; }
    px.set(x);
    py.set(y);
    asleep = true;
    return true;
  }

  return {
    step,
    pin(node: number, nextX: number, nextY: number) {
      if (node < 0 || node >= count) return;
      if (pinned !== node) {
        if (pinned >= 0) release();
        pinned = node;
        px[node] = x[node];
        py[node] = y[node];
      }
      targetX = nextX;
      targetY = nextY;
      wake();
    },
    release,
    positions() {
      const out = new Float32Array(count * 2);
      for (let i = 0; i < count; i++) {
        out[i * 2] = x[i];
        out[i * 2 + 1] = y[i];
      }
      return out;
    },
    get asleep() { return asleep && pinned < 0; },
  };
}

export type Physics = ReturnType<typeof createPhysics>;
