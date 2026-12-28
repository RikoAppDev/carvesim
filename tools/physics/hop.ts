/* What comes of a press of the jump key: how high the skis leave the snow and when, for presses of different lengths. */
import { SkierSim, neutralInput } from '../../src/physics';
import type { ControlInput } from '../../src/core/types';
import { plane } from './lab';

const FRAME = 1 / 60;
const PRESS = [1, 3, 6, 9, 15, 30, 60];
/** Frames between the press and the moment the case begins, so that each press meets another phase of a step. */
const PHASES = 24;

interface Case {
  name: string;
  slope: number;
  heading: number;
  speed: number;
  wait: number;
  /** Keys held before and during the press. */
  keys?: Partial<ControlInput>;
}

const CASES: Case[] = [
  { name: 'standing, flat', slope: 0.5, heading: Math.PI, speed: 0, wait: 2 },
  { name: 'standing across 15 deg', slope: 15, heading: Math.PI / 2, speed: 0, wait: 2 },
  { name: 'just put there, across 15 deg', slope: 15, heading: Math.PI / 2, speed: 0, wait: 0 },
  { name: 'stepping round, flat', slope: 0.5, heading: Math.PI, speed: 0, wait: 1, keys: { steer: 1 } },
  { name: 'stepping round, across 15 deg', slope: 15, heading: Math.PI / 2, speed: 0, wait: 0.5, keys: { steer: -1 } },
  { name: 'gliding 3 m/s', slope: 3, heading: Math.PI, speed: 3, wait: 1 },
  { name: 'gliding 12 m/s', slope: 12, heading: Math.PI, speed: 12, wait: 1 },
  { name: 'turning 12 m/s', slope: 12, heading: Math.PI, speed: 12, wait: 1, keys: { steer: 0.6 } },
];

console.log('press ms: presses without a jump (skis under 3 cm) of all, mean height of the skis, mean time to take-off from letting go');
for (const c of CASES) {
  const row: string[] = [];
  for (const frames of PRESS) {
    let none = 0;
    let falls = 0;
    let sum = 0;
    let late = 0;
    let flown = 0;
    for (let k = 0; k < PHASES; k++) {
      const sim = new SkierSim(plane({ slope: c.slope }), { params: { ski: 'allmountain' } });
      const input = Object.assign(neutralInput(), c.keys);
      input.assist = 0.7;
      const s = sim.state;
      sim.reset(0, -300, c.heading, c.speed);
      const wait = Math.round(c.wait / FRAME) + k * 2;
      for (let i = 0; i < wait; i++) sim.step(FRAME, input);
      let top = 0;
      let off = -1;
      let fell = false;
      for (let f = 0; f < frames + 75; f++) {
        input.jump = f < frames;
        sim.step(FRAME, input);
        const low = Math.min(...s.skis.map((q) => q.pos.y - sim.terrain.height(q.pos.x, q.pos.z)));
        if (s.mode === 'crash') { fell = true; break; }
        top = Math.max(top, low);
        if (off < 0 && low > 0.03) off = (f + 1 - frames) * FRAME;
      }
      if (fell) falls++;
      if (top < 0.03) none++;
      else {
        sum += top;
        late += off;
        flown++;
      }
    }
    row.push(`${String(Math.round(frames * FRAME * 1000)).padStart(5)}: ${String(none).padStart(2)}/${PHASES}  ${flown ? `${((100 * sum) / flown).toFixed(0).padStart(3)} cm  ${(late / flown).toFixed(2)} s` : ''}${falls ? `  ${falls} falls` : ''}`);
  }
  console.log(`${c.name}\n${row.join('\n')}`);
}
