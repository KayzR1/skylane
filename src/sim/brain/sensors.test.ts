import { describe, expect, it } from 'vitest';
import { PROFILES, profileIndex } from '../profiles';
import { makeCtx } from '../testUtils';
import { ObsKind, Perception } from './perception';
import { SensorSystem } from './sensors';

const DELIVERY = profileIndex('delivery');
const HOBBY = profileIndex('hobbyist');

/** Observer at the origin (agent 0) plus targets at the given positions. */
function scene(targets: [number, number, number][], targetProfile = HOBBY) {
  const n = targets.length + 1;
  const ctx = makeCtx(n, 1, DELIVERY);
  const { s } = ctx;
  for (let i = 0; i < n; i++) {
    s.alive[i] = 1;
    s.uid[i] = 100 + i;
    s.profileId[i] = i === 0 ? DELIVERY : targetProfile;
  }
  s.pos[2] = 100;
  targets.forEach((p, k) => s.setVec(s.pos, k + 1, ...p));
  const sys = new SensorSystem(n);
  sys.beginTick(s, n);
  return { ctx, sys, n };
}

describe('sensors', () => {
  const range = PROFILES[DELIVERY].sensors.radarRange;

  it('radar only detects aircraft within range (3-D)', () => {
    const { ctx, sys } = scene([
      [range - 20, 0, 100], // in range
      [range + 20, 0, 100], // out of range horizontally
      [range * 0.8, 0, 100 + range * 0.7], // out of range in 3-D
    ]);
    const per = new Perception();
    const counts = [0, 0, 0, 0];
    for (let k = 0; k < 500; k++) {
      sys.sense(ctx, per);
      for (let q = 0; q < per.count; q++) counts[per.obs[q].truthSlot]++;
    }
    const p = PROFILES[DELIVERY].sensors.detectProb;
    expect(counts[1] / 500).toBeGreaterThan(p - 0.06);
    expect(counts[1] / 500).toBeLessThan(p + 0.06);
    expect(counts[2]).toBe(0);
    expect(counts[3]).toBe(0);
  });

  it('radar noise scales with the chaos multiplier', () => {
    const { ctx, sys } = scene([[100, 0, 100]]);
    const per = new Perception();
    const spread = (mult: number) => {
      ctx.world.config.sensorNoiseMult = mult;
      let sum = 0;
      let n = 0;
      for (let k = 0; k < 2000; k++) {
        sys.sense(ctx, per);
        for (let q = 0; q < per.count; q++) {
          sum += (per.obs[q].x - 100) ** 2;
          n++;
        }
      }
      return Math.sqrt(sum / n);
    };
    const std = PROFILES[DELIVERY].sensors.posNoiseStd;
    expect(spread(1)).toBeCloseTo(std, 0);
    expect(spread(3)).toBeCloseTo(3 * std, 0);
  });

  it('beacons arrive after the latency, within range, minus packet loss', () => {
    const { ctx, sys, n } = scene(
      [
        [500, 0, 100],
        [ctx0Range() + 100, 0, 100],
      ],
      DELIVERY,
    );
    const per = new Perception();
    ctx.world.config.packetLoss = 0;
    // Target 1 and 2 broadcast at t = 0.
    for (const i of [1, 2]) sys.broadcast({ ...ctx, i, profile: PROFILES[DELIVERY] });
    sys.sense(ctx, per); // t = 0: still in flight
    expect(per.count - countRadar(per)).toBe(0);
    ctx.world.time = ctx.world.config.beaconLatencySec + 0.01;
    sys.sense(ctx, per);
    const beacons = per.obs.slice(0, per.count).filter((o) => o.kind === ObsKind.Beacon);
    expect(beacons.map((o) => o.sourceId)).toEqual([101]); // 102 was out of beacon range
    expect(n).toBe(3);

    // Total packet loss: nothing gets through.
    ctx.world.config.packetLoss = 1;
    ctx.world.time = 10;
    sys.broadcast({ ...ctx, i: 1, profile: PROFILES[DELIVERY] });
    ctx.world.time = 11;
    sys.sense(ctx, per);
    expect(per.count - countRadar(per)).toBe(0);
  });
});

function ctx0Range() {
  return makeCtx().world.config.beaconRange;
}
function countRadar(per: Perception) {
  let n = 0;
  for (let q = 0; q < per.count; q++) if (per.obs[q].kind === ObsKind.Radar) n++;
  return n;
}
