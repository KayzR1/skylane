/**
 * Infrastructure inspection drone brain: surveys powerline corridors.
 *
 *   Root (Selector)
 *   ├── Malfunction (Sequence)               — scheduled failure (see common.ts)
 *   ├── BatteryInterrupt (Sequence)          — preempts the mission
 *   │   ├── LowBattery?
 *   │   ├── AbortMission  (also leaves station)
 *   │   ├── ReturnToDepot
 *   │   ├── Land
 *   │   └── Recharge
 *   └── Mission (Sequence)
 *       ├── Preflight     wait until ready, then for the depot's launch slot
 *       ├── Takeoff       climb out toward the first scan leg
 *       ├── TransitToAsset fly to the start of the first leg at cruise altitude
 *       ├── DescendToWork drop to the scan altitude
 *       ├── Scan          per leg: hover, then creep along the line; next leg…
 *       ├── ReturnToDepot
 *       ├── Land
 *       └── Recharge      wait turnaround, refill battery, plan the next survey
 *
 * While scanning the drone raises Flag.HoldingPosition. It is broadcast in the
 * beacon, and planners treat a holding aircraft as having right of way (it is
 * effectively a slow, hovering obstacle), so other traffic routes around it.
 *
 * Blackboard layout: [0] powerline index, [1] current leg, [2] legs left
 * including the current one, [3] scan phase (0 = hover, 1 = creeping).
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
  nearestDepot,
  setFlag,
  setPadTarget,
  spawnAtDepot,
} from './common';

const ARRIVE_TOL = 3;
const ALT_TOL = 1;
const INITIAL_LAUNCH_WINDOW = 240;
const LAUNCH_INTERVAL = 3;
const DEPARTURE_SPEED = 0.35;
/** Creep speed along a line while scanning, m/s. */
export const SCAN_SPEED = 2;
/** Hover at the start of each leg, s. */
const LEG_HOVER_SEC = 10;
/** Legs surveyed per sortie. */
const LEGS_MIN = 2;
const LEGS_MAX = 5;
/** Stop surveying (and fly home normally) below reserve + this margin. */
const SURVEY_BATTERY_MARGIN = 0.12;
/** Probability a survey picks the corridor nearest home rather than a random one. */
const NEAREST_LINE_BIAS = 0.7;

const now = (ctx: AgentCtx) => ctx.world.time;
const bb = (ctx: AgentCtx, k: number) => ctx.i * BLACKBOARD_SLOTS + k;

function legCoords(ctx: AgentCtx): [number, number, number, number] {
  const line = ctx.world.powerlines[ctx.s.blackboard[bb(ctx, 0)]];
  if (!line) {
    const { s, i } = ctx;
    return [s.pos[3 * i], s.pos[3 * i + 1], s.pos[3 * i], s.pos[3 * i + 1]];
  }
  const L = line.legs;
  const q = 4 * ctx.s.blackboard[bb(ctx, 1)];
  return [L[q], L[q + 1], L[q + 2], L[q + 3]];
}

/** Choose a line, a start leg and how many consecutive legs to scan; objective = first leg start. */
function planSurvey(ctx: AgentCtx): void {
  const { s, i, world, profile } = ctx;
  const lines = world.powerlines;
  const bl = s.blackboard;
  if (lines.length === 0) {
    s.setVec(s.objective, i, s.pos[3 * i], s.pos[3 * i + 1], profile.mission.workAlt);
    bl[bb(ctx, 0)] = -1;
    bl[bb(ctx, 2)] = 0;
    return;
  }
  // Usually the corridor closest to where the drone is based; sometimes any.
  let k = world.rng.int(lines.length);
  if (world.rng.next() < NEAREST_LINE_BIAS) {
    let best = Infinity;
    lines.forEach((ln, j) => {
      for (let q = 0; q < ln.legCount; q++) {
        const d = Math.hypot(ln.legs[4 * q] - s.homePos[3 * i], ln.legs[4 * q + 1] - s.homePos[3 * i + 1]);
        if (d < best) {
          best = d;
          k = j;
        }
      }
    });
  }
  const line = lines[k];
  const count = Math.min(line.legCount, LEGS_MIN + world.rng.int(LEGS_MAX - LEGS_MIN + 1));
  const start = world.rng.int(line.legCount - count + 1);
  bl[bb(ctx, 0)] = k;
  bl[bb(ctx, 1)] = start;
  bl[bb(ctx, 2)] = count;
  bl[bb(ctx, 3)] = 0;
  const [x0, y0] = legCoords(ctx);
  s.setVec(s.objective, i, x0, y0, profile.mission.workAlt);
}

/** Planned route: depot → first leg → along the legs → depot nearest the end. */
function idealRoute(ctx: AgentCtx): number {
  const { s, i, world } = ctx;
  const line = world.powerlines[s.blackboard[bb(ctx, 0)]];
  if (!line) return 0;
  const first = s.blackboard[bb(ctx, 1)];
  const n = s.blackboard[bb(ctx, 2)];
  const L = line.legs;
  let d = Math.hypot(L[4 * first] - s.pos[3 * i], L[4 * first + 1] - s.pos[3 * i + 1]);
  for (let q = first; q < first + n; q++) d += Math.hypot(L[4 * q + 2] - L[4 * q], L[4 * q + 3] - L[4 * q + 1]);
  const q = 4 * (first + n - 1);
  let back = Infinity;
  for (const dp of world.depots) back = Math.min(back, Math.hypot(dp.x - L[q + 2], dp.y - L[q + 3]));
  return d + back;
}

