import { BufferGeometry, Material, Mesh, Object3D } from 'three';
import { finish, type Work } from '../core/slices';
import type { Building, Resort } from '../core/types';
import { inZone, replaced, type StationZone } from '../lifts/layout';
import type { Terrain } from '../world/terrain';
import { earcut, Geo, MATS, onlyOnGpu, type Mat } from './kit/geo';
import type { View } from './kit/pool';
import { fitText, SignSheet } from './kit/signs';
import { half, hash, offset, plan, random, splitAtAxis, type P2 } from './plan';

const SHADOW_LAYER = 1;
/** Storey height, equal to the window cell of the facade shader. */
const STOREY = 2.8;
/** Eaves, balconies and furniture are drawn, and shadows cast, up to this distance. */
const NEAR = 230;

const TIMBER = [0x4a3324, 0x5b3d28, 0x7a5434, 0x8f6238, 0x574a3f, 0x6a4a32];
const PLASTER = [0xe9e4d8, 0xe6dcc6, 0xdfd5c0, 0xeae7e0, 0xd9c9a8];
const wood = (c: number, style = 0): Mat => ({ ...MATS.timber, color: c, style, snow: 0.12 });
const stucco = (c: number, style = 0): Mat => ({ ...MATS.plaster, color: c, style, snow: 0.1 });
const STONE: Mat = { ...MATS.stone, color: 0x8f8a80, snow: 0.35, scale: 0.72 };
const FASCIA: Mat = { ...MATS.timber, color: 0x3a281c, snow: 0.1 };
const SOFFIT: Mat = { ...MATS.planks, color: 0x6e4c30, ao: 0.55, snow: 0 };
const DECK: Mat = { ...MATS.planks, color: 0x7a5a3e, snow: 0.95 };
const RAIL: Mat = { ...MATS.timber, color: 0x5a3c26, snow: 0.3 };

/** Everything about one house, in its own frame: x along the ridge, w across (w = -z). */
interface House {
  g: Geo;
  poly: P2[];
  seed: () => number;
  a: number;
  b: number;
  /** Heights in the world. */
  eave: number;
  low: number;
  high: number;
  tan: number;
  over: number;
  snow: number;
  walls: { lower: Mat; upper: Mat; gable: Mat; split: number };
  ground: (x: number, w: number) => number;
  cell: [number, number];
}

const roofAt = (h: House, w: number) => h.eave + (h.b - Math.abs(w)) * h.tan;

function wall(h: House, p: P2, q: P2, bay: number): number {
  const { g } = h;
  const L = Math.hypot(q[0] - p[0], q[1] - p[1]);
  const n = L < 1.7 ? 0 : Math.max(1, Math.round(L / 3.1));
  if (n > 5) {
    // Long walls are cut so that the lowest row of windows can follow the slope.
    const k = Math.floor(n / 2) / n;
    const m: P2 = [p[0] + (q[0] - p[0]) * k, p[1] + (q[1] - p[1]) * k];
    const g0 = h.ground(p[0], p[1]);
    const g1 = h.ground(q[0], q[1]);
    if (Math.abs(g0 - g1) > 1 && (p[1] * q[1] > 0 || Math.abs(p[1] - q[1]) < 0.01)) {
      const a = wall(h, p, m, bay);
      return a + wall(h, m, q, bay + a);
    }
  }
  bay %= 40;
  const nx = (q[1] - p[1]) / L;
  const nz = (q[0] - p[0]) / L;
  let top = -Infinity;
  for (let k = 0; k <= 4; k++) {
    const t = k / 4;
    top = Math.max(top, h.ground(p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t));
  }
  // Rows of windows are counted down from the eaves; a row needs its sill above the snow.
  const rows = n ? Math.max(0, Math.floor((h.eave - top + 0.35) / STOREY)) : 0;
  const quad = (m: Mat, y0: number, y1: number, plain: boolean) => {
    if (y1 - y0 < 0.02) return;
    g.use(plain ? { ...m, style: 0 } : m);
    const v = (y: number) => h.cell[1] + 8 + (y - h.eave) / STOREY;
    const vert = (r: P2, y: number, s: number) => {
      g.facade(h.cell[0] + bay + s * Math.max(1, n), v(y));
      return g.vert(r[0], y, -r[1], nx, 0, nz, s * L, y);
    };
    const i = vert(p, y0, 0);
    vert(q, y0, 1);
    vert(q, y1, 1);
    vert(p, y1, 0);
    g.tri(i, i + 1, i + 2);
    g.tri(i, i + 2, i + 3);
  };
  const free = h.eave - rows * STOREY;
  const split = h.eave - h.walls.split * STOREY;
  const base = h.low - 1.2;
  const { lower, upper, gable } = h.walls;
  g.shade(0.8);
  quad(lower, base, Math.min(free, split), true);
  if (split < free) quad(upper, split, free, true);
  quad(lower, Math.max(base, free), split, false);
  quad(upper, Math.max(split, free), h.eave, false);
  // Above the eaves: the gable triangle, cut into pieces that follow the roof.
  const yp = roofAt(h, p[1]);
  const yq = roofAt(h, q[1]);
  const tri = (r: P2, s: P2, a: number, b: number) => {
    if (Math.max(a, b) - h.eave < 0.03) return;
    g.use({ ...gable, style: 0 }).shade(0.8);
    const i = g.vert(r[0], h.eave, -r[1], nx, 0, nz, 0, h.eave);
    const l = Math.hypot(s[0] - r[0], s[1] - r[1]);
    g.vert(s[0], h.eave, -s[1], nx, 0, nz, l, h.eave);
    g.vert(s[0], b, -s[1], nx, 0, nz, l, b);
    g.vert(r[0], a, -r[1], nx, 0, nz, 0, a);
    g.tri(i, i + 1, i + 2);
    g.tri(i, i + 2, i + 3);
  };
  if (p[1] * q[1] < -1e-3) {
    const t = p[1] / (p[1] - q[1]);
    const m: P2 = [p[0] + (q[0] - p[0]) * t, 0];
    const ym = roofAt(h, 0);
    tri(p, m, yp, ym);
    tri(m, q, ym, yq);
    // A window under the ridge.
    if (ym - h.eave > 2.3 && rows > 0) {
      const s = 0.72;
      const cx = m[0] + nx * 0.02;
      const cw = -(-m[1] + nz * 0.02);
      const dx = (q[0] - p[0]) / L;
      const dw = (q[1] - p[1]) / L;
      g.use(gable.style ? gable : { ...gable, style: 1 });
      const v0 = h.cell[1] + 8;
      const id: number[] = [];
      for (const [e, f] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
        const y = h.eave + 1.18 + f * 0.86;
        g.facade(h.cell[0] + bay + Math.floor(n / 2) + 0.5 + (e * s) / 3, v0 + 0.5 + (f * 0.86 + 0.0) / STOREY);
        id.push(g.vert(cx + dx * e * s, y, -(cw + dw * e * s), nx, 0, nz, e * s, y));
      }
      g.tri(id[0], id[1], id[2]);
      g.tri(id[0], id[2], id[3]);
    }
  } else tri(p, q, yp, yq);
  return Math.max(1, n);
}

