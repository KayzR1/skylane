/**
 * The simulation engine: owns the agent state and advances it in fixed steps.
 *
 * Each tick, for every live agent, the decentralized brain pipeline runs:
 *
 *   sense → believe → think (behaviour tree) → plan → act (controller)
 *
 * `think` is the expensive, slow-changing part, so it runs every
 * `thinkEvery` ticks, staggered by agent index ((tick + i) % K === 0) so the
 * load is spread evenly across ticks. Everything else runs every tick.
 *
 * The engine never special-cases a drone type. All behaviour is reached via
 * the agent's profile: `BRAINS[profile.brain]`, `PLANNERS[plannerFor(profile)]`,
 * and `profile.airframe` in the controller.
 */
import { DEFAULT_CONFIG, type SimConfig } from './config';
import { DURHAM_ORIGIN, LocalFrame } from './geo';
import { DEFAULT_SPAWN_MIX, PLANNER_IDS, PROFILES, type SpawnMix, spawnWeights } from './profiles';
import { Rng } from './rng';
import { buildGeofences, buildHelipads, buildPowerlines, fenceAt } from './airspace';
import { buildDepots } from './scenario';
import { AgentState, Event, Flag, Malfunction } from './state';
import type { AgentCtx, World } from './world';
import type { BehaviorTree } from './brain/behaviorTree';
import { controllerStep } from './brain/controller';
import { PLANNERS, plannerFor } from './brain/planner';
import { Perception } from './brain/perception';
import { SensorSystem } from './brain/sensors';
import { BRAINS } from './brain/trees';
import { type TrackEventHook, updateBelief } from './brain/worldModel';

export const SIM_DT = 0.1; // 10 Hz
export const MAX_AGENTS = 2000;

export type EngineConfig = {
  seed: number;
  count: number;
  spawnMix?: SpawnMix;
  capacity?: number;
  thinkEvery?: number;
  dt?: number;
  config?: Partial<SimConfig>;
};

/**
 * Evaluation observer (e.g. metrics). Called synchronously from `step()`;
 * `agentUpdated` runs after an agent's full sense→act pipeline, while its
 * per-tick `events` bits are still set and before any respawn.
 * Observers must not mutate agent state or consume the world RNG.
 */
export interface SimObserver {
  beforeTick?(engine: Engine): void;
  agentUpdated?(engine: Engine, i: number): void;
  afterTick?(engine: Engine): void;
}

/** Malfunctions trigger between these times after takeoff, s. */
const MALF_DELAY_MIN = 20;
const MALF_DELAY_MAX = 480;
/** Share of malfunctions that are lost-link (the rest are flyaways). */
const LOST_LINK_SHARE = 0.6;

export type EngineStats = {
  /** Agents that ran their battery flat in the air and were respawned. */
  depletions: number;
  /** Completed sorties since reset. */
  sorties: number;
  /** Airframes recovered after a malfunction and replaced. */
  recoveries: number;
};

export class Engine {
  readonly state: AgentState;
  readonly world: World;
  readonly thinkEvery: number;
  /** One shared tree per profile (index-aligned with PROFILES). */
  readonly trees: readonly BehaviorTree[];
  readonly stats: EngineStats = { depletions: 0, sorties: 0, recoveries: 0 };
  readonly observers: SimObserver[] = [];

  private spawnW: Float64Array;
  private nextUid = 1;
  /** Highest slot index + 1 that may hold a live agent. */
  private highWater = 0;
  private readonly ctx: AgentCtx;
  readonly sensors: SensorSystem;
  private readonly perception = new Perception(128);
  /** Evaluation hook for track creation/updates (set by metrics). */
  trackHook?: TrackEventHook;

  constructor(cfg: EngineConfig) {
    const capacity = cfg.capacity ?? MAX_AGENTS;
    this.state = new AgentState(capacity);
    this.thinkEvery = cfg.thinkEvery ?? 5;
    const frame = new LocalFrame(DURHAM_ORIGIN);
    this.world = {
      dt: cfg.dt ?? SIM_DT,
      thinkInterval: (cfg.dt ?? SIM_DT) * (cfg.thinkEvery ?? 5),
      time: 0,
      tick: 0,
      frame,
      depots: buildDepots(frame),
      fences: buildGeofences(frame),
      helipads: buildHelipads(frame),
      powerlines: buildPowerlines(frame),
      rng: new Rng(cfg.seed),
      config: { ...DEFAULT_CONFIG, ...cfg.config },
    };
    this.sensors = new SensorSystem(capacity);
    this.trees = PROFILES.map((p) => BRAINS[p.brain].buildTree());
    this.spawnW = spawnWeights(cfg.spawnMix ?? DEFAULT_SPAWN_MIX);
    this.ctx = { s: this.state, i: 0, profile: PROFILES[0], world: this.world };
    this.setCount(cfg.count);
  }

  /** Number of live agents. */
  get count(): number {
    let n = 0;
    for (let i = 0; i < this.highWater; i++) n += this.state.alive[i];
    return n;
  }

  /** Slots [0, slotCount) may contain live agents; use for snapshot sizing. */
  get slotCount(): number {
    return this.highWater;
  }

  setSpawnMix(mix: SpawnMix): void {
    this.spawnW = spawnWeights(mix);
  }

