/*
 * Grid of scripted manoeuvres, one summary line each. Argument 1: turn, link, wedge, brake, misc; then key=value:
 * ski=allmountain hard=0.35 assist=0.7 detail=full wild=0 fresh=0.35
 */
import { SkierSim, neutralInput } from '../../src/physics';
import type { SkierParams } from '../../src/physics';
import { DT, RAD, plane } from './lab';

const kind = process.argv[2] ?? 'turn';
const args = Object.fromEntries(process.argv.slice(3).map((a) => [a.slice(0, a.indexOf('=')), a.slice(a.indexOf('=') + 1)]));
const num = (k: string, d: number) => (k in args ? Number(args[k]) : d);
const ski = (args.ski ?? 'allmountain') as SkierParams['ski'];
const f = (v: number, n = 1, w = 6) => v.toFixed(n).padStart(w);
const input = neutralInput();
input.assist = num('assist', 0.7);
const make = (slope: number) => new SkierSim(
  plane({ slope, hard: num('hard', 0.35), wild: num('wild', 0) > 0, fresh: num('fresh', 0.35) }),
  { params: { ski }, detail: args.detail === 'lite' ? 'lite' : 'full' },
);
let falls = 0;
let runs = 0;

if (kind === 'turn') {
  console.log('slope  km/h steer |  end  head  lean leanT  edge    R    slipA skid  out%  gmax  len   dedge jerk result');
  for (const slope of [1, 8, 16, 25])
    for (const v of [5, 8, 11, 14, 18, 25])
      for (const st of [0.3, 0.65, 1]) {
        if (slope === 1 && v > 14) continue;
        const sim = make(slope);
        sim.reset(200, -300, Math.PI, v);
        const s = sim.state;
        Object.assign(input, neutralInput(), { assist: num('assist', 0.7) });
        const acc = { n: 0, lean: 0, lt: 0, e: 0, k: 0, b: 0, sk: 0, out: 0, len: 0, jerk: 0 };
        let gmax = 0, eMin = 9, eMax = -9, last = 0;
        const T = Math.min(3, 2.2 / (0.3 + st) + 0.6);
        let t = 0;
        for (; t < T; t += DT) {
          input.steer = t > 0.3 ? st : 0;
          sim.step(DT, input);
          if (s.mode === 'crash') break;
          gmax = Math.max(gmax, s.g);
          if (t > T - 1) {
            const g = sim.debug;
            acc.n++;
            acc.lean += s.lean;
            acc.lt += Math.atan((s.speed ** 2 * s.curvature) / (9.81 * Math.cos(slope * RAD)));
            acc.e += s.skis[0].edge;
            acc.k += s.curvature;
            acc.b += g.slipAngle;
            acc.sk += s.skid;
            acc.out += s.skis[0].load / Math.max(1, s.skis[0].load + s.skis[1].load);
            acc.len += g.legLen;
            const df = s.skis[0].load - last;
            acc.jerk += Math.abs(df);
            eMin = Math.min(eMin, s.skis[0].edge);
            eMax = Math.max(eMax, s.skis[0].edge);
          }
          last = s.skis[0].load;
        }
        runs++;
        if (s.mode === 'crash') falls++;
        const n = Math.max(1, acc.n);
        console.log(
          f(slope, 0, 4), f(v * 3.6, 0, 5), f(st, 2, 5), '|', f(s.speed * 3.6, 0, 4), f(s.heading / RAD, 0, 5), f(acc.lean / n / RAD), f(acc.lt / n / RAD), f(acc.e / n / RAD),
          f(n / acc.k), f(acc.b / n / RAD), f(acc.sk / n, 2, 5), f((100 * acc.out) / n, 0, 4), f(gmax, 2, 5), f(acc.len / n, 2, 5), f((eMax - eMin) / RAD), f(acc.jerk / n, 0, 4),
          s.mode === 'crash' ? `FALL ${s.crashReason} ${t.toFixed(2)}` : '',
        );
      }
}

