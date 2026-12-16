import { describe, expect, it } from 'vitest';
import { fenceAt } from '../../airspace';
import { Engine } from '../../engine';
import { PROFILES } from '../../profiles';
import { Event, Flag, Malfunction } from '../../state';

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

describe('medical brain', () => {
  it('flies pad → dropoff → pad and raises Delivered at the dropoff', () => {
    const e = new Engine({ seed: 6, count: 1, spawnMix: { medical: 1 }, config: { malfunctionRate: 0 } });
    const s = e.state;
    const pad0 = [s.homePos[0], s.homePos[1]];
    const nearHospital = e.world.helipads.some((p) => Math.hypot(p.x - pad0[0], p.y - pad0[1]) < 300);
    expect(nearHospital).toBe(true);
    let delivered = -1;
    let deliveredAt: [number, number] = [0, 0];
    const seen = new Set<string>();
    for (let k = 0; k < 2 * 3600 * 10 && s.sorties[0] === 0; k++) {
      e.step();
      if (s.events[0] & Event.Delivered) {
        delivered = e.world.time - s.missionStart[0];
        deliveredAt = [s.pos[0], s.pos[1]];
      }
      if (k % 5 === 0) for (const p of e.btPath(0).split(' > ')) seen.add(p);
    }
    for (const p of ['Dispatch', 'Takeoff', 'Cruise', 'Descend', 'HandOver', 'ReturnToPad', 'Land', 'Turnaround']) {
      expect(seen, p).toContain(p);
    }
    expect(s.sorties[0]).toBe(1);
    expect(delivered).toBeGreaterThan(0);
    const legKm = Math.hypot(deliveredAt[0] - pad0[0], deliveredAt[1] - pad0[1]) / 1000;
    expect(legKm).toBeGreaterThan(2.9);
    expect(legKm).toBeLessThan(15.1);
    // Roughly a direct flight: leg at cruise speed plus climb/descent overheads.
    expect(delivered).toBeLessThan((legKm * 1000) / 28 + 120);
    // Home again, on its own pad.
    expect(Math.hypot(s.pos[0] - pad0[0], s.pos[1] - pad0[1])).toBeLessThan(10);
  }, 30_000);
});

describe('inspection brain', () => {
  it('flies to a powerline, scans along it while holding position, then returns', () => {
    const e = new Engine({ seed: 3, count: 1, spawnMix: { inspection: 1 }, config: { malfunctionRate: 0 } });
    const s = e.state;
    const seen = new Set<string>();
    let holdingTicks = 0;
    let maxScanSpeed = 0;
    let minLineDist = Infinity;
    let maxLineDistHolding = 0;
    const distToLines = (x: number, y: number) => {
      let best = Infinity;
      for (const ln of e.world.powerlines) {
        for (let q = 0; q < ln.legCount; q++) {
          const [x0, y0, x1, y1] = ln.legs.subarray(4 * q, 4 * q + 4);
          const dx = x1 - x0;
          const dy = y1 - y0;
          const t = Math.max(0, Math.min(1, ((x - x0) * dx + (y - y0) * dy) / (dx * dx + dy * dy)));
          best = Math.min(best, Math.hypot(x0 + t * dx - x, y0 + t * dy - y));
        }
      }
      return best;
    };
    for (let k = 0; k < 3 * 3600 * 10 && s.sorties[0] === 0; k++) {
      e.step();
      if (k % 5 === 0) for (const p of e.btPath(0).split(' > ')) seen.add(p);
      if (s.flags[0] & Flag.HoldingPosition) {
        holdingTicks++;
        maxScanSpeed = Math.max(maxScanSpeed, Math.hypot(s.vel[0], s.vel[1]));
        maxLineDistHolding = Math.max(maxLineDistHolding, distToLines(s.pos[0], s.pos[1]));
      }
      if (k % 50 === 0) minLineDist = Math.min(minLineDist, distToLines(s.pos[0], s.pos[1]));
    }
    for (const p of ['Preflight', 'Takeoff', 'TransitToAsset', 'DescendToWork', 'Scan', 'ReturnToDepot', 'Land', 'Recharge']) {
      expect(seen, p).toContain(p);
    }
    expect(s.sorties[0]).toBe(1);
    expect(holdingTicks / 10).toBeGreaterThan(2 * 200); // at least two legs' worth of scanning
    expect(maxScanSpeed).toBeLessThan(2.5);
    expect(maxLineDistHolding).toBeLessThan(10);
    expect(s.flags[0] & Flag.HoldingPosition).toBe(0);
    expect(minLineDist).toBeLessThan(5);
  }, 60_000);

  it('a holding inspection drone is routed around by ORCA delivery traffic', () => {
    const e = new Engine({
      seed: 11,
      count: 300,
      spawnMix: { delivery: 85, inspection: 15 },
      config: { malfunctionRate: 0, cooperativePlanner: 'orca' },
    });
    const s = e.state;
    // Closest 3-D approach of delivery traffic to a holding inspection drone.
    // ORCA keeps a sphere of radius = half of each safety margin (30 + 20 m);
    // allow 10 % for tracking noise. (Two inspection drones working the same
    // leg can meet at its ends; that is operator coordination, not routing.)
    const delivery = PROFILES.findIndex((p) => p.id === 'delivery');
    let minDist = Infinity;
    let holdingSeen = 0;
    for (let k = 0; k < 3600 * 10; k++) {
      e.step();
      if (k % 10 !== 0) continue;
      for (let a = 0; a < 300; a++) {
        if (!(s.flags[a] & Flag.HoldingPosition)) continue;
        holdingSeen++;
        for (let b = 0; b < 300; b++) {
          if (s.profileId[b] !== delivery || s.pos[3 * b + 2] < 30) continue;
          const d = Math.hypot(s.pos[3 * a] - s.pos[3 * b], s.pos[3 * a + 1] - s.pos[3 * b + 1], s.pos[3 * a + 2] - s.pos[3 * b + 2]);
          minDist = Math.min(minDist, d);
        }
      }
    }
    expect(holdingSeen).toBeGreaterThan(0);
    expect(minDist).toBeGreaterThan(45);
  }, 120_000);
});
