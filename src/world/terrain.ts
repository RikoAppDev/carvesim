import type {
  GridMeta,
  Resort,
  ResortMeta,
  SnowConditions,
  SnowSample,
  SurfaceSample,
  TerrainSampler,
} from '../core/types';
import { ByteGrid, TILE, type HeightGrid } from './grids';
import { drift, mogul, noise2, type NoiseSample } from './relief';
import { ROCK_SLOPE, rockShare } from './rock';

/** Width of the band at the core border in which the horizon grid takes over, metres. */
export const CORE_BLEND = 120;

/** World height of the upper forest edge: from the mapped trees, or from the latitude of the resort without them. */
export function treeLine(resort: Resort, terrain: Pick<Terrain, 'height'>): number {
  const t = resort.rasters.trees;
  if (t.length < 4 * 2000) return 1950 - 130 * (Math.abs(resort.meta.lat) - 46.6) - resort.meta.baseAltitude;
  const step = Math.max(1, Math.floor(t.length / 4 / 4000)) * 4;
  const h: number[] = [];
  for (let k = 0; k < t.length; k += step) h.push(terrain.height(t[k], t[k + 1]));
  h.sort((a, b) => a - b);
  return h[Math.floor(h.length * 0.95)];
}
/** The snow relief fades in over this distance from the core border, metres. */
export const RELIEF_FADE = 60;
/** Piste edge transition, metres outside and inside of the edge. */
export const EDGE_OUT = 2.5;
export const EDGE_IN = 1.5;

const smooth = (t: number) => t * t * (3 - 2 * t);
const clamp01 = (t: number) => (t < 0 ? 0 : t > 1 ? 1 : t);

interface Grad {
  v: number;
  dx: number;
  dz: number;
}

/** The nodes around a point. */
const NODES = new Float64Array(16);

/** Uniform cubic B-spline on a regular grid: C2, so contact forces stay free of grid kinks. */
export function bspline(data: Float32Array | HeightGrid, g: GridMeta, x: number, z: number, out: Grad): Grad {
  let fx = (x - g.x0) / g.cell;
  let fz = (z - g.z0) / g.cell;
  fx = fx < 1 ? 1 : fx > g.cols - 2.001 ? g.cols - 2.001 : fx;
  fz = fz < 1 ? 1 : fz > g.rows - 2.001 ? g.rows - 2.001 : fz;
  const ix = Math.floor(fx);
  const iz = Math.floor(fz);
  const tx = fx - ix;
  const tz = fz - iz;
  let base = 0;
  let unit = 1;
  if (data instanceof Float32Array)
    for (let k = 0, o = (iz - 1) * g.cols + ix - 1; k < 16; k += 4, o += g.cols) {
      NODES[k] = data[o];
      NODES[k + 1] = data[o + 1];
      NODES[k + 2] = data[o + 2];
      NODES[k + 3] = data[o + 3];
    }
  else {
    base = data.patch(ix, iz, NODES);
    unit = 0.001;
  }
  const tx2 = tx * tx;
  const tx3 = tx2 * tx;
  const ax0 = (1 - 3 * tx + 3 * tx2 - tx3) / 6;
  const ax1 = (4 - 6 * tx2 + 3 * tx3) / 6;
  const ax2 = (1 + 3 * tx + 3 * tx2 - 3 * tx3) / 6;
  const ax3 = tx3 / 6;
  const bx0 = -0.5 * (1 - 2 * tx + tx2);
  const bx1 = 0.5 * (3 * tx2 - 4 * tx);
  const bx2 = 0.5 * (1 + 2 * tx - 3 * tx2);
  const bx3 = 0.5 * tx2;
  const tz2 = tz * tz;
  const tz3 = tz2 * tz;
  let v = 0;
  let dx = 0;
  let dz = 0;
  for (let r = 0; r < 4; r++) {
    const p0 = NODES[r * 4];
    const p1 = NODES[r * 4 + 1];
    const p2 = NODES[r * 4 + 2];
    const p3 = NODES[r * 4 + 3];
    const row = ax0 * p0 + ax1 * p1 + ax2 * p2 + ax3 * p3;
    const drow = bx0 * p0 + bx1 * p1 + bx2 * p2 + bx3 * p3;
    let w: number;
    let dw: number;
    if (r === 0) {
      w = (1 - 3 * tz + 3 * tz2 - tz3) / 6;
      dw = -0.5 * (1 - 2 * tz + tz2);
    } else if (r === 1) {
      w = (4 - 6 * tz2 + 3 * tz3) / 6;
      dw = 0.5 * (3 * tz2 - 4 * tz);
    } else if (r === 2) {
      w = (1 + 3 * tz + 3 * tz2 - 3 * tz3) / 6;
      dw = 0.5 * (1 + 2 * tz - 3 * tz2);
    } else {
      w = tz3 / 6;
      dw = 0.5 * tz2;
    }
    v += w * row;
    dx += w * drow;
    dz += dw * row;
  }
  out.v = (base + v) * unit;
  out.dx = (dx * unit) / g.cell;
  out.dz = (dz * unit) / g.cell;
  return out;
}

