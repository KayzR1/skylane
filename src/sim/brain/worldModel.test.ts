import { describe, expect, it } from 'vitest';
import { Rng } from '../rng';
import { makeCtx } from '../testUtils';
import { kfInit, kfPredict, kfUpdatePos } from './kalman';
import { ObsKind, Perception, UNKNOWN_PROFILE } from './perception';
import { MAX_TRACKS, TrackTable } from './tracks';
import { updateBelief } from './worldModel';

function radar(per: Perception, x: number, y: number, z: number, t: number, truth: number) {
  const o = per.push()!;
  Object.assign(o, { kind: ObsKind.Radar, sourceId: -1, x, y, z, vx: 0, vy: 0, vz: 0, profileId: UNKNOWN_PROFILE, time: t, truthSlot: truth });
}

describe('Kalman filter', () => {
  it('converges on a straight-line target under noise', () => {
    const rng = new Rng(1);
    const x = new Float64Array(6);
    const P = new Float64Array(9);
    const std = 10;
    const dt = 0.5;
    const v = [15, -8, 1];
    kfInit(x, P, 0, 0, 0, 0, 100, 0, 0, 0, std * std, 400);
    let posErr = 0;
    for (let k = 1; k <= 400; k++) {
      kfPredict(x, P, 0, 0, dt, 0.5);
      const t = k * dt;
      const truth = [v[0] * t, v[1] * t, 100 + v[2] * t];
      kfUpdatePos(x, P, 0, 0, truth[0] + rng.normal(0, std), truth[1] + rng.normal(0, std), truth[2] + rng.normal(0, std), std * std);
      if (k > 300) posErr += Math.hypot(x[0] - truth[0], x[1] - truth[1], x[2] - truth[2]) / 100;
    }
    // Velocity is recovered and position error is well below the raw sensor noise (~17 m in 3D).
    expect(Math.abs(x[3] - v[0])).toBeLessThan(1);
    expect(Math.abs(x[4] - v[1])).toBeLessThan(1);
    expect(Math.abs(x[5] - v[2])).toBeLessThan(1);
    expect(posErr).toBeLessThan(8);
    // Covariance stays symmetric-positive and shrinks well below R.
    expect(P[0]).toBeGreaterThan(0);
    expect(P[0]).toBeLessThan(std * std);
  });
});

describe('world model', () => {
  it('drops a track after the timeout', () => {
    const ctx = makeCtx(2);
    const tt = new TrackTable(2);
    const per = new Perception();
    radar(per, 100, 0, 50, 0, 1);
    updateBelief(ctx, tt, per, 5);
    expect(tt.active[0]).toBe(1);
    per.count = 0;
    ctx.world.time = ctx.world.config.trackTimeoutSec - 0.5;
    updateBelief(ctx, tt, per, 5);
    expect(tt.active[0]).toBe(1);
    ctx.world.time = ctx.world.config.trackTimeoutSec + 0.5;
    updateBelief(ctx, tt, per, 5);
    expect(tt.active[0]).toBe(0);
  });

  it('associates beacons by id', () => {
    const ctx = makeCtx(2);
    const tt = new TrackTable(2);
    const per = new Perception();
    for (let k = 0; k < 5; k++) {
      ctx.world.time = k * 0.5;
      per.count = 0;
      const o = per.push()!;
      Object.assign(o, { kind: ObsKind.Beacon, sourceId: 42, x: 10 * k, y: 0, z: 60, vx: 20, vy: 0, vz: 0, profileId: 5, time: ctx.world.time, truthSlot: 1 });
      updateBelief(ctx, tt, per, 5);
    }
    let n = 0;
    for (let k = 0; k < MAX_TRACKS; k++) n += tt.active[k];
    expect(n).toBe(1);
    expect(tt.sourceId[0]).toBe(42);
    expect(tt.profileId[0]).toBe(5);
    expect(tt.hits[0]).toBe(5);
  });

  it('keeps identities straight for two crossing targets', () => {
    const ctx = makeCtx(3);
    const tt = new TrackTable(3);
    const per = new Perception();
    const rng = new Rng(9);
    const std = 6;
    // Target A flies east, target B flies north; they cross at (0, 0) at t = 20 s
    // with a small altitude difference.
    const A = (t: number) => [-400 + 20 * t, 0, 80];
    const B = (t: number) => [0, -400 + 20 * t, 70];
    let mislabeled = 0;
    let steps = 0;
    for (let k = 0; k <= 80; k++) {
      const t = k * 0.5;
      ctx.world.time = t;
      per.count = 0;
      // Present observations in alternating order so association can't rely on order.
      const order = k % 2 ? [[A, 1], [B, 2]] : [[B, 2], [A, 1]];
      for (const [f, truth] of order as [typeof A, number][]) {
        const p = f(t);
        radar(per, p[0] + rng.normal(0, std), p[1] + rng.normal(0, std), p[2] + rng.normal(0, std / 3), t, truth);
      }
      updateBelief(ctx, tt, per, std);
      if (k < 4) continue; // let the tracks initialise velocity
      // Each track's truth must stay with the target it started on, and its
      // state must be near that target.
      for (let s = 0; s < MAX_TRACKS; s++) {
        if (!tt.active[s]) continue;
        const truth = tt.truthSlot[s];
        const p = (truth === 1 ? A : B)(t);
        const d = Math.hypot(tt.x[6 * s] - p[0], tt.x[6 * s + 1] - p[1]);
        if (d > 40) mislabeled++;
        steps++;
      }
    }
    let active = 0;
    for (let s = 0; s < MAX_TRACKS; s++) active += tt.active[s];
    expect(active).toBe(2);
    expect(steps).toBeGreaterThan(100);
    expect(mislabeled).toBe(0);
    // The two tracks ended on different targets.
    const truths = new Set<number>();
    for (let s = 0; s < MAX_TRACKS; s++) if (tt.active[s]) truths.add(tt.truthSlot[s]);
    expect(truths).toEqual(new Set([1, 2]));
  });
});
