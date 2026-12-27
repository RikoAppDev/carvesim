import type { ResortMeta, SurfaceSample, TerrainSampler } from '../core/types';
import { inZone, stationZones, type StationZone } from '../lifts/layout';
import type { Terrain } from '../world/terrain';

const DEG = 180 / Math.PI;
/** Ground steeper than this is no place for a line, degrees. */
export const LINE_SLOPE = 42;
/** Free width of a freeride line on each side of its centre, metres. */
export const LINE_HALF = 6;
/** Free ground on each side that a line looks for: the turns of a leisure skier drift this far off its centre, metres. */
const ROOM = 22;
/** A line this close to a groomed run is no freeride, metres. */
const ASIDE = 28;
/** Length that a line must have before it may end anywhere else than on gentle ground, metres. */
export const LINE_LENGTH = 300;
/** Slope on which a freeride line may start, degrees. */
export const START_SLOPE: readonly [number, number] = [20, 38];
/** Largest angle between the wanted direction of a face and the line that is found, radians. */
export const FACE = 1.15;
/** Free ground straight on from the end of a line, metres. */
export const RUN_OUT = 45;
/** Slope up to which a shaken skier is happy to stand, degrees. */
const EASY = 20;
/** Share of bare rock from which a place counts as rock. */
export const ROCK = 0.05;

/** The mountain as a person on it meets it. */
export interface Site {
  terrain: Terrain;
  /** Snow surface including the levelled snow of the stations. */
  ground: TerrainSampler;
  /** Overlap of a circle with something solid, or null. */
  solid(x: number, z: number, radius: number): { nx: number; nz: number; depth: number } | null;
}

/** Where a skier stands before the first key: at rest, looking at `aim`. */
export interface Start {
  x: number;
  z: number;
  /** Direction of the skis. */
  heading: number;
  /** Direction of the view, along the way down. */
  aim: number;
  /** The freeride line from here, x, z pairs; empty on a run. */
  line: number[];
}

const surf: SurfaceSample = { h: 0, nx: 0, ny: 1, nz: 0 };
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

/** Slope of the snow in degrees. */
export function slopeAt(ground: TerrainSampler, x: number, z: number): number {
  return Math.acos(Math.min(1, ground.surface(x, z, surf).ny)) * DEG;
}

/** Heading of a skier who stands at rest: across the slope, on the side that is nearer to `toward`; on the flat straight at it. */
export function across(ground: TerrainSampler, x: number, z: number, toward: number): number {
  ground.surface(x, z, surf);
  if (surf.ny > 0.9997) return wrap(toward);
  const side = Math.atan2(surf.nx, -surf.nz) + Math.PI / 2;
  return wrap(Math.cos(toward - side) >= 0 ? side : side + Math.PI);
}

/** Whether skis of 1.8 m can lie at a place across the slope, with room for the skier beside them. */
export function roomForSkis(site: Site, x: number, z: number, heading: number): boolean {
  for (const s of [-0.8, 0, 0.8]) if (site.solid(x + Math.sin(heading) * s, z - Math.cos(heading) * s, 0.4)) return false;
  return true;
}

/** Whether a point lies on the track of a drag lift or a magic carpet, or at the end of any lift. */
export function onLift(meta: ResortMeta, x: number, z: number, clear: number): boolean {
  for (const l of meta.lifts) {
    const p = l.line;
    const n = p.length;
    const low = l.type === 'drag_lift' || l.type === 'magic_carpet';
    if (Math.hypot(p[0] - x, p[1] - z) < clear * 1.5 || Math.hypot(p[n - 2] - x, p[n - 1] - z) < clear * 1.5) return true;
    if (!low) continue;
    for (let i = 0; i + 3 < n; i += 2) {
      const ex = p[i + 2] - p[i];
      const ez = p[i + 3] - p[i + 1];
      const t = Math.max(0, Math.min(1, ((x - p[i]) * ex + (z - p[i + 1]) * ez) / (ex * ex + ez * ez || 1)));
      if (Math.hypot(x - p[i] - t * ex, z - p[i + 1] - t * ez) < clear) return true;
    }
  }
  return false;
}

