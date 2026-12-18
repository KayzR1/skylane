/**
 * BELIEVE stage: maintain each agent's private picture of nearby traffic.
 *
 * Every agent owns up to MAX_TRACKS tracks, each a constant-velocity Kalman
 * filter (see kalman.ts). On each think-step:
 *   1. drop tracks not updated for `trackTimeoutSec`, predict the rest to now;
 *   2. beacon observations associate by broadcaster id (exact);
 *   3. radar returns are anonymous: they associate to tracks by squared
 *      Mahalanobis distance under a χ² gate, assigned one-to-one greedily in
 *      order of increasing distance (so two crossing targets don't both
 *      grab the same track);
 *   4. unassociated observations start new tracks. When the table is full,
 *      a new contact only replaces the *farthest* existing track, and only
 *      if it is closer — so the table converges on the nearest traffic.
 *
 * Like a real detect-and-avoid unit, an agent attends to the nearest traffic:
 * at most MAX_OBS_PER_STEP observations (closest first) are processed per
 * think-step. This also keeps the cost bounded in dense airspace.
 */
import type { AgentCtx } from '../world';
import { GATE_3DOF_99, kfInit, kfMahalanobis2, kfPredict, kfUpdatePos, kfUpdateVel } from './kalman';
import { MAX_OBSERVATIONS, ObsKind, type Observation, type Perception } from './perception';
import { MAX_TRACKS, type TrackTable } from './tracks';

/** Self-reported (GNSS) beacon position/velocity accuracy, 1-σ. */
const BEACON_POS_STD = 2;
const BEACON_VEL_STD = 0.5;
/** Initial velocity uncertainty for radar-initiated tracks, 1-σ m/s. */
const INIT_VEL_STD = 15;
/** Observations processed per think-step (nearest first). */
export const MAX_OBS_PER_STEP = 24;

// Scratch buffers for association (sized for MAX obs × MAX_TRACKS candidates).
const pairObs = new Int32Array(MAX_OBSERVATIONS * MAX_TRACKS);
const pairTrk = new Int32Array(MAX_OBSERVATIONS * MAX_TRACKS);
const pairD2 = new Float64Array(MAX_OBSERVATIONS * MAX_TRACKS);
const pairOrder: number[] = [];
const obsUsed = new Uint8Array(MAX_OBSERVATIONS);
/** Packed sort keys: floor(dist²) * MAX_OBSERVATIONS + obs index (exact in float64). */
const obsKeys = new Float64Array(MAX_OBSERVATIONS);
const trkUsed = new Uint8Array(MAX_TRACKS);

export type TrackEventHook = (observer: number, track: number, obs: Observation, isNew: boolean) => void;

/** Start a track for `o`; returns its index, or -1 if the table is full of closer traffic. */
function startTrack(
  tt: TrackTable,
  i: number,
  o: Observation,
  now: number,
  R: number,
  ox: number,
  oy: number,
  oz: number,
): number {
  // Free slot, else the farthest track (if the new contact is closer).
  let t = -1;
  let farthest = -1;
  for (let k = 0; k < MAX_TRACKS; k++) {
    const c = i * MAX_TRACKS + k;
    if (!tt.active[c]) {
      t = c;
      break;
    }
    const d = (tt.x[6 * c] - ox) ** 2 + (tt.x[6 * c + 1] - oy) ** 2 + (tt.x[6 * c + 2] - oz) ** 2;
    if (d > farthest) {
      farthest = d;
      t = c;
    }
  }
  if (tt.active[t] && (o.x - ox) ** 2 + (o.y - oy) ** 2 + (o.z - oz) ** 2 >= farthest) return -1;
  tt.drop(t);
  tt.active[t] = 1;
  tt.sourceId[t] = o.sourceId;
  tt.profileId[t] = o.profileId;
  tt.lastKind[t] = o.kind;
  const beacon = o.kind === ObsKind.Beacon;
  kfInit(
    tt.x,
    tt.P,
    6 * t,
    9 * t,
    o.x,
    o.y,
    o.z,
    o.vx,
    o.vy,
    o.vz,
    R,
    beacon ? BEACON_VEL_STD ** 2 : INIT_VEL_STD ** 2,
  );
  tt.stateTime[t] = now;
  tt.lastUpdate[t] = now;
  tt.firstSeen[t] = now;
  tt.hits[t] = 1;
  tt.truthSlot[t] = o.truthSlot;
  return t;
}

