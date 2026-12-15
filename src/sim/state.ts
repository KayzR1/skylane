/**
 * Struct-of-arrays (SoA) agent storage.
 *
 * Instead of an array of per-drone objects, every attribute lives in its own
 * flat typed array indexed by agent slot. This keeps memory contiguous and
 * cache-friendly, avoids GC churn, and lets the worker hand position buffers to
 * the renderer with a single copy. All arrays are preallocated to `capacity`;
 * slots are reused when agents despawn/respawn.
 *
 * Vector quantities are packed xyz (ENU metres: x = east, y = north, z = up),
 * so agent i's position is pos[3i], pos[3i+1], pos[3i+2].
 */
import { TrackTable } from './brain/tracks';

/** Bit flags stored in `AgentState.flags`. */
export const Flag = {
  /** Agent is heading home (mission complete or aborted). */
  Returning: 1 << 0,
  /** Agent is on the ground. */
  Grounded: 1 << 1,
} as const;

/**
 * Number of per-agent memory bytes reserved for behaviour-tree nodes that need
 * to remember progress between ticks (e.g. which child a Sequence is on).
 * Trees are validated against this at build time.
 */
export const BT_MEM_SLOTS = 16;

/** Floats of brain-specific scratch space per agent (see `AgentState.blackboard`). */
export const BLACKBOARD_SLOTS = 4;

export class AgentState {
  readonly capacity: number;

  // --- identity / lifecycle ---
  /** 1 if the slot holds a live agent. */
  readonly alive: Uint8Array;
  /** Index into PROFILES. */
  readonly profileId: Uint8Array;
  /** Globally unique id, re-issued every time a slot is (re)spawned. */
  readonly uid: Uint32Array;
  /** Bit flags (see `Flag`). */
  readonly flags: Uint8Array;

  // --- kinematics ---
  readonly pos: Float32Array;
  readonly vel: Float32Array;
  /** Compass heading, radians clockwise from north. */
  readonly heading: Float32Array;
  /** Remaining energy, Wh. */
  readonly battery: Float32Array;

  // --- brain outputs / blackboard ---
  /** Active behaviour-tree leaf node id (for introspection). */
  readonly btState: Uint16Array;
  /** Behaviour-tree node memory (BT_MEM_SLOTS bytes per agent). */
  readonly btMem: Uint8Array;
  /** Current navigation waypoint (set by the brain, consumed by the planner). */
  readonly target: Float32Array;
  /** Speed the brain wants to use toward `target`, m/s. */
  readonly targetSpeed: Float32Array;
  /** Planner output: desired velocity, consumed by the controller. */
  readonly desiredVel: Float32Array;
  /** Mission objective (e.g. dropoff location). */
  readonly objective: Float32Array;
  /** Home base (depot) index. */
  readonly home: Uint16Array;
  /** Cruise altitude chosen for the current sortie, m. */
  readonly cruiseAlt: Float32Array;
  /** Generic sim-time deadline used by timed actions (hover, recharge...). */
  readonly timer: Float64Array;
  /** Completed sorties since spawn. */
  readonly sorties: Uint32Array;
  /** Where the agent returns to when not using a depot (e.g. a launch site). */
  readonly homePos: Float32Array;
  /**
   * Small per-agent scratchpad for brain-specific scalars (BLACKBOARD_SLOTS
   * floats each), e.g. an orbit radius. Each brain documents its own layout.
   */
  readonly blackboard: Float32Array;
  /** Each agent's believed picture of nearby traffic (see worldModel.ts). */
  readonly tracks: TrackTable;

  constructor(capacity: number) {
    this.capacity = capacity;
    this.alive = new Uint8Array(capacity);
    this.profileId = new Uint8Array(capacity);
    this.uid = new Uint32Array(capacity);
    this.flags = new Uint8Array(capacity);
    this.pos = new Float32Array(capacity * 3);
    this.vel = new Float32Array(capacity * 3);
    this.heading = new Float32Array(capacity);
    this.battery = new Float32Array(capacity);
    this.btState = new Uint16Array(capacity);
    this.btMem = new Uint8Array(capacity * BT_MEM_SLOTS);
    this.target = new Float32Array(capacity * 3);
    this.targetSpeed = new Float32Array(capacity);
    this.desiredVel = new Float32Array(capacity * 3);
    this.objective = new Float32Array(capacity * 3);
    this.home = new Uint16Array(capacity);
    this.cruiseAlt = new Float32Array(capacity);
    this.timer = new Float64Array(capacity);
    this.sorties = new Uint32Array(capacity);
    this.homePos = new Float32Array(capacity * 3);
    this.blackboard = new Float32Array(capacity * BLACKBOARD_SLOTS);
    this.tracks = new TrackTable(capacity);
  }

  /** Zero every attribute of slot i (used before respawning into it). */
  clear(i: number): void {
    this.alive[i] = 0;
    this.profileId[i] = 0;
    this.uid[i] = 0;
    this.flags[i] = 0;
    this.heading[i] = 0;
    this.battery[i] = 0;
    this.btState[i] = 0;
    this.btMem.fill(0, i * BT_MEM_SLOTS, (i + 1) * BT_MEM_SLOTS);
    this.targetSpeed[i] = 0;
    this.home[i] = 0;
    this.cruiseAlt[i] = 0;
    this.timer[i] = 0;
    this.sorties[i] = 0;
    this.blackboard.fill(0, i * BLACKBOARD_SLOTS, (i + 1) * BLACKBOARD_SLOTS);
    this.tracks.clearAgent(i);
    for (const v of [this.pos, this.vel, this.target, this.desiredVel, this.objective, this.homePos]) {
      v[3 * i] = v[3 * i + 1] = v[3 * i + 2] = 0;
    }
  }

  speed(i: number): number {
    const v = this.vel;
    return Math.hypot(v[3 * i], v[3 * i + 1], v[3 * i + 2]);
  }

  setVec(arr: Float32Array, i: number, x: number, y: number, z: number): void {
    arr[3 * i] = x;
    arr[3 * i + 1] = y;
    arr[3 * i + 2] = z;
  }
}
