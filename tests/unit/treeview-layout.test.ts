import { describe, expect, it, vi } from 'vitest';
import { createLayoutRunner, staticLayout } from '../../src/panel/treeview/layout';
import type { LayoutReply } from '../../src/panel/treeview/layoutTypes';

const parents = Int32Array.of(-1, 0, 0, 2, -1, 4);
const x = (positions: Float32Array, i: number) => positions[i * 2];
const y = (positions: Float32Array, i: number) => positions[i * 2 + 1];
const radius = (positions: Float32Array, i: number) => Math.hypot(x(positions, i), y(positions, i));

describe('TreeView layouts', () => {
  it('places equal Vue depths on equal radial rings and tidy rows without drawing a virtual root', () => {
    const radial = staticLayout(parents, 'radial');
    expect(radial).toHaveLength(parents.length * 2);
    expect(radius(radial, 0)).toBeCloseTo(radius(radial, 4));
    expect(radius(radial, 3)).toBeGreaterThan(radius(radial, 2));
    const tidy = staticLayout(parents, 'tidy');
    expect(y(tidy, 0)).toEqual(y(tidy, 4));
    expect(y(tidy, 1)).toEqual(y(tidy, 2));
    expect(x(tidy, 1)).toBeLessThan(x(tidy, 2));
    expect(y(tidy, 3)).toBeLessThan(y(tidy, 2));
  });

  it('aligns the cluster leaves even when they have different depths', () => {
    const positions = staticLayout(parents, 'cluster');
    expect(y(positions, 1)).toBe(y(positions, 3));
    expect(y(positions, 1)).toBe(y(positions, 5));
    expect(y(positions, 3)).toBeLessThan(y(positions, 2));
  });

  it('separates neighboring radial fans and bows their outer leaves toward their own hub', () => {
    const fans = Int32Array.of(-1, 0, 1, 1, 1, 0, 5, 5, 5);
    const positions = staticLayout(fans, 'radial');
    const angle = (i: number, j: number) => Math.acos(
      (x(positions, i) * x(positions, j) + y(positions, i) * y(positions, j)) /
      (radius(positions, i) * radius(positions, j)),
    );
    expect(angle(4, 6)).toBeGreaterThan(angle(2, 3));
    expect(radius(positions, 2)).toBeLessThan(radius(positions, 3));
    expect(radius(positions, 2)).toBeGreaterThan(radius(positions, 1));
  });

  it('handles a deep chain iteratively and rejects non-ancestral edges', () => {
    const chain = Int32Array.from({ length: 12_000 }, (_, i) => i - 1);
    expect(y(staticLayout(chain, 'tidy'), chain.length - 1)).toBeLessThan(-900_000);
    expect(() => staticLayout(Int32Array.of(-1, 1), 'radial')).toThrow('parent index');
  });

  it('cancels obsolete force jobs and publishes only the replacement layout', () => {
    vi.useFakeTimers();
    try {
      const replies: LayoutReply[] = [];
      const run = createLayoutRunner((reply) => replies.push(reply));
      run({ id: 1, layout: 'force', parents, animate: false });
      run({ id: 2, layout: 'cluster', parents, animate: false });
      vi.runAllTimers();
      expect(replies).toMatchObject([{ id: 1, settled: false }, { id: 2, settled: true }]);
      run({ id: 3, layout: 'force', parents, animate: false });
      run({ cancel: true });
      vi.runAllTimers();
      expect(replies).toHaveLength(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('streams animated frames, then wakes on drag and settles again', () => {
    vi.useFakeTimers();
    try {
      const replies: LayoutReply[] = [];
      const run = createLayoutRunner((reply) => replies.push(reply));
      run({ id: 1, layout: 'tidy', parents, animate: true, seed: new Float32Array(parents.length * 2) });
      vi.runAllTimers();
      const frames = replies.filter((reply): reply is Extract<LayoutReply, { positions: Float32Array }> => 'positions' in reply);
      expect(frames.length).toBeGreaterThan(10);
      expect(frames.slice(0, -1).every((frame) => !frame.settled)).toBe(true);
      expect(frames.at(-1)).toMatchObject({ settled: true, positions: staticLayout(parents, 'tidy') });
      expect(frames[0].bounds).toEqual(frames.at(-1)!.bounds);
      const count = replies.length;
      run({ id: 9, drag: 3, x: 0, y: 0 });
      vi.runAllTimers();
      expect(replies).toHaveLength(count);
      run({ id: 1, drag: 3, x: 200, y: 200 });
      vi.advanceTimersByTime(100);
      expect(replies.length).toBeGreaterThan(count);
      run({ id: 1, release: true });
      vi.runAllTimers();
      expect(replies.at(-1)).toMatchObject({ settled: true, positions: staticLayout(parents, 'tidy') });
    } finally {
      vi.useRealTimers();
    }
  });
});
