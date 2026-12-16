/**
 * Airspace analytics, computed inside the worker from ground truth.
 *
 * `Metrics` is a `SimObserver`: the engine calls it after every agent update
 * (while that agent's per-tick `events` bits are set) and after every tick.
 * Once per simulated second it emits a `MetricsFrame` with one row per
 * aircraft type plus an overall row, and appends it to the history used for
 * the CSV export.
 *
 * Metrics read evaluation-only truth (true positions, `truthSlot`,
 * track `truthSlot`s) that the brains never see, and never consume the world RNG,
 * so attaching them does not change the simulation.
 *
 * Definitions (see README "Metrics" for the full table):
 * - Loss of separation (LoS): two airborne aircraft, both above
 *   `sepMinAltitude`, closer than `sepHorizontal` horizontally AND
 *   `sepVertical` vertically. Counted once per pair episode.
 * - Near miss: a pair episode inside 2× both thresholds that never became a
 *   LoS. Counted when the episode ends.
 * - Extra distance %: Σ(flown − ideal) / Σ ideal over completed missions,
 *   where ideal is the straight-line route length the brain planned.
 * - Delay: actual mission time − ideal time (straight line at cruise speed +
 *   climb/descent at max climb rate + planned dwell), completed missions.
 * - LoS attribution: when a LoS episode starts, each of the two aircraft is
 *   classified by what it believed about the other at that instant: no track
 *   of it ("sensing miss"), a track whose position error exceeds
 *   `config.attribBeliefErrM` ("belief error"), or a good track ("planning
 *   failure"). Each LoS therefore adds two attributions.
 * - Time to delivery: mission start (takeoff) → payload hand-over
 *   (`Event.Delivered`); mean and 95th percentile.
 *
 * Row groups: one per aircraft type, one per planner (cooperative aircraft
 * only, since theirs is the switchable planner), and 'all'. A pair event
 * counts once in each distinct group of the two aircraft involved.
 */
import { PLANNER_IDS, PROFILES } from './profiles';
import { Event, Flag, Malfunction } from './state';
import type { Engine, SimObserver } from './engine';
import type { Observation } from './brain/perception';
import { MAX_TRACKS } from './brain/tracks';
import type { SimConfig } from './config';
import type { SpatialHash } from './spatialHash';
import type { AgentState } from './state';

/** Metric columns, in CSV/array order. `cum` = cumulative since reset. */
export const METRIC_FIELDS = [
  { key: 'active', label: 'Active', unit: '' },
  { key: 'airborne', label: 'Airborne', unit: '' },
  { key: 'missionsStarted', label: 'Missions started', unit: '' },
  { key: 'missionsCompleted', label: 'Missions completed', unit: '' },
  { key: 'missionsFailed', label: 'Missions failed', unit: '' },
  { key: 'completionRate', label: 'Completion rate', unit: '%' },
  { key: 'meanMissionTime', label: 'Mean mission time', unit: 's' },
  { key: 'meanDelay', label: 'Mean delay vs ideal', unit: 's' },
  { key: 'distanceKm', label: 'Distance flown', unit: 'km' },
  { key: 'extraDistPct', label: 'Extra distance', unit: '%' },
  { key: 'energyWh', label: 'Energy', unit: 'Wh' },
  { key: 'whPerMission', label: 'Energy per mission', unit: 'Wh' },
  { key: 'los', label: 'Loss of separation', unit: '' },
  { key: 'nearMiss', label: 'Near misses', unit: '' },
  { key: 'avoidances', label: 'Avoidance manoeuvres', unit: '' },
  { key: 'yieldsGiven', label: 'Yields given', unit: '' },
  { key: 'yieldsReceived', label: 'Yields received', unit: '' },
  { key: 'geofenceEntries', label: 'Geofence entries', unit: '' },
  { key: 'groundImpacts', label: 'Ground impacts', unit: '' },
  { key: 'malfLostLink', label: 'Lost-link malfunctions', unit: '' },
  { key: 'malfFlyaway', label: 'Flyaway malfunctions', unit: '' },
  { key: 'detectLatency', label: 'Detection latency', unit: 's' },
  { key: 'trackError', label: 'Track position error', unit: 'm' },
  { key: 'beaconLoss', label: 'Beacon packet loss', unit: '%' },
  { key: 'losPerMin', label: 'LoS / minute', unit: '' },
  { key: 'losSensingMiss', label: 'LoS · sensing miss', unit: '' },
  { key: 'losBeliefError', label: 'LoS · belief error', unit: '' },
  { key: 'losPlanningFailure', label: 'LoS · planning failure', unit: '' },
  { key: 'deliveries', label: 'Deliveries', unit: '' },
  { key: 'deliveryTimeMean', label: 'Time to delivery (mean)', unit: 's' },
  { key: 'deliveryTimeP95', label: 'Time to delivery (p95)', unit: 's' },
] as const;