/** Roof planes over the outline: soffit, fascia and a snow cover with rounded shoulders. */
function roof(h: House) {
  const { g } = h;
  const T = 0.22;
  const out = offset(h.poly, h.over);
  const y = (w: number) => roofAt(h, w);
  const edge = splitAtAxis(out);
  const n = edge.length;
  for (let i = 0; i < n; i++) {
    const p = edge[i];
    const q = edge[(i + 1) % n];
    g.use(FASCIA).face([p[0], y(p[1]), -p[1]], [q[0], y(q[1]), -q[1]], [q[0], y(q[1]) + T, -q[1]], [p[0], y(p[1]) + T, -p[1]]);
  }
  const plane = (o: P2[], lift: number, m: Mat, up: boolean, soft: boolean) => {
    for (const s of [1, -1] as const) {
      const c = half(o, s);
      if (c.length < 3) continue;
      const t = earcut(c);
      g.use(m);
      const k = up ? 1 : -1;
      const base = g.nv;
      for (const r of c) {
        const flat = soft && Math.abs(r[1]) < 1e-2;
        g.vert(r[0], y(r[1]) + lift, -r[1], 0, k, flat ? 0 : -k * s * h.tan, r[0], r[1]);
      }
      for (let i = 0; i < t.length; i += 3) up ? g.tri(base + t[i], base + t[i + 1], base + t[i + 2]) : g.tri(base + t[i], base + t[i + 2], base + t[i + 1]);
    }
  };
  plane(out, 0, SOFFIT, false, false);
  const S = h.snow;
  // Outline inset, height and tilt of the normal, from the eaves up to the top of the cover.
  const rings: [number, number, number][] = [
    [0.03, 0, -0.1],
    [-0.07, S * 0.3, 0.1],
    [-0.04, S * 0.72, 0.6],
    [0.12, S, 1.3],
  ];
  const loops = rings.map(([d, e, a]) => ({ p: splitAtAxis(offset(h.poly, h.over - d)), e, a }));
  if (loops.every((l) => l.p.length === loops[0].p.length)) {
    g.use(MATS.snow);
    const m = loops[0].p.length;
    const id: number[] = [];
    for (const l of loops)
      for (let i = 0; i < m; i++) {
        const a = l.p[(i + m - 1) % m];
        const b = l.p[i];
        const c = l.p[(i + 1) % m];
        let ox = b[1] - a[1] + (c[1] - b[1]);
        let ow = -(b[0] - a[0]) - (c[0] - b[0]);
        const k = Math.hypot(ox, ow) || 1;
        ox /= k;
        ow /= k;
        const e = Math.cos(l.a);
        id.push(g.vert(b[0], y(b[1]) + T + l.e, -b[1], ox * e, Math.sin(l.a), -ow * e - (Math.abs(b[1]) < 1e-2 ? 0 : Math.sign(b[1]) * h.tan * Math.sin(l.a)), b[0] + b[1], b[1] + l.e));
      }
    for (let k = 0; k + 1 < loops.length; k++)
      for (let i = 0; i < m; i++) {
        const j = (i + 1) % m;
        g.tri(id[k * m + i], id[k * m + j], id[k * m + m + j]);
        g.tri(id[k * m + i], id[k * m + m + j], id[k * m + m + i]);
      }
    plane(offset(h.poly, h.over - 0.12), T + S, MATS.snow, true, true);
  } else plane(out, T + S * 0.5, MATS.snow, true, true);
}

