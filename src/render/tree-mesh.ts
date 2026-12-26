import { BufferAttribute, BufferGeometry } from 'three';

/** Regions of the conifer atlas in pixels of 1024: x, y, width, height. Branch feet are at the bottom edge. */
const FROND_A = [0, 0, 448, 1024] as const;
const FROND_B = [448, 0, 384, 768] as const;
const CURTAIN = [448, 768, 512, 256] as const;
const LARCH = [832, 0, 192, 512] as const;
const PILLOW = [832, 512, 192, 192] as const;
const BARK = [960, 704, 64, 320] as const;
type Region = readonly [number, number, number, number];

export interface TreeShape {
  /** Height the branch sizes are made for, metres; instances scale by height / size. */
  size: number;
  /** Largest crown radius, metres. */
  radius: number;
  /** Lowest living branches as a fraction of the height. */
  crown: number;
  whorls: number;
  /** Branches per whorl. */
  arms: number;
  /** Irregularity of branch length, 0..1. */
  wild: number;
  larch: boolean;
  seed: number;
}

/** Alpine conifers: young spruce, open-grown spruce, forest spruce, slim high-altitude spruce, winter larch. */
export const TREES: readonly TreeShape[] = [
  { size: 6, radius: 1.3, crown: 0.0, whorls: 16, arms: 6, wild: 0.25, larch: false, seed: 3 },
  { size: 15, radius: 2.7, crown: 0.02, whorls: 25, arms: 6, wild: 0.28, larch: false, seed: 5 },
  { size: 23, radius: 3.0, crown: 0.1, whorls: 31, arms: 6, wild: 0.4, larch: false, seed: 9 },
  { size: 17, radius: 2.0, crown: 0.05, whorls: 28, arms: 6, wild: 0.5, larch: false, seed: 14 },
  { size: 17, radius: 2.9, crown: 0.16, whorls: 24, arms: 4, wild: 0.4, larch: true, seed: 23 },
];

/** Meaning of the vertex attribute aKind.y. */
export const KIND = { bark: 0, needles: 0.25, frond: 0.5, pillow: 1 } as const;

class Builder {
  private readonly p: number[] = [];
  private readonly n: number[] = [];
  private readonly t: number[] = [];
  private readonly k: number[] = [];
  private readonly i: number[] = [];

  get count(): number {
    return this.p.length / 3;
  }

  vertex(x: number, y: number, z: number, nx: number, ny: number, nz: number, r: Region, u: number, v: number, ao: number, kind: number): number {
    const m = 127 / (Math.hypot(nx, ny, nz) || 1);
    this.p.push(x, y, z);
    this.n.push(Math.round(nx * m), Math.round(ny * m), Math.round(nz * m), 0);
    this.t.push(Math.round(((r[0] + u * r[2]) / 1024) * 65535), Math.round(((r[1] + v * r[3]) / 1024) * 65535));
    this.k.push(Math.round(Math.min(1, Math.max(0, ao)) * 255), Math.round(kind * 255), 0, 0);
    return this.count - 1;
  }

  /** Triangles of a grid whose vertices were added row by row. */
  sheet(first: number, across: number, along: number): void {
    const w = across + 1;
    for (let j = 0; j < along; j++)
      for (let i = 0; i < across; i++) {
        const a = first + j * w + i;
        this.i.push(a, a + 1, a + w, a + 1, a + w + 1, a + w);
      }
  }

  build(): BufferGeometry {
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(this.p), 3));
    g.setAttribute('normal', new BufferAttribute(new Int8Array(this.n), 4, true));
    g.setAttribute('uv', new BufferAttribute(new Uint16Array(this.t), 2, true));
    g.setAttribute('aKind', new BufferAttribute(new Uint8Array(this.k), 4, true));
    g.setIndex(new BufferAttribute(this.count > 65535 ? new Uint32Array(this.i) : new Uint16Array(this.i), 1));
    return g;
  }
}

