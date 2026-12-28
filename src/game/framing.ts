import { SOON } from './occluders';
import { Spring } from './spring';

const DEG = Math.PI / 180;
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

/** What the camera asks about its surroundings. */
export interface Blockers {
  /** Free share of the way of a ball of radius `r`, now or at a later moment of `SOON`. Without `nets` it passes through them. */
  free(ax: number, ay: number, az: number, bx: number, by: number, bz: number, r: number, when?: number, nets?: boolean): number;
  /** Distance of a point from the nearest solid, up to `most`. */
  gap(x: number, y: number, z: number, most: number): number;
}

/** The view as it would be without anything in the way. */
export interface Shot {
  /** Chest of the skier, and how fast he moves. */
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  /** Compass direction of the view, and distance and height of the camera. */
  yaw: number;
  dist: number;
  height: number;
  /** He lies; he lies, stands or walks: nobody steers by this picture. */
  down: boolean;
  slow: boolean;
  /** The player holds the view: it is not turned, only brought nearer. */
  held: boolean;
}

/** Ball around the camera that has to fit through: it holds the corners of the picture at the near plane, m. */
export const BALL = 0.3;
/** Nearest place of the camera, m. */
export const NEAREST = 2.42;
/** Room that the camera needs around it, m. */
const TOUCH = 0.26;
/** Directions that are looked at all round, and those from high up. */
const RING = 24;
const HIGH = 12;
const ALL = RING + HIGH;
const STEP = (2 * Math.PI) / RING;
/** Directions looked at anew per picture. */
const EACH = 6;
/** The view from high up: elevation, distance, m, and what it costs more than a level one. */
const STEEP = 62 * DEG;
const ABOVE = 3.9;
const CRANE = 0.9;
/** What a view through a net costs once nets thin out. */
const VEIL = 1;
/** Weight of an obstacle by the moment at which it is in the way. */
const WEIGHT = [1, 1, 0.6] as const;
/** Cost of a view that is blocked. */
const WALL = 4;
/** Cost of each blocked direction on the way: the camera does not swing through a net, it waits for a cut. */
const ACROSS = 16;
const OVER = 4;
/** Lead that a new direction needs over the present one. */
const BETTER = 0.6;
/** Time for which a choice stands unless it is blocked, s. */
const HOLD = 0.4;
/** Fastest turn of the camera, rad/s. */
export const PACE = 105 * DEG;
/** Turn of a camera that nothing hurries, rad/s. */
const CALM = 65 * DEG;
/** Seconds that the skier may be lost before the picture cuts, and between two cuts. */
const LOST = 0.16;
const APART = 1.2;

/**
 * Keeps the skier in sight. The camera asks for every direction round him what stands in the way now and in the next moments. It
 * swings to an open side before something comes between, comes nearer in front of what it cannot avoid, and cuts to a clear
 * view when the skier is lost all the same. Without an obstacle it changes nothing.
 */
export class Framing {
  /** Turn away from the direction of the shot, rad. */
  readonly turn = new Spring(0);
  /** 1: the view from high up. */
  readonly rise = new Spring(0);
  /** Share of the distance at which the camera stands. */
  readonly near = new Spring(1);
  /** How much higher it stands to look over something close behind him, m. */
  readonly over = new Spring(0);
  /** The picture has jumped in this step. */
  cut = false;
  /** Metres of branches between two places. */
  branches: ((ax: number, az: number, bx: number, bz: number) => number) | null = null;

  /** Compass direction that is held, null for the one of the shot, and whether from high up. */
  private dir: number | null = null;
  private high = false;
  private readonly cost = new Float64Array(ALL);
  private readonly wall = new Uint8Array(ALL);
  private next = 0;
  /** Views that are up to date. */
  private known = 0;
  private calm = 9;
  private lost = 0;
  private since = 9;
  private fresh = true;
  private shut = false;
  /** There is no view without a net in between: he is seen through one, which thins out. */
  private veiled = false;
  private stuck = 0;
  /** Time since the last choice, s. */
  private held = 9;
  /** Direction of the shot in the last picture. */
  private was = 0;

