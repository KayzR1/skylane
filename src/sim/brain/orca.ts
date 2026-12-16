/**
 * Priority-weighted ORCA (Optimal Reciprocal Collision Avoidance) in 3-D.
 *
 * After van den Berg, Guy, Lin & Manocha, "Reciprocal n-body collision
 * avoidance" (2011), following the structure of the RVO2-3D reference
 * implementation. Each neighbour B that agent A tracks contributes one
 * half-space of permitted velocities:
 *
 *   1. Velocity obstacle. With relative position p = p_B − p_A, relative
 *      velocity v = v_A − v_B, combined radius r and horizon τ, the velocities
 *      that collide within τ form a truncated cone with apex at the origin and
 *      a cut-off sphere of radius r/τ centred at p/τ.
 *   2. u is the smallest change to v that leaves the obstacle: the vector
 *      from v to the nearest point on the obstacle boundary. n = u/|u| is the
 *      outward normal there.
 *   3. A takes a share w of the work: ORCA_A|B = { v' : (v' − (v_A + w·u))·n ≥ 0 }.
 *      Classic ORCA uses w = ½ for both. Here w comes from priority:
 *      equal priority → ½; neighbour higher, non-cooperative, unidentified or
 *      holding position → 1; neighbour lower → 0 (no constraint).
 *   4. Uncertainty: r = r_A + r_B + k·σ, where σ is the track's largest
 *      1-σ position uncertainty, so poorly known traffic gets more room.
 *
 * The new velocity is the one closest to the preferred velocity inside all
 * half-spaces and the max-speed sphere: a 3-D incremental linear program
 * (expected O(n)). If the half-spaces have no common point (dense traffic,
 * conflicting constraints), the fallback picks the velocity that minimises
 * the largest penetration into any half-space (a 4-D LP solved as a 3-D LP
 * on projected planes).
 *
 * Everything works on preallocated Float64Array buffers: planes are stored
 * as [px, py, pz, nx, ny, nz] (a point on the boundary and the unit normal
 * pointing into the permitted side).
 */

import { PROFILES } from '../profiles';
import { Event, Flag } from '../state';
import type { AgentCtx } from '../world';
import { BeaconStatus, UNKNOWN_PROFILE } from './perception';
import { MAX_TRACKS } from './tracks';

const EPS = 1e-5;
export const PLANE_STRIDE = 6;

// ---------------------------------------------------------------------------
// Half-space construction
// ---------------------------------------------------------------------------

/**
 * Write agent A's ORCA half-space with respect to one neighbour into
 * `planes` at plane index `idx`. Returns false (and writes nothing) if the
 * geometry is degenerate.
 *
 * @param rp   relative position p_B − p_A
 * @param rv   relative velocity v_A − v_B
 * @param va   A's current velocity
 * @param r    combined radius
 * @param tau  time horizon, s
 * @param dt   time to resolve an existing overlap, s
 * @param w    A's share of the avoidance (0..1)
 */
