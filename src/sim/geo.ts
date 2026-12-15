/**
 * Geodesy helpers: WGS-84 geodetic (lat/lon/alt) <-> local East-North-Up (ENU) metres.
 *
 * The simulation runs entirely in a flat local ENU frame anchored at a fixed
 * origin (downtown Durham, NC). Using a proper ECEF round trip (rather than an
 * equirectangular approximation) keeps conversions accurate to well under a
 * centimetre across the whole ~50 km operating area, so later milestones
 * (GPS drift, sensor noise) can be layered on without the frame itself adding
 * error.
 */

export type LatLonAlt = { lat: number; lon: number; alt: number };
export type Enu = { e: number; n: number; u: number };

// WGS-84 ellipsoid constants.
const A = 6378137.0; // semi-major axis (m)
const F = 1 / 298.257223563; // flattening
const E2 = F * (2 - F); // first eccentricity squared
const B = A * (1 - F); // semi-minor axis
const EP2 = (A * A - B * B) / (B * B); // second eccentricity squared

const DEG = Math.PI / 180;

/** Downtown Durham, NC — the origin of the simulation's local frame. */
export const DURHAM_ORIGIN: LatLonAlt = { lat: 35.994, lon: -78.8986, alt: 0 };

type Ecef = [number, number, number];

export function geodeticToEcef({ lat, lon, alt }: LatLonAlt): Ecef {
  const phi = lat * DEG;
  const lam = lon * DEG;
  const sinPhi = Math.sin(phi);
  const cosPhi = Math.cos(phi);
  const N = A / Math.sqrt(1 - E2 * sinPhi * sinPhi);
  return [
    (N + alt) * cosPhi * Math.cos(lam),
    (N + alt) * cosPhi * Math.sin(lam),
    (N * (1 - E2) + alt) * sinPhi,
  ];
}

/** ECEF -> geodetic using Bowring's method with a couple of refinement passes. */
export function ecefToGeodetic([x, y, z]: Ecef): LatLonAlt {
  const p = Math.hypot(x, y);
  const lon = Math.atan2(y, x);
  // Bowring initial guess, then iterate (converges to < 1e-12 rad in 2-3 passes).
  const theta = Math.atan2(z * A, p * B);
  let phi = Math.atan2(
    z + EP2 * B * Math.sin(theta) ** 3,
    p - E2 * A * Math.cos(theta) ** 3,
  );
  let alt = 0;
  for (let k = 0; k < 3; k++) {
    const sinPhi = Math.sin(phi);
    const N = A / Math.sqrt(1 - E2 * sinPhi * sinPhi);
    alt = p / Math.cos(phi) - N;
    phi = Math.atan2(z, p * (1 - (E2 * N) / (N + alt)));
  }
  const sinPhi = Math.sin(phi);
  const N = A / Math.sqrt(1 - E2 * sinPhi * sinPhi);
  alt = p / Math.cos(phi) - N;
  return { lat: phi / DEG, lon: lon / DEG, alt };
}

/**
 * A local tangent-plane frame. Precomputes the origin's ECEF position and the
 * ECEF->ENU rotation so per-point conversions are just a few multiply-adds.
 */
export class LocalFrame {
  readonly origin: LatLonAlt;
  private readonly o: Ecef;
  private readonly sinLat: number;
  private readonly cosLat: number;
  private readonly sinLon: number;
  private readonly cosLon: number;

  constructor(origin: LatLonAlt = DURHAM_ORIGIN) {
    this.origin = origin;
    this.o = geodeticToEcef(origin);
    this.sinLat = Math.sin(origin.lat * DEG);
    this.cosLat = Math.cos(origin.lat * DEG);
    this.sinLon = Math.sin(origin.lon * DEG);
    this.cosLon = Math.cos(origin.lon * DEG);
  }

  toEnu(p: LatLonAlt): Enu {
    const [x, y, z] = geodeticToEcef(p);
    const dx = x - this.o[0];
    const dy = y - this.o[1];
    const dz = z - this.o[2];
    const { sinLat, cosLat, sinLon, cosLon } = this;
    return {
      e: -sinLon * dx + cosLon * dy,
      n: -sinLat * cosLon * dx - sinLat * sinLon * dy + cosLat * dz,
      u: cosLat * cosLon * dx + cosLat * sinLon * dy + sinLat * dz,
    };
  }

  toGeodetic({ e, n, u }: Enu): LatLonAlt {
    const { sinLat, cosLat, sinLon, cosLon } = this;
    // Transpose of the ECEF->ENU rotation.
    const dx = -sinLon * e - sinLat * cosLon * n + cosLat * cosLon * u;
    const dy = cosLon * e - sinLat * sinLon * n + cosLat * sinLon * u;
    const dz = cosLat * n + sinLat * u;
    return ecefToGeodetic([this.o[0] + dx, this.o[1] + dy, this.o[2] + dz]);
  }
}

/** Great-circle-free helper: planar distance in the ENU frame (fine at city scale). */
export function dist2d(ax: number, ay: number, bx: number, by: number): number {
  return Math.hypot(bx - ax, by - ay);
}

/** Wrap an angle to (-PI, PI]. */
export function wrapPi(a: number): number {
  a = (a + Math.PI) % (2 * Math.PI);
  if (a < 0) a += 2 * Math.PI;
  return a - Math.PI;
}
