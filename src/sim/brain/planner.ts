/**
 * PLAN stage: turn the brain's waypoint (`target`, `targetSpeed`) into a
 * desired velocity for the controller.
 *
 * 1. Direct steering: straight at the target. Horizontal and vertical
 *    channels are handled separately so a long, shallow leg still climbs
 *    promptly, and each follows a stopping-distance profile v = sqrt(2·a·d).
 * 2. Geofence skirting (cooperative aircraft only): if the next ~20 s of the
 *    commanded path enters a no-fly zone, the course is bent tangentially
 *    around it; an aircraft already inside heads straight out.
 * 3. Simple conflict rule (aircraft that yield right-of-way): predict every
 *    believed track forward under constant velocity; if one comes within
 *    `safetyMargin` (+2σ of its uncertainty) horizontally and close vertically
 *    inside `reactionHorizonSec`, slow down and climb or descend away from it.
 *    Known lower-priority traffic is expected to give way and is ignored;
 *    anonymous (radar-only) traffic is always treated as a threat.
 *
 * Two planners are registered: 'rules' = 1 + 2 + 3, and 'orca' = 1 + 2 +
 * priority-weighted ORCA (orca.ts) + a reachability clamp. Cooperative
 * aircraft run whichever `config.cooperativePlanner` names (switchable live);
 * others run their profile's planner.
 */
import { insideFence } from '../airspace';
import type { SimConfig } from '../config';
import { type DroneProfile, type PlannerKind, PROFILES } from '../profiles';
import { clampReachable, orcaAvoid } from './orca';
import { Event, Flag } from '../state';
import type { AgentCtx } from '../world';
import { BeaconStatus, UNKNOWN_PROFILE } from './perception';
import { MAX_TRACKS } from './tracks';

/** Fraction of max acceleration budgeted for braking onto a waypoint. */
const BRAKE_FRACTION = 0.5;
/** How far ahead (s) to look for geofences. */
const FENCE_LOOKAHEAD = 20;
/** Speed factor while avoiding. */
const AVOID_SLOWDOWN = 0.4;
/** An avoidance episode ends this many ticks after the last predicted conflict. */
const AVOID_HOLD_TICKS = 50;

export function planDirect(ctx: AgentCtx): void {
  const { s, i, profile } = ctx;
  const af = profile.airframe;
  const dx = s.target[3 * i] - s.pos[3 * i];
  const dy = s.target[3 * i + 1] - s.pos[3 * i + 1];
  const dz = s.target[3 * i + 2] - s.pos[3 * i + 2];
  const a = af.maxAccel * BRAKE_FRACTION;

  const dh = Math.hypot(dx, dy);
  let vx = 0;
  let vy = 0;
  if (dh > 0.05) {
    const sp = Math.min(s.targetSpeed[i], af.maxSpeed, Math.sqrt(2 * a * dh));
    vx = (dx / dh) * sp;
    vy = (dy / dh) * sp;
  }
  const adz = Math.abs(dz);
  const vz = adz > 0.01 ? Math.sign(dz) * Math.min(af.maxClimbRate, Math.sqrt(2 * a * adz)) : 0;
  s.setVec(s.desiredVel, i, vx, vy, vz);
}

/** Bend the desired course around geofences (cooperative aircraft). */
export function skirtGeofences(ctx: AgentCtx): void {
  const { s, i, world } = ctx;
  const k = 3 * i;
  const x = s.pos[k];
  const y = s.pos[k + 1];
  let vx = s.desiredVel[k];
  let vy = s.desiredVel[k + 1];
  const sp = Math.hypot(vx, vy);
  if (sp < 0.5) return;
  for (const f of world.fences) {
    // Cheap reject: far from this fence even after the look-ahead.
    if (Math.hypot(x - f.cx, y - f.cy) > f.radius + sp * FENCE_LOOKAHEAD) continue;
    let nx = x - f.cx;
    let ny = y - f.cy;
    const nn = Math.hypot(nx, ny) || 1;
    nx /= nn;
    ny /= nn;
    if (insideFence(f, x, y)) {
      // Already inside: leave by the shortest way.
      vx = nx * sp;
      vy = ny * sp;
    } else if (
      insideFence(f, x + vx * FENCE_LOOKAHEAD, y + vy * FENCE_LOOKAHEAD) ||
      insideFence(f, x + vx * FENCE_LOOKAHEAD * 0.5, y + vy * FENCE_LOOKAHEAD * 0.5)
    ) {
      // Heading in: follow the tangent closest to the current course, biased outward.
      let tx = -ny;
      let ty = nx;
      if (tx * vx + ty * vy < 0) {
        tx = -tx;
        ty = -ty;
      }
      const dx = tx + 0.3 * nx;
      const dy = ty + 0.3 * ny;
      const d = Math.hypot(dx, dy);
      vx = (dx / d) * sp;
      vy = (dy / d) * sp;
    } else continue;
    s.desiredVel[k] = vx;
    s.desiredVel[k + 1] = vy;
    return;
  }
}

