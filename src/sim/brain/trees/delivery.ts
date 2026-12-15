/**
 * Delivery drone brain.
 *
 *   Root (Selector)
 *   ├── BatteryInterrupt (Sequence)            — preempts the mission
 *   │   ├── LowBattery?   battery < reserve and not already returning
 *   │   ├── ReturnToDepot
 *   │   ├── Land
 *   │   └── Recharge
 *   └── Mission (Sequence)
 *       ├── Preflight     wait for launch slot
 *       ├── Takeoff       climb to a cruise altitude in [60, 120] m
 *       ├── Cruise        fly to the dropoff at cruise altitude
 *       ├── Descend       drop to the work altitude (15 m)
 *       ├── Drop          hover for the dwell time (3 s)
 *       ├── ReturnToDepot fly to the nearest depot at cruise altitude
 *       ├── Land
 *       └── Recharge      wait turnaround, refill battery, pick new dropoff
 *
 * Mission parameters (altitudes, speeds, dwell, reserve) come from the
 * profile's `mission` block, so variants need no code changes.
 */
import { Flag } from '../../state';
import type { AgentCtx } from '../../world';
import { Action, BehaviorTree, Condition, Selector, Sequence, Status } from '../behaviorTree';
import {
  type BrainModule,
  batteryFrac,
  hasFlag,
  horizDistToTarget,
  nearestDepot,
  pickObjective,
  setFlag,
  setPadTarget,
  spawnAtDepot,
} from './common';

/** Horizontal arrival tolerance, m. */
const ARRIVE_TOL = 5;
/** Vertical arrival tolerance, m. */
const ALT_TOL = 1;
/** Max random delay before an agent's first launch, s (staggers the start). */
const INITIAL_LAUNCH_WINDOW = 120;

const now = (ctx: AgentCtx) => ctx.world.time;

function returnToDepot(): Action {
  return new Action('ReturnToDepot', {
    enter(ctx) {
      setFlag(ctx, Flag.Returning, true);
      const k = nearestDepot(ctx);
      ctx.s.home[ctx.i] = k;
      setPadTarget(ctx, k);
      ctx.s.target[3 * ctx.i + 2] = Math.max(ctx.s.cruiseAlt[ctx.i], ctx.profile.mission.cruiseAltMin);
      ctx.s.targetSpeed[ctx.i] = ctx.profile.mission.cruiseSpeed;
    },
    tick: (ctx) => (horizDistToTarget(ctx) < ARRIVE_TOL ? Status.Success : Status.Running),
  });
}

function land(): Action {
  return new Action('Land', {
    enter(ctx) {
      ctx.s.target[3 * ctx.i + 2] = 0;
      ctx.s.targetSpeed[ctx.i] = 1; // only small horizontal corrections
    },
    tick(ctx) {
      if (ctx.s.pos[3 * ctx.i + 2] > 0.2) return Status.Running;
      ctx.s.setVec(ctx.s.vel, ctx.i, 0, 0, 0);
      setFlag(ctx, Flag.Grounded, true);
      return Status.Success;
    },
  });
}

function recharge(): Action {
  return new Action('Recharge', {
    enter(ctx) {
      const t = ctx.profile.mission.turnaroundSec * ctx.world.rng.range(0.8, 1.2);
      ctx.s.timer[ctx.i] = now(ctx) + t;
    },
    tick(ctx) {
      if (now(ctx) < ctx.s.timer[ctx.i]) return Status.Running;
      const { s, i } = ctx;
      s.battery[i] = ctx.profile.airframe.batteryWh;
      s.sorties[i]++;
      setFlag(ctx, Flag.Returning, false);
      pickObjective(ctx);
      return Status.Success;
    },
  });
}

function buildTree(): BehaviorTree {
  const interrupt = new Sequence('BatteryInterrupt', [
    new Condition(
      'LowBattery?',
      (ctx) =>
        batteryFrac(ctx) < ctx.profile.mission.reserveFrac &&
        !hasFlag(ctx, Flag.Returning) &&
        !hasFlag(ctx, Flag.Grounded),
    ),
    returnToDepot(),
    land(),
    recharge(),
  ]);

  const mission = new Sequence('Mission', [
    new Action('Preflight', (ctx) => (now(ctx) >= ctx.s.timer[ctx.i] ? Status.Success : Status.Running)),
    new Action('Takeoff', {
      enter(ctx) {
        const { s, i, world, profile } = ctx;
        const m = profile.mission;
        s.cruiseAlt[i] = world.rng.range(m.cruiseAltMin, m.cruiseAltMax);
        s.setVec(s.target, i, s.pos[3 * i], s.pos[3 * i + 1], s.cruiseAlt[i]);
        s.targetSpeed[i] = 0;
        setFlag(ctx, Flag.Grounded, false);
      },
      tick: (ctx) =>
        ctx.s.pos[3 * ctx.i + 2] >= ctx.s.cruiseAlt[ctx.i] - ALT_TOL ? Status.Success : Status.Running,
    }),
    new Action('Cruise', {
      enter(ctx) {
        const { s, i, profile } = ctx;
        s.setVec(s.target, i, s.objective[3 * i], s.objective[3 * i + 1], s.cruiseAlt[i]);
        s.targetSpeed[i] = profile.mission.cruiseSpeed;
      },
      tick: (ctx) => (horizDistToTarget(ctx) < ARRIVE_TOL ? Status.Success : Status.Running),
    }),
    new Action('Descend', {
      enter(ctx) {
        ctx.s.target[3 * ctx.i + 2] = ctx.profile.mission.workAlt;
        ctx.s.targetSpeed[ctx.i] = 1;
      },
      tick: (ctx) =>
        ctx.s.pos[3 * ctx.i + 2] <= ctx.profile.mission.workAlt + ALT_TOL ? Status.Success : Status.Running,
    }),
    new Action('Drop', {
      enter(ctx) {
        ctx.s.timer[ctx.i] = now(ctx) + ctx.profile.mission.dwellSec;
      },
      tick: (ctx) => (now(ctx) >= ctx.s.timer[ctx.i] ? Status.Success : Status.Running),
    }),
    returnToDepot(),
    land(),
    recharge(),
  ]);

  return new BehaviorTree(new Selector('Root', [interrupt, mission]));
}

export const deliveryBrain: BrainModule = {
  buildTree,
  spawn(ctx) {
    spawnAtDepot(ctx);
    pickObjective(ctx);
    ctx.s.timer[ctx.i] = ctx.world.time + ctx.world.rng.range(0, INITIAL_LAUNCH_WINDOW);
  },
};
