/**
 * Top-level layout: map, HUD, controls and inspector. Owns the SimClient
 * (and therefore the worker) for the lifetime of the page.
 */
import { useCallback, useEffect, useState } from 'react';
import { AnalyticsPanel } from './ui/AnalyticsPanel';
import { Controls } from './ui/Controls';
import { Hud } from './ui/Hud';
import { InspectorPanel } from './ui/InspectorPanel';
import { type LayerToggles, MapView } from './ui/MapView';
import { SimClient } from './ui/simClient';
import { DEFAULT_CONFIG } from './sim/config';
import { DEFAULT_SPAWN_MIX, type SpawnMix } from './sim/profiles';
import type { LiveConfig, Snapshot } from './worker/protocol';

/**
 * Initial settings; `?seed=…&count=…&hostile=…` in the URL override them
 * (`hostile` = rogue share in percent; the other types keep their ratios).
 */
function initialParams() {
  const q = new URLSearchParams(window.location.search);
  const num = (k: string, d: number) => {
    const v = Number.parseInt(q.get(k) ?? '', 10);
    return Number.isFinite(v) ? v : d;
  };
  return {
    seed: num('seed', 1),
    count: Math.max(50, Math.min(2000, num('count', 200))),
    hostilePct: q.has('hostile') ? Math.max(0, Math.min(100, num('hostile', 5))) : null,
  };
}

function initialMix(hostilePct: number | null): SpawnMix {
  if (hostilePct === null) return { ...DEFAULT_SPAWN_MIX };
  const others = Object.entries(DEFAULT_SPAWN_MIX).filter(([k]) => k !== 'rogue');
  const sum = others.reduce((t, [, v]) => t + (v ?? 0), 0);
  const mix: SpawnMix = { rogue: hostilePct };
  for (const [k, v] of others) mix[k] = Math.round((((v ?? 0) / sum) * (100 - hostilePct)) * 10) / 10;
  return mix;
}

const INITIAL_CHAOS: Required<LiveConfig> = {
  sensorNoiseMult: DEFAULT_CONFIG.sensorNoiseMult,
  packetLoss: DEFAULT_CONFIG.packetLoss,
  malfunctionRate: DEFAULT_CONFIG.malfunctionRate,
};

export default function App() {
  const [params] = useState(initialParams);
  const [client, setClient] = useState<SimClient | null>(null);
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [running, setRunning] = useState(true);
  const [speed, setSpeed] = useState(5);
  const [count, setCount] = useState(params.count);
  const [seed, setSeed] = useState(params.seed);
  const [altScale, setAltScale] = useState(1);
  const [mix, setMix] = useState<SpawnMix>(() => initialMix(params.hostilePct));
  const [chaos, setChaos] = useState(INITIAL_CHAOS);
  const [toggles, setToggles] = useState<LayerToggles>({ trails: true, sensors: true, tracks: true, geofences: true });
  const [fps, setFps] = useState(0);
  const [fault, setFault] = useState<string | null>(null);

  // One worker per mount (StrictMode mounts twice in dev; the cleanup handles it).
  useEffect(() => {
    const c = new SimClient();
    c.send({ type: 'init', seed: params.seed, count: params.count, spawnMix: initialMix(params.hostilePct) });
    c.send({ type: 'speed', value: 5 });
    const off = c.onSnapshot(setSnap);
    const offError = c.onError(setFault);
    setClient(c);
    // Handy for debugging and automated checks; stripped from production builds.
    if (import.meta.env.DEV) (window as unknown as { skylane: SimClient }).skylane = c;
    return () => {
      off();
      offError();
      c.terminate();
    };
  }, [params]);

  const playPause = useCallback(() => {
    setRunning((r) => {
      client?.send({ type: r ? 'pause' : 'play' });
      return !r;
    });
  }, [client]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code === 'Space' && !(e.target instanceof HTMLInputElement)) {
        e.preventDefault();
        playPause();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [playPause]);

  const select = useCallback((slot: number | null) => client?.send({ type: 'select', slot }), [client]);

  if (!client) return null;
  return (
    <div className="app">
      <MapView client={client} toggles={toggles} selected={snap?.selected ?? null} onSelect={select} altScale={altScale} onFps={setFps} />
      <Hud snap={snap} fps={fps} />
      {fault && <div className="fault" role="alert">Simulation worker stopped: {fault}</div>}
      <Controls
        running={running}
        speed={speed}
        count={count}
        seed={seed}
        altScale={altScale}
        mix={mix}
        chaos={chaos}
        toggles={toggles}
        onPlayPause={playPause}
        onStep={() => client.send({ type: 'step' })}
        onSpeed={(v) => {
          setSpeed(v);
          client.send({ type: 'speed', value: v });
        }}
        onCount={(v) => {
          setCount(v);
          client.send({ type: 'count', value: v });
        }}
        onAltScale={setAltScale}
        onMix={(m) => {
          setMix(m);
          client.send({ type: 'reset', seed, count, spawnMix: m });
        }}
        onChaos={(c) => {
          setChaos((prev) => ({ ...prev, ...c }));
          client.send({ type: 'config', config: c });
        }}
        onToggles={setToggles}
        onReset={(s) => {
          setSeed(s);
          client.send({ type: 'reset', seed: s, count, spawnMix: mix });
        }}
      />
      <AnalyticsPanel client={client} />
      {snap?.selected && (
        <InspectorPanel
          info={snap.selected}
          simTime={snap.simTime}
          onClose={() => select(null)}
          onInject={(kind) => client.send({ type: 'injectMalfunction', kind })}
        />
      )}
    </div>
  );
}
