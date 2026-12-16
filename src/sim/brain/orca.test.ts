import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG } from '../config';
import { DURHAM_ORIGIN, LocalFrame } from '../geo';
import { PROFILES, profileIndex } from '../profiles';
import { Rng } from '../rng';
import { AgentState, Flag } from '../state';
import type { AgentCtx, World } from '../world';
import { controllerStep } from './controller';
import { PLANE_STRIDE, clampReachable, orcaPlane, responsibility, solveOrca } from './orca';
import { UNKNOWN_PROFILE } from './perception';
import { PLANNERS, planDirect } from './planner';
import { MAX_TRACKS } from './tracks';

const DELIVERY = profileIndex('delivery');

/**
 * Minimal closed-loop harness with *perfect sensing*: every tick each agent's
 * track table holds every other agent's exact position and velocity (with a
 * tiny covariance) and its true profile, as if received by beacon.
 */
class Harness {
  readonly s: AgentState;
  readonly world: World;
  readonly ctx: AgentCtx;
  losPairs = new Set<string>();
  minDist = Infinity;

  constructor(
    readonly n: number,
    readonly planner: 'orca' | 'rules' = 'orca',
  ) {
    this.s = new AgentState(n);
    this.world = {
      dt: 0.1,
      thinkInterval: 0.5,
      time: 0,
      tick: 0,
      frame: new LocalFrame(DURHAM_ORIGIN),
      depots: [],
      fences: [],
      helipads: [],
    powerlines: [],
      rng: new Rng(1),
      config: { ...DEFAULT_CONFIG },
    };
    this.ctx = { s: this.s, i: 0, profile: PROFILES[DELIVERY], world: this.world };
  }

  /** Agent i at `from` heading for `to`, already cruising toward it. */
  add(i: number, from: [number, number, number], to: [number, number, number], pid = DELIVERY, speed?: number): void {
    const s = this.s;
    const p = PROFILES[pid];
    s.alive[i] = 1;
    s.uid[i] = i + 1;
    s.profileId[i] = pid;
    s.flags[i] = 0;
    s.battery[i] = p.airframe.batteryWh;
    s.setVec(s.pos, i, ...from);
    s.setVec(s.target, i, ...to);
    const sp = speed ?? p.mission.cruiseSpeed;
    s.targetSpeed[i] = sp;
    const d = Math.hypot(to[0] - from[0], to[1] - from[1]);
    s.setVec(s.vel, i, ((to[0] - from[0]) / d) * sp, ((to[1] - from[1]) / d) * sp, 0);
    s.heading[i] = Math.atan2(to[0] - from[0], to[1] - from[1]);
  }

  private perfectTracks(): void {
    const s = this.s;
    const tt = s.tracks;
    for (let i = 0; i < this.n; i++) {
      // Like the real world model, keep the nearest MAX_TRACKS aircraft.
      const others = [];
      for (let j = 0; j < this.n; j++) {
        if (j === i || !s.alive[j]) continue;
        const d = (s.pos[3 * j] - s.pos[3 * i]) ** 2 + (s.pos[3 * j + 1] - s.pos[3 * i + 1]) ** 2 + (s.pos[3 * j + 2] - s.pos[3 * i + 2]) ** 2;
        others.push([d, j]);
      }
      others.sort((x, y) => x[0] - y[0]);
      let q = 0;
      for (const [, j] of others.slice(0, MAX_TRACKS)) {
        const t = i * MAX_TRACKS + q++;
        tt.active[t] = 1;
        tt.profileId[t] = s.profileId[j];
        tt.status[t] = s.flags[j] & Flag.HoldingPosition ? 1 : 0;
        tt.stateTime[t] = this.world.time;
        for (let a = 0; a < 3; a++) {
          tt.x[6 * t + a] = s.pos[3 * j + a];
          tt.x[6 * t + 3 + a] = s.vel[3 * j + a];
        }
        for (let a = 0; a < 9; a++) tt.P[9 * t + a] = 0.01;
      }
      for (; q < MAX_TRACKS; q++) tt.active[i * MAX_TRACKS + q] = 0;
    }
  }

