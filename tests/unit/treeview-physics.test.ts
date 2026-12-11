import { describe, expect, it } from 'vitest';
import { staticLayout } from '../../src/panel/treeview/layout';
import { createPhysics } from '../../src/panel/treeview/physics';

const parents = Int32Array.of(-1, 0, 0, 1, 1, 2, 2, 5);
const anchors = staticLayout(parents, 'tidy');

function run(physics: ReturnType<typeof createPhysics>, limit = 2000) {
  let steps = 0;
  while (!physics.step() && ++steps < limit);
  return steps;
}

describe('TreeView physics', () => {
  it('springs from seeded positions past their anchors, then rests exactly on them', () => {
    const seed = new Float32Array(anchors.length).map((_, i) => anchors[i] + (i % 2 ? 90 : -90));
    const physics = createPhysics({ parents, anchors, seed });
    let crossed = false;
    let steps = 0;
    const side = Math.sign(seed[0] - anchors[0]);
    while (!physics.step() && ++steps < 2000) crossed ||= Math.sign(physics.positions()[0] - anchors[0]) === -side;
    expect(crossed).toBe(true);
    expect(steps).toBeLessThan(600);
    expect(physics.positions()).toEqual(anchors);
    expect(physics.asleep).toBe(true);
  });

  it('spawns unknown nodes at their parent and keeps known ones where they were', () => {
    const seed = new Float32Array(anchors.length).fill(NaN);
    seed.set([5, 6, 50, 60]);
    const positions = createPhysics({ parents, anchors, seed }).positions();
    expect([...positions.slice(0, 4)]).toEqual([5, 6, 50, 60]);
    expect(Math.hypot(positions[6] - 50, positions[7] - 60)).toBeLessThan(3);
  });

  it('pulls neighbours with a dragged node and springs them back on release', () => {
    const physics = createPhysics({ parents, anchors, seed: anchors });
    run(physics);
    const base = physics.positions();
    physics.pin(3, base[6] + 120, base[7] - 120);
    for (let i = 0; i < 60; i++) physics.step();
    const during = physics.positions();
    expect(Math.hypot(during[6] - base[6], during[7] - base[7])).toBeGreaterThan(60);
    expect(Math.hypot(during[2] - base[2], during[3] - base[3])).toBeGreaterThan(1);
    physics.release();
    expect(physics.asleep).toBe(false);
    run(physics);
    expect(physics.positions()).toEqual(base);
  });

  it('spreads a free graph with link springs and repulsion, then cools down deterministically', () => {
    const chain = Int32Array.from({ length: 60 }, (_, i) => (i === 0 ? -1 : Math.floor((i - 1) / 2)));
    const first = createPhysics({ parents: chain });
    const second = createPhysics({ parents: chain });
    expect(run(first)).toBeLessThan(600);
    run(second);
    const positions = first.positions();
    expect(positions).toEqual(second.positions());
    expect(positions.every(Number.isFinite)).toBe(true);
    const link = Math.hypot(positions[2] - positions[0], positions[3] - positions[1]);
    expect(link).toBeGreaterThan(10);
    expect(link).toBeLessThan(80);
    expect(new Set(Array.from({ length: 60 }, (_, i) => `${positions[i * 2].toFixed(1)},${positions[i * 2 + 1].toFixed(1)}`)).size).toBe(60);
  });

  it('rejects parents that do not precede their children', () => {
    expect(() => createPhysics({ parents: Int32Array.of(-1, 1) })).toThrow('parent index');
  });
});
