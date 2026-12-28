import type { Building, Lift, LiftType, TerrainSampler } from '../core/types';
import { roofTop } from '../props/plan';
import { chairWidth, GONDOLA, TRAM } from './carriers';

/** Dimensions of one ropeway, metres and seconds. */
export interface LiftSpec {
  type: LiftType;
  seats: number;
  detachable: boolean;
  bubble: boolean;
  /** Distance between the upward and the downward rope. */
  gauge: number;
  /** Rope to the lowest point of a loaded carrier (footrest with skis, cabin floor). */
  drop: number;
  /** Rope to the seat surface or the cabin floor. */
  seat: number;
  /** Free height that must stay under a carrier. */
  clear: number;
  /** Height of the rope or rail above the platform inside the stations. */
  railUp: number;
  minTower: number;
  maxTower: number;
  /** Curvature of the loaded rope, w / H, 1/m. */
  curve: number;
  /** Length of the terminal along the line, from the turning wheel to its front. */
  terminal: number;
  speed: number;
  /** Speed of the carriers inside the station. */
  slow: number;
  /** Seconds between two carriers. */
  headway: number;
  /** Half length of the sheave train on a tower. */
  train: number;
}

/** Metres from the bottom wheel at which a grip picks people up. Wide chairs need more way, because their row is longer. */
export const boardAt = (s: LiftSpec) => (s.type === 'gondola' ? 4.2 : s.type === 'drag_lift' ? 3.5 : !s.detachable ? 3.4 : s.seats > 4 ? 7.2 : 5.5);

/** Metres before the top wheel at which people get off. Behind it there is room to stop the lift before the wheel. */
export const unloadAt = (s: LiftSpec) =>
  s.type === 'gondola' ? 9 : s.type === 'drag_lift' ? Math.max(7, s.speed * (SWITCH + 0.46 * s.speed) + 0.4) : !s.detachable ? 5 : 8;

/** Ramp on which people glide away from the place where they get off: metres before the top wheel where it begins, length and height. */
export interface Ramped {
  from: number;
  run: number;
  drop: number;
}

/**
 * The ramp falls by about an eighth, inside the 10 to 15 % of the Austrian Sessellift-Richtlinie (6.4.13): it takes a skier
 * who does nothing past the turning carriers and off the platform. People whom a T-bar lets go are the faster the less they have to fall.
 */
export const exitRamp = (s: LiftSpec): Ramped | null =>
  s.type === 'chair_lift' ? { from: unloadAt(s) - 0.4, run: 4.8, drop: 0.54 }
  : s.type === 'drag_lift' ? { from: unloadAt(s) + 1.6, run: 4, drop: 0.74 - Math.max(2.1, Math.min(2.9, s.speed)) ** 2 / 19.6 }
  : s.type === 'magic_carpet' ? { from: -1.2, run: 4.4, drop: 0.52 }
  : null;

/** Seconds behind the unloading line at which the safety switch stops the lift. */
export const SWITCH = 0.95;

