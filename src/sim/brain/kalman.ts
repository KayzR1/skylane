/**
 * Constant-velocity Kalman filter, run independently on each ENU axis.
 *
 * Per axis the state is [p, v] with covariance P = [[a, b], [b, c]].
 * With a CV motion model, white-noise acceleration, and position/velocity
 * measurements whose noise is independent per axis, the 6-D filter factors
 * exactly into three 2-D filters, which is cheaper and keeps the covariance
 * per axis (giving axis-aligned uncertainty ellipses for display).
 *
 *   Predict (dt):   p ← p + v·dt
 *                   P ← F P Fᵀ + Q,   F = [[1, dt], [0, 1]]
 *                   Q = σa² · [[dt⁴/4, dt³/2], [dt³/2, dt²]]
 *   Update (z, R):  y = z − Hx,  S = H P Hᵀ + R,  K = P Hᵀ / S
 *                   x ← x + K y,  P ← (I − K H) P
 *   with H = [1, 0] for position fixes and H = [0, 1] for velocity reports.
 *
 * Storage: `x` holds 6 numbers per track (px, py, pz, vx, vy, vz) starting at
 * `ix`; `P` holds 9 per track (a, b, c for x, then y, then z) starting at `ip`.
 */

export function kfInit(
  x: Float64Array,
  P: Float64Array,
  ix: number,
  ip: number,
  px: number,
  py: number,
  pz: number,
  vx: number,
  vy: number,
  vz: number,
  posVar: number,
  velVar: number,
): void {
  x[ix] = px;
  x[ix + 1] = py;
  x[ix + 2] = pz;
  x[ix + 3] = vx;
  x[ix + 4] = vy;
  x[ix + 5] = vz;
  for (let a = 0; a < 3; a++) {
    P[ip + 3 * a] = posVar;
    P[ip + 3 * a + 1] = 0;
    P[ip + 3 * a + 2] = velVar;
  }
}

export function kfPredict(x: Float64Array, P: Float64Array, ix: number, ip: number, dt: number, accelStd: number): void {
  if (dt <= 0) return;
  const q = accelStd * accelStd;
  const dt2 = dt * dt;
  const q11 = (q * dt2 * dt2) / 4;
  const q12 = (q * dt2 * dt) / 2;
  const q22 = q * dt2;
  for (let ax = 0; ax < 3; ax++) {
    x[ix + ax] += x[ix + 3 + ax] * dt;
    const k = ip + 3 * ax;
    const a = P[k];
    const b = P[k + 1];
    const c = P[k + 2];
    P[k] = a + 2 * dt * b + dt2 * c + q11;
    P[k + 1] = b + dt * c + q12;
    P[k + 2] = c + q22;
  }
}

/** Position fix with per-axis measurement variance R. */
export function kfUpdatePos(
  x: Float64Array,
  P: Float64Array,
  ix: number,
  ip: number,
  zx: number,
  zy: number,
  zz: number,
  R: number,
): void {
  const z = [zx, zy, zz];
  for (let ax = 0; ax < 3; ax++) {
    const k = ip + 3 * ax;
    const a = P[k];
    const b = P[k + 1];
    const c = P[k + 2];
    const S = a + R;
    const k0 = a / S;
    const k1 = b / S;
    const y = z[ax] - x[ix + ax];
    x[ix + ax] += k0 * y;
    x[ix + 3 + ax] += k1 * y;
    P[k] = (1 - k0) * a;
    P[k + 1] = (1 - k0) * b;
    P[k + 2] = c - k1 * b;
  }
}

/** Velocity report with per-axis measurement variance R. */
export function kfUpdateVel(
  x: Float64Array,
  P: Float64Array,
  ix: number,
  ip: number,
  zx: number,
  zy: number,
  zz: number,
  R: number,
): void {
  const z = [zx, zy, zz];
  for (let ax = 0; ax < 3; ax++) {
    const k = ip + 3 * ax;
    const a = P[k];
    const b = P[k + 1];
    const c = P[k + 2];
    const S = c + R;
    const k0 = b / S;
    const k1 = c / S;
    const y = z[ax] - x[ix + 3 + ax];
    x[ix + ax] += k0 * y;
    x[ix + 3 + ax] += k1 * y;
    P[k] = a - k0 * b;
    P[k + 1] = b - k0 * c;
    P[k + 2] = (1 - k1) * c;
  }
}

/** Squared Mahalanobis distance of a position fix from the track's prediction. */
export function kfMahalanobis2(
  x: Float64Array,
  P: Float64Array,
  ix: number,
  ip: number,
  zx: number,
  zy: number,
  zz: number,
  R: number,
): number {
  const dx = zx - x[ix];
  const dy = zy - x[ix + 1];
  const dz = zz - x[ix + 2];
  return dx * dx / (P[ip] + R) + dy * dy / (P[ip + 3] + R) + dz * dz / (P[ip + 6] + R);
}

/** χ² 99% gate for 3 degrees of freedom. */
export const GATE_3DOF_99 = 11.34;
