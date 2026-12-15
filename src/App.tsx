/**
 * Top-level layout: map, HUD, controls and inspector. Owns the SimClient
 * (and therefore the worker) for the lifetime of the page.
 */
import { useCallback, useEffect, useState } from 'react';
import { Controls } from './ui/Controls';
import { Hud } from './ui/Hud';
import { InspectorPanel } from './ui/InspectorPanel';
import { MapView } from './ui/MapView';
import { SimClient } from './ui/simClient';
import { DEFAULT_HOSTILE_FRACTION, makeSpawnMix } from './sim/profiles';
import type { Snapshot } from './worker/protocol';

/** Initial settings; `?seed=…&count=…&hostile=…` (percent) in the URL override them. */
function initialParams() {
  const q = new URLSearchParams(window.location.search);
  const num = (k: string, d: number) => {
    const v = Number.parseInt(q.get(k) ?? '', 10);
    return Number.isFinite(v) ? v : d;
  };
  return {
    seed: num('seed', 1),
    count: Math.max(50, Math.min(2000, num('count', 200))),
    hostilePct: Math.max(0, Math.min(30, num('hostile', Math.round(DEFAULT_HOSTILE_FRACTION * 100)))),
  };
}

export default function App() {
  const [params] = useState(initialParams);
  const [client, setClient] = useState<SimClient | null>(null);
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [running, setRunning] = useState(true);
  const [speed, setSpeed] = useState(5);
  const [count, setCount] = useState(params.count);
  const [seed, setSeed] = useState(params.seed);
  const [altScale, setAltScale] = useState(1);
  const [hostilePct, setHostilePct] = useState(params.hostilePct);
  const [fps, setFps] = useState(0);

  // One worker per mount (StrictMode mounts twice in dev; the cleanup handles it).
  useEffect(() => {
    const c = new SimClient();
    c.send({ type: 'init', seed: params.seed, count: params.count, spawnMix: makeSpawnMix(params.hostilePct / 100) });
    c.send({ type: 'speed', value: 5 });
    const off = c.onSnapshot(setSnap);
    setClient(c);
    // Handy for debugging and automated checks; stripped from production builds.
    if (import.meta.env.DEV) (window as unknown as { skylane: SimClient }).skylane = c;
    return () => {
      off();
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
      <MapView client={client} selected={snap?.selected ?? null} onSelect={select} altScale={altScale} onFps={setFps} />
      <Hud snap={snap} fps={fps} />
      <Controls
        running={running}
        speed={speed}
        count={count}
        seed={seed}
        altScale={altScale}
        hostilePct={hostilePct}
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
        onHostilePct={(v) => {
          setHostilePct(v);
          client.send({ type: 'reset', seed, count, spawnMix: makeSpawnMix(v / 100) });
        }}
        onReset={(s) => {
          setSeed(s);
          client.send({ type: 'reset', seed: s, count, spawnMix: makeSpawnMix(hostilePct / 100) });
        }}
      />
      {snap?.selected && <InspectorPanel info={snap.selected} onClose={() => select(null)} />}
    </div>
  );
}
