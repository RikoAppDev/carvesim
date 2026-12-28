/*
 * Fit of the clothes: sizes of boot and trouser leg, how far the leg covers the boot, and how deep garments go through each other
 * or through the boot in every movement. node tools/physics/run.mjs ../character/garment [size] [scene ...] [every=0.1] [falls=5] [race=1] [file=<skier.bin>]
 * The whole list takes several minutes; `carve` leans 45 degrees, `deep` 60.
 */
import { readFileSync } from 'node:fs';
import { SOLE_H } from '../../src/character/dims';
import { drape } from '../../src/character/drape';
import { Bind, MATRIX_BONES, skinRows } from '../../src/character/skinning';
import { B, PoseSolver } from '../../src/character/solver';
import { parseArgs } from '../physics/world';
import type { GaitOpts } from './gait';
import { SCENES } from './scenes';

const { words, num, kv } = parseArgs(process.argv.slice(2));
const root = (globalThis as unknown as { PROJECT_ROOT: string }).PROJECT_ROOT;

interface Mesh { n: number; pos: Float32Array; bones: Uint8Array; weights: Uint8Array; zone: Uint8Array; drape: Uint8Array; index: Uint16Array; ranges: Record<string, [number, number]> }
function read(file: string): Record<string, Mesh> {
  const raw = readFileSync(file), buf = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer;
  const l = new DataView(buf).getUint32(0, true), head = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, l))) as { meshes: Record<string, any> };
  const out: Record<string, Mesh> = {};
  for (const [name, m] of Object.entries(head.meshes)) {
    const o = 4 + l, q = new Int16Array(buf, o + m.position, m.verts * 3), pos = new Float32Array(m.verts * 3);
    for (let i = 0; i < q.length; i++) pos[i] = q[i] * m.scale + m.origin[i % 3];
    out[name] = { n: m.verts, pos, bones: new Uint8Array(buf, o + m.bones, m.verts * 4), weights: new Uint8Array(buf, o + m.weights, m.verts * 4),
      zone: new Uint8Array(buf, o + m.zone, m.verts), drape: m.drape ? new Uint8Array(buf, o + m.drape[0], m.drape[1] * 2) : new Uint8Array(0), index: new Uint16Array(buf, o + m.index, m.tris * 3), ranges: m.ranges };
  }
  return out;
}
const meshes = read(kv.file ?? `${root}/public/models/skier.bin`);

const spot = new Float64Array(3);
/** A part of the figure: its triangles and the corners they use; vertices are moved by `pose`. */
class Part {
  readonly tri: number[] = [];
  readonly vert: number[];
  readonly p: Float64Array;
  /** Centre and radius of every triangle, for a quick refusal. */
  readonly ball: Float64Array;
  constructor(readonly mesh: Mesh, names: string[], keep: (v: number) => boolean = () => true) {
    for (const n of names) {
      const r = mesh.ranges[n];
      if (!r) continue;
      for (let i = r[0]; i < r[0] + r[1]; i += 3) {
        const t = [mesh.index[i], mesh.index[i + 1], mesh.index[i + 2]];
        if (t.every(keep)) this.tri.push(...t);
      }
    }
    this.vert = [...new Set(this.tri)];
    this.p = new Float64Array(mesh.n * 3);
    this.ball = new Float64Array((this.tri.length / 3) * 4);
    for (const v of this.vert) for (let k = 0; k < 3; k++) this.p[v * 3 + k] = mesh.pos[v * 3 + k];
    this.balls();
  }
  pose(rows: Float32Array): void {
    const { pos, bones, weights, drape: d } = this.mesh;
    for (const v of this.vert) {
      const x = pos[v * 3], y = pos[v * 3 + 1], z = pos[v * 3 + 2];
      let a = 0, b = 0, c = 0;
      for (let k = 0; k < 4; k++) {
        const w = weights[v * 4 + k] / 255, o = bones[v * 4 + k] * 12;
        if (!w) continue;
        a += w * (rows[o] * x + rows[o + 1] * y + rows[o + 2] * z + rows[o + 3]);
        b += w * (rows[o + 4] * x + rows[o + 5] * y + rows[o + 6] * z + rows[o + 7]);
        c += w * (rows[o + 8] * x + rows[o + 9] * y + rows[o + 10] * z + rows[o + 11]);
      }
      spot[0] = a; spot[1] = b; spot[2] = c;
      if (v * 2 < d.length && d[v * 2]) drape(rows, d[v * 2], d[v * 2 + 1], pos, v * 3, spot);
      this.p.set(spot, v * 3);
    }
    this.balls();
  }
  private balls(): void {
    const { tri, p, ball } = this;
    for (let i = 0, j = 0; i < tri.length; i += 3, j += 4) {
      let r = 0;
      for (let k = 0; k < 3; k++) ball[j + k] = (p[tri[i] * 3 + k] + p[tri[i + 1] * 3 + k] + p[tri[i + 2] * 3 + k]) / 3;
      for (let c = 0; c < 3; c++) r = Math.max(r, Math.hypot(p[tri[i + c] * 3] - ball[j], p[tri[i + c] * 3 + 1] - ball[j + 1], p[tri[i + c] * 3 + 2] - ball[j + 2]));
      ball[j + 3] = r;
    }
  }
}

