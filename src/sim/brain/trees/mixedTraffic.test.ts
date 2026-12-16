import { describe, expect, it } from 'vitest';
import { fenceAt } from '../../airspace';
import { Engine } from '../../engine';
import { Flag, Malfunction } from '../../state';

/** Run until `pred` holds or `maxSteps` pass; returns steps taken. */
function runUntil(e: Engine, pred: () => boolean, maxSteps: number): number {
  let k = 0;
  while (!pred() && k < maxSteps) {
    e.step();
    k++;
  }
  return k;
}

function phasesSeen(e: Engine, i: number, steps: number): Set<string> {
  const seen = new Set<string>();
  for (let k = 0; k < steps; k++) {
    e.step();
    if (k % 5 === 0) for (const p of e.btPath(i).split(' > ')) seen.add(p);
  }
  return seen;
}

describe('hobbyist brain', () => {
  it('flies a full session: launch, wander, return, land, rest', () => {
    const e = new Engine({ seed: 5, count: 1, spawnMix: { hobbyist: 1 }, config: { malfunctionRate: 0 } });
    const seen = phasesSeen(e, 0, 2 * 3600 * 10);
    for (const p of ['Preflight', 'Launch', 'Wander', 'ReturnHome', 'Land', 'Rest']) expect(seen, p).toContain(p);
    expect(e.state.sorties[0]).toBeGreaterThan(0);
  }, 30_000);

  it('stays low and close to its launch site', () => {
    const e = new Engine({ seed: 9, count: 30, spawnMix: { hobbyist: 1 }, config: { malfunctionRate: 0 } });
    const s = e.state;
    let maxZ = 0;
    for (let k = 0; k < 1800 * 10; k++) {
      e.step();
      for (let i = 0; i < 30; i++) maxZ = Math.max(maxZ, s.pos[3 * i + 2]);
    }
    expect(maxZ).toBeLessThan(125);
  }, 30_000);

  it('some sessions stray into a geofence', () => {
    const e = new Engine({ seed: 21, count: 200, spawnMix: { hobbyist: 1 }, config: { malfunctionRate: 0 } });
    const s = e.state;
    const strayers = new Set<number>();
    for (let k = 0; k < 3600 * 10; k++) {
      e.step();
      if (k % 50 === 0) {
        for (let i = 0; i < 200; i++) {
          if (s.pos[3 * i + 2] > 1 && fenceAt(e.world.fences, s.pos[3 * i], s.pos[3 * i + 1]) >= 0) strayers.add(s.uid[i]);
        }
      }
    }
    expect(strayers.size).toBeGreaterThan(0);
    expect(strayers.size).toBeLessThan(100);
  }, 60_000);
});

describe('heli brain', () => {
  it('flies hospital to hospital at medevac altitude', () => {
    const e = new Engine({ seed: 4, count: 1, spawnMix: { heli: 1 } });
    const s = e.state;
    runUntil(e, () => e.btPath(0).endsWith('Transit'), 3000 * 10);
    expect(e.btPath(0)).toBe('Root > Medevac > Transit');
    runUntil(e, () => e.btPath(0).endsWith('Transit') && s.pos[2] > 140, 600);
    expect(s.pos[2]).toBeGreaterThanOrEqual(149);
    expect(s.pos[2]).toBeLessThanOrEqual(301);
    runUntil(e, () => e.btPath(0).endsWith('Turnaround'), 3000 * 10);
    expect(e.btPath(0)).toBe('Root > Medevac > Turnaround');
    // Landed on a helipad.
    const onPad = e.world.helipads.some((p) => Math.hypot(p.x - s.pos[0], p.y - s.pos[1]) < 15);
    expect(onPad).toBe(true);
    expect(s.pos[2]).toBe(0);
  }, 30_000);

  it('is crewed: never rolls a malfunction', () => {
    const e = new Engine({ seed: 4, count: 20, spawnMix: { heli: 1 }, config: { malfunctionRate: 1 } });
    for (let k = 0; k < 1800 * 10; k++) e.step();
    for (let i = 0; i < 20; i++) expect(e.state.malfKind[i]).toBe(Malfunction.None);
  }, 30_000);
});

describe('malfunctions', () => {
  function cruisingDelivery(seed: number): Engine {
    const e = new Engine({ seed, count: 1, spawnMix: { delivery: 1 }, config: { malfunctionRate: 0 } });
    runUntil(e, () => e.btPath(0).endsWith('Cruise'), 20_000);
    expect(e.btPath(0)).toBe('Root > Mission > Cruise');
    return e;
  }

  it('lost link: hover 30 s, return home, land, recover', () => {
    const e = cruisingDelivery(3);
    const s = e.state;
    e.injectMalfunction(0, Malfunction.LostLink);
    runUntil(e, () => e.btPath(0).includes('Malfunction'), 50);
    expect(e.btPath(0)).toBe('Root > Malfunction > FailureMode > LostLink > HoverInPlace');
    expect(s.missionActive[0]).toBe(0);
    expect(s.missionOk[0]).toBe(0);
    const hoverSteps = runUntil(e, () => !e.btPath(0).endsWith('HoverInPlace'), 1000);
    expect(hoverSteps / 10).toBeGreaterThan(29);
    expect(hoverSteps / 10).toBeLessThan(31.5);
    expect(e.btPath(0)).toBe('Root > Malfunction > FailureMode > LostLink > ReturnHome');
    runUntil(e, () => e.btPath(0).endsWith('Recover'), 30_000);
    expect(s.pos[2]).toBe(0);
    const depot = e.world.depots.some((d) => Math.hypot(d.x - s.pos[0], d.y - s.pos[1]) < 200);
    expect(depot).toBe(true);
    const uid = s.uid[0];
    runUntil(e, () => s.uid[0] !== uid, 30_000);
    expect(e.stats.recoveries).toBe(1);
    expect(s.malfKind[0]).toBe(Malfunction.None);
  }, 30_000);

  it('flyaway: drifts on a fixed heading until the reserve, then autolands', () => {
    const e = cruisingDelivery(8);
    const s = e.state;
    e.injectMalfunction(0, Malfunction.Flyaway);
    runUntil(e, () => e.btPath(0).endsWith('Drift'), 50);
    expect(e.btPath(0)).toBe('Root > Malfunction > FailureMode > Flyaway > Drift');
    s.battery[0] = 0.3 * 1000; // shorten the drift
    runUntil(e, () => e.btPath(0).endsWith('Autoland'), 30_000);
    expect(s.battery[0] / 1000).toBeLessThanOrEqual(0.2 + 1e-9);
    runUntil(e, () => e.btPath(0).endsWith('Recover'), 30_000);
    expect(s.pos[2]).toBe(0);
    expect(s.flags[0] & Flag.Grounded).toBeTruthy();
    expect(e.stats.depletions).toBe(0);
  }, 30_000);

  it('malfunctionRate schedules failures on takeoff', () => {
    const e = new Engine({ seed: 2, count: 100, spawnMix: { delivery: 1 }, config: { malfunctionRate: 1 } });
    runUntil(e, () => false, 200 * 10);
    let scheduled = 0;
    for (let i = 0; i < 100; i++) if (e.state.malfKind[i] !== Malfunction.None) scheduled++;
    expect(scheduled).toBeGreaterThan(30);
  });
});
