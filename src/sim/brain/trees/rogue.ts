/**
 * Rogue intruder brain — a hostile, non-cooperative drone.
 *
 * Models the airspace-security threat that counter-UAS systems deal with: an
 * operator launches from a concealed site, flies an unpredictable path into
 * sensitive airspace (usually a delivery depot), loiters there, then slips
 * back out. It broadcasts nothing, ignores the 120 m ceiling, and never yields.
 * It does not attack anything; its danger is that it is unannounced and
 * unpredictable, which is exactly what the other agents' sensing/avoidance
 * (later milestones) must cope with.
 *
 *   Root (Selector)
 *   ├── Malfunction (Sequence)       scheduled failure (see common.ts)
 *   ├── BatteryInterrupt (Sequence)  LowBattery? → Egress → Land → GoDark
 *   └── Incursion (Sequence)
 *       ├── Preflight   wait (staggers launches)
 *       ├── Launch      climb to a random altitude, often above the ceiling
 *       ├── Ingress     zig-zag toward the objective, re-targeting every few s
 *       ├── Loiter      orbit the objective for a while
 *       ├── Egress      fly back to the launch site
 *       ├── Land
 *       └── GoDark      wait on the ground, recharge, pick a new objective
 *
 * Blackboard layout (AgentState.blackboard, BLACKBOARD_SLOTS per agent):
 *   [0] loiter radius (m)   [1] orbit direction (±1)
 *   [2] next ingress re-target time (s)   [3] loiter altitude (m)
 */
import { BLACKBOARD_SLOTS, Flag } from '../../state';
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
  setFlag,
} from './common';

const ARRIVE_TOL = 5;
const ALT_TOL = 1;
/** Max random delay before a rogue's first launch, s. */
const INITIAL_LAUNCH_WINDOW = 300;
/** Launch sites are this far from the first objective, m. */
const STANDOFF_MIN = 3000;
const STANDOFF_MAX = 8000;
/** Depots within this range of the launch site are candidate objectives, m. */
const DEPOT_REACH = 9000;
/** Launch sites keep at least this far from any depot, m. */
const MIN_DEPOT_CLEARANCE = 1500;
/** Probability of choosing a depot (vs. an arbitrary point) as the objective. */
const DEPOT_BIAS = 0.7;

const now = (ctx: AgentCtx) => ctx.world.time;
const bb = (ctx: AgentCtx, k: number) => ctx.i * BLACKBOARD_SLOTS + k;

/** Choose a loiter centre reachable from the agent's launch site. */
function pickObjective(ctx: AgentCtx): void {
  const { s, i, world } = ctx;
  const hx = s.homePos[3 * i];
  const hy = s.homePos[3 * i + 1];
  const nearby = world.depots.filter((d) => Math.hypot(d.x - hx, d.y - hy) < DEPOT_REACH);
  let ox: number;
  let oy: number;
  if (nearby.length > 0 && world.rng.next() < DEPOT_BIAS) {
    const d = nearby[world.rng.int(nearby.length)];
    const [jx, jy] = world.rng.inDisc(300);
    ox = d.x + jx;
    oy = d.y + jy;
  } else {
    const r = world.rng.range(STANDOFF_MIN, STANDOFF_MAX);
    const a = world.rng.range(0, 2 * Math.PI);
    ox = hx + r * Math.cos(a);
    oy = hy + r * Math.sin(a);
  }
  s.setVec(s.objective, i, ox, oy, ctx.profile.mission.workAlt);
}

function egress(): Action {
  return new Action('Egress', {
    enter(ctx) {
      const { s, i, profile } = ctx;
      setFlag(ctx, Flag.Returning, true);
      s.setVec(s.target, i, s.homePos[3 * i], s.homePos[3 * i + 1], Math.max(s.cruiseAlt[i], profile.mission.cruiseAltMin));
      s.targetSpeed[i] = profile.mission.cruiseSpeed;
    },
    tick: (ctx) => (horizDistToTarget(ctx) < ARRIVE_TOL ? Status.Success : Status.Running),
  });
}

