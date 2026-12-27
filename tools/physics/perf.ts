/*
 * k. Cost per 60 Hz frame and heap growth. Arguments: seconds to simulate (default 60), then the scenarios to run.
 * Every scenario prints the mean speed, because a skier who stands costs less than one who skis. The first round only warms
 * up the compiler.
 */
import { SkierSim, neutralInput } from '../../src/physics';
import { plane, softPlane } from './lab';

const seconds = Number(process.argv[2] ?? 60);
const only = process.argv.slice(3);
const SCENES = {
  piste: { slope: 14, soft: false, steer: 0.3 },
  steep: { slope: 25, soft: false, steer: 1 },
  powder: { slope: 25, soft: true, steer: 0.4 },
  stuck: { slope: 5, soft: true, steer: 0.3 },
};

function measure(scene: keyof typeof SCENES, detail: 'full' | 'lite', count: number, print: boolean) {
  const o = SCENES[scene];
  const terrain = o.soft ? softPlane(o.slope, 'powder') : plane({ slope: o.slope });
  const input = neutralInput();
  const sims = Array.from({ length: count }, () => new SkierSim(terrain, { detail }));
  const place = (i: number) => sims[i].reset((i % 10) * 3 - 15, -500 + (i % 7) * 5, Math.PI, 12);
  sims.forEach((_, i) => place(i));
  const frames = Math.round((seconds * 60) / Math.max(1, count / 4));
  const times: number[] = [];
  let resets = 0, sum = 0, rows = 0;
  const run = (n: number, keep: boolean) => {
    for (let k = 0; k < n; k++) {
      input.steer = o.steer * Math.sin(k * 0.045);
      const t0 = performance.now();
      for (const s of sims) s.step(1 / 60, input);
      if (keep) times.push(performance.now() - t0);
      for (let i = 0; i < count; i++) {
        const s = sims[i].state;
        if (keep) {
          sum += s.speed;
          rows++;
        }
        if (s.mode === 'crash' || s.com.z > 450) {
          place(i);
          resets++;
        }
      }
    }
  };
  run(600, false);
  const gc = (globalThis as { gc?: () => void }).gc;
  gc?.();
  const h0 = process.memoryUsage().heapUsed;
  const c0 = process.cpuUsage();
  run(frames, true);
  const c1 = process.cpuUsage(c0);
  const h1 = process.memoryUsage().heapUsed;
  times.sort((a, b) => a - b);
  const q = (p: number) => times[Math.floor(p * (times.length - 1))].toFixed(3);
  /* CPU time does not count the time in which other programs had the core. */
  if (print) console.log(
    `${scene} ${detail} x${count}: ${((c1.user + c1.system) / 1000 / frames).toFixed(3)} ms of CPU per 60 Hz frame, median ${q(0.5)}, p95 ${q(0.95)}; ` +
      `mean speed ${((sum / rows) * 3.6).toFixed(0)} km/h, ${resets} resets, heap ${((h1 - h0) / 1024).toFixed(0)} KiB over ${(frames / 60).toFixed(0)} s`,
  );
}

for (const print of [false, true])
  for (const s of Object.keys(SCENES) as (keyof typeof SCENES)[]) {
    if (only.length && !only.includes(s)) continue;
    measure(s, 'full', 1, print);
    measure(s, 'lite', 40, print);
  }