/** Snow shoulder where the walls meet the ground. */
function drifts(h: House) {
  const { g } = h;
  g.use(MATS.snow);
  const n = h.poly.length;
  const outer = offset(h.poly, 1.1);
  const mid = offset(h.poly, 0.45);
  const inner = offset(h.poly, -0.05);
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const L = Math.hypot(h.poly[j][0] - h.poly[i][0], h.poly[j][1] - h.poly[i][1]);
    const k = Math.max(1, Math.round(L / 3));
    const nx = (h.poly[j][1] - h.poly[i][1]) / L;
    const nz = (h.poly[j][0] - h.poly[i][0]) / L;
    const rows: number[][] = [];
    // The wall takes a third of the sky from the snow at its foot, as in ContactShade.
    for (const [ring, lift, tilt, open] of [[inner, 0.2, 0.22, 0.62], [mid, 0.08, 0.16, 0.66], [outer, -0.06, 0.04, 0.7]] as const) {
      g.shade(open);
      const row: number[] = [];
      for (let e = 0; e <= k; e++) {
        const t = e / k;
        const x = ring[i][0] + (ring[j][0] - ring[i][0]) * t;
        const w = ring[i][1] + (ring[j][1] - ring[i][1]) * t;
        const y = h.ground(x, w) + lift * (lift > 0 ? 0.75 + 0.5 * h.seed() : 1);
        row.push(g.vert(x, y, -w, nx * tilt, 1, nz * tilt, x + y, w));
      }
      rows.push(row);
    }
    for (let r = 0; r < 2; r++)
      for (let e = 0; e < k; e++) {
        const a = rows[r][e];
        const b = rows[r + 1][e];
        g.tri(a, b, rows[r + 1][e + 1]);
        g.tri(a, rows[r + 1][e + 1], rows[r][e + 1]);
      }
  }
}

function chimneys(h: House, count: number) {
  const { g } = h;
  for (let i = 0; i < count; i++) {
    const x = (h.seed() - 0.5) * h.a * 1.1;
    const w = (h.seed() < 0.5 ? -1 : 1) * h.b * (0.18 + 0.2 * h.seed());
    if (!insideP(h.poly, x, w)) continue;
    const s = 0.55 + 0.3 * h.seed();
    const y0 = roofAt(h, w) - 0.2;
    const y1 = roofAt(h, 0) + 0.7 + 0.5 * h.seed();
    g.use(h.seed() < 0.5 ? STONE : stucco(0xd8d2c4)).box(x, (y0 + y1) / 2, -w, s, y1 - y0, s, 0.02);
    g.use({ ...MATS.concrete, snow: 0 });
    for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) g.box(x + a * s * 0.38, y1 + 0.11, -w + b * s * 0.38, 0.1, 0.24, 0.1);
    g.box(x, y1 + 0.26, -w, s + 0.18, 0.08, s + 0.18, 0.01);
    g.snowCap(x, y1 + 0.3, -w, s + 0.16, s + 0.16, 0.22, 0.02, 2);
  }
}

const insideP = (p: readonly P2[], x: number, y: number) => {
  let c = false;
  for (let i = 0, j = p.length - 1; i < p.length; j = i++)
    if (p[i][1] > y !== p[j][1] > y && x < ((p[j][0] - p[i][0]) * (y - p[i][1])) / (p[j][1] - p[i][1]) + p[i][0]) c = !c;
  return c;
};

/** Frame on a wall: x along it, z outwards, y = world height. */
function onWall(h: House, i: number, run: (L: number) => void) {
  const p = h.poly[i];
  const q = h.poly[(i + 1) % h.poly.length];
  const L = Math.hypot(q[0] - p[0], q[1] - p[1]);
  h.g.push().move((p[0] + q[0]) / 2, 0, -(p[1] + q[1]) / 2).ry(Math.atan2(q[1] - p[1], q[0] - p[0]));
  run(L);
  h.g.pop();
}

function balcony(h: House, i: number, y: number, depth: number, width: number, modern: boolean) {
  const { g } = h;
  onWall(h, i, (L) => {
    const W = Math.min(L - 0.3, width);
    g.use({ ...MATS.planks, color: 0x6e4c30, snow: 0.8 }).box(0, y - 0.09, depth / 2, W, 0.16, depth, 0.01);
    const n = Math.max(2, Math.round(W / 2.2));
    g.use(RAIL);
    for (let k = 0; k <= n; k++) {
      const x = -W / 2 + 0.1 + ((W - 0.2) * k) / n;
      g.box(x, y - 0.3, depth * 0.45, 0.14, 0.24, depth * 0.9);
      g.box(x, y + 0.48, depth - 0.07, 0.09, 0.98, 0.09);
    }
    const H = 0.92;
    if (modern) {
      g.use({ ...MATS.glass, color: 0x55666c, snow: 0 }).box(0, y + 0.5, depth - 0.06, W - 0.1, 0.72, 0.02);
      for (const s of [-1, 1]) g.box((s * W) / 2 - s * 0.04, y + 0.5, depth / 2, 0.02, 0.72, depth - 0.15);
    } else {
      // Boards with narrow gaps, as on farmhouses.
      const m = Math.min(26, Math.round(W / 0.34));
      for (let k = 0; k < m; k++) g.box(-W / 2 + ((k + 0.5) * W) / m, y + 0.5, depth - 0.05, (W / m) * 0.82, 0.7, 0.035);
      for (const s of [-1, 1]) g.box((s * W) / 2 - s * 0.03, y + 0.5, depth / 2, 0.035, 0.7, depth - 0.1);
    }
    g.use(RAIL).box(0, y + H + 0.02, depth - 0.05, W + 0.06, 0.08, 0.14, 0.01);
    for (const s of [-1, 1]) g.box((s * W) / 2 - s * 0.03, y + H + 0.02, depth / 2, 0.1, 0.08, depth);
    g.snowCap(0, y + H + 0.06, depth - 0.05, W, 0.12, 0.09, 0.02, 2);
  });
}