export function orcaPlane(
  planes: Float64Array,
  idx: number,
  rpx: number,
  rpy: number,
  rpz: number,
  rvx: number,
  rvy: number,
  rvz: number,
  vax: number,
  vay: number,
  vaz: number,
  r: number,
  tau: number,
  dt: number,
  w: number,
): boolean {
  const distSq = rpx * rpx + rpy * rpy + rpz * rpz;
  const rSq = r * r;
  let nx: number;
  let ny: number;
  let nz: number;
  let ux: number;
  let uy: number;
  let uz: number;

  if (distSq > rSq) {
    // No overlap yet. Vector from the cut-off sphere centre to v.
    const invTau = 1 / tau;
    const wx = rvx - invTau * rpx;
    const wy = rvy - invTau * rpy;
    const wz = rvz - invTau * rpz;
    const wLenSq = wx * wx + wy * wy + wz * wz;
    const dot = wx * rpx + wy * rpy + wz * rpz;
    if (dot < 0 && dot * dot > rSq * wLenSq) {
      // Nearest boundary point is on the cut-off sphere.
      const wLen = Math.sqrt(wLenSq);
      if (wLen < EPS) return false;
      nx = wx / wLen;
      ny = wy / wLen;
      nz = wz / wLen;
      const m = r * invTau - wLen;
      ux = m * nx;
      uy = m * ny;
      uz = m * nz;
    } else {
      // Nearest boundary point is on the cone's side.
      const a = distSq;
      const b = rpx * rvx + rpy * rvy + rpz * rvz;
      const cx = rpy * rvz - rpz * rvy;
      const cy = rpz * rvx - rpx * rvz;
      const cz = rpx * rvy - rpy * rvx;
      const c = rvx * rvx + rvy * rvy + rvz * rvz - (cx * cx + cy * cy + cz * cz) / (distSq - rSq);
      const t = (b + Math.sqrt(Math.max(0, b * b - a * c))) / a;
      const wwx = rvx - t * rpx;
      const wwy = rvy - t * rpy;
      const wwz = rvz - t * rpz;
      const wwLen = Math.hypot(wwx, wwy, wwz);
      if (wwLen < EPS) return false;
      nx = wwx / wwLen;
      ny = wwy / wwLen;
      nz = wwz / wwLen;
      const m = r * t - wwLen;
      ux = m * nx;
      uy = m * ny;
      uz = m * nz;
    }
  } else {
    // Already overlapping: get out within dt.
    const invDt = 1 / dt;
    const wx = rvx - invDt * rpx;
    const wy = rvy - invDt * rpy;
    const wz = rvz - invDt * rpz;
    const wLen = Math.hypot(wx, wy, wz);
    if (wLen < EPS) {
      // Coincident and co-moving: push straight apart.
      const d = Math.sqrt(distSq);
      if (d < EPS) return false;
      nx = -rpx / d;
      ny = -rpy / d;
      nz = -rpz / d;
      const m = r * invDt;
      ux = m * nx;
      uy = m * ny;
      uz = m * nz;
    } else {
      nx = wx / wLen;
      ny = wy / wLen;
      nz = wz / wLen;
      const m = r * invDt - wLen;
      ux = m * nx;
      uy = m * ny;
      uz = m * nz;
    }
  }

  const b = idx * PLANE_STRIDE;
  planes[b] = vax + w * ux;
  planes[b + 1] = vay + w * uy;
  planes[b + 2] = vaz + w * uz;
  planes[b + 3] = nx;
  planes[b + 4] = ny;
  planes[b + 5] = nz;
  return true;
}

// ---------------------------------------------------------------------------
// Linear programs (RVO2-3D structure)
// ---------------------------------------------------------------------------

/** On the line through lp with direction ld, inside the speed sphere and planes [0, planeNo). */
function lp1(
  P: Float64Array,
  planeNo: number,
  lpx: number,
  lpy: number,
  lpz: number,
  ldx: number,
  ldy: number,
  ldz: number,
  radius: number,
  ox: number,
  oy: number,
  oz: number,
  dirOpt: boolean,
  res: Float64Array,
): boolean {
  const dot = lpx * ldx + lpy * ldy + lpz * ldz;
  const disc = dot * dot + radius * radius - (lpx * lpx + lpy * lpy + lpz * lpz);
  if (disc < 0) return false; // line misses the speed sphere
  const sq = Math.sqrt(disc);
  let tL = -dot - sq;
  let tR = -dot + sq;
  for (let i = 0; i < planeNo; i++) {
    const b = i * PLANE_STRIDE;
    const num = (P[b] - lpx) * P[b + 3] + (P[b + 1] - lpy) * P[b + 4] + (P[b + 2] - lpz) * P[b + 5];
    const den = ldx * P[b + 3] + ldy * P[b + 4] + ldz * P[b + 5];
    if (den * den <= EPS) {
      if (num > 0) return false; // parallel and outside
      continue;
    }
    const t = num / den;
    if (den >= 0) tL = Math.max(tL, t);
    else tR = Math.min(tR, t);
    if (tL > tR) return false;
  }
  let t: number;
  if (dirOpt) t = ox * ldx + oy * ldy + oz * ldz > 0 ? tR : tL;
  else {
    t = ldx * (ox - lpx) + ldy * (oy - lpy) + ldz * (oz - lpz);
    if (t < tL) t = tL;
    else if (t > tR) t = tR;
  }
  res[0] = lpx + t * ldx;
  res[1] = lpy + t * ldy;
  res[2] = lpz + t * ldz;
  return true;
}

