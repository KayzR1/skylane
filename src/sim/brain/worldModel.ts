/**
 * BELIEVE stage.
 *
 * Weekend 1 stub: belief == observation. Later this becomes the agent's
 * private picture of the airspace: a Kalman-filtered track per detected
 * neighbour (position + velocity + covariance), aged out when unobserved,
 * fused from radar detections and beacon/mesh messages.
 *
 * Brains are expected to read the agent's own kinematics from the SoA state
 * for now; once sensing is noisy they will read from the belief instead.
 */
import type { AgentCtx } from '../world';
import type { OwnObservation } from './sensors';

export function updateBelief(_ctx: AgentCtx, obs: OwnObservation): OwnObservation {
  return obs;
}