export type MetricKey = (typeof METRIC_FIELDS)[number]['key'];
export const NF = METRIC_FIELDS.length;
/** Column index of each metric. */
export const F = Object.fromEntries(METRIC_FIELDS.map((f, k) => [f.key, k])) as Record<MetricKey, number>;

/** Row groups: one per profile (PROFILES order), one per planner, then the overall row. */
export const GROUP_IDS: readonly string[] = [...PROFILES.map((p) => p.id), ...PLANNER_IDS.map((p) => `planner:${p}`), 'all'];
export const NG = GROUP_IDS.length;
export const ALL = NG - 1;
/** Group index of planner `k` (index into PLANNER_IDS). */
export const plannerGroup = (k: number) => PROFILES.length + k;
/** True for the per-planner groups. */
export const isPlannerGroup = (g: number) => g >= PROFILES.length && g < ALL;

/** Planner group of slot i, or -1 for aircraft whose planner is not switchable (non-cooperative). */
function plannerGroupOf(s: AgentState, i: number): number {
  return PROFILES[s.profileId[i]].cooperative ? plannerGroup(s.planner[i]) : -1;
}

/** 95th percentile (nearest-rank) of an unsorted sample; NaN when empty. */
export function p95(xs: readonly number[]): number {
  if (xs.length === 0) return NaN;
  const a = [...xs].sort((x, y) => x - y);
  return a[Math.min(a.length - 1, Math.ceil(0.95 * a.length) - 1)];
}

export type MetricsFrame = {
  /** Sim time, s. */
  t: number;
  /** NG × NF values, row-major by group. NaN = undefined (e.g. no missions yet). */
  v: Float64Array;
  /** Per group: agent count by behaviour-tree top-level node (live view only). */
  byNode: Record<string, number>[];
  /** Groups that have had at least one agent since reset. */
  present: boolean[];
};

/** Separation is checked every this many ticks. */
const SEP_EVERY = 2;
/** A pending detection is forgotten after the target leaves radar range for this long, s. */
const PENDING_STALE = 5;
/** LoS-per-minute window, s. */
const RATE_WINDOW = 60;


const pairKey = (a: number, b: number) => (a < b ? a * 67108864 + b : b * 67108864 + a);

export class Metrics implements SimObserver {
  readonly history: MetricsFrame[] = [];
  /** Called with each new frame (once per sim second). */
  onFrame?: (f: MetricsFrame) => void;

  // Cumulative counters, NG × NF (only the cumulative columns are used).
  private readonly c = new Float64Array(NG * NF);
  // Accumulators behind the ratio metrics, NG each.
  private readonly missionTime = new Float64Array(NG);
  private readonly missionDelay = new Float64Array(NG);
  private readonly flownDone = new Float64Array(NG);
  private readonly idealDone = new Float64Array(NG);
  private readonly energyDone = new Float64Array(NG);
  private readonly dist = new Float64Array(NG);
  private readonly energy = new Float64Array(NG);
  private readonly detectSum = new Float64Array(NG);
  private readonly detectN = new Float64Array(NG);
  private readonly beaconSent = new Float64Array(NG);
  private readonly beaconLost = new Float64Array(NG);
  private readonly present = new Array<boolean>(NG).fill(false);
  // Cached delivery-time summaries (recomputed only when new samples arrive).
  private readonly deliveryN = new Int32Array(NG).fill(-1);
  private readonly deliveryMean = new Float64Array(NG);
  private readonly deliveryP95 = new Float64Array(NG);

  // Per-slot memory for per-tick deltas.
  private readonly lastUid: Uint32Array;
  private readonly lastDist: Float64Array;
  private readonly lastEnergy: Float64Array;

