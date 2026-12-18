/**
 * Pairwise separation monitor. Call `update` periodically with the current
 * positions; it reports each loss of separation once per pair episode, and
 * each near-miss episode (inside 2x both thresholds, never a LoS) when it ends.
 */
import type { SimConfig } from './config';
import { Flag, type AgentState } from './state';
import type { SpatialHash } from './spatialHash';

/** Order-independent key for a pair of agent uids (exact in float64 while uids stay below 2^26). */
export const pairKey = (a: number, b: number): number => (a < b ? a * 67108864 + b : b * 67108864 + a);

type Episode = { los: boolean; ga: number; gb: number };

export class SeparationMonitor {
  private episodes = new Map<number, Episode>();
  private next = new Map<number, Episode>();
  private readonly buf: Int32Array;

  constructor(capacity: number) {
    this.buf = new Int32Array(capacity);
  }

  update(
    s: AgentState,
    n: number,
    grid: SpatialHash,
    cfg: Pick<SimConfig, 'sepHorizontal' | 'sepVertical' | 'sepMinAltitude'>,
    report: (kind: 'los' | 'nearMiss', ga: number, gb: number) => void,
  ): void {
    const H = cfg.sepHorizontal;
    const V = cfg.sepVertical;
    const zMin = cfg.sepMinAltitude;
    const cur = this.next;
    cur.clear();
    const prev = this.episodes;
    // The grid may be a tick old; pad the query radius for movement since.
    const R = 2 * H + 10;
    for (let i = 0; i < n; i++) {
      if (!s.alive[i] || s.flags[i] & Flag.Grounded) continue;
      const zi = s.pos[3 * i + 2];
      if (zi <= zMin) continue;
      const xi = s.pos[3 * i];
      const yi = s.pos[3 * i + 1];
      const m = grid.queryRadius(s.pos, xi, yi, R, this.buf);
      for (let q = 0; q < m; q++) {
        const j = this.buf[q];
        if (j <= i || !s.alive[j] || s.flags[j] & Flag.Grounded) continue;
        const zj = s.pos[3 * j + 2];
        if (zj <= zMin) continue;
        const dz = Math.abs(zj - zi);
        if (dz >= 2 * V) continue;
        const h = Math.hypot(s.pos[3 * j] - xi, s.pos[3 * j + 1] - yi);
        if (h >= 2 * H) continue;
        const key = pairKey(s.uid[i], s.uid[j]);
        let ep = prev.get(key);
        if (!ep) ep = { los: false, ga: s.profileId[i], gb: s.profileId[j] };
        if (h < H && dz < V && !ep.los) {
          ep.los = true;
          report('los', ep.ga, ep.gb);
        }
        cur.set(key, ep);
      }
    }
    for (const [key, ep] of prev) if (!ep.los && !cur.has(key)) report('nearMiss', ep.ga, ep.gb);
    this.episodes = cur;
    this.next = prev;
  }
}
