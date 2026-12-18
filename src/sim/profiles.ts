/**
 * Drone profiles: every drone type is described entirely by plain data.
 *
 * Behaviour is *composed* from independent pieces (airframe limits, sensor
 * suite, brain, planner, personality, priority) rather than inherited. The
 * engine never branches on a drone type: it looks up the profile for an agent
 * and dispatches on these fields. Adding a new type means adding an entry here
 * (and, if it needs new logic, a brain tree) — nothing in the engine changes.
 *
 * Numbers are "real-world-ish": order-of-magnitude plausible for the class of
 * aircraft, tuned so the simulation looks and behaves sensibly.
 */

export type BrainKind = 'delivery' | 'hobbyist' | 'heli' | 'rogue';

export type DroneProfile = {
  id: string;
  name: string;
  /** Compact label for tables and legends. */
  shortName: string;
  airframe: {
    /** m/s, total airspeed cap */
    maxSpeed: number;
    /** m/s^2, cap on |Δv|/dt (all axes combined) */
    maxAccel: number;
    /** rad/s, cap on heading rate */
    maxTurnRate: number;
    /** m/s, cap on |vertical speed| */
    maxClimbRate: number;
    /** Wh of usable energy (fuel-equivalent for crewed aircraft) */
    batteryWh: number;
    /** power draw model: P = baseW + perMpsW * speed */
    drainModel: { baseW: number; perMpsW: number };
  };
  sensors: {
    /** m, detection range of onboard detect-and-avoid sensing */
    radarRange: number;
    /** m, 1-sigma position noise of detections */
    posNoiseStd: number;
    /** probability a target in range is detected on a given scan */
    detectProb: number;
    /** broadcasts Remote ID / ADS-B style beacon */
    hasBeacon: boolean;
    beaconRateHz: number;
  };
  brain: BrainKind;
  personality: {
    /** m, extra separation the drone tries to keep */
    safetyMargin: number;
    /** s, how far ahead it looks for conflicts */
    reactionHorizonSec: number;
    /**
     * Whether this aircraft gives way at all. Crewed aircraft, hobbyists and
     * rogues never manoeuvre for others.
     */
    yieldsRightOfWay: boolean;
  };
  reliability: {
    /** Scales config.malfunctionRate for this type (0 = never, e.g. crewed). */
    malfunctionMult: number;
  };
  /** Higher = right-of-way. */
  priority: number;
  /** Participates in cooperative deconfliction (beacons, avoidance rule). */
  cooperative: boolean;
  /**
   * Ground-truth intent: a hostile agent deliberately violates airspace rules.
   * Other agents never read this (they must infer intent from what they sense);
   * it exists for the UI, metrics and scenario configuration.
   */
  hostile: boolean;
  /**
   * Mission parameters consumed by the brain tree. Kept as data so variants
   * (e.g. a "heavy delivery" profile) need no new code.
   */
  mission: {
    /** cruise altitude band (m AGL); each sortie picks a value in this range */
    cruiseAltMin: number;
    cruiseAltMax: number;
    /** m/s, preferred cruise speed (≤ airframe.maxSpeed) */
    cruiseSpeed: number;
    /** m AGL, working altitude at the objective (e.g. drop height) */
    workAlt: number;
    /** s, time spent working at the objective (e.g. hover for a drop) */
    dwellSec: number;
    /** fraction of battery at which the drone aborts and heads home */
    reserveFrac: number;
    /** s, time on the pad between sorties (recharge / reload) */
    turnaroundSec: number;
    /** m, radius around the sim origin in which objectives are chosen */
    operatingRadius: number;
  };
  visual: {
    color: [number, number, number];
  };
};

const deg = Math.PI / 180;

/**
 * All profiles. The array index is the profile's numeric id stored per agent
 * in `AgentState.profileId` (Uint8), so keep this list < 256 entries and only
 * append to it.
 */