/** Beam ends that carry the overhanging roof on the gable walls. */
function purlins(h: House) {
  const { g } = h;
  if (h.over < 0.55 || h.tan < 0.1) return;
  const reach = h.over - 0.12;
  h.poly.forEach((p, i) => {
    const q = h.poly[(i + 1) % h.poly.length];
    if (Math.abs(q[0] - p[0]) > 0.6 || Math.abs(q[1] - p[1]) < h.b * 1.2) return;
    const s = Math.sign(q[1] - p[1]);
    g.use(FASCIA);
    for (const f of [-0.97, -0.5, 0, 0.5, 0.97]) {
      const w = f * h.b;
      if ((w - p[1]) * (w - q[1]) > 0.02) continue;
      g.box(p[0] + (s * reach) / 2, roofAt(h, w) - 0.14, -w, reach, 0.26, 0.2, 0.01);
    }
  });
}

function door(h: House, i: number, at: number) {
  const { g } = h;
  const p = h.poly[i];
  const q = h.poly[(i + 1) % h.poly.length];
  onWall(h, i, (L) => {
    if (L < 2.4) return;
    const t = 0.5 + at / L;
    const y = h.ground(p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t) + 0.12;
    if (y + 2.3 > h.eave) return;
    g.use({ ...MATS.timber, color: 0x2e1f16, snow: 0 }).box(at, y + 1.08, 0.03, 1.24, 2.26, 0.14, 0.01);
    g.use({ ...MATS.planks, color: 0x7b4f2c, snow: 0 }).box(at, y + 1.02, 0.09, 1.0, 2.04, 0.06, 0.01);
    g.use(MATS.glass).box(at, y + 1.55, 0.125, 0.5, 0.6, 0.01);
    g.use(MATS.concrete).box(at, y - 0.45, 0.6, 1.9, 0.9, 1.3, 0.02);
    // Small canopy.
    g.use(FASCIA).push().move(at, y + 2.62, 0.05).rx(0.28).box(0, 0, 0.6, 1.9, 0.08, 1.25, 0.01).pop();
    g.push().move(at, y + 2.66, 0.05).rx(0.28).snowCap(0, 0, 0.6, 1.85, 1.2, 0.22, 0.02, 3).pop();
  });
}

/** Sun terrace of a mountain hut with tables, benches and folded parasols. */
function terrace(h: House, i: number, free: (x: number, w: number) => boolean) {
  const { g } = h;
  const p = h.poly[i];
  const q = h.poly[(i + 1) % h.poly.length];
  const L = Math.hypot(q[0] - p[0], q[1] - p[1]);
  const W = Math.min(16, L + 1);
  let D = 7;
  const nx = (q[1] - p[1]) / L;
  const nw = -(q[0] - p[0]) / L;
  const mx = (p[0] + q[0]) / 2;
  const mw = (p[1] + q[1]) / 2;
  const dx = (q[0] - p[0]) / L;
  const dw = (q[1] - p[1]) / L;
  const at = (x: number, z: number): [number, number] => [mx + dx * x + nx * z, mw + dw * x + nw * z];
  while (D > 3 && ![-W / 2, 0, W / 2].every((x) => free(...at(x, D)))) D -= 1;
  if (D <= 3) return;
  let y = -Infinity;
  let lo = Infinity;
  for (const x of [-W / 2, 0, W / 2])
    for (const z of [0.3, D / 2, D]) {
      const e = h.ground(...at(x, z));
      y = Math.max(y, e);
      lo = Math.min(lo, e);
    }
  if (y - lo > 5 || y + 2 > h.eave) return;
  y += 0.3;
  onWall(h, i, () => {
    g.use(DECK).box(0, y - 0.08, D / 2, W, 0.16, D, 0.01);
    g.use(RAIL).box(0, y - 0.28, D - 0.1, W, 0.24, 0.12);
    const n = Math.max(2, Math.round(W / 2.4));
    for (let k = 0; k <= n; k++) {
      const x = -W / 2 + 0.07 + ((W - 0.14) * k) / n;
      g.box(x, (y + 1.0 + lo - 0.6) / 2, D - 0.08, 0.14, y + 1.0 - lo + 0.6, 0.14);
    }
    for (const s of [-1, 1]) g.box(s * (W / 2 - 0.07), (y + 1.0 + lo - 0.6) / 2, D * 0.45, 0.14, y + 1.0 - lo + 0.6, 0.14);
    for (const e of [0.35, 0.65]) g.box(0, y + e, D - 0.08, W, 0.09, 0.04);
    g.box(0, y + 1.0, D - 0.08, W, 0.07, 0.16, 0.01);
    for (const s of [-1, 1]) {
      const a = s * (W / 2 - 0.07);
      for (const e of [0.35, 0.65]) g.box(a, y + e, D * 0.62, 0.04, 0.09, D * 0.72);
      g.box(a, y + 1.0, D * 0.62, 0.16, 0.07, D * 0.76, 0.01);
    }
    g.snowCap(0, y + 1.03, D - 0.08, W * 0.98, 0.14, 0.1, 0.02, 2);
    const cols = Math.floor((W - 1.6) / 2.6);
    for (let c = 0; c < cols; c++)
      for (const z of D > 5.5 ? [1.9, D - 1.8] : [D / 2]) {
        const x = (c - (cols - 1) / 2) * 2.6;
        table(g, x, y, z, h.seed() < 0.55, h.seed() < 0.35);
      }
  });
}

