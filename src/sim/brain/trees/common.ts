/**
 * Building blocks shared by brain trees: spawning, depot lookups, objective
 * selection, and generic "fly to target" leaf helpers.
 */
import { nearFence } from '../../airspace';
import { BLACKBOARD_SLOTS, Event, Flag, Malfunction } from '../../state';
import type { AgentCtx } from '../../world';
import { Action, type BehaviorTree, type BTNode, Condition, Selector, Sequence, Status } from '../behaviorTree';

/** Everything the engine needs from a brain type. */
export type BrainModule = {
  /** Build a fresh tree instance (called once per profile). */
  buildTree(): BehaviorTree;
  /** Initialise a just-cleared agent slot: position, battery, mission. */
  spawn(ctx: AgentCtx): void;
};

/** Agents park within this radius of a depot's centre, m. */
const PAD_SPREAD = 150;

export const now = (ctx: AgentCtx): number => ctx.world.time;

/** Index into a brain's blackboard slice for the agent in `ctx`. */
export const bb = (ctx: AgentCtx, k: number): number => ctx.i * BLACKBOARD_SLOTS + k;

/** Index of the site (depot or helipad) nearest to the agent. */
export function nearestSite(ctx: AgentCtx, sites: readonly { x: number; y: number }[]): number {
  const { s, i } = ctx;
  let best = 0;
  let bestD = Infinity;
  sites.forEach((p, k) => {
    const d = (p.x - s.pos[3 * i]) ** 2 + (p.y - s.pos[3 * i + 1]) ** 2;
    if (d < bestD) {
      bestD = d;
      best = k;
    }
  });
  return best;
}

export const nearestDepot = (ctx: AgentCtx): number => nearestSite(ctx, ctx.world.depots);

/** Random landing pad around depot `k`, written into `target` (z = 0); it becomes the agent's home. */
export function setPadTarget(ctx: AgentCtx, k: number): void {
  const { s, i, world } = ctx;
  const d = world.depots[k];
  const [ox, oy] = world.rng.inDisc(PAD_SPREAD);
  s.setVec(s.target, i, d.x + ox, d.y + oy, 0);
  s.setVec(s.homePos, i, d.x + ox, d.y + oy, 0);
}

/** Random objective within the profile's operating radius of the origin. */
export function pickObjective(ctx: AgentCtx, minDistFromAgent = 1500): void {
  const { s, i, world, profile } = ctx;
  const x = s.pos[3 * i];
  const y = s.pos[3 * i + 1];
  let ox = 0;
  let oy = 0;
  // Rejection-sample a point that isn't trivially close to where we are.
  for (let tries = 0; tries < 16; tries++) {
    [ox, oy] = world.rng.inDisc(profile.mission.operatingRadius);
    // Cooperative operators never plan objectives inside (or hugging) a no-fly zone.
    if (profile.cooperative && nearFence(world.fences, ox, oy, 300)) continue;
    if (Math.hypot(ox - x, oy - y) >= minDistFromAgent) break;
  }
  s.setVec(s.objective, i, ox, oy, profile.mission.workAlt);
}

/** Place a cleared slot on the ground at a random depot with a full battery. */
export function spawnAtDepot(ctx: AgentCtx): void {
  const { s, i, world } = ctx;
  const k = world.rng.int(world.depots.length);
  s.home[i] = k;
  setPadTarget(ctx, k);
  parkAt(ctx, s.target[3 * i], s.target[3 * i + 1]);
}

/**
 * Put a cleared slot on the ground at (x, y), which becomes its home and
 * first target, facing a random way with a full battery.
 */
export function parkAt(ctx: AgentCtx, x: number, y: number): void {
  const { s, i, world, profile } = ctx;
  s.setVec(s.homePos, i, x, y, 0);
  s.setVec(s.pos, i, x, y, 0);
  s.setVec(s.target, i, x, y, 0);
  s.heading[i] = world.rng.range(-Math.PI, Math.PI);
  s.battery[i] = profile.airframe.batteryWh;
  s.flags[i] = Flag.Grounded;
}

export function horizDistToTarget(ctx: AgentCtx): number {
  const { s, i } = ctx;
  return Math.hypot(s.target[3 * i] - s.pos[3 * i], s.target[3 * i + 1] - s.pos[3 * i + 1]);
}

export function batteryFrac(ctx: AgentCtx): number {
  return ctx.s.battery[ctx.i] / ctx.profile.airframe.batteryWh;
}

export function hasFlag(ctx: AgentCtx, f: number): boolean {
  return (ctx.s.flags[ctx.i] & f) !== 0;
}

