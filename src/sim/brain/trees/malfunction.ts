/**
 * The malfunction subtree every brain mounts first under its Root.
 */
import { Event, Flag, Malfunction } from '../../state';
import type { AgentCtx } from '../../world';
import { Action, type BTNode, Condition, Selector, Sequence, Status } from '../behaviorTree';
import { batteryFrac, endMission, hasFlag, horizDistToTarget, land, now, setFlag, touchdown } from './common';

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
