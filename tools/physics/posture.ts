/*
 * Body posture through linked turns: the real simulation, keyboard steering and the pose solver, without a browser.
 * Arguments: trace | v=18 half=1.3 slope=15 hard=0.6 ski=allmountain assist=0.7 hz=60
 */
import { PoseSolver } from '../../src/character/solver';
import { SkierSim, neutralInput, type SkierParams } from '../../src/physics';
import { RAD, plane } from './lab';
import { parseArgs } from './world';

const { words, kv, num } = parseArgs(process.argv.slice(2));
const f = (v: number, n = 0, w = 5) => v.toFixed(n).padStart(w);

interface Row {
  t: number; lean: number; edge: number; roll: number; bend: number; pitch: number; yaw: number;
  out: number; in: number; com: number; hands: number; wide: number; head: number; shank: number; sep: number; swivel: number;
}

/** Keys held for `half` seconds each, shaped like the keyboard input of the game. */
export function linked(v: number, half: number, slope: number, hard: number, ski: SkierParams['ski'], assist: number, hz: number, turns = 6): { rows: Row[]; fall: string } {
  const t = plane({ slope, hard });
  const sim = new SkierSim(t, { params: { ski } });
  const solver = new PoseSolver(3);
  solver.ground = (x, z) => t.height(x, z);
  const input = neutralInput();
  input.assist = assist;
  sim.reset(200, -500, Math.PI, v);
  const s = sim.state, dt = 1 / hz;
  const rows: Row[] = [];
  let steer = 0;
  for (let i = 0; i * dt < 0.4 + half * turns; i++) {
    const time = i * dt;
    const k = Math.floor((time - 0.4) / half);
    const dir = time < 0.4 ? 0 : k % 2 ? 1 : -1;
    if (dir && steer * dir < 0) steer = 0;
    steer += Math.max(-dt / 0.16, Math.min(dt / 0.16, dir - steer));
    input.steer = steer;
    sim.step(dt, input);
    solver.update(s, dt);
    if (s.mode === 'crash') return { rows, fall: `${s.crashReason} ${time.toFixed(2)}` };
    const n = solver.N, r = solver.RT, d = (a: ArrayLike<number>, b: ArrayLike<number>, o = 0) => a[o] * b[0] + a[o + 1] * b[1] + a[o + 2] * b[2];
    const across = (p: ArrayLike<number>, q: ArrayLike<number>) => {
      const e = [p[0] - q[0], p[1] - q[1], p[2] - q[2]];
      return [d(e, r), d(e, n)];
    };
    const mid = [0, 1, 2].map((c) => (solver.legs[0].ankle[c] + solver.legs[1].ankle[c]) / 2);
    const legs = across(solver.pelvis, mid);
    const legRoll = Math.atan2(legs[0], legs[1]);
    /* sideways tilt of the shoulder line against the snow */
    const sh = across(solver.arms[1].shoulder, solver.arms[0].shoulder);
    const roll = -Math.atan2(sh[1], Math.abs(sh[0]));
    const neck = across(solver.neck, solver.pelvis);
    const bendRoll = Math.atan2(neck[0], Math.hypot(neck[1], 0.25));
    const o = s.lean > 0 ? 0 : 1;
    const low = solver.arms.map((a) => across(a.wrist, mid)[1]);
    const w = across(solver.arms[1].wrist, solver.arms[0].wrist);
    const F = solver.F, BC = solver.BC;
    const leg = solver.legs[o], e = across(leg.hip, leg.ankle), q = across(leg.knee, leg.ankle), l2 = e[0] ** 2 + e[1] ** 2;
    const swivel = (q[0] * e[1] - q[1] * e[0]) / Math.sqrt(l2);
    rows.push({
      t: time, lean: s.lean / RAD, edge: (s.skis[0].edge + s.skis[1].edge) / 2 / RAD, roll: roll / RAD, bend: (bendRoll - legRoll) / RAD,
      pitch: solver.metrics.torsoPitch, yaw: Math.atan2(-d(BC, r, 6), -d(BC, F, 6)) / RAD,
      out: solver.metrics.knee[o], in: solver.metrics.knee[1 - o], com: Math.hypot(...across([0, 0, 0], mid)),
      hands: Math.min(...low), wide: Math.abs(w[0]), head: across(solver.head, mid)[0], shank: solver.metrics.shankSide[o], sep: Math.hypot(...across(solver.legs[1].ankle, solver.legs[0].ankle)), swivel,
    });
  }
  return { rows, fall: '' };
}

