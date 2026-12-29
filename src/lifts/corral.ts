import type { LiftType } from '../core/types';
import { hypot2 } from './hypot';
import type { StationZone } from './layout';
import { boardAt, type LiftSpec } from './profile';
import { GONDOLA_HALL, TRAM_HALL } from './structures';

/** People walk or glide from the gate to the carrier at this pace, with these ramps, m/s and m/s2. */
export const PACE = 1.45;
export const SPEED_UP = 1.5;
export const SLOW_DOWN = 1.3;
/** Rows between two people who stand on skis: 1.7 m of ski and a little air. On foot they stand closer. */
const PITCH_SKIS = 1.95;
const PITCH_FOOT = 1.25;
/** Seconds by which the one on the far seat arrives after his neighbour. In a bend side by side the ski tips would cross. */
export const LAG = 0.38;
/** Seconds in which somebody covers the last ski length to his place. Until then the row before has to be seated. */
const CLOSE = 1.9;
/** Nobody should have to wait for more carriers than come in this time, seconds. */
const LONGEST = 34;
const MOST = 25;

/** A fence rail between two points of the station frame: a along the line, b towards the loading side. */
export interface Rail2 {
  a0: number;
  b0: number;
  a1: number;
  b1: number;
}

/** Ground plan of the queue at a bottom station, in the frame of the station. */
export interface Corral {
  kind: LiftType;
  x: number;
  z: number;
  dx: number;
  dz: number;
  /** Place of the first person of every lane; a fast lane comes last. */
  gates: { a: number; b: number }[];
  /** Index of the fast lane or -1. */
  fast: number;
  /** Direction of travel in the lanes. */
  ua: number;
  ub: number;
  between: number;
  pitch: number;
  rows: number;
  /** Most people in the line, without the fast lane. */
  room: number;
  /** Length of the outer fences, of the short ones between the lanes and of the one along the fast lane, from the gate. */
  fence: number;
  inner: number;
  /** Where the seats pick people up, one per seat; for cabins only the door. */
  places: { a: number; b: number }[];
  /** Skis in the hand. */
  foot: boolean;
  /** Seconds that the last one of a row stands ready before the carrier comes. */
  ready: number;
  /** Distance between the two files in which people go through the door of a cabin, metres. */
  files: number;
  /** Arrivals of carriers, seconds; for cabins that wait, the time of a whole cycle. */
  period: number;
  seats: number;
  /** People who find a place to stand in a cabin besides the player. */
  spots: number;
}

/** People stand here in a cabin, to the right and to the back of its middle; the player has the aisle between them. */
const GONDOLA_SPOTS: readonly (readonly [number, number])[] = [
  [0.62, -0.86], [-0.62, 0.86], [0.62, 0.86], [-0.62, -0.86], [0.64, 0], [-0.64, 0], [0.64, -0.43], [-0.64, 0.43], [0.64, 0.43], [-0.64, -0.43],
];
/** The larger ones have several of these groups. */
const GROUP: readonly (readonly [number, number])[] = [[0.6, -0.7], [-0.6, -0.7], [0.6, 0.72], [-0.6, 0.72], [0.62, 0.02], [-0.62, 0.02]];
const GROUPS = { cable_car: 4, funicular: 3 } as const;

export function cabinSpots(type: string): number {
  return type === 'gondola' ? GONDOLA_SPOTS.length : GROUP.length * GROUPS[type as keyof typeof GROUPS];
}

export function cabinSpot(type: string, place: number, out: { x: number; z: number }): void {
  const group = type === 'gondola' ? GONDOLA_SPOTS : GROUP;
  const [x, z] = group[place % group.length];
  const far = type === 'gondola' ? 0 : Math.floor(place / group.length);
  out.x = x - far * 0.55;
  out.z = z + far * 1.4;
}

