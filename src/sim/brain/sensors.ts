/**
 * SENSE stage: per-agent perception driven by `profile.sensors`.
 *
 * Two channels, both producing `Observation`s for the world model:
 *
 *  - Onboard radar / detect-and-avoid: every airborne aircraft within
 *    `radarRange` (3-D) is detected with probability `detectProb` on each
 *    think-step; its position is corrupted by Gaussian noise of
 *    `posNoiseStd × config.sensorNoiseMult` per axis. Returns are anonymous.
 *
 *  - Beacons (Remote ID / ADS-B-like): aircraft with `hasBeacon` broadcast
 *    {id, pos, vel, profileId} at `beaconRateHz`. Every airborne receiver
 *    (any aircraft with a beacon or mesh radio) within `config.beaconRange`
 *    gets the packet unless it is lost (`config.packetLoss`); it becomes
 *    usable `config.beaconLatencySec` later. Packets wait in a small per-agent
 *    inbox until the receiver's next think-step.
 *
 * Neighbour queries go through a SpatialHash of airborne aircraft rebuilt
 * once per tick. Own-state (GNSS) is still perfect; drift arrives with the
 * chaos milestone.
 */
import { PROFILES } from '../profiles';
import { SpatialHash } from '../spatialHash';
import { Flag, type AgentState } from '../state';
import type { AgentCtx } from '../world';
import { BeaconStatus, ObsKind, type Perception } from './perception';

/** Packets buffered per receiver between think-steps. */
const INBOX = 32;

/** Evaluation hooks used by metrics; brains never see these. */
export type SensorHooks = {
  /** A non-beacon aircraft `target` is within `observer`'s radar range. */
  radarInRange?: (observer: number, target: number) => void;
  /** A beacon packet was sent to one receiver; `lost` if dropped. */
  beaconDelivery?: (receiver: number, lost: boolean) => void;
};

const CAN_RECEIVE = PROFILES.map((p) => p.sensors.hasBeacon || p.sensors.meshRadio);

export class SensorSystem {
  readonly grid: SpatialHash;
  private readonly buf: Int32Array;
  private readonly beaconNext: Float64Array;
  // Inbox: a ring buffer of INBOX entries per agent (struct-of-arrays).
  private readonly ibHead: Uint8Array;
  private readonly ibCount: Uint8Array;
  private readonly ibUid: Int32Array;
  private readonly ibSlot: Int32Array;
  private readonly ibProfile: Uint8Array;
  private readonly ibStatus: Uint8Array;
  private readonly ibDeliver: Float64Array;
  private readonly ibSent: Float64Array;
  private readonly ibPV: Float32Array; // 6 per entry: pos + vel
  hooks: SensorHooks = {};

  constructor(capacity: number) {
    this.grid = new SpatialHash(capacity, 500, 8192);
    this.buf = new Int32Array(capacity);
    this.beaconNext = new Float64Array(capacity);
    this.ibHead = new Uint8Array(capacity);
    this.ibCount = new Uint8Array(capacity);
    this.ibUid = new Int32Array(capacity * INBOX);
    this.ibSlot = new Int32Array(capacity * INBOX);
    this.ibProfile = new Uint8Array(capacity * INBOX);
    this.ibStatus = new Uint8Array(capacity * INBOX);
    this.ibDeliver = new Float64Array(capacity * INBOX);
    this.ibSent = new Float64Array(capacity * INBOX);
    this.ibPV = new Float32Array(capacity * INBOX * 6);
  }

  /** Rebuild the neighbour grid from airborne agents. Call once per tick. */
  beginTick(s: AgentState, n: number): void {
    this.grid.build(s.pos, n, (i) => s.alive[i] === 1 && (s.flags[i] & Flag.Grounded) === 0);
  }

  resetAgent(i: number, now: number, phase: number): void {
    this.ibCount[i] = 0;
    this.ibHead[i] = 0;
    this.beaconNext[i] = now + phase;
  }

  /** Neighbours of (x, y) within r, written into the shared buffer. */
  neighbours(s: AgentState, x: number, y: number, r: number): Int32Array {
    const n = this.grid.queryRadius(s.pos, x, y, r, this.buf);
    return this.buf.subarray(0, n);
  }