/** Bilinear lookup of a byte raster with derivatives, in raw byte units. */
function bilinear(grid: ByteGrid, g: GridMeta, x: number, z: number, out: Grad): Grad {
  let fx = (x - g.x0) / g.cell;
  let fz = (z - g.z0) / g.cell;
  fx = fx < 0 ? 0 : fx > g.cols - 1.001 ? g.cols - 1.001 : fx;
  fz = fz < 0 ? 0 : fz > g.rows - 1.001 ? g.rows - 1.001 : fz;
  const ix = Math.floor(fx);
  const iz = Math.floor(fz);
  const tx = fx - ix;
  const tz = fz - iz;
  const u = ix % TILE;
  const w = iz % TILE;
  let a: number;
  let b: number;
  let c: number;
  let d: number;
  if (u < TILE - 1 && w < TILE - 1) {
    const t = grid.tile(ix, iz);
    if (t < 0) {
      out.v = -1 - t;
      out.dx = out.dz = 0;
      return out;
    }
    const { data } = grid;
    const o = t + w * TILE + u;
    a = data[o];
    b = data[o + 1];
    c = data[o + TILE];
    d = data[o + TILE + 1];
  } else {
    a = grid.at(ix, iz);
    b = grid.at(ix + 1, iz);
    c = grid.at(ix, iz + 1);
    d = grid.at(ix + 1, iz + 1);
  }
  const top = a + (b - a) * tx;
  const bot = c + (d - c) * tx;
  out.v = top + (bot - top) * tz;
  out.dx = ((b - a) * (1 - tz) + (d - c) * tz) / g.cell;
  out.dz = (bot - top) / g.cell;
  return out;
}

export const DEFAULT_SNOW: SnowConditions = { freshDepth: 0.35, temperature: -6, pisteHardness: 0.35 };

export class Terrain implements TerrainSampler {
  readonly meta: ResortMeta;
  readonly mogulMask: ByteGrid;
  conditions: SnowConditions;

  private readonly core: HeightGrid;
  private readonly far: Float32Array;
  private readonly pisteDist: ByteGrid;
  private readonly pisteDir: ByteGrid;
  readonly canopy: ByteGrid;
  private readonly maxX: number;
  private readonly maxZ: number;
  private readonly a: Grad = { v: 0, dx: 0, dz: 0 };
  private readonly b: Grad = { v: 0, dx: 0, dz: 0 };
  private readonly n: NoiseSample = { v: 0, dx: 0, dz: 0 };
  /** Gradient of borderDistance at the last query. */
  private bgx = 0;
  private bgz = 0;

