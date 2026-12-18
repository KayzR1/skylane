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
  /** Sim time the observation refers to, s. */
  time: number;
  /**
   * Ground-truth slot of the observed aircraft. FOR EVALUATION ONLY (metrics,
   * inspector "reality" overlay) — brain logic must never read this.
   */
  truthSlot: number;
};

export const UNKNOWN_PROFILE = 255;

/**
 * Observations an agent can hold per think-step. Radar returns past this are
 * dropped; worldModel.ts sizes its association scratch buffers from it.
 */
export const MAX_OBSERVATIONS = 128;

/** Reusable observation buffer (fixed capacity, no per-tick allocation). */
export class Perception {
  readonly obs: Observation[];
  count = 0;

  constructor(capacity = MAX_OBSERVATIONS) {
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
      time: 0,
      truthSlot: -1,
    }));
  }

  /** Next free observation slot, or null if full. Caller fills every field. */
  push(): Observation | null {
    return this.count < this.obs.length ? this.obs[this.count++] : null;
  }
}
