/**
 * Analytics panel: live per-type metrics (computed in the worker, 1 Hz),
 * sparklines over the last 10 sim-minutes, and CSV export of the full history.
 *
 * Identity is carried by the type's map colour as a swatch/line *next to* the
 * type name, never by coloured text; every chart has a hover read-out with
 * names, and the table is the accessible view of the same numbers.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { ALL, F, METRIC_FIELDS, type MetricKey, type MetricsFrame, NF, NG } from '../sim/metrics';
import { PROFILES } from '../sim/profiles';
import type { SimClient } from './simClient';

const TABS: { id: string; label: string; cols: MetricKey[] }[] = [
  { id: 'fleet', label: 'Fleet', cols: ['active', 'airborne'] },
  {
    id: 'missions',
    label: 'Missions',
    cols: ['missionsCompleted', 'missionsFailed', 'completionRate', 'meanMissionTime', 'meanDelay'],
  },
  { id: 'efficiency', label: 'Efficiency', cols: ['distanceKm', 'extraDistPct', 'energyWh', 'whPerMission'] },
  {
    id: 'safety',
    label: 'Safety',
    cols: ['los', 'nearMiss', 'avoidances', 'yieldsGiven', 'yieldsReceived', 'geofenceEntries', 'groundImpacts', 'malfLostLink', 'malfFlyaway'],
  },
  { id: 'perception', label: 'Perception', cols: ['detectLatency', 'trackError', 'beaconLoss'] },
];

const SHORT: Partial<Record<MetricKey, string>> = {
  missionsCompleted: 'Done',
  missionsFailed: 'Failed',
  completionRate: 'Rate',
  meanMissionTime: 'Mean time',
  meanDelay: 'Delay',
  distanceKm: 'Distance',
  extraDistPct: 'Extra dist.',
  energyWh: 'Energy',
  whPerMission: 'Wh / mission',
  los: 'LoS',
  nearMiss: 'Near miss',
  avoidances: 'Avoid',
  yieldsGiven: 'Yield given',
  yieldsReceived: 'Yield recv.',
  geofenceEntries: 'Fence entry',
  groundImpacts: 'Impacts',
  malfLostLink: 'Lost link',
  malfFlyaway: 'Flyaway',
  detectLatency: 'Detect latency',
  trackError: 'Track error',
  beaconLoss: 'Beacon loss',
};

const ALL_COLOR = '#dde3e8';

export function groupName(g: number): string {
  if (g === ALL) return 'All traffic';
  return PROFILES[g].shortName;
}

function groupColor(g: number): string {
  if (g === ALL) return ALL_COLOR;
  const [r, gg, b] = PROFILES[g].visual.color;
  return `rgb(${r},${gg},${b})`;
}

function fmtValue(key: MetricKey, x: number): string {
  if (Number.isNaN(x)) return '—';
  const unit = METRIC_FIELDS[F[key]].unit;
  const digits = unit === '%' || unit === 's' || unit === 'm' ? 1 : 0;
  let s: string;
  if (Math.abs(x) >= 10_000) s = `${(x / 1000).toFixed(1)}K`;
  else s = x.toLocaleString('en-US', { maximumFractionDigits: key === 'distanceKm' ? 1 : digits });
  return unit ? `${s}${unit === '%' ? '%' : ` ${unit}`}` : s;
}

function fmtClock(t: number): string {
  const s = Math.floor(t);
  return `${Math.floor(s / 3600)}:${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

/* ------------------------------------------------------------------------ */

type SparkProps = {
  title: string;
  metric: MetricKey;
  frames: readonly MetricsFrame[];
  groups: number[];
  hover: number | null;
  onHover: (k: number | null) => void;
};

const SW = 196;
const SH = 64;
const PAD = { l: 30, r: 6, t: 6, b: 14 };

