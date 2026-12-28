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
  /** Angle from the direction of travel to the way off, positive to the right. */
  turn: number;
  /** World heading in which the skier leaves the ramp. */
  heading: number;
  /** Where the look ahead ends: distance on the way and place. */
  run: number;
  x: number;
  z: number;
  /** Slowest and fastest speed between FROM and FAR without a key, m/s. */
  low: number;
  high: number;
  /** Least distance to anything solid on that stretch, metres. */
  room: number;
}

export interface Ramp {
  /** Place of the skier when he stands up and direction of travel. */
  x: number;
  z: number;
  heading: number;
  /** Speed of the carrier, and the one to which the skier brings himself when he stands up. */
  speed: number;
  end: number;
  ground: (x: number, z: number) => number;
  /** Distance to the next solid thing, at most about 3 m. */
  room: (x: number, z: number) => number;
  /** True where carriers pass, or `more` metres beside them. */
  strip: (x: number, z: number, more?: number) => boolean;
  /** True where another carrier is `t` seconds after he has stood up. */
  meets?: (x: number, z: number, t: number) => boolean;
  /** Planned way to the piste, x, z pairs about a metre apart. */
  way?: ArrayLike<number>;
}

/** Stretch on which a skier who does nothing glides at an easy pace: metres from the place where he stands up. */
export const FROM = 2;
export const FAR = 17;
/** Free width on either side of the way off, metres, and the speeds aimed at on it, m/s: 4 to 15 km/h with something to spare. */
export const FREE = 1.5;
const SLOW = 1.35;
const FAST = 3.8;
/** Share of the time that somebody needs who pushes with the poles. */
const SOONER = 0.7;
/** Slope across the skis that a beginner does not notice. */
const TILT = 0.09;

/** Speed of the skier when the carrier lets go. */
export const pushOff = (carrier: number) => Math.max(PUSH, Math.min(2.9, carrier));
/** The same at the end of a belt, which nobody pushes off. */
export const STEP_OFF = 1.6;

function beside(way: ArrayLike<number> | undefined, x: number, z: number): number {
  if (!way || way.length < 4) return 0;
  let d = Infinity;
  for (let i = 0; i + 1 < way.length; i += 2) d = Math.min(d, hypot2(way[i] - x, way[i + 1] - z));
  return d;
}

/**
 * Finds the direction in which a skier glides off the ramp: past the turning carriers, clear of everything solid and along
 * the planned way, at an easy pace without a key. Glides every direction to its end, with the friction of skis on snow and
 * the slope of the ground. `short`: the skier is helped off and only has to get out of the way by the shortest free way.
 */
export function leaveRamp(r: Ramp, short = false): Leave {
  let best: Leave | null = null;
  let least = Infinity;
  const end = short ? SLIP : r.end;
  const dt = 0.1;
  for (let k = -18; k <= 26; k++) {
    const turn = (k * 5 * Math.PI) / 180;
    let x = r.x;
    let z = r.z;
    let v = r.speed;
    let run = 0;
    let room = 3;
    let near = 3;
    let inStrip = 0;
    let crossed = 0;
    let passed = 0;
    let met = 0;
    let h = r.heading;
    let y = r.ground(x, z);
    let steep = 0;
    let tilt = 0;
    let low = 9;
    let high = 0;
    let off = 0;
    let t = 0;
    const led = Math.max(RISE, Math.abs(turn) / TURN);
    for (; t < 20; t += dt) {
      const f = Math.min(1, t / led);
      h = r.heading + turn * f;
      const ds = Math.max(0.04, v * dt);
      const was = run;
      x += Math.sin(h) * ds;
      z -= Math.cos(h) * ds;
      const y1 = r.ground(x, z);
      const slope = (y - y1) / ds;
      y = y1;
      run += ds;
      if (t < led) v += (end - v) * Math.min(1, dt / Math.max(dt, RISE - t));
      else if (!short) v += (slope - MU) * G * dt;
      if (run > 0.8) near = Math.min(near, r.room(x, z));
      inStrip = r.strip(x, z, ASIDE) ? inStrip + dt : 0;
      if (inStrip) {
        crossed = run;
        passed += dt;
        // Whoever pushes on is there sooner, and then the carrier ahead is still near.
        if (r.meets?.(x, z, t)) met = 1;
        else if (run > 3 && r.meets?.(x, z, t * SOONER)) met = Math.max(met, 0.2);
      }
      if (run <= FAR) {
        room = near;
        steep = Math.max(steep, Math.abs(slope));
        tilt = Math.max(tilt, Math.abs(r.ground(x + Math.cos(h) * 0.6, z + Math.sin(h) * 0.6) - r.ground(x - Math.cos(h) * 0.6, z - Math.sin(h) * 0.6)) / 1.2);
        if (run >= FROM) {
          low = Math.min(low, v);
          high = Math.max(high, v);
        }
      }
      for (const d of [6, 12, FAR]) if (was < d && run >= d) off += beside(r.way, x, z) * 0.4;
      if (short && run > crossed + 2) v = 0;
      if (v <= 0.05 || near < 0.35 || run > 26) break;
    }
    if (run < FAR) low = 0;
    let cost = Math.max(0, steep - 0.2) * 60 + Math.max(0, tilt - TILT) * 120 + (inStrip > 0 ? 40 : 0);
    if (short) cost += crossed * 2 + beside(r.way, x, z) * 0.5 + Math.max(0, 1.1 - near) * 40;
    else
      cost +=
        Math.abs(turn) * 0.8 + Math.max(0, Math.abs(turn) - 0.9) * 12 + off + passed * 0.5 + met * 60 + Math.max(0, FREE - room) * 30 + Math.max(0, 1 - near) * 10 + Math.max(0, FAR - run) * 1.5 +
        Math.max(0, SLOW - low) * 14 + Math.max(0, high - FAST) * 25 + Math.max(0, v - 5) * 3;
    if (cost < least) {
      least = cost;
      best = { turn, heading: r.heading + turn, run, x, z, low, high, room };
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