export const PROFILES: readonly DroneProfile[] = [
  {
    id: 'heli',
    name: 'Crewed helicopter (air ambulance)',
    shortName: 'Medevac heli',
    airframe: {
      maxSpeed: 70,
      maxAccel: 3,
      maxTurnRate: 15 * deg,
      maxClimbRate: 7,
      batteryWh: 1_200_000, // ~2.5 h of turbine fuel, expressed as energy
      drainModel: { baseW: 350_000, perMpsW: 1500 },
    },
    // Pilot see-and-avoid modelled as a long-range, noisy sensor. Many medevac
    // helicopters in this scenario carry no transponder that drones can hear.
    sensors: { radarRange: 3000, posNoiseStd: 15, detectProb: 0.9, hasBeacon: false, beaconRateHz: 0 },
    brain: 'heli',
    personality: { safetyMargin: 150, reactionHorizonSec: 30, yieldsRightOfWay: false },
    reliability: { malfunctionMult: 0 },
    priority: 100,
    cooperative: false,
    hostile: false,
    mission: { cruiseAltMin: 150, cruiseAltMax: 300, cruiseSpeed: 60, workAlt: 0, dwellSec: 0, reserveFrac: 0.25, turnaroundSec: 900, operatingRadius: 40_000 },
    visual: { color: [255, 70, 70] },
  },
  {
    id: 'delivery',
    name: 'Package delivery drone',
    shortName: 'Delivery',
    airframe: {
      maxSpeed: 25,
      maxAccel: 4,
      maxTurnRate: 70 * deg,
      maxClimbRate: 5,
      batteryWh: 1000,
      drainModel: { baseW: 450, perMpsW: 12 },
    },
    sensors: { radarRange: 400, posNoiseStd: 3, detectProb: 0.9, hasBeacon: true, beaconRateHz: 1 },
    brain: 'delivery',
    personality: { safetyMargin: 60, reactionHorizonSec: 12, yieldsRightOfWay: true },
    reliability: { malfunctionMult: 1 },
    priority: 30,
    cooperative: true,
    hostile: false,
    mission: { cruiseAltMin: 60, cruiseAltMax: 120, cruiseSpeed: 22, workAlt: 15, dwellSec: 3, reserveFrac: 0.2, turnaroundSec: 60, operatingRadius: 30_000 },
    visual: { color: [56, 189, 248] },
  },
  {
    id: 'hobbyist',
    name: 'Hobbyist quadcopter (non-cooperative)',
    shortName: 'Hobbyist',
    airframe: {
      maxSpeed: 18,
      maxAccel: 6,
      maxTurnRate: 180 * deg,
      maxClimbRate: 6,
      batteryWh: 80,
      drainModel: { baseW: 150, perMpsW: 5 },
    },
    sensors: { radarRange: 0, posNoiseStd: 8, detectProb: 0, hasBeacon: false, beaconRateHz: 0 },
    brain: 'hobbyist',
    personality: { safetyMargin: 0, reactionHorizonSec: 0, yieldsRightOfWay: false },
    reliability: { malfunctionMult: 2 },
    priority: 10,
    cooperative: false,
    hostile: false,
    mission: { cruiseAltMin: 20, cruiseAltMax: 110, cruiseSpeed: 10, workAlt: 50, dwellSec: 40, reserveFrac: 0.2, turnaroundSec: 1800, operatingRadius: 28_000 },
    visual: { color: [250, 204, 21] },
  },
  {
    id: 'rogue',
    name: 'Rogue intruder (hostile, non-cooperative)',
    shortName: 'Rogue',
    airframe: {
      maxSpeed: 22,
      maxAccel: 6,
      maxTurnRate: 150 * deg,
      maxClimbRate: 6,
      batteryWh: 120,
      drainModel: { baseW: 180, perMpsW: 6 },
    },
    // No transponder or mesh; it may carry a camera but does not deconflict.
    sensors: { radarRange: 0, posNoiseStd: 5, detectProb: 0, hasBeacon: false, beaconRateHz: 0 },
    brain: 'rogue',
    personality: { safetyMargin: 0, reactionHorizonSec: 0, yieldsRightOfWay: false },
    reliability: { malfunctionMult: 1 },
    priority: 0,
    cooperative: false,
    hostile: true,
    // cruise band deliberately straddles the 120 m (400 ft) legal ceiling
    mission: { cruiseAltMin: 30, cruiseAltMax: 180, cruiseSpeed: 18, workAlt: 60, dwellSec: 240, reserveFrac: 0.3, turnaroundSec: 600, operatingRadius: 30_000 },
    visual: { color: [236, 72, 153] },
  },
];

/** Profile id string -> numeric index into PROFILES. */
export const PROFILE_INDEX: Readonly<Record<string, number>> = Object.fromEntries(
  PROFILES.map((p, i) => [p.id, i]),
);

export function profileIndex(id: string): number {
  const idx = PROFILE_INDEX[id];
  if (idx === undefined) throw new Error(`Unknown drone profile "${id}"`);
  return idx;
}

/** Relative spawn weights keyed by profile id. Missing ids spawn with weight 0. */
export type SpawnMix = Partial<Record<string, number>>;

/** Default share of hostile (rogue) agents in the population. */
export const DEFAULT_HOSTILE_FRACTION = 0.05;

/** Delivery traffic with a minority of rogue intruders. */
export function makeSpawnMix(hostileFraction: number): SpawnMix {
  const h = Math.max(0, Math.min(1, hostileFraction));
  return { delivery: 1 - h, rogue: h };
}

/** Default mixed traffic: mostly deliveries, some hobbyists, a few medevac helicopters, rogues. */
export const DEFAULT_SPAWN_MIX: SpawnMix = { delivery: 85, hobbyist: 8, heli: 2, rogue: 5 };

/** Convert a SpawnMix into a weight array aligned with PROFILES. */
export function spawnWeights(mix: SpawnMix): Float64Array {
  const w = new Float64Array(PROFILES.length);
  for (const [id, weight] of Object.entries(mix)) {
    if (weight && weight > 0) w[profileIndex(id)] = weight;
  }
  if (w.every((x) => x === 0)) throw new Error('Spawn mix has no positive weights');
  return w;
}