/** On plane planeNo, inside the speed sphere and planes [0, planeNo). */
function lp2(
  P: Float64Array,
  planeNo: number,
  radius: number,
  ox: number,
  oy: number,
  oz: number,
  dirOpt: boolean,
  res: Float64Array,
): boolean {
  const b = planeNo * PLANE_STRIDE;
  const px = P[b];
  const py = P[b + 1];
  const pz = P[b + 2];
  const nx = P[b + 3];
  const ny = P[b + 4];
  const nz = P[b + 5];
  const planeDist = px * nx + py * ny + pz * nz;
  const rSq = radius * radius;
  const pdSq = planeDist * planeDist;
  if (pdSq > rSq) return false; // plane misses the speed sphere
  const prSq = rSq - pdSq;
  const cx = planeDist * nx;
  const cy = planeDist * ny;
  const cz = planeDist * nz;

  if (dirOpt) {
    const d = ox * nx + oy * ny + oz * nz;
    const qx = ox - d * nx;
    const qy = oy - d * ny;
    const qz = oz - d * nz;
    const lsq = qx * qx + qy * qy + qz * qz;
    if (lsq <= EPS) {
      res[0] = cx;
      res[1] = cy;
      res[2] = cz;
    } else {
      const f = Math.sqrt(prSq / lsq);
      res[0] = cx + f * qx;
      res[1] = cy + f * qy;
      res[2] = cz + f * qz;
    }
  } else {
    // Project the optimum onto the plane, then into the plane's disc.
    const d = (px - ox) * nx + (py - oy) * ny + (pz - oz) * nz;
    res[0] = ox + d * nx;
    res[1] = oy + d * ny;
    res[2] = oz + d * nz;
    if (res[0] * res[0] + res[1] * res[1] + res[2] * res[2] > rSq) {
      const qx = res[0] - cx;
      const qy = res[1] - cy;
      const qz = res[2] - cz;
      const lsq = qx * qx + qy * qy + qz * qz;
      const f = lsq > 0 ? Math.sqrt(prSq / lsq) : 0;
      res[0] = cx + f * qx;
      res[1] = cy + f * qy;
      res[2] = cz + f * qz;
    }
  }

  for (let i = 0; i < planeNo; i++) {
    const bi = i * PLANE_STRIDE;
    const inx = P[bi + 3];
    const iny = P[bi + 4];
    const inz = P[bi + 5];
    if (inx * (P[bi] - res[0]) + iny * (P[bi + 1] - res[1]) + inz * (P[bi + 2] - res[2]) <= 0) continue;
    // Result violates plane i: search along the intersection line of i and planeNo.
    let dx = iny * nz - inz * ny;
    let dy = inz * nx - inx * nz;
    let dz = inx * ny - iny * nx;
    const dl = dx * dx + dy * dy + dz * dz;
    if (dl <= EPS) return false; // parallel planes: infeasible here
    const il = 1 / Math.sqrt(dl);
    dx *= il;
    dy *= il;
    dz *= il;
    // Line normal within planeNo.
    const lnx = dy * nz - dz * ny;
    const lny = dz * nx - dx * nz;
    const lnz = dx * ny - dy * nx;
    const s =
      ((P[bi] - px) * inx + (P[bi + 1] - py) * iny + (P[bi + 2] - pz) * inz) / (lnx * inx + lny * iny + lnz * inz);
    if (!lp1(P, i, px + s * lnx, py + s * lny, pz + s * lnz, dx, dy, dz, radius, ox, oy, oz, dirOpt, res)) return false;
  }
  return true;
}

