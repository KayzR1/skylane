/**
 * PLAN stage: turn the brain's waypoint (`target`, `targetSpeed`) into a
 * desired velocity for the controller.
 *
 * 'direct' (implemented): steer straight at the target. Horizontal and vertical
 * channels are handled separately so that a long, shallow leg still climbs
 * promptly, and each channel follows a "stopping distance" profile
 * v = sqrt(2·a·d) so the agent decelerates smoothly onto the waypoint instead
 * of overshooting.
 *
 * 'orca' (TODO, weekend 3): priority-weighted Optimal Reciprocal Collision
 * Avoidance over the agent's believed neighbours. Until then it falls back to
 * 'direct'.
 */
import type { AgentCtx } from '../world';
import type { PlannerKind } from '../profiles';

/** Fraction of max acceleration budgeted for braking onto a waypoint. */
const BRAKE_FRACTION = 0.5;

export function planDirect(ctx: AgentCtx): void {
  const { s, i, profile } = ctx;
  const af = profile.airframe;
  const dx = s.target[3 * i] - s.pos[3 * i];
  const dy = s.target[3 * i + 1] - s.pos[3 * i + 1];
  const dz = s.target[3 * i + 2] - s.pos[3 * i + 2];
  const a = af.maxAccel * BRAKE_FRACTION;

  // Horizontal channel.
  const dh = Math.hypot(dx, dy);
  let vx = 0;
  let vy = 0;
  if (dh > 0.05) {
    const sp = Math.min(s.targetSpeed[i], af.maxSpeed, Math.sqrt(2 * a * dh));
    vx = (dx / dh) * sp;
    vy = (dy / dh) * sp;
  }

  // Vertical channel.
  const adz = Math.abs(dz);
  const vz = adz > 0.01 ? Math.sign(dz) * Math.min(af.maxClimbRate, Math.sqrt(2 * a * adz)) : 0;

  s.setVec(s.desiredVel, i, vx, vy, vz);
}

export const PLANNERS: Record<PlannerKind, (ctx: AgentCtx) => void> = {
  direct: planDirect,
  orca: planDirect, // TODO(weekend 3): real ORCA
};
