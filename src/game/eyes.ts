import { Vector3 } from 'three';
import type { Sight } from '../character/avatar';
import type { SkierState, TerrainSampler } from '../core/types';
import { Spring } from './spring';

const DEG = Math.PI / 180;
const clamp = (x: number, a: number, b: number) => (x < a ? a : x > b ? b : x);
const smooth = (a: number, b: number, x: number) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
/** Follows x and levels off at ± most. */
const soft = (x: number, most: number) => most * Math.tanh(x / most);

/** Angles of the picture in degrees. */
export const FRAME = {
  /**
   * The lower edge lies this far below the ski tips and the grips of the poles. Against the slope ahead that is 70 to 75 degrees in front
   * of an upright skier and 60 to 65 in a tuck and in turns; at speed the way ahead counts for more, so it reaches less deep.
   */
  margin: 4,
  shallow: 62,
  deep: 86,
  deepFast: 80,
  /** Fixed lower edge on foot, on a chair and in a cabin, against the horizontal there. */
  foot: 66,
  seat: 66,
  cabin: 58,
  /** Free above the horizontal, or above the slope ahead where it rises: wanted, and kept even where the skis have to go for it. */
  sky: 8,
  skyLeast: 2,
  /** Height of the picture at 16:9. */
  least: 82,
  most: 94,
  /** Tilt of the horizon: share of the lean of the body, and limit. */
  tilt: 0.28,
  tiltMost: 15,
  /** Look into a turn: seconds ahead on the arc, and limit. */
  ahead: 0.25,
  aheadMost: 12,
  /** Share of the twist between trunk and travel that the view goes along with: a neck turns less than the whole way. */
  trunk: 0.75,
  /** Stiffness of the neck, 1/s. */
  neck: 6.5,
  /** A standing skier looks at most this far away from the skis by himself; further, the own shoulder fills a corner of the picture. */
  aside: 15,
  /** As far as neck, trunk and eyes turn together. */
  round: 120,
  /** The lower edge of a look down lies a little behind the own feet; further back it would show the inside of the collar. */
  under: 100,
  /** Deepest look over the shoulder, and the look over the shoulder by itself: nobody sees the own back. */
  floorBack: 32,
  /** Highest look. */
  up: 65,
  back: 14,
  /** Fastest turn of the view by itself, per second. */
  fastest: 74,
};

export const newSight = (): Sight => ({ eye: new Vector3(), tips: [new Vector3(), new Vector3()], grips: [new Vector3(), new Vector3()], trunk: 0 });

/** What the player and the game want to see. */
export interface Wish {
  /** Compass direction worth looking at while the skier stands, or null. */
  aim: number | null;
  orbitYaw: number;
  orbitPitch: number;
  /** The player turns the view by hand. */
  dragged: boolean;
  /** False when the player wants little motion in the picture. */
  shake: boolean;
  /** The picture is a small one in somebody's hands. */
  small: boolean;
}

/**
 * View out of the eyes of the skier. The place is that of the drawn head, freed from its trembling; the direction has springs of its
 * own, because a neck keeps the view steady while the body works.
 */
export class EyeView {
  /** Place of the camera. */
  readonly at = new Vector3();
  yaw = 0;
  pitch = 0;
  roll = 0;
  fov = 86;
  /** Range in which the player can turn the view up and down now, rad. */
  lowest = -0.95;
  highest = 0.95;
  /** 1: seen out of the eyes, 0: from outside, in between on the way from one to the other. */
  share = 0;
  /** The same for direction and width of the picture, which start and end softly. */
  turned = 0;
  private way = 0;
  private live = false;
  private readonly off = [new Spring(), new Spring(), new Spring()];
  private readonly last = new Vector3();
  private readonly turn = new Spring();
  private readonly lead = new Spring();
  private readonly slope = new Spring();
  private readonly low = new Spring();
  private readonly tilt = new Spring();
  private readonly orbitYaw = new Spring();
  private readonly orbitPitch = new Spring();

  /** Starts anew at the next update, without a way from the present view. */
  cut(inside: boolean): void {
    this.live = false;
    this.way = this.share = this.turned = inside ? 1 : 0;
  }

  /** Moves the camera into the head or out of it within a time, fastest next to the head: there is nothing to see inside a helmet. */
  move(inside: boolean, time: number, dt: number): void {
    this.way = clamp(this.way + (inside ? dt : -dt) / time, 0, 1);
    const w = this.way;
    this.share = w * w * (1.5 - 0.5 * w * w);
    this.turned = smooth(0, 1, w);
    if (this.share === 0) this.live = false;
  }

