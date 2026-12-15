/**
 * Runtime-tunable simulation parameters: the "chaos" knobs and the safety
 * thresholds used by metrics. Profiles describe *aircraft*; this describes the
 * *environment* they fly in. Everything here can change while the sim runs.
 */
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
};
