/**
 * Message protocol between the UI thread and the simulation worker.
 */
import type { SimConfig } from '../sim/config';
import type { ExperimentSpec, RunResult } from '../sim/experiment';
import type { MetricsFrame } from '../sim/metrics';
import type { SpawnMix } from '../sim/profiles';

/** Settings the UI may change while the sim runs. */
export type LiveConfig = Partial<
  Pick<SimConfig, 'sensorNoiseMult' | 'packetLoss' | 'malfunctionRate' | 'cooperativePlanner'>
>;

export type ToWorker =
  | { type: 'init'; seed: number; count: number; spawnMix?: SpawnMix; config?: LiveConfig }
  | { type: 'reset'; seed: number; count: number; spawnMix?: SpawnMix; config?: LiveConfig }
  | { type: 'config'; config: LiveConfig }
  | { type: 'exportCsv' }
  | { type: 'injectMalfunction'; kind: 'lostLink' | 'flyaway' }
  | { type: 'play' }
  | { type: 'pause' }
  | { type: 'step' }
  | { type: 'speed'; value: number }
  | { type: 'count'; value: number }
  | { type: 'spawnMix'; mix: SpawnMix }
  | { type: 'select'; slot: number | null };

export type DepotInfo = { name: string; lat: number; lon: number };
export type FenceInfo = { name: string; polygon: [number, number][] };
export type HelipadInfo = { name: string; lat: number; lon: number };
export type PowerlineInfo = { name: string; path: [number, number][] };

/** One entry of the selected agent's track table: belief next to truth. */
export type TrackInfo = {
  kind: 'beacon' | 'radar';
  /** Claimed type name, or 'Unknown' for radar-only contacts. */
  typeName: string;
  profileId: number | null;
  /** Believed ENU position now, m. */
  belief: [number, number, number];
  /** 1-σ position uncertainty east / north, m. */
  sigma: [number, number];
  /** FOR EVALUATION: true ENU position of the tracked aircraft, if alive. */
  truth: [number, number, number] | null;
  /** |belief − truth|, m. */
  error: number | null;
  /** Seconds since the last observation. */
  age: number;
  hits: number;
};

/** Details about the selected agent, for the inspector panel. */
export type SelectedInfo = {
  slot: number;
  uid: number;
  profileId: number;
  typeName: string;
  cooperative: boolean;
  btPath: string;
  batteryPct: number;
  speed: number;
  altitude: number;
  headingDeg: number;
  sorties: number;
  homeDepot: string;
  /** Planner the agent ran last tick ('rules' | 'orca'). */
  planner: string;
  /** On task and holding position (others route around it). */
  holding: boolean;
  /** ENU metres */
  target: [number, number, number];
  /** True ENU position, m. */
  pos: [number, number, number];
  hasBeacon: boolean;
  beaconRateHz: number;
  radarRange: number;
  beaconRange: number;
  malfunction: { kind: 'none' | 'lostLink' | 'flyaway'; active: boolean; at: number | null };
  avoiding: boolean;
  /** Name of the geofence the agent is inside, if any. */
  fence: string | null;
  stats: { distanceKm: number; energyWh: number; missions: number; avoidances: number };
  tracks: TrackInfo[];
};

export type Snapshot = {
  type: 'snapshot';
  /** Increments on every reset so the UI can drop stale history. */
  epoch: number;
  simTime: number;
  tick: number;
  running: boolean;
  /** Agents occupy slots [0, slotCount). */
  slotCount: number;
  liveCount: number;
  /** Live agents that are non-cooperative and broadcast no beacon. */
  nonCoopCount: number;
  /** slotCount*3 ENU metres (transferred). */
  pos: Float32Array;
  /** slotCount (transferred). */
  profileId: Uint8Array;
  /** slotCount (transferred). */
  alive: Uint8Array;
  /** slotCount (transferred). Changes when a slot respawns. */
  uid: Uint32Array;
  /** Exponential moving average of wall-clock ms per sim tick. */
  msPerTick: number;
  sorties: number;
  depletions: number;
  selected: SelectedInfo | null;
};

export type WorldMsg = {
  type: 'world';
  epoch: number;
  origin: { lat: number; lon: number };
  depots: DepotInfo[];
  fences: FenceInfo[];
  helipads: HelipadInfo[];
  powerlines: PowerlineInfo[];
};

export type FromWorker =
  | WorldMsg
  | Snapshot
  | { type: 'metrics'; epoch: number; frame: MetricsFrame }
  | { type: 'csv'; epoch: number; csv: string };

// --- experiment worker -------------------------------------------------------

export type ExpToWorker = { type: 'start'; id: number; spec: ExperimentSpec } | { type: 'cancel' };

export type ExpFromWorker =
  | { type: 'progress'; id: number; run: number; runs: number; frac: number; elapsedMs: number }
  | { type: 'result'; id: number; result: RunResult }
  | { type: 'done'; id: number; elapsedMs: number };