export function liftSpec(l: Lift): LiftSpec {
  const seats = Math.max(1, l.seats);
  switch (l.type) {
    case 'gondola': {
      const cap = l.capacity ?? Math.min(3200, 1200 + seats * 160);
      return {
        type: l.type, seats, detachable: true, bubble: false, gauge: seats > 6 ? 6.4 : 5.6, drop: 3.98, seat: 3.9, clear: 5,
        railUp: 3.98, minTower: 11, maxTower: 48, curve: 1.6e-3 * 0.42, terminal: 21, speed: l.speed, slow: 0.35,
        headway: Math.max(8, (seats * 3600) / cap), train: 2.6,
      };
    }
    case 'cable_car':
      return {
        type: l.type, seats, detachable: false, bubble: false, gauge: 9.5, drop: 8.3, seat: 8.2, clear: 5,
        railUp: 8.35, minTower: 22, maxTower: 85, curve: 2.3e-4, terminal: 19.5, speed: l.speed, slow: 0.4, headway: 0, train: 5,
      };
    case 'drag_lift':
      return {
        type: l.type, seats, detachable: false, bubble: false, gauge: 3.4, drop: 2.5, seat: 0, clear: 2.2,
        railUp: 4.6, minTower: 6.4, maxTower: 11, curve: 1.1e-3, terminal: 3, speed: l.speed, slow: l.speed,
        headway: Math.max(5, (seats * 3600) / (l.capacity ?? 900 * Math.min(2, seats) * 0.75)), train: 0.7,
      };
    case 'magic_carpet':
    case 'funicular':
      return {
        type: l.type, seats, detachable: false, bubble: false, gauge: 0, drop: 0, seat: 0, clear: 0, railUp: 0,
        minTower: 0, maxTower: 0, curve: 0, terminal: 0, speed: l.speed, slow: l.speed, headway: 0, train: 0,
      };
    default: {
      const det = l.speed > 3.2;
      const cap = l.capacity ?? (det ? Math.min(3600, 900 + 380 * seats) : Math.min(2400, 600 + 450 * seats));
      const width = 0.5 * seats + 0.45;
      return {
        type: l.type, seats, detachable: det, bubble: det && seats >= 6, gauge: Math.max(det ? 5.6 : 4.8, width + 2.9),
        drop: 3.72, seat: 3.0, clear: 3, railUp: 3.5, minTower: 7.5, maxTower: 32, curve: 6.2e-4,
        terminal: det ? 19 : 5.5, speed: l.speed, slow: det ? 0.95 : l.speed,
        headway: Math.max(det ? 5.2 : 5, (seats * 3600) / cap), train: 1.9,
      };
    }
  }
}

export interface Tower {
  /** Distance from the bottom wheel along the line, metres. */
  s: number;
  x: number;
  z: number;
  ground: number;
  /** Rope height at the tower, world y. */
  rope: number;
  /** Unit direction of the line in plan. */
  dx: number;
  dz: number;
  /** Rope slope (dy/ds) before and after the tower. */
  in: number;
  out: number;
  /** Rope is lifted off by the uphill profile: sheaves hold it down from above. */
  hold: boolean;
  number: number;
}

export interface Profile {
  lift: Lift;
  spec: LiftSpec;
  /** Length in plan. */
  length: number;
  towers: Tower[];
  /** Posts at the front of open terminals that turn the rope from level to the slope of the line; number 0. */
  guides: Tower[];
  /** Platform heights. */
  y0: number;
  y1: number;
  /** Rope height, slope and ground every `step` metres in plan. */
  step: number;
  y: Float32Array;
  slope: Float32Array;
  px: Float32Array;
  pz: Float32Array;
  dx: Float32Array;
  dz: Float32Array;
  /** Measured result. */
  minClear: number;
  maxBreak: number;
  longestSpan: number;
}

interface Node {
  s: number;
  h: number;
  g: number;
  fixed: boolean;
  /** Lowest height above ground. */
  min: number;
}

function planPath(l: Lift, spec: LiftSpec) {
  const p = l.line;
  const n = p.length / 2;
  const ax = p[0];
  const az = p[1];
  const bx = p[p.length - 2];
  const bz = p[p.length - 1];
  const len = Math.hypot(bx - ax, bz - az) || 1;
  const ux = (bx - ax) / len;
  const uz = (bz - az) / len;
  let dev = 0;
  for (let i = 0; i < n; i++) dev = Math.max(dev, Math.abs((p[i * 2] - ax) * uz - (p[i * 2 + 1] - az) * ux));
  // Ropes run straight in plan; small offsets of mapped pylons are survey noise.
  const straight = dev < 7 || spec.type === 'cable_car';
  const pts: number[] = [];
  const at: number[] = [];
  if (straight) {
    pts.push(ax, az, bx, bz);
    for (let i = 1; i < n - 1; i++) {
      const s = (p[i * 2] - ax) * ux + (p[i * 2 + 1] - az) * uz;
      if (s > 0 && s < len) at.push(s);
    }
    at.sort((a, b) => a - b);
    return { pts, at, length: len };
  }
  let s = 0;
  for (let i = 0; i < n; i++) {
    if (i) s += Math.hypot(p[i * 2] - p[i * 2 - 2], p[i * 2 + 1] - p[i * 2 - 1]);
    pts.push(p[i * 2], p[i * 2 + 1]);
    if (i && i < n - 1) at.push(s);
  }
  return { pts, at, length: s };
}

