/*
 * Everything that is drawn or that one can touch keeps out of the clearance envelope of all lifts.
 * Run: pnpm check:clearance   One resort: RESORT=jasna pnpm check:clearance   Rows of all contacts: OUT=<file> pnpm check:clearance
 */
import { appendFileSync } from 'node:fs';
import { Mesh, type BufferGeometry } from 'three';
import { describe, expect, it } from 'vitest';
import { setCourse } from '../../src/game/gates';
import { widthAt, type Section } from '../../src/lifts/envelope';
import { inZone } from '../../src/lifts/layout';
import { newPose } from '../../src/lifts/loop';
import { BODY } from '../../src/props/bodies';
import type { Pool } from '../../src/props/kit/pool';
import { boughs, treeHeight, treeSeed, treeVariant, treeWidth } from '../../src/render/tree-outline';
import { buildLifts } from './lifts';
import { readResort, resortIds } from './resort';

const hypot = Math.hypot;
/** Points on a surface are this far apart, m. */
const STEP = 0.35;

interface Found {
  x: number;
  y: number;
  z: number;
  lift: number;
  depth: number;
  /** Lift to which the body belongs. */
  by?: number;
}

/** Contacts of one kind, those of one object counted once. */
class Tally {
  readonly found = new Map<string, Found>();
  constructor(readonly kind: string) {}
  note(id: string, f: Found) {
    const old = this.found.get(id);
    if (!old || old.depth < f.depth) this.found.set(id, f);
  }
}

