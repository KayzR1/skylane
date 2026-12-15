/**
 * Building blocks shared by brain trees: spawning, depot lookups, objective
 * selection, and generic "fly to target" leaf helpers.
 */
import { Flag } from '../../state';
import type { AgentCtx } from '../../world';
import { Action, type BehaviorTree, Status } from '../behaviorTree';

/** Everything the engine needs from a brain type. */
export type BrainModule = {
  /** Build a fresh tree instance (called once per profile). */
  buildTree(): BehaviorTree;
  /** Initialise a just-cleared agent slot: position, battery, mission. */
  spawn(ctx: AgentCtx): void;
};

/** Agents park within this radius of a depot's centre, m. */
const PAD_SPREAD = 60;

export function nearestDepot(ctx: AgentCtx): number {
  const { s, i, world } = ctx;
  const x = s.pos[3 * i];
  const y = s.pos[3 * i + 1];
  let best = 0;
  let bestD = Infinity;
  world.depots.forEach((d, k) => {
    const dd = (d.x - x) ** 2 + (d.y - y) ** 2;
    if (dd < bestD) {
      bestD = dd;
      best = k;
    }
  });
  return best;
}

/** Random landing pad around depot `k`, written into `target` (z = 0). */
export function setPadTarget(ctx: AgentCtx, k: number): void {
  const { s, i, world } = ctx;
  const d = world.depots[k];
  const [ox, oy] = world.rng.inDisc(PAD_SPREAD);
  s.setVec(s.target, i, d.x + ox, d.y + oy, 0);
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
    if (Math.hypot(ox - x, oy - y) >= minDistFromAgent) break;
  }
  s.setVec(s.objective, i, ox, oy, profile.mission.workAlt);
}

/** Place a cleared slot on the ground at a random depot with a full battery. */
export function spawnAtDepot(ctx: AgentCtx): void {
  const { s, i, world, profile } = ctx;
  const k = world.rng.int(world.depots.length);
  s.home[i] = k;
  setPadTarget(ctx, k);
  s.pos[3 * i] = s.target[3 * i];
  s.pos[3 * i + 1] = s.target[3 * i + 1];
  s.pos[3 * i + 2] = 0;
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
    tick(ctx) {
      if (ctx.s.pos[3 * ctx.i + 2] > 0.2) return Status.Running;
      ctx.s.setVec(ctx.s.vel, ctx.i, 0, 0, 0);
      ctx.s.pos[3 * ctx.i + 2] = 0; // settle onto the pad
      setFlag(ctx, Flag.Grounded, true);
      return Status.Success;
    },
  });
}