  step(): void {
    this.perfectTracks();
    const s = this.s;
    for (let i = 0; i < this.n; i++) {
      if (!s.alive[i]) continue;
      this.ctx.i = i;
      this.ctx.profile = PROFILES[s.profileId[i]];
      PLANNERS[this.planner](this.ctx);
      controllerStep(this.ctx, this.world.dt);
    }
    this.world.tick++;
    this.world.time = this.world.tick * this.world.dt;
    const H = this.world.config.sepHorizontal;
    const V = this.world.config.sepVertical;
    for (let i = 0; i < this.n; i++)
      for (let j = i + 1; j < this.n; j++) {
        const h = Math.hypot(s.pos[3 * i] - s.pos[3 * j], s.pos[3 * i + 1] - s.pos[3 * j + 1]);
        const v = Math.abs(s.pos[3 * i + 2] - s.pos[3 * j + 2]);
        this.minDist = Math.min(this.minDist, Math.hypot(h, v));
        if (h < H && v < V) this.losPairs.add(`${i}-${j}`);
      }
  }

  run(seconds: number): void {
    for (let k = 0; k < seconds * 10; k++) this.step();
  }

  dist(i: number, p: [number, number, number]): number {
    const s = this.s;
    return Math.hypot(s.pos[3 * i] - p[0], s.pos[3 * i + 1] - p[1], s.pos[3 * i + 2] - p[2]);
  }
}

describe('ORCA half-spaces and LP', () => {
  const P = new Float64Array(16 * PLANE_STRIDE);
  const Q = new Float64Array(16 * PLANE_STRIDE);
  const out = new Float64Array(3);

  it('responsibility follows priority', () => {
    const del = PROFILES[DELIVERY];
    const med = profileIndex('medical');
    const hob = profileIndex('hobbyist');
    expect(responsibility(del.priority, DELIVERY, 0)).toBe(0.5);
    expect(responsibility(del.priority, med, 0)).toBe(1);
    expect(responsibility(del.priority, hob, 0)).toBe(1); // non-cooperative
    expect(responsibility(del.priority, UNKNOWN_PROFILE, 0)).toBe(1);
    expect(responsibility(PROFILES[med].priority, DELIVERY, 0)).toBe(0);
    expect(responsibility(PROFILES[med].priority, DELIVERY, 1)).toBe(1); // holding position
  });

  it('a 0.5/0.5 split is symmetric', () => {
    // A at origin flying +x at 20; B 200 m ahead (slightly offset) flying −x.
    const vA = [20, 0, 0];
    const vB = [-20, 0, 0];
    const rp = [200, 10, 0];
    expect(orcaPlane(P, 0, rp[0], rp[1], rp[2], vA[0] - vB[0], vA[1] - vB[1], 0, vA[0], vA[1], 0, 60, 12, 0.5, 0.5)).toBe(true);
    solveOrca(P, 1, 25, vA[0], vA[1], 0, out, Q);
    const dA = [out[0] - vA[0], out[1] - vA[1], out[2]];
    expect(orcaPlane(P, 0, -rp[0], -rp[1], -rp[2], vB[0] - vA[0], vB[1] - vA[1], 0, vB[0], vB[1], 0, 60, 12, 0.5, 0.5)).toBe(true);
    solveOrca(P, 1, 25, vB[0], vB[1], 0, out, Q);
    const dB = [out[0] - vB[0], out[1] - vB[1], out[2]];
    // Equal and opposite changes: each does half the work.
    for (let a = 0; a < 3; a++) expect(dA[a]).toBeCloseTo(-dB[a], 6);
    expect(Math.hypot(...dA)).toBeGreaterThan(0.1);
    // Together they exactly clear the obstacle boundary (classic ORCA).
    expect(orcaPlane(P, 0, rp[0], rp[1], rp[2], vA[0] - vB[0], vA[1] - vB[1], 0, vA[0], vA[1], 0, 60, 12, 0.5, 1)).toBe(true);
    const n = [P[3], P[4], P[5]];
    const u = [(P[0] - vA[0]) * 2, (P[1] - vA[1]) * 2, P[2] * 2];
    expect(Math.hypot(...u)).toBeGreaterThan(0);
    expect(n[0] * (dA[0] - dB[0]) + n[1] * (dA[1] - dB[1])).toBeGreaterThanOrEqual(-1e-6);
  });

  it('an infeasible LP returns a finite fallback velocity within the speed limit', () => {
    // Surrounded on all sides at close range: no velocity satisfies everything.
    let n = 0;
    for (let a = 0; a < 8; a++) {
      const ang = (a * Math.PI) / 4;
      const rx = Math.cos(ang) * 40;
      const ry = Math.sin(ang) * 40;
      expect(orcaPlane(P, n++, rx, ry, 0, -Math.cos(ang) * 10, -Math.sin(ang) * 10, 0, 0, 0, 0, 60, 10, 0.5, 1)).toBe(true);
    }
    for (const dz of [40, -40]) expect(orcaPlane(P, n++, 0, 0, dz, 0, 0, -Math.sign(dz) * 10, 0, 0, 0, 60, 10, 0.5, 1)).toBe(true);
    const feasible = solveOrca(P, n, 25, 20, 0, 0, out, Q);
    expect(feasible).toBe(false);
    for (const v of out) expect(Number.isFinite(v)).toBe(true);
    expect(Math.hypot(out[0], out[1], out[2])).toBeLessThanOrEqual(25 + 1e-6);
  });

  it('with no constraints the preferred velocity is returned (clipped to max speed)', () => {
    solveOrca(P, 0, 25, 10, 5, 1, out, Q);
    expect(Array.from(out)).toEqual([10, 5, 1]);
    solveOrca(P, 0, 25, 50, 0, 0, out, Q);
    expect(out[0]).toBeCloseTo(25, 9);
  });
});

