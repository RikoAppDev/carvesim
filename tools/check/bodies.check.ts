import { Mesh, Object3D, type BufferGeometry } from 'three';
import { expect, it, vi } from 'vitest';
import { setCourse } from '../../src/game/gates';
import { Obstacles } from '../../src/game/obstacles';
import { BODY } from '../../src/props/bodies';
import { Props } from '../../src/props';
import type { Pool } from '../../src/props/kit/pool';
import { buildTree, TREES } from '../../src/render/tree-mesh';
import { Forest } from '../../src/render/forest';
import { Terrain } from '../../src/world/terrain';
import { readResort, resortIds } from './resort';

/** Largest distance between a drawing and its collision body, m. */
const LIMIT = 0.1;
/** Heights over the snow in which a skier touches things, m. */
const FROM = 0.3;
const TO = 1.8;
const STEP = 0.05;
/** Values per instance of a tree. */
const TREE = 5;

/** The signs are painted on a canvas; nothing of it is looked at here. */
function canvas(): unknown {
  const paint: unknown = new Proxy({}, {
    get: (_t, k) => {
      if (k === 'measureText') return () => ({ width: 1 });
      if (k === 'createImageData' || k === 'getImageData') return (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) });
      return () => paint;
    },
    set: () => true,
  });
  return { width: 1, height: 1, getContext: () => paint };
}
vi.stubGlobal('document', { createElement: canvas, fonts: { check: () => true } });
vi.stubGlobal('fetch', () => new Promise(() => undefined));
vi.stubGlobal('ImageData', class {
  readonly data: Uint8ClampedArray;
  constructor(readonly width: number, readonly height: number) {
    this.data = new Uint8ClampedArray(width * height * 4);
  }
});

const cm = (d: number) => `${(d * 100).toFixed(1)} cm`;

type Point = [x: number, y: number, z: number];

/** Calls `f` for points on all triangles near the snow, close enough together to measure distances from. */
function onTriangles(g: BufferGeometry, height: (x: number, z: number) => number, f: (x: number, h: number, z: number) => void, m?: ArrayLike<number>, o = 0): void {
  const p = g.getAttribute('position');
  const idx = g.index!;
  const at = (i: number): Point => {
    const [x, y, z] = [p.getX(i), p.getY(i), p.getZ(i)];
    if (!m) return [x, y, z];
    return [0, 1, 2].map((k) => m[o + k] * x + m[o + 4 + k] * y + m[o + 8 + k] * z + m[o + 12 + k]) as Point;
  };
  for (let i = 0; i < idx.count; i += 3) {
    const [a, b, c] = [at(idx.getX(i)), at(idx.getX(i + 1)), at(idx.getX(i + 2))];
    const long = Math.max(Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]), Math.hypot(b[0] - c[0], b[1] - c[1], b[2] - c[2]), Math.hypot(c[0] - a[0], c[1] - a[1], c[2] - a[2]));
    const snow = height(a[0], a[2]);
    if (Math.min(a[1], b[1], c[1]) - snow > TO + 0.8 + long || Math.max(a[1], b[1], c[1]) - snow < FROM - 0.8 - long) continue;
    const n = Math.max(1, Math.ceil(long / STEP));
    for (let u = 0; u <= n; u++)
      for (let v = 0; u + v <= n; v++) {
        const x = a[0] + ((b[0] - a[0]) * u + (c[0] - a[0]) * v) / n;
        const z = a[2] + ((b[2] - a[2]) * u + (c[2] - a[2]) * v) / n;
        f(x, a[1] + ((b[1] - a[1]) * u + (c[1] - a[1]) * v) / n - height(x, z), z);
      }
  }
}

class Cells<T> {
  private readonly map = new Map<number, T[]>();
  constructor(private readonly size: number) {}
  private key(i: number, k: number) {
    return (i + 40000) * 100000 + k + 40000;
  }
  add(x: number, z: number, item: T, reach = 0) {
    for (let i = Math.floor((x - reach) / this.size); i <= Math.floor((x + reach) / this.size); i++)
      for (let k = Math.floor((z - reach) / this.size); k <= Math.floor((z + reach) / this.size); k++) {
        const c = this.map.get(this.key(i, k));
        if (c) c.push(item);
        else this.map.set(this.key(i, k), [item]);
      }
  }
  at(x: number, z: number): readonly T[] {
    return this.map.get(this.key(Math.floor(x / this.size), Math.floor(z / this.size))) ?? [];
  }
}