const near = { d: 9, side: 0, edge: false, x: 0, y: 0, z: 0 };
/** Nearest point of a surface; `side` is the height over the triangle, `edge` tells that the point lies on an open border. */
function nearest(s: Part, x: number, y: number, z: number, most: number, rim?: Set<number>): typeof near {
  const { tri, p, ball } = s;
  let best = most;
  near.d = most; near.side = 0; near.edge = false;
  for (let i = 0, j = 0; i < tri.length; i += 3, j += 4) {
    const bx = x - ball[j], by = y - ball[j + 1], bz = z - ball[j + 2], lim = best + ball[j + 3];
    if (bx * bx + by * by + bz * bz > lim * lim) continue;
    const a = tri[i] * 3, b = tri[i + 1] * 3, c = tri[i + 2] * 3;
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2], vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
    const wx = x - p[a], wy = y - p[a + 1], wz = z - p[a + 2];
    const uu = ux * ux + uy * uy + uz * uz, uv = ux * vx + uy * vy + uz * vz, vv = vx * vx + vy * vy + vz * vz;
    const wu = wx * ux + wy * uy + wz * uz, wv = wx * vx + wy * vy + wz * vz, det = uu * vv - uv * uv;
    if (det < 1e-16) continue;
    let q = (vv * wu - uv * wv) / det, r = (uu * wv - uv * wu) / det;
    if (q < 0 || r < 0 || q + r > 1) {
      /* nearest of the three edges */
      const t1 = Math.min(1, Math.max(0, wu / uu)), t2 = Math.min(1, Math.max(0, wv / vv));
      const ex = vx - ux, ey = vy - uy, ez = vz - uz, t3 = Math.min(1, Math.max(0, ((wx - ux) * ex + (wy - uy) * ey + (wz - uz) * ez) / (ex * ex + ey * ey + ez * ez || 1)));
      let m = 1e9;
      for (const [q0, r0] of [[t1, 0], [0, t2], [1 - t3, t3]]) {
        const d = (wx - ux * q0 - vx * r0) ** 2 + (wy - uy * q0 - vy * r0) ** 2 + (wz - uz * q0 - vz * r0) ** 2;
        if (d < m) { m = d; q = q0; r = r0; }
      }
    }
    const dx = wx - ux * q - vx * r, dy = wy - uy * q - vy * r, dz = wz - uz * q - vz * r, d = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (d >= best) continue;
    best = near.d = d;
    near.x = x - dx; near.y = y - dy; near.z = z - dz;
    near.side = dx * (uy * vz - uz * vy) + dy * (uz * vx - ux * vz) + dz * (ux * vy - uy * vx);
    near.edge = false;
    if (rim) {
      const w = [1 - q - r, q, r], on = [tri[i], tri[i + 1], tri[i + 2]].filter((_, k) => w[k] > 0.02);
      near.edge = on.length < 3 && on.every((v) => rim.has(v));
    }
  }
  return near;
}
/* Pictures of the hips from all sides: patches of trousers with jacket all around them are holes torn by the thighs. */
const PX = 0.004, N = 240, DIRS: [number, number][] = [];
for (let i = 0; i < 8; i++) DIRS.push([(i * Math.PI) / 4, 0.12]);
for (let i = 0; i < 6; i++) DIRS.push([(i * Math.PI) / 3 + 0.3, i % 2 ? 0.7 : -0.5]);
const depths = [new Float32Array(N * N), new Float32Array(N * N), new Float32Array(N * N)], mark = new Uint8Array(N * N), queue = new Int32Array(N * N);
/** Nearest surface of a part for every pixel; `out` = only triangles that turn their outer side to the eye. */
function raster(s: Part, z: Float32Array, c: ArrayLike<number>, az: number, el: number, out: boolean): void {
  z.fill(9);
  const { tri, p } = s, ca = Math.cos(az), sa = Math.sin(az), ce = Math.cos(el), se = Math.sin(el);
  const q = new Float64Array(9);
  for (let i = 0; i < tri.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      const v = tri[i + k] * 3, x = p[v] - c[0], y = p[v + 1] - c[1], h = p[v + 2] - c[2], f = -x * sa - h * ca;
      q[k * 3] = (x * ca - h * sa) / PX + N / 2;
      q[k * 3 + 1] = (y * ce + f * se) / PX + N / 2;
      q[k * 3 + 2] = f * ce - y * se;
    }
    const det = (q[3] - q[0]) * (q[7] - q[1]) - (q[6] - q[0]) * (q[4] - q[1]);
    if (Math.abs(det) < 1e-9 || (out && det < 0)) continue;
    const x0 = Math.max(0, Math.ceil(Math.min(q[0], q[3], q[6]))), x1 = Math.min(N - 1, Math.max(q[0], q[3], q[6]));
    const y0 = Math.max(0, Math.ceil(Math.min(q[1], q[4], q[7]))), y1 = Math.min(N - 1, Math.max(q[1], q[4], q[7]));
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const u = ((x - q[0]) * (q[7] - q[1]) - (q[6] - q[0]) * (y - q[1])) / det, v = ((q[3] - q[0]) * (y - q[1]) - (x - q[0]) * (q[4] - q[1])) / det;
      if (u < 0 || v < 0 || u + v > 1) continue;
      const d = q[2] + u * (q[5] - q[2]) + v * (q[8] - q[2]);
      if (d < z[y * N + x]) z[y * N + x] = d;
    }
  }
}
const torn = { mm: 0, cm2: 0, dir: 0, at: 0 };
/** Largest patch of `inner` that shows inside the outline of the part `edge` of `outer`, and how far it stands out; more than 6 cm is a look past the hem. */
function holes(inner: Part, outer: Part, edge: Part, c: ArrayLike<number>): typeof torn {
  torn.mm = torn.cm2 = torn.dir = torn.at = 0;
  const [zi, zo, ze] = depths;
  DIRS.forEach(([az, el], n) => {
    raster(inner, zi, c, az, el, true);
    raster(outer, zo, c, az, el, false);
    raster(edge, ze, c, az, el, false);
    for (let i = 0; i < N * N; i++) mark[i] = zi[i] < zo[i] ? 1 : 0;
    for (let i = 0; i < N * N; i++) {
      if (mark[i] !== 1) continue;
      let a = 0, b = 1, deep = 0, peak = i, rim = 0, own = 0;
      queue[0] = i; mark[i] = 2;
      while (a < b) {
        const k = queue[a++], x = k % N, y = (k / N) | 0;
        if (zo[k] < 8 && zo[k] - zi[k] > deep) { deep = zo[k] - zi[k]; peak = k; }
        for (const [e, f] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const g = x + e, h = y + f;
          if (g < 0 || h < 0 || g >= N || h >= N) { rim++; continue; }
          const j = h * N + g;
          if (mark[j] === 1) { mark[j] = 2; queue[b++] = j; } else if (mark[j] === 0) { rim++; if (zo[j] < 8 && ze[j] < zo[j] + 1e-4) own++; }
        }
      }
      const cm2 = b * PX * PX * 1e4;
      if (own < rim * 0.97 || cm2 < 0.8 || cm2 <= torn.cm2 || deep > 0.06 || deep === 0) continue;
      torn.cm2 = cm2; torn.mm = deep * 1000; torn.dir = n;
      let m = 9;
      for (const v of inner.vert) {
        const [x, y, z] = [0, 1, 2].map((k) => inner.p[v * 3 + k] - c[k]), f = -x * Math.sin(az) - z * Math.cos(az);
        const e = Math.hypot((x * Math.cos(az) - z * Math.sin(az)) - ((peak % N) - N / 2) * PX, y * Math.cos(el) + f * Math.sin(el) - (((peak / N) | 0) - N / 2) * PX, f * Math.cos(el) - y * Math.sin(el) - zi[peak]);
        if (e < m) { m = e; torn.at = v; }
      }
    }
  });
  return torn;
}
/** Winding number: 1 inside a closed surface. */
function winding(s: Part, x: number, y: number, z: number): number {
  const { tri, p } = s;
  let sum = 0;
  for (let i = 0; i < tri.length; i += 3) {
    const a = tri[i] * 3, b = tri[i + 1] * 3, c = tri[i + 2] * 3;
    const ax = p[a] - x, ay = p[a + 1] - y, az = p[a + 2] - z, bx = p[b] - x, by = p[b + 1] - y, bz = p[b + 2] - z, cx = p[c] - x, cy = p[c + 1] - y, cz = p[c + 2] - z;
    const la = Math.sqrt(ax * ax + ay * ay + az * az), lb = Math.sqrt(bx * bx + by * by + bz * bz), lc = Math.sqrt(cx * cx + cy * cy + cz * cz);
    const det = ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
    sum += Math.atan2(det, la * lb * lc + (ax * bx + ay * by + az * bz) * lc + (bx * cx + by * cy + bz * cz) * la + (cx * ax + cy * ay + cz * az) * lb);
  }
  return sum / (2 * Math.PI);
}