/** The simple conflict-avoidance rule (see file header). */
export function avoidConflicts(ctx: AgentCtx): void {
  const { s, i, profile, world } = ctx;
  const pers = profile.personality;
  const cfg = world.config;
  const k = 3 * i;
  // `avoiding` counts down after the last conflict, so one encounter that
  // flickers in and out of the margin is a single manoeuvre.
  const wasAvoiding = s.avoiding[i];
  if (wasAvoiding > 0) s.avoiding[i]--;
  const z = s.pos[k + 2];
  // Departures and arrivals below the en-route floor are not deconflicted here,
  // and an aircraft holding position on task is an obstacle, not a manoeuvrer.
  if (z < cfg.sepMinAltitude || (s.flags[i] & Flag.HoldingPosition) !== 0) return;

  const tt = s.tracks;
  const now = world.time;
  const H = pers.reactionHorizonSec;
  const vMargin = Math.max(cfg.sepVertical * 2, pers.safetyMargin * 0.5);
  let bestT = Infinity;
  let bestTrack = -1;
  let bestDz = 0;
  for (let q = 0; q < MAX_TRACKS; q++) {
    const t = i * MAX_TRACKS + q;
    if (!tt.active[t]) continue;
    const pid = tt.profileId[t];
    // Unidentified traffic and aircraft holding position on task have right of way.
    const prio = pid === UNKNOWN_PROFILE || tt.status[t] === BeaconStatus.HoldingPosition ? Infinity : PROFILES[pid].priority;
    if (prio < profile.priority) continue; // they give way to us
    const dt = now - tt.stateTime[t];
    const ix = 6 * t;
    const rx = tt.x[ix] + tt.x[ix + 3] * dt - s.pos[k];
    const ry = tt.x[ix + 1] + tt.x[ix + 4] * dt - s.pos[k + 1];
    const rz = tt.x[ix + 2] + tt.x[ix + 5] * dt - z;
    if (rz + z < cfg.sepMinAltitude - 10) continue; // traffic still on/near the ground
    const wx = tt.x[ix + 3] - s.vel[k];
    const wy = tt.x[ix + 4] - s.vel[k + 1];
    const wz = tt.x[ix + 5] - s.vel[k + 2];
    const w2 = wx * wx + wy * wy + wz * wz;
    const tca = w2 > 1e-6 ? Math.max(0, Math.min(H, -(rx * wx + ry * wy + rz * wz) / w2)) : 0;
    const cx = rx + wx * tca;
    const cy = ry + wy * tca;
    const cz = rz + wz * tca;
    const sigma = Math.sqrt(Math.max(tt.P[9 * t], tt.P[9 * t + 3]));
    if (Math.hypot(cx, cy) < pers.safetyMargin + 2 * sigma && Math.abs(cz) < vMargin && tca < bestT) {
      bestT = tca;
      bestTrack = t;
      bestDz = cz;
    }
  }
  if (bestTrack < 0) return;

  // Slow down and move vertically away from the intruder's predicted position.
  s.desiredVel[k] *= AVOID_SLOWDOWN;
  s.desiredVel[k + 1] *= AVOID_SLOWDOWN;
  let dir = bestDz > 0 ? -1 : 1;
  if (dir < 0 && z < cfg.sepMinAltitude + 20) dir = 1;
  s.desiredVel[k + 2] = dir * profile.airframe.maxClimbRate * 0.8;
  s.avoiding[i] = AVOID_HOLD_TICKS;
  if (!wasAvoiding) {
    s.events[i] |= Event.AvoidStart;
    s.statAvoid[i]++;
    const pid = tt.profileId[bestTrack];
    // A yield gives way to traffic with right of way: higher priority, or an
    // unidentified (radar-only) aircraft, which is assumed to have it.
    s.avoidYield[i] =
      pid === UNKNOWN_PROFILE || tt.status[bestTrack] === BeaconStatus.HoldingPosition || PROFILES[pid].priority > profile.priority ? 1 : 0;
    s.avoidTrack[i] = bestTrack;
  }
}

function planWithRules(ctx: AgentCtx): void {
  planDirect(ctx);
  if (ctx.profile.cooperative) skirtGeofences(ctx);
  if (ctx.profile.personality.yieldsRightOfWay) avoidConflicts(ctx);
}

function planWithOrca(ctx: AgentCtx): void {
  planDirect(ctx);
  if (ctx.profile.cooperative) skirtGeofences(ctx);
  orcaAvoid(ctx);
  clampReachable(ctx);
}

export const PLANNERS: Record<PlannerKind, (ctx: AgentCtx) => void> = {
  rules: planWithRules,
  orca: planWithOrca,
};

/** The planner an aircraft of this profile runs under the current config. */
export function plannerFor(profile: DroneProfile, config: SimConfig): PlannerKind {
  return profile.cooperative ? config.cooperativePlanner : profile.planner;
}