  /**
   * Grow or shrink the population. Live agents occupy the lowest slots, so
   * shrinking despawns from the top and growing fills from the bottom.
   */
  setCount(n: number): void {
    n = Math.max(0, Math.min(this.state.capacity, Math.floor(n)));
    for (let i = 0; i < n; i++) if (!this.state.alive[i]) this.spawn(i);
    for (let i = n; i < this.highWater; i++) this.state.clear(i);
    this.highWater = n;
  }

  /** (Re)initialise slot i with a fresh agent drawn from the spawn mix. */
  spawn(i: number): void {
    const s = this.state;
    s.clear(i);
    const pid = this.world.rng.weighted(this.spawnW);
    s.alive[i] = 1;
    s.profileId[i] = pid;
    s.uid[i] = this.nextUid++;
    const ctx = this.bind(i);
    const rate = ctx.profile.sensors.beaconRateHz;
    this.sensors.resetAgent(i, this.world.time, rate > 0 ? this.world.rng.range(0, 1 / rate) : 0);
    this.trees[pid].reset(ctx);
    BRAINS[ctx.profile.brain].spawn(ctx);
  }

  /** Advance the simulation by one fixed step. */
  step(): void {
    const s = this.state;
    const w = this.world;
    const K = this.thinkEvery;
    const obs = this.observers;
    for (const o of obs) o.beforeTick?.(this);
    this.sensors.beginTick(s, this.highWater);
    for (let i = 0; i < this.highWater; i++) {
      if (!s.alive[i]) continue;
      const ctx = this.bind(i);
      s.events[i] = 0;

      // Beacons go out on their own schedule, every tick.
      this.sensors.broadcast(ctx);

      // sense → believe → think (staggered every K ticks)
      if ((w.tick + i) % K === 0) {
        this.sensors.sense(ctx, this.perception);
        const radarStd = ctx.profile.sensors.posNoiseStd * w.config.sensorNoiseMult;
        updateBelief(ctx, s.tracks, this.perception, radarStd, this.trackHook);
        const before = s.sorties[i];
        const wasGrounded = s.flags[i] & Flag.Grounded;
        this.trees[s.profileId[i]].tick(ctx);
        this.stats.sorties += s.sorties[i] - before;
        const grounded = s.flags[i] & Flag.Grounded;
        if (wasGrounded && !grounded) this.rollMalfunction(i);
        else if (!wasGrounded && grounded && !s.malfActive[i]) s.malfKind[i] = Malfunction.None;
      }

      // plan → act
      const planner = plannerFor(ctx.profile, w.config);
      s.planner[i] = PLANNER_IDS.indexOf(planner);
      PLANNERS[planner](ctx);
      controllerStep(ctx, w.dt);

      // Airspace bookkeeping: which no-fly zone (if any) the agent is in.
      const k3 = 3 * i;
      const fence = s.pos[k3 + 2] > 1 ? fenceAt(w.fences, s.pos[k3], s.pos[k3 + 1]) : -1;
      if (fence >= 0 && fence !== s.fenceIn[i]) s.events[i] |= Event.FenceEnter;
      s.fenceIn[i] = fence;

      // Out of energy in the air: it falls. Count the impact and the failed
      // mission, then launch a fresh airframe in its slot.
      const depleted = s.battery[i] <= 0;
      if (depleted) {
        this.stats.depletions++;
        s.events[i] |= Event.GroundImpact;
        if (s.missionActive[i]) {
          s.missionActive[i] = 0;
          s.missionOk[i] = 0;
          s.events[i] |= Event.MissionEnd;
        }
      }
      for (const o of obs) o.agentUpdated?.(this, i);
      if (depleted) this.spawn(i);
      else if (s.flags[i] & Flag.Respawn) {
        this.stats.recoveries++;
        this.spawn(i);
      }
    }
    w.tick++;
    w.time = w.tick * w.dt;
    for (const o of obs) o.afterTick?.(this);
  }

  /**
   * Called when agent i lifts off. With probability
   * malfunctionRate × profile.reliability.malfunctionMult, schedule a failure
   * some minutes into the flight; the brain's Malfunction subtree acts on it.
   */
  private rollMalfunction(i: number): void {
    const s = this.state;
    const w = this.world;
    const p = w.config.malfunctionRate * PROFILES[s.profileId[i]].reliability.malfunctionMult;
    s.malfKind[i] = Malfunction.None;
    if (p <= 0 || w.rng.next() >= p) return;
    s.malfKind[i] = w.rng.next() < LOST_LINK_SHARE ? Malfunction.LostLink : Malfunction.Flyaway;
    s.malfAt[i] = w.time + w.rng.range(MALF_DELAY_MIN, MALF_DELAY_MAX);
  }

  /** Force a malfunction on agent i right now (inspector / tests). */
  injectMalfunction(i: number, kind: Malfunction): void {
    const s = this.state;
    if (!s.alive[i] || s.malfActive[i]) return;
    s.malfKind[i] = kind;
    s.malfAt[i] = this.world.time;
  }

  /** Point the shared context at agent i. */
  private bind(i: number): AgentCtx {
    this.ctx.i = i;
    this.ctx.profile = PROFILES[this.state.profileId[i]];
    return this.ctx;
  }

  /** Human-readable behaviour-tree path for agent i. */
  btPath(i: number): string {
    return this.trees[this.state.profileId[i]].pathOf(this.state.btState[i]);
  }
}
