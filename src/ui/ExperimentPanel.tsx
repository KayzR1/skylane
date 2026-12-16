/**
 * Experiment runner panel. Builds an ExperimentSpec from the inputs (plus
 * the live traffic mix and chaos settings as the baseline), runs it in its own
 * headless worker, and shows a results table, a LoS/min-vs-sweep chart with
 * one line per planner, and a CSV export of every run.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { SimConfig } from '../sim/config';
import {
  aggregate,
  type AggRow,
  type ExperimentSpec,
  experimentCsv,
  expandRuns,
  type RunResult,
  type Stat,
  SWEEP_VARS,
  type SweepVar,
} from '../sim/experiment';
import { PLANNER_IDS, type PlannerKind, PROFILES, type SpawnMix } from '../sim/profiles';
import type { ExpFromWorker, ExpToWorker } from '../worker/protocol';
import { CAUSES, CauseBar, PLANNER_COLOR, PLANNER_LABEL } from './legend';

type Props = {
  mix: SpawnMix;
  /** Live chaos settings: the baseline every run starts from. */
  chaos: Partial<SimConfig>;
  defaultCount: number;
  onClose: () => void;
};

type Progress = { run: number; runs: number; frac: number; elapsedMs: number };

const fmt = (x: number, d = 2) => (Number.isNaN(x) ? '—' : x.toFixed(d));
const fmtStat = (s: Stat, d = 2) => (Number.isNaN(s.mean) ? '—' : `${s.mean.toFixed(d)} ± ${s.std.toFixed(d)}`);
const fmtDur = (ms: number) => {
  const s = Math.round(ms / 1000);
  return s >= 60 ? `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s` : `${s}s`;
};

function parseValues(text: string): number[] {
  const out: number[] = [];
  for (const t of text.split(/[,\s]+/)) {
    const x = Number.parseFloat(t);
    if (Number.isFinite(x) && !out.includes(x)) out.push(x);
  }
  return out;
}

