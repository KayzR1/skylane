/**
 * "Brain inspector" for the selected drone. Weekend 1 shows identity, the
 * active behaviour-tree path and basic telemetry; later milestones add the
 * agent's belief state (tracked neighbours), planner constraints and logs.
 */
import { PROFILES } from '../sim/profiles';
import type { SelectedInfo } from '../worker/protocol';

export function InspectorPanel({ info, onClose }: { info: SelectedInfo; onClose: () => void }) {
  const profile = PROFILES[info.profileId];
  const [r, g, b] = profile.visual.color;
  const parts = info.btPath.split(' > ');
  const battColor = info.batteryPct > 40 ? '#4ade80' : info.batteryPct > 20 ? '#facc15' : '#f87171';

  return (
    <div className="panel inspector">
      <header>
        <span className="swatch" style={{ background: `rgb(${r},${g},${b})` }} />
        <div>
          <div className="name">Drone #{info.uid}</div>
          <div className="sub">{info.typeName}</div>
          {info.hostile && <div className="badge hostile">HOSTILE · no Remote ID</div>}
        </div>
        <button className="close" onClick={onClose} aria-label="Close inspector">
          ×
        </button>
      </header>

      <section>
        <h4>Behaviour tree</h4>
        <div className="btpath">
          {parts.map((p, k) => (
            <span key={k} className={k === parts.length - 1 ? 'active' : ''}>
              {p}
            </span>
          ))}
        </div>
      </section>

      <section>
        <h4>Battery</h4>
        <div className="bar">
          <div style={{ width: `${Math.max(0, Math.min(100, info.batteryPct))}%`, background: battColor }} />
        </div>
        <div className="barlabel">{info.batteryPct.toFixed(1)}%</div>
      </section>

      <dl>
        <dt>Speed</dt>
        <dd>{info.speed.toFixed(1)} m/s</dd>
        <dt>Altitude</dt>
        <dd>{info.altitude.toFixed(1)} m</dd>
        <dt>Heading</dt>
        <dd>{info.headingDeg.toFixed(0)}°</dd>
        <dt>Cooperative</dt>
        <dd>{info.cooperative ? 'yes' : 'no'}</dd>
        <dt>Home</dt>
        <dd>{info.homeDepot}</dd>
        <dt>Sorties</dt>
        <dd>{info.sorties}</dd>
        <dt>Priority</dt>
        <dd>{profile.priority}</dd>
        <dt>Slot</dt>
        <dd>{info.slot}</dd>
      </dl>
    </div>
  );
}
