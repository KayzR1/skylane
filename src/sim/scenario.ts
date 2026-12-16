/**
 * Static scenario data for the Research Triangle, NC.
 */
import type { LocalFrame } from './geo';
import type { Depot } from './world';

/** Depot sites (approximate, chosen for spread across the Triangle). */
export const DEPOT_SITES: readonly { name: string; lat: number; lon: number }[] = [
  { name: 'Durham — Downtown', lat: 35.9956, lon: -78.9022 },
  { name: 'RTP — Research Triangle Park', lat: 35.8992, lon: -78.8636 },
  { name: 'Chapel Hill', lat: 35.9132, lon: -79.0558 },
  { name: 'Raleigh — North Hills', lat: 35.8379, lon: -78.6413 },
];

export function buildDepots(frame: LocalFrame): Depot[] {
  return DEPOT_SITES.map((d) => {
    const { e, n } = frame.toEnu({ lat: d.lat, lon: d.lon, alt: 0 });
    return { ...d, x: e, y: n, nextLaunch: 0 };
  });
}