const cloth = meshes.cloth, gear = meshes.gear, LINING = (v: number) => cloth.zone[v] !== 255;
const solver = new PoseSolver(3), bind = new Bind();
const foot0 = [0, 1].map((i) => bind.solver.legs[i].foot);
const legOf = (i: number) => (v: number) => (cloth.pos[v * 3] > 0 ? 1 : 0) === i;
const race = num('race', 0) === 1, leg = race ? 'suit' : 'trousers', side = 'lr';
const legs = [0, 1].map((i) => new Part(cloth, [leg], (v) => !LINING(v) && legOf(i)(v) && cloth.pos[v * 3 + 1] - foot0[i][1] < 0.34));
const boots = [0, 1].map((i) => new Part(gear, race ? [`boot_${side[i]}`, `boot_${side[i]}_top`] : [`boot_${side[i]}`]));
const plates = [0, 1].map((i) => new Part(gear, [`binding_${side[i]}`]));
const pants = new Part(cloth, ['trousers']);
const sleeve = (v: number) => {
  let w = 0;
  for (let k = 0; k < 4; k++) if (cloth.bones[v * 4 + k] >= B.armRoot && cloth.bones[v * 4 + k] < B.hip) w += cloth.weights[v * 4 + k];
  return w > 60;
};
const coat = new Part(cloth, ['jacket']), trunk = new Part(cloth, ['jacket'], (v) => !sleeve(v));
/** Corners on open borders. */
function border(s: Part): Set<number> {
  const key = (v: number) => [0, 1, 2].map((k) => Math.round(s.mesh.pos[v * 3 + k] * 1e5)).join();
  const count = new Map<string, number>(), ends = new Map<string, number[]>();
  for (let i = 0; i < s.tri.length; i += 3) for (let c = 0; c < 3; c++) {
    const a = s.tri[i + c], b = s.tri[i + ((c + 1) % 3)], k = [key(a), key(b)].sort().join('|');
    count.set(k, (count.get(k) ?? 0) + 1);
    ends.set(k, [a, b]);
  }
  const open = new Set<string>();
  for (const [k, n] of count) if (n === 1) for (const v of ends.get(k)!) open.add(key(v));
  return new Set(s.vert.filter((v) => open.has(key(v))));
}
const hemRim = legs.map((p, i) => [...border(p)].filter((v) => cloth.pos[v * 3 + 1] - foot0[i][1] < 0.2));