  constructor(resort: Resort, conditions: SnowConditions = DEFAULT_SNOW) {
    this.meta = resort.meta;
    this.core = resort.rasters.core;
    this.far = resort.rasters.far;
    this.pisteDist = resort.rasters.pisteDist;
    this.pisteDir = resort.rasters.pisteDir;
    this.canopy = resort.rasters.canopy;
    this.conditions = conditions;
    const c = this.meta.core;
    this.maxX = c.x0 + (c.cols - 1) * c.cell;
    this.maxZ = c.z0 + (c.rows - 1) * c.cell;
    this.mogulMask = buildMogulMask(this.meta, this.pisteDist);
  }

  /** Distance to the core border, metres, negative outside. */
  borderDistance(x: number, z: number): number {
    const c = this.meta.core;
    let d = x - c.x0;
    this.bgx = 1;
    this.bgz = 0;
    if (this.maxX - x < d) {
      d = this.maxX - x;
      this.bgx = -1;
    }
    if (z - c.z0 < d) {
      d = z - c.z0;
      this.bgx = 0;
      this.bgz = 1;
    }
    if (this.maxZ - z < d) {
      d = this.maxZ - z;
      this.bgx = 0;
      this.bgz = -1;
    }
    return d;
  }

  /** Elevation without snow relief. */
  private macro(x: number, z: number, out: Grad): Grad {
    const c = this.meta.core;
    const d = this.borderDistance(x, z);
    const inset = 3 * c.cell;
    if (d >= CORE_BLEND + inset) return bspline(this.core, c, x, z, out);
    if (d <= inset) return bspline(this.far, this.meta.far, x, z, out);
    const t = (d - inset) / CORE_BLEND;
    const w = smooth(t);
    const dw = (6 * t * (1 - t)) / CORE_BLEND;
    const f = bspline(this.far, this.meta.far, x, z, this.b);
    const fv = f.v;
    const fx = f.dx;
    const fz = f.dz;
    bspline(this.core, c, x, z, out);
    const diff = out.v - fv;
    out.v = fv + diff * w;
    out.dx = fx + (out.dx - fx) * w + diff * dw * this.bgx;
    out.dz = fz + (out.dz - fz) * w + diff * dw * this.bgz;
    return out;
  }

  /** Signed distance to the nearest piste edge, metres, positive inside, clamped to about +-32 m. */
  pisteDistance(x: number, z: number): number {
    if (this.borderDistance(x, z) < 0) return -32;
    return (bilinear(this.pisteDist, this.meta.core, x, z, this.b).v - 128) * 0.25;
  }

  /** Angle of the grooming lines in the XZ plane, atan2(z, x), 0..PI. */
  groomAngle(x: number, z: number): number {
    const g = this.meta.core;
    const i = Math.round((x - g.x0) / g.cell);
    const j = Math.round((z - g.z0) / g.cell);
    if (i < 0 || j < 0 || i >= g.cols || j >= g.rows) return 0;
    return (this.pisteDir.at(i, j) / 256) * Math.PI;
  }

  height(x: number, z: number): number {
    return this.full(x, z).v;
  }

  /** Share of bare rock that is drawn at a point, 0..1. */
  rock(x: number, z: number): number {
    if (this.borderDistance(x, z) <= 0) return 0;
    const m = this.full(x, z);
    return this.rockOn(x, z, m.v, m.dx, m.dz);
  }

  private rockOn(x: number, z: number, y: number, gx: number, gz: number): number {
    if (gx * gx + gz * gz <= ROCK_SLOPE * ROCK_SLOPE) return 0;
    const g = this.meta.core;
    const t = clamp01((this.pisteDistance(x, z) + EDGE_OUT) / (EDGE_OUT + EDGE_IN));
    if (t >= 0.6) return 0;
    const h = this.macro(x, z, this.a).v;
    let ring = 0;
    let trees = 0;
    for (let k = 0; k < 8; k++) {
      const c = RING[k * 2];
      const s = RING[k * 2 + 1];
      ring += this.macro(x + c * 7, z + s * 7, this.a).v;
      const i = Math.round((x + c * 4 - g.x0) / g.cell);
      const j = Math.round((z + s * 4 - g.z0) / g.cell);
      if (i >= 0 && j >= 0 && i < g.cols && j < g.rows) trees += Math.min(1, this.canopy.at(i, j) / 24);
    }
    return rockShare(x, y, z, gx, gz, (h - ring / 8) / 7, trees / 8, smooth(t));
  }

