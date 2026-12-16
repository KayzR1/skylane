/**
 * Per-agent track tables (struct-of-arrays, fixed MAX_TRACKS per agent).
 * Track k of agent i lives at index t = i * MAX_TRACKS + k.
 */
import { UNKNOWN_PROFILE } from './perception';

export const MAX_TRACKS = 16;

export class TrackTable {
  readonly capacity: number;
  readonly active: Uint8Array;
  /** Beacon uid if the track is identified by beacon, else -1. */
  readonly sourceId: Int32Array;
  /** Self-reported profile (from beacon) or UNKNOWN_PROFILE. */
  readonly profileId: Uint8Array;
  /** Kind of the most recent update (ObsKind). */
  readonly lastKind: Uint8Array;
  /** Last beacon status bits (see BeaconStatus); 0 for radar-only tracks. */
  readonly status: Uint8Array;
  /** Kalman state (6 per track) and per-axis covariance (9 per track). */
  readonly x: Float64Array;
  readonly P: Float64Array;
  /** Time the Kalman state refers to. */
  readonly stateTime: Float64Array;
  readonly lastUpdate: Float64Array;
  readonly firstSeen: Float64Array;
  readonly hits: Uint16Array;
  /** FOR EVALUATION ONLY: true slot of the aircraft last associated. */
  readonly truthSlot: Int32Array;

  constructor(agentCapacity: number) {
    const n = agentCapacity * MAX_TRACKS;
    this.capacity = agentCapacity;
    this.active = new Uint8Array(n);
    this.sourceId = new Int32Array(n);
    this.profileId = new Uint8Array(n);
    this.lastKind = new Uint8Array(n);
    this.status = new Uint8Array(n);
    this.x = new Float64Array(n * 6);
    this.P = new Float64Array(n * 9);
    this.stateTime = new Float64Array(n);
    this.lastUpdate = new Float64Array(n);
    this.firstSeen = new Float64Array(n);
    this.hits = new Uint16Array(n);
    this.truthSlot = new Int32Array(n);
  }

  /** Drop every track of agent i. */
  clearAgent(i: number): void {
    for (let k = 0; k < MAX_TRACKS; k++) this.drop(i * MAX_TRACKS + k);
  }

  drop(t: number): void {
    this.active[t] = 0;
    this.sourceId[t] = -1;
    this.profileId[t] = UNKNOWN_PROFILE;
    this.status[t] = 0;
    this.truthSlot[t] = -1;
    this.hits[t] = 0;
  }

  /** Extrapolated position of track t at `time` (no covariance change). */
  posAt(t: number, time: number, out: Float64Array | number[]): void {
    const dt = time - this.stateTime[t];
    const ix = 6 * t;
    out[0] = this.x[ix] + this.x[ix + 3] * dt;
    out[1] = this.x[ix + 1] + this.x[ix + 4] * dt;
    out[2] = this.x[ix + 2] + this.x[ix + 5] * dt;
  }

  /** 1-σ horizontal position uncertainty along east and north, m. */
  sigmaXY(t: number): [number, number] {
    return [Math.sqrt(this.P[9 * t]), Math.sqrt(this.P[9 * t + 3])];
  }
}