const mm = (v: number) => (v * 1000).toFixed(1).padStart(6), cm = (v: number, w = 6) => (v * 100).toFixed(1).padStart(w);

/** Convex outline of a level cut through a part, in the frame of the boot. */
function cut(parts: Part[], i: number, h: number): { wide: number; deep: number; flat: number } {
  const pts: [number, number][] = [], f = foot0[i], y = f[1] + h;
  for (const s of parts) for (let t = 0; t < s.tri.length; t += 3) for (let c = 0; c < 3; c++) {
    const a = s.tri[t + c] * 3, b = s.tri[t + ((c + 1) % 3)] * 3, u = (y - s.p[a + 1]) / (s.p[b + 1] - s.p[a + 1]);
    if (u >= 0 && u <= 1) pts.push([s.p[a] + (s.p[b] - s.p[a]) * u - f[0], s.p[a + 2] + (s.p[b + 2] - s.p[a + 2]) * u - f[2]]);
  }
  if (pts.length < 3) return { wide: 0, deep: 0, flat: 0 };
  pts.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const half = (q: [number, number][]) => {
    const o: [number, number][] = [];
    for (const p of q) {
      while (o.length > 1 && (o[o.length - 1][0] - o[o.length - 2][0]) * (p[1] - o[o.length - 2][1]) - (o[o.length - 1][1] - o[o.length - 2][1]) * (p[0] - o[o.length - 2][0]) <= 0) o.pop();
      o.push(p);
    }
    return o;
  };
  const hull = [...half(pts), ...half([...pts].reverse())];
  let l = 0;
  for (let k = 1; k < hull.length; k++) l += Math.hypot(hull[k][0] - hull[k - 1][0], hull[k][1] - hull[k - 1][1]);
  const xs = pts.map((p) => p[0]), zs = pts.map((p) => p[1]);
  return { wide: Math.max(...xs) - Math.min(...xs), deep: Math.max(...zs) - Math.min(...zs), flat: l / 2 };
}
const span = (s: Part, k: number, zone?: number[]) => {
  const v = s.vert.filter((q) => !zone || zone.includes(s.mesh.zone[q])).map((q) => s.p[q * 3 + k]);
  return Math.max(...v) - Math.min(...v);
};
if (!words.length || words.includes('size')) {
  console.log('sizes in the modelled stance, cm');
  console.log(`boot: shell ${cm(span(boots[1], 2, [20]))} long, ${cm(span(boots[1], 0, [20]))} wide | sole ${cm(span(boots[1], 2, [22]))} long, ${cm(span(boots[1], 0, [22]))} wide | binding ${cm(span(plates[1], 0))} wide`);
  const whole = new Part(gear, ['boot_r', 'boot_r_top']);
  console.log('height over the sole |  boot wide  deep | leg wide  deep  laid flat');
  for (const h of [0.03, 0.05, 0.08, 0.1, 0.12, 0.15, 0.2, 0.25, 0.3]) {
    const b = cut([whole], 1, h), l = cut([legs[1]], 1, h);
    console.log(`${cm(h, 20)} | ${cm(b.wide, 10)}${cm(b.deep)} | ${cm(l.wide, 8)}${cm(l.deep)}${cm(l.flat, 11)}`);
  }
  const low = hemRim[1].map((v) => cloth.pos[v * 3 + 1] - foot0[1][1]);
  console.log(`hem of the leg ${cm(Math.min(...low))} to ${cm(Math.max(...low))} over the sole`);
}

