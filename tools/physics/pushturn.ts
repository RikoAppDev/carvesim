/*
 * Turning at walking pace: how fast the heading changes with a steering key, while skating or gliding, on hills of
 * different steepness and in every direction. Arguments: v=2 time=2 assist=0.7, or trace percent=0.5 from=0 glide
 */
import { SkierSim, neutralInput } from '../../src/physics';
import { DT, RAD, plane } from './lab';
import { parseArgs } from './world';

const { words, num } = parseArgs(process.argv.slice(2));
const wrap = (a: number) => a - 2 * Math.PI * Math.round(a / (2 * Math.PI));
const f = (v: number, n = 0, w = 6) => v.toFixed(n).padStart(w);
const input = neutralInput();
input.assist = num('assist', 0.7);
const time = num('time', 2);

/** Mean turning rate in deg/s. `from`: direction of travel seen from the fall line, deg; the key turns to the right. */
function rate(percent: number, from: number, push: boolean, trace = false): string {
  const sim = new SkierSim(plane({ slope: Math.atan(percent / 100) / RAD, hard: 0.5 }));
  sim.reset(200, 0, Math.PI + from * RAD, num('v', 2));
  const s = sim.state;
  input.push = push;
  input.tuck = push ? 1 : 0;
  input.steer = 0;
  for (let t = 0; t < 0.3; t += DT) sim.step(DT, input);
  input.steer = 1;
  let turned = 0;
  let last = s.heading;
  let way = Math.atan2(s.vel.x, -s.vel.z);
  for (let i = 0; i * DT < time; i++) {
    sim.step(DT, input);
    turned += wrap(s.heading - last);
    if (trace && i % 12 === 0) {
      const w = Math.atan2(s.vel.x, -s.vel.z);
      const g = sim.debug;
      console.log(f(i * DT, 2), f(s.speed, 2), 'm/s  heading', f(wrap(s.heading - last) / DT / RAD), 'path', f(wrap(w - way) / (12 * DT) / RAD), 'deg/s  slip', f(g.slipAngle / RAD), 'want', f(g.betaRef / RAD), 'aF', f(g.aF, 1), 'lean', f(s.lean / RAD), 'curve', f(g.kappaRef * s.speed / RAD), 'omRef', f(g.omRef / RAD));
      way = w;
    }
    last = s.heading;
    if (s.mode === 'crash') return `FALL ${s.crashReason}`.padStart(9);
  }
  return (turned / RAD / time).toFixed(0).padStart(9);
}

if (words.includes('trace')) console.log(rate(num('percent', 0.5), num('from', 0), !words.includes('glide'), true));
else {
  const ways = [0, 45, 90, 135, 180, 225, 270, 315];
  console.log('from the fall line, deg'.padEnd(26), ways.map((w) => String(w).padStart(9)).join(''));
  for (const push of [true, false])
    for (const p of [0.5, 3, 5, 8, 12, 17]) console.log(`${push ? 'skating' : 'gliding'} on ${p} %`.padEnd(26), ways.map((w) => rate(p, w, push)).join(''));
}
