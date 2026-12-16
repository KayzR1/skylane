/**
 * Runtime-tunable simulation parameters: the "chaos" knobs and the safety
 * thresholds used by metrics. Profiles describe *aircraft*; this describes the
 * *environment* they fly in. Everything here can change while the sim runs.
 */
import type { PlannerKind } from './profiles';

export type SimConfig = {
  /** Multiplies every profile's sensors.posNoiseStd. */
  sensorNoiseMult: number;
  /** Probability a beacon packet is lost per receiver (0..1). */
  packetLoss: number;
  /** Delay between a beacon being sent and becoming usable by a receiver, s. */
  beaconLatencySec: number;
  /** Max distance at which beacons are received, m. */
  beaconRange: number;
  /** Base chance per flight that a drone suffers a malfunction (× profile multiplier). */
  malfunctionRate: number;
  /** Tracks not updated for this long are dropped, s. */
  trackTimeoutSec: number;
  /** Process noise for the constant-velocity Kalman filter (1-σ accel), m/s². */
  kfAccelStd: number;
  /** Loss of separation: horizontal AND vertical distance below these, m. */
  sepHorizontal: number;
  sepVertical: number;
  /** Separation is only assessed for aircraft above this altitude (en-route airspace), m. */
  sepMinAltitude: number;
  /** Planner every cooperative aircraft runs (non-cooperative ones keep their profile's). */
  cooperativePlanner: PlannerKind;
  /** ORCA: inflate the combined radius by k·σ of the neighbour's track. */
  orcaSigmaK: number;
  /** ORCA: radius assumed for a neighbour whose type is unknown (radar-only), m. */
  orcaUnknownRadius: number;
  /** ORCA: velocities are clamped to keep cruise within [floor, ceiling] unless the mission targets outside it, m. */
  altitudeFloor: number;
  altitudeCeiling: number;
  /** LoS attribution: a track further than this from the truth counts as a "belief error", m. */
  attribBeliefErrM: number;
};

export const DEFAULT_CONFIG: Readonly<SimConfig> = {
  sensorNoiseMult: 1,
  packetLoss: 0.05,
  beaconLatencySec: 0.2,
  beaconRange: 1000, // typical Remote ID broadcast reach
  malfunctionRate: 0.02,
  trackTimeoutSec: 4,
  kfAccelStd: 2,
  sepHorizontal: 50,
  sepVertical: 15,
  sepMinAltitude: 30,
  cooperativePlanner: 'orca',
  orcaSigmaK: 2,
  orcaUnknownRadius: 30,
  altitudeFloor: 20,
  altitudeCeiling: 120,
  attribBeliefErrM: 25,
};