interface Row { boot: number; bootAt: string; plate: number; jacket: number; inside: number; jacketAt: string; high: number; low: number; bare: number; shank: [number, number]; side: [number, number]; lift: number; t: number; tj: number }
const rows = new Float32Array((MATRIX_BONES + 1) * 12);
const at = (v: number, o: ArrayLike<number>) => `${[0, 1, 2].map((k) => ((cloth.pos[v * 3 + k] - o[k]) * 100).toFixed(0)).join(' ')}`;

function check(r: Row, t: number, free: boolean): void {
  skinRows(solver, bind, rows, 0);
  for (const p of [...legs, ...boots, ...plates, ...(free ? [coat, trunk, pants] : [])]) p.pose(rows);
  for (let i = 0; i < 2; i++) {
    const g = legs[i];
    for (const [k, s] of [boots[i], plates[i]].entries()) {
      for (const v of g.vert) {
        const x = g.p[v * 3], y = g.p[v * 3 + 1], z = g.p[v * 3 + 2], n = nearest(s, x, y, z, 0.05);
        if (n.side >= 0 || n.d < Math.max(0.002, k ? r.plate : r.boot)) continue;
        const d = n.d;
        if (winding(s, x, y, z) < 0.5) continue;
        if (k) r.plate = d;
        else { r.boot = d; r.bootAt = at(v, foot0[i]); r.t = t; }
      }
    }
    /* how far the leg reaches down in the frame of the boot, and how far its hem stays below the end of the drawn shell */
    const m = solver.legs[i].footB, f = solver.legs[i].foot;
    for (const v of hemRim[i]) {
      const h = (g.p[v * 3] - f[0]) * m[3] + (g.p[v * 3 + 1] - f[1]) * m[4] + (g.p[v * 3 + 2] - f[2]) * m[5];
      r.high = Math.max(r.high, h);
      r.low = Math.min(r.low, h);
    }
    r.shank[0] = Math.min(r.shank[0], solver.metrics.shank[i]); r.shank[1] = Math.max(r.shank[1], solver.metrics.shank[i]);
    r.side[0] = Math.min(r.side[0], solver.metrics.shankSide[i]); r.side[1] = Math.max(r.side[1], solver.metrics.shankSide[i]);
  }
  if (!free) return;
  const h = holes(pants, coat, trunk, solver.pelvis);
  if (h.cm2 > r.jacket) { r.jacket = h.cm2; r.inside = h.mm; r.jacketAt = at(h.at, [0, 0, 0]); r.tj = t; }
}

