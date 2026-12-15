/**
 * ACT stage: a kinematic flight controller with hard airframe limits.
 *
 * Model ("nose-forward" flight): the horizontal velocity points along the
 * agent's heading. Each tick the controller
 *   1. yaws the heading toward the desired direction, limited by
 *      min(maxTurnRate, maxAccel / speed) — the second term keeps turns
 *      coordinated (lateral acceleration v·ω never exceeds maxAccel);
 *   2. picks a target horizontal speed along the new heading. Hover-capable
 *      craft scale it by cos(heading error) so they slow down while turning;
 *      fixed-wing craft hold at least `minSpeed`;
 *   3. clamps the vertical rate to ±maxClimbRate and the total speed to maxSpeed;
 *   4. moves the current velocity toward that target by at most maxAccel·dt.
 *
 * Step 4 produces a convex combination of the old and target velocities, so
 * the result inherits every limit both satisfy (speed, climb rate, and a
 * heading change no larger than the yaw from step 1). Tests verify this.
 *
 * It then integrates position, clamps altitude to ≥ 0, and drains the battery:
 *   drain = (baseW + perMpsW · speed) · dt / 3600   [Wh]
 *
 * Touching the ground faster than IMPACT_SPEED raises Event.GroundImpact.
 */
import { wrapPi } from '../geo';
import { Event, Flag } from '../state';
import type { AgentCtx } from '../world';

/** Below this horizontal speed (m/s) heading is driven by yaw alone. */
const HEADING_SPEED_EPS = 0.05;
/** Vertical speed at touchdown above which contact counts as an impact, m/s. */
export const IMPACT_SPEED = 2;

/** Electrical power draw at a given airspeed, W. */
export function powerW(af: AgentCtx['profile']['airframe'], speed: number): number {
  return af.drainModel.baseW + af.drainModel.perMpsW * speed;
}

export function controllerStep(ctx: AgentCtx, dt: number): void {
  const { s, i, profile } = ctx;
  const af = profile.airframe;
  const k = 3 * i;

  const vx = s.vel[k];
  const vy = s.vel[k + 1];
  const vz = s.vel[k + 2];
  const dvx = s.desiredVel[k];
  const dvy = s.desiredVel[k + 1];
  const dvz = s.desiredVel[k + 2];

  const grounded = (s.flags[i] & Flag.Grounded) !== 0;
  const psi0 = s.heading[i];
  const curH = Math.hypot(vx, vy);
  const desH = Math.hypot(dvx, dvy);

  // 1. Yaw toward the desired course.
  const omega = curH > 1e-3 ? Math.min(af.maxTurnRate, af.maxAccel / curH) : af.maxTurnRate;
  const turnLimit = omega * dt;
  let psi1 = psi0;
  let alignment = 1; // cos(heading error after yaw)
  if (desH > 1e-3) {
    const desired = Math.atan2(dvx, dvy); // compass: atan2(east, north)
    const err = wrapPi(desired - psi0);
    psi1 = psi0 + Math.max(-turnLimit, Math.min(turnLimit, err));
    alignment = Math.cos(wrapPi(desired - psi1));
  }

  // 2. Target horizontal speed along the new heading.
  let sT = desH * Math.max(0, alignment);
  if (!grounded && af.minSpeed > 0) sT = Math.max(sT, af.minSpeed);
  sT = Math.min(sT, af.maxSpeed);

  // 3. Vertical rate and total speed caps.
  let vzT = Math.max(-af.maxClimbRate, Math.min(af.maxClimbRate, dvz));
  const tot = Math.hypot(sT, vzT);
  if (tot > af.maxSpeed) {
    const f = af.maxSpeed / tot;
    sT *= f;
    vzT *= f;
  }
  const sinP = Math.sin(psi1);
  const cosP = Math.cos(psi1);

  // 4. Acceleration-limited step toward the target velocity.
  let ax = sT * sinP - vx;
  let ay = sT * cosP - vy;
  let az = vzT - vz;
  const dvMag = Math.hypot(ax, ay, az);
  const dvMax = af.maxAccel * dt;
  if (dvMag > dvMax) {
    const f = dvMax / dvMag;
    ax *= f;
    ay *= f;
    az *= f;
  }
  const nvx = vx + ax;
  const nvy = vy + ay;
  let nvz = vz + az;

  // Heading follows the velocity vector when moving, else the yaw command.
  // The final clamp is a guard for the near-hover case where velocity and
  // heading may not be aligned; in normal flight it is a no-op.
  const newH = Math.hypot(nvx, nvy);
  const rawPsi = newH > HEADING_SPEED_EPS ? Math.atan2(nvx, nvy) : psi1;
  const dPsi = Math.max(-turnLimit, Math.min(turnLimit, wrapPi(rawPsi - psi0)));
  s.heading[i] = wrapPi(psi0 + dPsi);

  // Integrate position; the ground is a hard floor.
  let z = s.pos[k + 2] + nvz * dt;
  if (z <= 0) {
    z = 0;
    if (!grounded && nvz < -IMPACT_SPEED && s.pos[k + 2] > 0) s.events[i] |= Event.GroundImpact;
    if (nvz < 0) nvz = 0;
  }
  const step = Math.hypot(nvx * dt, nvy * dt, z - s.pos[k + 2]);
  s.pos[k] += nvx * dt;
  s.pos[k + 1] += nvy * dt;
  s.pos[k + 2] = z;
  s.vel[k] = nvx;
  s.vel[k + 1] = nvy;
  s.vel[k + 2] = nvz;

  // Energy. Parked agents are powered down.
  if (!grounded) {
    const speed = Math.hypot(nvx, nvy, nvz);
    const drainWh = (powerW(af, speed) * dt) / 3600;
    s.battery[i] = Math.max(0, s.battery[i] - drainWh);
    s.statDist[i] += step;
    s.statEnergy[i] += drainWh;
    if (s.missionActive[i]) {
      s.missionDist[i] += step;
      s.missionEnergy[i] += drainWh;
    }
  }
}
