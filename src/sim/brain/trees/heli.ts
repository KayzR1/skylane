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
import { Flag } from '../../state';
import type { AgentCtx } from '../../world';
import { Action, BehaviorTree, Condition, Selector, Sequence, Status } from '../behaviorTree';
import {
  type BrainModule,
  beginMission,
  bb,
  endMission,
  horizDistToTarget,
  land,
  lowReserve,
  nearestSite,
  now,
  parkAt,
  setFlag,
  turnaround,
} from './common';
import { malfunctionBranch } from './malfunction';

const ARRIVE_TOL = 10;
const ALT_TOL = 2;
/** Max random delay before the first call, s. */
const INITIAL_CALL_WINDOW = 1200;


function padTarget(ctx: AgentCtx, k: number): void {
  const p = ctx.world.helipads[k];
  ctx.s.setVec(ctx.s.target, ctx.i, p.x, p.y, 0);
}

const nearestPad = (ctx: AgentCtx): number => nearestSite(ctx, ctx.world.helipads);

function goHomePad(ctx: AgentCtx): void {
  padTarget(ctx, nearestPad(ctx));
}

function buildTree(): BehaviorTree {
  const divert = new Sequence('FuelDivert', [
    new Condition('LowFuel?', lowReserve),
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
    turnaround('Turnaround', [0.6, 1.6], (ctx) => {
      ctx.s.blackboard[bb(ctx, 0)] = nearestPad(ctx);
    }),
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
    turnaround('Turnaround', [0.6, 1.6], (ctx) => {
      ctx.s.blackboard[bb(ctx, 0)] = nearestPad(ctx);
    }),
  ]);

  return new BehaviorTree(new Selector('Root', [malfunctionBranch(goHomePad), divert, medevac]));
}

export const heliBrain: BrainModule = {
  buildTree,
  spawn(ctx) {
    const { s, i, world } = ctx;
    const k = world.rng.int(world.helipads.length);
    const p = world.helipads[k];
    s.blackboard[bb(ctx, 0)] = k;
    parkAt(ctx, p.x, p.y);
    s.setVec(s.objective, i, p.x, p.y, 0);
    s.timer[i] = world.time + world.rng.range(0, INITIAL_CALL_WINDOW);
  },
};
