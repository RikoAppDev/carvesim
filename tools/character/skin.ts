/* Limits of the joints and twist of the sleeves in every movement: node tools/physics/run.mjs ../character/skin [seed=3] */
import { parseArgs } from '../physics/world';
import type { GaitOpts } from './gait';
import { record } from './measure';
import { SCENES } from './scenes';

const { num } = parseArgs(process.argv.slice(2));
const jobs: [string, GaitOpts, number][] = [
  ['push', {}, 8], ['glide', { slope: 8, speed: 8 }, 4], ['turns', { slope: 14, speed: 12 }, 8], ['jump', { slope: 12, speed: 10 }, 3], ['tuck', { slope: 12, speed: 14 }, 5],
  ['stand', {}, 40], ['queue', { speed: 0.6 }, 30], ['side', { slope: 20, heading: 90, side: -1 }, 6], ['herringbone', { slope: 14 }, 6], ['back', {}, 6], ['turn', {}, 6],
  ['walk', { side: 0 }, 6], ['walk', { side: 0, slope: 30, speed: 0.4 }, 6], ['walk', { side: 0, slope: 30, heading: 180, speed: 0.4 }, 6], ['change', {}, 9],
  ['chair', {}, 11], ['cabin', {}, 11], ['drag', {}, 11], ['belt', {}, 11],
];
const f = (v: number, w = 6) => v.toFixed(0).padStart(w);
console.log('scene                       | elbow min  max | sleeve: upper arm  forearm  wrist, degrees, and when');
for (const [name, o, time] of jobs) {
  const rows = record(SCENES[name](o), time, 60, num('seed', 3)), top = { twist: [0, 0], roll: [0, 0], wrist: [0, 0] };
  let lo = 180, hi = 0;
  for (const r of rows) for (const a of r.arms) {
    lo = Math.min(lo, a.elbow);
    hi = Math.max(hi, a.elbow);
    for (const k of ['twist', 'roll', 'wrist'] as const) if (a[k] > top[k][0]) top[k] = [a[k], r.t];
  }
  console.log(`${name} ${o.slope ?? 0}`.padEnd(27), '|', f(lo, 9), f(hi, 4), '|', ...(['twist', 'roll', 'wrist'] as const).map((k) => `${f(top[k][0], 8)} (${top[k][1].toFixed(1)})`));
}
