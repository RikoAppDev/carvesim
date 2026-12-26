/** Helpers for flat polylines: x0, z0, x1, z1, ... */

export interface Pt {
  x: number;
  z: number;
  /** Direction of travel, screen angle atan2(dz, dx). */
  a: number;
}

export function lineLength(l: number[]): number {
  let s = 0;
  for (let i = 2; i < l.length; i += 2) s += Math.hypot(l[i] - l[i - 2], l[i + 1] - l[i - 1]);
  return s;
}

export function pointAt(l: number[], d: number): Pt {
  let left = Math.max(0, d);
  const n = l.length;
  for (let i = 2; i < n; i += 2) {
    const dx = l[i] - l[i - 2];
    const dz = l[i + 1] - l[i - 1];
    const s = Math.hypot(dx, dz);
    if (left <= s || i === n - 2) {
      const f = s > 0 ? Math.min(1, left / s) : 0;
      return { x: l[i - 2] + dx * f, z: l[i - 1] + dz * f, a: Math.atan2(dz, dx) };
    }
    left -= s;
  }
  return { x: l[0] ?? 0, z: l[1] ?? 0, a: 0 };
}

export function distanceTo(l: number[], x: number, z: number): number {
  let best = Infinity;
  for (let i = 2; i < l.length; i += 2) {
    const ax = l[i - 2];
    const az = l[i - 1];
    const dx = l[i] - ax;
    const dz = l[i + 1] - az;
    const q = dx * dx + dz * dz;
    const f = q > 0 ? Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / q)) : 0;
    const d = Math.hypot(ax + dx * f - x, az + dz * f - z);
    if (d < best) best = d;
  }
  return best;
}

export function toPath(l: number[]): Path2D {
  const p = new Path2D();
  p.moveTo(l[0], l[1]);
  for (let i = 2; i < l.length; i += 2) p.lineTo(l[i], l[i + 1]);
  return p;
}

export interface Box {
  x0: number;
  z0: number;
  x1: number;
  z1: number;
}

export function bounds(l: number[], into?: Box): Box {
  const b = into ?? { x0: Infinity, z0: Infinity, x1: -Infinity, z1: -Infinity };
  for (let i = 0; i < l.length; i += 2) {
    if (l[i] < b.x0) b.x0 = l[i];
    if (l[i] > b.x1) b.x1 = l[i];
    if (l[i + 1] < b.z0) b.z0 = l[i + 1];
    if (l[i + 1] > b.z1) b.z1 = l[i + 1];
  }
  return b;
}
