/**
 * Rolling per-agent trail history, kept on the UI thread.
 *
 * Each agent has a fixed-size ring buffer of (position, sim-time) samples.
 * On every snapshot we append a sample (at most one per SAMPLE_DT of sim time)
 * and rebuild a flat, binary path buffer for the FadingTrailLayer, which fades
 * the tail using the per-vertex timestamps — no per-frame CPU work needed.
 */
import { PROFILES } from '../sim/profiles';
import type { Snapshot } from '../worker/protocol';

/** Points kept per agent. */
const N = 48;
/** Minimum sim seconds between samples. */
export const SAMPLE_DT = 2.5;
/** Visible trail length in sim seconds (FadingTrailLayer `trailLength`). */
export const TRAIL_SECONDS = 120;
/** Don't record a new point unless the agent moved at least this far (m). */
const MIN_MOVE = 0.5;
/** A jump larger than this between snapshots is a teleport, not flight (m). */
const TELEPORT = 2000;

export type TrailData = {
  length: number;
  startIndices: Uint32Array;
  attributes: {
    getPath: { value: Float32Array; size: 3 };
    getTimestamps: { value: Float32Array; size: 1 };
    getColor: { value: Uint8Array; size: 4; normalized: true };
  };
};

export class Trails {
  private readonly cap: number;
  private readonly pts: Float32Array;
  private readonly ts: Float32Array;
  private readonly head: Uint16Array; // index of the next write
  private readonly len: Uint16Array;
  private readonly uid: Uint32Array;
  private lastSample = -Infinity;
  private prevSlots = 0;

  constructor(capacity: number) {
    this.cap = capacity;
    this.pts = new Float32Array(capacity * N * 3);
    this.ts = new Float32Array(capacity * N);
    this.head = new Uint16Array(capacity);
    this.len = new Uint16Array(capacity);
    this.uid = new Uint32Array(capacity);
  }

  clear(): void {
    this.len.fill(0);
    this.head.fill(0);
    this.uid.fill(0);
    this.lastSample = -Infinity;
    this.prevSlots = 0;
  }

  ingest(snap: Snapshot): void {
    const n = Math.min(snap.slotCount, this.cap);
    for (let i = n; i < this.prevSlots; i++) this.len[i] = 0;
    this.prevSlots = n;
    const sampleDue = snap.simTime - this.lastSample >= SAMPLE_DT;
    if (sampleDue) this.lastSample = snap.simTime;

    for (let i = 0; i < n; i++) {
      if (!snap.alive[i]) {
        this.len[i] = 0;
        continue;
      }
      if (snap.uid[i] !== this.uid[i]) {
        this.uid[i] = snap.uid[i];
        this.len[i] = 0;
      }
      const x = snap.pos[3 * i];
      const y = snap.pos[3 * i + 1];
      const z = snap.pos[3 * i + 2];
      if (this.len[i] > 0) {
        const last = this.lastIndex(i);
        const d = Math.hypot(x - this.pts[3 * last], y - this.pts[3 * last + 1], z - this.pts[3 * last + 2]);
        if (d > TELEPORT) this.len[i] = 0;
        else if (!sampleDue || d < MIN_MOVE) continue;
      }
      this.push(i, x, y, z, snap.simTime);
    }
  }

  /**
   * Flatten all trails into a FadingTrailLayer binary data object. Each path is the
   * agent's history followed by its latest snapshot position, so the trail
   * always reaches the drone.
   */
  build(snap: Snapshot): TrailData {
    const n = Math.min(snap.slotCount, this.cap);
    let paths = 0;
    let verts = 0;
    for (let i = 0; i < n; i++) {
      if (this.len[i] > 0) {
        paths++;
        verts += this.len[i] + 1;
      }
    }
    const startIndices = new Uint32Array(paths + 1);
    const pos = new Float32Array(verts * 3);
    const time = new Float32Array(verts);
    const color = new Uint8Array(verts * 4);
    let p = 0;
    let v = 0;
    for (let i = 0; i < n; i++) {
      const len = this.len[i];
      if (len === 0) continue;
      startIndices[p++] = v;
      const [r, g, b] = PROFILES[snap.profileId[i]].visual.color;
      const base = i * N;
      const first = (this.head[i] - len + N) % N;
      for (let k = 0; k <= len; k++) {
        if (k < len) {
          const j = base + ((first + k) % N);
          pos[3 * v] = this.pts[3 * j];
          pos[3 * v + 1] = this.pts[3 * j + 1];
          pos[3 * v + 2] = this.pts[3 * j + 2];
          time[v] = this.ts[j];
        } else {
          pos[3 * v] = snap.pos[3 * i];
          pos[3 * v + 1] = snap.pos[3 * i + 1];
          pos[3 * v + 2] = snap.pos[3 * i + 2];
          time[v] = snap.simTime;
        }
        color[4 * v] = r;
        color[4 * v + 1] = g;
        color[4 * v + 2] = b;
        color[4 * v + 3] = 255;
        v++;
      }
    }
    startIndices[paths] = v;
    return {
      length: paths,
      startIndices,
      attributes: {
        getPath: { value: pos, size: 3 },
        getTimestamps: { value: time, size: 1 },
        getColor: { value: color, size: 4, normalized: true },
      },
    };
  }

  private lastIndex(i: number): number {
    return i * N + ((this.head[i] - 1 + N) % N);
  }

  private push(i: number, x: number, y: number, z: number, t: number): void {
    const j = i * N + this.head[i];
    this.pts[3 * j] = x;
    this.pts[3 * j + 1] = y;
    this.pts[3 * j + 2] = z;
    this.ts[j] = t;
    this.head[i] = (this.head[i] + 1) % N;
    if (this.len[i] < N) this.len[i]++;
  }
}
