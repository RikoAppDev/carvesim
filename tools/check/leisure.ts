import type { Obstacles } from '../../src/game/obstacles';
import { across, LINE_LENGTH } from '../../src/game/spawns';
import { neutralInput, Pilot, SkierSim } from '../../src/physics';
import type { Terrain } from '../../src/world/terrain';

const DT = 1 / 120;

export interface Ride {
  /** Way over the ground, metres, and how much was asked for. */
  way: number;
  wanted: number;
  /** Largest distance from the line, metres. */
  off: number;
  /** Highest speed, m/s. */
  top: number;
  fell: boolean;
  /** First touch of rock or something solid. */
  contact: string | null;
}

/** A leisure skier who starts from standing and turns along a line, over its first LINE_LENGTH metres. */
export function ride(terrain: Terrain, obstacles: Obstacles, line: number[], length: number, seed: number): Ride {
  const sim = new SkierSim(terrain, { params: { ski: 'freeride' } });
  const pilot = new Pilot(line, { skill: 0.45, style: 'cruise', width: 6, seed });
  const input = neutralInput();
  const down = Math.atan2(line[8] - line[0], -(line[9] - line[1]));
  sim.reset(line[0], line[1], across(terrain, line[0], line[1], down + (seed % 2 ? 0.4 : -0.4)), 0);
  const q = sim.state;
  const r: Ride = { way: 0, wanted: Math.min(LINE_LENGTH, length - 12), off: 0, top: 0, fell: false, contact: null };
  let { x, z } = q.com;
  for (let t = 0; t < 180 && r.way < r.wanted; t += DT) {
    pilot.drive(q, terrain, input);
    input.assist = 0.9;
    sim.step(DT, input);
    r.way += Math.hypot(q.com.x - x, q.com.z - z);
    ({ x, z } = q.com);
    r.top = Math.max(r.top, q.speed);
    r.off = Math.max(r.off, distance(line, x, z));
    if (q.mode === 'crash') r.fell = true;
    const what = terrain.rock(x, z) >= 0.3 ? 'rock' : obstacles.query(x, z, 0.28) ? 'obstacle' : '';
    if (what) {
      r.contact = `${what} after ${r.way.toFixed(0)} m, ${distance(line, x, z).toFixed(1)} m off the line`;
      break;
    }
  }
  return r;
}

function distance(line: number[], x: number, z: number): number {
  let best = Infinity;
  for (let i = 0; i + 3 < line.length; i += 2) {
    const ex = line[i + 2] - line[i];
    const ez = line[i + 3] - line[i + 1];
    const t = Math.max(0, Math.min(1, ((x - line[i]) * ex + (z - line[i + 1]) * ez) / (ex * ex + ez * ez)));
    best = Math.min(best, Math.hypot(x - line[i] - t * ex, z - line[i + 1] - t * ez));
  }
  return best;
}