if (kind === 'link') {
  console.log('slope  km/h  half |  end  edgeMx leanMx  R    skid  out%  gmin gmax  tEdge  drift  result');
  for (const slope of [6, 12, 18, 25])
    for (const v of [6, 10, 14, 20])
      for (const half of [0.8, 1.3, 2]) {
        const sim = make(slope);
        sim.reset(200, -300, Math.PI, v);
        const s = sim.state;
        Object.assign(input, neutralInput(), { assist: num('assist', 0.7) });
        let em = 0, lm = 0, kn = 0, sk = 0, out = 0, n = 0, gmin = 9, gmax = 0, t = 0;
        let cross = 0, tEdge = 0, turns = 0, prev = 0;
        for (; t < 0.4 + half * 6; t += DT) {
          const k = Math.floor((t - 0.4 + half / 2) / half);
          input.steer = t < 0.4 ? 0 : k % 2 ? 1 : -1;
          sim.step(DT, input);
          if (s.mode === 'crash') break;
          const e = s.skis[0].edge;
          em = Math.max(em, Math.abs(e));
          lm = Math.max(lm, Math.abs(s.lean));
          if (t > 1) {
            n++;
            kn += Math.abs(s.curvature);
            sk += s.skid;
            const o = s.curvature > 0 ? 0 : 1;
            out += s.skis[o].load / Math.max(1, s.skis[0].load + s.skis[1].load);
            gmin = Math.min(gmin, s.g);
            gmax = Math.max(gmax, s.g);
            /* time from 30 degrees on one side to 30 on the other */
            const side = e > 0.42 ? 1 : e < -0.42 ? -1 : 0;
            if (side !== 0) {
              if (prev !== 0 && side !== prev) {
                tEdge += t - cross;
                turns++;
              }
              prev = side;
              cross = t;
            }
          }
        }
        runs++;
        if (s.mode === 'crash') falls++;
        n = Math.max(1, n);
        console.log(
          f(slope, 0, 4), f(v * 3.6, 0, 5), f(half, 2, 5), '|', f(s.speed * 3.6, 0, 4), f(em / RAD), f(lm / RAD), f(n / kn, 0), f(sk / n, 2, 5), f((100 * out) / n, 0, 4), f(gmin, 2, 5), f(gmax, 2, 5),
          f(turns ? tEdge / turns : 0, 2, 5), f(s.com.x - 200, 0), s.mode === 'crash' ? `FALL ${s.crashReason} ${t.toFixed(2)}` : '',
        );
      }
}

if (kind === 'wedge') {
  console.log('slope km/h  wedge steer |  3s   8s  km/h  head  skid  result');
  for (const slope of [4, 7, 9, 12, 16])
    for (const v of [3, 7])
      for (const [w, st] of [[0.5, 0], [1, 0], [0.7, 0.7], [1, 1]] as const) {
        const sim = make(slope);
        sim.reset(200, -300, Math.PI, v);
        const s = sim.state;
        Object.assign(input, neutralInput(), { assist: num('assist', 0.7), wedge: w });
        let v3 = 0, t = 0;
        for (; t < 8; t += DT) {
          input.steer = t > 2 && t < 5 ? st : 0;
          sim.step(DT, input);
          if (s.mode === 'crash') break;
          if (Math.abs(t - 3) < DT / 2) v3 = s.speed;
          if (Math.abs(t - 5) < DT / 2) prevHead = s.heading;
        }
        runs++;
        if (s.mode === 'crash') falls++;
        console.log(f(slope, 0, 4), f(v * 3.6, 0, 5), f(w, 2, 5), f(st, 2, 5), '|', f(v3 * 3.6), f(s.speed * 3.6), 'head at 5 s', f(prevHead / RAD, 0), f(s.skid, 2), s.mode, s.mode === 'crash' ? `FALL ${s.crashReason} ${t.toFixed(2)}` : '');
      }
}
var prevHead: number;

if (kind === 'brake') {
  console.log('slope km/h brake |  dist  time  decel edge  end');
  for (const slope of [2, 10, 20, 30])
    for (const v of [6, 14, 22, 30])
      for (const b of [0.4, 1]) {
        const sim = make(slope);
        sim.reset(200, -400, Math.PI, v);
        const s = sim.state;
        Object.assign(input, neutralInput(), { assist: num('assist', 0.7) });
        let t = 0, d = 0, em = 0;
        for (; t < 12; t += DT) {
          input.brake = t > 0.3 ? b : 0;
          sim.step(DT, input);
          if (s.mode === 'crash') break;
          if (t > 0.3) d += s.speed * DT;
          em = Math.max(em, Math.abs(s.skis[0].edge));
          if (s.speed < 0.4) break;
        }
        runs++;
        if (s.mode === 'crash') falls++;
        console.log(f(slope, 0, 4), f(v * 3.6, 0, 5), f(b, 1, 4), '|', f(d), f(t - 0.3), f((v * v - s.speed ** 2) / (2 * d), 2), f(em / RAD, 0), f(s.speed * 3.6), s.mode === 'crash' ? `FALL ${s.crashReason} ${t.toFixed(2)}` : '');
      }
}

console.log(`${runs} runs, ${falls} falls`);