  surface(x: number, z: number, out: SurfaceSample): SurfaceSample {
    const s = this.full(x, z);
    const inv = 1 / Math.sqrt(s.dx * s.dx + 1 + s.dz * s.dz);
    out.h = s.v;
    out.nx = -s.dx * inv;
    out.ny = inv;
    out.nz = -s.dz * inv;
    return out;
  }

  private full(x: number, z: number): Grad {
    const m = this.macro(x, z, this.a);
    const border = this.borderDistance(x, z);
    if (border <= 0) return m;
    const ft = clamp01(border / RELIEF_FADE);
    const fade = smooth(ft);
    const df = (6 * ft * (1 - ft)) / RELIEF_FADE;
    const fx = df * this.bgx;
    const fz = df * this.bgz;
    const p = bilinear(this.pisteDist, this.meta.core, x, z, this.b);
    const t = clamp01(((p.v - 128) * 0.25 + EDGE_OUT) / (EDGE_OUT + EDGE_IN));
    const wild = 1 - smooth(t);
    if (wild > 0) {
      const dw = (-6 * t * (1 - t) * 0.25) / (EDGE_OUT + EDGE_IN);
      const w = wild * fade;
      const amp = this.driftScale();
      const n = drift(x, z, this.n);
      m.v += amp * n.v * w;
      m.dx += amp * (n.dx * w + n.v * (dw * p.dx * fade + wild * fx));
      m.dz += amp * (n.dz * w + n.v * (dw * p.dz * fade + wild * fz));
    }
    const q = bilinear(this.mogulMask, this.meta.core, x, z, this.b);
    if (q.v > 0) {
      const n = mogul(x, z, this.n);
      const b = q.v / 255;
      const w = b * fade;
      m.v += n.v * w;
      m.dx += n.dx * w + n.v * ((q.dx / 255) * fade + b * fx);
      m.dz += n.dz * w + n.v * ((q.dz / 255) * fade + b * fz);
    }
    return m;
  }

  /** Drift grows with the amount of loose snow. The renderer uses the same value as a uniform. */
  driftScale(): number {
    return 0.35 + 0.9 * clamp01(this.conditions.freshDepth / 0.5);
  }

