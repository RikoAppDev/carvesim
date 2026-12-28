import { BufferAttribute, BufferGeometry, Float16BufferAttribute, Sphere, Vector3 } from 'three';

/** Texture layers of the kit material; the order matches art-source/props/pack_textures.py. */
export const L = {
  steel: 0,
  paint: 1,
  concrete: 2,
  siding: 3,
  log: 4,
  plaster: 5,
  stone: 6,
  sheet: 7,
  snow: 8,
  plain: 9,
  planks: 10,
  slate: 11,
} as const;

export interface Mat {
  layer: number;
  /** sRGB hex, multiplied with the texture. */
  color: number;
  metal?: number;
  /** Settled snow on faces that look up, 0..1. */
  snow?: number;
  /** Multiplied with the colour of the instance. */
  tint?: boolean;
  /** Texture metres per unit of uv; larger = coarser. */
  scale?: number;
  /** Window style for facades, 0 = plain wall. */
  style?: number;
  ao?: number;
}

const M = (m: Mat) => m;
export const MATS = {
  galvanised: M({ layer: L.steel, color: 0xa9aeb1, metal: 0.72, snow: 0.35 }),
  darkSteel: M({ layer: L.steel, color: 0x4a4e52, metal: 0.55, snow: 0.3 }),
  machine: M({ layer: L.steel, color: 0x303336, metal: 0.5 }),
  paint: M({ layer: L.paint, color: 0xffffff, metal: 0, snow: 0.35, tint: true }),
  white: M({ layer: L.paint, color: 0xe8ebec, metal: 0, snow: 0.3 }),
  grey: M({ layer: L.paint, color: 0x8b9296, metal: 0, snow: 0.3 }),
  anthracite: M({ layer: L.paint, color: 0x35393d, metal: 0, snow: 0.3 }),
  yellow: M({ layer: L.paint, color: 0xe9b412, metal: 0, snow: 0.3 }),
  red: M({ layer: L.paint, color: 0xb8231c, metal: 0, snow: 0.3 }),
  green: M({ layer: L.paint, color: 0x1f8a4c, metal: 0, snow: 0.3 }),
  orange: M({ layer: L.paint, color: 0xe85a12, metal: 0, snow: 0.2 }),
  rubber: M({ layer: L.plain, color: 0x1c1d1e }),
  black: M({ layer: L.plain, color: 0x0d0e0f }),
  cushion: M({ layer: L.plain, color: 0x2a2c2f, snow: 0.1 }),
  concrete: M({ layer: L.concrete, color: 0xc4c2bd, snow: 0.6 }),
  snow: M({ layer: L.snow, color: 0xf3f3f2 }),
  glass: M({ layer: L.plain, color: 0x18222a, metal: 0 }),
  timber: M({ layer: L.siding, color: 0xffffff, snow: 0.3 }),
  planks: M({ layer: L.planks, color: 0xffffff, snow: 0.3 }),
  log: M({ layer: L.log, color: 0xffffff, snow: 0.3 }),
  plaster: M({ layer: L.plaster, color: 0xf1ede4, snow: 0.2 }),
  stone: M({ layer: L.stone, color: 0xffffff, snow: 0.4 }),
  sheet: M({ layer: L.sheet, color: 0xb9c0c4, metal: 0.3, snow: 0.6 }),
  slate: M({ layer: L.slate, color: 0xffffff, snow: 0.9 }),
};

const srgb = (c: number) => {
  const v = c / 255;
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
};
const LUT = new Float32Array(256).map((_, i) => srgb(i));
/** Square root of linear light: enough precision in 8 bits, squared again in the shader. */
const enc = new Uint8Array(256).map((_, i) => Math.round(Math.sqrt(LUT[i]) * 255));

export type P3 = readonly [number, number, number];

const sub = (a: P3, b: P3): P3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: P3, b: P3): P3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a: P3): P3 => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};
const add = (a: P3, b: P3, k = 1): P3 => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];

