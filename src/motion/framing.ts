import type { Measure } from './solve';

/**
 * The one next thing that brings the player into the picture; the texts are `tr_do_<advice>`.
 * Left and right are the sides of the player.
 */
export type Advice =
  | 'dark'
  | 'bright'
  | 'nobody'
  | 'two'
  | 'follow'
  | 'back'
  | 'closer'
  | 'tilt_front'
  | 'tilt_back'
  | 'left'
  | 'right'
  | 'table'
  | 'face'
  | 'ok';

export interface View {
  /** Mean brightness of the picture, 0..255. */
  light: number;
  /** Width over height. */
  aspect: number;
  /** People in the picture. */
  people: number;
  /** The camera moves the picture by itself to follow a face, now or since the search began. */
  follows: boolean;
  followed: boolean;
}

/** Room that has to stay free around the body, in body heights. */
const SIDE = 0.36;
/** Tangent of half the usual vertical view: 43 degrees, 58 in an upright picture. */
const HALF = 0.4, HALF_TALL = 0.55;

/** The tracker is this sure about feet that it sees; it guesses hidden ones and says 0.5 to 0.75. */
const FEET_SEEN = 0.78;
/** Dark shoes on a dark floor must not keep anybody out: after this long less is enough, s. */
const FEET_PATIENCE = 6;
const FEET_LEAST = 0.62;

/** Free space above the head, share of the picture, that is better used for the feet. */
const ROOM = 0.27;

/** The part of a measurement that tells where the body is in the picture. */
export type Place = Pick<Measure, 'confidence' | 'noseY' | 'ankleY' | 'hipY' | 'trunk' | 'x' | 'fullBody' | 'feet' | 'reversed'>;

/** What is wrong with this place, the most basic thing first. `whole` = the feet are wanted, too, and seen as well as `seen`. */
export function advise(m: Place | null, v: View, whole: boolean, seen = FEET_SEEN): Advice {
  const a = place(m, v, whole, seen);
  // A camera that follows the face cuts off the body wherever the player goes.
  return v.followed && (a === 'back' || a === 'tilt_front' || a === 'tilt_back') ? 'follow' : a;
}

function place(m: Place | null, v: View, whole: boolean, seen: number): Advice {
  if (v.light < 34) return 'dark';
  if (!m || m.confidence < 0.3) return v.light > 232 ? 'bright' : 'nobody';
  if (v.people > 1) return 'two';
  if (v.follows) return 'follow';
  const head = m.noseY - 0.33 * m.trunk;
  const feet = m.ankleY + 0.1 * m.trunk;
  const height = feet - head;
  const side = () => {
    const room = Math.min(SIDE * height, 0.44 * v.aspect);
    // The picture is not mirrored: who stands at its left edge has gone too far to the own right.
    if (m.x < room) return 'left';
    if (m.x > v.aspect - room) return 'right';
    return null;
  };
  if (!whole) {
    if (head < 0.01) return m.hipY > 0.86 ? 'back' : 'tilt_back';
    if (m.hipY > 0.97) return head > 0.3 ? 'tilt_front' : 'back';
    if (height < 0.42) return 'closer';
    return side() ?? (m.reversed ? 'face' : 'ok');
  }
  const headOut = head < 0.012;
  const feetOut = feet > 0.995;
  // Tilting helps only as long as the angle under which the body is seen is smaller than the view. Heights in the picture
  // do not tell that, because a tilted camera stretches what lies far from its middle.
  const k = v.aspect < 1 ? HALF_TALL : HALF;
  if ((headOut || feetOut) && Math.atan(k * (1 - 2 * head)) + Math.atan(k * (2 * feet - 1)) > 1.88 * Math.atan(k)) return 'back';
  // Of a body cut at both ends the tracker makes a smaller one inside the picture, with feet it does not believe in.
  if (headOut) return m.feet < 0.6 || m.trunk * 3.6 > 1.03 ? 'back' : 'tilt_back';
  if (feetOut) return 'tilt_front';
  // Of feet below the picture the tracker makes shorter legs inside it. Room above the head tells that the camera looks too high.
  const hidden = !m.fullBody || m.feet < seen;
  if (hidden && head > ROOM && m.ankleY > 0.76) return 'tilt_front';
  if (height < 0.45) return 'closer';
  const s = side();
  if (s) return s;
  if (m.reversed) return 'face';
  if (hidden) return m.ankleY > 0.93 ? 'tilt_front' : 'table';
  return 'ok';
}

/** Keeps one advice on the screen long enough to be read and followed. */
export class Advisor {
  advice: Advice = 'nobody';
  /** How long this advice has been standing, s. */
  since = 0;
  private next: Advice = 'nobody';
  private nextFor = 0;
  private readonly s: Place = { confidence: 0, noseY: 0, ankleY: 0, hipY: 0, trunk: 0, x: 0, fullBody: false, feet: 0, reversed: false };
  private feet = 0;
  private hidden = 0;
  private back = 0;
  private gone = 9;

  /** One result of the tracker, or none when nobody was found. */
  update(m: Place | null, v: View, whole: boolean, dt: number): Advice {
    const s = this.s;
    if (m) {
      const k = this.gone > 0.5 ? 1 : 1 - Math.exp(-dt / 0.3);
      for (const key of ['confidence', 'noseY', 'ankleY', 'hipY', 'trunk', 'x', 'feet'] as const) s[key] += (m[key] - s[key]) * k;
      this.feet += ((m.fullBody ? 1 : 0) - this.feet) * k;
      this.back += ((m.reversed ? 1 : 0) - this.back) * k;
      s.fullBody = this.feet > 0.5;
      s.reversed = this.back > 0.5;
      this.gone = 0;
    } else this.gone += dt;
    // The patience with the feet also runs while somebody is asked to face the screen.
    const back = s.reversed;
    s.reversed = false;
    let a = advise(this.gone > 0.5 ? null : s, v, whole, this.hidden > FEET_PATIENCE ? FEET_LEAST : FEET_SEEN);
    // Ankles of feet below the picture are reported at its very edge or lower.
    const doubt = a === 'table' || (a === 'tilt_front' && s.ankleY + 0.1 * s.trunk < 0.972 && s.noseY - 0.33 * s.trunk < ROOM);
    if (this.hidden < FEET_PATIENCE) this.hidden = doubt ? this.hidden + dt : Math.max(0, this.hidden - dt);
    if (back && (doubt || a === 'ok')) a = 'face';
    return this.settle(a, dt);
  }

  private settle(a: Advice, dt: number): Advice {
    this.since += dt;
    if (a !== this.next) {
      this.next = a;
      this.nextFor = 0;
    }
    this.nextFor += dt;
    if (this.next !== this.advice) {
      // Good news come at once, a new wish waits until it is sure and the last one was readable.
      const wait = this.next === 'ok' ? 0.2 : this.advice === 'ok' ? 0.6 : this.next === 'nobody' ? 1 : 0.5;
      if (this.nextFor >= wait && (this.next === 'ok' || this.advice === 'ok' || this.since > 1.2)) {
        this.advice = this.next;
        this.since = 0;
      }
    }
    return this.advice;
  }

  reset(): void {
    this.advice = this.next = 'nobody';
    this.since = this.nextFor = this.hidden = 0;
    this.gone = 9;
  }
}
