/**
 * "Brain inspector" for the selected aircraft: identity, behaviour-tree path,
 * sensors, malfunction state, personal stats, and its belief about nearby
 * traffic (track table) next to the truth. On the map, the same tracks are
 * drawn as ghost markers with 2σ ellipses and orange error lines.
 */
import { PROFILES } from '../sim/profiles';
import type { SelectedInfo } from '../worker/protocol';

const MALF_LABEL = { none: 'None', lostLink: 'Lost link', flyaway: 'Flyaway' } as const;

function fmtClock(t: number): string {
  const s = Math.max(0, Math.floor(t));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

type Props = {
  info: SelectedInfo;
  simTime: number;
  onClose: () => void;
  onInject: (kind: 'lostLink' | 'flyaway') => void;
};

export function InspectorPanel({ info, simTime, onClose, onInject }: Props) {
  const malf = info.malfunction;
  const tracks = [...info.tracks].sort((a, b) => (b.error ?? 0) - (a.error ?? 0));
  const meanErr = (() => {
    const e = info.tracks.filter((t) => t.error !== null).map((t) => t.error!);
    return e.length ? e.reduce((x, y) => x + y, 0) / e.length : null;
  })();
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
          {!info.cooperative && !info.hasBeacon && <div className="badge noncoop">NON-COOPERATIVE · no Remote ID</div>}
          {malf.active && <div className="badge malf">MALFUNCTION · {MALF_LABEL[malf.kind]}</div>}
          {info.holding && <div className="badge holding">ON TASK · holding position</div>}
          {info.fence && <div className="badge fence">IN NO-FLY ZONE · {info.fence}</div>}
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
        <dt>Planner</dt>
        <dd>{info.planner === 'orca' ? 'ORCA' : 'Rules'}</dd>
        <dt>Priority</dt>
        <dd>{profile.priority}</dd>
        <dt>Slot</dt>
        <dd>{info.slot}</dd>
      </dl>

      <section>
        <h4>Sensors</h4>
        <dl>
          <dt>Beacon</dt>
          <dd className={info.hasBeacon ? 'on' : 'off'}>{info.hasBeacon ? `on · ${info.beaconRateHz} Hz` : 'off'}</dd>
          <dt>Radar range</dt>
          <dd>{info.radarRange > 0 ? `${info.radarRange} m` : '—'}</dd>
          <dt>Avoiding</dt>
          <dd className={info.avoiding ? 'warn' : ''}>{info.avoiding ? 'yes' : 'no'}</dd>
        </dl>
      </section>

      <section>
        <h4>Malfunction</h4>
        <dl>
          <dt>State</dt>
          <dd className={malf.active ? 'warn' : ''}>
            {malf.kind === 'none'
              ? 'None scheduled'
              : malf.active
                ? `${MALF_LABEL[malf.kind]} · active`
                : `${MALF_LABEL[malf.kind]} in ${fmtClock((malf.at ?? 0) - simTime)}`}
          </dd>
        </dl>
        <div className="row inject">
          <button onClick={() => onInject('lostLink')} disabled={malf.active} title="Force a lost-link failure now">
            Lost link
          </button>
          <button onClick={() => onInject('flyaway')} disabled={malf.active} title="Force a flyaway now">
            Flyaway
          </button>
        </div>
      </section>

      <section>
        <h4>Personal stats</h4>
        <dl>
          <dt>Distance</dt>
          <dd>{info.stats.distanceKm.toFixed(2)} km</dd>
          <dt>Energy</dt>
          <dd>{info.stats.energyWh.toFixed(1)} Wh</dd>
          <dt>Missions</dt>
          <dd>{info.stats.missions}</dd>
          <dt>Avoidances</dt>
          <dd>{info.stats.avoidances}</dd>
        </dl>
      </section>

      <section>
        <h4>
          Belief · {info.tracks.length} track{info.tracks.length === 1 ? '' : 's'}
          {meanErr !== null && <span className="h4note"> · mean error {meanErr.toFixed(1)} m</span>}
        </h4>
        {tracks.length === 0 ? (
          <div className="empty">No traffic tracked.</div>
        ) : (
          <table className="tracks">
            <thead>
              <tr>
                <th>Type</th>
                <th>Src</th>
                <th>2σ</th>
                <th>Err</th>
                <th>Age</th>
              </tr>
            </thead>
            <tbody>
              {tracks.slice(0, 8).map((t, k) => {
                const c = t.profileId === null ? [203, 213, 225] : PROFILES[t.profileId].visual.color;
                return (
                  <tr key={k}>
                    <td>
                      <span className="dot" style={{ background: `rgb(${c[0]},${c[1]},${c[2]})` }} />
                      {t.typeName}
                    </td>
                    <td>{t.kind === 'beacon' ? 'RID' : 'radar'}</td>
                    <td>{(2 * Math.max(t.sigma[0], t.sigma[1])).toFixed(0)} m</td>
                    <td>{t.error === null ? '—' : `${t.error.toFixed(1)} m`}</td>
                    <td>{t.age.toFixed(1)} s</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        {tracks.length > 8 && <div className="empty">+{tracks.length - 8} more</div>}
      </section>
    </div>
  );
}