  private readonly sep: SeparationMonitor;
  private readonly sepCb = (kind: 'los' | 'nearMiss', ep: Episode, i: number, j: number) => {
    this.countPair(ep, kind === 'los' ? F.los : F.nearMiss);
    if (kind === 'los') {
      this.attribute(i, j);
      this.attribute(j, i);
    }
  };
  private readonly deliveryTimes: number[][] = GROUP_IDS.map(() => []);
  private readonly pending = new Map<number, { first: number; last: number }>();
  private readonly tmp = new Float64Array(3);
  private readonly topNodeCache: Map<number, string>[];
  private nextFrame = 1;
  private readonly losHistory: Float64Array[] = [];

  constructor(private readonly engine: Engine) {
    const cap = engine.state.capacity;
    this.lastUid = new Uint32Array(cap);
    this.lastDist = new Float64Array(cap);
    this.lastEnergy = new Float64Array(cap);
    this.sep = new SeparationMonitor(cap);
    this.topNodeCache = PROFILES.map(() => new Map());
    engine.sensors.hooks.beaconDelivery = (j, lost) => {
      const g = engine.state.profileId[j];
      this.beaconSent[g]++;
      this.beaconSent[ALL]++;
      if (lost) {
        this.beaconLost[g]++;
        this.beaconLost[ALL]++;
      }
    };
    engine.sensors.hooks.radarInRange = (i, j) => this.inRange(i, j);
    engine.trackHook = (i, _t, o) => this.tracked(i, o);
    engine.observers.push(this);
  }

  /** Detach from the engine. */
  dispose(): void {
    const e = this.engine;
    e.sensors.hooks.beaconDelivery = undefined;
    e.sensors.hooks.radarInRange = undefined;
    e.trackHook = undefined;
    const k = e.observers.indexOf(this);
    if (k >= 0) e.observers.splice(k, 1);
  }

  /** Add to type group g, planner group pg (if ≥ 0) and the overall row. */
  private add(g: number, f: number, v = 1, pg = -1): void {
    this.c[g * NF + f] += v;
    if (pg >= 0) this.c[pg * NF + f] += v;
    this.c[ALL * NF + f] += v;
  }

  /** Add for slot i's groups. */
  private addFor(i: number, f: number, v = 1): void {
    const s = this.engine.state;
    this.add(s.profileId[i], f, v, plannerGroupOf(s, i));
  }

  /**
   * Classify aircraft i's view of j at the start of a LoS (evaluation side:
   * resolves i's tracks to true aircraft and compares belief with truth).
   */
  private attribute(i: number, j: number): void {
    const s = this.engine.state;
    const tt = s.tracks;
    const base = i * MAX_TRACKS;
    let f: number = F.losSensingMiss;
    for (let t = 0; t < MAX_TRACKS; t++) {
      const k = base + t;
      if (!tt.active[k] || tt.truthSlot[k] !== j) continue;
      tt.posAt(k, this.engine.world.time, this.tmp);
      const p = this.tmp;
      const err = Math.hypot(p[0] - s.pos[3 * j], p[1] - s.pos[3 * j + 1], p[2] - s.pos[3 * j + 2]);
      f = err > this.engine.world.config.attribBeliefErrM ? F.losBeliefError : F.losPlanningFailure;
      break;
    }
    this.addFor(i, f);
  }

  // --- per-agent, every tick ------------------------------------------------

