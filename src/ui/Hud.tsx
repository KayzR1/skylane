/**
 * Heads-up display: sim clock and performance counters.
 */
import type { Snapshot } from '../worker/protocol';

function fmtTime(t: number): string {
  const s = Math.floor(t);
  const hh = Math.floor(s / 3600);
  const mm = Math.floor((s % 3600) / 60);
  const ss = s % 60;
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}`;
}

export function Hud({ snap, fps }: { snap: Snapshot | null; fps: number }) {
  return (
    <div className="panel hud">
      <div className="title">
        Skylane <span>Research Triangle, NC</span>
      </div>
      <dl>
        <dt>Sim time</dt>
        <dd>{snap ? fmtTime(snap.simTime) : '—'}</dd>
        <dt>Agents</dt>
        <dd>{snap?.liveCount ?? '—'}</dd>
        <dt>ms / tick</dt>
        <dd>{snap ? snap.msPerTick.toFixed(3) : '—'}</dd>
        <dt>Render fps</dt>
        <dd>{fps ? fps.toFixed(0) : '—'}</dd>
        <dt title="Aircraft that broadcast no Remote ID and don't deconflict">Non-cooperative</dt>
        <dd>{snap?.nonCoopCount ?? '—'}</dd>
        <dt>Sorties</dt>
        <dd>{snap?.sorties ?? '—'}</dd>
      </dl>
    </div>
  );
}