  constructor(
    private readonly around: Blockers,
    private readonly height: (x: number, z: number) => number,
  ) {}

  /** The next picture is the first one of a new view. */
  reset(): void {
    this.turn.set(0);
    this.rise.set(0);
    this.near.set(1);
    this.over.set(0);
    this.dir = null;
    this.high = false;
    this.known = 0;
    this.calm = this.since = 9;
    this.lost = this.stuck = 0;
    this.veiled = false;
    this.fresh = true;
  }

  /** Gives the turn to somebody else, who goes on from there. */
  yield(): number {
    const turn = this.turn.x;
    this.turn.set(0);
    this.dir = null;
    this.high = false;
    return turn;
  }

  /** Cost of a view: what is in the way, now and soon. Sets `shut` when it is blocked now. */
  private see(s: Shot, yaw: number, high: boolean): number {
    const { around, height } = this;
    const sx = Math.sin(yaw);
    const sz = -Math.cos(yaw);
    let flat = Math.cos(STEEP) * ABOVE;
    let ey = Math.sin(STEEP) * ABOVE;
    if (!high) {
      const pitch = Math.atan2(height(s.x + sx * 10, s.z + sz * 10) - height(s.x - sx * 6, s.z - sz * 6), 16);
      flat = Math.cos(pitch) * s.dist;
      ey = -Math.sin(pitch) * s.dist + s.height;
    }
    const ex = -sx * flat;
    const ez = -sz * flat;
    ey = Math.max(ey, height(s.x + ex, s.z + ez) + 0.55 - s.y);
    const far = Math.hypot(ex, ey, ez);
    let sum = 0;
    this.shut = false;
    for (let k = 0; k < SOON.length; k++) {
      const x = s.x + s.vx * SOON[k];
      const y = s.y + s.vy * SOON[k];
      const z = s.z + s.vz * SOON[k];
      const free = around.free(x, y, z, x + ex, y + ey, z + ez, BALL, k, !this.veiled);
      if (this.veiled && k === 0 && around.free(x, y, z, x + ex, y + ey, z + ez, BALL, k) < free) sum += VEIL;
      if (free >= 1) continue;
      const tight = free * far < NEAREST + 0.2;
      if (k === 0) this.shut = tight;
      sum += WEIGHT[k] * (tight ? WALL : 0.4 + 1.6 * (1 - free));
    }
    if (s.slow && this.branches) sum += Math.min(WALL, 0.8 * this.branches(s.x, s.z, s.x + ex, s.z + ez));
    return sum;
  }

  /** Looks at the next views of the ring. */
  private survey(s: Shot, n: number): void {
    for (; n > 0; n--) {
      const i = this.next;
      this.next = (i + 1) % ALL;
      this.cost[i] = this.see(s, yawOf(i), i >= RING);
      this.wall[i] = this.shut ? 1 : 0;
      this.known = Math.min(ALL, this.known + 1);
    }
  }

  /** Blocked directions that lie between two on the short way. */
  private between(from: number, to: number): number {
    const way = wrap(to - from);
    const n = Math.floor(Math.abs(way) / STEP);
    let walls = 0;
    for (let k = 1; k < n; k++) walls += this.wall[index(from + Math.sign(way) * k * STEP)];
    return walls;
  }

  /** What a view costs by itself: away from the shot, from where the camera is now, and from high up. */
  private way(s: Shot, yaw: number, high: boolean, now: number): number {
    const off = Math.abs(wrap(yaw - s.yaw));
    /* Whoever stands is about to ski on and wants to see where. */
    const ahead = s.down ? 0 : 2 * Math.max(0, off - 1.1);
    return (s.slow ? 0.35 : 0.8) * off + ahead + 0.3 * Math.abs(wrap(yaw - now)) + (high ? (s.slow ? CRANE : WALL) : 0);
  }

  /** Turns the view for one picture. `turning`: how fast the shot turns by itself, rad/s. */
  update(s: Shot, turning: number, dt: number): void {
    this.cut = false;
    this.since += dt;
    if (s.held) {
      this.dir = null;
      this.high = false;
      this.known = 0;
      this.lost = 0;
      this.turn.to(0, 4, dt);
    } else this.choose(s, turning, dt);
    this.rise.to(this.high ? 1 : 0, 4, dt);
    this.was = s.yaw;
  }