export function setFlag(ctx: AgentCtx, f: number, on: boolean): void {
  if (on) ctx.s.flags[ctx.i] |= f;
  else ctx.s.flags[ctx.i] &= ~f;
}

/** Vertical descent onto the current target's x/y; marks the agent grounded on touchdown. */
export function land(): Action {
  return new Action('Land', {
    enter(ctx) {
      ctx.s.target[3 * ctx.i + 2] = 0;
      ctx.s.targetSpeed[ctx.i] = 1; // only small horizontal corrections
    },
    tick: touchdown,
  });
}

/** Wait until the airframe is within 0.2 m of the ground, then park it. */
function touchdown(ctx: AgentCtx): Status {
  if (ctx.s.pos[3 * ctx.i + 2] > 0.2) return Status.Running;
  ctx.s.setVec(ctx.s.vel, ctx.i, 0, 0, 0);
  ctx.s.pos[3 * ctx.i + 2] = 0;
  setFlag(ctx, Flag.Grounded, true);
  return Status.Success;
}

/** Fuel or battery below the profile's reserve while still flying outbound. */
export function lowReserve(ctx: AgentCtx): boolean {
  return (
    batteryFrac(ctx) < ctx.profile.mission.reserveFrac &&
    !hasFlag(ctx, Flag.Returning) &&
    !hasFlag(ctx, Flag.Grounded)
  );
}

/**
 * Wait out the turnaround on the ground (scaled by a random factor in
 * [lo, hi)), refill, and close the mission as completed. `onReady` runs last,
 * so any RNG draws it makes happen after the turnaround draw.
 */
export function turnaround(name: string, [lo, hi]: [number, number], onReady?: (ctx: AgentCtx) => void): Action {
  return new Action(name, {
    enter(ctx) {
      ctx.s.timer[ctx.i] = now(ctx) + ctx.profile.mission.turnaroundSec * ctx.world.rng.range(lo, hi);
    },
    tick(ctx) {
      if (now(ctx) < ctx.s.timer[ctx.i]) return Status.Running;
      ctx.s.battery[ctx.i] = ctx.profile.airframe.batteryWh;
      endMission(ctx, true);
      setFlag(ctx, Flag.Returning, false);
      onReady?.(ctx);
      return Status.Success;
    },
  });
}

// ---------------------------------------------------------------------------
// Missions: bookkeeping consumed by metrics.
// ---------------------------------------------------------------------------

/**
 * Mark the start of a mission (a sortie from takeoff to its planned end).
 * `idealDist` is the straight-line length of the planned route; the ideal
 * duration adds climb/descent at max climb rate and the planned dwell.
 */
export function beginMission(ctx: AgentCtx, idealDist: number): void {
  const { s, i, world, profile } = ctx;
  const m = profile.mission;
  s.missionActive[i] = 1;
  s.missionStart[i] = world.time;
  s.missionDist[i] = 0;
  s.missionEnergy[i] = 0;
  s.idealDist[i] = idealDist;
  s.idealTime[i] = idealDist / m.cruiseSpeed + (2 * s.cruiseAlt[i]) / profile.airframe.maxClimbRate + m.dwellSec;
  s.events[i] |= Event.MissionStart;
}

/** Add planned route length to the current mission (for incrementally planned routes). */
export function extendMission(ctx: AgentCtx, extraDist: number): void {
  const { s, i, profile } = ctx;
  s.idealDist[ctx.i] += extraDist;
  s.idealTime[i] += extraDist / profile.mission.cruiseSpeed;
}

/** End the current mission, if any. Completed missions count as sorties. */
export function endMission(ctx: AgentCtx, completed: boolean): void {
  const { s, i } = ctx;
  if (!s.missionActive[i]) return;
  s.missionActive[i] = 0;
  s.missionOk[i] = completed ? 1 : 0;
  if (completed) s.sorties[i]++;
  s.events[i] |= Event.MissionEnd;
}

// ---------------------------------------------------------------------------
// Malfunctions: a subtree every brain mounts first under its Root.
// ---------------------------------------------------------------------------

/** Lost-link hold time before the autopilot's return-to-home kicks in, s. */
const LOST_LINK_HOLD = 30;
/** Flyaway drift speed as a fraction of cruise speed. */
const FLYAWAY_SPEED = 0.7;

