import { hypot2 } from './hypot';
/** Speed over ground after standing up, m/s, and the time in which the carrier pushes the skier to it, seconds. */
export const PUSH = 2.1;
export const RISE = 0.7;
/** Speed at which somebody is helped off, m/s, and how far beside the carriers he is out of the way, metres. */
export const SLIP = 1.5;
export const ASIDE = 0.8;
/** Fastest turn while the skier is led off the ramp, rad/s. */
export const TURN = 1.7;
/** Waxed base on groomed snow; the same as the physics uses on a cold day. */
const MU = 0.035;
const G = 9.81;

export interface Leave {
  /** Angle from the direction of travel to the way off, positive to the outside. */
  turn: number;
  /** World heading in which the skier leaves the ramp. */
  heading: number;
  /** Where he comes to rest without a key: distance on the way, slope along the skis there. */
  run: number;
  slope: number;
  x: number;
  z: number;
  /** True when he stops by himself on the levelled snow. */
  rests: boolean;
}

export interface Ramp {
  /** Place of the skier when he stands up, direction of travel, side of the way out (+1 right). */
  x: number;
  z: number;
  heading: number;
  out: 1 | -1;
  /** Free to leave to either side: nothing comes back beside the skier. */
  both?: boolean;
  /** Speed of the carrier. */
  speed: number;
  ground: (x: number, z: number) => number;
  /** Distance to the next solid thing, at most about 2 m. */
  room: (x: number, z: number) => number;
  /** True where carriers pass, or `more` metres beside them. */
  strip: (x: number, z: number, more?: number) => boolean;
}

/** Speed of the skier when the carrier lets go. */
export const pushOff = (carrier: number) => Math.max(PUSH, Math.min(2.4, carrier));

/**
 * Finds the direction in which a skier glides off the ramp and comes to rest out of the way of the next carrier: glides
 * every direction to its end, with the friction of skis on snow and the slope of the ground. `short`: the skier is
 * helped off and only has to get out of the way by the shortest free way.
 */
export function leaveRamp(r: Ramp, short = false): Leave {
  let best: Leave | null = null;
  let least = Infinity;
  const end = short ? SLIP : pushOff(r.speed);
  const dt = 0.1;
  for (let k = r.both ? -18 : -3; k <= (r.both ? 18 : 26); k++) {
    const turn = (k * 5 * Math.PI) / 180;
    let x = r.x;
    let z = r.z;
    let v = r.speed;
    let run = 0;
    let slope = 0;
    let room = 2;
    let inStrip = 0;
    let crossed = 0;
    let h = r.heading;
    let y = r.ground(x, z);
    let steep = 0;
    let t = 0;
    const led = Math.max(RISE, Math.abs(turn) / TURN);
    for (; t < 14; t += dt) {
      const f = Math.min(1, t / led);
      h = r.heading + r.out * turn * f;
      const ds = Math.max(0.04, v * dt);
      x += Math.sin(h) * ds;
      z -= Math.cos(h) * ds;
      const y1 = r.ground(x, z);
      slope = (y - y1) / ds;
      y = y1;
      run += ds;
      steep = Math.max(steep, Math.abs(slope));
      if (t < led) v += (end - v) * Math.min(1, dt / Math.max(dt, RISE - t));
      else if (!short) v += (slope - MU) * G * dt;
      if (run > 0.8) room = Math.min(room, r.room(x, z));
      inStrip = r.strip(x, z, short ? ASIDE : undefined) ? inStrip + dt : 0;
      if (inStrip) crossed = run;
      if (short && run > crossed + 2) v = 0;
      if (v <= 0.05 || room < 0.35 || run > 24) break;
    }
    // Flat enough all around: a skier who turns or shifts a little must not start to slide.
    const gx = (r.ground(x + 1, z) - r.ground(x - 1, z)) / 2;
    const gz = (r.ground(x, z + 1) - r.ground(x, z - 1)) / 2;
    const on = y - r.ground(x + Math.sin(h) * 1.5, z - Math.cos(h) * 1.5);
    const rests = v <= 0.05 && Math.max(slope, on / 1.5) < MU - 0.01;
    const cost =
      (short ? crossed * 2 : Math.abs(turn) * 1.2 + Math.abs(run - 7) * 0.25) + (turn < 0 && !r.both ? 1 : 0) + (rests ? 0 : 60) + Math.max(0, hypot2(gx, gz) - 0.03) * 60 + (inStrip > 0 ? 40 : 0) + Math.max(0, 1.1 - room) * 40 + Math.max(0, steep - 0.12) * 60 +
      (rests ? 0 : Math.max(0, run - 6) * 4);
    if (cost < least) {
      least = cost;
      best = { turn, heading: r.heading + r.out * turn, run, slope, x, z, rests };
    }
  }
  return best!;
}

/** Heading across the slope at a point that is nearest to `h`; `h` itself where the ground is flat. */
export function across(ground: (x: number, z: number) => number, x: number, z: number, h: number): number {
  const gx = (ground(x + 1, z) - ground(x - 1, z)) / 2;
  const gz = (ground(x, z + 1) - ground(x, z - 1)) / 2;
  const g = hypot2(gx, gz);
  if (g < 0.025) return h;
  const down = Math.atan2(-gx, gz);
  const a = Math.atan2(Math.sin(h - down), Math.cos(h - down));
  return down + (a >= 0 ? Math.PI / 2 : -Math.PI / 2);
}