/** Time to cover `len` metres from rest to rest. */
export function walkTime(len: number): number {
  const ramps = (PACE * PACE) / 2 / SPEED_UP + (PACE * PACE) / 2 / SLOW_DOWN;
  if (len >= ramps) return (len - ramps) / PACE + PACE / SPEED_UP + PACE / SLOW_DOWN;
  const v = Math.sqrt((2 * len * SPEED_UP * SLOW_DOWN) / (SPEED_UP + SLOW_DOWN));
  return v / SPEED_UP + v / SLOW_DOWN;
}

/** The same for somebody who already moves at `v`. */
export function timeLeft(len: number, v: number): number {
  if (v * v >= 2 * SLOW_DOWN * len) return v > 0 ? (2 * len) / v : 0;
  const peak = Math.min(Math.max(v, PACE), Math.sqrt((2 * len * SPEED_UP * SLOW_DOWN + SLOW_DOWN * v * v) / (SPEED_UP + SLOW_DOWN)));
  const ramps = (peak * peak - v * v) / 2 / SPEED_UP + (peak * peak) / 2 / SLOW_DOWN;
  return (peak - v) / SPEED_UP + peak / SLOW_DOWN + Math.max(0, len - ramps) / peak;
}

/** Main lifts have a second entrance for single skiers and ski schools. */
export const hasFastLane = (spec: LiftSpec, length: number) => spec.type === 'chair_lift' && spec.detachable && (spec.seats === 4 || spec.seats === 6) && length > 900;

export function makeCorral(z: StationZone, period: number, length: number): Corral {
  const { spec } = z;
  const n = spec.seats;
  const g = spec.gauge / 2;
  const c: Corral = {
    kind: spec.type, x: z.x, z: z.z, dx: z.dx, dz: z.dz, gates: [], fast: -1, ua: 0, ub: -1, between: 1, pitch: PITCH_SKIS, rows: 6, room: MOST, fence: 0, inner: 1,
    places: [], foot: false, ready: 1.4, files: 0, period, seats: n, spots: 0,
  };
  const board = boardAt(spec);
  if (spec.type === 'chair_lift' || spec.type === 'drag_lift') {
    const chair = spec.type === 'chair_lift';
    const wide = chair ? 0.5 * n + 0.45 : 0;
    const off = chair ? g + Math.max(4.4, wide / 2 + 3.2) : g + 3.4;
    const a = chair ? board : board - 2.1;
    c.between = n <= 4 ? 1 : n <= 6 ? 0.95 : 0.9;
    const seats = chair ? n : Math.min(2, n);
    c.seats = seats;
    for (let k = 0; k < seats; k++) {
      c.gates.push({ a: a - 1.4 - k * c.between, b: off });
      c.places.push({ a, b: chair ? g + ((seats - 1) / 2 - k) * 0.5 : seats > 1 ? g + 0.3 - 0.6 * k : g });
    }
    if (hasFastLane(spec, length)) {
      c.fast = seats;
      c.gates.push({ a: a - 1.4 - seats * c.between - 0.15, b: off });
    }
    // Everybody has to be out of the way of the chair that comes for them, but not on the skis of the row before.
    const last = c.gates[c.gates.length - 1].a;
    const clear = (a - last + 1.1) / spec.slow - (a - last) / PACE;
    c.ready = Math.max(chair ? 1.6 : 1.2, Math.min(clear, period - CLOSE - LAG * (c.gates.length - 1)));
  } else if (spec.type === 'magic_carpet') {
    c.gates.push({ a: -1.4, b: 0 });
    c.places.push({ a: 0.6, b: 0 });
    c.ua = 1;
    c.ub = 0;
    c.ready = 0;
    c.inner = 0;
  } else {
    c.foot = true;
    c.spots = Math.min(n, cabinSpots(spec.type));
    c.pitch = PITCH_FOOT;
    c.inner = 0;
    c.ready = 0;
    const gondola = spec.type === 'gondola';
    const tram = spec.type === 'cable_car';
    const lanes = gondola ? 4 : tram ? 5 : 6;
    const half = gondola ? 1 : tram ? 1.75 : 1.25;
    const door = gondola ? board + 1.1 : tram ? 7.5 : 8.5;
    const off = !gondola && !tram ? 2.9 : z.enclosed ? (tram ? TRAM_HALL.w : GONDOLA_HALL.w) + 1.5 : g + 4.6;
    for (let k = 0; k < lanes; k++) c.gates.push({ a: door + ((lanes - 1) / 2 - k) * c.between, b: off });
    c.places.push({ a: gondola ? board : door, b: g + half + 0.3 });
    c.files = gondola ? 0.75 : 1;
    // The next cabin or two have to take everybody and the player.
    c.room = Math.min(MOST, gondola ? Math.max(1, Math.floor((LONGEST - 6) / period)) * Math.min(n, c.spots + 1) - 1 : lanes * (tram ? 5 : 3));
    c.rows = Math.max(2, Math.ceil(c.room / lanes));
  }
  const lanes = c.fast >= 0 ? c.gates.length - 1 : c.gates.length;
  if (!c.foot) {
    const rows = Math.max(1, Math.min(6, Math.ceil(MOST / lanes), Math.floor(LONGEST / period) - 1));
    c.rows = Math.max(2, rows);
    c.room = Math.min(MOST, rows * lanes);
  }
  c.fence = c.kind === 'funicular' || c.kind === 'magic_carpet' ? 0 : c.rows * c.pitch + 0.4;
  return c;
}