  agentUpdated(e: Engine, i: number): void {
    const s = e.state;
    const g = s.profileId[i];
    const pg = plannerGroupOf(s, i);
    this.present[g] = true;
    this.present[ALL] = true;
    if (pg >= 0) this.present[pg] = true;

    // Distance and energy since last tick (slots are reused across agents).
    if (s.uid[i] !== this.lastUid[i]) {
      this.lastUid[i] = s.uid[i];
      this.lastDist[i] = 0;
      this.lastEnergy[i] = 0;
    }
    const dd = s.statDist[i] - this.lastDist[i];
    const de = s.statEnergy[i] - this.lastEnergy[i];
    this.lastDist[i] = s.statDist[i];
    this.lastEnergy[i] = s.statEnergy[i];
    this.dist[g] += dd;
    this.dist[ALL] += dd;
    this.energy[g] += de;
    this.energy[ALL] += de;
    if (pg >= 0) {
      this.dist[pg] += dd;
      this.energy[pg] += de;
    }

    const ev = s.events[i];
    if (!ev) return;
    const now = e.world.time;
    const groups = pg >= 0 ? [g, pg, ALL] : [g, ALL];
    if (ev & Event.MissionStart) this.add(g, F.missionsStarted, 1, pg);
    if (ev & Event.Delivered && s.missionActive[i]) {
      this.add(g, F.deliveries, 1, pg);
      const t = now - s.missionStart[i];
      for (const k of groups) this.deliveryTimes[k].push(t);
    }
    if (ev & Event.MissionEnd) {
      if (s.missionOk[i]) {
        this.add(g, F.missionsCompleted, 1, pg);
        const t = now - s.missionStart[i];
        for (const k of groups) {
          this.missionTime[k] += t;
          this.missionDelay[k] += t - s.idealTime[i];
          this.flownDone[k] += s.missionDist[i];
          this.idealDone[k] += s.idealDist[i];
          this.energyDone[k] += s.missionEnergy[i];
        }
      } else this.add(g, F.missionsFailed, 1, pg);
    }
    if (ev & Event.AvoidStart) {
      this.add(g, F.avoidances, 1, pg);
      if (s.avoidYield[i]) this.add(g, F.yieldsGiven, 1, pg);
      // Evaluation side: resolve the avoided track to the true aircraft.
      const t = s.avoidTrack[i];
      const j = t >= 0 ? s.tracks.truthSlot[t] : -1;
      if (j >= 0 && s.alive[j]) this.addFor(j, F.yieldsReceived);
    }
    if (ev & Event.FenceEnter) this.add(g, F.geofenceEntries, 1, pg);
    if (ev & Event.GroundImpact) this.add(g, F.groundImpacts, 1, pg);
    if (ev & Event.MalfunctionStart) {
      this.add(g, s.malfKind[i] === Malfunction.Flyaway ? F.malfFlyaway : F.malfLostLink, 1, pg);
    }
  }

  // --- perception hooks -----------------------------------------------------

  /** Non-beacon target j is inside i's radar range. */
  private inRange(i: number, j: number): void {
    const s = this.engine.state;
    const now = this.engine.world.time;
    const key = pairKey(s.uid[i], s.uid[j]) * 2 + (s.uid[i] < s.uid[j] ? 0 : 1);
    const p = this.pending.get(key);
    if (p) {
      p.last = now;
      return;
    }
    // Already tracked? Then there is nothing to measure.
    const base = i * MAX_TRACKS;
    const tt = s.tracks;
    for (let t = 0; t < MAX_TRACKS; t++) if (tt.active[base + t] && tt.truthSlot[base + t] === j) return;
    this.pending.set(key, { first: now, last: now });
  }

  /** Observer i's track was created or updated from observation o. */
  private tracked(i: number, o: Observation): void {
    const j = o.truthSlot;
    if (j < 0 || this.pending.size === 0) return;
    const s = this.engine.state;
    const key = pairKey(s.uid[i], s.uid[j]) * 2 + (s.uid[i] < s.uid[j] ? 0 : 1);
    const p = this.pending.get(key);
    if (!p) return;
    this.pending.delete(key);
    const lat = this.engine.world.time - p.first;
    const pg = plannerGroupOf(s, i);
    for (const g of pg >= 0 ? [s.profileId[i], pg, ALL] : [s.profileId[i], ALL]) {
      this.detectSum[g] += lat;
      this.detectN[g]++;
    }
  }

  // --- per tick -------------------------------------------------------------

  afterTick(e: Engine): void {
    if (e.world.tick % SEP_EVERY === 0) this.checkSeparation(e);
    if (e.world.time + 1e-9 >= this.nextFrame) {
      this.nextFrame += 1;
      this.emitFrame(e);
    }
  }

  private checkSeparation(e: Engine): void {
    this.sep.update(e.state, e.slotCount, e.sensors.grid, e.world.config, this.sepCb);
  }

  /** Count a pair event once overall and once in each distinct group involved. */
  private countPair(ep: Episode, f: number): void {
    this.c[ep.ga * NF + f]++;
    if (ep.gb !== ep.ga) this.c[ep.gb * NF + f]++;
    if (ep.pa >= 0) this.c[ep.pa * NF + f]++;
    if (ep.pb >= 0 && ep.pb !== ep.pa) this.c[ep.pb * NF + f]++;
    this.c[ALL * NF + f]++;
  }

