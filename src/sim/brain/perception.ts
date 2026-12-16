/**
 * What an agent perceives on one think-step: a list of observations of other
 * aircraft, produced by `sensors.ts` and consumed by `worldModel.ts`.
 */

export const ObsKind = { Radar: 0, Beacon: 1 } as const;
export type ObsKind = (typeof ObsKind)[keyof typeof ObsKind];

export type Observation = {
  kind: ObsKind;
  /** Broadcaster's uid for beacons; -1 for radar (anonymous) returns. */
  sourceId: number;
  /** Observed position, ENU m (noisy for radar). */
  x: number;
  y: number;
  z: number;
  /** Reported velocity (beacons only; 0 for radar). */
  vx: number;
  vy: number;
  vz: number;
  /** Self-reported profile index (beacons only; 255 = unknown). */
  profileId: number;
  /** Self-reported status bits (beacons only; see BeaconStatus). */
  status: number;
  /** Sim time the observation refers to, s. */
  time: number;
  /**
   * Ground-truth slot of the observed aircraft. FOR EVALUATION ONLY (metrics,
   * inspector "reality" overlay) — brain logic must never read this.
   */
  truthSlot: number;
};

export const UNKNOWN_PROFILE = 255;

/** Status bits a beacon can announce. */
export const BeaconStatus = {
  /** Sender is holding position on a task and will not manoeuvre. */
  HoldingPosition: 1,
} as const;

/** Reusable observation buffer (fixed capacity, no per-tick allocation). */
export class Perception {
  readonly obs: Observation[];
  count = 0;

  constructor(capacity = 128) {
    this.obs = Array.from({ length: capacity }, () => ({
      kind: ObsKind.Radar as ObsKind,
      sourceId: -1,
      x: 0,
      y: 0,
      z: 0,
      vx: 0,
      vy: 0,
      vz: 0,
      profileId: UNKNOWN_PROFILE,
      status: 0,
      time: 0,
      truthSlot: -1,
    }));
  }

  get capacity(): number {
    return this.obs.length;
  }

  /** Next free observation slot, or null if full. Caller fills every field. */
  push(): Observation | null {
    return this.count < this.obs.length ? this.obs[this.count++] : null;
  }
}