const every = num('every', 0.1);
type Job = [string, string, GaitOpts & { why?: string }, number, number];
const jobs: Job[] = [
  ['stand', 'stand', {}, 1, 1.1], ['run', 'glide', { slope: 12, speed: 9 }, 1, 3], ['tuck', 'tuck', { slope: 14, speed: 16 }, 0.2, 3.6], ['carve', 'turns', { slope: 20, speed: 20, half: 1.7 }, 0.3, 6], ['deep', 'turns', { slope: 20, speed: 16, half: 2.4, ski: 'giant' }, 0.3, 6],
  ['short', 'turns', { slope: 14, speed: 12 }, 0.3, 4], ['wedge', 'wedge', { slope: 8, speed: 4 }, 0.2, 3], ['side', 'climb', { slope: 20, heading: 90 }, 0.6, 5], ['herring', 'climb', { slope: 14, heading: 0 }, 0.6, 5],
  ['pole', 'push', {}, 0.4, 5], ['jump', 'jump', { slope: 12, speed: 10 }, 0.4, 3], ['chair', 'chair', {}, 1.2, 10], ['walk', 'walk', { side: 0 }, 0.5, 2.6], ['steep', 'walk', { side: 0, slope: 30, speed: 0.4 }, 0.5, 3.5],
  ['down', 'walk', { side: 0, slope: 30, heading: 180, speed: 0.4 }, 0.5, 3.5], ['change', 'change', {}, 0.8, 8],
];
const WHY = ['grip', 'edge', 'balance', 'landing', 'tree'];
for (let i = 0; i < num('falls', 5); i++) jobs.push([`fall ${WHY[i % 5]}`, 'fall', { why: WHY[i % 5], side: i % 2 ? -1 : 1, slope: 8 + 6 * (i % 4), speed: 7 + 3 * i }, 0.8, 11]);
const wanted = words.filter((w) => w !== 'size');
console.log('scene          | leg in boot mm (corner from sole, cm)  s | in binding | trousers through the jacket cm2, mm (corner, cm)  s | hem over the sole cm low high | shank forward deg | sideways');
let worstBoot = 0, worstJacket = 0, top = 0;
for (const [name, scene, o, from, to] of jobs) {
  if (wanted.length ? !wanted.some((w) => name.startsWith(w)) : words.length) continue;
  const s = SCENES[scene](o), r: Row = { boot: 0, bootAt: '', plate: 0, jacket: 0, inside: 0, jacketAt: '', high: -9, low: 9, bare: 0, shank: [999, -999], side: [999, -999], lift: 0, t: 0, tj: 0 };
  solver.reset();
  solver.setSeat(null);
  solver.ground = s.ground;
  let next = from;
  for (let t = 0; t < to; t += 1 / 60) {
    s.step(1 / 60);
    if (s.state.lift) solver.follow(s.state.lift);
    solver.update(s.state, 1 / 60);
    if (t < next) continue;
    next += every;
    check(r, t, !race);
  }
  worstBoot = Math.max(worstBoot, r.boot); worstJacket = Math.max(worstJacket, r.jacket); top = Math.max(top, r.high);
  const d = (v: number) => v.toFixed(0).padStart(4);
  console.log(`${name.padEnd(14)} | ${mm(r.boot)} (${r.bootAt})`.padEnd(46), `${r.t.toFixed(1).padStart(4)} | ${mm(r.plate)} | ${r.jacket.toFixed(1).padStart(6)} ${mm(r.inside / 1000)} (${r.jacketAt})`.padEnd(48), `${r.tj.toFixed(1).padStart(4)} | ${cm(r.low)}${cm(r.high)} | ${d(r.shank[0])}${d(r.shank[1])} | ${d(r.side[0])}${d(r.side[1])}`);
}
console.log(`worst: leg in boot ${mm(worstBoot)} mm, trousers through the jacket ${worstJacket.toFixed(1)} cm2, hem at most ${cm(top)} cm over the sole; ${SOLE_H * 100} cm of ski and binding below it`);