function table(g: Geo, x: number, y: number, z: number, snowy: boolean, parasol: boolean) {
  const m: Mat = { ...MATS.planks, color: 0x9c7446, snow: snowy ? 0.95 : 0.3 };
  g.use(m).box(x, y + 0.74, z, 0.72, 0.045, 1.9, 0.008);
  for (const s of [-1, 1]) {
    g.box(x + s * 0.66, y + 0.44, z, 0.28, 0.045, 1.9, 0.008);
    g.push().move(x, y + 0.36, z + s * 0.7);
    for (const e of [-1, 1]) g.push().move(e * 0.3, 0, 0).rz(e * 0.42).box(0, 0, 0, 0.08, 0.82, 0.05).pop();
    g.box(0, 0.05, 0, 1.5, 0.08, 0.05);
    g.pop();
  }
  if (!parasol) return;
  g.use(MATS.galvanised).cyl([x, y, z], [x, y + 2.7, z], 0.022, 0.022, 6);
  g.use({ ...MATS.plaster, color: 0xc9b48c, snow: 0.2 }).cyl([x, y + 1.35, z], [x, y + 2.55, z], 0.13, 0.05, 8);
}

function tower(h: House, x: number, w: number) {
  const { g } = h;
  const s = Math.min(3, Math.max(2.1, h.b * 0.55));
  const top = Math.max(h.eave + 12, h.low + 21);
  const y0 = h.low - 1.2;
  const m = stucco(0xe8e3d6);
  const c: P2[] = [[x - s, w - s], [x + s, w - s], [x + s, w + s], [x - s, w + s]];
  for (let i = 0; i < 4; i++) {
    const p = c[i];
    const q = c[(i + 1) % 4];
    const nx = (q[1] - p[1]) / (2 * s);
    const nz = (q[0] - p[0]) / (2 * s);
    const quad = (a: number, b: number, style: number, u0: number, u1: number) => {
      g.use({ ...m, style });
      const id: number[] = [];
      for (const [r, y, u] of [[p, a, u0], [q, a, u1], [q, b, u1], [p, b, u0]] as const) {
        g.facade(h.cell[0] + 4 + i + u, h.cell[1] + (y === a ? 0 : 1));
        id.push(g.vert(r[0], y, -r[1], nx, 0, nz, r[0] + r[1], y));
      }
      g.tri(id[0], id[1], id[2]);
      g.tri(id[0], id[2], id[3]);
    };
    quad(y0, top - 3.6, 0, 0, 1);
    quad(top - 3.6, top - 0.4, 6, -0.25, 1.25);
    quad(top - 0.4, top, 0, 0, 1);
    // Clock face.
    const mx = (p[0] + q[0]) / 2 + nx * 0.03;
    const mw = (p[1] + q[1]) / 2 - nz * 0.03;
    const y = top - 5.2;
    g.use(MATS.white).cyl([mx, y, -mw], [mx + nx * 0.06, y, -mw + nz * 0.06], 0.95, 0.95, 24);
    g.use(MATS.black);
    g.push().move(mx + nx * 0.08, y, -mw + nz * 0.08).ry(Math.atan2(nx, nz));
    g.push().rz(-0.9).box(0, 0.32, 0, 0.07, 0.64, 0.02).pop();
    g.push().rz(1.3).box(0, 0.24, 0, 0.09, 0.48, 0.02).pop();
    g.pop();
  }
  g.use({ ...MATS.concrete, color: 0xd6d1c6 });
  g.box(x, top, -w, s * 2 + 0.5, 0.3, s * 2 + 0.5, 0.05);
  // Octagonal spire with a flared foot.
  const H = 11;
  g.use({ ...MATS.slate, color: 0x54524f, snow: 0.72 }).push().move(x, top + 0.15, -w).ry(Math.PI / 8);
  g.cyl([0, 0, 0], [0, 1.5, 0], s * 1.42, s * 0.98, 8, false);
  g.cyl([0, 1.5, 0], [0, H, 0], s * 0.98, 0.06, 8, false);
  g.pop();
  g.use(MATS.yellow).cyl([x, top + H, -w], [x, top + H + 0.5, -w], 0.16, 0.16, 8);
  g.box(x, top + H + 1.2, -w, 0.07, 1.5, 0.07);
  g.box(x, top + H + 1.45, -w, 0.7, 0.07, 0.07);
}

interface Item {
  b: Building;
  /** Place in the list of the resort, which gives the house its own cells of windows. */
  i: number;
  x: number;
  z: number;
  r: number;
}

/** Houses that are drawn together. */
interface Block {
  items: Item[];
  x: number;
  z: number;
  r: number;
  meshes: Mesh[];
}

/** Side of a block of outer shapes, which are always there, and of one with everything, m. */
const FAR_BLOCK = 800;
const NEAR_BLOCK = 80;
/** Blocks are built this much earlier than they are drawn, and kept this much longer, m. */
const AHEAD = 60;
const KEEP = 85;
/** After a jump this much around the camera is built at once, m; the rest follows at the usual pace. */
const AT_ONCE = 130;
/** Time for building per picture, ms. */
const SHARE = 0.8;

