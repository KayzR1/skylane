/**
 * Medical supply drone brain: urgent point-to-point legs from a hospital pad.
 *
 *   Root (Selector)
 *   ├── Malfunction (Sequence)               — scheduled failure (see common.ts)
 *   ├── BatteryInterrupt (Sequence)          — preempts the mission
 *   │   ├── LowBattery?
 *   │   ├── AbortMission
 *   │   ├── ReturnToPad
 *   │   ├── Land
 *   │   └── Turnaround
 *   └── Mission (Sequence)
 *       ├── Dispatch      wait for the next call, then for the pad's launch slot
 *       ├── Takeoff       climb straight out toward the dropoff
 *       ├── Cruise        direct leg to the dropoff (clinic, lab, ambulance)
 *       ├── Descend       drop to the hand-over altitude
 *       ├── HandOver      hover for the dwell time; raises Event.Delivered
 *       ├── ReturnToPad   fly back to its own hospital pad
 *       ├── Land
 *       └── Turnaround    recharge, restock, pick the next dropoff
 *
 * The drone's priority (profile data) is what makes it "urgent": ORCA gives
 * it zero responsibility against lower-priority cooperative traffic, so they
 * get out of its way. Nothing here special-cases that.
 *
 * Blackboard layout: [0] home helipad index.
 */
import { BLACKBOARD_SLOTS, Event, Flag } from '../../state';
import type { AgentCtx } from '../../world';
import { Action, BehaviorTree, Condition, Selector, Sequence, Status } from '../behaviorTree';
import {
  type BrainModule,
  batteryFrac,
  beginMission,
  endMission,
  goHomePos,
  hasFlag,
  horizDistToTarget,
  land,
  malfunctionBranch,
  pickObjectiveNear,
  setFlag,
} from './common';

const ARRIVE_TOL = 5;
const ALT_TOL = 1;
/** Medical drones park on a ring around the hospital's heli pad, m. */
const PAD_RING_MIN = 120;
const PAD_RING_MAX = 220;
/** Dropoffs lie this far from the home hospital, m. */
const DROPOFF_MIN = 3000;
const DROPOFF_MAX = 15_000;
/** Max random delay before the first call, s. */
const INITIAL_CALL_WINDOW = 180;
/** Minimum spacing between launches from one hospital, s. */
const LAUNCH_INTERVAL = 5;
/** Horizontal speed during the departure climb, as a fraction of cruise. */
const DEPARTURE_SPEED = 0.35;

const now = (ctx: AgentCtx) => ctx.world.time;
const padIndex = (ctx: AgentCtx) => ctx.s.blackboard[ctx.i * BLACKBOARD_SLOTS];

function homePad(ctx: AgentCtx) {
  return ctx.world.helipads[padIndex(ctx)] ?? { x: 0, y: 0, nextLaunch: 0 };
}

function pickDropoff(ctx: AgentCtx): void {
  const p = homePad(ctx);
  pickObjectiveNear(ctx, p.x, p.y, DROPOFF_MIN, DROPOFF_MAX);
}

function returnToPad(): Action {
  return new Action('ReturnToPad', {
    enter(ctx) {
      const { s, i, profile } = ctx;
      setFlag(ctx, Flag.Returning, true);
      goHomePos(ctx);
      s.target[3 * i + 2] = Math.max(s.cruiseAlt[i], profile.mission.cruiseAltMin);
      s.targetSpeed[i] = profile.mission.cruiseSpeed;
    },
    tick: (ctx) => (horizDistToTarget(ctx) < ARRIVE_TOL ? Status.Success : Status.Running),
  });
}

function turnaround(): Action {
  return new Action('Turnaround', {
    enter(ctx) {
      const t = ctx.profile.mission.turnaroundSec * ctx.world.rng.range(0.8, 1.5);
      ctx.s.timer[ctx.i] = now(ctx) + t;
    },
    tick(ctx) {
      if (now(ctx) < ctx.s.timer[ctx.i]) return Status.Running;
      ctx.s.battery[ctx.i] = ctx.profile.airframe.batteryWh;
      endMission(ctx, true);
      setFlag(ctx, Flag.Returning, false);
      pickDropoff(ctx);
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
    new Action('AbortMission', (ctx) => {
      endMission(ctx, false);
      return Status.Success;
    }),
    returnToPad(),
    land(),
    turnaround(),
  ]);

  const mission = new Sequence('Mission', [
    new Action('Dispatch', (ctx) => {
      if (now(ctx) < ctx.s.timer[ctx.i]) return Status.Running;
      const pad = homePad(ctx);
      if (now(ctx) < pad.nextLaunch) return Status.Running;
      pad.nextLaunch = now(ctx) + LAUNCH_INTERVAL;
      return Status.Success;
    }),
    new Action('Takeoff', {
      enter(ctx) {
        const { s, i, world, profile } = ctx;
        const m = profile.mission;
        s.cruiseAlt[i] = world.rng.range(m.cruiseAltMin, m.cruiseAltMax);
        s.setVec(s.target, i, s.objective[3 * i], s.objective[3 * i + 1], s.cruiseAlt[i]);
        s.targetSpeed[i] = m.cruiseSpeed * DEPARTURE_SPEED;
        setFlag(ctx, Flag.Grounded, false);
        const leg = Math.hypot(s.objective[3 * i] - s.pos[3 * i], s.objective[3 * i + 1] - s.pos[3 * i + 1]);
        beginMission(ctx, 2 * leg);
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
    new Action('HandOver', {
      enter(ctx) {
        ctx.s.timer[ctx.i] = now(ctx) + ctx.profile.mission.dwellSec;
        ctx.s.events[ctx.i] |= Event.Delivered;
      },
      tick: (ctx) => (now(ctx) >= ctx.s.timer[ctx.i] ? Status.Success : Status.Running),
    }),
    returnToPad(),
    land(),
    turnaround(),
  ]);

  return new BehaviorTree(new Selector('Root', [malfunctionBranch(goHomePos), interrupt, mission]));
}

export const medicalBrain: BrainModule = {
  buildTree,
  spawn(ctx) {
    const { s, i, world, profile } = ctx;
    const k = world.rng.int(Math.max(1, world.helipads.length));
    s.blackboard[i * BLACKBOARD_SLOTS] = k;
    const p = homePad(ctx);
    const r = world.rng.range(PAD_RING_MIN, PAD_RING_MAX);
    const th = world.rng.range(-Math.PI, Math.PI);
    const x = p.x + r * Math.sin(th);
    const y = p.y + r * Math.cos(th);
    s.setVec(s.homePos, i, x, y, 0);
    s.setVec(s.pos, i, x, y, 0);
    s.setVec(s.target, i, x, y, 0);
    s.heading[i] = world.rng.range(-Math.PI, Math.PI);
    s.battery[i] = profile.airframe.batteryWh;
    s.flags[i] = Flag.Grounded;
    pickDropoff(ctx);
    s.timer[i] = world.time + world.rng.range(0, INITIAL_CALL_WINDOW);
  },
};