  update(s: SkierState, terrain: TerrainSampler, sight: Sight, dt: number, wish: Wish, aspect: number): void {
    const v = s.speed;
    const { eye } = sight;
    const down = s.mode === 'crash';
    const foot = s.mode === 'walk';
    const lift = s.mode === 'lift' && s.lift ? s.lift : null;
    const towed = !lift || lift.kind === 'drag_lift' || lift.kind === 'magic_carpet';
    const cabin = !towed && lift.kind !== 'chair_lift';
    const seated = !towed && !cabin && lift.phase === 'ride' && lift.sit > 0.5;

    /* Whoever slides looks where the slide goes, whoever stands along the skis. */
    let want = s.heading + (wish.aim === null ? 0 : clamp(wrap(wish.aim - s.heading), -FRAME.aside * DEG, FRAME.aside * DEG));
    if (!foot && s.mode !== 'lift' && v > 0.8) {
      const slide = clamp(wrap(Math.atan2(s.vel.x, -s.vel.z) - s.heading), -100 * DEG, 100 * DEG);
      const going = s.heading + slide + clamp(wrap(sight.trunk - s.heading - slide) * FRAME.trunk, -25 * DEG, 25 * DEG);
      want += wrap(going - want) * smooth(0.8, 3, v);
    }
    const fresh = !this.live;
    if (fresh) this.turn.set(want);
    const lead = s.mode === 'ski' ? soft(s.curvature * v * FRAME.ahead, FRAME.aheadMost * DEG) : 0;
    const slope = seated || cabin ? 0 : this.slopeAlong(terrain, s, this.turn.x);
    const deep = FRAME.deep + (FRAME.deepFast - FRAME.deep) * smooth(11, 24, v);
    const low = cabin ? FRAME.cabin * DEG : seated ? FRAME.seat * DEG : foot ? FRAME.foot * DEG : clamp(this.below(sight, slope) + FRAME.margin * DEG, FRAME.shallow * DEG, deep * DEG);
    const tilt = down ? 0 : soft(s.lean * FRAME.tilt * (wish.shake && !wish.small ? 1 : 0.4), FRAME.tiltMost * DEG);
    if (fresh) {
      this.live = true;
      this.lead.set(lead);
      this.slope.set(slope);
      this.low.set(low);
      this.tilt.set(tilt);
      this.orbitYaw.set(wish.orbitYaw);
      this.orbitPitch.set(wish.orbitPitch);
      for (const o of this.off) o.set(0);
      this.last.copy(eye);
    }

    /* The camera moves on with the skier; what the head does beyond that reaches it softened, so nothing lags behind at speed. */
    const e = this.last;
    this.follow(0, eye.x, e.x + s.vel.x * dt, dt);
    this.follow(1, eye.y, e.y + s.vel.y * dt, dt);
    this.follow(2, eye.z, e.z + s.vel.z * dt, dt);
    e.copy(eye);
    this.at.set(eye.x + this.off[0].x, eye.y + this.off[1].x, eye.z + this.off[2].x);

    const most = FRAME.fastest * DEG;
    const turned = this.turn.x;
    this.lead.to(lead, 4, dt);
    this.turn.within(turned + wrap(want - turned), FRAME.neck, most - Math.abs(this.lead.v), dt);
    /* What comes from the game or goes back by itself is soft already. */
    const hand = wish.dragged ? 30 : 12;
    const orbit = this.orbitYaw.within(wish.orbitYaw, hand, wish.dragged ? Infinity : Math.max(0.2, most - Math.abs(this.turn.v + this.lead.v)), dt);
    const aside = soft(orbit, FRAME.round * DEG);
    this.yaw = this.turn.x + this.lead.x + aside;
    this.roll = this.tilt.to(tilt, 5.5, dt);

    /* From the ski tips at the lower edge to the horizon at the upper one; where both do not fit, the horizon stays. */
    const ahead = this.slope.to(slope, 3, dt);
    /* Slowly, so that the picture does not nod with every push of the poles. */
    const bottom = ahead - this.low.to(low, 1.8, dt);
    const top = Math.max(0, ahead);
    let high = clamp(top + FRAME.sky * DEG - bottom, FRAME.least * DEG, FRAME.most * DEG);
    /* A wide picture shows enough to the sides: it gets lower rather than stretched at the edges. */
    if (aspect > 16 / 9) high = 2 * Math.atan(Math.tan(high / 2) * (16 / 9 / aspect) ** 0.35);
    this.fov = high / DEG;
    const level = Math.max(bottom + high / 2, top + FRAME.skyLeast * DEG - high / 2);
    const back = smooth(45, 100, Math.abs(aside) / DEG);
    const deepest = FRAME.under * DEG - high / 2;
    const floor = deepest + (FRAME.floorBack * DEG - deepest) * back;
    const rest = level + (-FRAME.back * DEG - level) * back;
    this.lowest = Math.min(0, -floor - rest);
    this.highest = Math.max(0, FRAME.up * DEG - rest);
    this.pitch = clamp(rest + this.orbitPitch.to(wish.orbitPitch, hand, dt), -floor, FRAME.up * DEG);
  }

  private follow(i: number, eye: number, expected: number, dt: number): void {
    const o = this.off[i];
    const jump = eye - expected;
    o.x = Math.abs(jump) > 1 ? 0 : o.x - jump;
    o.to(0, 60, dt);
  }

  /** Angle of the lowest of ski tips and grips below the slope ahead; what lies beside or behind the eyes cannot be framed. */
  private below(sight: Sight, slope: number): number {
    const { eye, tips, grips } = sight;
    const x = Math.sin(this.turn.x);
    const z = -Math.cos(this.turn.x);
    let most = 0;
    for (let i = 0; i < 4; i++) {
      const p = i < 2 ? tips[i] : grips[i - 2];
      const a = Math.atan2(eye.y - p.y, (p.x - eye.x) * x + (p.z - eye.z) * z) + slope;
      if (a < (FRAME.deep + 4) * DEG && a > most) most = a;
    }
    return most;
  }

  /** Slope of the ground around the skier in a direction, negative downhill. */
  private slopeAlong(t: TerrainSampler, s: SkierState, yaw: number): number {
    const x = Math.sin(yaw) * 14;
    const z = -Math.cos(yaw) * 14;
    return Math.atan2(t.height(s.com.x + x, s.com.z + z) - t.height(s.com.x - x * 0.6, s.com.z - z * 0.6), 22.4);
  }
}
