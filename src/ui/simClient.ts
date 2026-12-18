/**
 * UI-side handle on the simulation worker.
 *
 * Keeps the two most recent snapshots and linearly interpolates agent
 * positions between them using wall-clock time, so rendering is smooth at
 * display refresh rate even though the sim ticks at 10 Hz. Rendering is
 * therefore one snapshot interval behind the sim — imperceptible in practice.
 */
import { MAX_AGENTS } from '../sim/engine';
import { PROFILES } from '../sim/profiles';
import type { MetricsFrame } from '../sim/metrics';
import type { DepotInfo, FenceInfo, FromWorker, HelipadInfo, Snapshot, ToWorker } from '../worker/protocol';
import { type TrailData, Trails } from './trails';

/** Point sizes in pixels. */
const DRONE_RADIUS = 3.5;
const HOSTILE_RADIUS = 5.5;

export type WorldInfo = {
  origin: { lat: number; lon: number };
  depots: DepotInfo[];
  fences: FenceInfo[];
  helipads: HelipadInfo[];
};

/** Metrics frames kept UI-side for sparklines (10 sim-minutes at 1 Hz). */
export const METRICS_WINDOW = 600;

export type RenderFrame = {
  /** Interpolated sim time, s. */
  simTime: number;
  /** slotCount*3 interpolated ENU positions. */
  pos: Float32Array;
  /** slotCount*4 RGBA (alpha 0 for empty slots). */
  colors: Uint8Array;
  /** slotCount point radii in pixels (hostile agents are drawn larger). */
  radii: Float32Array;
  slotCount: number;
};

export class SimClient {
  private readonly worker: Worker;
  world: WorldInfo | null = null;
  latest: Snapshot | null = null;
  trailData: TrailData | null = null;

  private epoch = -1;
  private prev: Snapshot | null = null;
  private arrival = 0;
  private interval = 100; // ms, EMA of time between sim-advancing snapshots
  private colors = new Uint8Array(0);
  private radii = new Float32Array(0);
  private interp = new Float32Array(0);
  private readonly trails = new Trails(MAX_AGENTS);
  private readonly snapListeners = new Set<(s: Snapshot) => void>();
  private readonly worldListeners = new Set<(w: WorldInfo) => void>();
  private readonly metricsListeners = new Set<(frames: readonly MetricsFrame[]) => void>();
  private readonly errorListeners = new Set<(message: string) => void>();
  private csvResolve: ((csv: string) => void) | null = null;
  /** The most recent METRICS_WINDOW metrics frames, oldest first. */
  metrics: MetricsFrame[] = [];

  constructor() {
    this.worker = new Worker(new URL('../worker/simWorker.ts', import.meta.url), { type: 'module' });
    this.worker.onmessage = (ev: MessageEvent<FromWorker>) => this.receive(ev.data);
    this.worker.onerror = (ev) => this.errorListeners.forEach((fn) => fn(ev.message || 'unknown error'));
  }

  send(msg: ToWorker): void {
    this.worker.postMessage(msg);
  }

  terminate(): void {
    this.worker.terminate();
  }

  onSnapshot(fn: (s: Snapshot) => void): () => void {
    this.snapListeners.add(fn);
    return () => this.snapListeners.delete(fn);
  }

  onWorld(fn: (w: WorldInfo) => void): () => void {
    this.worldListeners.add(fn);
    if (this.world) fn(this.world);
    return () => this.worldListeners.delete(fn);
  }

  /** The worker threw; the simulation has stopped advancing. */
  onError(fn: (message: string) => void): () => void {
    this.errorListeners.add(fn);
    return () => this.errorListeners.delete(fn);
  }

  onMetrics(fn: (frames: readonly MetricsFrame[]) => void): () => void {
    this.metricsListeners.add(fn);
    fn(this.metrics);
    return () => this.metricsListeners.delete(fn);
  }

  /** Ask the worker for the full metrics history as CSV. */
  exportCsv(): Promise<string> {
    return new Promise((resolve) => {
      this.csvResolve = resolve;
      this.send({ type: 'exportCsv' });
    });
  }

