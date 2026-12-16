/**
 * Experiment worker: runs headless simulations for every combination of an
 * ExperimentSpec, one after another, as fast as possible. Separate from the
 * live sim worker so the map keeps running while an experiment is going.
 *
 * Each run is stepped in chunks; between chunks the worker yields to its
 * event loop so progress messages go out and a cancel can arrive.
 */
import { expandRuns, Run } from '../sim/experiment';
import type { ExpFromWorker, ExpToWorker } from './protocol';

/** Ticks per chunk between yields. */
const CHUNK = 1500;

let current = 0; // id of the experiment in progress (0 = none / cancelled)

const post = (m: ExpFromWorker) => (self as unknown as Worker).postMessage(m);
const yieldNow = () => new Promise<void>((r) => setTimeout(r, 0));

async function runAll(id: number, msg: Extract<ExpToWorker, { type: 'start' }>): Promise<void> {
  const runs = expandRuns(msg.spec);
  const t0 = performance.now();
  for (let k = 0; k < runs.length; k++) {
    const run = new Run(msg.spec, runs[k]);
    for (;;) {
      const done = run.step(CHUNK);
      post({ type: 'progress', id, run: k, runs: runs.length, frac: run.ticksDone / run.totalTicks, elapsedMs: performance.now() - t0 });
      await yieldNow();
      if (current !== id) return;
      if (done) break;
    }
    post({ type: 'result', id, result: run.result() });
  }
  post({ type: 'done', id, elapsedMs: performance.now() - t0 });
  current = 0;
}

self.onmessage = (ev: MessageEvent<ExpToWorker>) => {
  const m = ev.data;
  if (m.type === 'start') {
    current = m.id;
    void runAll(m.id, m);
  } else if (m.type === 'cancel') {
    current = 0;
  }
};