  /** Broadcast agent i's beacon if it is due. Call every tick. */
  broadcast(ctx: AgentCtx): void {
    const { s, i, profile, world } = ctx;
    const sen = profile.sensors;
    if (!sen.hasBeacon || sen.beaconRateHz <= 0 || s.flags[i] & Flag.Grounded) return;
    const now = world.time;
    if (now < this.beaconNext[i]) return;
    this.beaconNext[i] = Math.max(this.beaconNext[i] + 1 / sen.beaconRateHz, now);
    const cfg = world.config;
    const k = 3 * i;
    const near = this.neighbours(s, s.pos[k], s.pos[k + 1], cfg.beaconRange);
    for (let q = 0; q < near.length; q++) {
      const j = near[q];
      if (j === i || !CAN_RECEIVE[s.profileId[j]]) continue;
      const lost = world.rng.next() < cfg.packetLoss;
      this.hooks.beaconDelivery?.(j, lost);
      if (lost) continue;
      // Inbox full: overwrite the oldest packet.
      let c = this.ibCount[j];
      if (c >= INBOX) {
        this.ibHead[j] = (this.ibHead[j] + 1) % INBOX;
        c = INBOX - 1;
      }
      const e = j * INBOX + ((this.ibHead[j] + c) % INBOX);
      this.ibUid[e] = s.uid[i];
      this.ibSlot[e] = i;
      this.ibProfile[e] = s.profileId[i];
      this.ibStatus[e] = s.flags[i] & Flag.HoldingPosition ? BeaconStatus.HoldingPosition : 0;
      this.ibSent[e] = now;
      this.ibDeliver[e] = now + cfg.beaconLatencySec;
      for (let a = 0; a < 3; a++) {
        this.ibPV[6 * e + a] = s.pos[k + a];
        this.ibPV[6 * e + 3 + a] = s.vel[k + a];
      }
      this.ibCount[j] = c + 1;
    }
  }

  /** Fill `per` with what agent i perceives now. Call on think-steps. */
  sense(ctx: AgentCtx, per: Perception): void {
    per.count = 0;
    const { s, i, profile, world } = ctx;
    if (s.flags[i] & Flag.Grounded) {
      this.ibCount[i] = 0;
      return;
    }
    const now = world.time;
    const sen = profile.sensors;
    const k = 3 * i;
    const x = s.pos[k];
    const y = s.pos[k + 1];
    const z = s.pos[k + 2];

    // Radar.
    if (sen.radarRange > 0) {
      const R = sen.radarRange;
      const std = sen.posNoiseStd * world.config.sensorNoiseMult;
      const near = this.neighbours(s, x, y, R);
      for (let q = 0; q < near.length; q++) {
        const j = near[q];
        if (j === i) continue;
        const dz = s.pos[3 * j + 2] - z;
        const dx = s.pos[3 * j] - x;
        const dy = s.pos[3 * j + 1] - y;
        if (dx * dx + dy * dy + dz * dz > R * R) continue;
        if (!PROFILES[s.profileId[j]].sensors.hasBeacon) this.hooks.radarInRange?.(i, j);
        if (world.rng.next() >= sen.detectProb) continue;
        const o = per.push();
        if (!o) break;
        o.kind = ObsKind.Radar;
        o.sourceId = -1;
        o.x = s.pos[3 * j] + world.rng.normal(0, std);
        o.y = s.pos[3 * j + 1] + world.rng.normal(0, std);
        o.z = s.pos[3 * j + 2] + world.rng.normal(0, std);
        o.vx = o.vy = o.vz = 0;
        o.profileId = 255;
        o.status = 0;
        o.time = now;
        o.truthSlot = j;
      }
    }

    // Beacon inbox: deliver everything whose latency has elapsed.
    while (this.ibCount[i] > 0) {
      const e = i * INBOX + this.ibHead[i];
      if (this.ibDeliver[e] > now) break;
      this.ibHead[i] = (this.ibHead[i] + 1) % INBOX;
      this.ibCount[i]--;
      const o = per.push();
      if (!o) continue; // perception full: the packet is consumed unread
      o.kind = ObsKind.Beacon;
      o.sourceId = this.ibUid[e];
      // A beacon reports where the sender *was*; dead-reckon to now.
      const age = now - this.ibSent[e];
      o.x = this.ibPV[6 * e] + this.ibPV[6 * e + 3] * age;
      o.y = this.ibPV[6 * e + 1] + this.ibPV[6 * e + 4] * age;
      o.z = this.ibPV[6 * e + 2] + this.ibPV[6 * e + 5] * age;
      o.vx = this.ibPV[6 * e + 3];
      o.vy = this.ibPV[6 * e + 4];
      o.vz = this.ibPV[6 * e + 5];
      o.profileId = this.ibProfile[e];
      o.status = this.ibStatus[e];
      o.time = now;
      o.truthSlot = this.ibSlot[e];
    }
  }
}
