/* The drawn skeleton of any scene: how hard hands and feet change their speed, where the weight is and which poles stand. */
import { POLE_LEN } from '../../src/character/dims';
import { B, PoseSolver } from '../../src/character/solver';
import type { Scene } from './scenes';

type V = [number, number, number];
const dot = (a: ArrayLike<number>, b: ArrayLike<number>) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

export interface Look {
  t: number;
  /** Bones in the world, m: left and right hand, left and right boot, chest, pelvis. */
  bones: V[];
  /** Pelvis against the middle of each boot, to the right, m. */
  over: [number, number];
  lifted: [boolean, boolean];
  /** Pole tips above the snow, m, and where they are in the world. */
  clear: [number, number];
  tips: [V, V];
  /** Trunk ahead of the plumb line, and knees, degrees. */
  trunk: number;
  knees: [number, number];
}

export function watch(scene: Scene, seconds: number, seed = 3, hz = 60): Look[] {
  const q = new PoseSolver(seed), s = scene.state, out: Look[] = [];
  q.ground = scene.ground;
  for (let k = 0; k < seconds * hz; k++) {
    scene.step(1 / hz);
    if (s.lift) q.follow(s.lift);
    q.update(s, 1 / hz);
    const o = q.origin, at = (b: number): V => [q.pos[b * 3] + o[0], q.pos[b * 3 + 1] + o[1], q.pos[b * 3 + 2] + o[2]];
    const tips = [B.pole, B.pole + 9].map((b) => at(b).map((v, c) => v - q.rot[b * 9 + 3 + c] * POLE_LEN) as V) as [V, V];
    const level = Math.hypot(q.RT[0], q.RT[2]), side = [q.RT[0] / level, 0, q.RT[2] / level];
    out.push({
      t: (k + 1) / hz, bones: [at(B.hand), at(B.hand + 9), at(B.foot), at(B.foot + 11), at(B.chest), at(B.pelvis)],
      over: q.legs.map((g) => dot(q.pelvis, side) - dot(g.foot, side)) as [number, number],
      lifted: [!!s.skis[0].lifted, !!s.skis[1].lifted],
      clear: tips.map((p) => p[1] - scene.ground(p[0], p[2])) as [number, number], tips,
      trunk: (Math.atan2(q.BC[3] * q.F[0] + q.BC[5] * q.F[2], q.BC[4]) * 180) / Math.PI,
      knees: [q.metrics.knee[0], q.metrics.knee[1]],
    });
  }
  return out;
}

/** Hardest change of speed from one frame to the next, m/s: of the hands (0, 1) or of the boots (2, 3). */
export function jolt(rows: Look[], bones: number[], from = 0.5): { v: number; t: number } {
  const top = { v: 0, t: 0 };
  for (let i = 2; i < rows.length; i++) {
    if (rows[i].t < from) continue;
    const dt = rows[i].t - rows[i - 1].t;
    for (const b of bones) {
      const v = Math.hypot(...[0, 1, 2].map((c) => rows[i].bones[b][c] - 2 * rows[i - 1].bones[b][c] + rows[i - 2].bones[b][c])) / dt;
      if (v > top.v) { top.v = v; top.t = rows[i].t; }
    }
  }
  return top;
}