/** Small multi-series line chart on one shared y-axis starting at zero. */
function Sparkline({ title, metric, frames, groups, hover, onHover }: SparkProps) {
  const f = F[metric];
  const n = frames.length;
  let max = 0;
  for (const fr of frames) for (const g of groups) {
    const v = fr.v[g * NF + f];
    if (!Number.isNaN(v)) max = Math.max(max, v);
  }
  if (metric === 'completionRate') max = 100;
  max = max <= 0 ? 1 : niceCeil(max);
  const t0 = n ? frames[0].t : 0;
  const t1 = n ? Math.max(frames[n - 1].t, t0 + 60) : 600;
  const x = (t: number) => PAD.l + ((t - t0) / (t1 - t0)) * (SW - PAD.l - PAD.r);
  const y = (v: number) => SH - PAD.b - (v / max) * (SH - PAD.t - PAD.b);

  const paths = groups.map((g) => {
    let d = '';
    let pen = false;
    for (const fr of frames) {
      const v = fr.v[g * NF + f];
      if (Number.isNaN(v)) {
        pen = false;
        continue;
      }
      d += `${pen ? 'L' : 'M'}${x(fr.t).toFixed(1)},${y(v).toFixed(1)}`;
      pen = true;
    }
    return { g, d };
  });

  const svgRef = useRef<SVGSVGElement>(null);
  const onMove = (e: React.PointerEvent) => {
    if (!n || !svgRef.current) return;
    const r = svgRef.current.getBoundingClientRect();
    const px = ((e.clientX - r.left) / r.width) * SW;
    const t = t0 + ((px - PAD.l) / (SW - PAD.l - PAD.r)) * (t1 - t0);
    onHover(Math.max(0, Math.min(n - 1, Math.round(t - t0))));
  };
  const hf = hover !== null && hover < n ? frames[hover] : null;

  return (
    <figure className="spark">
      <figcaption>{title}</figcaption>
      <svg
        ref={svgRef}
        viewBox={`0 0 ${SW} ${SH}`}
        width="100%"
        onPointerMove={onMove}
        onPointerLeave={() => onHover(null)}
        role="img"
        aria-label={`${title}, last ${Math.round((t1 - t0) / 60)} minutes`}
      >
        <line className="grid" x1={PAD.l} x2={SW - PAD.r} y1={y(0)} y2={y(0)} />
        <line className="grid" x1={PAD.l} x2={SW - PAD.r} y1={y(max)} y2={y(max)} />
        <text className="tick" x={PAD.l - 4} y={y(max) + 3} textAnchor="end">
          {compact(max)}
        </text>
        <text className="tick" x={PAD.l - 4} y={y(0) + 3} textAnchor="end">
          0
        </text>
        <text className="tick" x={PAD.l} y={SH - 2}>
          −{Math.round((t1 - t0) / 60)} min
        </text>
        <text className="tick" x={SW - PAD.r} y={SH - 2} textAnchor="end">
          now
        </text>
        {paths.map(({ g, d }) => (
          <path key={g} d={d} fill="none" stroke={groupColor(g)} strokeWidth={g === ALL ? 1.5 : 2} strokeLinejoin="round" strokeLinecap="round" strokeDasharray={g === ALL ? '4 3' : undefined} />
        ))}
        {hf && (
          <>
            <line className="crosshair" x1={x(hf.t)} x2={x(hf.t)} y1={PAD.t} y2={SH - PAD.b} />
            {groups.map((g) => {
              const v = hf.v[g * NF + f];
              return Number.isNaN(v) ? null : (
                <circle key={g} cx={x(hf.t)} cy={y(v)} r={3.5} fill={groupColor(g)} stroke="#10151a" strokeWidth={2} />
              );
            })}
          </>
        )}
      </svg>
      {hf && (
        <div className="spark-tip">
          <div className="tip-t">{fmtClock(hf.t)}</div>
          {groups.map((g) => (
            <div key={g}>
              <i className="dot" style={{ background: groupColor(g) }} />
              {groupName(g)} <b>{fmtValue(metric, hf.v[g * NF + f])}</b>
            </div>
          ))}
        </div>
      )}
    </figure>
  );
}

function niceCeil(x: number): number {
  const p = 10 ** Math.floor(Math.log10(x));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= x) return m * p;
  return 10 * p;
}

function compact(x: number): string {
  return x >= 1000 ? `${x / 1000}K` : String(x);
}

/* ------------------------------------------------------------------------ */

