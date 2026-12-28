import type { Lift, Resort } from '../core/types';
import { GONDOLA_HALL, TRAM_HALL } from './structures';
import { liftSpec, unloadAt, type LiftSpec } from './profile';

/**
 * Metres to the right, seen on the way up, by which a line is moved off its mapped place. The map is a few metres out, and
 * where two lifts stand side by side their carriers would pass within reach of the other's station.
 */
const ASIDE: Record<string, number> = { 'medran-2': -1.5, mayentzet: -1.1, 'alp-giop': -2.8, provuler: 2.9 };
const moved = new WeakSet<Lift>();

/** Moves the lines that run too close to a neighbour; once for each resort that is loaded. */
export function setApart(resort: Pick<Resort, 'meta'>): void {
  for (const l of resort.meta.lifts) {
    const by = ASIDE[l.id];
    if (!by || moved.has(l)) continue;
    moved.add(l);
    const p = l.line;
    const n = p.length;
    const len = Math.hypot(p[n - 2] - p[0], p[n - 1] - p[1]) || 1;
    const [x, z] = [(-(p[n - 1] - p[1]) / len) * by, ((p[n - 2] - p[0]) / len) * by];
    l.line = p.map((v, i) => v + (i & 1 ? z : x));
  }
}

/** Ground taken by a station: origin at the turning wheel, (dx, dz) points along the line away from the station. */
export interface StationZone {
  lift: number;
  top: boolean;
  x: number;
  z: number;
  dx: number;
  dz: number;
  halfW: number;
  /** Extent along (dx, dz): behind the wheel (negative) and in front. */
  back: number;
  front: number;
  enclosed: boolean;
  spec: LiftSpec;
}

/** Stations of all lifts. Halls that would run into another station are replaced by open terminals. */
export function stationZones(resort: Pick<Resort, 'meta'>): StationZone[] {
  const out: StationZone[] = [];
  const clash = (a: StationZone) =>
    out.some((b) => b.lift !== a.lift && Math.hypot(a.x + a.dx * 6 - b.x - b.dx * 6, a.z + a.dz * 6 - b.z - b.dz * 6) < (a.enclosed ? 34 : 18) + (b.enclosed ? 12 : 0));
  resort.meta.lifts.forEach((l: Lift, i) => {
    const p = l.line;
    const n = p.length;
    const spec = liftSpec(l);
    for (const top of [false, true]) {
      const x = top ? p[n - 2] : p[0];
      const z = top ? p[n - 1] : p[1];
      // Aerial lifts run straight between their ends; tracks leave along their first piece.
      const aerial = l.type !== 'funicular';
      const qx = top ? (aerial ? p[0] : p[n - 4]) : aerial ? p[n - 2] : p[2];
      const qz = top ? (aerial ? p[1] : p[n - 3]) : aerial ? p[n - 1] : p[3];
      const len = Math.hypot(qx - x, qz - z) || 1;
      const s: StationZone = {
        lift: i, top, x, z, dx: (qx - x) / len, dz: (qz - z) / len, halfW: spec.gauge / 2 + 2.6, back: -spec.gauge / 2 - 6, front: spec.terminal + 2, enclosed: false, spec,
      };
      if (l.type === 'gondola' || l.type === 'cable_car') {
        const h = l.type === 'gondola' ? GONDOLA_HALL : TRAM_HALL;
        const open = { halfW: s.halfW, back: s.back, front: s.front };
        Object.assign(s, { enclosed: true, halfW: h.w + 1.3, back: -h.z1 - 1.4, front: -h.z0 + 1.4 });
        if (l.type === 'gondola' && clash(s)) Object.assign(s, open, { enclosed: false });
      } else if (l.type === 'drag_lift' && top) Object.assign(s, { halfW: s.halfW + 1.8, front: unloadAt(spec) + 2.6 + 0.9 * spec.speed });
      else if (l.type === 'magic_carpet') Object.assign(s, top ? { halfW: 2.5, back: -8, front: 0.6 } : { halfW: 2, back: -2, front: 3 });
      else if (l.type === 'funicular') Object.assign(s, { halfW: 7.6, back: -2, front: 41 });
      out.push(s);
    }
  });
  return out;
}

/** True when a point lies in a station or within `margin` of it. */
export function inZone(s: StationZone, x: number, z: number, margin = 0): boolean {
  const a = (x - s.x) * s.dx + (z - s.z) * s.dz;
  if (a < s.back - margin || a > s.front + margin) return false;
  return Math.abs((x - s.x) * -s.dz + (z - s.z) * s.dx) < s.halfW + margin;
}

/** True for a building outline whose place is taken by the station of a lift; such a building does not exist in the game. */
export function replaced(poly: number[], zones: StationZone[]): boolean {
  const n = poly.length / 2;
  let cx = 0;
  let cz = 0;
  for (let i = 0; i < n; i++) {
    cx += poly[i * 2] / n;
    cz += poly[i * 2 + 1] / n;
  }
  for (const q of zones) {
    if (Math.abs(cx - q.x) > 90 || Math.abs(cz - q.z) > 90) continue;
    if (inZone(q, cx, cz, 2)) return true;
    for (let i = 0; i < n; i++) {
      const x = poly[i * 2];
      const z = poly[i * 2 + 1];
      const j = (i + 1) % n;
      if (inZone(q, x, z, 1.5) || inZone(q, (x + poly[j * 2]) / 2, (z + poly[j * 2 + 1]) / 2, 1)) return true;
    }
  }
  return false;
}
