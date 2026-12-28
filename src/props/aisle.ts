import type { Building } from '../core/types';
import type { Envelope, Reach } from '../lifts/envelope';
import { replaced, type StationZone } from '../lifts/layout';
import { footprint, roofTop } from './plan';

/** Eaves reach this far out of the walls, m. */
const EAVES = 1.35;
/** A house that keeps less than this share of its plan is left out. */
const KEEP = 0.5;

/** Part of an outline on the far side of a line through (x, z) along (dx, dz), `w` metres to the side `s` of it. */
function cut(poly: number[], x: number, z: number, dx: number, dz: number, s: number, w: number): number[] {
  const out: number[] = [];
  const n = poly.length / 2;
  const d = (i: number) => ((poly[i * 2] - x) * -dz + (poly[i * 2 + 1] - z) * dx) * s - w;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const [a, b] = [d(i), d(j)];
    if (a >= 0) out.push(poly[i * 2], poly[i * 2 + 1]);
    if (a >= 0 !== b >= 0) {
      const t = a / (a - b);
      out.push(poly[i * 2] + (poly[j * 2] - poly[i * 2]) * t, poly[i * 2 + 1] + (poly[j * 2 + 1] - poly[i * 2 + 1]) * t);
    }
  }
  return out;
}

const size = (p: ArrayLike<number>) => {
  let a = 0;
  for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) a += (p[j] * p[i + 1] - p[i] * p[j + 1]) / 2;
  return Math.abs(a);
};

/**
 * The buildings with the aisles of the lifts cut out of them: a wall that reaches into the way of the carriers is set
 * back, a house of which little would be left is not there.
 */
export function cleared(buildings: Building[], ground: (x: number, z: number) => number, envelope: Envelope, zones: StationZone[]): Building[] {
  const out: Building[] = [];
  for (const b of buildings) {
    const top = roofTop(b, ground);
    const met = (poly: number[]): Reach | null => {
      const p = footprint(poly);
      if (!p) return null;
      let deep: Reach | null = null;
      for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) {
        const low = Math.min(ground(p[i], p[i + 1]), ground(p[j], p[j + 1])) - 1;
        const r = envelope.reach(p[j], p[j + 1], p[i], p[i + 1], EAVES, low, top);
        if (r && (!deep || r.depth > deep.depth)) deep = r;
      }
      return deep;
    };
    let { poly } = b;
    let hit = met(poly);
    if (!hit || replaced(poly, zones)) {
      out.push(b);
      continue;
    }
    const all = size(poly);
    for (let k = 0; hit && k < 8; k++) {
      // The wall goes back along the line, to the side on which more of the house is left.
      const h = hit;
      const side = (s: number) => {
        let near = Infinity;
        for (let i = 0; i < poly.length; i += 2) near = Math.min(near, ((poly[i] - h.x) * -h.dz + (poly[i + 1] - h.z) * h.dx) * s);
        return cut(poly, h.x, h.z, h.dx, h.dz, s, Math.max(near, 0) + h.depth + 0.05 + k * 0.4);
      };
      const [l, r] = [side(1), side(-1)];
      poly = size(l) > size(r) ? l : r;
      if (size(poly) < KEEP * all) break;
      hit = met(poly);
    }
    if (!hit && size(poly) >= KEEP * all && footprint(poly)) out.push({ ...b, poly });
  }
  return out;
}
