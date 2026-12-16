/**
 * Web Worker hosting the simulation engine.
 *
 * Runs a real-time loop: every ~33 ms it advances the engine by however many
 * fixed 0.1 s steps the elapsed wall time × speed multiplier calls for, then
 * posts a snapshot. Position buffers are copied out of the SoA arrays and
 * *transferred* (zero-copy hand-off) to the UI thread.
 */
/// <reference lib="webworker" />
import { MAX_TRACKS } from '../sim/brain/tracks';
import { UNKNOWN_PROFILE } from '../sim/brain/perception';
import { ObsKind } from '../sim/brain/perception';
import { Engine } from '../sim/engine';
import { Metrics } from '../sim/metrics';
import { PLANNER_IDS, PROFILES } from '../sim/profiles';
import { Flag, Malfunction } from '../sim/state';
import type { FromWorker, LiveConfig, SelectedInfo, Snapshot, ToWorker, TrackInfo } from './protocol';

declare const self: DedicatedWorkerGlobalScope;

const FRAME_MS = 1000 / 30;
/** Never run more than this many steps per frame (prevents a spiral of death). */
const MAX_STEPS_PER_FRAME = 60;

let engine: Engine | null = null;
let metrics: Metrics | null = null;
let epoch = 0;
let running = true;
let speed = 1;
let selected: number | null = null;
let acc = 0; // sim seconds owed
let last = performance.now();
let msPerTick = 0;
let dirty = true;
let liveConfig: LiveConfig = {};

function post(msg: FromWorker, transfer: Transferable[] = []) {
  self.postMessage(msg, transfer);
}

function postWorld(e: Engine) {
  post({
    type: 'world',
    epoch,
    origin: { lat: e.world.frame.origin.lat, lon: e.world.frame.origin.lon },
    depots: e.world.depots.map(({ name, lat, lon }) => ({ name, lat, lon })),
    fences: e.world.fences.map((f) => ({ name: f.name, polygon: f.lonLat })),
    helipads: e.world.helipads.map(({ name, lat, lon }) => ({ name, lat, lon })),
    powerlines: e.world.powerlines.map((p) => ({ name: p.name, path: p.lonLat })),
  });
}

/** Name the agent's home: a depot or helipad if it is based at one, else a field site. */
function homeLabel(e: Engine, i: number): string {
  const s = e.state;
  const hx = s.homePos[3 * i];
  const hy = s.homePos[3 * i + 1];
  for (const d of e.world.depots) if (Math.hypot(d.x - hx, d.y - hy) < 400) return d.name;
  for (const h of e.world.helipads) if (Math.hypot(h.x - hx, h.y - hy) < 400) return `${h.name} helipad`;
  return 'Field launch site';
}

const MALF_NAME = ['none', 'lostLink', 'flyaway'] as const;

function trackInfo(e: Engine, i: number): TrackInfo[] {
  const s = e.state;
  const tt = s.tracks;
  const now = e.world.time;
  const out: TrackInfo[] = [];
  const p = [0, 0, 0];
  for (let q = 0; q < MAX_TRACKS; q++) {
    const t = i * MAX_TRACKS + q;
    if (!tt.active[t]) continue;
    tt.posAt(t, now, p);
    const j = tt.truthSlot[t];
    const truth: [number, number, number] | null =
      j >= 0 && s.alive[j] ? [s.pos[3 * j], s.pos[3 * j + 1], s.pos[3 * j + 2]] : null;
    const pid = tt.profileId[t];
    const [sx, sy] = tt.sigmaXY(t);
    out.push({
      kind: tt.lastKind[t] === ObsKind.Beacon ? 'beacon' : 'radar',
      typeName: pid === UNKNOWN_PROFILE ? 'Unknown' : PROFILES[pid].name,
      profileId: pid === UNKNOWN_PROFILE ? null : pid,
      belief: [p[0], p[1], p[2]],
      sigma: [sx, sy],
      truth,
      error: truth ? Math.hypot(p[0] - truth[0], p[1] - truth[1], p[2] - truth[2]) : null,
      age: now - tt.lastUpdate[t],
      hits: tt.hits[t],
    });
  }
  return out;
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
    cooperative: p.cooperative,
    btPath: e.btPath(i),
    batteryPct: (100 * s.battery[i]) / p.airframe.batteryWh,
    speed: s.speed(i),
    altitude: s.pos[3 * i + 2],
    headingDeg: ((s.heading[i] * 180) / Math.PI + 360) % 360,
    sorties: s.sorties[i],
    homeDepot: (s.flags[i] & Flag.Returning ? '→ ' : '') + homeLabel(e, i),
    planner: PLANNER_IDS[s.planner[i]] ?? 'rules',
    holding: (s.flags[i] & Flag.HoldingPosition) !== 0,
    target: [s.target[3 * i], s.target[3 * i + 1], s.target[3 * i + 2]],
    pos: [s.pos[3 * i], s.pos[3 * i + 1], s.pos[3 * i + 2]],
    hasBeacon: p.sensors.hasBeacon,
    beaconRateHz: p.sensors.beaconRateHz,
    radarRange: p.sensors.radarRange,
    beaconRange: e.world.config.beaconRange,
    malfunction: {
      kind: MALF_NAME[s.malfKind[i]] ?? 'none',
      active: s.malfActive[i] === 1,
      at: s.malfKind[i] !== Malfunction.None ? s.malfAt[i] : null,
    },
    avoiding: s.avoiding[i] > 0,
    fence: s.fenceIn[i] >= 0 ? e.world.fences[s.fenceIn[i]].name : null,
    stats: {
      distanceKm: s.statDist[i] / 1000,
      energyWh: s.statEnergy[i],
      missions: s.sorties[i],
      avoidances: s.statAvoid[i],
    },
    tracks: trackInfo(e, i),
  };
}

/** Profile index -> non-cooperative without a beacon, for fast counting. */
const NON_COOP = PROFILES.map((p) => !p.cooperative && !p.sensors.hasBeacon);

function postSnapshot(e: Engine) {
  const n = e.slotCount;
  const s = e.state;
  let nonCoopCount = 0;
  for (let i = 0; i < n; i++) if (s.alive[i] && NON_COOP[s.profileId[i]]) nonCoopCount++;
  const snap: Snapshot = {
    type: 'snapshot',
    epoch,
    simTime: e.world.time,
    tick: e.world.tick,
    running,
    slotCount: n,
    liveCount: e.count,
    nonCoopCount,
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
      metrics?.dispose();
      liveConfig = { ...liveConfig, ...m.config };
      engine = new Engine({ seed: m.seed, count: m.count, spawnMix: m.spawnMix, config: liveConfig });
      metrics = new Metrics(engine);
      metrics.onFrame = (frame) => post({ type: 'metrics', epoch, frame });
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
    case 'config':
      liveConfig = { ...liveConfig, ...m.config };
      if (engine) Object.assign(engine.world.config, m.config);
      break;
    case 'exportCsv':
      if (metrics) post({ type: 'csv', epoch, csv: metrics.csv() });
      break;
    case 'injectMalfunction':
      if (engine && selected !== null)
        engine.injectMalfunction(selected, m.kind === 'lostLink' ? Malfunction.LostLink : Malfunction.Flyaway);
      break;
  }
  dirty = true;
};

setInterval(frame, FRAME_MS);