  private choose(s: Shot, turning: number, dt: number): void {
    const plain = this.see(s, s.yaw, false);
    const open = !this.shut;
    this.calm = plain < 0.3 ? this.calm + dt : 0;
    if (plain < 0.3 && this.dir === null) {
      this.known = 0;
      this.lost = 0;
      this.turn.within(0, 3, this.pace(turning), dt);
      return;
    }
    /* A direction that is held stays where it is while the shot turns. */
    if (this.dir !== null && !this.fresh) this.turn.x -= wrap(s.yaw - this.was);
    if (this.veiled && (!s.slow || this.calm > 0.5)) {
      this.veiled = false;
      this.known = 0;
    }
    const at = s.yaw + this.turn.x;
    const present = this.dir === null ? plain : this.see(s, this.dir, this.high);
    const seen = this.dir === null ? open : !this.shut;
    this.survey(s, this.fresh || (this.known < ALL && !seen) ? ALL : EACH);

    if (this.known === ALL) {
      const here = this.dir ?? s.yaw;
      const keep = present + this.way(s, here, this.high, at) + (this.high ? OVER : ACROSS) * this.between(at, here);
      let least = keep - BETTER;
      let best = -1;
      for (let i = 0; i < ALL; i++) {
        const high = i >= RING;
        /* From high up the camera goes over what stands between two directions. */
        const all = this.cost[i] + this.way(s, yawOf(i), high, at) + (high || this.high ? OVER : ACROSS) * this.between(at, yawOf(i));
        if (all < least) {
          least = all;
          best = i;
        }
      }
      if (this.fresh) {
        const i = this.clear(s, at, 0);
        if (i >= 0 && (!seen || this.cost[i] + this.way(s, yawOf(i), i >= RING, at) < keep - 0.05)) this.jump(s, i);
      } else {
        this.held += dt;
        if (best >= 0 && (this.held > HOLD || present >= WALL)) {
          if (this.dir !== yawOf(best) || this.high !== best >= RING) this.held = 0;
          this.dir = yawOf(best);
          this.high = best >= RING;
        }
        this.see(s, at, this.rise.x > 0.5);
        this.lost = this.shut ? this.lost + dt : 0;
        if (this.lost >= LOST) this.rescue(s);
      }
      this.stuck = this.lost > 0 && this.clear(s, at, 0) < 0 ? this.stuck + dt : 0;
      if (this.stuck > LOST && s.slow && !this.veiled) {
        this.veiled = true;
        this.known = 0;
      }
    }
    /* Back to the shot once nothing is in its way for a while; a view of somebody who rests stays as it is. */
    const off = this.dir === null ? 0 : Math.abs(wrap(this.dir - s.yaw));
    const home = !s.slow || (!s.down && (off > 0.6 || this.high));
    if (this.dir !== null && home && this.calm > (s.slow ? 1.5 : 0.5) && (this.high || this.between(at, s.yaw) === 0)) {
      this.dir = null;
      this.high = false;
    }
    const to = this.dir === null ? 0 : wrap(this.dir - s.yaw);
    /* The short way round. */
    this.turn.x = to + wrap(this.turn.x - to);
    const pace = present > 0.5 * WALL ? PACE : CALM;
    const rate = this.dir === null || pace === CALM ? 3 : 6;
    const most = this.dir === null ? Math.min(pace, this.pace(turning)) : pace;
    /* No harder start for a long way than is needed to reach the full pace. */
    const step = (2 * most) / rate;
    this.turn.within(this.turn.x + Math.max(-step, Math.min(step, to - this.turn.x)), rate, most, dt);
  }

  /** The best view that shows him, at least `apart` away from the present one; -1 when there is none. */
  private clear(s: Shot, at: number, apart: number): number {
    let least = Infinity;
    let best = -1;
    const high = this.rise.x > 0.5;
    for (let i = 0; i < ALL; i++) {
      const c = this.cost[i] + this.way(s, yawOf(i), i >= RING, at);
      if (this.wall[i] || c >= least || (i >= RING === high && Math.abs(wrap(yawOf(i) - at)) < apart)) continue;
      least = c;
      best = i;
    }
    return best;
  }

