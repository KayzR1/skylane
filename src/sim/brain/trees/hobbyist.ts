/**
 * Hobbyist brain — a recreational pilot flying line-of-sight from a park.
 *
 * No beacon, no flight plan, no yielding: the hobbyist wanders between a few
 * random waypoints near the launch site at low altitude, sometimes loitering
 * to film something. Some launch sites are close to a no-fly zone, and some
 * sessions stray inside it — the "didn't check the map" failure mode that
 * geofence metrics are meant to catch.
 *
 *   Root (Selector)
 *   ├── Malfunction (Sequence)        scheduled failure (see common.ts)
 *   ├── BatteryInterrupt (Sequence)   LowBattery? → AbortSession → ReturnHome → Land → Rest
 *   └── Session (Sequence)
 *       ├── Preflight   wait (staggers launches)
 *       ├── Launch      climb to a low altitude, plan 3–7 waypoints
 *       ├── Wander      fly waypoint to waypoint, sometimes loiter
 *       ├── ReturnHome  fly back to the launch site
 *       ├── Land
 *       └── Rest        swap batteries, wait, go again
 *
 * Blackboard layout (BLACKBOARD_SLOTS per agent):
 *   [0] waypoints remaining   [1] stray waypoint index (−1 = none)
 *   [2] loiter-until time (0 = flying)   [3] stray fence index (−1 = none)
 */
import { BLACKBOARD_SLOTS, Flag } from '../../state';
import type { AgentCtx } from '../../world';
import { Action, BehaviorTree, Condition, Selector, Sequence, Status } from '../behaviorTree';
import {
  type BrainModule,
  batteryFrac,
  beginMission,
  endMission,
  extendMission,
  goHomePos,
  hasFlag,
  horizDistToTarget,
  land,
  malfunctionBranch,
  setFlag,
} from './common';

const ARRIVE_TOL = 8;
const ALT_TOL = 1;
/** Max random delay before the first session, s. */
const INITIAL_LAUNCH_WINDOW = 900;
/** Waypoints stay within this radius of the launch site, m. */
const WANDER_RADIUS = 1500;
/** Probability a launch site is picked next to a geofence. */
const NEAR_FENCE_SITE = 0.4;
/** Probability a session includes a waypoint inside a nearby geofence. */
const STRAY_PROB = 0.25;
/** A fence is "nearby" (eligible for a stray) within this distance of home, m. */
const STRAY_REACH = 3500;
/** Probability of loitering at each waypoint. */
const LOITER_PROB = 0.35;

const now = (ctx: AgentCtx) => ctx.world.time;
const bb = (ctx: AgentCtx, k: number) => ctx.i * BLACKBOARD_SLOTS + k;

/** Index of the nearest fence to home within STRAY_REACH of its edge, or −1. */
function nearbyFence(ctx: AgentCtx): number {
  const { s, i, world } = ctx;
  const hx = s.homePos[3 * i];
  const hy = s.homePos[3 * i + 1];
  let best = -1;
  let bestD = STRAY_REACH;
  world.fences.forEach((f, k) => {
    const d = Math.hypot(f.cx - hx, f.cy - hy) - f.radius;
    if (d < bestD) {
      bestD = d;
      best = k;
    }
  });
  return best;
}

/** Write the next waypoint into `target` and add its leg to the mission. */
function nextWaypoint(ctx: AgentCtx): void {
  const { s, i, world, profile } = ctx;
  const m = profile.mission;
  const remaining = s.blackboard[bb(ctx, 0)];
  let x: number;
  let y: number;
  const fenceIdx = s.blackboard[bb(ctx, 3)];
  if (remaining === s.blackboard[bb(ctx, 1)] && fenceIdx >= 0) {
    // The stray: a point well inside the fence, on the side facing home.
    const f = world.fences[fenceIdx];
    const dx = s.homePos[3 * i] - f.cx;
    const dy = s.homePos[3 * i + 1] - f.cy;
    const d = Math.hypot(dx, dy) || 1;
    const depth = world.rng.range(0.15, 0.35) * f.radius;
    x = f.cx + (dx / d) * depth;
    y = f.cy + (dy / d) * depth;
  } else {
    const [ox, oy] = world.rng.inDisc(WANDER_RADIUS);
    x = s.homePos[3 * i] + ox;
    y = s.homePos[3 * i + 1] + oy;
  }
  const z = world.rng.range(m.cruiseAltMin, m.cruiseAltMax);
  extendMission(ctx, Math.hypot(x - s.pos[3 * i], y - s.pos[3 * i + 1]));
  s.setVec(s.target, i, x, y, z);
  s.cruiseAlt[i] = z;
  s.targetSpeed[i] = m.cruiseSpeed * world.rng.range(0.6, 1.3);
}

function returnHome(): Action {
  return new Action('ReturnHome', {
    enter(ctx) {
      const { s, i, profile } = ctx;
      setFlag(ctx, Flag.Returning, true);
      goHomePos(ctx);
      s.target[3 * i + 2] = Math.max(s.pos[3 * i + 2], profile.mission.cruiseAltMin);
      s.targetSpeed[i] = profile.mission.cruiseSpeed;
    },
    tick: (ctx) => (horizDistToTarget(ctx) < ARRIVE_TOL ? Status.Success : Status.Running),
  });
}