function blocks(items: readonly Item[], size: number): Block[] {
  const map = new Map<string, Block>();
  for (const q of items) {
    const key = `${Math.floor(q.x / size)},${Math.floor(q.z / size)}`;
    const b = map.get(key);
    if (b) b.items.push(q);
    else map.set(key, { items: [q], x: 0, z: 0, r: 0, meshes: [] });
  }
  for (const b of map.values()) {
    for (const q of b.items) {
      b.x += q.x / b.items.length;
      b.z += q.z / b.items.length;
    }
    for (const q of b.items) b.r = Math.max(b.r, Math.hypot(q.x - b.x, q.z - b.z) + q.r);
  }
  return [...map.values()];
}

/**
 * The outer shapes of all houses stand in the memory of the graphics card for good. Eaves, balconies, chimneys and
 * terraces have fifteen times as many vertices: they are built for the blocks around the camera only, a house at a time.
 */
export class Buildings {
  private readonly far: Block[];
  private readonly near: Block[];
  private readonly items: Item[] = [];
  private scratch = new Geo(4000, true);
  private work: { block: Block; next: number; shell: number[] } | null = null;
  private lastX = Infinity;
  private lastZ = Infinity;
  private lastR = 0;
  /** Snow at the time of the outer shapes: with other drifts the parts of a house would not fit together. */
  private readonly laid: Terrain['conditions'];

  constructor(private readonly parent: Object3D, private readonly material: Material, resort: Resort, private readonly terrain: Terrain, private readonly zones: StationZone[]) {
    const list = resort.meta.buildings.filter((b) => !replaced(b.poly, zones));
    list.forEach((b, i) => {
      const box = plan(b.poly)?.box;
      if (box) this.items.push({ b, i, x: box.cx, z: -box.cy, r: Math.hypot(box.a, box.b) + 3 });
    });
    this.far = blocks(this.items, FAR_BLOCK);
    this.near = blocks(this.items, NEAR_BLOCK);
    this.laid = terrain.conditions;
  }

  /** The outer shapes of all houses, once before the first picture; `signs` takes their names. */
  *outline(signs: SignSheet | null): Work {
    const g = this.scratch;
    for (const f of this.far) {
      g.clear();
      for (const q of f.items) {
        yield;
        this.build(g, q.b, q.i, signs, null);
      }
      if (g.ni) f.meshes.push(this.add(onlyOnGpu(g.build(true)), 'buildings'));
    }
    this.scratch = new Geo(4000, true);
  }

  private add(geo: BufferGeometry, name: string): Mesh {
    const m = new Mesh(geo, this.material);
    m.name = name;
    m.matrixAutoUpdate = false;
    m.receiveShadow = true;
    this.parent.add(m);
    return m;
  }

  /** Builds the houses of a block, for at most `ms`; true when it is complete. */
  private raise(block: Block, ms: number): boolean {
    const g = this.scratch;
    if (this.work?.block !== block) {
      this.work = { block, next: 0, shell: [] };
      g.clear();
    }
    const w = this.work;
    const t = performance.now();
    while (w.next < block.items.length) {
      const q = block.items[w.next++];
      this.build(g, q.b, q.i, null, w.shell);
      if (performance.now() - t > ms && w.next < block.items.length) return false;
    }
    this.work = null;
    // First what is only near, then the outer shapes again, which the far blocks already show: they cast shadows only.
    const all = g.build(true);
    const index = all.index!.array as Uint16Array | Uint32Array;
    let n = 0;
    for (let k = 0; k <= w.shell.length; k += 2) {
      const to = w.shell[k] ?? g.ni;
      const from = k ? w.shell[k - 1] : 0;
      index.set(g.idx.subarray(from, to), n);
      n += to - from;
    }
    const split = n;
    for (let k = 0; k < w.shell.length; k += 2) {
      index.set(g.idx.subarray(w.shell[k], w.shell[k + 1]), n);
      n += w.shell[k + 1] - w.shell[k];
    }
    const shade = new BufferGeometry();
    shade.boundingSphere = all.boundingSphere;
    for (const k of Object.keys(all.attributes)) shade.setAttribute(k, all.attributes[k]);
    shade.setIndex(all.index);
    all.setDrawRange(0, split);
    onlyOnGpu(all);
    const detail = this.add(all, 'building-details');
    const shadow = this.add(shade, 'building-shadows');
    shadow.castShadow = true;
    shadow.layers.set(SHADOW_LAYER);
    block.meshes.push(detail, shadow);
    return true;
  }

  private drop(b: Block): void {
    for (const m of b.meshes) {
      m.geometry.dispose();
      m.removeFromParent();
    }
    b.meshes.length = 0;
  }

  /** One house. Without `shell` only its outer shape; otherwise everything, and `shell` gets the range of that shape. */
  private build(g: Geo, b: Building, i: number, signs: SignSheet | null, shell: number[] | null) {
    const { terrain } = this;
    const now = terrain.conditions;
    terrain.conditions = this.laid;
    this.shape(g, b, i, signs, shell);
    terrain.conditions = now;
  }

