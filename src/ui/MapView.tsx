/**
 * deck.gl scene over a MapLibre basemap.
 *
 * Agent geometry arrives in local ENU metres, so the agent layers use
 * COORDINATE_SYSTEM.METER_OFFSETS anchored at the sim origin; no per-frame
 * lat/lon conversion is needed. An optional `altScale` stretches the vertical
 * axis via the layers' model matrix (1 = true altitude).
 */
import { COORDINATE_SYSTEM, type PickingInfo } from '@deck.gl/core';
import { Matrix4 } from '@math.gl/core';
import { LineLayer, PathLayer, PolygonLayer, ScatterplotLayer, TextLayer } from '@deck.gl/layers';
import DeckGL from '@deck.gl/react';
import * as maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
// MapLibre spawns its own tile worker from a sibling file. Vite's dependency
// pre-bundling breaks that relative URL, so hand it an explicit asset URL.
import maplibreWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { DeckGLRef } from '@deck.gl/react';
import { Map } from 'react-map-gl/maplibre';
import { PROFILES } from '../sim/profiles';
import type { FenceInfo, PowerlineInfo, SelectedInfo, TrackInfo } from '../worker/protocol';
import type { SimClient, WorldInfo } from './simClient';
import { FadingTrailLayer } from './FadingTrailLayer';
import { TRAIL_SECONDS } from './trails';

maplibregl.setWorkerUrl(maplibreWorkerUrl);

const MAP_STYLE = 'https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json';

const INITIAL_VIEW_STATE = {
  longitude: -78.86,
  latitude: 35.9,
  zoom: 10.2,
  pitch: 55,
  bearing: -20,
  maxPitch: 80,
};

export type LayerToggles = { trails: boolean; sensors: boolean; tracks: boolean; geofences: boolean };

/** Closed ring of `n` points around (cx, cy) with semi-axes (rx, ry), at height z. */
function ellipse(cx: number, cy: number, rx: number, ry: number, z: number, n = 48): [number, number, number][] {
  const out: [number, number, number][] = [];
  for (let k = 0; k <= n; k++) {
    const a = (2 * Math.PI * k) / n;
    out.push([cx + rx * Math.cos(a), cy + ry * Math.sin(a), z]);
  }
  return out;
}

function centroid(poly: [number, number][]): [number, number] {
  let x = 0;
  let y = 0;
  for (const [lon, lat] of poly) {
    x += lon;
    y += lat;
  }
  return [x / poly.length, y / poly.length];
}

const UNKNOWN_COLOR: [number, number, number] = [203, 213, 225];
const trackColor = (t: TrackInfo): [number, number, number] =>
  t.profileId === null ? UNKNOWN_COLOR : (PROFILES[t.profileId].visual.color as [number, number, number]);

type Props = {
  client: SimClient;
  toggles: LayerToggles;
  selected: SelectedInfo | null;
  onSelect: (slot: number | null) => void;
  altScale: number;
  /** Receives the measured render frame rate (~2 Hz). */
  onFps?: (fps: number) => void;
};