  private topNode(pid: number, node: number): string {
    const cache = this.topNodeCache[pid];
    let name = cache.get(node);
    if (name === undefined) {
      const parts = this.engine.trees[pid].pathOf(node).split(' > ');
      name = parts[1] ?? parts[0];
      cache.set(node, name);
    }
    return name;
  }

  private emitFrame(e: Engine): void {
    const s = e.state;
    const now = e.world.time;
    const v = new Float64Array(NG * NF);
    v.set(this.c);
    const byNode: Record<string, number>[] = GROUP_IDS.map(() => ({}));
    const errSum = new Float64Array(NG);
    const errN = new Float64Array(NG);
    const tt = s.tracks;
    const p = this.tmp;

    for (let i = 0; i < e.slotCount; i++) {
      if (!s.alive[i]) continue;
      const g = s.profileId[i];
      const pg = plannerGroupOf(s, i);
      const air = !(s.flags[i] & Flag.Grounded);
      const top = this.topNode(g, s.btState[i]);
      for (const k of pg >= 0 ? [g, pg, ALL] : [g, ALL]) {
        v[k * NF + F.active]++;
        if (air) v[k * NF + F.airborne]++;
        byNode[k][top] = (byNode[k][top] ?? 0) + 1;
      }

      // Belief vs truth for every track this agent holds.
      const base = i * MAX_TRACKS;
      for (let t = 0; t < MAX_TRACKS; t++) {
        const k = base + t;
        if (!tt.active[k]) continue;
        const j = tt.truthSlot[k];
        if (j < 0 || !s.alive[j]) continue;
        tt.posAt(k, now, p);
        const err = Math.hypot(p[0] - s.pos[3 * j], p[1] - s.pos[3 * j + 1], p[2] - s.pos[3 * j + 2]);
        errSum[g] += err;
        errN[g]++;
        errSum[ALL] += err;
        errN[ALL]++;
        if (pg >= 0) {
          errSum[pg] += err;
          errN[pg]++;
        }
      }
    }

    // Forget detections that never happened because the target left range.
    for (const [key, pend] of this.pending) if (now - pend.last > PENDING_STALE) this.pending.delete(key);

    // LoS per minute over the trailing window.
    const losNow = new Float64Array(NG);
    for (let g = 0; g < NG; g++) losNow[g] = this.c[g * NF + F.los];
    this.losHistory.push(losNow);
    const back = this.losHistory[Math.max(0, this.losHistory.length - 1 - RATE_WINDOW)];
    if (this.losHistory.length > RATE_WINDOW + 1) this.losHistory.shift();
    const window = Math.min(RATE_WINDOW, this.losHistory.length - 1);

    for (let g = 0; g < NG; g++) {
      const r = g * NF;
      const done = v[r + F.missionsCompleted];
      const ended = done + v[r + F.missionsFailed];
      v[r + F.completionRate] = ended > 0 ? (100 * done) / ended : NaN;
      v[r + F.meanMissionTime] = done > 0 ? this.missionTime[g] / done : NaN;
      v[r + F.meanDelay] = done > 0 ? this.missionDelay[g] / done : NaN;
      v[r + F.distanceKm] = this.dist[g] / 1000;
      v[r + F.extraDistPct] =
        this.idealDone[g] > 0 ? (100 * (this.flownDone[g] - this.idealDone[g])) / this.idealDone[g] : NaN;
      v[r + F.energyWh] = this.energy[g];
      v[r + F.whPerMission] = done > 0 ? this.energyDone[g] / done : NaN;
      v[r + F.detectLatency] = this.detectN[g] > 0 ? this.detectSum[g] / this.detectN[g] : NaN;
      v[r + F.trackError] = errN[g] > 0 ? errSum[g] / errN[g] : NaN;
      v[r + F.beaconLoss] = this.beaconSent[g] > 0 ? (100 * this.beaconLost[g]) / this.beaconSent[g] : NaN;
      v[r + F.losPerMin] = window > 0 ? ((losNow[g] - back[g]) * 60) / window : 0;
      const dts = this.deliveryTimes[g];
      if (dts.length !== this.deliveryN[g]) {
        this.deliveryN[g] = dts.length;
        let sum = 0;
        for (const x of dts) sum += x;
        this.deliveryMean[g] = dts.length > 0 ? sum / dts.length : NaN;
        this.deliveryP95[g] = p95(dts);
      }
      v[r + F.deliveryTimeMean] = this.deliveryMean[g];
      v[r + F.deliveryTimeP95] = this.deliveryP95[g];
    }

    const frame: MetricsFrame = { t: Math.round(now), v, byNode, present: [...this.present] };
    this.history.push(frame);
    this.onFrame?.(frame);
  }

