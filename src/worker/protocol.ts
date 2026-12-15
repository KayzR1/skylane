/**
 * Message protocol between the UI thread and the simulation worker.
 */
import type { SpawnMix } from '../sim/profiles';

export type ToWorker =
  | { type: 'init'; seed: number; count: number; spawnMix?: SpawnMix }
  | { type: 'reset'; seed: number; count: number; spawnMix?: SpawnMix }
  | { type: 'play' }
  | { type: 'pause' }
  | { type: 'step' }
  | { type: 'speed'; value: number }
  | { type: 'count'; value: number }
  | { type: 'spawnMix'; mix: SpawnMix }
  | { type: 'select'; slot: number | null };

export type DepotInfo = { name: string; lat: number; lon: number };

/** Details about the selected agent, for the inspector panel. */
export type SelectedInfo = {
  slot: number;
  uid: number;
  profileId: number;
  typeName: string;
  hostile: boolean;
  cooperative: boolean;
  btPath: string;
  batteryPct: number;
  speed: number;
  altitude: number;
  headingDeg: number;
  sorties: number;
  homeDepot: string;
  /** ENU metres */
  target: [number, number, number];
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
  /** Live agents whose profile is hostile. */
  hostileCount: number;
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

export type FromWorker =
  | { type: 'world'; epoch: number; origin: { lat: number; lon: number }; depots: DepotInfo[] }
  | Snapshot;