function inPoly(poly: number[], x: number, z: number): boolean {
  let c = false;
  for (let i = 0, j = poly.length - 2; i < poly.length; j = i, i += 2) {
    if (poly[i + 1] > z !== poly[j + 1] > z && x < ((poly[j] - poly[i]) * (z - poly[i + 1])) / (poly[j + 1] - poly[i + 1]) + poly[i]) c = !c;
  }
  return c;
}

/** Height of the platform of a station: level with the snow where people get on or off. */
export function platformHeight(t: TerrainSampler, x: number, z: number, dx: number, dz: number, half: number): number {
  let sum = 0;
  let n = 0;
  let max = -Infinity;
  for (let a = -1; a <= 1; a++)
    for (let b = -1; b <= 1; b++) {
      const h = t.height(x + dx * a * half - dz * b * half * 0.5, z + dz * a * half + dx * b * half * 0.5);
      sum += h;
      n++;
      max = Math.max(max, h);
    }
  return Math.max(sum / n, max - 0.9) + 0.12;
}

/** A tower costs nothing on free ground, up to a few points on a groomed run and 100 or more in a race line. */
export type SiteCost = (x: number, z: number, radius: number) => number;

/** Most by which the hill inside a hall raises its floor, metres. */
const RAISE = 0.9;
/** Floor of a hall in metres from the wheel: behind it (negative), in front of it, and half its width. */
export interface Floor {
  back: number;
  front: number;
  half: number;
}

/** Height in the world of what stands or runs under a line at a point, up to `r` metres beside it; -Infinity where there is nothing. */
export type Overhead = (x: number, z: number, r: number) => number;
/** From the lowest point of a loaded carrier down to a roof or another lift: skis that hang and a metre to spare, metres. */
const ABOVE = 1.8;

/**
 * Rope line of an aerial lift. Tower heights follow from three conditions: free height under the carriers,
 * rope pressing on the sheaves (or a hold-down tower where the ground is hollow) and bounded angles at towers.
 */
