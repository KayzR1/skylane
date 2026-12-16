/**
 * Headless experiments: run the simulation for every combination of planner ×
 * sweep value × seed, and summarise each run with a handful of outcome
 * metrics. Pure and deterministic (a run depends only on its spec), so the
 * same code runs in the experiment worker and in tests.
 */
import type { SimConfig } from './config';
import { Engine } from './engine';
import { ALL, F, Metrics, NF } from './metrics';
import { type PlannerKind, PROFILES, type SpawnMix } from './profiles';

/** The chaos variable an experiment sweeps. */
export type SweepVar = 'sensorNoiseMult' | 'packetLoss' | 'count';

export const SWEEP_VARS: readonly { id: SweepVar; label: string; defaults: number[]; format: (x: number) => string }[] = [
  { id: 'sensorNoiseMult', label: 'Sensor noise ×', defaults: [0.5, 1, 2, 4], format: (x) => `${x}×` },
  { id: 'packetLoss', label: 'Beacon packet loss', defaults: [0, 0.2, 0.5, 0.8], format: (x) => `${Math.round(x * 100)}%` },
  { id: 'count', label: 'Aircraft count', defaults: [200, 500, 1000], format: (x) => String(x) },
];

export type ExperimentSpec = {
  planners: PlannerKind[];
  /** Seeds 1..seeds are used for every combination. */
  seeds: number;
  /** Measured sim time per run, s (after the warm-up). */
  durationSec: number;
  /** Sim time before measurement starts (fleet launches, traffic builds up), s. */
  warmupSec: number;
  /** Aircraft per run (unless count is the swept variable). */
  count: number;
  spawnMix: SpawnMix;
  sweep: { variable: SweepVar; values: number[] };
  /** Fixed config overrides applied to every run (e.g. the live chaos settings). */
  config?: Partial<SimConfig>;
};

export type RunSpec = { planner: PlannerKind; value: number; seed: number };

export type RunResult = RunSpec & {
  losPerMin: number;
  nearMissPerMin: number;
  /** Extra distance flown vs the planned route, completed missions, %. */
  extraDistPct: number;
  completionRate: number;
  /** Medical time to delivery over the run, s (NaN if none delivered). */
  medDeliveryMean: number;
  medDeliveryP95: number;
  /** LoS attributions counted in the measured window. */
  sensingMiss: number;
  beliefError: number;
  planningFailure: number;
  msPerTick: number;
};

/** Every combination, in a stable order: planner, then sweep value, then seed. */
export function expandRuns(spec: ExperimentSpec): RunSpec[] {
  const out: RunSpec[] = [];
  for (const planner of spec.planners)
    for (const value of spec.sweep.values)
      for (let seed = 1; seed <= spec.seeds; seed++) out.push({ planner, value, seed });
  return out;
}

const MEDICAL = PROFILES.findIndex((p) => p.id === 'medical');

/**
 * A single run, executed in chunks so a caller can yield between them:
 * `step(n)` advances up to n ticks and returns true when the run is finished.
 */
export class Run {
  readonly engine: Engine;
  readonly metrics: Metrics;
  readonly totalTicks: number;
  private readonly warmTicks: number;
  private ticks = 0;
  private base: Float64Array | null = null;
  private wallMs = 0;

  constructor(
    readonly spec: ExperimentSpec,
    readonly run: RunSpec,
  ) {
    const v = spec.sweep.variable;
    const count = v === 'count' ? Math.round(run.value) : spec.count;
    const config: Partial<SimConfig> = { ...spec.config, cooperativePlanner: run.planner };
    if (v !== 'count') config[v] = run.value;
    this.engine = new Engine({ seed: run.seed, count, capacity: count, spawnMix: spec.spawnMix, config });
    this.metrics = new Metrics(this.engine);
    const dt = this.engine.world.dt;
    this.warmTicks = Math.round(spec.warmupSec / dt);
    this.totalTicks = this.warmTicks + Math.round(spec.durationSec / dt);
  }

  get ticksDone(): number {
    return this.ticks;
  }

  step(n: number): boolean {
    const t0 = performance.now();
    const end = Math.min(this.totalTicks, this.ticks + n);
    while (this.ticks < end) {
      this.engine.step();
      this.ticks++;
      if (this.ticks === this.warmTicks) this.base = this.snapshot();
    }
    this.wallMs += performance.now() - t0;
    return this.ticks >= this.totalTicks;
  }

  /** Cumulative counters right now (the latest 1 Hz frame plus the live counters it is built from). */
  private snapshot(): Float64Array {
    const h = this.metrics.history;
    return h.length ? h[h.length - 1].v : new Float64Array(NF * (ALL + 1));
  }

