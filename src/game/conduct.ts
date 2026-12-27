/**
 * Judges what skiers do to each other by the ten rules of conduct of the International Ski Federation, the way a
 * piste patrol would: who came from behind or above, who was too fast for the place, who set off without looking,
 * who stood where nobody could see them. Pure logic without the world, so that every case can be checked.
 */
export type Rule = 1 | 2 | 3 | 4 | 5 | 6 | 9 | 10;

export interface Party {
  x: number;
  y: number;
  z: number;
  vx: number;
  vz: number;
  /** Time since they last stood still, s; 0 while they stand. */
  under: number;
  /** Time for which they have been standing, s. */
  stood: number;
  /** Lies on the snow after an earlier fall. */
  down: boolean;
}

/** The place of an incident. */
export interface Place {
  /** Direction of the fall line, unit vector in plan, and the slope in degrees. */
  gx: number;
  gz: number;
  slope: number;
  /** Width of the piste, m. */
  width: number;
  /** Others within 50 m. */
  crowd: number;
  /** Distance from which somebody who comes from above sees the place, m. */
  sight: number;
}

export type Fault = 'first' | 'second' | 'both' | 'none';

export interface Verdict {
  fault: Fault;
  /** The rule that was broken, and by whom it had to be kept. */
  rule: Rule;
}

/** Below this speed somebody counts as standing, m/s. */
const STANDS = 1.2;
/** Time in which somebody who sets off still has to give way, s. */
const SETS_OFF = 4;
/** Deceleration of a skidding stop on a groomed slope, m/s2, and the time to notice and react, s. */
const STOP = 3.5;
const REACT = 1;

/**
 * Speed at which one can still stop within the way one sees, m/s. On a busy or narrow piste the way that counts is
 * the distance to the next person or the edge, not the horizon.
 */
export function safeSpeed(p: Place): number {
  const busy = p.crowd > 0 ? Math.max(12, 90 / Math.sqrt(p.crowd)) : 120;
  const narrow = Math.max(12, p.width * 2.4);
  const way = Math.max(8, Math.min(p.sight, busy, narrow));
  /* v t + v^2 / 2a = way; on a steep slope the skis brake less. */
  const a = Math.max(1.5, STOP - 0.05 * Math.max(0, p.slope - 10));
  return a * (Math.sqrt(REACT * REACT + (2 * way) / a) - REACT);
}

const speedOf = (p: Party): number => Math.hypot(p.vx, p.vz);

/** Who had to give way when `a` and `b` met or almost met. The order of the two does not matter. */
export function judge(a: Party, b: Party, place: Place): Verdict {
  const va = speedOf(a);
  const vb = speedOf(b);
  const standsA = a.down || va < STANDS;
  const standsB = b.down || vb < STANDS;
  if (standsA && standsB) return { fault: 'none', rule: 1 };
  if (standsA || standsB) {
    const still = standsA ? a : b;
    const mover = standsA ? 'second' : 'first';
    const speed = standsA ? vb : va;
    /* Nobody can stop for a person they cannot see; whoever has just fallen there did not choose the place. */
    const hidden = place.sight < speed * REACT + (speed * speed) / (2 * STOP);
    if (hidden && !still.down && still.stood > 3) return speed > safeSpeed(place) * 1.15 ? { fault: 'both', rule: 6 } : { fault: standsA ? 'first' : 'second', rule: 6 };
    return { fault: mover, rule: speed > safeSpeed(place) * 1.15 ? 2 : 3 };
  }

  /** How far each one is above the other on the slope, m. */
  const above = (a.x - b.x) * -place.gx + (a.z - b.z) * -place.gz;
  /* Whoever sets off has to look uphill first. */
  const startsA = a.under < SETS_OFF && va < vb;
  const startsB = b.under < SETS_OFF && vb < va;
  if (startsA !== startsB && (startsA ? above < 0.5 : above > -0.5)) return { fault: startsA ? 'first' : 'second', rule: 5 };

  /* Behind: the other one is in front of me while I am at their back. */
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const d = Math.hypot(dx, dz) || 1;
  const aheadOfA = (dx * a.vx + dz * a.vz) / (d * va);
  const aheadOfB = -(dx * b.vx + dz * b.vz) / (d * vb);
  const along = (a.vx * b.vx + a.vz * b.vz) / (va * vb);
  let fault: Fault = 'both';
  let rule: Rule = 1;
  if (along > 0.3 && aheadOfA - aheadOfB > 0.35 && va > vb * 0.9) fault = 'first';
  else if (along > 0.3 && aheadOfB - aheadOfA > 0.35 && vb > va * 0.9) fault = 'second';
  else if (Math.abs(above) > 1) fault = above > 0 ? 'first' : 'second';
  else if (along > 0.3 && Math.abs(va - vb) > 2) fault = va > vb ? 'first' : 'second';
  if (fault !== 'both') {
    const v = fault === 'first' ? va : vb;
    /* Side by side in the same direction is overtaking, everything else the choice of the track. */
    rule = v > safeSpeed(place) * 1.15 ? 2 : along > 0.7 && Math.abs(fault === 'first' ? aheadOfA : aheadOfB) < 0.75 ? 4 : 3;
  }
  return { fault, rule };
}

