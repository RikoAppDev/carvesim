/* Jumps as the player feels them: how far the legs bend for a press and how high that goes, how long the skis take to leave the snow after letting go, and a tap followed by a long press. */
import { SkierSim, neutralInput } from '../../src/physics';
import type { ControlInput } from '../../src/core/types';
import { plane } from './lab';

const FRAME = 1 / 60;
const PHASES = 30;

interface Case { name: string; slope: number; heading: number; speed: number; keys?: Partial<ControlInput> }

const CASES: Case[] = [
  { name: 'standing, flat', slope: 0.5, heading: Math.PI, speed: 0 },
  { name: 'standing across 15 deg', slope: 15, heading: Math.PI / 2, speed: 0 },
  { name: 'stepping round, flat', slope: 0.5, heading: Math.PI, speed: 0, keys: { steer: 1 } },
  { name: 'stepping round, across 15 deg', slope: 15, heading: Math.PI / 2, speed: 0, keys: { steer: -1 } },
  { name: 'side steps up, across 15 deg', slope: 15, heading: Math.PI / 2, speed: 0, keys: { brake: 1 } },
  { name: 'gliding 12 m/s', slope: 12, heading: Math.PI, speed: 12 },
];

function start(c: Case, k: number) {
  const sim = new SkierSim(plane({ slope: c.slope }), { params: { ski: 'allmountain' } });
  const input = Object.assign(neutralInput(), { assist: 0.7 }, c.keys);
  sim.reset(0, -300, c.heading, c.speed);
  for (let i = 0; i < 70 + k * 2; i++) sim.step(FRAME, input);
  const s = sim.state;
  const gap = () => Math.min(...s.skis.map((q) => q.pos.y - sim.terrain.height(q.pos.x, q.pos.z)));
  const height = () => {
    const [a, b] = s.skis;
    return Math.hypot(s.com.x - (a.pos.x + b.pos.x) / 2, s.com.y - (a.pos.y + b.pos.y) / 2, s.com.z - (a.pos.z + b.pos.z) / 2);
  };
  return { sim, input, gap, height };
}

const mean = (a: number[]) => a.reduce((x, y) => x + y, 0) / Math.max(1, a.length);

console.log('press ms: bend of the legs when they begin to push, cm | skis over the snow, cm | from letting go to the air, s: mean, longest | left the snow while the key was held');
for (const c of CASES) {
  console.log(c.name);
  for (const frames of [2, 6, 12, 18, 30, 60]) {
    const bend: number[] = [], top: number[] = [], late: number[] = [];
    let early = 0;
    for (let k = 0; k < PHASES; k++) {
      const { sim, input, gap, height } = start(c, k);
      const tall = height();
      let low = tall, high = 0, off = -1;
      for (let f = 0; f < frames + 80; f++) {
        input.jump = f < frames;
        sim.step(FRAME, input);
        if (off < 0) low = Math.min(low, height());
        const g = gap();
        if (g > 0.03 && off < 0) {
          off = f + 1 - frames;
          if (off <= 0) early++;
        }
        high = Math.max(high, g);
      }
      if (off < 0) continue;
      bend.push(tall - low);
      top.push(high);
      late.push(off * FRAME);
    }
    console.log(`${String(Math.round(frames * FRAME * 1000)).padStart(5)}: ${(100 * mean(bend)).toFixed(0).padStart(3)} | ${(100 * mean(top)).toFixed(0).padStart(3)} | ${mean(late).toFixed(2)} ${Math.max(...late).toFixed(2)} | ${early} of ${PHASES}, no jump ${PHASES - top.length}`);
  }
}

console.log('\ntap of 50 ms, pause, then a press of 0.8 s: take-offs while the second press is held, by the time since the tap was let go');
for (const c of CASES) {
  const row: string[] = [];
  for (const pause of [3, 8, 14, 22, 32]) {
    let held = 0, latest = 0, second = 0;
    for (let k = 0; k < PHASES; k++) {
      const { sim, input, gap } = start(c, k);
      let air = false, after = false;
      for (let f = 0; f < 3 + pause + 48 + 70; f++) {
        const on = f >= 3 + pause && f < 3 + pause + 48;
        input.jump = f < 3 || on;
        sim.step(FRAME, input);
        const up = gap() > 0.03;
        if (up && !air) {
          if (on) {
            held++;
            latest = Math.max(latest, (f + 1 - 3) * FRAME);
          } else if (f >= 3 + pause + 48) after = true;
        }
        air = up;
      }
      if (after) second++;
    }
    row.push(`${Math.round(pause * FRAME * 1000)} ms: ${held} held${held ? ` (latest ${latest.toFixed(2)} s)` : ''}, ${second}/${PHASES} on letting go`);
  }
  console.log(`${c.name}\n  ${row.join('\n  ')}`);
}
