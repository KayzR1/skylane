/**
 * Simulation controls: play/pause, speed, population, seed and reset, plus
 * the traffic mix (restarts the scenario), live "chaos" knobs, and map layer
 * toggles.
 */
import { useState } from 'react';
import { IMPLEMENTED_BRAINS, type PlannerKind, PROFILES, type SpawnMix } from '../sim/profiles';
import type { LiveConfig } from '../worker/protocol';
import type { LayerToggles } from './MapView';

type Props = {
  running: boolean;
  speed: number;
  count: number;
  seed: number;
  altScale: number;
  mix: SpawnMix;
  chaos: Required<LiveConfig>;
  toggles: LayerToggles;
  onPlayPause: () => void;
  onStep: () => void;
  onSpeed: (v: number) => void;
  onCount: (v: number) => void;
  onAltScale: (v: number) => void;
  /** Changing the traffic mix restarts the scenario with the current seed. */
  onMix: (mix: SpawnMix) => void;
  onChaos: (c: LiveConfig) => void;
  onToggles: (t: LayerToggles) => void;
  onReset: (seed: number) => void;
  onExperiments: () => void;
};

const LAYER_LABELS: [keyof LayerToggles, string][] = [
  ['trails', 'Trails'],
  ['sensors', 'Sensor rings'],
  ['tracks', 'Tracks'],
  ['geofences', 'Geofences'],
];

export function Controls(p: Props) {
  const [seedText, setSeedText] = useState(String(p.seed));
  const parsedSeed = Number.parseInt(seedText, 10);
  const seedValid = Number.isFinite(parsedSeed);
  // Mix sliders move freely; the restart happens on release.
  const [mixDraft, setMixDraft] = useState<SpawnMix>(p.mix);
  const total = PROFILES.reduce((t, pr) => t + (mixDraft[pr.id] ?? 0), 0);

  return (
    <div className="panel controls">
      <div className="row">
        <button className="primary" onClick={p.onPlayPause} title="Space">
          {p.running ? '❚❚ Pause' : '▶ Play'}
        </button>
        <button onClick={p.onStep} disabled={p.running} title="Advance one 0.1 s tick">
          Step
        </button>
      </div>

      <label>
        <span>
          Speed <b>{p.speed}×</b>
        </span>
        <input type="range" min={1} max={20} step={1} value={p.speed} onChange={(e) => p.onSpeed(+e.target.value)} />
      </label>

      <label>
        <span>
          Aircraft <b>{p.count}</b>
        </span>
        <input type="range" min={50} max={2000} step={50} value={p.count} onChange={(e) => p.onCount(+e.target.value)} />
      </label>

      <label className="select" title="Collision-avoidance planner run by every cooperative aircraft. Applied live.">
        <span>Planner (cooperative)</span>
        <select
          value={p.chaos.cooperativePlanner}
          onChange={(e) => p.onChaos({ cooperativePlanner: e.target.value as PlannerKind })}
        >
          <option value="orca">ORCA (priority-weighted)</option>
          <option value="rules">Rules (slow + change altitude)</option>
        </select>
      </label>

      <label>
        <span>
          Altitude scale <b>{p.altScale}×</b>
        </span>
        <input type="range" min={1} max={10} step={1} value={p.altScale} onChange={(e) => p.onAltScale(+e.target.value)} />
      </label>

      <details>
        <summary title="Share of each aircraft type. Changing it restarts the scenario.">Traffic mix</summary>
        <div className="mix">
          {PROFILES.map((pr) => {
            const enabled = IMPLEMENTED_BRAINS.includes(pr.brain);
            const w = mixDraft[pr.id] ?? 0;
            const [r, g, b] = pr.visual.color;
            return (
              <label key={pr.id} className={enabled ? '' : 'disabled'} title={enabled ? pr.name : `${pr.name} (not yet implemented)`}>
                <span>
                  <i className="dot" style={{ background: `rgb(${r},${g},${b})` }} />
                  {pr.shortName}
                  <b>{total > 0 && enabled ? `${Math.round((100 * w) / total)}%` : '—'}</b>
                </span>
                <input
                  type="range"
                  min={0}
                  max={100}
                  step={1}
                  value={enabled ? w : 0}
                  disabled={!enabled}
                  onChange={(e) => setMixDraft({ ...mixDraft, [pr.id]: +e.target.value })}
                  onPointerUp={() => total > 0 && p.onMix(mixDraft)}
                  onKeyUp={() => total > 0 && p.onMix(mixDraft)}
                />
              </label>
            );
          })}
        </div>
      </details>

      <details>
        <summary title="Applied live, without a restart.">Chaos</summary>
        <div className="mix">
          <label>
            <span>
              Sensor noise <b>{p.chaos.sensorNoiseMult.toFixed(1)}×</b>
            </span>
            <input
              type="range"
              min={0}
              max={5}
              step={0.1}
              value={p.chaos.sensorNoiseMult}
              onChange={(e) => p.onChaos({ sensorNoiseMult: +e.target.value })}
            />
          </label>
          <label>
            <span>
              Packet loss <b>{Math.round(p.chaos.packetLoss * 100)}%</b>
            </span>
            <input
              type="range"
              min={0}
              max={0.9}
              step={0.01}
              value={p.chaos.packetLoss}
              onChange={(e) => p.onChaos({ packetLoss: +e.target.value })}
            />
          </label>
          <label>
            <span>
              Malfunction rate <b>{(p.chaos.malfunctionRate * 100).toFixed(0)}% / flight</b>
            </span>
            <input
              type="range"
              min={0}
              max={0.3}
              step={0.01}
              value={p.chaos.malfunctionRate}
              onChange={(e) => p.onChaos({ malfunctionRate: +e.target.value })}
            />
          </label>
        </div>
      </details>

      <div className="toggles">
        {LAYER_LABELS.map(([k, label]) => (
          <label key={k} className="toggle">
            <input type="checkbox" checked={p.toggles[k]} onChange={(e) => p.onToggles({ ...p.toggles, [k]: e.target.checked })} />
            {label}
          </label>
        ))}
      </div>

      <div className="row">
        <input
          className="seed"
          aria-label="Seed"
          value={seedText}
          onChange={(e) => setSeedText(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && seedValid && p.onReset(parsedSeed)}
        />
        <button onClick={() => p.onReset(parsedSeed)} disabled={!seedValid}>
          Reset
        </button>
        <button
          onClick={() => {
            const s = Math.floor(Math.random() * 1e6);
            setSeedText(String(s));
            p.onReset(s);
          }}
          title="Reset with a random seed"
        >
          🎲
        </button>
      </div>

      <button className="wide" onClick={p.onExperiments} title="Run planner × chaos sweeps headlessly and compare">
        Experiment runner…
      </button>
    </div>
  );
}