/** Place of the seat that a lane feeds. The fast lane fills the seat on the far side, before its own lane. */
export const placeOf = (c: Corral, lane: number) => (c.places.length === 1 ? 0 : lane === c.fast ? c.places.length - 1 : lane);

/** Offset of the door point for people of a lane: two files, the front lanes in the front one. */
export const fileOf = (c: Corral, lane: number) => (c.files ? (lane < c.gates.length / 2 ? 0.5 : -0.5) * c.files : 0);

export interface Spot {
  a: number;
  b: number;
  ha: number;
  hb: number;
}

const BEND = 1.1;
const PARTS = 20;

/**
 * Way to the door of a cabin: out of the lane and straight in through the door, an S over the depth `db` with the offset `da`.
 * Returns its length, or with `s` the share of the depth that is reached after `s` metres.
 */
function toDoor(da: number, db: number, s = Infinity): number {
  let way = 0;
  let last = 0;
  for (let k = 1; k <= PARTS; k++) {
    const t = k / PARTS;
    const x = da * t * t * (3 - 2 * t);
    const d = hypot2(x - last, db / PARTS);
    if (way + d >= s) return (k - 1 + (s - way) / d) / PARTS;
    way += d;
    last = x;
  }
  return s === Infinity ? way : 1;
}

/** Length of the way from a gate to a place. `door`: the cabin has moved on by so many metres. */
export function wayLength(c: Corral, lane: number, place: number, door = 0): number {
  const g = c.gates[lane];
  const e = c.places[place];
  if (c.ua) return hypot2(e.a - g.a, e.b - g.b);
  if (c.foot) return toDoor(e.a + fileOf(c, lane) + door - g.a, g.b - e.b);
  const r = Math.min(BEND, e.a - g.a, g.b - e.b);
  return g.b - e.b - r + (Math.PI / 2) * r + (e.a - g.a - r);
}