function apart(x: number, z: number, ax: number, az: number, bx: number, bz: number): number {
  const ex = bx - ax;
  const ez = bz - az;
  const l = ex * ex + ez * ez;
  const t = l > 0 ? Math.max(0, Math.min(1, ((x - ax) * ex + (z - az) * ez) / l)) : 0;
  return Math.hypot(x - ax - t * ex, z - az - t * ez);
}

/** Largest way from a drawn surface to its body and from the surface of a body to what is drawn. */
function compare(draw: (f: (x: number, h: number, z: number) => void) => void, bodies: ArrayLike<number>, height: (x: number, z: number) => number) {
  const list = new Cells<number>(4);
  /** Snow at the middle of each body, from which its heights count. */
  const foot = new Map<number, number>();
  for (let o = 0; o < bodies.length; o += BODY) {
    const [x, z] = [(bodies[o] + bodies[o + 2]) / 2, (bodies[o + 1] + bodies[o + 3]) / 2];
    foot.set(o, height(x, z));
    list.add(x, z, o, Math.hypot(bodies[o + 2] - bodies[o], bodies[o + 3] - bodies[o + 1]) / 2 + bodies[o + 4] + 0.6);
  }
  const rim = new Cells<Float64Array>(0.25);
  const all: Float64Array[] = [];
  for (let o = 0; o < bodies.length; o += BODY) {
    const [ax, az, bx, bz, r, low, high] = [0, 1, 2, 3, 4, 5, 6].map((k) => bodies[o + k]);
    const l = Math.hypot(bx - ax, bz - az);
    const [ux, uz] = l > 0 ? [(bx - ax) / l, (bz - az) / l] : [1, 0];
    const line: [number, number][] = [];
    for (let k = 0; k < 12; k++) {
      const a = (k / 12) * 2 * Math.PI;
      const side = Math.cos(a) >= 0;
      line.push([(side ? bx : ax) + (ux * Math.cos(a) - uz * Math.sin(a)) * r, (side ? bz : az) + (uz * Math.cos(a) + ux * Math.sin(a)) * r]);
    }
    for (let d = 0.1; d < l; d += 0.1) for (const s of [-1, 1]) line.push([ax + ux * d - uz * r * s, az + uz * d + ux * r * s]);
    for (let h = Math.max(low + 0.05, FROM); h <= Math.min(high - 0.05, TO); h += 0.3)
      for (const [x, z] of line) {
        // Inside of its neighbour the surface of a body is not one, nor in the notch between two round ends.
        const y = foot.get(o)! + h;
        if (list.at(x, z).some((q) => q !== o && y - foot.get(q)! > bodies[q + 5] && y - foot.get(q)! < bodies[q + 6] && apart(x, z, bodies[q], bodies[q + 1], bodies[q + 2], bodies[q + 3]) < bodies[q + 4] * 1.25 + 0.005)) continue;
        const p = new Float64Array([x, y, z, 0.25, o]);
        all.push(p);
        rim.add(x, z, p, 0.25);
      }
  }
  /** Worst drawn point and worst body surface per square of 4 m, as text and distance. */
  const bare = new Map<string, [number, string]>();
  const empty = new Map<string, [number, string]>();
  const note = (to: typeof bare, d: number, x: number, h: number, z: number, body = "") => {
    const key = `${Math.floor(x / 4)},${Math.floor(z / 4)}`;
    if (d > LIMIT && d > (to.get(key)?.[0] ?? 0)) to.set(key, [d, `${cm(d)} at ${x.toFixed(1)}, ${h.toFixed(2)}, ${z.toFixed(1)}${body}`]);
  };
  let far = 0;
  draw((x, h, z) => {
    if (h < FROM - 0.8 || h > TO + 0.8) return;
    const y = height(x, z) + h;
    for (const p of rim.at(x, z)) p[3] = Math.min(p[3], Math.hypot(p[0] - x, (p[1] - y) * 0.5, p[2] - z));
    if (h < FROM || h > TO) return;
    let d = 9;
    for (const o of list.at(x, z))
      // What stands in the snow reaches down to it on the lower side of a steep slope too.
      if ((bodies[o + 5] === 0 || y - foot.get(o)! > bodies[o + 5] - LIMIT) && y - foot.get(o)! < bodies[o + 6] + LIMIT) d = Math.min(d, apart(x, z, bodies[o], bodies[o + 1], bodies[o + 2], bodies[o + 3]) - bodies[o + 4]);
    far = Math.max(far, d);
    note(bare, d, x, h, z);
  });
  let hollow = 0;
  for (const [x, y, z, d, o] of all) {
    hollow = Math.max(hollow, d);
    note(empty, d, x, y - height(x, z), z, ` (${[4, 5, 6].map((k) => bodies[o + k].toFixed(2)).join(" ")})`);
  }
  const worst = (m: typeof bare) => [...m.values()].sort((a, b) => b[0] - a[0]).slice(0, 6).map((q) => q[1]);
  return { bare: far, empty: hollow, text: `drawn outside a body ${cm(far)}, body without drawing ${cm(hollow)}`, worst: { bare: bare.size, at: worst(bare), empty: empty.size, there: worst(empty) } };
}