function applyUpdate(tt: TrackTable, t: number, o: Observation, now: number, R: number): void {
  kfUpdatePos(tt.x, tt.P, 6 * t, 9 * t, o.x, o.y, o.z, R);
  if (o.kind === ObsKind.Beacon) {
    kfUpdateVel(tt.x, tt.P, 6 * t, 9 * t, o.vx, o.vy, o.vz, BEACON_VEL_STD ** 2);
    tt.profileId[t] = o.profileId;
  }
  tt.lastKind[t] = o.kind;
  tt.lastUpdate[t] = now;
  if (tt.hits[t] < 65535) tt.hits[t]++;
  tt.truthSlot[t] = o.truthSlot;
}

/**
 * Update agent ctx.i's tracks from this think-step's perception.
 * `radarStd` is the agent's own radar noise (1-σ, m), which it knows.
 */
export function updateBelief(
  ctx: AgentCtx,
  tt: TrackTable,
  per: Perception,
  radarStd: number,
  hook?: TrackEventHook,
): void {
  const { s, i, world } = ctx;
  const now = world.time;
  const ox = s.pos[3 * i];
  const oy = s.pos[3 * i + 1];
  const oz = s.pos[3 * i + 2];
  const cfg = world.config;
  const base = i * MAX_TRACKS;

  // 1. Expire and predict.
  for (let k = 0; k < MAX_TRACKS; k++) {
    const t = base + k;
    if (!tt.active[t]) continue;
    if (now - tt.lastUpdate[t] > cfg.trackTimeoutSec) {
      tt.drop(t);
      continue;
    }
    kfPredict(tt.x, tt.P, 6 * t, 9 * t, now - tt.stateTime[t], cfg.kfAccelStd);
    tt.stateTime[t] = now;
  }

  const Rb = BEACON_POS_STD ** 2;
  const Rr = Math.max(1, radarStd * radarStd);
  // Attend to the nearest observations only.
  const total = Math.min(per.count, obsUsed.length);
  obsUsed.fill(0, 0, total);
  if (total > MAX_OBS_PER_STEP) {
    for (let j = 0; j < total; j++) {
      const o = per.obs[j];
      obsKeys[j] = Math.floor((o.x - ox) ** 2 + (o.y - oy) ** 2 + (o.z - oz) ** 2) * MAX_OBSERVATIONS + j;
    }
    const keys = obsKeys.subarray(0, total).sort(); // native numeric sort, no comparator
    for (let q = MAX_OBS_PER_STEP; q < total; q++) obsUsed[keys[q] % MAX_OBSERVATIONS] = 1; // ignored
  }
  const n = total;

  // 2. Beacons: associate by id.
  for (let j = 0; j < n; j++) {
    const o = per.obs[j];
    if (o.kind !== ObsKind.Beacon || obsUsed[j]) continue;
    obsUsed[j] = 1;
    let t = -1;
    for (let k = 0; k < MAX_TRACKS; k++) {
      if (tt.active[base + k] && tt.sourceId[base + k] === o.sourceId) {
        t = base + k;
        break;
      }
    }
    if (t >= 0) {
      applyUpdate(tt, t, o, now, Rb);
      hook?.(i, t, o, false);
    } else {
      t = startTrack(tt, i, o, now, Rb, ox, oy, oz);
      if (t >= 0) hook?.(i, t, o, true);
    }
  }

  // 3. Radar: gated, one-to-one greedy nearest-neighbour assignment.
  let m = 0;
  for (let j = 0; j < n; j++) {
    if (obsUsed[j]) continue;
    const o = per.obs[j];
    for (let k = 0; k < MAX_TRACKS; k++) {
      const t = base + k;
      if (!tt.active[t]) continue;
      const d2 = kfMahalanobis2(tt.x, tt.P, 6 * t, 9 * t, o.x, o.y, o.z, Rr);
      if (d2 < GATE_3DOF_99) {
        pairObs[m] = j;
        pairTrk[m] = k;
        pairD2[m] = d2;
        m++;
      }
    }
  }
  pairOrder.length = m;
  for (let p = 0; p < m; p++) pairOrder[p] = p;
  pairOrder.sort((a, b) => pairD2[a] - pairD2[b]);
  trkUsed.fill(0);
  for (const p of pairOrder) {
    const j = pairObs[p];
    const k = pairTrk[p];
    if (obsUsed[j] || trkUsed[k]) continue;
    obsUsed[j] = 1;
    trkUsed[k] = 1;
    applyUpdate(tt, base + k, per.obs[j], now, Rr);
    hook?.(i, base + k, per.obs[j], false);
  }

  // 4. New tracks for leftovers.
  for (let j = 0; j < n; j++) {
    if (obsUsed[j]) continue;
    const t = startTrack(tt, i, per.obs[j], now, Rr, ox, oy, oz);
    if (t >= 0) hook?.(i, t, per.obs[j], true);
  }
}