/**
 * Velocity closest to `o` (or furthest along `o` if dirOpt) inside the speed
 * sphere and all n planes. Returns n on success, else the index of the first
 * plane that could not be satisfied (`res` holds the best so far).
 */
function lp3(P: Float64Array, n: number, radius: number, ox: number, oy: number, oz: number, dirOpt: boolean, res: Float64Array): number {
  if (dirOpt) {
    res[0] = ox * radius;
    res[1] = oy * radius;
    res[2] = oz * radius;
  } else {
    const l2 = ox * ox + oy * oy + oz * oz;
    if (l2 > radius * radius) {
      const f = radius / Math.sqrt(l2);
      res[0] = ox * f;
      res[1] = oy * f;
      res[2] = oz * f;
    } else {
      res[0] = ox;
      res[1] = oy;
      res[2] = oz;
    }
  }
  for (let i = 0; i < n; i++) {
    const b = i * PLANE_STRIDE;
    if (P[b + 3] * (P[b] - res[0]) + P[b + 4] * (P[b + 1] - res[1]) + P[b + 5] * (P[b + 2] - res[2]) <= 0) continue;
    const t0 = res[0];
    const t1 = res[1];
    const t2 = res[2];
    if (!lp2(P, i, radius, ox, oy, oz, dirOpt, res)) {
      res[0] = t0;
      res[1] = t1;
      res[2] = t2;
      return i;
    }
  }
  return n;
}

/**
 * Fallback when the half-spaces are infeasible: starting at plane `begin`,
 * find the velocity minimising the maximum penetration depth into any plane.
 * `Q` is scratch for the projected planes (same capacity as P).
 */
function lp4(P: Float64Array, n: number, begin: number, radius: number, res: Float64Array, Q: Float64Array): void {
  let distance = 0;
  for (let i = begin; i < n; i++) {
    const bi = i * PLANE_STRIDE;
    const ipx = P[bi];
    const ipy = P[bi + 1];
    const ipz = P[bi + 2];
    const inx = P[bi + 3];
    const iny = P[bi + 4];
    const inz = P[bi + 5];
    if (inx * (ipx - res[0]) + iny * (ipy - res[1]) + inz * (ipz - res[2]) <= distance) continue;
    let m = 0;
    for (let j = 0; j < i; j++) {
      const bj = j * PLANE_STRIDE;
      const jnx = P[bj + 3];
      const jny = P[bj + 4];
      const jnz = P[bj + 5];
      const crx = jny * inz - jnz * iny;
      const cry = jnz * inx - jnx * inz;
      const crz = jnx * iny - jny * inx;
      let qpx: number;
      let qpy: number;
      let qpz: number;
      if (crx * crx + cry * cry + crz * crz <= EPS) {
        if (inx * jnx + iny * jny + inz * jnz > 0) continue; // same direction: redundant
        qpx = 0.5 * (ipx + P[bj]);
        qpy = 0.5 * (ipy + P[bj + 1]);
        qpz = 0.5 * (ipz + P[bj + 2]);
      } else {
        const lnx = cry * inz - crz * iny;
        const lny = crz * inx - crx * inz;
        const lnz = crx * iny - cry * inx;
        const s =
          ((P[bj] - ipx) * jnx + (P[bj + 1] - ipy) * jny + (P[bj + 2] - ipz) * jnz) / (lnx * jnx + lny * jny + lnz * jnz);
        qpx = ipx + s * lnx;
        qpy = ipy + s * lny;
        qpz = ipz + s * lnz;
      }
      let qnx = jnx - inx;
      let qny = jny - iny;
      let qnz = jnz - inz;
      const ql = Math.hypot(qnx, qny, qnz) || 1;
      qnx /= ql;
      qny /= ql;
      qnz /= ql;
      const bq = m * PLANE_STRIDE;
      Q[bq] = qpx;
      Q[bq + 1] = qpy;
      Q[bq + 2] = qpz;
      Q[bq + 3] = qnx;
      Q[bq + 4] = qny;
      Q[bq + 5] = qnz;
      m++;
    }
    const t0 = res[0];
    const t1 = res[1];
    const t2 = res[2];
    if (lp3(Q, m, radius, inx, iny, inz, true, res) < m) {
      // Only happens through floating-point error; keep the previous result.
      res[0] = t0;
      res[1] = t1;
      res[2] = t2;
    }
    distance = inx * (ipx - res[0]) + iny * (ipy - res[1]) + inz * (ipz - res[2]);
  }
}