  private jump(s: Shot, i: number): void {
    this.dir = yawOf(i);
    this.high = i >= RING;
    this.turn.set(wrap(this.dir - s.yaw));
    this.rise.set(this.high ? 1 : 0);
    this.near.set(1);
    this.over.set(0);
  }

  /** Cuts to a view that shows the skier, when there is one and the last cut is not too near. */
  private rescue(s: Shot): boolean {
    if (this.since < APART || s.held) return false;
    this.survey(s, ALL);
    const i = this.clear(s, s.yaw + this.turn.x, 30 * DEG);
    if (i < 0) return false;
    this.jump(s, i);
    this.lost = this.since = 0;
    this.cut = true;
    return true;
  }

  private pace(turning: number): number {
    return Math.max(15 * DEG, PACE - Math.abs(turning));
  }

  /**
   * Share of the way from the chest to a place at which the camera stands: before whatever is between them. Sets `cut` when
   * there is no decent place on this way; the caller then asks again for the place in the new direction.
   */
  approach(s: Shot, x: number, y: number, z: number, dt: number): number {
    const { around, near } = this;
    const far = Math.hypot(x - s.x, y - s.y, z - s.z);
    const free = around.free(s.x, s.y, s.z, x, y, z, BALL, 0, !this.veiled);
    let to = 1;
    let over = 0;
    if (free < 1) {
      to = Math.min(1, Math.max(NEAREST, free * far - 0.05) / far);
      if (free * far < NEAREST && this.room(s, x, y, z, to, 0) < TOUCH) {
        if (!this.cut && this.rescue(s)) return 1;
        for (let up = 0.5; up < 2.6 && over === 0; up += 0.5) {
          const top = s.y + (y - s.y) * to + raise(to) + up;
          if (this.room(s, x, y, z, to, up) >= TOUCH && around.free(s.x, s.y, s.z, s.x + (x - s.x) * to, top, s.z + (z - s.z) * to, BALL, 0, !this.veiled) >= 1) over = up;
        }
      }
    } else if (s.slow && !s.held && this.branches) {
      this.thick = this.branches(s.x, s.z, x, z) > (this.thick ? 0.7 : 1.2);
      if (this.thick) to = Math.max(NEAREST / far, 0.55);
    }
    /* Before a rail or a frame that he can be seen through, too. */
    for (let k = to; k * far >= NEAREST; k -= 0.2 / far)
      if (this.room(s, x, y, z, k, over) >= TOUCH) {
        to = k;
        break;
      }
    if (over > this.over.x) this.over.set(over);
    else this.over.to(over, 3, dt);
    const up = this.over.x;
    if (this.fresh || this.cut || over > 0) near.set(to);
    else if (to >= near.x) near.to(to, 2.5, dt);
    else if (this.room(s, x, y, z, near.x, up) < TOUCH) near.set(to);
    else near.to(to, 14, dt);
    this.fresh = false;
    return near.x;
  }
  private thick = false;

  /** Distance to the nearest solid at a share of the way, `up` metres higher. */
  private room(s: Shot, x: number, y: number, z: number, k: number, up: number): number {
    return this.around.gap(s.x + (x - s.x) * k, s.y + (y - s.y) * k + raise(k) + up, s.z + (z - s.z) * k, BALL);
  }
}

/** Place of the camera in the view from high up, relative to the chest: way back and height, m. */
export const HIGH_BACK = Math.cos(STEEP) * ABOVE;
export const HIGH_UP = Math.sin(STEEP) * ABOVE;

/** The nearer the camera, the more it looks down on him, m. */
export const raise = (share: number): number => 0.5 * (1 - share);

const yawOf = (i: number): number => (i < RING ? i * STEP : (i - RING) * STEP * 2);
const index = (yaw: number): number => ((Math.round(yaw / STEP) % RING) + RING) % RING;
