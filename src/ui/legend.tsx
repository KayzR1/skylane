/**
 * Shared visual encodings: LoS-cause categories and planner colours, used by
 * the analytics panel and the experiment runner so both read the same way.
 */
import type { MetricKey } from '../sim/metrics';

/** LoS attribution categories, in stacking order. */
export const CAUSES: { key: MetricKey; label: string; color: string; help: string }[] = [
  { key: 'losSensingMiss', label: 'Sensing miss', color: '#60a5fa', help: 'no track of the other aircraft' },
  { key: 'losBeliefError', label: 'Belief error', color: '#fbbf24', help: 'track position off by more than the threshold' },
  { key: 'losPlanningFailure', label: 'Planning failure', color: '#f87171', help: 'good track, separation still lost' },
];

/** Stacked 100 % bar of one group's LoS attributions. */
export function CauseBar({ vals, empty = 'no LoS yet' }: { vals: readonly number[]; empty?: string }) {
  const total = vals.reduce((a, b) => a + b, 0);
  if (!(total > 0)) return <span className="muted">{empty}</span>;
  const tip = CAUSES.map((c, k) => `${c.label} ${Math.round((100 * vals[k]) / total)}% (${vals[k]})`).join(' · ');
  let x = 0;
  return (
    <svg className="causebar" viewBox="0 0 100 10" preserveAspectRatio="none" role="img" aria-label={tip}>
      <title>{tip}</title>
      {CAUSES.map((c, k) => {
        const w = (100 * vals[k]) / total;
        // 1-unit gap between segments so adjacent colours stay distinguishable.
        const r = w > 0 ? <rect key={c.key} x={x} y={0} width={Math.max(0.5, w - 0.8)} height={10} rx={0.8} fill={c.color} /> : null;
        x += w;
        return r;
      })}
    </svg>
  );
}

export const PLANNER_LABEL: Record<string, string> = { rules: 'Rules planner', orca: 'ORCA planner' };
export const PLANNER_COLOR: Record<string, string> = { rules: '#fb923c', orca: '#22d3ee' };