const zones = new WeakMap<ResortMeta, StationZone[]>();
/** Stations of the lifts of a resort. */
export function stationsOf(meta: ResortMeta): StationZone[] {
  let z = zones.get(meta);
  if (!z) zones.set(meta, (z = stationZones({ meta })));
  return z;
}

/** Whether a point lies in a station or within `margin` metres of it. */
export function inStation(meta: ResortMeta, x: number, z: number, margin: number): boolean {
  return stationsOf(meta).some((s) => inZone(s, x, z, margin));
}

/** Nearest place to `x`, `z` where a skier can stand with a free view: nothing solid within `clear`, no rock, not steeper than `maxSlope`. */
export function freeSpot(site: Site, x: number, z: number, clear = 1.6, maxSlope = 36, within = 70): { x: number; z: number } | null {
  const good = (px: number, pz: number) =>
    !site.solid(px, pz, clear) && slopeAt(site.ground, px, pz) <= maxSlope && site.terrain.rock(px, pz) < 0.3 && site.terrain.borderDistance(px, pz) > 20 && !onLift(site.terrain.meta, px, pz, 5) && !inStation(site.terrain.meta, px, pz, 4);
  if (site.terrain.borderDistance(x, z) < 20 - within) return null;
  if (good(x, z)) return { x, z };
  for (let r = 0.5; r <= within; r += r < 4 ? 0.5 : 1) {
    const n = Math.max(8, Math.ceil((r * 2 * Math.PI) / 0.9));
    for (let k = 0; k < n; k++) {
      /* Downhill places first: a skier who has fallen ends up lower, not higher. */
      const a = (k % 2 ? (k + 1) >> 1 : -(k >> 1)) * ((2 * Math.PI) / n);
      site.ground.surface(x, z, surf);
      const down = Math.atan2(surf.nx, -surf.nz);
      const px = x + Math.sin(down + a) * r;
      const pz = z - Math.cos(down + a) * r;
      if (good(px, pz)) return { x: px, z: pz };
    }
  }
  return null;
}

/** Whether something solid stands between two places. A body that already leans against it may still move away from it. */
function barred(site: Site, ax: number, az: number, bx: number, bz: number): boolean {
  const deep = (x: number, z: number) => site.solid(x, z, 0.12)?.depth ?? 0;
  const most = deep(ax, az) + 0.02;
  const n = Math.ceil(Math.hypot(bx - ax, bz - az) / 0.08);
  for (let i = 1; i <= n; i++) if (deep(ax + ((bx - ax) * i) / n, az + ((bz - az) * i) / n) > most) return true;
  return false;
}

/**
 * Where a skier who has fallen gets up: the nearest place without a trunk in the way of the skis or in front of the face.
 * `from` is the place where the body lies; nobody gets up on the other side of the tree that stopped them.
 */
export function standingRoom(site: Site, x: number, z: number, heading: number, from?: { x: number; z: number }): { x: number; z: number; heading: number } | null {
  const fits = (px: number, pz: number, a: number) =>
    !site.solid(px, pz, 0.5) && roomForSkis(site, px, pz, a) && !site.solid(px + Math.sin(a) * 1.6, pz - Math.cos(a) * 1.6, 0.35);
  for (let r = 0; r <= 6; r += 0.4) {
    const n = r === 0 ? 1 : Math.ceil(r * 7);
    for (let k = 0; k < n; k++) {
      const a = (k / n) * 2 * Math.PI;
      const px = x + Math.sin(a) * r;
      const pz = z - Math.cos(a) * r;
      if (site.solid(px, pz, 0.5) || (from && barred(site, from.x, from.z, px, pz))) continue;
      const own = across(site.ground, px, pz, heading);
      if (fits(px, pz, own)) return { x: px, z: pz, heading: own };
      if (fits(px, pz, wrap(own + Math.PI))) return { x: px, z: pz, heading: wrap(own + Math.PI) };
    }
  }
  return from ? standingRoom(site, x, z, heading) : null;
}

