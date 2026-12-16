import { describe, expect, it } from 'vitest';
import { Rng } from './rng';
import { SpatialHash } from './spatialHash';

describe('SpatialHash', () => {
  it('returns exactly the brute-force neighbour set', () => {
    const rng = new Rng(3);
    const n = 3000;
    const pos = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      const [x, y] = rng.inDisc(20_000);
      pos[3 * i] = x;
      pos[3 * i + 1] = y;
    }
    // Include only even indices to exercise the filter.
    const grid = new SpatialHash(n, 500, 1024); // small table forces bucket collisions
    grid.build(pos, n, (i) => i % 2 === 0);
    const out = new Int32Array(n);
    for (let q = 0; q < 200; q++) {
      const [x, y] = rng.inDisc(20_000);
      const r = rng.range(50, 3000);
      const got = Array.from(out.subarray(0, grid.queryRadius(pos, x, y, r, out))).sort((a, b) => a - b);
      const want: number[] = [];
      for (let i = 0; i < n; i += 2) if (Math.hypot(pos[3 * i] - x, pos[3 * i + 1] - y) <= r) want.push(i);
      expect(got).toEqual(want);
    }
  });

  it('handles negative coordinates and an empty grid', () => {
    const pos = new Float32Array([-10, -10, 0, 10, 10, 0]);
    const grid = new SpatialHash(2, 500);
    grid.build(pos, 2, () => false);
    const out = new Int32Array(4);
    expect(grid.queryRadius(pos, 0, 0, 100, out)).toBe(0);
    grid.build(pos, 2, () => true);
    expect(grid.queryRadius(pos, 0, 0, 100, out)).toBe(2);
  });
});
