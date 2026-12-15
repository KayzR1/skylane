/**
 * SENSE stage.
 *
 * Weekend 1 stub: returns the agent's own state, perfectly. Later milestones
 * add GPS drift/noise on own-state, radar detections of neighbours with
 * `profile.sensors.posNoiseStd` / `detectProb`, and Remote-ID beacon reception
 * subject to packet loss.
 *
 * To stay allocation-free the result is written into a reusable scratch object;
 * callers must consume it before sensing the next agent.
 */
import type { AgentCtx } from '../world';

export type OwnObservation = {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  heading: number;
  battery: number;
};

const scratch: OwnObservation = { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, heading: 0, battery: 0 };

export function sense(ctx: AgentCtx): OwnObservation {
  const { s, i } = ctx;
  scratch.x = s.pos[3 * i];
  scratch.y = s.pos[3 * i + 1];
  scratch.z = s.pos[3 * i + 2];
  scratch.vx = s.vel[3 * i];
  scratch.vy = s.vel[3 * i + 1];
  scratch.vz = s.vel[3 * i + 2];
  scratch.heading = s.heading[i];
  scratch.battery = s.battery[i];
  return scratch;
}
