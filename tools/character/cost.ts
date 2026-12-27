/* Time of the pose solver per skier and frame, and garbage it leaves: node tools/physics/run.mjs ../character/cost [scene ...] */
import { PoseSolver } from '../../src/character/solver';
import type { SkierState } from '../../src/core/types';
import { parseArgs } from '../physics/world';
import { SCENES } from './scenes';

const { words } = parseArgs(process.argv.slice(2));
const opts: Record<string, Parameters<(typeof SCENES)[string]>[0]> = {
  push: {}, glide: { slope: 8, speed: 8 }, turns: { slope: 14, speed: 12 }, tuck: { slope: 12, speed: 14 }, stand: {}, side: { slope: 20, heading: 90, side: -1 } as object,
  herringbone: { slope: 14 }, walk: { slope: 15, side: 0 } as object, change: {}, queue: { speed: 0.6 }, chair: {}, cabin: {},
};
const names = words.length ? words : Object.keys(opts).filter((k) => k in SCENES);
const gc = (globalThis as { gc?: () => void }).gc;
console.log('scene           player µs  far skier µs  ground calls  garbage bytes per frame');
for (const name of names) {
  const scene = SCENES[name](opts[name] ?? {}), frames: SkierState[] = [];
  for (let k = 0; k < 480; k++) {
    scene.step(1 / 60);
    frames.push(structuredClone(scene.state));
  }
  const run = (full: boolean, rounds: number, ground: ((x: number, z: number) => number) | null) => {
    const q = new PoseSolver(3), t: number[] = [];
    q.ground = ground;
    for (let r = 0; r < rounds; r++) {
      q.reset();
      const a = performance.now();
      for (const s of frames) {
        const l = (s as { lift?: { seat: unknown } | null }).lift;
        if (l) (q as unknown as { follow?: (l: unknown) => void }).follow?.(l);
        q.update(s, 1 / 60, null, full);
      }
      t.push(((performance.now() - a) / frames.length) * 1000);
    }
    return t.sort((a, b) => a - b)[Math.floor(t.length / 4)];
  };
  run(true, 12, null);
  const full = run(true, 24, null), far = run(false, 24, null);
  let calls = 0;
  run(true, 1, (x, z) => (calls++, scene.ground(x, z)));
  let bytes = NaN;
  if (gc) {
    const q = new PoseSolver(3);
    for (const s of frames) q.update(s, 1 / 60);
    gc();
    const was = process.memoryUsage().heapUsed;
    for (let r = 0; r < 4; r++) for (const s of frames) q.update(s, 1 / 60);
    bytes = (process.memoryUsage().heapUsed - was) / frames.length / 4;
  }
  console.log(name.padEnd(14), full.toFixed(1).padStart(8), far.toFixed(1).padStart(12), (calls / frames.length).toFixed(1).padStart(13), bytes.toFixed(0).padStart(12));
}