  result(): RunResult {
    const end = this.snapshot();
    const base = this.base ?? new Float64Array(end.length);
    const mins = this.spec.durationSec / 60;
    const d = (f: number) => end[ALL * NF + f] - base[ALL * NF + f];
    return {
      ...this.run,
      losPerMin: d(F.los) / mins,
      nearMissPerMin: d(F.nearMiss) / mins,
      extraDistPct: end[ALL * NF + F.extraDistPct],
      completionRate: end[ALL * NF + F.completionRate],
      medDeliveryMean: MEDICAL >= 0 ? end[MEDICAL * NF + F.deliveryTimeMean] : NaN,
      medDeliveryP95: MEDICAL >= 0 ? end[MEDICAL * NF + F.deliveryTimeP95] : NaN,
      sensingMiss: d(F.losSensingMiss),
      beliefError: d(F.losBeliefError),
      planningFailure: d(F.losPlanningFailure),
      msPerTick: this.ticks ? this.wallMs / this.ticks : 0,
    };
  }
}

/** Run one combination to completion (tests, scripts). */
export function runOne(spec: ExperimentSpec, run: RunSpec): RunResult {
  const r = new Run(spec, run);
  r.step(Infinity);
  return r.result();
}

// ---------------------------------------------------------------------------
// Aggregation and export
// ---------------------------------------------------------------------------

export type Stat = { mean: number; std: number; n: number };

/** Mean and sample standard deviation, ignoring NaNs. */
export function stat(xs: readonly number[]): Stat {
  const v = xs.filter((x) => !Number.isNaN(x));
  const n = v.length;
  if (n === 0) return { mean: NaN, std: NaN, n: 0 };
  const mean = v.reduce((a, b) => a + b, 0) / n;
  const std = n > 1 ? Math.sqrt(v.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1)) : 0;
  return { mean, std, n };
}

export type AggRow = {
  planner: PlannerKind;
  value: number;
  runs: number;
  losPerMin: Stat;
  nearMissPerMin: Stat;
  extraDistPct: Stat;
  medDeliveryMean: Stat;
  /** Attribution shares pooled over the seeds (fractions summing to 1, or NaN if no LoS). */
  attrib: { sensingMiss: number; beliefError: number; planningFailure: number; total: number };
};

/** One row per (planner, sweep value), in planner-then-value order. */
export function aggregate(results: readonly RunResult[]): AggRow[] {
  const rows: AggRow[] = [];
  const keys: [PlannerKind, number][] = [];
  for (const r of results) if (!keys.some(([p, v]) => p === r.planner && v === r.value)) keys.push([r.planner, r.value]);
  for (const [planner, value] of keys) {
    const rs = results.filter((r) => r.planner === planner && r.value === value);
    const sm = rs.reduce((a, r) => a + r.sensingMiss, 0);
    const be = rs.reduce((a, r) => a + r.beliefError, 0);
    const pf = rs.reduce((a, r) => a + r.planningFailure, 0);
    const total = sm + be + pf;
    rows.push({
      planner,
      value,
      runs: rs.length,
      losPerMin: stat(rs.map((r) => r.losPerMin)),
      nearMissPerMin: stat(rs.map((r) => r.nearMissPerMin)),
      extraDistPct: stat(rs.map((r) => r.extraDistPct)),
      medDeliveryMean: stat(rs.map((r) => r.medDeliveryMean)),
      attrib: {
        sensingMiss: total ? sm / total : NaN,
        beliefError: total ? be / total : NaN,
        planningFailure: total ? pf / total : NaN,
        total,
      },
    });
  }
  return rows;
}

const RESULT_COLS: (keyof RunResult)[] = [
  'planner',
  'value',
  'seed',
  'losPerMin',
  'nearMissPerMin',
  'extraDistPct',
  'completionRate',
  'medDeliveryMean',
  'medDeliveryP95',
  'sensingMiss',
  'beliefError',
  'planningFailure',
  'msPerTick',
];

/** All runs as CSV, one row per run; the swept variable names the `value` column. */
export function experimentCsv(spec: ExperimentSpec, results: readonly RunResult[]): string {
  const head = RESULT_COLS.map((c) => (c === 'value' ? spec.sweep.variable : c));
  const lines = [head.join(',')];
  for (const r of results) {
    lines.push(
      RESULT_COLS.map((c) => {
        const x = r[c];
        if (typeof x === 'string') return x;
        if (Number.isNaN(x)) return '';
        return Number.isInteger(x) ? String(x) : String(Math.round(x * 1e4) / 1e4);
      }).join(','),
    );
  }
  return lines.join('\n') + '\n';
}
