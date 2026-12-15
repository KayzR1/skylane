/**
 * Web Worker hosting the simulation engine.
 *
 * Runs a real-time loop: every ~33 ms it advances the engine by however many
 * fixed 0.1 s steps the elapsed wall time × speed multiplier calls for, then
 * posts a snapshot. Position buffers are copied out of the SoA arrays and
 * *transferred* (zero-copy hand-off) to the UI thread.
 */
/// <reference lib="webworker" />
import { Engine } from '../sim/engine';
import { PROFILES } from '../sim/profiles';
import { Flag } from '../sim/state';
import type { FromWorker, SelectedInfo, Snapshot, ToWorker } from './protocol';

declare const self: DedicatedWorkerGlobalScope;

const FRAME_MS = 1000 / 30;
/** Never run more than this many steps per frame (prevents a spiral of death). */
const MAX_STEPS_PER_FRAME = 60;

let engine: Engine | null = null;
let epoch = 0;
let running = true;
let speed = 1;
let selected: number | null = null;
let acc = 0; // sim seconds owed
let last = performance.now();
let msPerTick = 0;
let dirty = true;

function post(msg: FromWorker, transfer: Transferable[] = []) {
  self.postMessage(msg, transfer);
}

function postWorld(e: Engine) {
  post({
    type: 'world',
    epoch,
    origin: { lat: e.world.frame.origin.lat, lon: e.world.frame.origin.lon },
    depots: e.world.depots.map(({ name, lat, lon }) => ({ name, lat, lon })),
  });
}

function selectedInfo(e: Engine): SelectedInfo | null {
  if (selected === null || selected >= e.slotCount || !e.state.alive[selected]) return null;
  const s = e.state;
  const i = selected;
  const p = PROFILES[s.profileId[i]];
  return {
    slot: i,
    uid: s.uid[i],
    profileId: s.profileId[i],
    typeName: p.name,
    hostile: p.hostile,
    cooperative: p.cooperative,
    btPath: e.btPath(i),
    batteryPct: (100 * s.battery[i]) / p.airframe.batteryWh,
    speed: s.speed(i),
    altitude: s.pos[3 * i + 2],
    headingDeg: ((s.heading[i] * 180) / Math.PI + 360) % 360,
    sorties: s.sorties[i],
    homeDepot: p.hostile
      ? (s.flags[i] & Flag.Returning ? '→ ' : '') + 'Concealed launch site'
      : (s.flags[i] & Flag.Returning ? '→ ' : '') + e.world.depots[s.home[i]].name,
    target: [s.target[3 * i], s.target[3 * i + 1], s.target[3 * i + 2]],
  };
}

/** Profile index -> hostile, for fast counting. */
const HOSTILE = PROFILES.map((p) => p.hostile);

function postSnapshot(e: Engine) {
  const n = e.slotCount;
  const s = e.state;
  let hostileCount = 0;
  for (let i = 0; i < n; i++) if (s.alive[i] && HOSTILE[s.profileId[i]]) hostileCount++;
  const snap: Snapshot = {
    type: 'snapshot',
    epoch,
    simTime: e.world.time,
    tick: e.world.tick,
    running,
    slotCount: n,
    liveCount: e.count,
    hostileCount,
    pos: s.pos.slice(0, n * 3),
    profileId: s.profileId.slice(0, n),
    alive: s.alive.slice(0, n),
    uid: s.uid.slice(0, n),
    msPerTick,
    sorties: e.stats.sorties,
    depletions: e.stats.depletions,
    selected: selectedInfo(e),
  };
  post(snap, [snap.pos.buffer, snap.profileId.buffer, snap.alive.buffer, snap.uid.buffer]);
  dirty = false;
}

function stepN(e: Engine, n: number) {
  const t0 = performance.now();
  for (let k = 0; k < n; k++) e.step();
  const per = (performance.now() - t0) / n;
  msPerTick = msPerTick === 0 ? per : msPerTick * 0.9 + per * 0.1;
}

function frame() {
  const now = performance.now();
  const wall = (now - last) / 1000;
  last = now;
  const e = engine;
  if (!e) return;
  if (running) {
    acc += wall * speed;
    let steps = Math.floor(acc / e.world.dt);
    if (steps > MAX_STEPS_PER_FRAME) {
      steps = MAX_STEPS_PER_FRAME;
      acc = 0; // we can't keep up; drop the backlog rather than snowball
    } else {
      acc -= steps * e.world.dt;
    }
    if (steps > 0) {
      stepN(e, steps);
      dirty = true;
    }
  }
  if (dirty) postSnapshot(e);
}

self.onmessage = (ev: MessageEvent<ToWorker>) => {
  const m = ev.data;
  switch (m.type) {
    case 'init':
    case 'reset':
      epoch++;
      engine = new Engine({ seed: m.seed, count: m.count, spawnMix: m.spawnMix });
      selected = null;
      acc = 0;
      msPerTick = 0;
      postWorld(engine);
      break;
    case 'play':
      running = true;
      last = performance.now();
      break;
    case 'pause':
      running = false;
      break;
    case 'step':
      if (engine) stepN(engine, 1);
      break;
    case 'speed':
      speed = Math.max(0, Math.min(100, m.value));
      break;
    case 'count':
      engine?.setCount(m.value);
      if (selected !== null && engine && selected >= engine.slotCount) selected = null;
      break;
    case 'spawnMix':
      engine?.setSpawnMix(m.mix);
      break;
    case 'select':
      selected = m.slot;
      break;
  }
  dirty = true;
};

setInterval(frame, FRAME_MS);