function rest(): Action {
  return new Action('Rest', {
    enter(ctx) {
      ctx.s.timer[ctx.i] = now(ctx) + ctx.profile.mission.turnaroundSec * ctx.world.rng.range(0.5, 1.5);
    },
    tick(ctx) {
      if (now(ctx) < ctx.s.timer[ctx.i]) return Status.Running;
      ctx.s.battery[ctx.i] = ctx.profile.airframe.batteryWh;
      endMission(ctx, true);
      setFlag(ctx, Flag.Returning, false);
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
    new Action('AbortSession', (ctx) => {
      endMission(ctx, false);
      return Status.Success;
    }),
    returnHome(),
    land(),
    rest(),
  ]);

  const session = new Sequence('Session', [
    new Action('Preflight', (ctx) => (now(ctx) >= ctx.s.timer[ctx.i] ? Status.Success : Status.Running)),
    new Action('Launch', {
      enter(ctx) {
        const { s, i, world, profile } = ctx;
        const m = profile.mission;
        s.cruiseAlt[i] = world.rng.range(m.cruiseAltMin, m.cruiseAltMax);
        s.setVec(s.target, i, s.pos[3 * i], s.pos[3 * i + 1], s.cruiseAlt[i]);
        s.targetSpeed[i] = 0;
        setFlag(ctx, Flag.Grounded, false);
        const n = 3 + world.rng.int(5);
        s.blackboard[bb(ctx, 0)] = n;
        const fence = nearbyFence(ctx);
        const stray = fence >= 0 && world.rng.next() < STRAY_PROB;
        s.blackboard[bb(ctx, 1)] = stray ? 1 + world.rng.int(n) : -1;
        s.blackboard[bb(ctx, 2)] = 0;
        s.blackboard[bb(ctx, 3)] = stray ? fence : -1;
        beginMission(ctx, 0);
      },
      tick: (ctx) =>
        ctx.s.pos[3 * ctx.i + 2] >= ctx.s.cruiseAlt[ctx.i] - ALT_TOL ? Status.Success : Status.Running,
    }),
    new Action('Wander', {
      enter(ctx) {
        nextWaypoint(ctx);
      },
      tick(ctx) {
        const { s, i, world, profile } = ctx;
        const loiterUntil = s.blackboard[bb(ctx, 2)];
        if (loiterUntil > 0) {
          if (now(ctx) < loiterUntil) return Status.Running;
          s.blackboard[bb(ctx, 2)] = 0;
        } else {
          if (horizDistToTarget(ctx) >= ARRIVE_TOL) return Status.Running;
          if (world.rng.next() < LOITER_PROB) {
            // Hover and film for a bit before moving on.
            s.blackboard[bb(ctx, 2)] = now(ctx) + profile.mission.dwellSec * world.rng.range(0.5, 1.5);
            s.setVec(s.target, i, s.pos[3 * i], s.pos[3 * i + 1], s.pos[3 * i + 2]);
            s.targetSpeed[i] = 0;
            return Status.Running;
          }
        }
        const left = --s.blackboard[bb(ctx, 0)];
        if (left <= 0) return Status.Success;
        nextWaypoint(ctx);
        return Status.Running;
      },
    }),
    new Action('PlanReturn', (ctx) => {
      const { s, i } = ctx;
      extendMission(ctx, Math.hypot(s.homePos[3 * i] - s.pos[3 * i], s.homePos[3 * i + 1] - s.pos[3 * i + 1]));
      return Status.Success;
    }),
    returnHome(),
    land(),
    rest(),
  ]);

  return new BehaviorTree(new Selector('Root', [malfunctionBranch(goHomePos), interrupt, session]));
}

export const hobbyistBrain: BrainModule = {
  buildTree,
  spawn(ctx) {
    const { s, i, world, profile } = ctx;
    let hx: number;
    let hy: number;
    if (world.fences.length > 0 && world.rng.next() < NEAR_FENCE_SITE) {
      // A park a short drive from an airport / restricted site.
      const f = world.fences[world.rng.int(world.fences.length)];
      const a = world.rng.range(0, 2 * Math.PI);
      const r = f.radius + world.rng.range(400, 2000);
      hx = f.cx + r * Math.cos(a);
      hy = f.cy + r * Math.sin(a);
    } else {
      [hx, hy] = world.rng.inDisc(profile.mission.operatingRadius);
    }
    s.setVec(s.homePos, i, hx, hy, 0);
    s.setVec(s.pos, i, hx, hy, 0);
    s.setVec(s.target, i, hx, hy, 0);
    s.setVec(s.objective, i, hx, hy, profile.mission.workAlt);
    s.heading[i] = world.rng.range(-Math.PI, Math.PI);
    s.battery[i] = profile.airframe.batteryWh;
    s.flags[i] = Flag.Grounded;
    s.timer[i] = world.time + world.rng.range(0, INITIAL_LAUNCH_WINDOW);
  },
};
