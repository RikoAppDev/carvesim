import type { Building } from '../core/types';

/** Helpers for footprints: points as [x, w] in a plan with w pointing away from the viewer, so that positive area means counter-clockwise from above. */
export type P2 = [number, number];

export function area(p: readonly P2[]): number {
  let a = 0;
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) a += p[j][0] * p[i][1] - p[i][0] * p[j][1];
  return a / 2;
}

/** Drops repeated and collinear points and makes the outline counter-clockwise. */
export function clean(p: P2[]): P2[] {
  let q = p.filter((a, i) => {
    const b = p[(i + 1) % p.length];
    return Math.hypot(a[0] - b[0], a[1] - b[1]) > 0.35;
  });
  q = q.filter((b, i) => {
    const a = q[(i + q.length - 1) % q.length];
    const c = q[(i + 1) % q.length];
    const ux = b[0] - a[0];
    const uy = b[1] - a[1];
    const vx = c[0] - b[0];
    const vy = c[1] - b[1];
    return Math.abs(ux * vy - uy * vx) > 0.03 * Math.hypot(ux, uy) * Math.hypot(vx, vy);
  });
  if (area(q) < 0) q.reverse();
  return q;
}

export interface Box2 {
  /** Centre, unit axis of the long side, half sizes along and across. */
  cx: number;
  cy: number;
  ux: number;
  uy: number;
  a: number;
  b: number;
}

/** Smallest rectangle around the outline that is parallel to one of its edges. */
export function boundingBox(p: readonly P2[]): Box2 {
  let best: Box2 | null = null;
  let size = Infinity;
  for (let i = 0; i < p.length; i++) {
    const q = p[(i + 1) % p.length];
    const l = Math.hypot(q[0] - p[i][0], q[1] - p[i][1]);
    if (l < 1e-6) continue;
    const ux = (q[0] - p[i][0]) / l;
    const uy = (q[1] - p[i][1]) / l;
    let a0 = Infinity;
    let a1 = -Infinity;
    let b0 = Infinity;
    let b1 = -Infinity;
    for (const r of p) {
      const a = r[0] * ux + r[1] * uy;
      const b = -r[0] * uy + r[1] * ux;
      a0 = Math.min(a0, a);
      a1 = Math.max(a1, a);
      b0 = Math.min(b0, b);
      b1 = Math.max(b1, b);
    }
    const s = (a1 - a0) * (b1 - b0);
    if (s >= size - 1e-6) continue;
    size = s;
    const am = (a0 + a1) / 2;
    const bm = (b0 + b1) / 2;
    const cx = am * ux - bm * uy;
    const cy = am * uy + bm * ux;
    best = a1 - a0 >= b1 - b0 ? { cx, cy, ux, uy, a: (a1 - a0) / 2, b: (b1 - b0) / 2 } : { cx, cy, ux: -uy, uy: ux, a: (b1 - b0) / 2, b: (a1 - a0) / 2 };
  }
  return best!;
}

export interface Plan {
  /** Corners in the frame of the box, x along the ridge. */
  poly: P2[];
  box: Box2;
  area: number;
}

/** Plan of a building as it is drawn, or null when nothing is: outlines that are nearly rectangles become one. */
export function plan(outline: ArrayLike<number>): Plan | null {
  const p = clean(Array.from({ length: outline.length / 2 }, (_, k) => [outline[k * 2], -outline[k * 2 + 1]] as P2));
  if (p.length < 3) return null;
  const A = area(p);
  if (A < 6) return null;
  const box = boundingBox(p);
  if (A / (4 * box.a * box.b) > 0.88) return { poly: [[-box.a, -box.b], [box.a, -box.b], [box.a, box.b], [-box.a, box.b]], box, area: A };
  return {
    poly: p.map(([x, w]) => {
      const dx = x - box.cx;
      const dw = w - box.cy;
      return [dx * box.ux + dw * box.uy, -dx * box.uy + dw * box.ux] as P2;
    }),
    box,
    area: A,
  };
}

/** Walls of a building where they are drawn: x, z of the corners. */
export function footprint(outline: ArrayLike<number>): number[] | null {
  const p = plan(outline);
  if (!p) return null;
  const { cx, cy, ux, uy } = p.box;
  return p.poly.flatMap(([x, w]) => [cx + x * ux - w * uy, -(cy + x * uy + w * ux)]);
}

/** Outline moved outwards by d (inwards when negative) with mitred corners. */
export function offset(p: readonly P2[], d: number): P2[] {
  const n = p.length;
  return p.map((b, i) => {
    const a = p[(i + n - 1) % n];
    const c = p[(i + 1) % n];
    const l0 = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const l1 = Math.hypot(c[0] - b[0], c[1] - b[1]) || 1;
    // Outward normals: right of the direction of travel.
    const n0 = [(b[1] - a[1]) / l0, -(b[0] - a[0]) / l0];
    const n1 = [(c[1] - b[1]) / l1, -(c[0] - b[0]) / l1];
    const k = 1 + n0[0] * n1[0] + n0[1] * n1[1];
    const s = d / Math.max(0.5, k);
    return [b[0] + (n0[0] + n1[0]) * s, b[1] + (n0[1] + n1[1]) * s] as P2;
  });
}

/** The outline with extra points where it crosses the axis y = 0. */
export function splitAtAxis(p: readonly P2[]): P2[] {
  const out: P2[] = [];
  for (let i = 0; i < p.length; i++) {
    const a = p[i];
    const b = p[(i + 1) % p.length];
    out.push(a);
    if ((a[1] > 1e-3 && b[1] < -1e-3) || (a[1] < -1e-3 && b[1] > 1e-3)) out.push([a[0] + ((b[0] - a[0]) * a[1]) / (a[1] - b[1]), 0]);
  }
  return out;
}

/** Part of an outline on one side of the axis y = 0. */
export function half(p: readonly P2[], side: 1 | -1): P2[] {
  return splitAtAxis(p).filter((q) => q[1] * side >= -1e-3);
}

/** Roof with its snow above the eaves, m. */
const ROOF = 5;

/** Upper limit of the height of a building in the world as it is drawn, m. */
export function roofTop(b: Building, ground: (x: number, z: number) => number): number {
  let high = -Infinity;
  let sum = 0;
  const n = b.poly.length / 2;
  for (let i = 0; i < n; i++) {
    const h = ground(b.poly[i * 2], b.poly[i * 2 + 1]);
    high = Math.max(high, h);
    sum += h / n;
  }
  // Without a measured height the houses get up to three storeys.
  return Math.max(sum + Math.max(3.4, b.height === 5 || b.height === 6 ? 9.2 : b.height), high + 2.75) + ROOF;
}

export function inside(p: ArrayLike<number>, x: number, z: number): boolean {
  let c = false;
  for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2)
    if (p[i + 1] > z !== p[j + 1] > z && x < ((p[j] - p[i]) * (z - p[i + 1])) / (p[j + 1] - p[i + 1]) + p[i]) c = !c;
  return c;
}

export function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  h ^= h >>> 15;
  h = Math.imul(h, 2246822519);
  return (h ^ (h >>> 13)) >>> 0;
}

/** Small repeatable random generator. */
export function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