function goDark(): Action {
  return new Action('GoDark', {
    enter(ctx) {
      ctx.s.timer[ctx.i] = now(ctx) + ctx.profile.mission.turnaroundSec * ctx.world.rng.range(0.5, 1.5);
    },
    tick(ctx) {
      if (now(ctx) < ctx.s.timer[ctx.i]) return Status.Running;
      ctx.s.battery[ctx.i] = ctx.profile.airframe.batteryWh;
      endMission(ctx, true);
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
    new Action('AbortMission', (ctx) => {
      endMission(ctx, false);
      return Status.Success;
    }),
    egress(),
    land(),
    goDark(),
  ]);

  const incursion = new Sequence('Incursion', [
    new Action('Preflight', (ctx) => (now(ctx) >= ctx.s.timer[ctx.i] ? Status.Success : Status.Running)),
    new Action('Launch', {
      enter(ctx) {
        const { s, i, world, profile } = ctx;
        s.cruiseAlt[i] = world.rng.range(profile.mission.cruiseAltMin, profile.mission.cruiseAltMax);
        s.setVec(s.target, i, s.pos[3 * i], s.pos[3 * i + 1], s.cruiseAlt[i]);
        s.targetSpeed[i] = 0;
        setFlag(ctx, Flag.Grounded, false);
        const out = Math.hypot(s.objective[3 * i] - s.homePos[3 * i], s.objective[3 * i + 1] - s.homePos[3 * i + 1]);
        beginMission(ctx, 2 * out);
      },
      tick: (ctx) =>
        ctx.s.pos[3 * ctx.i + 2] >= ctx.s.cruiseAlt[ctx.i] - ALT_TOL ? Status.Success : Status.Running,
    }),
    new Action('Ingress', {
      enter(ctx) {
        const { s, world } = ctx;
        s.blackboard[bb(ctx, 0)] = world.rng.range(150, 400);
        s.blackboard[bb(ctx, 1)] = world.rng.next() < 0.5 ? -1 : 1;
        s.blackboard[bb(ctx, 2)] = 0; // re-target immediately
        s.blackboard[bb(ctx, 3)] = Math.max(20, ctx.profile.mission.workAlt + world.rng.range(-30, 60));
      },
      tick(ctx) {
        const { s, i, world, profile } = ctx;
        const px = s.pos[3 * i];
        const py = s.pos[3 * i + 1];
        const dx = s.objective[3 * i] - px;
        const dy = s.objective[3 * i + 1] - py;
        const d = Math.hypot(dx, dy);
        if (d < s.blackboard[bb(ctx, 0)] + 50) return Status.Success;
        if (now(ctx) >= s.blackboard[bb(ctx, 2)] || horizDistToTarget(ctx) < 30) {
          // Next zig-zag leg: mostly toward the objective, with a random sideways offset.
          const ux = dx / d;
          const uy = dy / d;
          const leg = Math.min(d, world.rng.range(600, 1500));
          const side = world.rng.range(-0.5, 0.5) * leg * Math.min(1, d / 2000);
          const alt = Math.max(20, Math.min(200, s.cruiseAlt[i] + world.rng.range(-25, 25)));
          s.cruiseAlt[i] = alt;
          s.setVec(s.target, i, px + ux * leg - uy * side, py + uy * leg + ux * side, alt);
          s.targetSpeed[i] = profile.mission.cruiseSpeed * world.rng.range(0.7, 1.2);
          s.blackboard[bb(ctx, 2)] = now(ctx) + world.rng.range(4, 12);
        }
        return Status.Running;
      },
    }),
    new Action('Loiter', {
      enter(ctx) {
        ctx.s.timer[ctx.i] = now(ctx) + ctx.profile.mission.dwellSec * ctx.world.rng.range(0.6, 1.4);
        ctx.s.targetSpeed[ctx.i] = 12;
      },
      tick(ctx) {
        const { s, i } = ctx;
        if (now(ctx) >= s.timer[i]) return Status.Success;
        // Chase a point a little further round the circle than we are now.
        const cx = s.objective[3 * i];
        const cy = s.objective[3 * i + 1];
        const r = s.blackboard[bb(ctx, 0)];
        const a = Math.atan2(s.pos[3 * i + 1] - cy, s.pos[3 * i] - cx) + 0.5 * s.blackboard[bb(ctx, 1)];
        s.setVec(s.target, i, cx + r * Math.cos(a), cy + r * Math.sin(a), s.blackboard[bb(ctx, 3)]);
        return Status.Running;
      },
    }),
    egress(),
    land(),
    goDark(),
  ]);

  return new BehaviorTree(new Selector('Root', [malfunctionBranch(goHomePos), interrupt, incursion]));
}

export const rogueBrain: BrainModule = {
  buildTree,
  spawn(ctx) {
    const { s, i, world, profile } = ctx;
    // Choose a first objective anywhere in the operating area (biased to
    // depots), then hide the launch site a few km away from it.
    const target =
      world.rng.next() < DEPOT_BIAS
        ? world.depots[world.rng.int(world.depots.length)]
        : (() => {
            const [x, y] = world.rng.inDisc(profile.mission.operatingRadius);
            return { x, y };
          })();
    // Concealed launch site: a few km from the target and never at a depot.
    let hx = 0;
    let hy = 0;
    for (let tries = 0; tries < 32; tries++) {
      const r = world.rng.range(STANDOFF_MIN, STANDOFF_MAX);
      const a = world.rng.range(0, 2 * Math.PI);
      hx = target.x + r * Math.cos(a);
      hy = target.y + r * Math.sin(a);
      if (world.depots.every((d) => Math.hypot(d.x - hx, d.y - hy) > MIN_DEPOT_CLEARANCE)) break;
    }
    s.setVec(s.homePos, i, hx, hy, 0);
    s.setVec(s.pos, i, s.homePos[3 * i], s.homePos[3 * i + 1], 0);
    s.setVec(s.target, i, s.homePos[3 * i], s.homePos[3 * i + 1], 0);
    const [jx, jy] = world.rng.inDisc(300);
    s.setVec(s.objective, i, target.x + jx, target.y + jy, profile.mission.workAlt);
    s.heading[i] = world.rng.range(-Math.PI, Math.PI);
    s.battery[i] = profile.airframe.batteryWh;
    s.flags[i] = Flag.Grounded;
    s.timer[i] = world.time + world.rng.range(0, INITIAL_LAUNCH_WINDOW);
  },
};
