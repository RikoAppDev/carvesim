import type { SkierState } from '../core/types';
import { DEFAULT_PARAMS, type SkierParams } from './params';

/** What the skier is able to do; the pilot has to know it to translate a wanted turn into a steering command. */
export type Technique = Pick<SkierParams, 'maxLean' | 'turnRate'>;

const known = new WeakMap<SkierState, Technique>();

export const register = (state: SkierState, t: Technique): void => void known.set(state, t);
export const techniqueOf = (state: SkierState): Technique => known.get(state) ?? DEFAULT_PARAMS;

/** Lean that full steering asks for: a slow skier cannot lean far without falling over. */
export function leanLimit(speed: number, t: Technique): number {
  const f = (speed - 0.8) / 11;
  return 0.16 + (t.maxLean - 0.16) * (f < 0 ? 0 : f > 1 ? 1 : f);
}

/** Lateral acceleration of the path at full steering, m/s2: limited by lean and by the turning rate of the legs. */
export function steerAccel(speed: number, gN: number, t: Technique): number {
  const a = gN * Math.tan(leanLimit(speed, t));
  const w = t.turnRate * Math.max(speed, 0.7);
  return ((a * w) / (a + w)) * 1.25;
}
