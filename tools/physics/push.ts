/*
 * Double poling and skating without a browser: speed gained on a slope and the posture through the cycle.
 * Arguments: trace | slope=0 time=6 v=0 hard=0.6
 */
import { PoseSolver } from '../../src/character/solver';
import { SkierSim, neutralInput } from '../../src/physics';
import { plane } from './lab';
import { parseArgs } from './world';

const { words, num } = parseArgs(process.argv.slice(2));
const f = (v: number, n = 0, w = 5) => v.toFixed(n).padStart(w);

function run(slope: number, time: number, v: number, trace: boolean) {
  const t = plane({ slope: Math.abs(slope), hard: num('hard', 0.6) });
  const sim = new SkierSim(t, { params: { ski: 'allmountain' } });
  const solver = new PoseSolver(3);
  solver.ground = (x, z) => t.height(x, z);
  const input = neutralInput();
  input.assist = 0.7;
  sim.reset(200, -500, slope < 0 ? 0 : Math.PI, v);
  const s = sim.state, dt = 1 / 60, out: string[] = [];
  let lo = 99, hi = -99, rate = 0, last = NaN, kmin = 99, com = 0;
  for (let i = 0; i * dt < time; i++) {
    input.push = i * dt > 0.4;
    input.tuck = input.push ? 1 : 0;
    sim.step(dt, input);
    solver.update(s, dt);
    if (s.mode === 'crash') return `FALL ${s.crashReason}`;
    const p = solver.metrics.torsoPitch;
    if (i * dt > 1.4 && s.stroke >= 0) {
      lo = Math.min(lo, p);
      hi = Math.max(hi, p);
      kmin = Math.min(kmin, solver.metrics.knee[0], solver.metrics.knee[1]);
      com = Math.max(com, solver.metrics.comError);
      if (last === last) rate = Math.max(rate, Math.abs(p - last) / dt);
      last = p;
    } else last = NaN;
    if (trace && i % 4 === 0) console.log(f(i * dt, 2), f(s.speed * 3.6, 1), 'phase', f(s.stroke, 2), 'torso', f(p), 'knee', f(solver.metrics.knee[0]), f(solver.metrics.knee[1]), 'edge', f(s.skis[0].edge * 57.3), f(s.skis[1].edge * 57.3), 'load', f(s.skis[0].load), f(s.skis[1].load));
    if (i % 60 === 59) out.push(f(s.speed * 3.6, 1));
  }
  return `km/h each second ${out.join('')} | torso ${f(lo)}..${f(hi)}  rate ${f(rate)} deg/s | straightest knee ${f(kmin)} | com error ${f(com, 3)}`;
}

if (words.includes('trace')) console.log(run(num('slope', 0), num('time', 4), num('v', 0), true));
else for (const slope of [-4, 0, 3, 8]) console.log('slope', f(slope), run(slope, num('time', 7), num('v', 0), false));