function leaveStation(ctx: AgentCtx): void {
  setFlag(ctx, Flag.HoldingPosition, false);
}

function returnToDepot(): Action {
  return new Action('ReturnToDepot', {
    enter(ctx) {
      leaveStation(ctx);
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

function recharge(): Action {
  return new Action('Recharge', {
    enter(ctx) {
      const t = ctx.profile.mission.turnaroundSec * ctx.world.rng.range(0.8, 1.2);
      ctx.s.timer[ctx.i] = now(ctx) + t;
    },
    tick(ctx) {
      if (now(ctx) < ctx.s.timer[ctx.i]) return Status.Running;
      ctx.s.battery[ctx.i] = ctx.profile.airframe.batteryWh;
      endMission(ctx, true);
      setFlag(ctx, Flag.Returning, false);
      planSurvey(ctx);
      return Status.Success;
    },
  });
}

/** Point the agent at the current leg: hover at its start first. */
function startLeg(ctx: AgentCtx): void {
  const { s, i, profile } = ctx;
  const [x0, y0] = legCoords(ctx);
  s.blackboard[bb(ctx, 3)] = 0;
  s.setVec(s.target, i, x0, y0, profile.mission.workAlt);
  s.targetSpeed[i] = SCAN_SPEED;
  s.timer[i] = now(ctx) + LEG_HOVER_SEC;
}

function scan(): Action {
  return new Action('Scan', {
    enter(ctx) {
      setFlag(ctx, Flag.HoldingPosition, true);
      startLeg(ctx);
    },
    tick(ctx) {
      const { s, i, profile } = ctx;
      if (s.blackboard[bb(ctx, 2)] <= 0) {
        leaveStation(ctx);
        return Status.Success;
      }
      if (s.blackboard[bb(ctx, 3)] === 0) {
        // Hover on the leg start until the timer runs out.
        if (now(ctx) < s.timer[i]) return Status.Running;
        const [, , x1, y1] = legCoords(ctx);
        s.blackboard[bb(ctx, 3)] = 1;
        s.setVec(s.target, i, x1, y1, profile.mission.workAlt);
        return Status.Running;
      }
      if (horizDistToTarget(ctx) >= ARRIVE_TOL) return Status.Running;
      // Leg done: on to the next one, unless the survey or the battery is spent.
      s.blackboard[bb(ctx, 2)] -= 1;
      if (s.blackboard[bb(ctx, 2)] <= 0 || batteryFrac(ctx) < profile.mission.reserveFrac + SURVEY_BATTERY_MARGIN) {
        leaveStation(ctx);
        return Status.Success;
      }
      s.blackboard[bb(ctx, 1)] += 1;
      startLeg(ctx);
      return Status.Running;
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
      leaveStation(ctx);
      endMission(ctx, false);
      return Status.Success;
    }),
    returnToDepot(),
    land(),
    recharge(),
  ]);

  const mission = new Sequence('Mission', [
    new Action('Preflight', (ctx) => {
      if (now(ctx) < ctx.s.timer[ctx.i]) return Status.Running;
      const depot = ctx.world.depots[ctx.s.home[ctx.i]];
      if (now(ctx) < depot.nextLaunch) return Status.Running;
      depot.nextLaunch = now(ctx) + LAUNCH_INTERVAL;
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
        beginMission(ctx, idealRoute(ctx));
      },
      tick: (ctx) =>
        ctx.s.pos[3 * ctx.i + 2] >= ctx.s.cruiseAlt[ctx.i] - ALT_TOL ? Status.Success : Status.Running,
    }),
    new Action('TransitToAsset', {
      enter(ctx) {
        const { s, i, profile } = ctx;
        s.setVec(s.target, i, s.objective[3 * i], s.objective[3 * i + 1], s.cruiseAlt[i]);
        s.targetSpeed[i] = profile.mission.cruiseSpeed;
      },
      tick: (ctx) => (horizDistToTarget(ctx) < ARRIVE_TOL ? Status.Success : Status.Running),
    }),
    new Action('DescendToWork', {
      enter(ctx) {
        ctx.s.target[3 * ctx.i + 2] = ctx.profile.mission.workAlt;
        ctx.s.targetSpeed[ctx.i] = 1;
      },
      tick: (ctx) =>
        Math.abs(ctx.s.pos[3 * ctx.i + 2] - ctx.profile.mission.workAlt) <= ALT_TOL ? Status.Success : Status.Running,
    }),
    scan(),
    returnToDepot(),
    land(),
    recharge(),
  ]);

  return new BehaviorTree(new Selector('Root', [malfunctionBranch(goHomeDepot), interrupt, mission]));
}

function goHomeDepot(ctx: AgentCtx): void {
  const k = nearestDepot(ctx);
  ctx.s.home[ctx.i] = k;
  setPadTarget(ctx, k);
}

export const inspectionBrain: BrainModule = {
  buildTree,
  spawn(ctx) {
    spawnAtDepot(ctx);
    planSurvey(ctx);
    // Base the drone at the depot nearest its first asset.
    const { s, i } = ctx;
    s.setVec(s.pos, i, s.objective[3 * i], s.objective[3 * i + 1], 0);
    const k = nearestDepot(ctx);
    s.home[i] = k;
    setPadTarget(ctx, k);
    s.setVec(s.pos, i, s.target[3 * i], s.target[3 * i + 1], 0);
    ctx.s.timer[ctx.i] = ctx.world.time + ctx.world.rng.range(0, INITIAL_LAUNCH_WINDOW);
  },
};