  private shape(g: Geo, b: Building, i: number, signs: SignSheet | null, shell: number[] | null) {
    const { terrain } = this;
    const shape = plan(b.poly);
    if (!shape) return;
    const { poly, box, area: A } = shape;
    const seed = random(hash(`${Math.round(b.poly[0] * 10)},${Math.round(b.poly[1] * 10)}`));
    const wx = (x: number, w: number) => box.cx + x * box.ux - w * box.uy;
    const wz = (x: number, w: number) => -(box.cy + x * box.uy + w * box.ux);
    const ground = (x: number, w: number) => terrain.height(wx(x, w), wz(x, w));
    let low = Infinity;
    let high = -Infinity;
    let sum = 0;
    let n = 0;
    for (let k = 0; k < poly.length; k++) {
      const q = poly[(k + 1) % poly.length];
      for (const t of [0, 0.5]) {
        const e = ground(poly[k][0] + (q[0] - poly[k][0]) * t, poly[k][1] + (q[1] - poly[k][1]) * t);
        low = Math.min(low, e);
        high = Math.max(high, e);
        sum += e;
        n++;
      }
    }
    const small = A < 38 && b.kind !== 'hut' && b.kind !== 'church';
    const shed = small || (b.kind === 'other' && seed() < 0.35 && A < 160);
    const kind = b.kind === 'other' || b.kind === 'station' ? 'house' : b.kind;
    // Measured heights of narrow plans often catch trees, masts or a spire.
    let height = Math.min(Math.max(shed ? 2.3 : 2.9, b.height), Math.max(3, box.b * (kind === 'church' ? 2.2 : 2.4)));
    // Eaves are quantised to whole storeys above a low plinth, otherwise windows sit at odd heights.
    // Without a mapped height the size of the plan tells how many storeys are likely.
    if (b.height === 5 || b.height === 6) {
      if (kind === 'hotel') height = STOREY * (3 + Math.floor(seed() * 1.6) + (A > 380 ? 1 : 0)) + 0.5;
      else if (kind === 'house' && A > 130 && A < 900 && seed() < 0.45) height = STOREY * 3 + 0.5;
    }
    if (!shed && kind !== 'church') height = Math.max(1, Math.round((height - 0.4) / STOREY)) * STOREY + 0.5;
    const eave = Math.max(sum / n + height, high + (shed ? 2 : 2.75));
    const big = box.b > 10.5 || A > 900;
    const pitch = kind === 'church' ? 1.15 : big ? 0.04 : shed ? 0.42 : kind === 'hotel' ? 0.36 + 0.1 * seed() : 0.38 + 0.22 * seed();
    const rise = kind === 'church' ? 9 : 4.6;
    const tan = Math.min(pitch, rise / box.b);
    const over = kind === 'church' ? 0.35 : big ? 0.45 : shed ? 0.35 : kind === 'hut' ? 0.9 + 0.3 * seed() : 0.8 + 0.5 * seed();
    const t = TIMBER[Math.floor(seed() * TIMBER.length)];
    const s = PLASTER[Math.floor(seed() * PLASTER.length)];
    const storeys = Math.max(1, Math.round((eave - sum / n) / STOREY));
    let walls: House['walls'];
    const roll = seed();
    if (kind === 'church') walls = { lower: stucco(0xe8e3d6), upper: stucco(0xe8e3d6, 6), gable: stucco(0xe8e3d6, 6), split: 1 };
    else if (shed) walls = { lower: STONE, upper: wood(t, A > 30 ? 3 : 0), gable: wood(t), split: 1 };
    else if (kind === 'hut') walls = roll < 0.6 ? { lower: { ...STONE, style: 3 }, upper: { ...MATS.log, color: t, style: 1, snow: 0.12 }, gable: wood(t, 1), split: 1 } : { lower: { ...STONE, style: 3 }, upper: wood(t, 1), gable: wood(t, 1), split: Math.max(1, storeys - 1) };
    else if (roll < 0.55) walls = { lower: stucco(s, 2), upper: wood(t, 1), gable: wood(t, 1), split: Math.max(1, storeys - 1) };
    else if (roll < 0.85) walls = { lower: stucco(s, 2), upper: stucco(s, 2), gable: wood(t, 1), split: storeys };
    else walls = { lower: { ...STONE, style: 3 }, upper: wood(t, 1), gable: wood(t, 1), split: Math.max(1, storeys - 1) };
    const h: House = {
      g, poly, seed, a: box.a, b: box.b, eave, low, high, tan, over, walls, ground,
      snow: (kind === 'church' ? 0.16 : 0.32) + 0.26 * seed(), cell: [(i % 20) * 60, Math.floor(i / 20) * 16],
    };
    const first = g.ni;
    g.push().move(box.cx, 0, -box.cy).ry(Math.atan2(box.uy, box.ux));
    let bay = 0;
    poly.forEach((p, k) => {
      bay += wall(h, p, poly[(k + 1) % poly.length], bay);
    });
    roof(h);
    // The side that looks down the valley gets the balconies and the terrace.
    const side = (want: (p: P2, q: P2, L: number) => boolean) => {
      let best = -1;
      let score = Infinity;
      poly.forEach((p, k) => {
        const q = poly[(k + 1) % poly.length];
        const L = Math.hypot(q[0] - p[0], q[1] - p[1]);
        if (!want(p, q, L)) return;
        const nx = (q[1] - p[1]) / L;
        const nw = -(q[0] - p[0]) / L;
        const e = ground((p[0] + q[0]) / 2 + nx * 6, (p[1] + q[1]) / 2 + nw * 6);
        if (e < score) {
          score = e;
          best = k;
        }
      });
      return best;
    };
    const gableEnd = side((p, q, L) => Math.abs(q[0] - p[0]) < L * 0.3 && L > 4.5);
    const long = side((p, q, L) => Math.abs(q[0] - p[0]) > L * 0.7 && L > 5);
    if (kind === 'church') {
      const e = gableEnd >= 0 ? Math.sign(poly[gableEnd][0]) : 1;
      tower(h, -e * (h.a + 0.4), 0);
    }
    shell?.push(first, g.ni);
    if (signs && b.name && kind === 'hut' && !shed && (long >= 0 || gableEnd >= 0)) {
      const f = long >= 0 ? long : gableEnd;
      const p = poly[f];
      const q = poly[(f + 1) % poly.length];
      const L = Math.hypot(q[0] - p[0], q[1] - p[1]);
      const name = b.name;
      const r = signs.label(`b-${name}`, 300, 42, (c, W, H) => {
        c.fillStyle = '#2b1c12';
        c.fillRect(-2, -2, W + 4, H + 4);
        c.fillStyle = '#f0e2c4';
        fitText(c, name, W / 2, H / 2 + 1, W - 20, 27, 600);
      });
      const nx = (q[1] - p[1]) / L;
      const nw = -(q[0] - p[0]) / L;
      const mx = (p[0] + q[0]) / 2 + nx * 0.07;
      const mw = (p[1] + q[1]) / 2 + nw * 0.07;
      const W = Math.min(5, L * 0.6);
      const X = nx * box.ux - nw * box.uy;
      const Z = -(nx * box.uy + nw * box.ux);
      signs.board(r, wx(mx, mw), eave - 0.33, wz(mx, mw), W, W * 0.14, Math.atan2(X, Z));
    }
    if (!shell) {
      g.pop();
      return;
    }
    drifts(h);
    if (!shed) {
      if (kind !== 'church') {
        chimneys(h, big ? 2 : 1 + (seed() < 0.4 ? 1 : 0));
        purlins(h);
        const face = kind === 'hotel' && long >= 0 ? long : gableEnd >= 0 ? gableEnd : long;
        if (face >= 0 && (kind === 'hotel' || seed() < 0.8)) {
          const p = poly[face];
          const q = poly[(face + 1) % poly.length];
          const gy = Math.max(ground(p[0], p[1]), ground(q[0], q[1]), ground((p[0] + q[0]) / 2, (p[1] + q[1]) / 2));
          const depth = Math.min(1.35, Math.max(0.95, h.over + 0.1));
          const levels = kind === 'hotel' ? 6 : 2;
          for (let k = 1; k <= levels; k++) if (eave - k * STOREY > gy + 2.1) balcony(h, face, eave - k * STOREY + 0.02, depth, 60, kind === 'hotel' && roll > 0.5);
        }
        const d = side((_p, _q, L) => L > 3.5);
        if (d >= 0) door(h, (d + 1) % poly.length, (seed() - 0.5) * 1.5);
      }
      if (kind === 'hut' || (kind === 'hotel' && seed() < 0.2)) {
        const f = long >= 0 ? long : gableEnd;
        if (f >= 0)
          terrace(h, f, (x, w) => {
            const X = wx(x, w);
            const Z = wz(x, w);
            return terrain.pisteDistance(X, Z) < -2 && !zonesHit(this.zones, X, Z);
          });
      }
    }
    g.pop();
  }

