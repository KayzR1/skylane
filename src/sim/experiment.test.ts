import { describe, expect, it } from 'vitest';
import {
  aggregate,
  type ExperimentSpec,
  experimentCsv,
  expandRuns,
  Run,
  type RunResult,
  runOne,
  stat,
} from './experiment';
import { DEFAULT_SPAWN_MIX } from './profiles';

const base: ExperimentSpec = {
  planners: ['rules', 'orca'],
  seeds: 2,
  durationSec: 60,
  warmupSec: 30,
  count: 80,
  spawnMix: DEFAULT_SPAWN_MIX,
  sweep: { variable: 'sensorNoiseMult', values: [1, 3] },
};

const withoutTiming = ({ msPerTick: _ms, ...r }: RunResult) => r;

describe('experiment runner', () => {
  it('expands every planner × value × seed combination in a stable order', () => {
    const runs = expandRuns(base);
    expect(runs).toHaveLength(2 * 2 * 2);
    expect(runs[0]).toEqual({ planner: 'rules', value: 1, seed: 1 });
    expect(runs[1]).toEqual({ planner: 'rules', value: 1, seed: 2 });
    expect(runs[2]).toEqual({ planner: 'rules', value: 3, seed: 1 });
    expect(runs[7]).toEqual({ planner: 'orca', value: 3, seed: 2 });
  });

  it('is deterministic per seed, and seeds differ', () => {
    const spec = { ...base, count: 150, durationSec: 120 };
    const a = runOne(spec, { planner: 'orca', value: 1, seed: 7 });
    const b = runOne(spec, { planner: 'orca', value: 1, seed: 7 });
    const c = runOne(spec, { planner: 'orca', value: 1, seed: 8 });
    expect(withoutTiming(b)).toEqual(withoutTiming(a));
    expect(withoutTiming(c)).not.toEqual(withoutTiming(a));
  }, 60_000);

  it('chunked stepping gives the same result as one go', () => {
    const run = { planner: 'rules' as const, value: 2, seed: 3 };
    const whole = runOne(base, run);
    const r = new Run(base, run);
    let done = false;
    while (!done) done = r.step(137);
    expect(withoutTiming(r.result())).toEqual(withoutTiming(whole));
  }, 30_000);

  it('applies the swept variable and the planner to the run', () => {
    const noise = new Run(base, { planner: 'rules', value: 3, seed: 1 });
    expect(noise.engine.world.config.sensorNoiseMult).toBe(3);
    expect(noise.engine.world.config.cooperativePlanner).toBe('rules');
    expect(noise.engine.slotCount).toBe(80);
    const loss = new Run({ ...base, sweep: { variable: 'packetLoss', values: [0.5] } }, { planner: 'orca', value: 0.5, seed: 1 });
    expect(loss.engine.world.config.packetLoss).toBe(0.5);
    const count = new Run({ ...base, sweep: { variable: 'count', values: [33] } }, { planner: 'orca', value: 33, seed: 1 });
    expect(count.engine.slotCount).toBe(33);
    expect(count.totalTicks).toBe(900);
  });

  it('aggregates mean ± sample std and pools LoS attribution', () => {
    expect(stat([1, 2, 3, 4])).toEqual({ mean: 2.5, std: Math.sqrt(5 / 3), n: 4 });
    expect(stat([NaN, 5]).mean).toBe(5);
    const mk = (planner: 'rules' | 'orca', value: number, los: number, sm: number, pf: number): RunResult => ({
      planner,
      value,
      seed: 1,
      losPerMin: los,
      nearMissPerMin: 0,
      extraDistPct: 1,
      completionRate: 100,
      medDeliveryMean: NaN,
      medDeliveryP95: NaN,
      sensingMiss: sm,
      beliefError: 0,
      planningFailure: pf,
      msPerTick: 0,
    });
    const rows = aggregate([mk('rules', 1, 2, 1, 3), mk('rules', 1, 4, 3, 1), mk('orca', 1, 0, 0, 0)]);
    expect(rows).toHaveLength(2);
    expect(rows[0].losPerMin.mean).toBe(3);
    expect(rows[0].losPerMin.std).toBeCloseTo(Math.SQRT2, 9);
    expect(rows[0].attrib).toEqual({ sensingMiss: 0.5, beliefError: 0, planningFailure: 0.5, total: 8 });
    expect(rows[1].attrib.total).toBe(0);
    expect(Number.isNaN(rows[1].attrib.sensingMiss)).toBe(true);
    expect(Number.isNaN(rows[0].medDeliveryMean.mean)).toBe(true);
  });

  it('exports one CSV row per run, naming the swept variable', () => {
    const results = expandRuns({ ...base, seeds: 1, sweep: { variable: 'packetLoss', values: [0.2] } }).map((r) => ({
      ...r,
      losPerMin: 1.5,
      nearMissPerMin: 2,
      extraDistPct: NaN,
      completionRate: 100,
      medDeliveryMean: 300.123456,
      medDeliveryP95: 400,
      sensingMiss: 1,
      beliefError: 0,
      planningFailure: 2,
      msPerTick: 0.5,
    }));
    const lines = experimentCsv({ ...base, sweep: { variable: 'packetLoss', values: [0.2] } }, results).trim().split('\n');
    expect(lines[0].split(',').slice(0, 4)).toEqual(['planner', 'packetLoss', 'seed', 'losPerMin']);
    expect(lines).toHaveLength(3);
    expect(lines[1]).toBe('rules,0.2,1,1.5,2,,100,300.1235,400,1,0,2,0.5');
  });

  it('ORCA loses separation less often than the rules planner in dense mixed traffic', () => {
    const spec: ExperimentSpec = { ...base, count: 400, warmupSec: 240, durationSec: 240, seeds: 1, sweep: { variable: 'sensorNoiseMult', values: [1] } };
    const rules = runOne(spec, { planner: 'rules', value: 1, seed: 1 });
    const orca = runOne(spec, { planner: 'orca', value: 1, seed: 1 });
    expect(rules.losPerMin).toBeGreaterThan(0);
    expect(orca.losPerMin).toBeLessThan(rules.losPerMin);
  }, 120_000);
});