describe.each(resortIds())('clearance in %s', async (id) => {
  const resort = await readResort(id);
  const built = buildLifts(resort);
  const { lifts, ground, props } = built;
  const env = lifts.envelope;
  const inner = props as unknown as { statics: Mesh[]; pools: Pool[]; buildings: { near: { x: number; z: number; r: number; meshes: Mesh[] }[]; far: { meshes: Mesh[] }[]; raise(b: unknown, ms: number): boolean; drop(b: unknown): void }; course: { solid: Mesh; netMesh: Mesh; banners: Mesh; pole: Pool; panel: Pool; crowd: Pool[] } };
  const outer = lifts as unknown as { statics: Mesh[]; pools: Pool[]; boards: { x: number; z: number }[] };
  const name = (i: number) => `${lifts.lifts[i].lift.type} ${lifts.lifts[i].lift.name}`;

  const reach = (x: number, y: number, z: number, skip = -1) => env.reach(x, z, x, z, 0, y, y, skip);

  /** Points all over the triangles; `f` gets the place and the number of the triangle. */
  const points = (g: BufferGeometry, f: (x: number, y: number, z: number, t: number) => void, m?: ArrayLike<number>, o = 0) => {
    const p = g.getAttribute('position');
    const idx = g.index!;
    const v = (i: number, k: number) => {
      const [x, y, z] = [p.getX(i), p.getY(i), p.getZ(i)];
      return m ? m[o + k] * x + m[o + 4 + k] * y + m[o + 8 + k] * z + m[o + 12 + k] : k === 0 ? x : k === 1 ? y : z;
    };
    for (let i = 0; i < idx.count; i += 3) {
      const [a, b, c] = [idx.getX(i), idx.getX(i + 1), idx.getX(i + 2)];
      const q = [v(a, 0), v(a, 1), v(a, 2), v(b, 0), v(b, 1), v(b, 2), v(c, 0), v(c, 1), v(c, 2)];
      const long = Math.max(hypot(q[0] - q[3], q[1] - q[4], q[2] - q[5]), hypot(q[3] - q[6], q[4] - q[7], q[5] - q[8]), hypot(q[6] - q[0], q[7] - q[1], q[8] - q[2]));
      // Far from every lift: nothing to look at.
      if (long < 40 && !env.blocked(q[0], q[2], q[0], q[2], long, -1e4, 1e4)) continue;
      const n = Math.max(1, Math.ceil(long / STEP));
      for (let s = 0; s <= n; s++)
        for (let t = 0; s + t <= n; t++)
          f(q[0] + ((q[3] - q[0]) * s + (q[6] - q[0]) * t) / n, q[1] + ((q[4] - q[1]) * s + (q[7] - q[1]) * t) / n, q[2] + ((q[5] - q[2]) * s + (q[8] - q[2]) * t) / n, i);
    }
  };
  const instances = (t: Tally, p: Pool, tag: string, own: (x: number, z: number) => number = () => -1) => {
    const e = p.matrices;
    for (let o = 0; o < e.length; o += 16) {
      const skip = own(e[o + 12], e[o + 14]);
      const g = p.lods.meshes[0].geometry;
      g.boundingSphere ?? g.computeBoundingSphere();
      const s = g.boundingSphere!;
      if (!env.blocked(e[o + 12], e[o + 14], e[o + 12], e[o + 14], s.radius * 1.6 + s.center.length(), -1e4, 1e4, skip)) continue;
      points(g, (x, y, z) => {
        const r = reach(x, y, z, skip);
        if (r) t.note(`${tag}${o}`, { x, y, z, lift: r.lift, depth: r.depth, by: skip });
      }, e, o);
    }
  };
  /** Contacts of a merged mesh: one per place of 5 m. */
  const merged = (t: Tally, g: BufferGeometry, tag = '', own: (x: number, z: number) => number = () => -1) =>
    points(g, (x, y, z) => {
      // The owner is looked up only where something is touched.
      const by = reach(x, y, z) ? own(x, z) : -1;
      const r = reach(x, y, z, by);
      if (r) t.note(`${tag}${Math.round(x / 5)},${Math.round(z / 5)}`, { x, y, z, lift: r.lift, depth: r.depth, by });
    });

  const report = (t: Tally, total: number) => {
    const list = [...t.found.values()].sort((a, b) => b.depth - a.depth);
    const at = list.slice(0, 8).map((f) => `${f.x.toFixed(0)},${f.z.toFixed(0)} +${(f.y - ground.height(f.x, f.z)).toFixed(1)} m, ${f.depth.toFixed(2)} m inside, ${name(f.lift)}${f.by! >= 0 ? `, part of ${name(f.by!)}` : ''}`);
    console.log(`${id} | ${t.kind} | ${total} | ${list.length}`, at);
    if (process.env.OUT) appendFileSync(process.env.OUT, `${JSON.stringify({ resort: id, kind: t.kind, total, hits: list.length, list: list.map((f) => ({ ...f, name: name(f.lift) })) })}\n`);
    return list.length;
  };

  /** Lift to which a part of the structures belongs. */
  const ownerOf = (() => {
    const own: { x: number; z: number; r: number; lift: number }[] = [];
    for (const l of lifts.lifts) for (const w of [...(l.profile?.towers ?? []), ...(l.profile?.guides ?? [])]) own.push({ x: w.x, z: w.z, r: l.profile!.spec.gauge / 2 + 5, lift: l.index });
    for (const l of lifts.lifts) if (l.rail) for (let i = 0; i < l.rail.x.length; i++) own.push({ x: l.rail.x[i], z: l.rail.z[i], r: 9, lift: l.index });
    const cells = new Map<string, typeof own>();
    const cell = (x: number, z: number) => `${Math.floor(x / 16)},${Math.floor(z / 16)}`;
    for (const o of own)
      for (let i = -1; i <= 1; i++)
        for (let k = -1; k <= 1; k++) {
          const c = cell(o.x + i * 16, o.z + k * 16);
          cells.set(c, [...(cells.get(c) ?? []), o]);
        }
    return (x: number, z: number) => {
      for (const l of lifts.lifts) for (const s of [l.bottom, l.top]) if (hypot(s.x - x, s.z - z) < 0.3) return l.index;
      let best = -1;
      let d = Infinity;
      for (const o of cells.get(cell(x, z)) ?? []) {
        const e = hypot(o.x - x, o.z - z) / o.r;
        if (e < Math.min(1, d)) [d, best] = [e, o.lift];
      }
      if (best >= 0) return best;
      for (const l of lifts.lifts)
        for (const s of [l.bottom, l.top]) {
          const e = hypot(s.x + s.dx * 4 - x, s.z + s.dz * 4 - z);
          if (e < Math.min(60, d)) [d, best] = [e, l.index];
        }
      return best;
    };
  })();

  it('carriers run in the middle of their envelope', () => {
    const o = newPose();
    let off = 0;
    const nodes: { x: number; y: number; z: number; dx: number; dz: number; lift: number }[][] = lifts.lifts.map(() => []);
    env.each((x, y, z, dx, dz, _s, lift) => nodes[lift].push({ x, y, z, dx, dz, lift }));
    for (const l of lifts.lifts) {
      const poses: [number, number, number][] = [];
      if (l.loop) for (let t = 0; t < l.loop.total; t += 1.7) poses.push([l.loop.at(t, o).x, o.y, o.z]);
      else if (l.shuttle) for (const w of [0, 1] as const) for (let t = 0; t < l.shuttle.cycle; t += 1.7) poses.push([l.shuttle.at(t, w, o).x, o.y - (l.rail ? 0.95 : 0), o.z]);
      for (const [x, , z] of poses) {
        let d = Infinity;
        for (const n of nodes[l.index]) {
          const a = Math.max(0, Math.min(5, (x - n.x) * n.dx + (z - n.z) * n.dz));
          const e = hypot(x - n.x - a * n.dx, z - n.z - a * n.dz);
          if (e < d) d = e;
        }
        off = Math.max(off, d);
      }
    }
    console.log(`${id} | carriers beside the middle of the envelope: ${off.toFixed(2)} m`);
    expect(off).toBeLessThan(0.45);
  });

  it('furniture', () => {
    const [marker, lance, gun] = inner.pools;
    const signs = new Tally('signs, boards, maps');
    merged(signs, inner.statics[0].geometry);
    const m = new Tally('markers');
    instances(m, marker, 'm');
    const c = new Tally('lances and guns');
    instances(c, lance, 'l');
    instances(c, gun, 'g');
    const n = report(signs, props.stats.signs) + report(m, props.markers.count) + report(c, props.stats.snowmakers);
    expect.soft(n).toBe(0);
  });

  it('trees', () => {
    const t = new Tally('trees and boughs');
    const src = resort.rasters.trees;
    for (let i = 0; i < src.length / 4; i++) {
      const [x, z] = [src[i * 4], src[i * 4 + 1]];
      if (!env.blocked(x, z, x, z, 4, -1e4, 1e4)) continue;
      const h = treeHeight(src[i * 4 + 2]);
      const a = treeSeed(src[i * 4 + 3], i);
      const v = treeVariant(a, x, z, h, resort.meta.baseAltitude + ground.height(x, z));
      const y = ground.height(x, z);
      for (let e = 0; e < h; e += 0.5) {
        const r = env.reach(x, z, x, z, boughs(v, h, treeWidth(a), e, e + 0.5), y + e, y + e + 0.5);
        if (r) t.note(`${i}`, { x, y: y + e, z, lift: r.lift, depth: r.depth });
      }
    }
    expect.soft(report(t, src.length / 4)).toBe(0);
  });

  it('buildings', () => {
    const t = new Tally('buildings');
    for (const b of inner.buildings.near) {
      if (!env.blocked(b.x, b.z, b.x, b.z, b.r + 8, -1e4, 1e4)) continue;
      inner.buildings.raise(b, Infinity);
      for (const m of b.meshes) merged(t, m.geometry);
      inner.buildings.drop(b);
    }
    expect.soft(report(t, props.stats.buildings)).toBe(0);
  });

  it('structures of other lifts', () => {
    const t = new Tally('structures of other lifts');
    merged(t, outer.statics.find((m) => m.name === 'lift-structures')!.geometry, '', ownerOf);
    const queueOf = (x: number, z: number) => {
      const d = lifts.lifts.map((l) => hypot(lifts.boarding(l.index).x - x, lifts.boarding(l.index).z - z));
      return d.indexOf(Math.min(...d));
    };
    for (const p of outer.pools) {
      const { name: n } = p.lods.meshes[0];
      instances(t, p, n, /^(corral|gates|queue)/.test(n) ? queueOf : ownerOf);
    }
    expect.soft(report(t, lifts.lifts.length)).toBe(0);
  });

  it('carriers of other lifts', () => {
    const t = new Tally('carriers of other lifts');
    env.each((x, y, z, _dx, _dz, s, lift) => {
      const low = Math.min(s.low, 8);
      const r = env.reach(x, z, x, z, s.up > 1 ? s.half - 0.5 : 0.5, y - low + 1, y + Math.min(3, s.up), lift);
      if (r && r.lift > lift) t.note(`${lift}-${r.lift}`, { x, y: y - low + 1, z, lift: r.lift, depth: r.depth });
    });
    expect.soft(report(t, lifts.lifts.length)).toBe(0);
  });

  it('courses', () => {
    const t = { gates: new Tally('race gates'), nets: new Tally('race nets, fences, cloths'), solid: new Tally('start, finish, masts'), crowd: new Tally('spectators') };
    const total = { gates: 0, nets: 0, crowd: 0 };
    const c = inner.course;
    for (const course of resort.meta.courses) {
      props.showCourse(setCourse(course, built.terrain));
      instances(t.gates, c.pole, `${course.id}p`);
      instances(t.gates, c.panel, `${course.id}q`);
      merged(t.nets, c.netMesh.geometry, course.id);
      merged(t.nets, c.banners.geometry, course.id);
      merged(t.solid, c.solid.geometry, course.id);
      for (const p of c.crowd) {
        instances(t.crowd, p, course.id + p.lods.meshes[0].name);
        total.crowd += p.count;
      }
      total.gates += c.pole.count;
      total.nets += props.nets.length;
    }
    props.showCourse(null);
    if (!resort.meta.courses.length) return;
    expect.soft(report(t.gates, total.gates) + report(t.nets, total.nets) + report(t.solid, resort.meta.courses.length) + report(t.crowd, total.crowd)).toBe(0);
  });

  it('collision bodies', () => {
    const t = new Tally('collision bodies');
    const l = props.bodies.list;
    for (let o = 0; o < l.length; o += BODY) {
      const y = ground.height((l[o] + l[o + 2]) / 2, (l[o + 1] + l[o + 3]) / 2);
      const r = env.reach(l[o], l[o + 1], l[o + 2], l[o + 3], l[o + 4], y + l[o + 5], y + l[o + 6]);
      if (r) t.note(`${o}`, { x: l[o], y, z: l[o + 1], lift: r.lift, depth: r.depth });
    }
    expect.soft(report(t, l.length / BODY)).toBe(0);
  });

  it('snow and rock', () => {
    const t = new Tally('ground inside the envelope');
    const low = new Tally('ground too close below the line');
    let n = 0;
    env.each((x, y, z, dx, dz, s: Section, lift) => {
      const l = lifts.lifts[lift];
      if (l.lift.type === 'magic_carpet' || !l.profile || (l.lift.type === 'drag_lift' && s.floor === 0)) return;
      n++;
      if ([l.bottom, l.top].some((q) => inZone(q, x, z, 1))) return;
      const spec = l.profile.spec;
      // Fenced off in reality until the free height is reached, see 6.1.6.
      const e = Math.min(hypot(x - l.bottom.x, z - l.bottom.z), hypot(x - l.top.x, z - l.top.z)) - spec.terminal;
      const near = e < (spec.type === 'cable_car' ? 92 : 28);
      const w = widthAt(s, spec.drop) - (spec.type === 'chair_lift' ? 1.5 : 0.5);
      for (const k of [-1, -0.5, 0, 0.5, 1]) {
        const g = ground.height(x - dz * w * k, z + dx * w * k);
        const inside = g - (y - spec.drop);
        if (inside > 0) t.note(`${lift},${Math.round(x / 10)},${Math.round(z / 10)}`, { x, y: g, z, lift, depth: inside });
        const missing = g + s.floor - y;
        if (!near && missing > 0.05) low.note(`${lift},${Math.round(x / 10)},${Math.round(z / 10)}`, { x, y: g, z, lift, depth: missing });
      }
    });
    expect.soft(report(t, n) + report(low, n)).toBe(0);
  });
});