export function ExperimentPanel({ mix, chaos, defaultCount, onClose }: Props) {
  const [planners, setPlanners] = useState<PlannerKind[]>(['rules', 'orca']);
  const [seeds, setSeeds] = useState(3);
  const [minutes, setMinutes] = useState(10);
  const [warmup, setWarmup] = useState(3);
  const [count, setCount] = useState(Math.min(defaultCount, 500));
  const [variable, setVariable] = useState<SweepVar>('sensorNoiseMult');
  const [valuesText, setValuesText] = useState(SWEEP_VARS[0].defaults.join(', '));
  const [spec, setSpec] = useState<ExperimentSpec | null>(null);
  const [results, setResults] = useState<RunResult[]>([]);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [doneMs, setDoneMs] = useState<number | null>(null);
  const worker = useRef<Worker | null>(null);
  const runId = useRef(0);

  useEffect(() => {
    const w = new Worker(new URL('../worker/experimentWorker.ts', import.meta.url), { type: 'module' });
    w.onmessage = (ev: MessageEvent<ExpFromWorker>) => {
      const m = ev.data;
      if (m.id !== runId.current) return;
      if (m.type === 'progress') setProgress(m);
      else if (m.type === 'result') setResults((r) => [...r, m.result]);
      else {
        setProgress(null);
        setDoneMs(m.elapsedMs);
      }
    };
    worker.current = w;
    if (import.meta.env.DEV) (window as unknown as { skylaneExp: Worker }).skylaneExp = w;
    return () => w.terminate();
  }, []);

  const values = parseValues(valuesText);
  const draft: ExperimentSpec = {
    planners: PLANNER_IDS.filter((p) => planners.includes(p)),
    seeds,
    durationSec: minutes * 60,
    warmupSec: warmup * 60,
    count,
    spawnMix: mix,
    sweep: { variable, values },
    config: {
      sensorNoiseMult: chaos.sensorNoiseMult,
      packetLoss: chaos.packetLoss,
      malfunctionRate: chaos.malfunctionRate,
    },
  };
  const totalRuns = expandRuns(draft).length;
  const running = progress !== null;
  const valid = totalRuns > 0 && seeds >= 1 && minutes > 0;

  const start = () => {
    runId.current++;
    setSpec(draft);
    setResults([]);
    setDoneMs(null);
    setProgress({ run: 0, runs: totalRuns, frac: 0, elapsedMs: 0 });
    worker.current?.postMessage({ type: 'start', id: runId.current, spec: draft } satisfies ExpToWorker);
  };
  const cancel = () => {
    runId.current++;
    worker.current?.postMessage({ type: 'cancel' } satisfies ExpToWorker);
    setProgress(null);
  };
  const exportCsv = () => {
    if (!spec) return;
    const url = URL.createObjectURL(new Blob([experimentCsv(spec, results)], { type: 'text/csv' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `skylane-experiment-${spec.sweep.variable}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  };

  const rows = useMemo(() => aggregate(results), [results]);
  const overall = progress ? (progress.run + progress.frac) / progress.runs : 0;
  const eta = progress && overall > 0.02 ? (progress.elapsedMs / overall) * (1 - overall) : null;
  const mixText = Object.entries(mix)
    .filter(([, v]) => (v ?? 0) > 0)
    .map(([k, v]) => `${PROFILES.find((p) => p.id === k)?.shortName ?? k} ${v}`)
    .join(' · ');

  return (
    <div className="exp-backdrop" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="panel experiments" role="dialog" aria-label="Experiment runner">
        <header>
          <h3>Experiment runner</h3>
          <span className="sub">headless, deterministic per seed · runs in its own worker</span>
          <button className="close" onClick={onClose} aria-label="Close experiment runner">
            ×
          </button>
        </header>

        <fieldset className="exp-form" disabled={running}>
          <div className="field">
            <span>Planners</span>
            <div className="row">
              {PLANNER_IDS.map((p) => (
                <label key={p} className="check">
                  <input
                    type="checkbox"
                    checked={planners.includes(p)}
                    onChange={() => setPlanners(planners.includes(p) ? planners.filter((x) => x !== p) : [...planners, p])}
                  />
                  <i className="dot" style={{ background: PLANNER_COLOR[p] }} />
                  {PLANNER_LABEL[p]}
                </label>
              ))}
            </div>
          </div>
          <label className="field">
            <span>Seeds</span>
            <input type="number" min={1} max={20} value={seeds} onChange={(e) => setSeeds(Math.max(1, Math.min(20, +e.target.value || 1)))} />
          </label>
          <label className="field">
            <span>Measured (sim min)</span>
            <input type="number" min={1} max={120} value={minutes} onChange={(e) => setMinutes(Math.max(1, Math.min(120, +e.target.value || 1)))} />
          </label>
          <label className="field">
            <span>Warm-up (sim min)</span>
            <input type="number" min={0} max={60} value={warmup} onChange={(e) => setWarmup(Math.max(0, Math.min(60, +e.target.value || 0)))} />
          </label>
          <label className="field">
            <span>Aircraft</span>
            <input
              type="number"
              min={10}
              max={2000}
              value={count}
              disabled={variable === 'count'}
              onChange={(e) => setCount(Math.max(10, Math.min(2000, +e.target.value || 10)))}
            />
          </label>
          <label className="field">
            <span>Sweep</span>
            <select
              value={variable}
              onChange={(e) => {
                const v = e.target.value as SweepVar;
                setVariable(v);
                setValuesText(SWEEP_VARS.find((s) => s.id === v)!.defaults.join(', '));
              }}
            >
              {SWEEP_VARS.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.label}
                </option>
              ))}
            </select>
          </label>
          <label className="field wide">
            <span>Values</span>
            <input type="text" value={valuesText} onChange={(e) => setValuesText(e.target.value)} placeholder="comma-separated" />
          </label>
          <div className="field full muted">
            Traffic mix (from the sliders): {mixText}. Other chaos settings are taken from the live sim.
          </div>
        </fieldset>

        <div className="exp-actions">
          {running ? (
            <button onClick={cancel}>Cancel</button>
          ) : (
            <button className="primary" onClick={start} disabled={!valid}>
              Run {totalRuns} simulation{totalRuns === 1 ? '' : 's'}
            </button>
          )}
          {progress && (
            <div className="exp-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(overall * 100)}>
              <div className="bar">
                <div style={{ width: `${overall * 100}%` }} />
              </div>
              <span>
                Run {Math.min(progress.run + 1, progress.runs)} / {progress.runs} · {fmtDur(progress.elapsedMs)}
                {eta !== null && ` · ~${fmtDur(eta)} left`}
              </span>
            </div>
          )}
          {!progress && doneMs !== null && (
            <span className="muted">
              {results.length} runs in {fmtDur(doneMs)}
            </span>
          )}
          <button className="export" onClick={exportCsv} disabled={!spec || results.length === 0 || running}>
            Export CSV
          </button>
        </div>

        {spec && rows.length > 0 && (
          <>
            <LosChart rows={rows} spec={spec} />
            <ResultsTable rows={rows} spec={spec} />
          </>
        )}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------------ */

function ResultsTable({ rows, spec }: { rows: AggRow[]; spec: ExperimentSpec }) {
  const sweep = SWEEP_VARS.find((s) => s.id === spec.sweep.variable)!;
  return (
    <div className="table-wrap">
      <table className="metrics exp-table">
        <thead>
          <tr>
            <th>Planner</th>
            <th>{sweep.label}</th>
            <th title="Seeds finished">n</th>
            <th>LoS / min</th>
            <th>Near miss / min</th>
            <th>Extra dist. %</th>
            <th>Medical delivery s</th>
            <th className="left">LoS cause (pooled over seeds)</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={`${r.planner}-${r.value}`}>
              <td>
                <i className="dot" style={{ background: PLANNER_COLOR[r.planner] }} />
                {PLANNER_LABEL[r.planner]}
              </td>
              <td>{sweep.format(r.value)}</td>
              <td>{r.runs}</td>
              <td>{fmtStat(r.losPerMin)}</td>
              <td>{fmtStat(r.nearMissPerMin)}</td>
              <td>{fmtStat(r.extraDistPct, 1)}</td>
              <td>{fmtStat(r.medDeliveryMean, 0)}</td>
              <td className="left cause">
                <div className="cause-cell">
                  <CauseBar empty="no LoS" vals={[r.attrib.sensingMiss, r.attrib.beliefError, r.attrib.planningFailure].map((f) => f * r.attrib.total)} />
                  <span className="muted">
                    {r.attrib.total > 0
                      ? CAUSES.map((_c, k) => `${Math.round(100 * [r.attrib.sensingMiss, r.attrib.beliefError, r.attrib.planningFailure][k])}%`).join(' / ')
                      : ''}
                  </span>
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="cause-legend">
        {CAUSES.map((c) => (
          <span key={c.key}>
            <i className="dot" style={{ background: c.color }} />
            <b>{c.label}</b> {c.help}
          </span>
        ))}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------------ */

const CW = 560;
const CH = 220;
const CP = { l: 44, r: 96, t: 14, b: 38 };

function niceCeil(x: number): number {
  if (x <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(x));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= x) return m * p;
  return 10 * p;
}

/**
 * LoS/min vs the swept value: one line per planner, ±1 sd whiskers. Sweep
 * values are placed at equal spacing (they are often geometric, e.g. 0.5/1/2/4).
 */
function LosChart({ rows, spec }: { rows: AggRow[]; spec: ExperimentSpec }) {
  const sweep = SWEEP_VARS.find((s) => s.id === spec.sweep.variable)!;
  const xs = spec.sweep.values;
  const [hover, setHover] = useState<number | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  let max = 0;
  for (const r of rows) if (!Number.isNaN(r.losPerMin.mean)) max = Math.max(max, r.losPerMin.mean + r.losPerMin.std);
  max = niceCeil(max);
  const x = (k: number) => CP.l + (xs.length > 1 ? (k / (xs.length - 1)) * (CW - CP.l - CP.r) : (CW - CP.l - CP.r) / 2);
  const y = (v: number) => CH - CP.b - (v / max) * (CH - CP.t - CP.b);
  const ticks = [0, max / 2, max];
  const series = spec.planners.map((p) => ({
    p,
    pts: xs
      .map((v, k) => ({ k, r: rows.find((r) => r.planner === p && r.value === v) }))
      .filter((d): d is { k: number; r: AggRow } => !!d.r),
  }));
  const onMove = (e: React.PointerEvent) => {
    if (!svgRef.current) return;
    const b = svgRef.current.getBoundingClientRect();
    const px = ((e.clientX - b.left) / b.width) * CW;
    let best = 0;
    for (let k = 1; k < xs.length; k++) if (Math.abs(x(k) - px) < Math.abs(x(best) - px)) best = k;
    setHover(best);
  };

  return (
    <figure className="exp-chart">
      <figcaption>Loss of separation per minute vs {sweep.label.toLowerCase()} (mean ± 1 sd over seeds)</figcaption>
      <div className="legend">
        {series.map(({ p }) => (
          <span key={p}>
            <i className="line" style={{ background: PLANNER_COLOR[p] }} />
            {PLANNER_LABEL[p]}
          </span>
        ))}
      </div>
      <svg
        ref={svgRef}
        viewBox={`0 0 ${CW} ${CH}`}
        width="100%"
        role="img"
        aria-label={`LoS per minute by planner across ${sweep.label}`}
        onPointerMove={onMove}
        onPointerLeave={() => setHover(null)}
      >
        {ticks.map((t) => (
          <g key={t}>
            <line className="grid" x1={CP.l} x2={CW - CP.r} y1={y(t)} y2={y(t)} />
            <text className="tick" x={CP.l - 6} y={y(t) + 3} textAnchor="end">
              {Number.isInteger(t) ? t : t.toFixed(1)}
            </text>
          </g>
        ))}
        {xs.map((v, k) => (
          <text key={k} className="tick" x={x(k)} y={CH - CP.b + 14} textAnchor="middle">
            {sweep.format(v)}
          </text>
        ))}
        <text className="tick axis" x={(CP.l + CW - CP.r) / 2} y={CH - 4} textAnchor="middle">
          {sweep.label}
        </text>
        <text className="tick axis" x={12} y={CP.t + (CH - CP.t - CP.b) / 2} textAnchor="middle" transform={`rotate(-90 12 ${CP.t + (CH - CP.t - CP.b) / 2})`}>
          LoS / min
        </text>
        {hover !== null && <line className="crosshair" x1={x(hover)} x2={x(hover)} y1={CP.t} y2={CH - CP.b} />}
        {series.map(({ p, pts }) => {
          const c = PLANNER_COLOR[p];
          const d = pts.map(({ k, r }, n) => `${n ? 'L' : 'M'}${x(k).toFixed(1)},${y(r.losPerMin.mean).toFixed(1)}`).join('');
          const lastPt = pts[pts.length - 1];
          return (
            <g key={p}>
              {pts.map(({ k, r }) =>
                r.losPerMin.std > 0 ? (
                  <line key={k} x1={x(k)} x2={x(k)} y1={y(r.losPerMin.mean - r.losPerMin.std)} y2={y(r.losPerMin.mean + r.losPerMin.std)} stroke={c} strokeOpacity={0.55} strokeWidth={1.5} />
                ) : null,
              )}
              <path d={d} fill="none" stroke={c} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
              {pts.map(({ k, r }) => (
                <circle key={k} cx={x(k)} cy={y(r.losPerMin.mean)} r={hover === k ? 4.5 : 3} fill={c} stroke="#0f172a" strokeWidth={1.5} />
              ))}
              {lastPt && (
                <text className="direct" x={x(lastPt.k) + 8} y={y(lastPt.r.losPerMin.mean) + 4} fill={c}>
                  {PLANNER_LABEL[p]}
                </text>
              )}
            </g>
          );
        })}
      </svg>
      {hover !== null && (
        <div className="spark-tip exp-tip">
          <div className="tip-t">{sweep.format(xs[hover])}</div>
          {series.map(({ p, pts }) => {
            const r = pts.find((d) => d.k === hover)?.r;
            return (
              <div key={p}>
                <i className="dot" style={{ background: PLANNER_COLOR[p] }} />
                {PLANNER_LABEL[p]} <b>{r ? `${fmt(r.losPerMin.mean)} ± ${fmt(r.losPerMin.std)}` : '—'}</b>
              </div>
            );
          })}
        </div>
      )}
    </figure>
  );
}
