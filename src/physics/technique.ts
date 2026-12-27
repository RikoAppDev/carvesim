import type { SkierState } from '../core/types';
import { DEFAULT_PARAMS, type SkierParams } from './params';

/** What the skier is able to do; the pilot has to know it to translate a wanted turn into a steering command. */
export type Technique = Pick<SkierParams, 'ski' | 'maxLean' | 'turnRate' | 'carveFrom' | 'swingTo' | 'swingLean'>;

const known = new WeakMap<SkierState, Technique>();

export const register = (state: SkierState, t: Technique): void => void known.set(state, t);
export const techniqueOf = (state: SkierState): Technique => known.get(state) ?? DEFAULT_PARAMS;

const sat = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

/** Largest lean in a steered short turn, rad, and the speed at which the skier dares it, m/s. */
const STEER_LEAN = 0.76;
const STEER_FULL = 6.4;
/** Fastest turning of the path in a steered turn, rad/s. */
const STEER_RATE = 2.3;

/**
 * Share of the steered technique: slow turns are made by turning the legs with a controlled skid, tighter than the
 * sidecut carves; fast ones run on the edges. `quick` is the share of short swings, which stay steered longer.
 */
export function steered(speed: number, t: Technique, quick = 0): number {
  const x = sat((t.carveFrom + (t.swingTo - t.carveFrom) * quick - speed) / 2.4);
  return x * x * (3 - 2 * x);
}

/** Lean of a carved turn at full steering: a slow skier cannot lean far without falling over. */
function carveLean(speed: number, t: Technique): number {
  return 0.16 + (t.maxLean - 0.16) * sat((speed - 0.8) / 11);
}

/** `help` is the balance help, 0..1: with little of it the skier has to stay closer to the skis. */
function steerLean(speed: number, help: number): number {
  return 0.16 + (STEER_LEAN - 0.28 * (1 - help) - 0.16) * sat((speed - 0.8) / (STEER_FULL - 0.8));
}

/** Lean that full steering asks for. */
export function leanLimit(speed: number, t: Technique, quick = 0, help = 1): number {
  const c = carveLean(speed, t);
  return c + (Math.max(steerLean(speed, help), swingLean(c, t, quick)) - c) * steered(speed, t, quick);
}

/** Share of the carving lean that is left in short swings: long skis cannot come back from a deep one in time. */
const swingLean = (carve: number, t: Technique, quick: number): number => carve + (Math.min(carve, t.swingLean) - carve) * quick;

/** Lateral acceleration of the path at full steering, m/s2: limited by lean and by the turning rate of the legs. */
export function steerAccel(speed: number, gN: number, t: Technique, quick = 0, help = 1): number {
  const v = Math.max(speed, 0.7);
  const c = carveLean(speed, t);
  const w = t.turnRate * v;
  const edged = (lean: number) => ((gN * Math.tan(lean) * w) / (gN * Math.tan(lean) + w)) * 1.25;
  const carved = edged(c);
  const s = steered(speed, t, quick);
  if (s <= 0) return carved;
  const b = gN * Math.tan(steerLean(speed, help));
  const q = b / (STEER_RATE * v);
  return carved + (Math.max(b / Math.cbrt(1 + q * q * q), edged(swingLean(c, t, quick))) - carved) * s;
}

/**
 * Angle between skis and path with which a turn holds the speed, rad: the snow force across the skis then has a part
 * against the travel that takes out `surplus`, the acceleration gravity still gives along the path.
 */
export function skidFor(surplus: number, lateral: number): number {
  return Math.asin(Math.min(0.78, Math.max(0, surplus) / Math.max(3.2, Math.abs(lateral))));
}