/** Growable mesh with the vertex layout of the kit material. All sizes in metres. */
export class Geo {
  pos: Float32Array;
  nor: Int8Array;
  uv: Float32Array;
  col: Uint8Array;
  mat: Uint8Array;
  cell: Float32Array | null;
  idx: Uint32Array;
  nv = 0;
  ni = 0;

  /** Row-major 3 x 4 transform. */
  private m = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];
  private stack: number[][] = [];
  private r = 255;
  private g = 255;
  private b = 255;
  private ao = 255;
  private layer = 0;
  private metal = 0;
  private style = 0;
  private snow = 0;
  private inv = 1;
  private cu = 0;
  private cv = 0;

  constructor(cap = 1024, facade = false) {
    this.pos = new Float32Array(cap * 3);
    this.nor = new Int8Array(cap * 4);
    this.uv = new Float32Array(cap * 2);
    this.col = new Uint8Array(cap * 4);
    this.mat = new Uint8Array(cap * 4);
    this.cell = facade ? new Float32Array(cap * 2) : null;
    this.idx = new Uint32Array(cap * 2);
  }

  use(m: Mat): this {
    this.r = enc[(m.color >> 16) & 255];
    this.g = enc[(m.color >> 8) & 255];
    this.b = enc[m.color & 255];
    this.ao = Math.round(255 * (m.ao ?? 1));
    this.layer = m.layer + (m.tint ? 128 : 0);
    this.metal = Math.round(255 * (m.metal ?? 0));
    this.style = m.style ?? 0;
    this.snow = Math.round(255 * (m.snow ?? 0));
    this.inv = 1 / (m.scale ?? 1);
    return this;
  }

  shade(ao: number): this {
    this.ao = Math.round(255 * ao);
    return this;
  }

  facade(u: number, v: number): this {
    this.cu = u;
    this.cv = v;
    return this;
  }

  push(): this {
    this.stack.push(this.m.slice());
    return this;
  }
  pop(): this {
    this.m = this.stack.pop()!;
    return this;
  }
  move(x: number, y: number, z: number): this {
    const m = this.m;
    for (let r = 0; r < 12; r += 4) m[r + 3] += m[r] * x + m[r + 1] * y + m[r + 2] * z;
    return this;
  }
  private rot(a: number, i: number, j: number): this {
    const c = Math.cos(a);
    const s = Math.sin(a);
    const m = this.m;
    for (let r = 0; r < 12; r += 4) {
      const p = m[r + i];
      const q = m[r + j];
      m[r + i] = p * c + q * s;
      m[r + j] = q * c - p * s;
    }
    return this;
  }
  rx(a: number) {
    return this.rot(a, 1, 2);
  }
  ry(a: number) {
    return this.rot(a, 2, 0);
  }
  rz(a: number) {
    return this.rot(a, 0, 1);
  }
  scale(x: number, y: number, z: number): this {
    const m = this.m;
    for (let r = 0; r < 12; r += 4) {
      m[r] *= x;
      m[r + 1] *= y;
      m[r + 2] *= z;
    }
    return this;
  }

  private grow(nv: number, ni: number) {
    if ((this.nv + nv) * 3 > this.pos.length) {
      const cap = Math.max(this.nv + nv, (this.pos.length / 3) * 2);
      const f = <T extends Float32Array | Int8Array | Uint8Array>(a: T, k: number): T => {
        const b = new (a.constructor as new (n: number) => T)(cap * k);
        b.set(a);
        return b;
      };
      this.pos = f(this.pos, 3);
      this.nor = f(this.nor, 4);
      this.uv = f(this.uv, 2);
      this.col = f(this.col, 4);
      this.mat = f(this.mat, 4);
      if (this.cell) this.cell = f(this.cell, 2);
    }
    if (this.ni + ni > this.idx.length) {
      const b = new Uint32Array(Math.max(this.ni + ni, this.idx.length * 2));
      b.set(this.idx);
      this.idx = b;
    }
  }

  vert(x: number, y: number, z: number, nx: number, ny: number, nz: number, u: number, v: number): number {
    if ((this.nv + 1) * 3 > this.pos.length) this.grow(1, 0);
    const m = this.m;
    const i = this.nv++;
    const p = this.pos;
    p[i * 3] = m[0] * x + m[1] * y + m[2] * z + m[3];
    p[i * 3 + 1] = m[4] * x + m[5] * y + m[6] * z + m[7];
    p[i * 3 + 2] = m[8] * x + m[9] * y + m[10] * z + m[11];
    const a = m[0] * nx + m[1] * ny + m[2] * nz;
    const b = m[4] * nx + m[5] * ny + m[6] * nz;
    const c = m[8] * nx + m[9] * ny + m[10] * nz;
    const l = 127 / (Math.sqrt(a * a + b * b + c * c) || 1);
    this.nor[i * 4] = a * l;
    this.nor[i * 4 + 1] = b * l;
    this.nor[i * 4 + 2] = c * l;
    this.uv[i * 2] = u * this.inv;
    this.uv[i * 2 + 1] = v * this.inv;
    const o = i * 4;
    this.col[o] = this.r;
    this.col[o + 1] = this.g;
    this.col[o + 2] = this.b;
    this.col[o + 3] = this.ao;
    this.mat[o] = this.layer;
    this.mat[o + 1] = this.metal;
    this.mat[o + 2] = this.style;
    this.mat[o + 3] = this.snow;
    if (this.cell) {
      this.cell[i * 2] = this.cu;
      this.cell[i * 2 + 1] = this.cv;
    }
    return i;
  }

  tri(a: number, b: number, c: number) {
    if (this.ni + 3 > this.idx.length) this.grow(0, 3);
    this.idx[this.ni++] = a;
    this.idx[this.ni++] = b;
    this.idx[this.ni++] = c;
  }

  /** Flat polygon, counter-clockwise seen from its front. uv in metres along the first edge. */
  face(...p: P3[]): this {
    const n = norm(cross(sub(p[1], p[0]), sub(p[2], p[0])));
    const horizontal = Math.abs(n[1]) > 0.98;
    const t: P3 = horizontal ? [1, 0, 0] : norm(cross([0, 1, 0], n));
    const b = cross(n, t);
    const base = this.nv;
    for (const q of p) {
      this.vert(q[0], q[1], q[2], n[0], n[1], n[2], q[0] * t[0] + q[1] * t[1] + q[2] * t[2], q[0] * b[0] + q[1] * b[1] + q[2] * b[2]);
    }
    for (let i = 2; i < p.length; i++) this.tri(base, base + i - 1, base + i);
    return this;
  }

  /** Box by centre and size, edges chamfered by `c`. */
  box(x: number, y: number, z: number, sx: number, sy: number, sz: number, c = 0): this {
    const hx = sx / 2;
    const hy = sy / 2;
    const hz = sz / 2;
    c = Math.min(c, hx * 0.9, hy * 0.9, hz * 0.9);
    const dims = [hx, hy, hz];
    const ctr = [x, y, z];
    // Six faces, inset by the chamfer.
    for (let ax = 0; ax < 3; ax++) {
      const u = (ax + 1) % 3;
      const v = (ax + 2) % 3;
      for (const s of [1, -1]) {
        const q: P3[] = [];
        for (const [a, b] of s > 0 ? [[-1, -1], [1, -1], [1, 1], [-1, 1]] : [[-1, -1], [-1, 1], [1, 1], [1, -1]]) {
          const p = [0, 0, 0];
          p[ax] = ctr[ax] + s * dims[ax];
          p[u] = ctr[u] + a * (dims[u] - c);
          p[v] = ctr[v] + b * (dims[v] - c);
          q.push(p as unknown as P3);
        }
        this.face(...q);
      }
    }
    if (c <= 0) return this;
    // Twelve edge strips and eight corners.
    for (let ax = 0; ax < 3; ax++) {
      const u = (ax + 1) % 3;
      const v = (ax + 2) % 3;
      for (const a of [1, -1])
        for (const b of [1, -1]) {
          const mk = (e: number, onU: boolean): P3 => {
            const p = [0, 0, 0];
            p[ax] = ctr[ax] + e * (dims[ax] - c);
            p[u] = ctr[u] + a * (onU ? dims[u] : dims[u] - c);
            p[v] = ctr[v] + b * (onU ? dims[v] - c : dims[v]);
            return p as unknown as P3;
          };
          const q = [mk(-1, true), mk(1, true), mk(1, false), mk(-1, false)];
          if (a * b > 0) q.reverse();
          this.face(...q);
        }
    }
    for (const a of [1, -1])
      for (const b of [1, -1])
        for (const d of [1, -1]) {
          const q: P3[] = [
            [x + a * hx, y + b * (hy - c), z + d * (hz - c)],
            [x + a * (hx - c), y + b * hy, z + d * (hz - c)],
            [x + a * (hx - c), y + b * (hy - c), z + d * hz],
          ];
          if (a * b * d < 0) q.reverse();
          this.face(...q);
        }
    return this;
  }

  /** Cone frustum between two points, smooth sides. */
  cyl(a: P3, b: P3, r0: number, r1 = r0, seg = 10, caps = true): this {
    const d = sub(b, a);
    const len = Math.hypot(d[0], d[1], d[2]);
    const ax = norm(d);
    const u = norm(cross(Math.abs(ax[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0], ax));
    const v = cross(ax, u);
    const base = this.nv;
    const k = (r0 - r1) / (len || 1);
    const rm = (r0 + r1) / 2;
    for (let i = 0; i <= seg; i++) {
      const t = (i / seg) * Math.PI * 2;
      const c = Math.cos(t);
      const s = Math.sin(t);
      const n: P3 = [u[0] * c + v[0] * s, u[1] * c + v[1] * s, u[2] * c + v[2] * s];
      const p = add(a, n, r0);
      const q = add(b, n, r1);
      this.vert(p[0], p[1], p[2], n[0] + ax[0] * k, n[1] + ax[1] * k, n[2] + ax[2] * k, t * rm, 0);
      this.vert(q[0], q[1], q[2], n[0] + ax[0] * k, n[1] + ax[1] * k, n[2] + ax[2] * k, t * rm, len);
    }
    for (let i = 0; i < seg; i++) {
      const o = base + i * 2;
      this.tri(o, o + 2, o + 1);
      this.tri(o + 2, o + 3, o + 1);
    }
    if (caps) {
      for (const [c, r, s] of [[a, r0, -1], [b, r1, 1]] as [P3, number, number][]) {
        if (r < 1e-4) continue;
        const o = this.nv;
        for (let i = 0; i < seg; i++) {
          const t = (i / seg) * Math.PI * 2 * s;
          const p = add(add(c, u, r * Math.cos(t)), v, r * Math.sin(t));
          this.vert(p[0], p[1], p[2], ax[0] * s, ax[1] * s, ax[2] * s, r * Math.cos(t), r * Math.sin(t));
        }
        for (let i = 2; i < seg; i++) this.tri(o, o + i - 1, o + i);
      }
    }
    return this;
  }

  /** Round tube along a polyline with mitred joints. */
  tube(path: P3[], r: number, seg = 8, caps = true): this {
    const n = path.length;
    let u: P3 = [0, 0, 0];
    const base = this.nv;
    let run = 0;
    for (let i = 0; i < n; i++) {
      const d0 = norm(sub(path[Math.min(i + 1, n - 1)], path[Math.min(i, n - 2)]));
      const d1 = norm(sub(path[Math.max(i, 1)], path[Math.max(i - 1, 0)]));
      const t = norm(add(d0, d1));
      if (i === 0) u = norm(cross(Math.abs(t[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0], t));
      else {
        const dt = u[0] * t[0] + u[1] * t[1] + u[2] * t[2];
        u = norm(add(u, t, -dt));
        const s = sub(path[i], path[i - 1]);
        run += Math.hypot(s[0], s[1], s[2]);
      }
      const v = cross(t, u);
      const miter = 1 / Math.max(0.5, d0[0] * t[0] + d0[1] * t[1] + d0[2] * t[2]);
      for (let k = 0; k <= seg; k++) {
        const a = (k / seg) * Math.PI * 2;
        const c = Math.cos(a);
        const s = Math.sin(a);
        const q: P3 = [u[0] * c + v[0] * s, u[1] * c + v[1] * s, u[2] * c + v[2] * s];
        const p = add(path[i], q, r * (i === 0 || i === n - 1 ? 1 : 1 + (miter - 1) * 0.5));
        this.vert(p[0], p[1], p[2], q[0], q[1], q[2], a * r, run);
      }
    }
    const w = seg + 1;
    for (let i = 0; i < n - 1; i++)
      for (let k = 0; k < seg; k++) {
        const o = base + i * w + k;
        this.tri(o, o + 1, o + w);
        this.tri(o + 1, o + w + 1, o + w);
      }
    if (caps) {
      for (const e of [0, n - 1]) {
        const d = norm(e === 0 ? sub(path[0], path[1]) : sub(path[n - 1], path[n - 2]));
        const o = this.nv;
        for (let k = 0; k < seg; k++) {
          const s = (base + e * w + k) * 3;
          // Positions are already transformed: copy them and only transform the normal.
          const i = this.vert(0, 0, 0, d[0], d[1], d[2], 0, 0);
          this.pos[i * 3] = this.pos[s];
          this.pos[i * 3 + 1] = this.pos[s + 1];
          this.pos[i * 3 + 2] = this.pos[s + 2];
        }
        for (let k = 2; k < seg; k++) e === 0 ? this.tri(o, o + k, o + k - 1) : this.tri(o, o + k - 1, o + k);
      }
    }
    return this;
  }

  /**
   * Prism of a profile in the XY plane (counter-clockwise seen from +Z), extruded from z0 to z1.
   * `smooth` rounds the shading over edges flatter than about 40 degrees.
   */
  extrude(pts: [number, number][], z0: number, z1: number, smooth = false, caps = true): this {
    const n = pts.length;
    const en: [number, number][] = pts.map((p, i) => {
      const q = pts[(i + 1) % n];
      const l = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
      return [(q[1] - p[1]) / l, -(q[0] - p[0]) / l];
    });
    let run = 0;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const a = pts[i];
      const b = pts[j];
      const pick = (e: number, o: number): [number, number] => {
        const d = en[e][0] * en[o][0] + en[e][1] * en[o][1];
        return smooth && d > 0.76 ? [en[e][0] + en[o][0], en[e][1] + en[o][1]] : en[e];
      };
      const na = pick(i, (i + n - 1) % n);
      const nb = pick(i, j);
      const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const o = this.vert(a[0], a[1], z0, na[0], na[1], 0, z0, run);
      this.vert(b[0], b[1], z0, nb[0], nb[1], 0, z0, run + l);
      this.vert(b[0], b[1], z1, nb[0], nb[1], 0, z1, run + l);
      this.vert(a[0], a[1], z1, na[0], na[1], 0, z1, run);
      this.tri(o, o + 1, o + 2);
      this.tri(o, o + 2, o + 3);
      run += l;
    }
    if (caps) {
      const tris = earcut(pts);
      for (const [z, s] of [[z1, 1], [z0, -1]]) {
        const o = this.nv;
        for (const p of pts) this.vert(p[0], p[1], z, 0, 0, s, p[0], p[1]);
        for (let k = 0; k < tris.length; k += 3) {
          if (s > 0) this.tri(o + tris[k], o + tris[k + 1], o + tris[k + 2]);
          else this.tri(o + tris[k], o + tris[k + 2], o + tris[k + 1]);
        }
      }
    }
    return this;
  }

  /** Surface of revolution about the local Y axis; profile as radius, height from bottom to top on the outside. */
  lathe(profile: [number, number][], seg = 16): this {
    const n = profile.length;
    const base = this.nv;
    let run = 0;
    const rows: number[] = [];
    for (let i = 0; i < n - 1; i++) {
      const [r0, y0] = profile[i];
      const [r1, y1] = profile[i + 1];
      const l = Math.hypot(r1 - r0, y1 - y0) || 1;
      const nr = (y1 - y0) / l;
      const ny = -(r1 - r0) / l;
      rows.push(this.nv);
      for (const [r, y, v] of [[r0, y0, run], [r1, y1, run + l]])
        for (let k = 0; k <= seg; k++) {
          const a = (k / seg) * Math.PI * 2;
          this.vert(r * Math.cos(a), y, -r * Math.sin(a), nr * Math.cos(a), ny, -nr * Math.sin(a), a * Math.max(r0, r1), v);
        }
      run += l;
    }
    for (const o of rows)
      for (let k = 0; k < seg; k++) {
        this.tri(o + k, o + k + 1, o + seg + 1 + k);
        this.tri(o + k + 1, o + seg + 2 + k, o + seg + 1 + k);
      }
    void base;
    return this;
  }

  /** Grid surface from a function (u, v in 0..1) with normals from finite differences. */
  sheet(nu: number, nv: number, f: (u: number, v: number) => P3, uvScale: [number, number] = [1, 1]): this {
    const base = this.nv;
    const e = 1e-3;
    for (let j = 0; j <= nv; j++)
      for (let i = 0; i <= nu; i++) {
        const u = i / nu;
        const v = j / nv;
        const p = f(u, v);
        const du = sub(f(Math.min(1, u + e), v), f(Math.max(0, u - e), v));
        const dv = sub(f(u, Math.min(1, v + e)), f(u, Math.max(0, v - e)));
        const k = norm(cross(du, dv));
        this.vert(p[0], p[1], p[2], k[0], k[1], k[2], u * uvScale[0], v * uvScale[1]);
      }
    for (let j = 0; j < nv; j++)
      for (let i = 0; i < nu; i++) {
        const o = base + j * (nu + 1) + i;
        this.tri(o, o + 1, o + nu + 2);
        this.tri(o, o + nu + 2, o + nu + 1);
      }
    return this;
  }

  /** Settled snow on a rectangle: flat top, rounded shoulders that hang slightly over the edge. */
  snowCap(x: number, y: number, z: number, sx: number, sz: number, h: number, over = 0.04, seg = 3): this {
    this.use(MATS.snow);
    const hx = sx / 2 + over;
    const hz = sz / 2 + over;
    const r = Math.min(h, hx, hz) * 0.95;
    const ring = (k: number): [number, number] => {
      const a = (k / seg) * (Math.PI / 2);
      return [r * (1 - Math.cos(a)), h - r + r * Math.sin(a)];
    };
    const base = this.nv;
    const c: [number, number][] = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
    for (let k = -1; k <= seg; k++) {
      const [inset, top] = k < 0 ? [over * 0.8, -0.01] : ring(k);
      const a = k < 0 ? -0.5 : (k / seg) * (Math.PI / 2);
      for (const [cx, cz] of c)
        this.vert(x + cx * (hx - inset), y + top, z + cz * (hz - inset), cx * Math.cos(a) * 0.7, Math.sin(a) + 0.05, cz * Math.cos(a) * 0.7, x + cx * (hx - inset), z + cz * (hz - inset) + top);
    }
    for (let k = 0; k <= seg; k++)
      for (let i = 0; i < 4; i++) {
        const a = base + k * 4 + i;
        const b = base + k * 4 + ((i + 1) % 4);
        this.tri(a, a + 4, b);
        this.tri(b, a + 4, b + 4);
      }
    const o = base + (seg + 1) * 4;
    this.tri(o, o + 2, o + 1);
    this.tri(o, o + 3, o + 2);
    return this;
  }

  clear(): this {
    this.nv = this.ni = 0;
    return this;
  }

  /** `tight` puts the bounding sphere around the vertices instead of around the origin. */
  build(tight = false): BufferGeometry {
    const g = new BufferGeometry();
    const n = this.nv;
    g.setAttribute('position', new BufferAttribute(this.pos.slice(0, n * 3), 3));
    g.setAttribute('normal', new BufferAttribute(this.nor.slice(0, n * 4), 4, true));
    g.setAttribute('aUv', this.cell ? halves(this.uv, n * 2) : new BufferAttribute(this.uv.slice(0, n * 2), 2));
    g.setAttribute('aCol', new BufferAttribute(this.col.slice(0, n * 4), 4, true));
    g.setAttribute('aMat', new BufferAttribute(this.mat.slice(0, n * 4), 4, false));
    if (this.cell) g.setAttribute('aCell', halves(this.cell, n * 2));
    g.setIndex(new BufferAttribute(n > 65535 ? this.idx.slice(0, this.ni) : new Uint16Array(this.idx.subarray(0, this.ni)), 1));
    const c = new Vector3();
    if (tight && n) {
      const lo = [1e9, 1e9, 1e9];
      const hi = [-1e9, -1e9, -1e9];
      for (let i = 0; i < n * 3; i++) {
        lo[i % 3] = Math.min(lo[i % 3], this.pos[i]);
        hi[i % 3] = Math.max(hi[i % 3], this.pos[i]);
      }
      c.set((lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2);
    }
    let r = 0;
    for (let i = 0; i < n * 3; i += 3) r = Math.max(r, Math.hypot(this.pos[i] - c.x, this.pos[i + 1] - c.y, this.pos[i + 2] - c.z));
    g.boundingSphere = new Sphere(c, r);
    return g;
  }

  get tris() {
    return this.ni / 3;
  }
}

/** Pairs of numbers, in 16 bits each where the browser knows such arrays. */
function halves(from: Float32Array, n: number): BufferAttribute {
  return 'Float16Array' in globalThis ? new Float16BufferAttribute(from.subarray(0, n), 2) : new BufferAttribute(from.slice(0, n), 2);
}

/** Gives back the copy in the page once the graphics card has the vertices. Whoever calls this can build them again. */
export function onlyOnGpu(g: BufferGeometry): BufferGeometry {
  for (const a of [...Object.values(g.attributes), g.index])
    (a as BufferAttribute | null)?.onUpload(function (this: BufferAttribute) {
      this.array = new (this.array.constructor as new (n: number) => typeof this.array)(0);
    });
  return g;
}

/** Ear clipping for small simple polygons, counter-clockwise. Returns index triples. */
export function earcut(p: readonly (readonly [number, number])[]): number[] {
  const n = p.length;
  if (n === 3) return [0, 1, 2];
  const idx = Array.from({ length: n }, (_, i) => i);
  const out: number[] = [];
  const area = (a: number, b: number, c: number) =>
    (p[b][0] - p[a][0]) * (p[c][1] - p[a][1]) - (p[b][1] - p[a][1]) * (p[c][0] - p[a][0]);
  let guard = 0;
  while (idx.length > 3 && guard++ < 1000) {
    let cut = false;
    for (let i = 0; i < idx.length; i++) {
      const a = idx[(i + idx.length - 1) % idx.length];
      const b = idx[i];
      const c = idx[(i + 1) % idx.length];
      if (area(a, b, c) <= 1e-9) continue;
      let ok = true;
      for (const q of idx) {
        if (q === a || q === b || q === c) continue;
        if (area(a, b, q) >= 0 && area(b, c, q) >= 0 && area(c, a, q) >= 0) {
          ok = false;
          break;
        }
      }
      if (!ok) continue;
      out.push(a, b, c);
      idx.splice(i, 1);
      cut = true;
      break;
    }
    if (!cut) idx.splice(0, 1);
  }
  out.push(idx[0], idx[1], idx[2]);
  return out;
}

/** Area with sign: positive when counter-clockwise in an x-right, y-up plane. */
export function signedArea(p: readonly (readonly [number, number])[]): number {
  let a = 0;
  for (let i = 0; i < p.length; i++) {
    const q = p[(i + 1) % p.length];
    a += p[i][0] * q[1] - q[0] * p[i][1];
  }
  return a / 2;
}