/** Metres by which the ground rises over the first `d` metres in a direction. */
function rise(ground: TerrainSampler, x: number, z: number, heading: number, d: number): number {
  return ground.height(x + Math.sin(heading) * d, z - Math.cos(heading) * d) - ground.height(x, z);
}

/** The view down from a place: the wanted direction if the ground falls that way, else along a run that passes, else down the slope. */
function viewDown(site: Site, x: number, z: number, toward?: number): number {
  const { ground } = site;
  const falls = (a: number) => rise(ground, x, z, a, 20) < -0.4 && rise(ground, x, z, a, 40) < -1.5;
  if (toward !== undefined && falls(toward)) return toward;
  let best: number | null = null;
  let near = 70;
  if (toward !== undefined)
    for (const { line } of site.terrain.meta.pistes)
      for (let i = 0; i + 1 < line.length; i += 2) {
        const d = Math.hypot(line[i] - x, line[i + 1] - z);
        if (d >= near) continue;
        let k = i;
        while (k + 3 < line.length && Math.hypot(line[k] - x, line[k + 1] - z) < 45) k += 2;
        const a = Math.atan2(line[k] - x, -(line[k + 1] - z));
        if (!falls(a)) continue;
        near = d;
        best = a;
      }
  if (best !== null) return best;
  ground.surface(x, z, surf);
  return Math.atan2(surf.nx, -surf.nz);
}

/** Start of a session or a jump on the map: a safe place at or next to the wanted one, or the nearest groomed start when there is none, as outside the resort. */
export function startAt(site: Site, x: number, z: number, toward?: number, line?: number[]): Start {
  let p: { x: number; z: number } | null = line?.length ? { x, z } : freeSpot(site, x, z);
  if (!p) {
    const s = nearestSafeStart(site, x, z);
    toward = s.heading;
    p = freeSpot(site, s.x, s.z) ?? s;
  }
  /* Direction to the place that lies `far` metres away on the line. */
  const along = (far: number) => {
    if (!line || line.length < 4) return viewDown(site, p.x, p.z, toward);
    let i = 2;
    while (i < line.length - 2 && Math.hypot(line[i] - p.x, line[i + 1] - p.z) < far) i += 2;
    return Math.atan2(line[i] - p.x, -(line[i + 1] - p.z));
  };
  return { x: p.x, z: p.z, heading: across(site.ground, p.x, p.z, along(70)), aim: along(25), line: line ?? [] };
}

/** The start of the list that belongs to a point of the map. */
export function spawnNear(meta: ResortMeta, x: number, z: number): ResortMeta['spawns'][number] | null {
  return meta.spawns.find((s) => Math.hypot(s.x - x, s.z - z) < 3) ?? null;
}

/** The start on a groomed run that is nearest to a point, as the crow flies; a steep one only when there is no other. */
export function nearestSafeStart(site: Site, x: number, z: number): ResortMeta['spawns'][number] {
  const { meta } = site.terrain;
  let best = meta.spawns[0];
  let bd = Infinity;
  for (const s of meta.spawns) {
    if ((s.kind !== 'piste' && s.kind !== 'school') || site.terrain.pisteDistance(s.x, s.z) < 1) continue;
    const d = Math.hypot(s.x - x, s.z - z) + (slopeAt(site.ground, s.x, s.z) > EASY ? 1e5 : 0);
    if (d < bd) {
      bd = d;
      best = s;
    }
  }
  return best;
}

/* ------------------------------------------------------------- freeride lines */

const CELL = 2;
/** Steps of the search: eight directions and the knight's moves between them. */
const MOVES: readonly [number, number][] = [
  [1, 0], [0, 1], [-1, 0], [0, -1], [1, 1], [-1, 1], [-1, -1], [1, -1],
  [2, 1], [1, 2], [-1, 2], [-2, 1], [-2, -1], [-1, -2], [1, -2], [2, -1],
];

