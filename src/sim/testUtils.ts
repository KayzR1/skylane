/** Helpers for unit tests (not imported by app code). */
import { DEFAULT_CONFIG } from './config';
import { DURHAM_ORIGIN, LocalFrame } from './geo';
import { PROFILES } from './profiles';
import { Rng } from './rng';
import { AgentState } from './state';
import type { AgentCtx, World } from './world';

export function makeCtx(capacity = 4, seed = 1, profileIdx = 0): AgentCtx {
  const world: World = {
    dt: 0.1,
    time: 0,
    tick: 0,
    frame: new LocalFrame(DURHAM_ORIGIN),
    depots: [{ name: 'A', lat: 0, lon: 0, x: 0, y: 0, nextLaunch: 0 }],
    fences: [],
    helipads: [],
    powerlines: [],
    rng: new Rng(seed),
    thinkInterval: 0.5,
    config: { ...DEFAULT_CONFIG },
  };
  return { s: new AgentState(capacity), i: 0, profile: PROFILES[profileIdx], world };
}
