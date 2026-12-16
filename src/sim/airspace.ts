/**
 * Static airspace structure for the Research Triangle: drone no-fly geofences
 * hospital helipads (crewed medevac helicopters and medical drones), and
 * powerline corridors that inspection drones survey.
 */
import type { LocalFrame } from './geo';

export type Geofence = {
  name: string;
  /** Polygon vertices in ENU metres, packed x,y. */
  verts: Float64Array;
  /** Same polygon as [lon, lat] for rendering. */
  lonLat: [number, number][];
  /** Centroid (ENU) and max vertex distance from it, for cheap rejection. */
  cx: number;
  cy: number;
  radius: number;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
};

export type Helipad = {
  name: string;
  lat: number;
  lon: number;
  x: number;
  y: number;
  /** Sim time the pad's next drone launch slot opens (mutable, like Depot.nextLaunch). */
  nextLaunch: number;
};

/** A powerline corridor, pre-cut into short scan legs. */
export type Powerline = {
  name: string;
  /** Polyline as [lon, lat] for rendering. */
  lonLat: [number, number][];
  /** Scan legs in ENU metres, packed x0,y0,x1,y1 per leg, in order along the line. */
  legs: Float64Array;
  legCount: number;
};

type FenceSpec = {
  name: string;
  lat: number;
  lon: number;
  /** Semi-axes (m) and orientation (degrees clockwise from north) of an ellipse. */
  a: number;
  b: number;
  bearing: number;
};

/** Approximate no-fly zones (illustrative, not official airspace data). */
export const FENCE_SPECS: readonly FenceSpec[] = [
  { name: 'RDU International Airport', lat: 35.8776, lon: -78.7875, a: 3800, b: 2400, bearing: 30 },
  { name: 'NC State Capitol', lat: 35.7804, lon: -78.6391, a: 1000, b: 900, bearing: 0 },
  { name: 'FCC Butner', lat: 36.1286, lon: -78.7633, a: 1400, b: 1000, bearing: 80 },
];

export const HELIPAD_SITES: readonly { name: string; lat: number; lon: number }[] = [
  { name: 'Duke University Hospital', lat: 36.0071, lon: -78.9372 },
  { name: 'UNC Medical Center', lat: 35.903, lon: -79.0502 },
  { name: 'WakeMed Raleigh', lat: 35.7867, lon: -78.5878 },
  { name: 'UNC Rex Hospital', lat: 35.8176, lon: -78.7015 },
];

/**
 * Illustrative high-voltage corridors (shapes are made up; they only need to
 * be plausible asset geometry for inspection traffic).
 */
export const POWERLINE_SPECS: readonly { name: string; pts: readonly [number, number][] }[] = [
  {
    name: 'Durham–RTP 230 kV',
    pts: [[36.005, -78.905], [35.975, -78.885], [35.945, -78.872], [35.915, -78.86]],
  },
  {
    name: 'Chapel Hill 115 kV',
    pts: [[35.925, -79.075], [35.918, -79.035], [35.935, -78.995], [35.955, -78.965]],
  },
  {
    name: 'Cary–Apex 115 kV',
    pts: [[35.8, -78.765], [35.775, -78.79], [35.752, -78.82], [35.733, -78.855]],
  },
  {
    name: 'North Raleigh 230 kV',
    pts: [[35.845, -78.67], [35.868, -78.635], [35.885, -78.605], [35.905, -78.575]],
  },
];

/** Longest scan leg, m: a survey covers a few legs per sortie. */
export const SCAN_LEG_MAX = 400;

const VERTS = 16;

export function buildGeofences(frame: LocalFrame): Geofence[] {
  return FENCE_SPECS.map((f) => {
    const c = frame.toEnu({ lat: f.lat, lon: f.lon, alt: 0 });
    const th = (f.bearing * Math.PI) / 180;
    const verts = new Float64Array(VERTS * 2);
    const lonLat: [number, number][] = [];
    let radius = 0;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (let k = 0; k < VERTS; k++) {
      const t = (2 * Math.PI * k) / VERTS;
      // Ellipse in its own frame (major axis along the bearing), then rotate.
      const u = f.a * Math.cos(t);
      const v = f.b * Math.sin(t);
      const x = c.e + u * Math.sin(th) + v * Math.cos(th);
      const y = c.n + u * Math.cos(th) - v * Math.sin(th);
      verts[2 * k] = x;
      verts[2 * k + 1] = y;
      radius = Math.max(radius, Math.hypot(x - c.e, y - c.n));
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
      const g = frame.toGeodetic({ e: x, n: y, u: 0 });
      lonLat.push([g.lon, g.lat]);
    }
    return { name: f.name, verts, lonLat, cx: c.e, cy: c.n, radius, minX, minY, maxX, maxY };
  });
}

export function buildHelipads(frame: LocalFrame): Helipad[] {
  return HELIPAD_SITES.map((h) => {
    const { e, n } = frame.toEnu({ lat: h.lat, lon: h.lon, alt: 0 });
    return { ...h, x: e, y: n, nextLaunch: 0 };
  });
}

export function buildPowerlines(frame: LocalFrame): Powerline[] {
  return POWERLINE_SPECS.map((spec) => {
    const enu = spec.pts.map(([lat, lon]) => frame.toEnu({ lat, lon, alt: 0 }));
    const legs: number[] = [];
    for (let k = 0; k + 1 < enu.length; k++) {
      const a = enu[k];
      const b = enu[k + 1];
      const n = Math.max(1, Math.ceil(Math.hypot(b.e - a.e, b.n - a.n) / SCAN_LEG_MAX));
      for (let j = 0; j < n; j++) {
        const t0 = j / n;
        const t1 = (j + 1) / n;
        legs.push(a.e + (b.e - a.e) * t0, a.n + (b.n - a.n) * t0, a.e + (b.e - a.e) * t1, a.n + (b.n - a.n) * t1);
      }
    }
    return {
      name: spec.name,
      lonLat: spec.pts.map(([lat, lon]) => [lon, lat] as [number, number]),
      legs: Float64Array.from(legs),
      legCount: legs.length / 4,
    };
  });
}

/** Even-odd ray-casting point-in-polygon with a bounding-box fast path. */
export function insideFence(f: Geofence, x: number, y: number): boolean {
  if (x < f.minX || x > f.maxX || y < f.minY || y > f.maxY) return false;
  const v = f.verts;
  const n = v.length / 2;
  let inside = false;
  for (let k = 0, j = n - 1; k < n; j = k++) {
    const xk = v[2 * k];
    const yk = v[2 * k + 1];
    const xj = v[2 * j];
    const yj = v[2 * j + 1];
    if (yk > y !== yj > y && x < ((xj - xk) * (y - yk)) / (yj - yk) + xk) inside = !inside;
  }
  return inside;
}

/** Index of the fence containing (x, y), or -1. */
export function fenceAt(fences: readonly Geofence[], x: number, y: number): number {
  for (let k = 0; k < fences.length; k++) if (insideFence(fences[k], x, y)) return k;
  return -1;
}

/** True if (x, y) is within `margin` metres of any fence (conservative, centroid-based). */
export function nearFence(fences: readonly Geofence[], x: number, y: number, margin: number): boolean {
  for (const f of fences) if (Math.hypot(x - f.cx, y - f.cy) < f.radius + margin) return true;
  return false;
}