export interface Freeride {
  x: number;
  z: number;
  /** Slope at the start, degrees. */
  slope: number;
  /** x, z pairs about 6 m apart, from the start downwards. */
  line: number[];
  /** Length along the snow, metres. */
  length: number;
  /** Distance of the start from the wanted place, metres. */
  moved: number;
}

/**
 * The best freeride descent that starts near a place. Every point of the line has LINE_HALF metres of free snow on each
 * side: no drawn rock, no trees, nothing steeper than LINE_SLOPE. It follows the fall line where the ground allows it and ends
 * on gentle ground, on a run, or after LINE_LENGTH metres at the earliest. `face` is the heading in which the wanted face falls:
 * the north face of a mountain is not replaced by its gentler southern side. The nearest line that `accept`
 * agrees to is taken.
 */
export function findFreeride(site: Site, wx: number, wz: number, face: number | null = null, within = 260, reach = 420, accept?: (line: number[], length: number) => boolean): Freeride | null {
  const { terrain, ground } = site;
  const half = Math.ceil((within + reach) / CELL);
  const n = 2 * half + 1;
  const X = (i: number) => wx + (i - half) * CELL;
  const h = new Float32Array(n * n).fill(NaN);
  const gx = new Float32Array(n * n);
  const gz = new Float32Array(n * n);
  /* 0 closed, 1 open snow, 2 gentle ground or run. */
  const open = new Uint8Array(n * n);
  /** 1 close to a groomed run. */
  const beside = new Uint8Array(n * n);
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const x = X(i);
      const z = wz + (j - half) * CELL;
      if (terrain.borderDistance(x, z) < 30) continue;
      const o = j * n + i;
      ground.surface(x, z, surf);
      h[o] = surf.h;
      gx[o] = -surf.nx / surf.ny;
      gz[o] = -surf.nz / surf.ny;
      const slope = Math.acos(Math.min(1, surf.ny)) * DEG;
      if (slope > LINE_SLOPE - 1.5) continue;
      if (terrain.rock(x, z) > ROCK * 0.6) continue;
      if (site.solid(x, z, 1.1)) continue;
      const run = terrain.pisteDistance(x, z);
      if (run > -ASIDE) beside[o] = 1;
      open[o] = slope < 13 || (slope < 24 && run > 2) ? 2 : 1;
    }
  }
  /* Cells with a free corridor around them: distance to the next closed cell in two sweeps. */
  const far = new Float32Array(n * n);
  const lap = (o: number, k: number, d: number) => {
    if (far[k] + d < far[o]) far[o] = far[k] + d;
  };
  for (let o = 0; o < n * n; o++) far[o] = open[o] ? 99 : 0;
  for (let j = 1; j < n - 1; j++)
    for (let i = 1; i < n - 1; i++) {
      const o = j * n + i;
      lap(o, o - 1, CELL);
      lap(o, o - n, CELL);
      lap(o, o - n - 1, CELL * Math.SQRT2);
      lap(o, o - n + 1, CELL * Math.SQRT2);
    }
  for (let j = n - 2; j > 0; j--)
    for (let i = n - 2; i > 0; i--) {
      const o = j * n + i;
      lap(o, o + 1, CELL);
      lap(o, o + n, CELL);
      lap(o, o + n + 1, CELL * Math.SQRT2);
      lap(o, o + n - 1, CELL * Math.SQRT2);
    }
  const free = LINE_HALF + 2;
  /* From the bottom up: the best way on from every cell. */
  const order: number[] = [];
  for (let o = 0; o < n * n; o++) if (far[o] >= free) order.push(o);
  order.sort((a, b) => h[a] - h[b]);
  const value = new Float32Array(n * n);
  const length = new Float32Array(n * n);
  const next = new Int32Array(n * n).fill(-1);
  const ends = new Uint8Array(n * n);
  for (const o of order) {
    if (open[o] === 2) ends[o] = 1;
    const s = Math.hypot(gx[o], gz[o]);
    if (s < 0.03) continue;
    for (const [di, dj] of MOVES) {
      const k = o + dj * n + di;
      if (k < 0 || k >= n * n || far[k] < free) continue;
      const flat = Math.hypot(di, dj) * CELL;
      const drop = h[o] - h[k];
      if (drop < flat * 0.06 || drop > flat * 0.9) continue;
      const along = -(di * gx[o] + dj * gz[o]) / (Math.hypot(di, dj) * s);
      if (along < 0.6) continue;
      const l = Math.hypot(flat, drop);
      /*
       * Down the middle of open slopes rather than along the edge of a wood, and down the fall line: on a steep traverse
       * every turn carries the skier off the line.
       */
      const traverse = Math.max(0, 0.96 - along) * Math.min(1, s / 0.35) * (4 + 6 * Math.max(0, 1 - far[k] / ROOM));
      const v = value[k] + l * (along ** 3 * Math.min(1, 0.25 + far[k] / 24) - traverse - 0.9 * Math.max(0, 1 - far[k] / ROOM) - 0.6 * beside[k]) + (ends[k] ? 0 : -2);
      if (next[o] < 0 || v > value[o]) {
        value[o] = v;
        length[o] = length[k] + l;
        next[o] = k;
        ends[o] = ends[k] || open[o] === 2 ? 1 : 0;
      }
    }
  }
  const room = (o: number, over: number) => {
    let r = Infinity;
    for (let k = o; k >= 0 && length[o] - length[k] < over; k = next[k]) r = Math.min(r, far[k]);
    return r;
  };
  /* Free width that is missing; it counts more over the first turns, before the skier has found the rhythm. */
  const narrow = (o: number) => Math.max(0, 16 - room(o, 70)) + Math.max(0, ROOM - room(o, LINE_LENGTH));
  /* Metres beside a groomed run on the first part of the way. */
  const tame = (o: number) => {
    let sum = 0;
    for (let k = o; next[k] >= 0 && length[o] - length[k] < 200; k = next[k]) if (beside[k]) sum += length[k] - length[next[k]];
    return sum;
  };
  /* Angle between the wanted face and the way over the first 140 m. */
  const astray = (o: number) => {
    if (face === null) return 0;
    let k = o;
    while (next[k] >= 0 && length[o] - length[k] < 140) k = next[k];
    return Math.abs(wrap(Math.atan2((k % n) - (o % n), -(Math.floor(k / n) - Math.floor(o / n))) - face));
  };
  const starts: { o: number; score: number }[] = [];
  for (const o of order) {
    const i = o % n;
    const j = (o - i) / n;
    const d = Math.hypot(i - half, j - half) * CELL;
    if (d > within || open[o] !== 1) continue;
    if (length[o] < (ends[o] ? 170 : LINE_LENGTH + 25)) continue;
    const slope = Math.atan(Math.hypot(gx[o], gz[o])) * DEG;
    if (slope < START_SLOPE[0] + 1 || slope > START_SLOPE[1] - 2) continue;
    if (beside[o]) continue;
    const off = astray(o);
    if (off > FACE) continue;
    starts.push({ o, score: d + Math.abs(slope - 29) - 0.1 * Math.min(600, length[o]) - (ends[o] ? 120 : 0) - 0.35 * Math.min(300, value[o]) + 8 * narrow(o) + 25 * off + 0.8 * tame(o) });
  }
  starts.sort((a, b) => a.score - b.score);
  const pick = (out: number): Freeride | null => {
    for (let c = 0; c < starts.length; c += 1 + (c >> 2)) {
      const raw: number[] = [];
      let total = 0;
      for (let o = starts[c].o; o >= 0; o = next[o]) {
        const i = o % n;
        raw.push(X(i), wz + ((o - i) / n - half) * CELL);
        const k = next[o];
        if (total > LINE_LENGTH && open[o] === 2) break;
        if (k >= 0) total += length[o] - length[k];
      }
      const line = smooth(raw, 6);
      if (lineFaults(site, line, Infinity).length || lineFaults(site, runOut(line, out), Infinity).length) continue;
      const long = lineLength(ground, line);
      if (accept && !accept(line, long)) continue;
      return { x: line[0], z: line[1], line, slope: slopeAt(ground, line[0], line[1]), length: long, moved: Math.hypot(line[0] - wx, line[1] - wz) };
    }
    return null;
  };
  /* A line without a free run-out only where the mountain has no other. */
  return pick(RUN_OUT) ?? pick(0);
}

