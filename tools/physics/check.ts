/*
 * How hard a racer can brake at speed without leaving a straight line. Arguments: ski=downhill slope=5,15,25 v=30 (m/s) brakes= time=2 fresh= hard=
 * A slow steering correction holds the direction. Prints the braking of the skis in m/s2: without the slope and the wind.
 */
import { neutralInput, raceParams, SkierSim } from '../../src/physics';
import type { SkiType } from '../../src/core/ui';
import { G } from '../../src/physics/params';
import { plane } from './lab';
import { parseArgs } from './world';

const { kv, num } = parseArgs(process.argv.slice(2));
const list = (name: string, d: string) => (kv[name] ?? d).split(',').map(Number);
const DT = 1 / 60;
for (const slope of list('slope', '5,15,25')) for (const v0 of list('v', '22,32')) {
  let text = `slope ${slope}, from ${(v0 * 3.6).toFixed(0)} km/h: `;
  for (const brake of list('brakes', '0,0.2,0.35,0.45,0.55,0.65')) for (const swing of list('swing', '0,0.3')) {
    const sim = new SkierSim(plane({ slope, hard: num('hard', 0.9), fresh: num('fresh', 0) }), { detail: 'lite', params: raceParams((kv.ski ?? 'downhill') as SkiType) });
    sim.reset(0, -900, Math.PI, v0);
    const input = neutralInput(), s = sim.state;
    input.assist = 0.9;
    let far = 0, lost = 0, n = 0;
    const sin = Math.sin((slope * Math.PI) / 180);
    let was = v0;
    for (let t = 0; t < num('time', 2) + 0.5 && s.mode !== 'crash'; t += DT) {
      const on = t > 0.5;
      const psi = Math.atan2(-s.vel.x, s.vel.z);
      input.steer = Math.max(-1, Math.min(1, swing * (on ? Math.sign(Math.sin((t - 0.5) * 2 * Math.PI * 0.6)) : 0) - 0.5 * psi + 0.04 * s.com.x));
      input.brake = on ? brake : 0;
      sim.step(DT, input);
      far = Math.max(far, Math.abs(s.com.x));
      if (t > 0.9) {
        lost += G * sin - 0.0029 * s.speed * s.speed - (s.speed - was) / DT;
        n++;
      }
      was = s.speed;
    }
    text += `| ${brake}${swing ? '~' : ''}: ${s.mode === 'crash' ? 'FALL ' + s.crashReason : (lost / n).toFixed(1)} (${far.toFixed(1)} m) `;
  }
  console.log(text);
}