/** Point of that way: straight in through the gate, then in one bend into the direction of travel. */
export function wayAt(c: Corral, lane: number, place: number, s: number, door: number, out: Spot): Spot {
  const g = c.gates[lane];
  const e = c.places[place];
  if (s <= 0 || c.ua) {
    out.a = g.a + c.ua * s;
    out.b = g.b + c.ub * s;
    out.ha = c.ua;
    out.hb = c.ub;
    return out;
  }
  if (c.foot) {
    const da = e.a + fileOf(c, lane) + door - g.a;
    const db = g.b - e.b;
    const t = toDoor(da, db, s);
    out.a = g.a + da * t * t * (3 - 2 * t);
    out.b = g.b - db * t;
    const ha = da * 6 * t * (1 - t);
    const k = hypot2(ha, db);
    out.ha = ha / k;
    out.hb = -db / k;
    return out;
  }
  const r = Math.min(BEND, e.a - g.a, g.b - e.b);
  const s1 = g.b - e.b - r;
  const s2 = s1 + (Math.PI / 2) * r;
  if (s <= s1) {
    out.a = g.a;
    out.b = g.b - s;
    out.ha = 0;
    out.hb = -1;
  } else if (s < s2) {
    const t = (s - s1) / r;
    out.a = g.a + r * (1 - Math.cos(t));
    out.b = e.b + r - r * Math.sin(t);
    out.ha = Math.sin(t);
    out.hb = -Math.cos(t);
  } else {
    out.a = g.a + r + (s - s2);
    out.b = e.b;
    out.ha = 1;
    out.hb = 0;
  }
  return out;
}

/** End of the fence along the fast lane, from the gate. The last row stands free of it and can still change over. */
export const divider = (c: Corral) => Math.max(c.inner, c.fence - 3.4);

/** End of the barrier between a lane and the one before it, from the gate; 0 where nothing stands between them. */
export const barrier = (c: Corral, lane: number) => (lane === c.fast ? divider(c) : c.inner);

/** Nearest place to the gate from which somebody can step over to the lane beside: the ski tips have to be free of the barrier. */
export function openFrom(c: Corral, lane: number, to: number): number {
  const end = barrier(c, Math.max(lane, to));
  return end ? end + 0.9 : 0;
}

/** All fences of a corral. Solid as drawn. */
export function corralFences(c: Corral): Rail2[] {
  if (!c.fence) return [];
  const out: Rail2[] = [];
  const at = (lane: number, side: number, from: number, to: number) => {
    const g = c.gates[lane];
    // Across the lanes: `side` runs against the lane number, along the line.
    out.push({ a0: g.a + side - c.ua * from, b0: g.b - c.ub * from, a1: g.a + side - c.ua * to, b1: g.b - c.ub * to });
  };
  const n = c.gates.length;
  const h = c.between / 2 + 0.12;
  at(0, h, -0.5, c.fence);
  at(n - 1, -h, -0.5, c.fence);
  for (let k = 1; k < n; k++) {
    const end = barrier(c, k);
    if (end) at(k, k === c.fast ? c.between / 2 + 0.07 : c.between / 2, k === c.fast ? -0.5 : 0.3, end);
  }
  return out;
}

/** Whether a point lies among the people of the line or on the last metres in front of it. */
export function inCorral(c: Corral, x: number, z: number): boolean {
  const a = (x - c.x) * c.dx + (z - c.z) * c.dz;
  const b = (z - c.z) * c.dx - (x - c.x) * c.dz;
  return c.gates.some((g) => {
    const along = (g.a - a) * c.ua + (g.b - b) * c.ub;
    return along > -3 && along < c.rows * c.pitch + 8 && Math.abs((a - g.a) * c.ub - (b - g.b) * c.ua) < 1.2;
  });
}

/** Depth of the levelled ground on the loading side, from the axis of the station. */
export function corralDepth(c: Corral): number {
  if (c.ua || c.kind === 'funicular') return 0;
  return c.gates[0].b + c.rows * c.pitch + 3;
}

/** Extent of the levelled ground along the line. */
export function corralSpan(c: Corral): [number, number] {
  let lo = Infinity;
  let hi = -Infinity;
  for (const g of c.gates) {
    lo = Math.min(lo, g.a);
    hi = Math.max(hi, g.a);
  }
  return [Math.min(-1, lo - 1.4), Math.max(9, hi + 1.4)];
}

/** Half the depth and half the width of the space that a seat row takes up. */
export const chairBox = (spec: LiftSpec) => ({ half: 0.25 * spec.seats + 0.22, deep: 0.38 });