  /** Full history as CSV: one row per second per aircraft type, plus 'all'. */
  csv(): string {
    return metricsCsv(this.history);
  }
}

/** A pair's current proximity episode: type groups and planner groups (-1 = none) of both aircraft. */
export type Episode = { los: boolean; ga: number; gb: number; pa: number; pb: number };

/**
 * Pairwise separation monitor. Call `update` periodically with the current
 * positions; it reports each LoS once per pair episode, and each near-miss
 * episode (inside 2× both thresholds, never LoS) when it ends.
 */
export class SeparationMonitor {
  private episodes = new Map<number, Episode>();
  private next = new Map<number, Episode>();
  private readonly buf: Int32Array;

  constructor(capacity: number) {
    this.buf = new Int32Array(capacity);
  }

  update(
    s: AgentState,
    n: number,
    grid: SpatialHash,
    cfg: Pick<SimConfig, 'sepHorizontal' | 'sepVertical' | 'sepMinAltitude'>,
    /** For 'los', i and j are the two slots; for 'nearMiss' (reported when the episode ends) they are -1. */
    report: (kind: 'los' | 'nearMiss', ep: Episode, i: number, j: number) => void,
  ): void {
    const H = cfg.sepHorizontal;
    const V = cfg.sepVertical;
    const zMin = cfg.sepMinAltitude;
    const cur = this.next;
    cur.clear();
    const prev = this.episodes;
    // The grid may be a tick old; pad the query radius for movement since.
    const R = 2 * H + 10;
    for (let i = 0; i < n; i++) {
      if (!s.alive[i] || s.flags[i] & Flag.Grounded) continue;
      const zi = s.pos[3 * i + 2];
      if (zi <= zMin) continue;
      const xi = s.pos[3 * i];
      const yi = s.pos[3 * i + 1];
      const m = grid.queryRadius(s.pos, xi, yi, R, this.buf);
      for (let q = 0; q < m; q++) {
        const j = this.buf[q];
        if (j <= i || !s.alive[j] || s.flags[j] & Flag.Grounded) continue;
        const zj = s.pos[3 * j + 2];
        if (zj <= zMin) continue;
        const dz = Math.abs(zj - zi);
        if (dz >= 2 * V) continue;
        const h = Math.hypot(s.pos[3 * j] - xi, s.pos[3 * j + 1] - yi);
        if (h >= 2 * H) continue;
        const key = pairKey(s.uid[i], s.uid[j]);
        let ep = prev.get(key);
        if (!ep) ep = { los: false, ga: s.profileId[i], gb: s.profileId[j], pa: plannerGroupOf(s, i), pb: plannerGroupOf(s, j) };
        if (h < H && dz < V && !ep.los) {
          ep.los = true;
          report('los', ep, i, j);
        }
        cur.set(key, ep);
      }
    }
    for (const [key, ep] of prev) if (!ep.los && !cur.has(key)) report('nearMiss', ep, -1, -1);
    this.episodes = cur;
    this.next = prev;
  }
}

function fmt(x: number): string {
  if (Number.isNaN(x)) return '';
  if (Number.isInteger(x)) return String(x);
  return String(Math.round(x * 1e4) / 1e4);
}

export function metricsCsv(history: readonly MetricsFrame[]): string {
  const lines = [['time_s', 'group', ...METRIC_FIELDS.map((f) => f.key)].join(',')];
  const last = history[history.length - 1];
  const groups = GROUP_IDS.map((_, g) => g).filter((g) => last?.present[g]);
  for (const fr of history) {
    for (const g of groups) {
      const row = [String(fr.t), GROUP_IDS[g]];
      for (let f = 0; f < NF; f++) row.push(fmt(fr.v[g * NF + f]));
      lines.push(row.join(','));
    }
  }
  return lines.join('\n') + '\n';
}