export function MapView({ client, toggles, selected, onSelect, altScale, onFps }: Props) {
  const [world, setWorld] = useState<WorldInfo | null>(client.world);
  const [, setFrameNo] = useState(0);
  const fpsRef = useRef({ frames: 0, since: performance.now() });
  const deckRef = useRef<DeckGLRef>(null);

  // Dev-only handle for debugging / automated UI checks.
  useEffect(() => {
    if (import.meta.env.DEV) (window as unknown as { skylaneDeck: unknown }).skylaneDeck = deckRef;
  }, []);

  useEffect(() => client.onWorld(setWorld), [client]);

  // Drive rendering at display refresh rate.
  useEffect(() => {
    let raf = 0;
    const loop = () => {
      setFrameNo((f) => f + 1);
      const fr = fpsRef.current;
      fr.frames++;
      const now = performance.now();
      if (now - fr.since > 500) {
        onFps?.((fr.frames * 1000) / (now - fr.since));
        fr.frames = 0;
        fr.since = now;
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [onFps]);

  const origin = world?.origin;
  const modelMatrix = useMemo(
    () => new Matrix4().scale([1, 1, altScale]),
    [altScale],
  );

  const frame = client.frame(performance.now());
  const layers = [];

  if (world && toggles.geofences) {
    layers.push(
      new PolygonLayer<FenceInfo>({
        id: 'geofences',
        data: world.fences,
        getPolygon: (f) => f.polygon,
        getFillColor: [239, 68, 68, 28],
        getLineColor: [248, 113, 113, 200],
        lineWidthUnits: 'pixels',
        getLineWidth: 1.5,
        stroked: true,
        filled: true,
      }),
      new TextLayer<FenceInfo>({
        id: 'geofence-labels',
        data: world.fences,
        getPosition: (f) => centroid(f.polygon),
        getText: (f) => `NO-FLY · ${f.name}`,
        getSize: 11,
        getColor: [254, 202, 202, 230],
        fontFamily: 'Inter, system-ui, sans-serif',
        fontWeight: 600,
        outlineWidth: 2,
        outlineColor: [11, 16, 32, 255],
        fontSettings: { sdf: true },
        characterSet: 'auto',
      }),
    );
  }

  if (world) {
    layers.push(
      new PathLayer<PowerlineInfo>({
        id: 'powerlines',
        data: world.powerlines,
        getPath: (p) => p.path,
        getColor: [167, 139, 250, 150],
        getWidth: 2,
        widthUnits: 'pixels',
      }),
      new TextLayer<PowerlineInfo>({
        id: 'powerline-labels',
        data: world.powerlines,
        getPosition: (p) => p.path[0],
        getText: (p) => `POWERLINE · ${p.name}`,
        getSize: 10,
        getColor: [221, 214, 254, 210],
        getPixelOffset: [0, -12],
        fontFamily: 'Inter, system-ui, sans-serif',
        outlineWidth: 2,
        outlineColor: [11, 16, 32, 255],
        fontSettings: { sdf: true },
        characterSet: 'auto',
      }),
      new ScatterplotLayer({
        id: 'helipads',
        data: world.helipads,
        getPosition: (d) => [d.lon, d.lat, 0],
        getRadius: 90,
        radiusMinPixels: 7,
        getFillColor: [250, 204, 21, 40],
        getLineColor: [250, 204, 21, 220],
        stroked: true,
        lineWidthMinPixels: 1.5,
      }),
      new TextLayer({
        id: 'helipad-labels',
        data: world.helipads,
        getPosition: (d) => [d.lon, d.lat, 0],
        getText: (d) => `H  ${d.name}`,
        getSize: 11,
        getColor: [253, 230, 138, 230],
        getPixelOffset: [0, 16],
        fontFamily: 'Inter, system-ui, sans-serif',
        outlineWidth: 2,
        outlineColor: [11, 16, 32, 255],
        fontSettings: { sdf: true },
        characterSet: 'auto',
      }),
      new ScatterplotLayer({
        id: 'depots',
        data: world.depots,
        getPosition: (d) => [d.lon, d.lat, 0],
        getRadius: 120,
        radiusMinPixels: 6,
        getFillColor: [255, 255, 255, 40],
        getLineColor: [255, 255, 255, 200],
        stroked: true,
        lineWidthMinPixels: 1.5,
      }),
      new TextLayer({
        id: 'depot-labels',
        data: world.depots,
        getPosition: (d) => [d.lon, d.lat, 0],
        getText: (d) => d.name,
        getSize: 12,
        getColor: [226, 232, 240, 220],
        getPixelOffset: [0, -18],
        fontFamily: 'Inter, system-ui, sans-serif',
        outlineWidth: 2,
        outlineColor: [11, 16, 32, 255],
        fontSettings: { sdf: true },
        characterSet: 'auto',
      }),
    );
  }

  if (origin && frame) {
    const coordProps = {
      coordinateSystem: COORDINATE_SYSTEM.METER_OFFSETS,
      coordinateOrigin: [origin.lon, origin.lat, 0] as [number, number, number],
      modelMatrix,
    };

    if (client.trailData && toggles.trails) {
      layers.push(
        new FadingTrailLayer({
          id: 'trails',
          ...coordProps,
          data: client.trailData,
          _pathType: 'open',
          currentTime: frame.simTime,
          trailLength: TRAIL_SECONDS,
          widthUnits: 'pixels',
          getWidth: 2,
          opacity: 0.7,
          capRounded: true,
          jointRounded: true,
        }),
      );
    }

    layers.push(
      new ScatterplotLayer({
        id: 'drones',
        ...coordProps,
        data: {
          length: frame.slotCount,
          attributes: {
            getPosition: { value: frame.pos, size: 3 },
            getFillColor: { value: frame.colors, size: 4, normalized: true },
            getRadius: { value: frame.radii, size: 1 },
          },
        },
        radiusUnits: 'pixels',
        billboard: true,
        antialiasing: true,
        pickable: true,
        autoHighlight: true,
        highlightColor: [255, 255, 255, 255],
      }),
    );

    const sel = selected && selected.slot < frame.slotCount ? selected : null;
    if (sel) {
      const k = sel.slot * 3;
      const p: [number, number, number] = [frame.pos[k], frame.pos[k + 1], frame.pos[k + 2]];

      if (toggles.sensors) {
        const rings: { path: [number, number, number][]; color: [number, number, number, number] }[] = [];
        if (sel.radarRange > 0)
          rings.push({ path: ellipse(p[0], p[1], sel.radarRange, sel.radarRange, p[2]), color: [56, 189, 248, 200] });
        if (sel.hasBeacon)
          rings.push({ path: ellipse(p[0], p[1], sel.beaconRange, sel.beaconRange, p[2]), color: [167, 139, 250, 120] });
        layers.push(
          new PathLayer({
            id: 'sensor-rings',
            ...coordProps,
            data: rings,
            getPath: (d) => d.path,
            getColor: (d) => d.color,
            widthUnits: 'pixels',
            getWidth: 1.5,
          }),
        );
      }

      if (toggles.tracks && sel.tracks.length > 0) {
        const tracks = sel.tracks;
        layers.push(
          new LineLayer<TrackInfo>({
            id: 'track-error',
            ...coordProps,
            data: tracks.filter((t) => t.truth),
            getSourcePosition: (t) => t.belief,
            getTargetPosition: (t) => t.truth!,
            getColor: [251, 146, 60, 230],
            getWidth: 1.5,
          }),
          new PathLayer<TrackInfo>({
            id: 'track-ellipses',
            ...coordProps,
            data: tracks,
            getPath: (t) => ellipse(t.belief[0], t.belief[1], 2 * t.sigma[0], 2 * t.sigma[1], t.belief[2], 32),
            getColor: (t) => [...trackColor(t), 170] as [number, number, number, number],
            widthUnits: 'pixels',
            getWidth: 1,
          }),
          new ScatterplotLayer<TrackInfo>({
            id: 'track-ghosts',
            ...coordProps,
            data: tracks,
            getPosition: (t) => t.belief,
            radiusUnits: 'pixels',
            getRadius: 6,
            billboard: true,
            filled: false,
            stroked: true,
            getLineColor: (t) => [...trackColor(t), 255] as [number, number, number, number],
            lineWidthUnits: 'pixels',
            getLineWidth: (t) => (t.kind === 'radar' ? 2 : 1),
          }),
        );
      }

      layers.push(
        new LineLayer({
          id: 'selected-lines',
          ...coordProps,
          data: [
            { from: [p[0], p[1], 0], to: p, color: [255, 255, 255, 140] },
            { from: p, to: sel.target, color: [56, 189, 248, 160] },
          ],
          getSourcePosition: (d) => d.from,
          getTargetPosition: (d) => d.to,
          getColor: (d) => d.color,
          getWidth: 1.5,
        }),
        new ScatterplotLayer({
          id: 'selected-ring',
          ...coordProps,
          data: [p],
          getPosition: (d) => d,
          radiusUnits: 'pixels',
          getRadius: 10,
          billboard: true,
          filled: false,
          stroked: true,
          getLineColor: [255, 255, 255, 255],
          lineWidthUnits: 'pixels',
          getLineWidth: 2,
        }),
        new ScatterplotLayer({
          id: 'selected-target',
          ...coordProps,
          data: [sel.target],
          getPosition: (d) => d,
          radiusUnits: 'pixels',
          getRadius: 5,
          billboard: true,
          filled: false,
          stroked: true,
          getLineColor: [56, 189, 248, 255],
          lineWidthUnits: 'pixels',
          getLineWidth: 2,
        }),
      );
    }
  }

  const onClick = (info: PickingInfo) => {
    if (info.layer?.id === 'drones' && info.index >= 0) onSelect(info.index);
    else onSelect(null);
  };

  return (
    <DeckGL
      ref={deckRef}
      initialViewState={INITIAL_VIEW_STATE}
      controller
      layers={layers}
      onClick={onClick}
      pickingRadius={6}
      getCursor={({ isHovering, isDragging }) => (isDragging ? 'grabbing' : isHovering ? 'pointer' : 'grab')}
    >
      <Map mapLib={maplibregl} mapStyle={MAP_STYLE} maxPitch={80} />
    </DeckGL>
  );
}