/**
 * Solve for the new velocity: closest to `pref` within |v| ≤ maxSpeed and the
 * first n half-spaces in `P`, falling back to least maximum penetration.
 * Writes `res`; returns true if every half-space was satisfied.
 */
export function solveOrca(
  P: Float64Array,
  n: number,
  maxSpeed: number,
  prefx: number,
  prefy: number,
  prefz: number,
  res: Float64Array,
  scratch: Float64Array,
): boolean {
  const fail = lp3(P, n, maxSpeed, prefx, prefy, prefz, false, res);
  if (fail < n) {
    lp4(P, n, fail, maxSpeed, res, scratch);
    return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Agent-level planner step
// ---------------------------------------------------------------------------

/** Time allowed to resolve an existing overlap, s. */
const OVERLAP_RESOLVE_SEC = 0.5;
/** Pref-velocity rotation to the right when in conflict (breaks head-on symmetry), rad. */
const KEEP_RIGHT = (4 * Math.PI) / 180;
/** Max per-airframe vertical preference added in conflict, m/s. */
const VERTICAL_BIAS = 1;
/** ORCA changing the velocity by more than this counts as an avoidance manoeuvre, m/s. */
const AVOID_DV = 1;
/** An avoidance episode ends this many ticks after the last one. */
const AVOID_HOLD_TICKS = 50;

const planes = new Float64Array(MAX_TRACKS * PLANE_STRIDE);
const scratch = new Float64Array(MAX_TRACKS * PLANE_STRIDE);
const planeTrack = new Int32Array(MAX_TRACKS);
const planeYield = new Uint8Array(MAX_TRACKS);
const out = new Float64Array(3);

/** A's share of avoiding the neighbour in track t (0 = ignore it). */
export function responsibility(ownPriority: number, trackProfile: number, trackStatus: number): number {
  if (trackStatus & BeaconStatus.HoldingPosition) return 1;
  if (trackProfile === UNKNOWN_PROFILE) return 1;
  const p = PROFILES[trackProfile];
  if (!p.cooperative || p.priority > ownPriority) return 1;
  if (p.priority === ownPriority) return 0.5;
  return 0;
}

/**
 * Replace `desiredVel` (the preferred velocity from planDirect / geofence
 * skirting) with the ORCA velocity w.r.t. the agent's own tracks.
 * Agents that never yield, or are holding position on a task, skip it.
 */
export function orcaAvoid(ctx: AgentCtx): void {
  const { s, i, profile, world } = ctx;
  const pers = profile.personality;
  const k = 3 * i;
  const wasAvoiding = s.avoiding[i];
  if (wasAvoiding > 0) s.avoiding[i]--;
  if (!pers.yieldsRightOfWay || s.flags[i] & (Flag.HoldingPosition | Flag.Grounded)) return;

  const cfg = world.config;
  const tt = s.tracks;
  const now = world.time;
  const tau = Math.max(1, pers.reactionHorizonSec);
  const ownR = pers.safetyMargin / 2;
  const px = s.pos[k];
  const py = s.pos[k + 1];
  const pz = s.pos[k + 2];
  const vax = s.vel[k];
  const vay = s.vel[k + 1];
  const vaz = s.vel[k + 2];
  const vaLen = Math.hypot(vax, vay, vaz);
  let prefx = s.desiredVel[k];
  let prefy = s.desiredVel[k + 1];
  let prefz = s.desiredVel[k + 2];

  let n = 0;
  for (let q = 0; q < MAX_TRACKS; q++) {
    const t = i * MAX_TRACKS + q;
    if (!tt.active[t]) continue;
    const pid = tt.profileId[t];
    const w = responsibility(profile.priority, pid, tt.status[t]);
    if (w === 0) continue;
    const ix = 6 * t;
    const dt = now - tt.stateTime[t];
    const vbx = tt.x[ix + 3];
    const vby = tt.x[ix + 4];
    const vbz = tt.x[ix + 5];
    const rpx = tt.x[ix] + vbx * dt - px;
    const rpy = tt.x[ix + 1] + vby * dt - py;
    const rpz = tt.x[ix + 2] + vbz * dt - pz;
    const nbrR = pid === UNKNOWN_PROFILE ? cfg.orcaUnknownRadius : Math.max(PROFILES[pid].personality.safetyMargin / 2, cfg.orcaUnknownRadius / 2);
    const sigma = Math.sqrt(Math.max(tt.P[9 * t], tt.P[9 * t + 3], tt.P[9 * t + 6]));
    const r = ownR + nbrR + cfg.orcaSigmaK * sigma;
    // Cheap cull: can't get within r inside the horizon.
    const reach = r + (vaLen + Math.hypot(vbx, vby, vbz)) * tau;
    if (rpx * rpx + rpy * rpy + rpz * rpz > reach * reach) continue;
    if (orcaPlane(planes, n, rpx, rpy, rpz, vax - vbx, vay - vby, vaz - vbz, vax, vay, vaz, r, tau, OVERLAP_RESOLVE_SEC, w)) {
      planeTrack[n] = t;
      planeYield[n] = w === 1 ? 1 : 0;
      n++;
    }
  }
  if (n === 0) return;

  // Which constraint does the preferred velocity violate most?
  let worst = -1;
  let worstD = 0;
  for (let m = 0; m < n; m++) {
    const b = m * PLANE_STRIDE;
    const d = planes[b + 3] * (planes[b] - prefx) + planes[b + 4] * (planes[b + 1] - prefy) + planes[b + 5] * (planes[b + 2] - prefz);
    if (d > worstD) {
      worstD = d;
      worst = m;
    }
  }
  if (worst < 0) return; // preferred velocity is already safe

  // Keep right: rotate the preference clockwise (seen from above) so two
  // agents meeting head-on both pass on the same side. The amount, and a
  // small climb/descend preference, vary per airframe (hash of its uid) so
  // perfectly symmetric encounters (rings, swaps) don't settle into a
  // rotating deadlock.
  const hsh = Math.imul(s.uid[i], 2654435761) >>> 0;
  const f1 = (hsh & 0xffff) / 0x10000;
  const f2 = (hsh >>> 16) / 0x10000;
  const ang = KEEP_RIGHT * (0.5 + f1);
  const c = Math.cos(ang);
  const sn = Math.sin(ang);
  const rx = prefx * c + prefy * sn;
  const ry = -prefx * sn + prefy * c;
  prefx = rx;
  prefy = ry;
  prefz += (f2 - 0.5) * 2 * VERTICAL_BIAS;

  solveOrca(planes, n, profile.airframe.maxSpeed, prefx, prefy, prefz, out, scratch);
  if (!Number.isFinite(out[0] + out[1] + out[2])) return;
  const dvx = out[0] - s.desiredVel[k];
  const dvy = out[1] - s.desiredVel[k + 1];
  const dvz = out[2] - s.desiredVel[k + 2];
  s.desiredVel[k] = out[0];
  s.desiredVel[k + 1] = out[1];
  s.desiredVel[k + 2] = out[2];

  if (Math.hypot(dvx, dvy, dvz) > AVOID_DV) {
    s.avoiding[i] = AVOID_HOLD_TICKS;
    if (!wasAvoiding) {
      s.events[i] |= Event.AvoidStart;
      s.statAvoid[i]++;
      s.avoidYield[i] = planeYield[worst];
      s.avoidTrack[i] = planeTrack[worst];
    }
  }
}

/**
 * Clamp `desiredVel` to what the airframe can reach within one think
 * interval T: heading change ≤ maxTurnRate·T, speed band [minSpeed, maxSpeed]
 * (minSpeed only applies airborne), climb rate, |Δv| ≤ maxAccel·T; then keep
 * the altitude within [floor, ceiling] unless the mission targets outside it,
 * braking onto the band edges (or the ground).
 */
export function clampReachable(ctx: AgentCtx): void {
  const { s, i, profile, world } = ctx;
  const af = profile.airframe;
  const T = world.thinkInterval;
  const k = 3 * i;
  let vx = s.desiredVel[k];
  let vy = s.desiredVel[k + 1];
  let vz = s.desiredVel[k + 2];
  const cx = s.vel[k];
  const cy = s.vel[k + 1];
  const cz = s.vel[k + 2];
  const grounded = (s.flags[i] & Flag.Grounded) !== 0;

  // Turn-rate limit on the horizontal course.
  const curH = Math.hypot(cx, cy);
  let h = Math.hypot(vx, vy);
  if (curH > 0.5 && h > 0.5) {
    const maxTurn = af.maxTurnRate * T;
    const a0 = Math.atan2(cx, cy);
    let da = Math.atan2(vx, vy) - a0;
    da = Math.atan2(Math.sin(da), Math.cos(da));
    if (Math.abs(da) > maxTurn) {
      const a = a0 + Math.sign(da) * maxTurn;
      vx = Math.sin(a) * h;
      vy = Math.cos(a) * h;
    }
  }
  // Speed band and climb rate.
  h = Math.hypot(vx, vy);
  if (h > af.maxSpeed) {
    vx *= af.maxSpeed / h;
    vy *= af.maxSpeed / h;
  } else if (!grounded && af.minSpeed > 0 && h < af.minSpeed) {
    const f = h > 1e-6 ? af.minSpeed / h : 0;
    if (f > 0) {
      vx *= f;
      vy *= f;
    } else {
      const a = s.heading[i];
      vx = Math.sin(a) * af.minSpeed;
      vy = Math.cos(a) * af.minSpeed;
    }
  }
  vz = Math.max(-af.maxClimbRate, Math.min(af.maxClimbRate, vz));
  // Acceleration over the think interval.
  const dvx = vx - cx;
  const dvy = vy - cy;
  const dvz = vz - cz;
  const dv = Math.hypot(dvx, dvy, dvz);
  const dvMax = af.maxAccel * T;
  if (dv > dvMax) {
    const f = dvMax / dv;
    vx = cx + dvx * f;
    vy = cy + dvy * f;
    vz = cz + dvz * f;
  }
  // Altitude band last, so braking onto the ground or a band edge wins over
  // the acceleration budget (the controller still enforces the true limit).
  const z = s.pos[k + 2];
  const tz = s.target[k + 2];
  const floor = Math.min(world.config.altitudeFloor, tz);
  const ceil = Math.max(world.config.altitudeCeiling, tz);
  if (!grounded) {
    // Brake onto the band edges (and the ground, when landing) with a
    // stopping profile v = sqrt(2·a·d), so avoidance never turns a descent
    // into a hard touchdown. a is half of planDirect's, leaving margin for
    // ORCA having pushed the agent faster than the curve (≤ ~1 m/s at touchdown).
    const aB = af.maxAccel * 0.25;
    vz = Math.max(vz, -Math.max(0.5, Math.sqrt(2 * aB * Math.max(0, z - floor))));
    vz = Math.min(vz, Math.sqrt(2 * aB * Math.max(0, ceil - z)));
    if (z < floor) vz = Math.max(vz, Math.min(af.maxClimbRate, (floor - z) / T));
    if (z > ceil) vz = Math.min(vz, -Math.min(af.maxClimbRate, (z - ceil) / T));
  }
  vz = Math.max(-af.maxClimbRate, Math.min(af.maxClimbRate, vz));
  s.desiredVel[k] = vx;
  s.desiredVel[k + 1] = vy;
  s.desiredVel[k + 2] = vz;
}