const args = { slope: num('slope', 15), hard: num('hard', 0.6), ski: (kv.ski ?? 'allmountain') as SkierParams['ski'], assist: num('assist', 0.7), hz: num('hz', 60) };
if (words.includes('trace')) {
  const { rows, fall } = linked(num('v', 18), num('half', 1.3), args.slope, args.hard, args.ski, args.assist, args.hz);
  console.log('   t   lean  edge  lead | shoulders side-bend pitch yaw | knee out/in  CoM m | hands m wide m | head x  shank side  feet m  knee aside cm');
  rows.forEach((q, i) => {
    if (i % Math.round(args.hz / 20) === 0 && q.t > num('from', 2.6) && q.t < num('to', 5.6))
      console.log(f(q.t, 2), f(q.lean), f(q.edge), f(q.edge - q.lean), '|', f(q.roll), f(q.bend, 0, 8), f(q.pitch, 0, 8), f(q.yaw), '|', f(q.out), f(q.in), f(q.com, 2, 6), '|', f(q.hands, 2), f(q.wide, 2), '|', f(q.head, 2, 6), f(q.shank), f(q.sep, 2, 9), f(q.swivel * 100));
  });
  if (fall) console.log('FALL', fall);
} else {
  console.log(' km/h half | lead max | bend in max  bend at apex  roll rate max  back-swing | pitch min..max | knee out apex  in apex | CoM change/apex | hands min  wide | yaw apex');
  for (const v of kv.v ? [num('v', 18)] : [8, 13, 18, 24])
    for (const half of kv.half ? [num('half', 1.3)] : [0.7, 1.3, 2]) {
      const { rows, fall } = linked(v, half, args.slope, args.hard, args.ski, args.assist, args.hz);
      const r = rows.filter((q) => q.t > 0.4 + half);
      if (!r.length) {
        console.log(f(v * 3.6), f(half, 1), 'FALL', fall);
        continue;
      }
      const top = Math.max(...r.map((q) => Math.abs(q.lean)));
      const apex = r.filter((q) => Math.abs(q.lean) > top * 0.85), change = r.filter((q) => Math.abs(q.lean) < 6);
      const mean = (a: Row[], g: (q: Row) => number) => a.reduce((x, q) => x + g(q), 0) / Math.max(1, a.length);
      const sg = (q: Row) => Math.sign(q.lean);
      let rate = 0, back = 0;
      for (let i = 1; i < r.length; i++) {
        const dr = (r[i].roll - r[i - 1].roll) * args.hz;
        rate = Math.max(rate, Math.abs(dr));
        /* the trunk rolls against the body while the turn changes */
        const dl = (r[i].lean - r[i - 1].lean) * args.hz;
        if (Math.abs(dl) > 60 && dr * dl < 0) back = Math.max(back, Math.abs(dr));
      }
      console.log(f(v * 3.6), f(half, 1), '|', f(Math.max(...r.map((q) => Math.abs(q.edge - q.lean)))), '    |', f(Math.max(...r.map((q) => q.bend * sg(q)))), f(mean(apex, (q) => q.bend * sg(q)), 0, 13), f(rate, 0, 14), f(back, 0, 12),
        '|', f(Math.min(...r.map((q) => q.pitch))), f(Math.max(...r.map((q) => q.pitch))), '   |', f(mean(apex, (q) => q.out), 0, 8), f(mean(apex, (q) => q.in), 0, 10), '  |', f(mean(change, (q) => q.com), 2), f(mean(apex, (q) => q.com), 2),
        '   |', f(Math.min(...r.map((q) => q.hands)), 2), f(mean(r, (q) => q.wide), 2), ' |', f(mean(apex, (q) => q.yaw * sg(q))), fall ? `FALL ${fall}` : '');
    }
}