export function solveProfile(l: Lift, terrain: TerrainSampler, buildings: Building[], site: SiteCost = () => 0, halls: [Floor | null, Floor | null] = [null, null], under: Overhead = () => -Infinity, lift: readonly [number, number] = [0, 0], again = 3): Profile {
  const spec = liftSpec(l);
  const plan = planPath(l, spec);
  const L0 = plan.length;
  const step = L0 > 3000 ? 2 : 1;
  const n = Math.max(2, Math.ceil(L0 / step) + 1);
  const px = new Float32Array(n);
  const pz = new Float32Array(n);
  const dx = new Float32Array(n);
  const dz = new Float32Array(n);
  const ground = new Float32Array(n);
  const wing = (spec.type === 'gondola' ? GONDOLA.a : spec.type === 'cable_car' ? TRAM.a : chairWidth(spec.seats) / 2) + 0.2 * spec.drop;
  {
    let seg = 0;
    let s0 = 0;
    const p = plan.pts;
    let len = Math.hypot(p[2] - p[0], p[3] - p[1]) || 1;
    for (let i = 0; i < n; i++) {
      const s = Math.min(L0, i * step);
      while (s > s0 + len && seg * 2 + 5 < p.length) {
        s0 += len;
        seg++;
        len = Math.hypot(p[seg * 2 + 2] - p[seg * 2], p[seg * 2 + 3] - p[seg * 2 + 1]) || 1;
      }
      const o = seg * 2;
      const t = (s - s0) / len;
      px[i] = p[o] + (p[o + 2] - p[o]) * t;
      pz[i] = p[o + 1] + (p[o + 3] - p[o + 1]) * t;
      dx[i] = (p[o + 2] - p[o]) / len;
      dz[i] = (p[o + 3] - p[o + 1]) / len;
      const g = spec.gauge / 2;
      ground[i] = Math.max(
        terrain.height(px[i], pz[i]),
        g ? terrain.height(px[i] - dz[i] * g, pz[i] + dx[i] * g) : -Infinity,
        g ? terrain.height(px[i] + dz[i] * g, pz[i] - dx[i] * g) : -Infinity,
      );
      // On a slope across the line the snow comes nearest to the outer end of a carrier.
      if (g && spec.type !== 'drag_lift') for (const e of [-g - wing, wing - g, g - wing, g + wing]) ground[i] = Math.max(ground[i], terrain.height(px[i] - dz[i] * e, pz[i] + dx[i] * e));
    }
  }
  const at = (s: number) => Math.max(0, Math.min(n - 1, Math.round(s / step)));
  // Roofs under the line count as ground.
  const need = new Float32Array(n).fill(spec.clear + spec.drop + 0.5);
  const x0 = Math.min(px[0], px[n - 1]) - 40;
  const x1 = Math.max(px[0], px[n - 1]) + 40;
  const z0 = Math.min(pz[0], pz[n - 1]) - 40;
  const z1 = Math.max(pz[0], pz[n - 1]) + 40;
  for (const b of buildings) {
    if (b.poly[0] < x0 || b.poly[0] > x1 || b.poly[1] < z0 || b.poly[1] > z1) continue;
    if (spec.type === 'drag_lift') break;
    let r = 0;
    const roof = roofTop(b, (x, z) => terrain.height(x, z));
    for (let k = 0; k < b.poly.length; k += 2) r = Math.max(r, Math.hypot(b.poly[k] - b.poly[0], b.poly[k + 1] - b.poly[1]));
    for (let i = at(spec.terminal + 14); i < at(L0 - spec.terminal - 14); i += 2) {
      const bx = px[i] - b.poly[0];
      const bz = pz[i] - b.poly[1];
      if (bx * bx + bz * bz > (r + 6) * (r + 6)) continue;
      const g = spec.gauge / 2;
      if (inPoly(b.poly, px[i] - dz[i] * g, pz[i] + dx[i] * g) || inPoly(b.poly, px[i] + dz[i] * g, pz[i] - dx[i] * g) || inPoly(b.poly, px[i], pz[i]))
        for (const k of [i, i + 1]) need[k] = Math.max(need[k], roof - ground[k] + spec.drop + ABOVE);
    }
  }
  for (let i = 0; i < n; i += 2) {
    const h = under(px[i], pz[i], spec.gauge / 2 + wing + 1.5);
    if (h > -Infinity) for (const k of [i, Math.min(n - 1, i + 1)]) need[k] = Math.max(need[k], h - ground[k] + spec.drop + ABOVE);
  }

  const T = spec.terminal;
  const half = Math.min(10, Math.max(3, T * 0.5));
  // No bump may stand out of the area where people get on and off, so its highest point sets the platform.
  const pad = (i: number, dir: 1 | -1) => {
    let h = -Infinity;
    const wide = spec.gauge / 2 + (spec.type === 'drag_lift' ? 1.2 : 2);
    const long = spec.type === 'drag_lift' ? 3 : Math.min(T, 9.5);
    for (let a = 0; a <= long; a++)
      for (let b = -wide; b <= wide + 0.01; b += wide / 4) h = Math.max(h, terrain.height(px[i] + dx[i] * a * dir - dz[i] * b, pz[i] + dz[i] * a * dir + dx[i] * b));
    return h + 0.06;
  };
  // People walk all over the floor of a hall, so the hill stays below it where the platform can be raised that far.
  const floor = (y: number, i: number, dir: 1 | -1, f: Floor | null) => {
    if (!f) return y;
    let h = -Infinity;
    for (let a = f.back; a <= f.front + 0.01; a++)
      for (let b = -f.half; b <= f.half; b += 0.95) h = Math.max(h, terrain.height(px[i] + dx[i] * a * dir - dz[i] * b, pz[i] + dz[i] * a * dir + dx[i] * b));
    return Math.max(y, Math.min(h + 0.06, y + RAISE));
  };
  const y0 = floor(Math.max(pad(0, 1), platformHeight(terrain, px[at(T * 0.6)], pz[at(T * 0.6)], dx[0], dz[0], half)), 0, 1, halls[0]) + lift[0];
  let y1 = floor(Math.max(pad(n - 1, -1), platformHeight(terrain, px[at(L0 - T * 0.6)], pz[at(L0 - T * 0.6)], dx[n - 1], dz[n - 1], half)), n - 1, -1, halls[1]) + lift[1];
  const ramp = exitRamp(spec);
  if (ramp) {
    // The snow behind the wheel, over which people leave, lies below the foot of the ramp.
    let h = -Infinity;
    const wide = spec.gauge / 2 + 3;
    for (let a = -spec.gauge / 2 - 6; a <= ramp.from - ramp.run; a++)
      for (let b = -wide; b <= wide + 0.01; b += wide / 5) h = Math.max(h, terrain.height(px[n - 1] - dx[n - 1] * a - dz[n - 1] * b, pz[n - 1] - dz[n - 1] * a + dx[n - 1] * b));
    y1 = Math.max(y1, Math.min(h + 0.06 + ramp.drop, y1 + ramp.drop + 1));
  }

  // The rope leaves a terminal at its front, level with the rail.
  const nodes: Node[] = [{ s: Math.min(T, L0 * 0.2), h: y0 + spec.railUp, g: y0, fixed: true, min: 0 }];
  const lead = spec.type === 'cable_car' ? 60 : spec.type === 'drag_lift' ? 8 : 9;
  const keep = plan.at.filter((s) => s > T + lead * 0.8 && s < L0 - T - lead * 0.8);
  const inner: number[] = [];
  for (const s of keep) if (!inner.length || s - inner[inner.length - 1] > 14) inner.push(s);
  if (spec.type !== 'cable_car' && L0 > 4 * T + 4 * lead) {
    // Lead towers take the rope up from the terminal height.
    if (!inner.length || inner[0] > T + lead * 4) inner.unshift(T + lead);
    if (inner[inner.length - 1] < L0 - T - lead * 4) inner.push(L0 - T - lead);
  }
  // Between its neighbours a tower may stand anywhere along the rope: look for ground away from race lines and runs.
  const wide = spec.type === 'cable_car' ? 3.5 : 0.5;
  const costAt = (s: number) => site(px[at(s)], pz[at(s)], wide);
  const bend = (s: number) => {
    const a = at(s - 4);
    const b = at(s + 4);
    return dx[a] * dx[b] + dz[a] * dz[b] < 0.9997;
  };
  const place = (s: number, lo: number, hi: number, reach: number) => {
    if (bend(s)) return s;
    let best = s;
    let least = costAt(s);
    for (const far of [reach, 70]) {
      if (far > reach && least < 100) break;
      for (let d = 1; d <= far; d++)
        for (const q of [s - d, s + d]) {
          if (q < lo || q > hi || bend(q)) continue;
          const c = costAt(q) + d * 0.045;
          if (c < least - 1e-6) {
            least = c;
            best = q;
          }
        }
    }
    return best;
  };
  inner.forEach((s, i) => {
    const near = Math.min(s - T, L0 - T - s) < lead * 2;
    inner[i] = place(s, i ? inner[i - 1] + 14 : T + lead * 0.8, i + 1 < inner.length ? inner[i + 1] - 14 : L0 - T - lead * 0.8, near ? 4 : 40);
  });
  // The towers next to a terminal stand hardly taller than its rail, so that the rope leaves it at a flat angle.
  const minAt = (s: number) => {
    const e = Math.min(s - T, L0 - T - s);
    return spec.type === 'cable_car' ? spec.minTower : Math.min(spec.minTower, spec.railUp + 1 + Math.max(0, e - lead) * 0.16);
  };
  for (const s of inner) nodes.push({ s, h: ground[at(s)] + minAt(s), g: ground[at(s)], fixed: false, min: minAt(s) });
  nodes.push({ s: Math.max(L0 - T, L0 * 0.8), h: y1 + spec.railUp, g: y1, fixed: true, min: 0 });

  let curve = spec.curve;
  const skip = Math.max(1, Math.round(3 / step));
  const rope = (a: Node, b: Node, s: number) => {
    const t = (s - a.s) / (b.s - a.s);
    return a.h + (b.h - a.h) * t - (curve / 2) * (s - a.s) * (b.s - s);
  };
  const slopes = (i: number) => {
    const a = nodes[i - 1];
    const c = nodes[i];
    const b = nodes[i + 1];
    return [(c.h - a.h) / (c.s - a.s) + (curve / 2) * (c.s - a.s), (b.h - c.h) / (b.s - c.s) - (curve / 2) * (b.s - c.s)];
  };
  let worstAt = 0;
  /** Largest shortfall of free height in a span; its place goes to worstAt. */
  const worst = (a: Node, b: Node): number => {
    let d = -Infinity;
    let where = 0;
    for (let i = at(a.s) + 1; i < at(b.s); i += skip) {
      const s = i * step;
      // Towards the platforms the required height runs out.
      const e = Math.min(s - nodes[0].s, nodes[nodes.length - 1].s - s);
      const k = Math.min(1, Math.max(0, (e - 1) / (spec.type === 'cable_car' ? 90 : 26)));
      const q = ground[i] + (spec.drop + 0.4) * (1 - k) + need[i] * k - rope(a, b, s);
      if (q > d) {
        d = q;
        where = s;
      }
    }
    worstAt = where;
    return d;
  };
  const cap = (q: Node) => {
    const top = q.g + spec.maxTower;
    // The rope must leave a terminal no steeper than about 1 : 2; further out the slope may grow.
    const tram = spec.type === 'cable_car';
    const k = (d: number) => d * (tram ? 0.62 + Math.max(0, d - 200) * 0.002 : 0.5 + Math.max(0, d - 14) * 0.012);
    const a = nodes[0];
    const b = nodes[nodes.length - 1];
    return Math.min(top, Math.max(q.g + q.min, Math.min(a.h + k(q.s - a.s), b.h + k(b.s - q.s))));
  };
  // Only free height justifies a tall tower; across a hollow a hold-down tower keeps the rope low instead.
  const soft = (q: Node) => Math.min(cap(q), q.g + q.min + (spec.type === 'cable_car' ? 25 : spec.type === 'drag_lift' ? 1.5 : 6));
  const relax = () => {
    for (let it = 0; it < 80; it++) {
      let moved = 0;
      for (let i = 0; i + 1 < nodes.length; i++) {
        const a = nodes[i];
        const b = nodes[i + 1];
        const d = worst(a, b);
        const s = worstAt;
        if (d <= 0.02) continue;
        const t = (s - a.s) / (b.s - a.s);
        const wa = a.fixed ? 0 : 1 - t;
        const wb = b.fixed ? 0 : t;
        const k = d / ((1 - t) * wa + t * wb || 1);
        const ha = a.fixed ? a.h : Math.min(cap(a), a.h + Math.min(6, k * wa));
        const hb = b.fixed ? b.h : Math.min(cap(b), b.h + Math.min(6, k * wb));
        moved += ha - a.h + hb - b.h;
        a.h = ha;
        b.h = hb;
      }
      for (let i = 1; i < nodes.length - 1; i++) {
        const [si, so] = slopes(i);
        const brk = si - so;
        const c = nodes[i];
        const la = c.s - nodes[i - 1].s;
        const lb = nodes[i + 1].s - c.s;
        if (brk < 0.012) {
          const up = Math.min(3, (0.015 - brk) / (1 / la + 1 / lb), soft(c) - c.h);
          if (up > 0.01) {
            c.h += up;
            moved += up;
          }
        } else if (brk > 0.3) {
          for (const q of [nodes[i - 1], nodes[i + 1]]) {
            if (q.fixed) continue;
            const up = Math.min(1.5, (brk - 0.28) * Math.min(la, lb) * 0.5, soft(q) - q.h);
            if (up > 0.01) {
              q.h += up;
              moved += up;
            }
          }
        }
      }
      if (moved < 0.03) break;
    }
  };
  relax();
  for (let extra = 0; extra < 14 && spec.clear > 0; extra++) {
    let bad = -1;
    let where = 0;
    let most = 0.25;
    for (let i = 0; i + 1 < nodes.length; i++) {
      const d = worst(nodes[i], nodes[i + 1]);
      const s = worstAt;
      const minGap = spec.type === 'cable_car' ? 60 : 24;
      if (d > most && nodes[i + 1].s - nodes[i].s > minGap * 2) {
        most = d;
        bad = i;
        where = Math.max(nodes[i].s + minGap, Math.min(nodes[i + 1].s - minGap, s));
      }
    }
    if (bad < 0) {
      if (spec.type !== 'cable_car' || curve < 1.7e-4) break;
      let any = false;
      for (let i = 0; i + 1 < nodes.length; i++) any ||= worst(nodes[i], nodes[i + 1]) > 0.25;
      if (!any) break;
      curve *= 0.88;
      relax();
      continue;
    }
    const gap = spec.type === 'cable_car' ? 60 : 24;
    where = place(where, nodes[bad].s + gap, nodes[bad + 1].s - gap, 25);
    nodes.splice(bad + 1, 0, { s: where, h: ground[at(where)] + minAt(where), g: ground[at(where)], fixed: false, min: minAt(where) });
    relax();
  }
  // A sharp bend is spread over a pair of towers.
  for (let i = 1; i < nodes.length - 1 && spec.type !== 'cable_car'; i++) {
    const [a, b] = slopes(i);
    const c = nodes[i];
    const gap = Math.min(7, (c.s - nodes[i - 1].s) * 0.3, (nodes[i + 1].s - c.s) * 0.3);
    if (Math.abs(a - b) < 0.3 || gap < 2.5 || Math.max(costAt(c.s - gap), costAt(c.s + gap)) >= Math.max(100, costAt(c.s) + 1)) continue;
    const g0 = ground[at(c.s - gap)];
    const g1 = ground[at(c.s + gap)];
    const sag = ((a - b) * gap) / 4;
    nodes.splice(
      i, 1,
      { s: c.s - gap, h: Math.max(c.h - a * gap + sag, g0 + minAt(c.s - gap)), g: g0, fixed: false, min: minAt(c.s - gap) },
      { s: c.s + gap, h: Math.max(c.h + b * gap + sag, g1 + minAt(c.s + gap)), g: g1, fixed: false, min: minAt(c.s + gap) },
    );
    i++;
  }
  relax();
  // Take back height that no condition needs any more.
  const strain = (k: number) => {
    if (k < 1 || k > nodes.length - 2) return 0;
    const [a, b] = slopes(k);
    return Math.max(0, 0.012 - a + b) + Math.max(0, a - b - 0.3);
  };
  for (let it = 0; it < 26; it++)
    for (let i = 1; i < nodes.length - 1; i++) {
      const c = nodes[i];
      const old = c.h;
      const low = Math.max(c.g + c.min, c.h - 1);
      if (low >= old) continue;
      const before = strain(i - 1) + strain(i) + strain(i + 1);
      c.h = low;
      const ok =
        worst(nodes[i - 1], c) <= 0.03 &&
        worst(c, nodes[i + 1]) <= 0.03 &&
        (old > soft(c) || strain(i - 1) + strain(i) + strain(i + 1) <= before + 1e-6);
      if (!ok) c.h = old;
    }

  const y = new Float32Array(n);
  const slope = new Float32Array(n);
  const first = nodes[0];
  const last = nodes[nodes.length - 1];
  for (let i = 0, k = 0; i < n; i++) {
    const s = Math.min(L0, i * step);
    if (s <= first.s) {
      y[i] = first.h;
      continue;
    }
    if (s >= last.s) {
      y[i] = last.h;
      continue;
    }
    while (k + 2 < nodes.length && s > nodes[k + 1].s) k++;
    y[i] = rope(nodes[k], nodes[k + 1], s);
  }
  // The sheave train bends the rope over its own length: a parabola between the two tangents.
  const R = Math.max(step * 1.5, spec.train);
  for (let q = 0; q < nodes.length; q++) {
    const c = nodes[q];
    const si = q === 0 ? 0 : slopesAt(nodes, q, -1, curve);
    const so = q === nodes.length - 1 ? 0 : slopesAt(nodes, q, 1, curve);
    for (let i = at(c.s - R); i <= at(c.s + R); i++) {
      const e = i * step - c.s;
      if (Math.abs(e) > R) continue;
      y[i] = c.h + ((so - si) / (4 * R)) * (e + R) * (e + R) + si * e;
    }
  }
  for (let i = 0; i < n; i++) slope[i] = (y[Math.min(n - 1, i + 1)] - y[Math.max(0, i - 1)]) / ((Math.min(n - 1, i + 1) - Math.max(0, i - 1)) * step);

  // Where the hill rises right in front of a station, its platform goes up instead of the line.
  if (spec.clear > 2.5 && again) {
    const short = [0, 0];
    for (let i = at(T); i <= at(L0 - T); i++) {
      const s = i * step;
      const e = Math.min(s, L0 - s) - T;
      if (e < 40) short[s < L0 / 2 ? 0 : 1] = Math.max(short[s < L0 / 2 ? 0 : 1], ground[i] + spec.drop + 0.1 - y[i]);
    }
    if (short[0] > 0 || short[1] > 0) return solveProfile(l, terrain, buildings, site, halls, under, [Math.min(3, lift[0] + short[0]), Math.min(3, lift[1] + short[1])], again - 1);
  }

  const towers: Tower[] = [];
  let maxBreak = 0;
  let longest = 0;
  for (let i = 0; i < nodes.length; i++) {
    if (i) longest = Math.max(longest, nodes[i].s - nodes[i - 1].s);
    if (i === 0 || i === nodes.length - 1) continue;
    const [si, so] = slopes(i);
    maxBreak = Math.max(maxBreak, Math.abs(Math.atan(si) - Math.atan(so)));
    const k = at(nodes[i].s);
    towers.push({
      s: nodes[i].s, x: px[k], z: pz[k], ground: terrain.height(px[k], pz[k]), rope: y[k], dx: dx[k], dz: dz[k],
      in: si, out: so, hold: si - so < 0, number: i,
    });
  }
  const guides: Tower[] = [];
  if (!spec.detachable && spec.type !== 'cable_car')
    for (const i of [0, nodes.length - 1]) {
      const k = at(nodes[i].s);
      const si = i ? slopesAt(nodes, i, -1, curve) : 0;
      const so = i ? 0 : slopesAt(nodes, i, 1, curve);
      guides.push({ s: nodes[i].s, x: px[k], z: pz[k], ground: terrain.height(px[k], pz[k]), rope: y[k], dx: dx[k], dz: dz[k], in: si, out: so, hold: si < so, number: 0 });
    }
  let minClear = Infinity;
  const run = spec.type === 'cable_car' ? 90 : 26;
  for (let i = at(first.s + run); i <= at(last.s - run); i++) minClear = Math.min(minClear, y[i] - spec.drop - ground[i]);
  return { lift: l, spec, length: L0, towers, guides, y0, y1, step, y, slope, px, pz, dx, dz, minClear, maxBreak, longestSpan: longest };
}

function slopesAt(nodes: Node[], i: number, side: 1 | -1, curve: number): number {
  const a = nodes[Math.min(i, i + side)];
  const b = nodes[Math.max(i, i + side)];
  const L = b.s - a.s;
  return (b.h - a.h) / L + (side < 0 ? 1 : -1) * (curve / 2) * L;
}