it.each(resortIds())('everything drawn in %s has its body', async (id) => {
  const r = await readResort(id);
  const t = new Terrain(r);
  const height = (x: number, z: number) => t.height(x, z);
  const root = new Object3D();
  const props = new Props(root, r, t, t, { quality: 'high' });
  const inner = props as unknown as { statics: Mesh[]; pools: Pool[]; course: { solid: Mesh; netMesh: Mesh; crowd: Pool[]; bodies: { list: number[] } } };
  const obstacles = new Obstacles(r, height, [], props.markers, props.bodies.list);
  const instances = (p: Pool, f: (x: number, h: number, z: number) => void) => {
    for (let o = 0; o < p.matrices.length; o += 16) onTriangles(p.lods.meshes[0].geometry, height, f, p.matrices, o);
  };

  {
    const [, lances, guns] = inner.pools;
    const c = compare((f) => {
      onTriangles(inner.statics[0].geometry, height, f);
      instances(lances, f);
      instances(guns, f);
    }, props.bodies.list, height);
    console.log(`${id}: ${props.bodies.list.length / BODY} bodies of ${props.stats.signs} signs, ${lances.count} lances, ${guns.count} guns; ${c.text}`, c.worst);
    expect.soft(c.bare, 'drawn furniture outside of its body').toBeLessThanOrEqual(LIMIT);
    expect.soft(c.empty, 'body without furniture').toBeLessThanOrEqual(LIMIT);
  }

  {
    const [pool] = inner.pools;
    let worst = 0;
    for (let i = 0; i < props.markers.count; i++) {
      const e = pool.matrices;
      const [x, z] = [props.markers.at[i * 3], props.markers.at[i * 3 + 2]];
      let d = 9;
      for (let o = 0; o < e.length; o += 16) if (Math.abs(e[o + 12] - x) < 0.3) d = Math.min(d, Math.hypot(e[o + 12] + e[o + 4] * 0.95 - x, e[o + 14] + e[o + 6] * 0.95 - z));
      worst = Math.max(worst, d);
      const m = obstacles.marker(x - 0.5, z, x + 0.5, z, 0.05);
      expect.soft(m && Math.hypot(props.markers.at[m.index * 3] - x, props.markers.at[m.index * 3 + 2] - z)).toBeLessThan(0.05);
    }
    console.log(`${id}: ${props.markers.count} markers of ${pool.count} drawn, ${cm(worst)} beside their axis at hip height`);
    expect.soft(props.markers.count).toBe(pool.count);
    expect.soft(worst, 'markers').toBeLessThanOrEqual(LIMIT);
  }

  {
    const forest = Object.assign(Object.create(Forest.prototype) as Forest, { makeChunks: () => undefined });
    forest.setTrees(r.rasters.trees, t, r.meta.baseAltitude, -8000, -8000, 16000);
    const drawn = (forest as unknown as { trees: Float32Array }).trees;
    // Radius of the trunk of each shape over the height, as shares of its size.
    const stems = TREES.map((s) => {
      const g = buildTree(s, 0);
      const p = g.getAttribute('position');
      const kind = g.getAttribute('aKind');
      const out: [number, number][] = [];
      for (let i = 0; i < p.count; i++) if (kind.getY(i) < 0.1 && Math.hypot(p.getX(i), p.getZ(i)) < s.size * 0.02) out.push([p.getY(i) / s.size, Math.hypot(p.getX(i), p.getZ(i)) / s.size]);
      return out.sort((a, b) => a[0] - b[0]);
    });
    const stem = (v: number, y: number) => {
      const l = stems[v];
      let [low, high] = [l[0], l[l.length - 1]];
      for (const q of l) {
        if (q[0] <= y && q[0] >= low[0]) low = q[0] > low[0] || q[1] > low[1] ? q : low;
        if (q[0] >= y && q[0] <= high[0]) high = q[0] < high[0] || q[1] > high[1] ? q : high;
      }
      return high[0] > low[0] ? low[1] + ((high[1] - low[1]) * (y - low[0])) / (high[0] - low[0]) : low[1];
    };
    const list = obstacles.trees;
    const at = new Cells<number>(4);
    for (let o = 0; o < list.length; o += TREE) at.add(list[o], list[o + 1], o);
    let place = 0;
    let trunk = 0;
    let missing = 0;
    for (let o = 0; o < drawn.length; o += TREE) {
      const [x, z, h, code] = [drawn[o], drawn[o + 2], drawn[o + 3], drawn[o + 4]];
      let q = -1;
      let d = 9;
      for (const e of at.at(x, z)) {
        const c = Math.hypot(list[e] - x, list[e + 1] - z);
        if (c < d) [d, q] = [c, e];
      }
      if (q < 0) {
        missing++;
        continue;
      }
      const v = Math.floor(code / 64) % 8;
      const width = 0.82 + (0.36 * (Math.floor(code / 32768) % 64)) / 63;
      place = Math.max(place, d);
      trunk = Math.max(trunk, Math.abs(stem(v, 0.95 / h) * h * width - list[q + 2]));
      if (Math.abs(list[q + 4] - h) > 1e-3) missing++;
    }
    console.log(`${id}: ${drawn.length / TREE} trees drawn, ${list.length / TREE} in the list, ${missing} without a body, axis ${cm(place)}, radius of the trunk ${cm(trunk)}`);
    expect.soft(missing).toBe(0);
    expect.soft(drawn.length).toBe(list.length);
    expect.soft(place + trunk, 'trunks').toBeLessThanOrEqual(LIMIT);
  }

  for (const course of r.meta.courses) {
    const name = course.id;
    const setup = setCourse(course, t);
    props.showCourse(setup);
    const c = inner.course;
    const solid = compare((f) => onTriangles(c.solid.geometry, height, f), c.bodies.list.filter((_, i, l) => l[i - (i % BODY) + 7] !== 2), height);
    const p = c.netMesh.geometry.getAttribute('position');
    let off = 0;
    let worst = '';
    for (const run of props.nets)
      run.sheets.forEach((s, row) => {
        for (let i = 0; i < run.n; i++)
          for (let k = 0; k < 6; k++) {
            const o = s.first + i * 6 + k;
            const h = p.getY(o) - s.y[i];
            if (h < FROM || h > TO) continue;
            const d = (p.getX(o) - run.x[i]) * run.nx[i] + (p.getZ(o) - run.z[i]) * run.nz[i] - run.row(row, i);
            if (Math.abs(d) > Math.abs(off)) {
              off = d;
              worst = `${run.kind} row ${row}, ${h.toFixed(2)} m up`;
            }
          }
      });
    // Nothing that catches racers stands in their way.
    const drive = setup.raceLine;
    let free = Infinity;
    for (const run of props.nets) {
      if (run.kind === 'fence') continue;
      for (let i = 0; i < run.n; i++)
        for (let o = 2; o < drive.length; o += 2) {
          const ex = drive[o] - drive[o - 2];
          const ez = drive[o + 1] - drive[o - 1];
          const u = Math.max(0, Math.min(1, ((run.x[i] - drive[o - 2]) * ex + (run.z[i] - drive[o - 1]) * ez) / (ex * ex + ez * ez || 1)));
          free = Math.min(free, Math.hypot(run.x[i] - drive[o - 2] - u * ex, run.z[i] - drive[o - 1] - u * ez));
        }
    }
    let people = 0;
    let far = 0;
    for (const pool of c.crowd)
      for (let o = 0; o < pool.matrices.length; o += 16) {
        let d = 9;
        for (let b = 0; b < c.bodies.list.length; b += BODY) if (c.bodies.list[b + 7] === 2) d = Math.min(d, Math.hypot(c.bodies.list[b] - pool.matrices[o + 12], c.bodies.list[b + 1] - pool.matrices[o + 14]));
        far = Math.max(far, d);
        people++;
      }
    console.log(`${id} ${name}: ${props.nets.length} nets, mesh ${cm(off)} from its body (${worst}); structures: ${solid.text}; ${people} spectators ${cm(far)}; nets ${free.toFixed(1)} m beside the racing line`, solid.worst);
    expect.soft(free, `free width beside the line of ${name}`).toBeGreaterThan(6.5);
    expect.soft(Math.abs(off), `nets of ${name}`).toBeLessThanOrEqual(LIMIT);
    expect.soft(solid.bare, `structures of ${name} outside of their bodies`).toBeLessThanOrEqual(LIMIT);
    expect.soft(solid.empty, `bodies of ${name} without a structure`).toBeLessThanOrEqual(LIMIT);
    expect.soft(far, 'spectators').toBeLessThanOrEqual(LIMIT);
  }
}, 400000);
