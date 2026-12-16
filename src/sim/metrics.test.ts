import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG } from './config';
import { Engine, type SimObserver } from './engine';
import { ALL, F, Metrics, NF, SeparationMonitor, metricsCsv, p95, plannerGroup } from './metrics';
import { PLANNER_IDS, PROFILES } from './profiles';
import { SpatialHash } from './spatialHash';
import { AgentState, Event, Flag } from './state';

/** Two aircraft on scripted straight lines; returns LoS / near-miss counts. */
function encounter(
  a: (t: number) => [number, number, number],
  b: (t: number) => [number, number, number],
  seconds = 60,
): { los: number; nearMiss: number } {
  const s = new AgentState(4);
  const grid = new SpatialHash(4, 100, 64);
  const mon = new SeparationMonitor(4);
  for (const i of [0, 1]) {
    s.alive[i] = 1;
    s.uid[i] = i + 1;
    s.profileId[i] = i;
    s.flags[i] = 0;
  }
  const out = { los: 0, nearMiss: 0 };
  for (let t = 0; t <= seconds; t += 0.2) {
    s.pos.set(a(t), 0);
    s.pos.set(b(t), 3);
    grid.build(s.pos, 2, () => true);
    mon.update(s, 2, grid, DEFAULT_CONFIG, (k) => out[k]++);
  }
  // Move apart to close any open episode.
  s.pos.set([1e5, 0, 100], 3);
  grid.build(s.pos, 2, () => true);
  mon.update(s, 2, grid, DEFAULT_CONFIG, (k) => out[k]++);
  return out;
}

describe('separation metrics', () => {
  // Defaults: LoS = horizontal < 50 m AND vertical < 15 m, above 30 m AGL.
  it('head-on at the same altitude is one LoS, not a near miss', () => {
    const r = encounter((t) => [-600 + 20 * t, 0, 100], (t) => [600 - 20 * t, 0, 100]);
    expect(r).toEqual({ los: 1, nearMiss: 0 });
  });

  it('passing 70 m abeam is a near miss (inside 2×, outside 1×)', () => {
    const r = encounter((t) => [-600 + 20 * t, 0, 100], (t) => [600 - 20 * t, 70, 100]);
    expect(r).toEqual({ los: 0, nearMiss: 1 });
  });

  it('crossing directly overhead with 20 m vertical spacing is a near miss', () => {
    const r = encounter((t) => [-600 + 20 * t, 0, 100], (t) => [0, -600 + 20 * t, 120]);
    expect(r).toEqual({ los: 0, nearMiss: 1 });
  });

  it('passing 150 m abeam is nothing', () => {
    const r = encounter((t) => [-600 + 20 * t, 0, 100], (t) => [600 - 20 * t, 150, 100]);
    expect(r).toEqual({ los: 0, nearMiss: 0 });
  });

  it('ignores encounters below the separation floor', () => {
    const r = encounter((t) => [-600 + 20 * t, 0, 20], (t) => [600 - 20 * t, 0, 20]);
    expect(r).toEqual({ los: 0, nearMiss: 0 });
  });

  it('a pair that stays together is one episode; separating and rejoining is two', () => {
    const one = encounter(() => [0, 0, 100], () => [10, 0, 105]);
    expect(one).toEqual({ los: 1, nearMiss: 0 });
    const two = encounter(
      () => [0, 0, 100],
      (t) => [t < 20 || t > 40 ? 10 : 500, 0, 100],
    );
    expect(two).toEqual({ los: 2, nearMiss: 0 });
  });
});

