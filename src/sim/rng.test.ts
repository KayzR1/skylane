import { describe, expect, it } from 'vitest';
import { Rng } from './rng';

describe('Rng', () => {
  it('is deterministic for a given seed', () => {
    const a = new Rng(1234);
    const b = new Rng(1234);
    for (let i = 0; i < 1000; i++) expect(a.next()).toBe(b.next());
  });

  it('produces different streams for different seeds', () => {
    const a = new Rng(1);
    const b = new Rng(2);
    let same = 0;
    for (let i = 0; i < 100; i++) if (a.next() === b.next()) same++;
    expect(same).toBeLessThan(2);
  });

  it('stays within [0, 1) and is roughly uniform', () => {
    const r = new Rng(99);
    const bins = new Array(10).fill(0);
    for (let i = 0; i < 100_000; i++) {
      const x = r.next();
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThan(1);
      bins[Math.floor(x * 10)]++;
    }
    for (const b of bins) expect(Math.abs(b - 10_000)).toBeLessThan(500);
  });

  it('weighted() respects zero weights', () => {
    const r = new Rng(5);
    for (let i = 0; i < 1000; i++) expect(r.weighted([0, 1, 0])).toBe(1);
  });

  it('inDisc() stays within the radius', () => {
    const r = new Rng(5);
    for (let i = 0; i < 1000; i++) {
      const [x, y] = r.inDisc(100);
      expect(Math.hypot(x, y)).toBeLessThanOrEqual(100);
    }
  });
});
