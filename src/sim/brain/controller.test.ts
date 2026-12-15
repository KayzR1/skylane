import { describe, expect, it } from 'vitest';
import { wrapPi } from '../geo';
import { PROFILES } from '../profiles';
import { Rng } from '../rng';
import { makeCtx } from '../testUtils';
import { controllerStep } from './controller';

const DT = 0.1;
const EPS = 1e-4;

describe('controller', () => {
  for (let pid = 0; pid < PROFILES.length; pid++) {
    const p = PROFILES[pid];
    it(`never exceeds airframe limits: ${p.id}`, () => {
      const af = p.airframe;
      const ctx = makeCtx(1, 1, pid);
      const { s } = ctx;
      const rng = new Rng(100 + pid);
      s.battery[0] = af.batteryWh;

      for (let step = 0; step < 5000; step++) {
        // Change the command every so often, including wild requests far
        // beyond what the airframe can do.
        if (step % 37 === 0) {
          const big = af.maxSpeed * 3;
          s.setVec(s.desiredVel, 0, rng.range(-big, big), rng.range(-big, big), rng.range(-30, 30));
        }
        // Keep the aircraft well clear of the ground: touchdown is a contact
        // force, not thrust, and is covered by its own test below.
        s.pos[2] = 1000;
        const v0 = [s.vel[0], s.vel[1], s.vel[2]];
        const h0 = s.heading[0];
        controllerStep(ctx, DT);
        const v1 = [s.vel[0], s.vel[1], s.vel[2]];

        const accel = Math.hypot(v1[0] - v0[0], v1[1] - v0[1], v1[2] - v0[2]) / DT;
        expect(accel).toBeLessThanOrEqual(af.maxAccel + EPS);

        const turnRate = Math.abs(wrapPi(s.heading[0] - h0)) / DT;
        expect(turnRate).toBeLessThanOrEqual(af.maxTurnRate + EPS);

        expect(Math.abs(v1[2])).toBeLessThanOrEqual(af.maxClimbRate + EPS);
        expect(Math.hypot(v1[0], v1[1], v1[2])).toBeLessThanOrEqual(af.maxSpeed + EPS);
        expect(s.pos[2]).toBeGreaterThanOrEqual(0);
      }
    });
  }

  it('converges to a commanded velocity', () => {
    const ctx = makeCtx(1, 1, PROFILES.findIndex((p) => p.id === 'delivery'));
    const { s } = ctx;
    s.pos[2] = 50;
    s.battery[0] = 1000;
    s.setVec(s.desiredVel, 0, 10, 0, 0); // due east
    for (let k = 0; k < 200; k++) controllerStep(ctx, DT);
    expect(s.vel[0]).toBeCloseTo(10, 3);
    expect(Math.abs(s.vel[1])).toBeLessThan(1e-3);
    expect(s.heading[0]).toBeCloseTo(Math.PI / 2, 3);
  });

  it('keeps fixed-wing aircraft above stall speed in the air', () => {
    const pid = PROFILES.findIndex((p) => p.airframe.kind === 'fixedwing');
    const ctx = makeCtx(1, 1, pid);
    const { s } = ctx;
    s.pos[2] = 100;
    s.battery[0] = 500;
    s.setVec(s.vel, 0, 0, 20, 0);
    s.setVec(s.desiredVel, 0, 0, 0, 0); // asks to hover
    for (let k = 0; k < 300; k++) controllerStep(ctx, DT);
    expect(Math.hypot(s.vel[0], s.vel[1])).toBeCloseTo(PROFILES[pid].airframe.minSpeed, 2);
  });

  it('clamps altitude at the ground', () => {
    const ctx = makeCtx();
    const { s } = ctx;
    s.pos[2] = 0.5;
    s.battery[0] = 1e6;
    s.setVec(s.vel, 0, 0, 0, -5);
    s.setVec(s.desiredVel, 0, 0, 0, -5);
    for (let k = 0; k < 10; k++) controllerStep(ctx, DT);
    expect(s.pos[2]).toBe(0);
    expect(s.vel[2]).toBeGreaterThanOrEqual(0);
  });

  it('drains the battery by (baseW + perMpsW * speed) * dt / 3600', () => {
    const pid = PROFILES.findIndex((p) => p.id === 'delivery');
    const ctx = makeCtx(1, 1, pid);
    const { s } = ctx;
    const dm = PROFILES[pid].airframe.drainModel;
    s.pos[2] = 50;
    s.battery[0] = 1000;
    s.setVec(s.vel, 0, 0, 10, 0); // heading 0 = north
    s.setVec(s.desiredVel, 0, 0, 10, 0);
    controllerStep(ctx, DT);
    const expected = 1000 - ((dm.baseW + dm.perMpsW * 10) * DT) / 3600;
    expect(s.battery[0]).toBeCloseTo(expected, 4);
  });
});
