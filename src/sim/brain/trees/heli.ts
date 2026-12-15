/**
 * Air-ambulance helicopter brain — crewed medevac between hospital helipads.
 *
 * Flies point-to-point at 150–300 m and 60 m/s, broadcasts no drone beacon
 * (it carries ADS-B, which drones here don't receive), and never yields:
 * it is the highest-priority traffic and everyone else must keep clear.
 *
 *   Root (Selector)
 *   ├── Malfunction (Sequence)    scheduled failure (crewed: rate ×0 by profile)
 *   ├── FuelDivert (Sequence)     LowFuel? → AbortFlight → DivertNearestPad → Land → Turnaround
 *   └── Medevac (Sequence)
 *       ├── Standby     wait for a call
 *       ├── Liftoff     pick a destination hospital, climb vertically
 *       ├── Transit     straight line to the destination pad
 *       ├── Land
 *       └── Turnaround  hand over the patient, refuel, wait
 *
 * Blackboard: [0] current helipad index, [1] destination helipad index.
 */
import { BLACKBOARD_SLOTS, Flag } from '../../state';
import type { AgentCtx } from '../../world';
import { Action, BehaviorTree, Condition, Selector, Sequence, Status } from '../behaviorTree';
import {
  type BrainModule,
  batteryFrac,
  beginMission,
  endMission,
  hasFlag,
  horizDistToTarget,
  land,
  malfunctionBranch,
  setFlag,
} from './common';

const ARRIVE_TOL = 10;
const ALT_TOL = 2;
/** Max random delay before the first call, s. */
const INITIAL_CALL_WINDOW = 1200;

const now = (ctx: AgentCtx) => ctx.world.time;
const bb = (ctx: AgentCtx, k: number) => ctx.i * BLACKBOARD_SLOTS + k;

function padTarget(ctx: AgentCtx, k: number): void {
  const p = ctx.world.helipads[k];
  ctx.s.setVec(ctx.s.target, ctx.i, p.x, p.y, 0);
}

function nearestPad(ctx: AgentCtx): number {
  const { s, i, world } = ctx;
  let best = 0;
  let bestD = Infinity;
  world.helipads.forEach((p, k) => {
    const d = Math.hypot(p.x - s.pos[3 * i], p.y - s.pos[3 * i + 1]);
    if (d < bestD) {
      bestD = d;
      best = k;
    }
  });
  return best;
}

function goHomePad(ctx: AgentCtx): void {
  padTarget(ctx, nearestPad(ctx));
}

function turnaround(): Action {
  return new Action('Turnaround', {
    enter(ctx) {
      ctx.s.timer[ctx.i] = now(ctx) + ctx.profile.mission.turnaroundSec * ctx.world.rng.range(0.6, 1.6);
    },
    tick(ctx) {
      if (now(ctx) < ctx.s.timer[ctx.i]) return Status.Running;
      ctx.s.battery[ctx.i] = ctx.profile.airframe.batteryWh;
      ctx.s.blackboard[bb(ctx, 0)] = nearestPad(ctx);
      endMission(ctx, true);
      setFlag(ctx, Flag.Returning, false);
      return Status.Success;
    },
  });
}

function buildTree(): BehaviorTree {
  const divert = new Sequence('FuelDivert', [
    new Condition(
      'LowFuel?',
      (ctx) =>
        batteryFrac(ctx) < ctx.profile.mission.reserveFrac &&
        !hasFlag(ctx, Flag.Returning) &&
        !hasFlag(ctx, Flag.Grounded),
    ),
    new Action('AbortFlight', (ctx) => {
      endMission(ctx, false);
      return Status.Success;
    }),
    new Action('DivertNearestPad', {
      enter(ctx) {
        setFlag(ctx, Flag.Returning, true);
        const z = ctx.s.cruiseAlt[ctx.i];
        goHomePad(ctx);
        ctx.s.target[3 * ctx.i + 2] = z;
        ctx.s.targetSpeed[ctx.i] = ctx.profile.mission.cruiseSpeed;
      },
      tick: (ctx) => (horizDistToTarget(ctx) < ARRIVE_TOL ? Status.Success : Status.Running),
    }),
    land(),
    turnaround(),
  ]);

  const medevac = new Sequence('Medevac', [
    new Action('Standby', (ctx) => (now(ctx) >= ctx.s.timer[ctx.i] ? Status.Success : Status.Running)),
    new Action('Liftoff', {
      enter(ctx) {
        const { s, i, world, profile } = ctx;
        const m = profile.mission;
        const from = s.blackboard[bb(ctx, 0)];
        const n = world.helipads.length;
        const to = n > 1 ? (from + 1 + world.rng.int(n - 1)) % n : from;
        s.blackboard[bb(ctx, 1)] = to;
        const dst = world.helipads[to];
        s.setVec(s.objective, i, dst.x, dst.y, 0);
        s.cruiseAlt[i] = world.rng.range(m.cruiseAltMin, m.cruiseAltMax);
        s.setVec(s.target, i, s.pos[3 * i], s.pos[3 * i + 1], s.cruiseAlt[i]);
        s.targetSpeed[i] = 0;
        setFlag(ctx, Flag.Grounded, false);
        beginMission(ctx, Math.hypot(dst.x - s.pos[3 * i], dst.y - s.pos[3 * i + 1]));
      },
      tick: (ctx) =>
        ctx.s.pos[3 * ctx.i + 2] >= ctx.s.cruiseAlt[ctx.i] - ALT_TOL ? Status.Success : Status.Running,
    }),
    new Action('Transit', {
      enter(ctx) {
        const { s, i, profile } = ctx;
        s.setVec(s.target, i, s.objective[3 * i], s.objective[3 * i + 1], s.cruiseAlt[i]);
        s.targetSpeed[i] = profile.mission.cruiseSpeed;
      },
      tick: (ctx) => (horizDistToTarget(ctx) < ARRIVE_TOL ? Status.Success : Status.Running),
    }),
    land(),
    turnaround(),
  ]);

  return new BehaviorTree(new Selector('Root', [malfunctionBranch(goHomePad), divert, medevac]));
}

export const heliBrain: BrainModule = {
  buildTree,
  spawn(ctx) {
    const { s, i, world, profile } = ctx;
    const k = world.rng.int(Math.max(1, world.helipads.length));
    const p = world.helipads[k] ?? { x: 0, y: 0 };
    s.blackboard[bb(ctx, 0)] = k;
    s.setVec(s.homePos, i, p.x, p.y, 0);
    s.setVec(s.pos, i, p.x, p.y, 0);
    s.setVec(s.target, i, p.x, p.y, 0);
    s.setVec(s.objective, i, p.x, p.y, 0);
    s.heading[i] = world.rng.range(-Math.PI, Math.PI);
    s.battery[i] = profile.airframe.batteryWh;
    s.flags[i] = Flag.Grounded;
    s.timer[i] = world.time + world.rng.range(0, INITIAL_CALL_WINDOW);
  },
};
