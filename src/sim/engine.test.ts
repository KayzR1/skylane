import { describe, expect, it } from 'vitest';
import { Engine } from './engine';
import { PROFILES } from './profiles';
import { Flag } from './state';

const DELIVERY_ONLY = { delivery: 1 };
const UNAUTHORIZED_ONLY = { unauthorized: 1 };

function fingerprint(e: Engine): number {
  let h = 0;
  for (let i = 0; i < e.slotCount * 3; i++) h = (h * 31 + Math.round(e.state.pos[i] * 1000)) | 0;
  return h;
}

describe('engine', () => {
  it('spawns the requested number of agents', () => {
    const e = new Engine({ seed: 1, count: 200 });
    expect(e.count).toBe(200);
    e.setCount(50);
    expect(e.count).toBe(50);
    e.setCount(300);
    expect(e.count).toBe(300);
  });

  it('is deterministic for a given seed', () => {
    const a = new Engine({ seed: 42, count: 100 });
    const b = new Engine({ seed: 42, count: 100 });
    for (let k = 0; k < 600; k++) {
      a.step();
      b.step();
    }
    expect(fingerprint(a)).toBe(fingerprint(b));
    const c = new Engine({ seed: 43, count: 100 });
    for (let k = 0; k < 600; k++) c.step();
    expect(fingerprint(c)).not.toBe(fingerprint(a));
  });

  it('delivery drones complete full sorties', () => {
    const e = new Engine({ seed: 7, count: 20, spawnMix: DELIVERY_ONLY });
    const seen = new Set<string>();
    // ~3 hours of sim time.
    for (let k = 0; k < 3 * 3600 * 10; k++) {
      e.step();
      if (k % 10 === 0) seen.add(e.btPath(0).split(' > ').pop()!);
    }
    for (const phase of ['Preflight', 'Takeoff', 'Cruise', 'Descend', 'Drop', 'ReturnToDepot', 'Land', 'Recharge']) {
      expect(seen, phase).toContain(phase);
    }
    expect(e.stats.sorties).toBeGreaterThan(20);
    expect(e.stats.depletions).toBe(0);
  }, 30_000);

  it('low battery preempts the mission and sends the drone home', () => {
    const e = new Engine({ seed: 3, count: 1, spawnMix: DELIVERY_ONLY });
    // Fly until cruising, then drain the battery below reserve.
    let k = 0;
    while (!e.btPath(0).endsWith('Cruise') && k++ < 20_000) e.step();
    expect(e.btPath(0)).toBe('Root > Mission > Cruise');
    e.state.battery[0] = 0.1 * 1000;
    for (let j = 0; j < 10; j++) e.step();
    expect(e.btPath(0)).toBe('Root > BatteryInterrupt > ReturnToDepot');
    expect(e.state.flags[0] & Flag.Returning).toBeTruthy();
    while (!e.btPath(0).endsWith('Recharge') && k++ < 100_000) e.step();
    expect(e.state.pos[2]).toBe(0);
  });

  it('spawns roughly the requested share of each type', () => {
    const e = new Engine({ seed: 11, count: 2000, spawnMix: { delivery: 9, unauthorized: 1 } });
    let n = 0;
    for (let i = 0; i < e.slotCount; i++) if (PROFILES[e.state.profileId[i]].id === 'unauthorized') n++;
    expect(n).toBeGreaterThan(150);
    expect(n).toBeLessThan(250);
  });

  it('unauthorized drones fly full flights: transit, loiter near the objective, return', () => {
    const e = new Engine({ seed: 5, count: 20, spawnMix: UNAUTHORIZED_ONLY });
    const seen = new Set<string>();
    let loiterSamples = 0;
    let worstLoiterDist = 0;
    let maxAlt = 0;
    for (let k = 0; k < 3 * 3600 * 10; k++) {
      e.step();
      if (k % 10 !== 0) continue;
      for (let i = 0; i < e.slotCount; i++) {
        const leaf = e.btPath(i).split(' > ').pop()!;
        seen.add(leaf);
        maxAlt = Math.max(maxAlt, e.state.pos[3 * i + 2]);
        if (leaf === 'Loiter') {
          const s = e.state;
          const d = Math.hypot(s.pos[3 * i] - s.objective[3 * i], s.pos[3 * i + 1] - s.objective[3 * i + 1]);
          worstLoiterDist = Math.max(worstLoiterDist, d);
          loiterSamples++;
        }
      }
    }
    for (const phase of ['Preflight', 'Launch', 'Transit', 'Loiter', 'ReturnHome', 'Land', 'Rest']) {
      expect(seen, phase).toContain(phase);
    }
    expect(loiterSamples).toBeGreaterThan(100);
    expect(worstLoiterDist).toBeLessThan(700); // stays around the objective
    expect(maxAlt).toBeGreaterThan(120); // some break the legal ceiling
    expect(e.stats.sorties).toBeGreaterThan(10);
    expect(e.stats.depletions).toBe(0);
  });

  it('unauthorized drones launch from scattered random points', () => {
    const e = new Engine({ seed: 9, count: 50, spawnMix: UNAUTHORIZED_ONLY });
    const s = e.state;
    let nearDepot = 0;
    for (let i = 0; i < e.slotCount; i++) {
      const nearest = Math.min(...e.world.depots.map((d) => Math.hypot(d.x - s.pos[3 * i], d.y - s.pos[3 * i + 1])));
      if (nearest < 500) nearDepot++;
    }
    expect(nearDepot).toBeLessThan(5);
    const xs = Array.from({ length: 50 }, (_, i) => s.pos[3 * i]);
    expect(Math.max(...xs) - Math.min(...xs)).toBeGreaterThan(20_000);
  });
});