  /** `packed` 1 = groomed regardless of the piste map, as on the snow around lift stations. */
  snow(x: number, z: number, out: SnowSample, packed = 0): SnowSample {
    const c = this.conditions;
    const inside = this.borderDistance(x, z) >= 0;
    const d = inside ? (bilinear(this.pisteDist, this.meta.core, x, z, this.b).v - 128) * 0.25 : -32;
    const g = Math.max(packed, smooth(clamp01((d + EDGE_OUT) / (EDGE_OUT + EDGE_IN))));
    const bump = inside ? bilinear(this.mogulMask, this.meta.core, x, z, this.b).v / 255 : 0;
    const hard = c.pisteHardness;

    const m = this.macro(x, z, this.a);
    const slope = Math.sqrt(m.dx * m.dx + m.dz * m.dz);
    const hold = 1 - smooth(clamp01((slope - 0.75) / 0.75));
    const wind = noise2(x / 41 + 7.1, z / 41 - 3.9, this.n).v;
    const wildLoose = c.freshDepth * (0.12 + 0.88 * hold) * (0.85 + 0.35 * wind) * (1 - 0.8 * bump);
    const groomedLoose = 0.008 + 0.03 * (1 - hard);

    const wet = clamp01((c.temperature + 1) / 6);
    const wildDensity = 90 + 12 * clamp01((c.temperature + 15) / 14) * 5 + 220 * wet + 160 * bump;

    out.groomed = g;
    out.loose = Math.max(0, wildLoose + (groomedLoose - wildLoose) * g);
    out.density = wildDensity + (380 - wildDensity) * g;
    const groomedHardness = 2e7 * Math.pow(10, hard);
    const wildHardness = 4e6 + 1e7 * bump;
    out.hardness = wildHardness * Math.pow(groomedHardness / wildHardness, g);
    const groomedShear = 4e4 * Math.pow(12, hard) * (1 - 0.6 * wet);
    const wildShear = 6e3 + 3e4 * bump;
    out.shear = wildShear * Math.pow(groomedShear / wildShear, g);
    out.mu = friction(c.temperature, hard * g) + 0.008 * (1 - g);
    /* The relief can make the surface a little steeper than the ground below it. */
    const r = inside && g < 0.6 && slope > ROCK_SLOPE - 0.15 ? this.rock(x, z) : 0;
    if (r > 0) {
      out.loose *= 1 - r;
      out.density += (400 - out.density) * r;
      out.hardness *= Math.pow(ROCK_HARDNESS / out.hardness, r);
      out.shear += (ROCK_SHEAR - out.shear) * r;
      out.mu += (ROCK_MU - out.mu) * r;
    }
    return out;
  }
}

/** Skis on bare rock: the base scrapes, the edges find next to no hold. */
const ROCK_MU = 0.32;
const ROCK_HARDNESS = 2e7;
const ROCK_SHEAR = 4e3;

const RING = Array.from({ length: 16 }, (_, k) => (k % 2 === 0 ? Math.cos : Math.sin)(((k >> 1) * Math.PI) / 4));

/** Kinetic friction of a waxed base: lowest a few degrees below zero, rising in the cold and in wet snow. */
function friction(temp: number, hard: number): number {
  const cold = clamp01((-4 - temp) / 20);
  const wet = clamp01((temp + 1) / 5);
  return 0.034 + 0.03 * cold * cold + 0.035 * wet - 0.008 * hard;
}

function buildMogulMask(meta: ResortMeta, pisteDist: ByteGrid): ByteGrid {
  const g = meta.core;
  const mask = new Uint8Array(g.cols * g.rows);
  for (const p of meta.pistes) {
    if (p.groomed || p.difficulty === 'freeride') continue;
    const half = Math.max(4, p.width / 2);
    for (let k = 0; k + 3 < p.line.length; k += 2) {
      const ax = p.line[k];
      const az = p.line[k + 1];
      const bx = p.line[k + 2];
      const bz = p.line[k + 3];
      const i0 = Math.max(0, Math.floor((Math.min(ax, bx) - half - g.x0) / g.cell));
      const i1 = Math.min(g.cols - 1, Math.ceil((Math.max(ax, bx) + half - g.x0) / g.cell));
      const j0 = Math.max(0, Math.floor((Math.min(az, bz) - half - g.z0) / g.cell));
      const j1 = Math.min(g.rows - 1, Math.ceil((Math.max(az, bz) + half - g.z0) / g.cell));
      const ex = bx - ax;
      const ez = bz - az;
      const len2 = ex * ex + ez * ez || 1;
      for (let j = j0; j <= j1; j++) {
        for (let i = i0; i <= i1; i++) {
          const px = g.x0 + i * g.cell;
          const pz = g.z0 + j * g.cell;
          const t = clamp01(((px - ax) * ex + (pz - az) * ez) / len2);
          const d = Math.hypot(px - ax - t * ex, pz - az - t * ez);
          const o = j * g.cols + i;
          const free = clamp01((128 - pisteDist.at(i, j)) / 8);
          const v = Math.round(255 * smooth(clamp01((half - d) / 3)) * free);
          if (v > mask[o]) mask[o] = v;
        }
      }
    }
  }
  return new ByteGrid(g, mask);
}
