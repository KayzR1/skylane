import { describe, expect, it } from 'vitest';
import { Engine } from './engine';
import { Flag } from './state';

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
    const e = new Engine({ seed: 7, count: 20 });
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
  });

  it('low battery preempts the mission and sends the drone home', () => {
    const e = new Engine({ seed: 3, count: 1 });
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
});