describe('mission metrics', () => {
  it('extra distance % = (flown − ideal) / ideal over completed missions', () => {
    const e = new Engine({ seed: 12, count: 3, spawnMix: { delivery: 1 }, config: { malfunctionRate: 0 } });
    const m = new Metrics(e);
    let flown = 0;
    let ideal = 0;
    let done = 0;
    const spy: SimObserver = {
      agentUpdated(eng, i) {
        const s = eng.state;
        if (s.events[i] & Event.MissionEnd && s.missionOk[i]) {
          flown += s.missionDist[i];
          ideal += s.idealDist[i];
          done++;
        }
      },
    };
    e.observers.push(spy);
    for (let k = 0; k < 2400 * 10; k++) e.step();
    expect(done).toBeGreaterThanOrEqual(2);
    const v = m.history[m.history.length - 1].v;
    expect(v[ALL * NF + F.missionsCompleted]).toBe(done);
    expect(v[ALL * NF + F.extraDistPct]).toBeCloseTo((100 * (flown - ideal)) / ideal, 6);
    // Direct flight with a departure climb and pad offsets: a little over ideal.
    expect(v[ALL * NF + F.extraDistPct]).toBeGreaterThan(0);
    expect(v[ALL * NF + F.extraDistPct]).toBeLessThan(15);
    expect(v[ALL * NF + F.completionRate]).toBe(100);
  }, 30_000);

  it('emits one frame per sim second with active / airborne counts', () => {
    const e = new Engine({ seed: 1, count: 50 });
    const m = new Metrics(e);
    for (let k = 0; k < 100; k++) e.step();
    expect(m.history.map((f) => f.t)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    const v = m.history[9].v;
    expect(v[ALL * NF + F.active]).toBe(50);
    let air = 0;
    for (let i = 0; i < 50; i++) if (!(e.state.flags[i] & Flag.Grounded)) air++;
    expect(v[ALL * NF + F.airborne]).toBe(air);
  });
});

describe('metrics determinism', () => {
  function run(seed: number): string {
    const e = new Engine({ seed, count: 300 });
    const m = new Metrics(e);
    for (let k = 0; k < 180 * 10; k++) e.step();
    return m.csv();
  }

  it('same seed → identical metrics CSV', () => {
    const a = run(42);
    expect(a.split('\n').length).toBeGreaterThan(180);
    expect(run(42)).toBe(a);
    expect(run(43)).not.toBe(a);
  }, 60_000);

  it('attaching metrics does not change the simulation', () => {
    const a = new Engine({ seed: 9, count: 200 });
    const b = new Engine({ seed: 9, count: 200 });
    new Metrics(b);
    for (let k = 0; k < 600; k++) {
      a.step();
      b.step();
    }
    expect(Array.from(b.state.pos)).toEqual(Array.from(a.state.pos));
  });

  it('CSV has a header and one row per second per present group', () => {
    const e = new Engine({ seed: 3, count: 100, spawnMix: { delivery: 1, unauthorized: 1 } });
    const m = new Metrics(e);
    for (let k = 0; k < 50; k++) e.step();
    const lines = metricsCsv(m.history).trim().split('\n');
    expect(lines[0].startsWith('time_s,group,active,airborne')).toBe(true);
    // 5 s × (delivery, unauthorized, planner:orca, all)
    expect(lines.length).toBe(1 + 5 * 4);
    expect(lines.slice(1, 5).map((l) => l.split(',')[1])).toEqual(['delivery', 'unauthorized', 'planner:orca', 'all']);
    expect(lines[0]).toContain('losSensingMiss,losBeliefError,losPlanningFailure');
  });

  it('breaks every metric down by planner for cooperative aircraft', () => {
    const e = new Engine({ seed: 8, count: 120, spawnMix: { delivery: 1, hobbyist: 1 }, config: { cooperativePlanner: 'rules' } });
    const m = new Metrics(e);
    for (let k = 0; k < 600; k++) e.step();
    let v = m.history[m.history.length - 1].v;
    const del = PROFILES.findIndex((p) => p.id === 'delivery');
    const rules = plannerGroup(PLANNER_IDS.indexOf('rules'));
    const orca = plannerGroup(PLANNER_IDS.indexOf('orca'));
    // Hobbyists are non-cooperative: only delivery drones land in planner rows.
    for (const f of [F.active, F.airborne, F.missionsStarted, F.distanceKm]) {
      expect(v[rules * NF + f]).toBeCloseTo(v[del * NF + f], 6);
    }
    expect(v[orca * NF + F.active]).toBe(0);
    // Switch live: the counts move to the ORCA row.
    e.world.config.cooperativePlanner = 'orca';
    for (let k = 0; k < 20; k++) e.step();
    v = m.history[m.history.length - 1].v;
    expect(v[orca * NF + F.active]).toBe(v[del * NF + F.active]);
    expect(v[rules * NF + F.active]).toBe(0);
  });

  it('attributes each LoS to both aircraft (sensing miss / belief error / planning failure)', () => {
    // Non-cooperative traffic with no avoidance produces LoS quickly.
    const e = new Engine({ seed: 2, count: 400, spawnMix: { delivery: 1, unauthorized: 1, hobbyist: 1 }, config: { cooperativePlanner: 'rules' } });
    const m = new Metrics(e);
    for (let k = 0; k < 20 * 60 * 10; k++) e.step();
    const v = m.history[m.history.length - 1].v;
    const los = v[ALL * NF + F.los];
    const sm = v[ALL * NF + F.losSensingMiss];
    const be = v[ALL * NF + F.losBeliefError];
    const pf = v[ALL * NF + F.losPlanningFailure];
    expect(los).toBeGreaterThan(0);
    expect(sm + be + pf).toBe(2 * los);
    // Hobbyists carry no detect-and-avoid sensor and get no beacons from the
    // unauthorized type, so at least some attributions are sensing misses.
    expect(sm).toBeGreaterThan(0);
    expect(pf).toBeGreaterThan(0);
  }, 60_000);

  it('records time to delivery (mean and p95)', () => {
    const e = new Engine({ seed: 4, count: 40, spawnMix: { medical: 1 }, config: { malfunctionRate: 0 } });
    const m = new Metrics(e);
    const times: number[] = [];
    for (let k = 0; k < 40 * 60 * 10; k++) {
      e.step();
      // Independent tally from the raw events.
      const s = e.state;
      for (let i = 0; i < e.slotCount; i++) if (s.events[i] & Event.Delivered) times.push(e.world.time - e.world.dt - s.missionStart[i]); // observers see the pre-advance clock
    }
    const med = PROFILES.findIndex((p) => p.id === 'medical');
    const v = m.history[m.history.length - 1].v;
    expect(times.length).toBeGreaterThan(10);
    expect(v[med * NF + F.deliveries]).toBe(times.length);
    expect(v[med * NF + F.deliveryTimeMean]).toBeCloseTo(times.reduce((a, b) => a + b, 0) / times.length, 6);
    expect(v[med * NF + F.deliveryTimeP95]).toBeCloseTo(p95(times), 6);
    expect(v[med * NF + F.deliveryTimeP95]).toBeGreaterThanOrEqual(v[med * NF + F.deliveryTimeMean]);
    expect(p95([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20])).toBe(19);
  }, 60_000);
});