/**
 * The failure modes are scheduled by the engine when a flight starts (see
 * Engine.rollMalfunction). This subtree carries them out so they show in the
 * behaviour-tree path:
 *
 *   Malfunction (Sequence)
 *   ├── Malfunction?        scheduled failure is due (or already active)
 *   ├── Activate            abort the mission, raise the event
 *   └── FailureMode (Selector)
 *       ├── LostLink   LostLink? → HoverInPlace (30 s) → ReturnHome → Land → Recover
 *       └── Flyaway    Flyaway?  → Drift (random heading until reserve) → Autoland → Recover
 *
 * `goHome` writes the brain's home landing point into `target` (z = 0).
 * `Recover` waits on the ground, then asks the engine for a fresh airframe.
 */
export function malfunctionBranch(goHome: (ctx: AgentCtx) => void): BTNode {
  const recover = () =>
    new Action('Recover', {
      enter(ctx) {
        ctx.s.timer[ctx.i] = now(ctx) + ctx.profile.mission.turnaroundSec;
      },
      tick(ctx) {
        if (now(ctx) < ctx.s.timer[ctx.i]) return Status.Running;
        setFlag(ctx, Flag.Respawn, true);
        return Status.Success;
      },
    });

  return new Sequence('Malfunction', [
    new Condition(
      'Malfunction?',
      (ctx) =>
        ctx.s.malfActive[ctx.i] === 1 ||
        (ctx.s.malfKind[ctx.i] !== Malfunction.None &&
          now(ctx) >= ctx.s.malfAt[ctx.i] &&
          !hasFlag(ctx, Flag.Grounded)),
    ),
    new Action('Activate', (ctx) => {
      if (!ctx.s.malfActive[ctx.i]) {
        ctx.s.malfActive[ctx.i] = 1;
        ctx.s.events[ctx.i] |= Event.MalfunctionStart;
        endMission(ctx, false);
      }
      return Status.Success;
    }),
    new Selector('FailureMode', [
      new Sequence('LostLink', [
        new Condition('LostLink?', (ctx) => ctx.s.malfKind[ctx.i] === Malfunction.LostLink),
        new Action('HoverInPlace', {
          enter(ctx) {
            const { s, i } = ctx;
            s.setVec(s.target, i, s.pos[3 * i], s.pos[3 * i + 1], s.pos[3 * i + 2]);
            s.targetSpeed[i] = 0;
            s.timer[i] = now(ctx) + LOST_LINK_HOLD;
          },
          tick: (ctx) => (now(ctx) >= ctx.s.timer[ctx.i] ? Status.Success : Status.Running),
        }),
        new Action('ReturnHome', {
          enter(ctx) {
            const { s, i, profile } = ctx;
            const alt = Math.max(s.pos[3 * i + 2], profile.mission.cruiseAltMin);
            goHome(ctx);
            s.target[3 * i + 2] = alt;
            s.targetSpeed[i] = profile.mission.cruiseSpeed;
          },
          tick: (ctx) => (horizDistToTarget(ctx) < 5 ? Status.Success : Status.Running),
        }),
        land(),
        recover(),
      ]),
      new Sequence('Flyaway', [
        new Condition('Flyaway?', (ctx) => ctx.s.malfKind[ctx.i] === Malfunction.Flyaway),
        new Action('Drift', {
          enter(ctx) {
            // The drift heading lives in the timer slot; the target is
            // re-projected 2 km ahead along it every think-step.
            ctx.s.cruiseAlt[ctx.i] = ctx.s.pos[3 * ctx.i + 2];
            ctx.s.timer[ctx.i] = ctx.world.rng.range(-Math.PI, Math.PI);
          },
          tick(ctx) {
            const { s, i, profile } = ctx;
            if (batteryFrac(ctx) <= profile.mission.reserveFrac) {
              s.setVec(s.target, i, s.pos[3 * i], s.pos[3 * i + 1], s.pos[3 * i + 2]);
              return Status.Success;
            }
            const h = s.timer[i];
            const x = s.pos[3 * i] + Math.sin(h) * 2000;
            const y = s.pos[3 * i + 1] + Math.cos(h) * 2000;
            s.setVec(s.target, i, x, y, s.cruiseAlt[i]);
            s.targetSpeed[i] = profile.mission.cruiseSpeed * FLYAWAY_SPEED;
            return Status.Running;
          },
        }),
        new Action('Autoland', {
          enter(ctx) {
            const { s, i } = ctx;
            s.setVec(s.target, i, s.pos[3 * i], s.pos[3 * i + 1], 0);
            s.targetSpeed[i] = 1;
          },
          tick: touchdown,
        }),
        recover(),
      ]),
    ]),
  ]);
}

/** Home landing point = the agent's stored home position. */
export function goHomePos(ctx: AgentCtx): void {
  const { s, i } = ctx;
  s.setVec(s.target, i, s.homePos[3 * i], s.homePos[3 * i + 1], 0);
}