export function AnalyticsPanel({ client }: { client: SimClient }) {
  const [frames, setFrames] = useState<readonly MetricsFrame[]>(client.metrics);
  const [open, setOpen] = useState(true);
  const [tab, setTab] = useState('safety');
  const [hidden, setHidden] = useState<Set<number>>(new Set());
  const [hover, setHover] = useState<number | null>(null);
  const [exporting, setExporting] = useState(false);

  useEffect(() => client.onMetrics(setFrames), [client]);

  const last = frames[frames.length - 1];
  const present = useMemo(
    () => (last ? Array.from({ length: NG }, (_, g) => g).filter((g) => g !== ALL && last.present[g]) : []),
    [last],
  );
  const groups = [...present, ALL];
  const shown = groups.filter((g) => !hidden.has(g));

  const exportCsv = async () => {
    setExporting(true);
    const csv = await client.exportCsv();
    setExporting(false);
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `skylane-metrics-t${last ? last.t : 0}s.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  };

  const cur = TABS.find((t) => t.id === tab)!;

  return (
    <div className={`panel analytics ${open ? '' : 'collapsed'}`}>
      <header>
        <button className="collapse" onClick={() => setOpen(!open)} aria-expanded={open}>
          {open ? '▾' : '▸'} Analytics
        </button>
        <span className="sub">{last ? `t = ${fmtClock(last.t)}` : 'waiting for first second…'}</span>
        <button className="export" onClick={exportCsv} disabled={!last || exporting} title="Full history: one row per second per type">
          {exporting ? 'Exporting…' : 'Export CSV'}
        </button>
      </header>

      {open && last && (
        <>
          <div className="sparks">
            <Sparkline title="Loss of separation / min" metric="losPerMin" frames={frames} groups={shown} hover={hover} onHover={setHover} />
            <Sparkline title="Active aircraft" metric="active" frames={frames} groups={shown} hover={hover} onHover={setHover} />
            <Sparkline title="Completion rate" metric="completionRate" frames={frames} groups={shown} hover={hover} onHover={setHover} />
          </div>

          <div className="chips" role="group" aria-label="Series shown in charts">
            {groups.map((g) => (
              <label key={g} className={`chip ${hidden.has(g) ? 'off' : ''}`}>
                <input
                  type="checkbox"
                  checked={!hidden.has(g)}
                  onChange={() => {
                    const h = new Set(hidden);
                    if (h.has(g)) h.delete(g);
                    else h.add(g);
                    setHidden(h);
                  }}
                />
                <i className={g === ALL ? 'dash' : 'dot'} style={{ background: g === ALL ? undefined : groupColor(g), borderColor: groupColor(g) }} />
                {groupName(g)}
              </label>
            ))}
          </div>

          <nav className="tabs" role="tablist">
            {TABS.map((t) => (
              <button key={t.id} role="tab" aria-selected={t.id === tab} className={t.id === tab ? 'active' : ''} onClick={() => setTab(t.id)}>
                {t.label}
              </button>
            ))}
          </nav>

          <div className="table-wrap">
            <table className="metrics">
              <thead>
                <tr>
                  <th>Type</th>
                  {cur.cols.map((c) => (
                    <th key={c} title={METRIC_FIELDS[F[c]].label}>
                      {SHORT[c] ?? METRIC_FIELDS[F[c]].label}
                    </th>
                  ))}
                  {tab === 'fleet' && <th className="left">By behaviour</th>}
                </tr>
              </thead>
              <tbody>
                {groups.map((g) => (
                  <tr key={g} className={g === ALL ? 'total' : ''}>
                    <td>
                      <i className="dot" style={{ background: groupColor(g) }} />
                      {groupName(g)}
                    </td>
                    {cur.cols.map((c) => (
                      <td key={c}>{fmtValue(c, last.v[g * NF + F[c]])}</td>
                    ))}
                    {tab === 'fleet' && (
                      <td className="left nodes">
                        {Object.entries(last.byNode[g])
                          .sort((a, b) => b[1] - a[1])
                          .map(([k, v]) => `${k} ${v}`)
                          .join(' · ')}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
