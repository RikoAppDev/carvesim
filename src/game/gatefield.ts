import type { TerrainSampler } from '../core/types';
import { gateMap, GateRun } from '../physics/gaterun';
import type { CourseSetup } from './gates';
import { startOf } from './race';

/** Way from the finish line to the place of rest, m. */
const OUT = { slalom: 24, giant: 42 };
/** Places behind the finish, to the right of the course line, and how far before the others, m. The middle stays free for the player. */
const LANES = [-5.2, 5.2, -2.9, 2.9, -2.9];
const ROW = [0, 0, 0, 0, 5];
/** Steps wide enough that neither a start place nor a small fault turns the order round. */
const SKILL = [0.98, 0.875, 0.72, 0.62, 0.44];

/**
 * The runs of the opponents in a slalom or giant slalom, best first; `seed` makes another field. They stand ready at the
 * start; the rest of the solution takes some rounds of `refine`.
 */
export function gateField(setup: CourseSetup, terrain: TerrainSampler, count: number, seed: number): GateRun[] {
  const ski = setup.course.discipline === 'SL' ? 'slalom' : 'giant';
  const map = gateMap(setup.course.line, setup.gates, ski, OUT[ski]);
  const runs: GateRun[] = [];
  for (let i = 0; i < Math.min(count, SKILL.length); i++) {
    runs.push(new GateRun(map, terrain, { ski, skill: SKILL[i], seed: seed * 31 + i, start: startLane(i), finish: LANES[i], out: OUT[ski] - ROW[i], ahead: runs[i - 1], lead: startOf(1, 2) - startOf(0, 2) }));
  }
  return runs;
}

/** Place of the i-th starter beside the start of the player, to the right, m. */
export const startLane = (i: number): number => (i % 2 ? 1 : -1) * (2.2 + 1.8 * Math.floor(i / 2));
