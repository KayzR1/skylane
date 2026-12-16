/**
 * Shared, read-mostly world context handed to every brain module, plus the
 * per-agent context object the pipeline passes around.
 */
import type { Geofence, Helipad, Powerline } from './airspace';
import type { SimConfig } from './config';
import type { LocalFrame } from './geo';
import type { DroneProfile } from './profiles';
import type { Rng } from './rng';
import type { AgentState } from './state';

/** A ground facility drones launch from and return to. */
export type Depot = {
  name: string;
  lat: number;
  lon: number;
  /** ENU metres */
  x: number;
  y: number;
  /** Sim time the depot's next launch slot opens (mutable; launches are spaced out). */
  nextLaunch: number;
};

export type World = {
  /** Fixed simulation timestep, s. */
  readonly dt: number;
  /** Seconds between an agent's think-steps (sense → believe → decide). */
  readonly thinkInterval: number;
  /** Simulation time, s. */
  time: number;
  /** Tick counter. */
  tick: number;
  readonly frame: LocalFrame;
  readonly depots: readonly Depot[];
  /** Drone no-fly zones. */
  readonly fences: readonly Geofence[];
  /** Hospital helipads (crewed medevac routes). */
  readonly helipads: readonly Helipad[];
  /** Powerline corridors (inspection assets). */
  readonly powerlines: readonly Powerline[];
  /** Single seeded RNG; agents draw from it in deterministic index order. */
  readonly rng: Rng;
  /** Environment / chaos parameters (mutable at runtime). */
  config: SimConfig;
};

/**
 * Per-agent context. The engine reuses a single instance and mutates `i` and
 * `profile` as it walks the agents, so brain code must not hold on to it.
 */
export type AgentCtx = {
  s: AgentState;
  i: number;
  profile: DroneProfile;
  world: World;
};