function random(seed: number): () => number {
  let a = (seed * 0x9e3779b9) >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Builds a conifer from curved branch sheets. detail 0: full whorls with hanging twigs and snow cushions,
 * about 9000 triangles. detail 1: merged whorls of wider sheets, about 700 triangles with the same outline.
 */
export function buildTree(s: TreeShape, detail: 0 | 1): BufferGeometry {
  const b = new Builder();
  const rnd = random(s.seed);
  const H = s.size;
  const lod = detail === 1;
  trunk(b, H, 0.0075 * H + 0.03, lod ? 5 : 8, lod ? 3 : 7, s.larch);

  const merge = lod ? 2.3 : 1;
  const whorls = Math.round(s.whorls / merge);
  const base = s.crown * H;
  let turn = rnd() * 6.28;
  for (let w = 0; w < whorls; w++) {
    const t = (w + 0.35) / whorls;
    // Internodes shorten towards the top.
    const y = base + (H * 0.975 - base) * (1 - (1 - t) ** 1.16);
    const f = (y - base) / (H - base);
    const arms = Math.max(3, Math.round(s.arms * (f > 0.86 ? 0.7 : 1)));
    turn += 2.4;
    for (let a = 0; a < arms; a++) {
      const jitter = 1 - s.wild * rnd() * (rnd() < 0.25 ? 1.6 : 0.8);
      const az = turn + ((a + (rnd() - 0.5) * 0.55) / arms) * 6.2832;
      const env = Math.min(1, (f + 0.2) / 0.3) ** 0.6 * (1 - f) ** 0.92;
      const L = Math.max(H * 0.008 + 0.09, s.radius * 1.2 * env * jitter);
      const yy = y + (rnd() - 0.5) * (H / whorls) * 0.95;
      branch(b, s, rnd, yy, az, L, f, lod);
    }
  }
  // Leader shoot.
  const top = H * 0.955;
  const lw = H * 0.0045 + 0.03;
  const reg = s.larch ? LARCH : FROND_B;
  for (let c = 0; c < 2; c++) {
    const az = c * 1.5708 + 0.4;
    const ux = Math.cos(az) * lw;
    const uz = Math.sin(az) * lw;
    const first = b.count;
    for (let j = 0; j < 2; j++)
      for (let i = 0; i < 2; i++)
        b.vertex((i * 2 - 1) * ux, top + j * (H - top), (i * 2 - 1) * uz, -uz, lw * 0.6, ux, reg, i, 0.6 * (1 - j), 0.95, KIND.frond);
    b.sheet(first, 1, 1);
  }
  return b.build();
}

function trunk(b: Builder, H: number, r0: number, sides: number, rings: number, larch: boolean): void {
  const first = b.count;
  for (let j = 0; j <= rings; j++) {
    const t = j / rings;
    const y = -0.9 + (H * 0.97 + 0.9) * t;
    const r = r0 * (1 - t) ** 0.8 * (j === 0 ? 1.25 : 1) + 0.008;
    for (let i = 0; i <= sides; i++) {
      const a = (i / sides) * 6.2832;
      const c = Math.cos(a);
      const z = Math.sin(a);
      b.vertex(c * r, y, z * r, c, 0.1, z, BARK, i / sides, ((y * 0.55) % 1 + 1) % 1, larch ? 0.8 : 0.35 + 0.25 * t, KIND.bark);
    }
  }
  b.sheet(first, sides, rings);
}

/** A leaf-like sheet along a curved axis, bent like a roof. */
interface Frond {
  /** Foot, metres, and azimuth. */
  x: number;
  y: number;
  z: number;
  az: number;
  length: number;
  width: number;
  /** Slope at the foot and its change along the axis. */
  rise: number;
  curl: number;
  sway: number;
  roll: number;
  /** Fall of the sides per metre from the axis. */
  roof: number;
}

type Point = [number, number, number];

function along(q: Frond, t: number, v: number, lift: number): Point {
  const cx = Math.cos(q.az);
  const cz = Math.sin(q.az);
  const slope = q.rise + q.curl * 0.6;
  const r = (q.length * t) / Math.sqrt(1 + slope * slope * 0.8);
  const side = v + q.sway * q.length * t * t;
  const y = q.y + q.length * (q.rise * t + q.curl * t * t) - q.roof * Math.abs(v) + q.roll * v + lift;
  return [q.x + cx * r - cz * side, y, q.z + cz * r + cx * side];
}

function sheet(b: Builder, q: Frond, region: Region, steps: number, ao0: number, ao1: number, upright = false): void {
  const cx = Math.cos(q.az);
  const cz = Math.sin(q.az);
  const first = b.count;
  for (let j = 0; j <= steps; j++) {
    const t = j / steps;
    const m = q.rise + 2 * q.curl * t;
    for (let i = 0; i <= 2; i++) {
      const e = i - 1;
      const v = (e * q.width) / 2;
      const p = upright ? along(q, t, 0, v) : along(q, t, v, 0);
      const tilt = e * q.roof - q.roll;
      const n: Point = upright ? [-cz, 0.4, cx] : [-m * cx - tilt * cz, 1, -m * cz + tilt * cx];
      b.vertex(p[0], p[1], p[2], n[0], n[1], n[2], region, i / 2, 1 - t, ao0 + (ao1 - ao0) * t ** 0.8, KIND.frond);
    }
  }
  b.sheet(first, 2, steps);
}

function branch(b: Builder, s: TreeShape, rnd: () => number, y0: number, az: number, L: number, f: number, lod: boolean): void {
  // Snow bends the boughs: low ones hang and lift their tips, high ones are nearly level.
  const rise = s.larch ? 0.05 + 0.5 * f + (rnd() - 0.5) * 0.25 : -0.62 + 0.95 * f ** 1.6 + (rnd() - 0.5) * 0.34;
  const curl = s.larch ? 0.12 : 0.22 - 0.4 * f + (rnd() - 0.5) * 0.24;
  const shade = 0.6 + 0.4 * f;
  const pick = (): Region => (s.larch ? LARCH : rnd() < 0.55 ? FROND_A : FROND_B);
  const small = L < 0.55;
  const main: Frond = {
    x: 0,
    y: y0,
    z: 0,
    az,
    length: L,
    width: (s.larch ? 0.42 : lod || small ? 0.62 : 0.4) * L * (0.85 + rnd() * 0.3) + 0.05,
    rise,
    curl,
    sway: (rnd() - 0.5) * 0.35,
    roll: (rnd() - 0.5) * 0.5,
    roof: s.larch ? 0.08 : 0.55,
  };
  const steps = lod || small ? 2 : 4;
  sheet(b, main, pick(), steps, 0.2 * shade, shade);
  if (s.larch) {
    if (!lod) sheet(b, main, LARCH, steps, 0.6, 1, true);
    return;
  }

  if (!lod && !small) {
    const pairs = L > 1.3 ? 2 : 1;
    for (let k = 0; k < pairs * 2; k++) {
      const t = (pairs === 2 ? 0.2 + 0.27 * (k >> 1) : 0.34) + rnd() * 0.12;
      const side = k & 1 ? 1 : -1;
      const p = along(main, t, 0, 0);
      const l = L * (1 - t) * (0.62 + 0.3 * rnd()) + 0.1;
      const q: Frond = {
        x: p[0],
        y: p[1] - 0.015,
        z: p[2],
        az: az + side * (0.62 + 0.35 * rnd()),
        length: l,
        width: 0.5 * l + 0.06,
        rise: rise + curl * t - 0.12 - 0.22 * rnd(),
        curl: curl * 0.5 - 0.1,
        sway: -side * 0.18 * rnd(),
        roll: -side * (0.1 + 0.35 * rnd()),
        roof: 0.5,
      };
      sheet(b, q, pick(), 2, (0.25 + 0.5 * t) * shade, shade * 0.95);
    }
  }

  if (f < 0.9 && (!lod || rnd() < 0.6)) {
    // Twigs hanging from the bough, in a slightly winding curtain.
    const hang = Math.min(0.75, 0.1 + 0.2 * L) * (lod ? 1.3 : 0.85 + 0.4 * rnd());
    const n = lod ? 1 : 3;
    const cx = Math.cos(az);
    const cz = Math.sin(az);
    const first = b.count;
    for (let j = 0; j <= n; j++) {
      const t = 0.08 + (0.86 * j) / n;
      const wind = (rnd() - 0.5) * 0.12 * L;
      for (let i = 0; i < 2; i++) {
        const p = along(main, t, wind * i, -i * hang * (0.5 + 0.5 * Math.sin(Math.PI * Math.min(1, t + 0.15))) - 0.01);
        b.vertex(p[0], p[1], p[2], -cz, 0.25, cx, CURTAIN, j / n, i, (0.2 + 0.55 * t) * shade, KIND.needles);
      }
    }
    b.sheet(first, 1, n);
  }

  if (!lod && L > 0.8) {
    // Lumps of snow on the axis of the bough.
    const n = 4;
    const high = (0.035 + 0.04 * Math.min(1.8, L)) * (0.5 + 0.9 * rnd());
    const half = main.width * (0.2 + 0.1 * rnd());
    const first = b.count;
    const t0 = 0.1 + rnd() * 0.25;
    const t1 = t0 + (0.92 - t0) * (0.65 + 0.35 * rnd());
    for (let j = 0; j <= n; j++) {
      const u = j / n;
      const t = t0 + (t1 - t0) * u;
      const m = rise + 2 * curl * t;
      const swell = Math.sin(Math.PI * (0.06 + 0.88 * u)) ** 0.6 * (0.55 + 0.75 * rnd());
      for (let i = 0; i <= 2; i++) {
        const e = i - 1;
        const p = along(main, t, e * half * swell, e === 0 ? high * swell : -0.015);
        const cx = Math.cos(az);
        const cz = Math.sin(az);
        b.vertex(p[0], p[1], p[2], -m * cx * 0.6 - e * 1.1 * cz, 1, -m * cz * 0.6 + e * 1.1 * cx, PILLOW, i / 2, u, 0.5 + 0.5 * t, KIND.pillow);
      }
    }
    b.sheet(first, 2, n);
  }
}
