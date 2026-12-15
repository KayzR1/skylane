/**
 * Simulation controls: play/pause, speed, population, seed, reset.
 */
import { useState } from 'react';

type Props = {
  running: boolean;
  speed: number;
  count: number;
  seed: number;
  altScale: number;
  hostilePct: number;
  onPlayPause: () => void;
  onStep: () => void;
  onSpeed: (v: number) => void;
  onCount: (v: number) => void;
  onAltScale: (v: number) => void;
  /** Changing the hostile share restarts the scenario with the current seed. */
  onHostilePct: (v: number) => void;
  onReset: (seed: number) => void;
};

export function Controls(p: Props) {
  const [seedText, setSeedText] = useState(String(p.seed));
  const parsedSeed = Number.parseInt(seedText, 10);
  const seedValid = Number.isFinite(parsedSeed);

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
          Drones <b>{p.count}</b>
        </span>
        <input type="range" min={50} max={2000} step={50} value={p.count} onChange={(e) => p.onCount(+e.target.value)} />
      </label>

      <label title="Share of rogue intruders. Changing it restarts the scenario.">
        <span>
          Hostile drones <b>{p.hostilePct}%</b>
        </span>
        <input
          type="range"
          min={0}
          max={30}
          step={1}
          value={p.hostilePct}
          onChange={(e) => p.onHostilePct(+e.target.value)}
        />
      </label>

      <label>
        <span>
          Altitude scale <b>{p.altScale}×</b>
        </span>
        <input type="range" min={1} max={10} step={1} value={p.altScale} onChange={(e) => p.onAltScale(+e.target.value)} />
      </label>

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
    </div>
  );
}