export type Harm = 'none' | 'light' | 'hurt' | 'badly';

/**
 * Harm to a person whose velocity changes by `dv` in a collision, m/s. 3.5 m/s is a fall from 0.6 m, after which most
 * people get up; 6 m/s one from 1.8 m, beyond the 5.4 m/s at which ski helmets are tested.
 */
export function harm(dv: number): Harm {
  return dv < 1.2 ? 'none' : dv < 3.5 ? 'light' : dv < 6 ? 'hurt' : 'badly';
}

/** Change of velocity of each of two equal bodies that meet with `closing` m/s and hardly spring back. */
export const change = (closing: number): number => 0.55 * closing;

export type Standing = 'clear' | 'warned' | 'withdrawn';
export type Offence = 'near' | 'collision' | 'left' | 'blind';

export interface Entry {
  what: Offence;
  rule: Rule;
  /** Relative speed, m/s. */
  speed: number;
  harm: Harm;
  /** Time of day of the session, s. */
  at: number;
}

export type Consequence = 'none' | 'note' | 'warning' | 'withdrawn';

/** Time of careful skiing that clears a warning, and in which near misses add up, s. */
export const CLEARS = 600;
const NEAR_MISSES = 3;
const NEAR_WINDOW = 300;

/** What the patrol knows about the player over the day. */
export class Conduct {
  standing: Standing = 'clear';
  readonly entries: Entry[] = [];
  /** Careful skiing since the last offence, s. */
  careful = 0;
  private time = 0;

  /** `skis` is true while the player is under way. Returns true when a warning has just been cleared. */
  update(dt: number, skis: boolean): boolean {
    this.time += dt;
    if (!skis || this.standing !== 'warned') return false;
    this.careful += dt;
    if (this.careful < CLEARS) return false;
    this.standing = 'clear';
    this.careful = 0;
    return true;
  }

  record(what: Offence, rule: Rule, speed: number, hurt: Harm = 'none'): Consequence {
    if (this.standing === 'withdrawn') return 'none';
    this.careful = 0;
    this.entries.push({ what, rule, speed, harm: hurt, at: this.time });
    if (what === 'blind') return 'note';
    if (what === 'near') {
      const recent = this.entries.filter((e) => e.what === 'near' && this.time - e.at < NEAR_WINDOW);
      if (recent.length < NEAR_MISSES) return 'note';
      /* They count once. */
      for (const e of recent) e.at = -Infinity;
    }
    this.standing = this.standing === 'warned' ? 'withdrawn' : 'warned';
    return this.standing === 'warned' ? 'warning' : 'withdrawn';
  }
}

/** What the player has to do at the place of an accident. */
export type Duty = 'stay' | 'return' | 'wait' | 'free' | 'left';

/** Distance at which one is still at the place of an accident, and beyond which one has left it, m. */
const AT = 25;
const GONE = 55;

/**
 * Rules 9 and 10: everybody who was involved stops, helps and stays until help is there. Where the player's own slide
 * ends is where the duty starts: from there they may not go on.
 */
export class Scene {
  duty: Duty = 'stay';
  /** The other person is looked after or back on their feet. */
  helped = false;
  time = 0;
  private limit = GONE;
  private landed = false;

  constructor(public x: number, public z: number, readonly harm: Harm) {}

  update(dt: number, x: number, z: number, down: boolean, speed: number): Duty {
    if (this.duty === 'free' || this.duty === 'left') return this.duty;
    this.time += dt;
    const d = Math.hypot(x - this.x, z - this.z);
    if (!this.landed) {
      this.limit = Math.max(GONE, d + AT);
      /* Nobody stops at once: they have the time of a normal stop. */
      if (!down && (speed < 1.5 || this.time > 6)) this.landed = true;
      return this.helped && !down ? (this.duty = 'free') : (this.duty = 'stay');
    }
    if (this.helped) return (this.duty = 'free');
    if (d > this.limit) return (this.duty = 'left');
    return (this.duty = down || speed < 1.5 ? 'wait' : d > Math.max(AT, this.limit - AT) ? 'return' : 'stay');
  }
}

/** Speed across something hard that corresponds to the shock test of ski helmets (EN 1077, 1.5 m drop), m/s. */
export const HARD = 5.42;

/** Height of a fall that ends with the same speed, m. */
export const dropOf = (v: number): number => (v * v) / (2 * 9.81);