/** What lies straight on from the end of a line. */
export function runOut(line: number[], length = RUN_OUT): number[] {
  const n = line.length;
  if (n < 8 || !length) return [];
  const dx = line[n - 2] - line[n - 8];
  const dz = line[n - 1] - line[n - 7];
  const l = Math.hypot(dx, dz) || 1;
  return [line[n - 2], line[n - 1], line[n - 2] + (dx / l) * length, line[n - 1] + (dz / l) * length];
}

/** Rounds a path of raster steps and spaces its points evenly. */
export function smooth(raw: number[], spacing: number): number[] {
  let p = raw;
  for (let r = 0; r < 5; r++) {
    const q = p.slice();
    for (let i = 2; i < p.length - 2; i++) q[i] = p[i] * 0.5 + (p[i - 2] + p[i + 2]) * 0.25;
    p = q;
  }
  const out = [p[0], p[1]];
  let need = spacing;
  for (let i = 2; i < p.length; i += 2) {
    let ax = p[i - 2];
    let az = p[i - 1];
    let l = Math.hypot(p[i] - ax, p[i + 1] - az);
    while (l >= need && l > 0) {
      const t = need / l;
      ax += (p[i] - ax) * t;
      az += (p[i + 1] - az) * t;
      out.push(ax, az);
      l -= need;
      need = spacing;
    }
    need -= l;
  }
  if (Math.hypot(p[p.length - 2] - out[out.length - 2], p[p.length - 1] - out[out.length - 1]) > spacing * 0.3) out.push(p[p.length - 2], p[p.length - 1]);
  return out;
}

