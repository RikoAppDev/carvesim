/*
 * What a held control does to the path at racing speed, on a plane. The skier starts straight down the fall line.
 * Arguments: ski=giant|downhill|slalom slope=<deg> assist=0.7 hard=0.9
 */
import { neutralInput, raceParams, SkierSim } from '../../src/physics';
import type { SkiType } from '../../src/core/ui';
import { plane, RAD } from './lab';
import { parseArgs } from './world';

const { kv, num } = parseArgs(process.argv.slice(2));
const DT = 1 / 120;
const pad = (v: number, d: number, w: number) => v.toFixed(d).padStart(w);
const ways: [string, number, number][] = [
  ['steer', 1, 0], ['steer half', 0.5, 0], ['steer + brake', 1, 1], ['steer + half brake', 1, 0.5], ['half + half', 0.5, 0.5], ['brake', 0, 1], ['half brake', 0, 0.5],
];

console.log(`${kv.ski ?? 'giant'}: after 1 s and 2 s: course change deg | moved sideways m | speed km/h`);
for (const slope of kv.slope ? [num('slope', 20)] : [10, 18, 26]) {
  for (const kmh of [50, 70, 90, 110, 130]) {
    for (const [name, steer, brake] of ways) {
      const t = plane({ slope, hard: num('hard', 0.9) });
      const sim = new SkierSim(t, { params: raceParams((kv.ski as SkiType) ?? 'giant') });
      sim.reset(0, -300, Math.PI, kmh / 3.6);
      const input = neutralInput();
      input.assist = num('assist', 0.7);
      const s = sim.state;
      for (let i = 0; i < 60; i++) sim.step(DT, input);
      const h0 = Math.atan2(s.vel.x, s.vel.z), x0 = s.com.x, v0 = s.speed;
      input.steer = steer;
      input.brake = brake;
      const at: string[] = [];
      let fall = '';
      for (let i = 1; i <= 240; i++) {
        sim.step(DT, input);
        if (s.mode === 'crash' && !fall) fall = `fall at ${(i * DT).toFixed(1)} s, ${s.crashReason}`;
        if (i % 120 === 0) at.push(`${pad(-(Math.atan2(s.vel.x, s.vel.z) - h0) / RAD, 0, 5)} | ${pad(-(s.com.x - x0), 1, 6)} | ${pad(s.speed * 3.6, 0, 4)}`);
      }
      console.log(`${pad(slope, 0, 3)} deg ${pad(v0 * 3.6, 0, 4)} km/h  ${name.padEnd(18)} ${at.join('    ')}   ${fall}`);
    }
  }
}
