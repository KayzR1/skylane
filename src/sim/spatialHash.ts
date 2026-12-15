/**
 * Uniform-grid spatial hash for neighbour queries in the horizontal plane.
 *
 * Rebuilt from scratch every tick with a counting sort (O(n), no allocation):
 * each item is assigned to a bucket = hash(cellX, cellY) & (tableSize - 1),
 * bucket start offsets are prefix-summed, then item indices are scattered into
 * one flat array. A radius query visits only the buckets overlapping the
 * query's bounding square. Different cells can share a bucket, so queries
 * dedupe buckets with a per-query stamp and filter candidates by true
 * distance.
 *
 * Neighbour finding is therefore ~O(n · k) for k neighbours per agent instead
 * of O(n²).
 */
export class SpatialHash {
  readonly cellSize: number;
  private readonly mask: number;
  private readonly start: Int32Array; // tableSize + 1
  private readonly fill: Int32Array; // tableSize
  private readonly stamp: Uint32Array; // tableSize
  private readonly items: Int32Array; // capacity
  private readonly itemBucket: Int32Array; // capacity
  private stampNo = 0;
  /** Number of items in the grid. */
  size = 0;

  constructor(capacity: number, cellSize = 500, tableSize = 8192) {
    if ((tableSize & (tableSize - 1)) !== 0) throw new Error('tableSize must be a power of two');
    this.cellSize = cellSize;
    this.mask = tableSize - 1;
    this.start = new Int32Array(tableSize + 1);
    this.fill = new Int32Array(tableSize);
    this.stamp = new Uint32Array(tableSize);
    this.items = new Int32Array(capacity);
    this.itemBucket = new Int32Array(capacity);
  }

  private bucket(cx: number, cy: number): number {
    return (Math.imul(cx, 73856093) ^ Math.imul(cy, 19349663)) & this.mask;
  }

  /**
   * Rebuild from positions packed xyz in `pos`. Only indices i < n for which
   * `include(i)` is true are inserted.
   */
  build(pos: Float32Array, n: number, include: (i: number) => boolean): void {
    const c = this.cellSize;
    this.start.fill(0);
    let m = 0;
    for (let i = 0; i < n; i++) {
      if (!include(i)) {
        this.itemBucket[i] = -1;
        continue;
      }
      const b = this.bucket(Math.floor(pos[3 * i] / c), Math.floor(pos[3 * i + 1] / c));
      this.itemBucket[i] = b;
      this.start[b + 1]++;
      m++;
    }
    for (let b = 0; b < this.mask + 1; b++) this.start[b + 1] += this.start[b];
    this.fill.set(this.start.subarray(0, this.mask + 1));
    for (let i = 0; i < n; i++) {
      const b = this.itemBucket[i];
      if (b >= 0) this.items[this.fill[b]++] = i;
    }
    this.size = m;
  }

  /**
   * Write indices of items within horizontal distance `r` of (x, y) into
   * `out`; returns how many were written (capped at out.length).
   */
  queryRadius(pos: Float32Array, x: number, y: number, r: number, out: Int32Array): number {
    const c = this.cellSize;
    const x0 = Math.floor((x - r) / c);
    const x1 = Math.floor((x + r) / c);
    const y0 = Math.floor((y - r) / c);
    const y1 = Math.floor((y + r) / c);
    const r2 = r * r;
    const st = ++this.stampNo;
    let n = 0;
    for (let cx = x0; cx <= x1; cx++) {
      for (let cy = y0; cy <= y1; cy++) {
        const b = this.bucket(cx, cy);
        if (this.stamp[b] === st) continue;
        this.stamp[b] = st;
        for (let k = this.start[b]; k < this.start[b + 1]; k++) {
          const j = this.items[k];
          const dx = pos[3 * j] - x;
          const dy = pos[3 * j + 1] - y;
          if (dx * dx + dy * dy <= r2) {
            if (n >= out.length) return n;
            out[n++] = j;
          }
        }
      }
    }
    return n;
  }
}