describe('ORCA closed loop (perfect sensing)', () => {
  it('two agents head-on swap positions with no loss of separation', () => {
    const h = new Harness(2);
    const A: [number, number, number] = [-800, 0, 100];
    const B: [number, number, number] = [800, 0, 100];
    h.add(0, A, B);
    h.add(1, B, A);
    h.run(150);
    expect(h.losPairs.size).toBe(0);
    expect(h.dist(0, B)).toBeLessThan(10);
    expect(h.dist(1, A)).toBeLessThan(10);
  });

  it('a 90° crossing resolves with no loss of separation', () => {
    const h = new Harness(2);
    h.add(0, [-800, 0, 90], [800, 0, 90]);
    h.add(1, [0, -800, 90], [0, 800, 90]);
    h.run(150);
    expect(h.losPairs.size).toBe(0);
    expect(h.dist(0, [800, 0, 90])).toBeLessThan(10);
    expect(h.dist(1, [0, 800, 90])).toBeLessThan(10);
  });

  it('the head-on scenario is a real conflict without avoidance', () => {
    // Same geometry with aircraft that never yield: they lose separation.
    const hob = profileIndex('hobbyist');
    const h = new Harness(2, 'rules');
    h.add(0, [-800, 0, 100], [800, 0, 100], hob, 15);
    h.add(1, [800, 0, 100], [-800, 0, 100], hob, 15);
    h.run(120);
    expect(h.losPairs.size).toBe(1);
  });

  it('a lower-priority agent yields fully while the higher-priority one keeps its preferred velocity', () => {
    const med = profileIndex('medical');
    const h = new Harness(2);
    h.add(0, [-800, 5, 100], [800, 5, 100], med, 20);
    h.add(1, [800, 0, 100], [-800, 0, 100], DELIVERY, 20);
    let medDeviation = 0;
    let delDeviation = 0;
    for (let k = 0; k < 1500; k++) {
      // Preferred velocities before planning.
      h.ctx.i = 0;
      h.ctx.profile = PROFILES[med];
      planDirect(h.ctx);
      const p0 = [h.s.desiredVel[0], h.s.desiredVel[1], h.s.desiredVel[2]];
      h.ctx.i = 1;
      h.ctx.profile = PROFILES[DELIVERY];
      planDirect(h.ctx);
      const p1 = [h.s.desiredVel[3], h.s.desiredVel[4], h.s.desiredVel[5]];
      h.step();
      // After step, desiredVel holds the ORCA output of this tick.
      medDeviation = Math.max(medDeviation, Math.hypot(h.s.desiredVel[0] - p0[0], h.s.desiredVel[1] - p0[1], h.s.desiredVel[2] - p0[2]));
      delDeviation = Math.max(delDeviation, Math.hypot(h.s.desiredVel[3] - p1[0], h.s.desiredVel[4] - p1[1], h.s.desiredVel[5] - p1[2]));
    }
    expect(h.losPairs.size).toBe(0);
    expect(medDeviation).toBeLessThan(1e-6); // ORCA never touched the medical drone
    expect(delDeviation).toBeGreaterThan(2); // the delivery drone did all the work
  });

  it('output never violates airframe limits', () => {
    const rng = new Rng(7);
    const h = new Harness(12);
    for (let i = 0; i < 12; i++) {
      const from: [number, number, number] = [rng.range(-400, 400), rng.range(-400, 400), rng.range(40, 120)];
      const to: [number, number, number] = [rng.range(-400, 400), rng.range(-400, 400), rng.range(40, 120)];
      h.add(i, from, to);
    }
    const af = PROFILES[DELIVERY].airframe;
    const T = h.world.thinkInterval;
    for (let k = 0; k < 600; k++) {
      h.step();
      for (let i = 0; i < 12; i++) {
        const k3 = 3 * i;
        const [vx, vy, vz] = [h.s.desiredVel[k3], h.s.desiredVel[k3 + 1], h.s.desiredVel[k3 + 2]];
        expect(Math.hypot(vx, vy)).toBeLessThanOrEqual(af.maxSpeed + 1e-6);
        expect(Math.abs(vz)).toBeLessThanOrEqual(af.maxClimbRate + 1e-6);
        expect(Math.hypot(h.s.vel[k3], h.s.vel[k3 + 1], h.s.vel[k3 + 2])).toBeLessThanOrEqual(af.maxSpeed + 1e-6);
      }
    }
    // The clamp alone: a wild request is pulled inside the reachable set.
    h.ctx.i = 0;
    h.ctx.profile = PROFILES[DELIVERY];
    h.s.setVec(h.s.vel, 0, 20, 0, 0);
    h.s.setVec(h.s.desiredVel, 0, -50, 50, 30);
    clampReachable(h.ctx);
    const dv = Math.hypot(h.s.desiredVel[0] - 20, h.s.desiredVel[1], h.s.desiredVel[2]);
    expect(dv).toBeLessThanOrEqual(af.maxAccel * T + 1e-6);
    const turn = Math.abs(Math.atan2(h.s.desiredVel[0], h.s.desiredVel[1]) - Math.atan2(20, 0));
    expect(turn).toBeLessThanOrEqual(af.maxTurnRate * T + 1e-6);
  });

  it('20-agent circle swap: zero losses of separation', () => {
    const N = 20;
    const R = 700;
    const h = new Harness(N);
    for (let i = 0; i < N; i++) {
      const a = (2 * Math.PI * i) / N;
      const from: [number, number, number] = [R * Math.cos(a), R * Math.sin(a), 100];
      h.add(i, from, [-from[0], -from[1], 100]);
    }
    h.run(240);
    expect(h.losPairs.size).toBe(0);
    for (let i = 0; i < N; i++) {
      const a = (2 * Math.PI * i) / N;
      expect(h.dist(i, [-R * Math.cos(a), -R * Math.sin(a), 100])).toBeLessThan(30);
    }
  }, 30_000);
});