export function lineLength(ground: TerrainSampler, line: number[]): number {
  let l = 0;
  for (let i = 2; i < line.length; i += 2)
    l += Math.hypot(line[i] - line[i - 2], line[i + 1] - line[i - 1], ground.height(line[i], line[i + 1]) - ground.height(line[i - 2], line[i - 1]));
  return l;
}

/** Problems along a line in its first `limit` metres: rock, steep ground or something solid inside the corridor. */
export function lineFaults(site: Site, line: number[], limit = LINE_LENGTH): string[] {
  const out: string[] = [];
  let at = 0;
  for (let i = 0; i + 3 < line.length && at < limit; i += 2) {
    const dx = line[i + 2] - line[i];
    const dz = line[i + 3] - line[i + 1];
    const l = Math.hypot(dx, dz) || 1;
    for (let s = 0; s < l; s += 1.5) {
      for (const q of [-LINE_HALF, -3, 0, 3, LINE_HALF]) {
        const x = line[i] + (dx * s - dz * q) / l;
        const z = line[i + 1] + (dz * s + dx * q) / l;
        const slope = slopeAt(site.ground, x, z);
        const where = `${(at + s).toFixed(0)} m, ${q} m aside`;
        if (slope > LINE_SLOPE) out.push(`${slope.toFixed(0)} degrees at ${where}`);
        if (site.terrain.rock(x, z) > 0.3) out.push(`rock at ${where}`);
        if (site.solid(x, z, 0.3)) out.push(`obstacle at ${where}`);
      }
    }
    at += l;
  }
  return out;
}
