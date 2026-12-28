/** Measures a solved run of an opponent picture by picture: forces, balance, legs, contact with the snow and smoothness. */
import type { SkierState } from '../../src/core/types';
import type { CourseSetup } from '../../src/game/gates';
import { holds, type GateRun } from '../../src/physics/gaterun';
import { SKIS } from '../../src/physics/params';
import type { Terrain } from '../../src/world/terrain';

const RAD = Math.PI / 180;
const HZ = 60;
/** A body tips by the moment, force times error. Below its own weight, as force over mass, m/s2, an error counts by that share. */
const LOADED = 9.81;
const HALF = { slalom: SKIS.slalom.waist / 2, giant: SKIS.giant.waist / 2 };

export interface Report {
  time: number;
  mean: number;
  top: number;
  clear: [number, number];
  /** Largest lateral acceleration over what the ski holds, largest roll rate, deg/s, and largest error of the balance, deg. */
  use: number;
  roll: number;
  off: number;
  /** Largest unevenness of the way between two pictures, m, change of the lean, deg, gap between ski and snow, m. */
  jump: number;
  tip: number;
  gap: number;
  legs: [number, number];
  lean: number;
  /** Largest lean beyond the edge of the skis, deg: nobody can stand like that. */
  flat: number;
  drift: number;
  force: number;
  /** Times of the worst values of balance, roll, jump and use, s. */
  when: Record<string, number>;
}

export function inspect(run: GateRun, setup: CourseSetup, terrain: Terrain, state: SkierState): Report {
  const r: Report = { time: run.finish, mean: 0, top: 0, clear: [9, 0], use: 0, roll: 0, off: 0, jump: 0, tip: 0, gap: 0, legs: [9, 0], lean: 0, flat: 0, drift: 0, force: 0, when: {} };
  const worst = (key: 'off' | 'tip' | 'jump' | 'use', v: number, t: number) => {
    if (!(v <= r[key])) {
      r[key] = v;
      r.when[key] = t;
    }
  };
  const past: number[][] = [];
  let way = 0, leanWas = 0;
  const near = setup.gates.map(() => 99);
  for (let f = 0; f <= run.time * HZ; f++) {
    run.write(state, f / HZ);
    const s = state, [a, b] = s.skis;
    const mx = (a.pos.x + b.pos.x) / 2, my = (a.pos.y + b.pos.y) / 2, mz = (a.pos.z + b.pos.z) / 2;
    const rim = [0, 0, 0];
    for (const k of s.skis) {
      /* The edge that carries: middle of the ski and half its waist to the lower side. */
      const side = HALF[run.racer.ski] * Math.max(-1, Math.min(1, k.edge / 0.06)), part = k.load / Math.max(1, a.load + b.load);
      const x = k.pos.x + k.right.x * side, y = k.pos.y + k.right.y * side, z = k.pos.z + k.right.z * side;
      r.gap = Math.max(r.gap, Math.abs(y - terrain.height(x, z)));
      rim[0] += (x - mx) * part;
      rim[1] += (y - my) * part;
      rim[2] += (z - mz) * part;
    }
    past.unshift([mx, my, mz, s.com.x, s.com.y, s.com.z, mx + rim[0], my + rim[1], mz + rim[2]]);
    if (past.length > 3) past.pop();
    r.legs[0] = Math.min(r.legs[0], 1.07 - 0.6 * Math.max(s.flexion[0], s.flexion[1]));
    r.legs[1] = Math.max(r.legs[1], Math.hypot(s.com.x - mx, s.com.y - my, s.com.z - mz));
    r.lean = Math.max(r.lean, Math.abs(s.lean));
    r.flat = Math.max(r.flat, Math.abs(s.lean) - a.edge * Math.sign(s.lean));
    if (f > 0) worst('tip', Math.abs(s.lean - leanWas), f / HZ);
    leanWas = s.lean;
    if (past.length < 3) continue;
    const [p, q, o] = past;
    way += Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) * (f / HZ < run.finish ? 1 : 0);
    worst('jump', Math.hypot(p[0] - 2 * q[0] + o[0], p[1] - 2 * q[1] + o[1], p[2] - 2 * q[2] + o[2]), f / HZ);
    r.top = Math.max(r.top, s.speed);
    /* Balance and force from the motion alone. */
    const acc = [3, 4, 5].map((i) => (p[i] - 2 * q[i] + o[i]) * HZ * HZ);
    const F = s.forces, m = -F.gravity.y / 9.81;
    const n = [acc[0] - F.drag.x / m, acc[1] + 9.81 - F.drag.y / m, acc[2] - F.drag.z / m];
    const cp = [0, 1, 2].map((i) => q[i + 3] - q[i + 6]);
    const force = Math.hypot(...n);
    const dot = n[0] * cp[0] + n[1] * cp[1] + n[2] * cp[2], len = force * Math.hypot(...cp);
    if (f / HZ > 0.2 && f / HZ < run.time - 0.2) worst('off', Math.acos(Math.min(1, dot / len)) * Math.min(1, force / LOADED), f / HZ);
    const t = [p[0] - o[0], p[1] - o[1], p[2] - o[2]], tl = Math.hypot(...t);
    if (f / HZ < run.finish && tl > 0.05) {
      const g = terrain.surface(q[0], q[2], { h: 0, nx: 0, ny: 1, nz: 0 });
      const rx = (t[1] * g.nz - t[2] * g.ny) / tl, ry = (t[2] * g.nx - t[0] * g.nz) / tl, rz = (t[0] * g.ny - t[1] * g.nx) / tl;
      const side = Math.abs(n[0] * rx + n[1] * ry + n[2] * rz);
      r.force = Math.max(r.force, side);
      /* Standing and at a walking pace an edge holds the whole pull of the slope: `grip GS across=42`. */
      worst('use', side / Math.max(holds(run.racer.ski, s.speed), s.speed < 3.4 ? 9.81 * Math.sqrt(1 - g.ny * g.ny) : 0), f / HZ);
      r.roll = Math.max(r.roll, (r.tip * HZ) / RAD);
      const h = Math.atan2(t[0], -t[2]);
      r.drift = Math.max(r.drift, Math.abs(Math.atan2(Math.sin(s.heading - h), Math.cos(s.heading - h))));
    }
    setup.gates.forEach((g, i) => (near[i] = Math.min(near[i], Math.hypot(g.inner.x - q[0], g.inner.z - q[2]))));
  }
  r.mean = way / run.finish;
  r.clear = [Math.min(...near), Math.max(...near)];
  r.tip /= RAD;
  r.off /= RAD;
  r.lean /= RAD;
  r.flat /= RAD;
  r.drift /= RAD;
  return r;
}