  private receive(msg: FromWorker): void {
    if (msg.type === 'world') {
      this.epoch = msg.epoch;
      this.world = { origin: msg.origin, depots: msg.depots, fences: msg.fences, helipads: msg.helipads };
      this.prev = null;
      this.latest = null;
      this.trails.clear();
      this.metrics = [];
      this.metricsListeners.forEach((fn) => fn(this.metrics));
      this.worldListeners.forEach((fn) => fn(this.world!));
      return;
    }
    if (msg.epoch !== this.epoch) return; // stale message from before a reset
    if (msg.type === 'metrics') {
      // New array each time so React sees a change.
      const next = this.metrics.length >= METRICS_WINDOW ? this.metrics.slice(1) : this.metrics.slice();
      next.push(msg.frame);
      this.metrics = next;
      this.metricsListeners.forEach((fn) => fn(this.metrics));
      return;
    }
    if (msg.type === 'csv') {
      this.csvResolve?.(msg.csv);
      this.csvResolve = null;
      return;
    }
    const now = performance.now();
    const cur = this.latest;
    if (cur && msg.simTime === cur.simTime) {
      // Not a sim advance (e.g. selection changed while paused): just refresh.
      if (this.prev === cur) this.prev = msg;
    } else {
      if (cur) {
        const gap = now - this.arrival;
        this.interval = Math.min(1000, Math.max(16, this.interval * 0.8 + gap * 0.2));
      }
      this.prev = cur;
      this.arrival = now;
    }
    this.latest = msg;
    this.updateColors(msg);
    this.trails.ingest(msg);
    this.trailData = this.trails.build(msg);
    this.snapListeners.forEach((fn) => fn(msg));
  }

  private updateColors(s: Snapshot): void {
    const n = s.slotCount;
    if (this.colors.length !== n * 4) {
      this.colors = new Uint8Array(n * 4);
      this.radii = new Float32Array(n);
    }
    for (let i = 0; i < n; i++) {
      const [r, g, b] = PROFILES[s.profileId[i]].visual.color;
      this.colors[4 * i] = r;
      this.colors[4 * i + 1] = g;
      this.colors[4 * i + 2] = b;
      this.colors[4 * i + 3] = s.alive[i] ? 255 : 0;
      this.radii[i] = PROFILES[s.profileId[i]].hostile ? HOSTILE_RADIUS : DRONE_RADIUS;
    }
  }

  /** Interpolated state for the current animation frame. */
  frame(now: number): RenderFrame | null {
    const cur = this.latest;
    if (!cur) return null;
    const n = cur.slotCount;
    // deck.gl diffs data by reference, so hand it a fresh array each frame.
    this.interp = new Float32Array(n * 3);
    const prev = this.prev;
    const alpha = prev && cur.running ? Math.min(1, (now - this.arrival) / this.interval) : 1;
    if (!prev || alpha >= 1) {
      this.interp.set(cur.pos);
      return { simTime: cur.simTime, pos: this.interp, colors: this.colors, radii: this.radii, slotCount: n };
    }
    const a = cur.pos;
    const b = prev.pos;
    for (let i = 0; i < n; i++) {
      const k = 3 * i;
      if (i < prev.slotCount && prev.uid[i] === cur.uid[i]) {
        this.interp[k] = b[k] + (a[k] - b[k]) * alpha;
        this.interp[k + 1] = b[k + 1] + (a[k + 1] - b[k + 1]) * alpha;
        this.interp[k + 2] = b[k + 2] + (a[k + 2] - b[k + 2]) * alpha;
      } else {
        this.interp[k] = a[k];
        this.interp[k + 1] = a[k + 1];
        this.interp[k + 2] = a[k + 2];
      }
    }
    return {
      simTime: prev.simTime + (cur.simTime - prev.simTime) * alpha,
      pos: this.interp,
      colors: this.colors,
      radii: this.radii,
      slotCount: n,
    };
  }
}