  /** Builds and drops blocks as the camera moves. */
  update(v: View) {
    const R = NEAR * Math.min(1.5, Math.max(0.6, v.zoom));
    const moved = Math.abs(v.x - this.lastX) + Math.abs(v.z - this.lastZ);
    const jump = moved > AHEAD * 0.8;
    if (moved >= 14 || Math.abs(R - this.lastR) >= 12) {
      this.lastX = v.x;
      this.lastZ = v.z;
      this.lastR = R;
      for (const b of this.near) {
        const d = Math.hypot(b.x - v.x, b.z - v.z) - b.r;
        if (d > R + KEEP) this.drop(b);
        for (const m of b.meshes) m.visible = d < R;
      }
    } else if (!this.busy) return;
    let next: Block | null = this.work?.block ?? null;
    if (jump) this.work = next = null;
    this.busy = true;
    const t = performance.now();
    for (;;) {
      if (!next) {
        let least = R + AHEAD;
        for (const b of this.near) {
          if (b.meshes.length) continue;
          const d = Math.hypot(b.x - v.x, b.z - v.z) - b.r;
          if (d < least) {
            least = d;
            next = b;
          }
        }
        if (!next) {
          this.busy = false;
          return;
        }
        if (jump && least > AT_ONCE) return;
      }
      if (this.raise(next, jump ? Infinity : SHARE)) for (const m of next.meshes) m.visible = Math.hypot(next.x - v.x, next.z - v.z) - next.r < R;
      else return;
      next = null;
      if (!jump && performance.now() - t > SHARE) return;
    }
  }
  /** Blocks in reach are still to be built. */
  private busy = true;

  get count() {
    return this.items.length;
  }

  /** The graphics card has forgotten everything. */
  restore(): void {
    this.clear();
    finish(this.outline(null));
  }

  private clear(): void {
    for (const b of [...this.far, ...this.near]) this.drop(b);
    this.work = null;
    this.lastX = Infinity;
    this.busy = true;
  }

  dispose() {
    this.clear();
  }
}

const zonesHit = (zones: StationZone[], x: number, z: number) => zones.some((q) => inZone(q, x, z, 2));
