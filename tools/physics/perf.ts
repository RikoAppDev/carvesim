/* k. Cost per 60 Hz frame and heap growth. Arguments: seconds to simulate (default 60). */
import { SkierSim, neutralInput } from '../../src/physics';
import { Terrain } from '../../src/world/terrain';
import { makeSyntheticResort } from '../../src/world/synthetic';
import { DEFAULT_SNOW } from '../../src/world/terrain';

const seconds = Number(process.argv[2] ?? 60);
const terrain = new Terrain(makeSyntheticResort({ slopeDeg: 14 }), DEFAULT_SNOW);
const input = neutralInput();

function measure(detail: 'full' | 'lite', count: number) {
  const sims = Array.from({ length: count }, () => new SkierSim(terrain, { detail }));
  const place = (i: number) => sims[i].reset((i % 10) * 3 - 15, -700 + (i % 7) * 5, Math.PI, 10);
  sims.forEach((_, i) => place(i));
  const frames = Math.round((seconds * 60) / Math.max(1, count / 4));
  const times: number[] = [];
  let resets = 0;
  const run = (n: number, keep: boolean) => {
    for (let k = 0; k < n; k++) {
      input.steer = Math.sin(k * 0.045);
      const t0 = performance.now();
      for (const s of sims) s.step(1 / 60, input);
      if (keep) times.push(performance.now() - t0);
      for (let i = 0; i < count; i++)
        if (sims[i].state.mode === 'crash' || sims[i].state.com.z > 700) {
          place(i);
          resets++;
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
  /* CPU time does not count the time in which other programs had the core. */
  console.log(`${detail} x${count}: ${((c1.user + c1.system) / 1000 / frames).toFixed(3)} ms of CPU per frame`);
  times.sort((a, b) => a - b);
  const q = (p: number) => times[Math.floor(p * (times.length - 1))].toFixed(3);
  console.log(
    `${detail} x${count}: median ${q(0.5)} ms, mean ${(times.reduce((a, b) => a + b, 0) / times.length).toFixed(3)} ms, p95 ${q(0.95)} ms per 60 Hz frame; ` +
      `heap ${((h1 - h0) / 1024).toFixed(0)} KiB over ${(frames / 60).toFixed(0)} s of ${count}, ${resets} resets`,
  );
}

measure('full', 1);
measure('lite', 40);
