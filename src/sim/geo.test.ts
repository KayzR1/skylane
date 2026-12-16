import { describe, expect, it } from 'vitest';
import { DURHAM_ORIGIN, LocalFrame, ecefToGeodetic, geodeticToEcef, wrapPi } from './geo';
import { Rng } from './rng';

describe('geo', () => {
  const frame = new LocalFrame(DURHAM_ORIGIN);

  it('maps the origin to (0,0,0)', () => {
    const p = frame.toEnu(DURHAM_ORIGIN);
    expect(Math.abs(p.e)).toBeLessThan(1e-6);
    expect(Math.abs(p.n)).toBeLessThan(1e-6);
    expect(Math.abs(p.u)).toBeLessThan(1e-6);
  });

  it('ECEF round-trips geodetic coordinates', () => {
    const p = { lat: 35.7796, lon: -78.6382, alt: 120 };
    const q = ecefToGeodetic(geodeticToEcef(p));
    expect(q.lat).toBeCloseTo(p.lat, 10);
    expect(q.lon).toBeCloseTo(p.lon, 10);
    expect(q.alt).toBeCloseTo(p.alt, 5);
  });

  it('ENU -> geodetic -> ENU round trip is < 1 cm within 50 km', () => {
    const rng = new Rng(42);
    let worst = 0;
    for (let k = 0; k < 2000; k++) {
      const [e, n] = rng.inDisc(50_000);
      const u = rng.range(0, 500);
      const back = frame.toEnu(frame.toGeodetic({ e, n, u }));
      worst = Math.max(worst, Math.hypot(back.e - e, back.n - n, back.u - u));
    }
    expect(worst).toBeLessThan(0.01);
  });

  it('geodetic -> ENU -> geodetic round trip is < 1 cm within 50 km', () => {
    const rng = new Rng(7);
    let worst = 0;
    for (let k = 0; k < 2000; k++) {
      const p = {
        lat: DURHAM_ORIGIN.lat + rng.range(-0.44, 0.44),
        lon: DURHAM_ORIGIN.lon + rng.range(-0.55, 0.55),
        alt: rng.range(0, 400),
      };
      const q = frame.toGeodetic(frame.toEnu(p));
      // Express the error in metres via the ENU frame.
      const a = frame.toEnu(p);
      const b = frame.toEnu(q);
      worst = Math.max(worst, Math.hypot(a.e - b.e, a.n - b.n, a.u - b.u));
    }
    expect(worst).toBeLessThan(0.01);
  });

  it('has the expected orientation (north is +n, east is +e)', () => {
    const north = frame.toEnu({ ...DURHAM_ORIGIN, lat: DURHAM_ORIGIN.lat + 0.01 });
    const east = frame.toEnu({ ...DURHAM_ORIGIN, lon: DURHAM_ORIGIN.lon + 0.01 });
    expect(north.n).toBeGreaterThan(1100); // ~1.11 km per 0.01° latitude
    expect(Math.abs(north.e)).toBeLessThan(0.01);
    expect(east.e).toBeGreaterThan(880); // ~0.9 km per 0.01° longitude at 36°N
    expect(Math.abs(east.n)).toBeLessThan(1);
  });

  it('wrapPi wraps into (-pi, pi]', () => {
    expect(wrapPi(3 * Math.PI)).toBeCloseTo(-Math.PI, 12);
    expect(wrapPi(-Math.PI / 2)).toBeCloseTo(-Math.PI / 2, 12);
    expect(wrapPi(2 * Math.PI + 0.1)).toBeCloseTo(0.1, 12);
  });
});
