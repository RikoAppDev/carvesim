import type { ControlInput, SkierState } from '../core/types';
import type { GameMode } from '../core/ui';
import type { LiftCue } from '../lifts';

/** What a button does for as long as a finger is on it. */
export type TouchHold = 'jump' | 'wedge' | 'go';
/**
 * stick: steers, brakes and pushes. look: turns the view.
 * hold: on a button; as long as no other finger steers it does that too, so that one thumb can jump out of a turn.
 */
export type TouchRole = 'none' | 'stick' | 'look' | 'hold';

interface Finger {
  id: number;
  role: TouchRole;
  hold: TouchHold | null;
  x: number;
  y: number;
  /** Where it neither steers nor brakes. */
  cx: number;
  cy: number;
  /** `read` has seen it. */
  seen: boolean;
}

/** Fingers that count at the same time. */
const MOST = 5;
/** Way of the thumb to full deflection: a share of the shorter side of the picture, within what a thumb reaches without moving the hand, CSS px. */
const REACH = 0.165;
const REACH_MIN = 54;
const REACH_MAX = 78;
/** Deflection in a corner of the picture, where there is less room than that. */
const REACH_CORNER = 26;
/** How far from the middle of the stick a thumb still takes hold of it, and how far beside it the thumb may come down without steering, shares of the reach. */
const GRAB = 1.7;
const BESIDE = 0.35;
/** Trembling of a resting thumb, as a share of the reach. */
const DEAD = 0.07;
/** Share of the steering that grows evenly; the rest grows with the third power, so that small angles are fine and full ones close. */
const EVEN = 0.5;
/** A thumb moves on an arc: the further it is to the side, the more it has to go up or down before that counts. */
const CROSS = 0.2;
const CROSS_SIDE = 0.3;
const CROSS_FULL = 0.96;
/** Way of the thumb in the air before the body turns with it. */
const SPIN = 0.35;
/** Seconds after the jump for which the thumb still gives a spin to the take-off. */
const TAKE_OFF = 0.3;

const sat = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

/** Steering for a deflection of -1..1 to the side. */
export function bend(d: number): number {
  const u = sat((Math.abs(d) - DEAD) / (1 - DEAD));
  return Math.sign(d) * u * (EVEN + (1 - EVEN) * u * u);
}

/** Braking or pushing for a deflection of 0..1 up or down while the thumb is `side` (0..1) off the middle. */
export function pull(d: number, side: number): number {
  const from = CROSS + CROSS_SIDE * Math.min(1, side);
  return sat((d - from) / (CROSS_FULL - from));
}

/** Where a thumb is taken to start from: it may come back to the middle without that being a wish. */
const back = (from: number, d: number) => (from > 0 ? Math.max(0, Math.min(from, d)) : Math.min(0, Math.max(from, d)));
const spin = (d: number) => Math.sign(d) * sat((Math.abs(d) - SPIN) / (1 - SPIN));

/** Fingers on the picture as controls. Knows nothing of the page, so it can be tested without one. */
export class TouchState {
  steer = 0;
  tuck = 0;
  brake = 0;
  wedge = 0;
  jump = false;
  push = false;
  airYaw = 0;
  airPitch = 0;
  /** The view is held by a finger. */
  looking = false;
  /** Lower corner of the picture in which the stick is; everywhere else a finger looks around. */
  side: 'left' | 'right' = 'right';

  /** Middle of the stick, CSS px: it stays where it is. */
  cx = 0;
  cy = 0;
  reach = 64;
  /** A thumb is on it, and how far it has pushed it to the right and down, shares of the reach. */
  held = false;
  x = 0;
  y = 0;

  private readonly fingers: Finger[] = Array.from({ length: MOST }, () => ({ id: -1, role: 'none', hold: null, x: 0, y: 0, cx: 0, cy: 0, seen: false }));
  /** Nothing can be steered, so every finger looks around. */
  private free = false;
  private w = 390;
  private h = 844;
  /** Way of the looking finger since `look` was asked, CSS px. */
  private lookX = 0;
  private lookY = 0;
  /** A button that was let go before `read` saw it still counts once. */
  private lateJump = false;
  private lateGo = false;
  /** Seconds since the jump button was let go. */
  private jumped = 9;
  private flying = false;
  private fromX = 0;
  private fromY = 0;

  /** Size of the picture, CSS px. */
  size(w: number, h: number): void {
    this.w = w;
    this.h = h;
    this.reach = Math.max(REACH_MIN, Math.min(REACH_MAX, REACH * Math.min(w, h)));
    const edge = this.reach + 24;
    this.place(this.side === 'right' ? w - edge : edge, h - edge);
  }

  /** Middle of the stick, CSS px. */
  place(x: number, y: number): void {
    this.cx = x;
    this.cy = y;
  }

  /** There is something to steer. */
  get steers(): boolean {
    return !this.free;
  }

  /** Shorter side of the picture, CSS px. */
  get narrow(): number {
    return Math.min(this.w, this.h);
  }

  /** On a lift there is nothing to steer. A thumb that has steered until then looks around from where it is, and steers again afterwards. */
  roam(on: boolean): void {
    if (on === this.free) return;
    this.free = on;
    for (const f of this.fingers) {
      if (on && f.role === 'stick') {
        f.role = 'none';
        if (!this.has('look')) f.role = 'look';
        else f.id = -1;
      } else if (!on && f.role === 'look' && this.grabs(f.x, f.y) && !this.has('stick')) {
        f.role = 'stick';
        f.cx = f.x;
        f.cy = f.y;
      }
    }
  }

  /** The place belongs to the stick; so does what lies between it and the edges of the picture. */
  private grabs(x: number, y: number): boolean {
    const dx = Math.min(0, this.side === 'right' ? x - this.cx : this.cx - x);
    const dy = Math.min(0, y - this.cy);
    return dx * dx + dy * dy < (GRAB * this.reach) ** 2;
  }

  /** Number of fingers that count. */
  get count(): number {
    let n = 0;
    for (const f of this.fingers) if (f.role !== 'none') n++;
    return n;
  }

  /** A finger touches the picture, or the button that does `hold`. */
  down(id: number, x: number, y: number, hold: TouchHold | null = null): TouchRole {
    // The same finger again: its end was lost.
    this.up(id);
    const f = this.fingers.find((o) => o.role === 'none');
    if (!f) return 'none';
    let role: TouchRole = 'hold';
    if (!hold) {
      role = this.free || this.has('stick') || !this.grabs(x, y) ? 'look' : 'stick';
      if (role === 'look' && this.has('look')) return 'none';
    }
    f.id = id;
    f.role = role;
    f.hold = hold;
    f.x = f.cx = x;
    f.y = f.cy = y;
    f.seen = false;
    if (role === 'stick') {
      // Nobody hits the middle without looking.
      const dx = x - this.cx;
      const dy = y - this.cy;
      const k = Math.min(1, (BESIDE * this.reach) / Math.max(1e-3, Math.sqrt(dx * dx + dy * dy)));
      f.cx = this.cx + dx * k;
      f.cy = this.cy + dy * k;
    }
    return role;
  }

  move(id: number, x: number, y: number): void {
    const f = this.find(id);
    if (!f) return;
    if (f.role === 'look') {
      this.lookX += x - f.x;
      this.lookY += y - f.y;
    }
    f.x = x;
    f.y = y;
  }

  /** The finger is gone. A cancelled one does nothing any more, not even what its button had begun. */
  up(id: number, cancelled = false): void {
    const f = this.find(id);
    if (!f) return;
    if (f.hold === 'jump' && !cancelled) {
      this.jumped = 0;
      this.lateJump ||= !f.seen;
    }
    if (f.hold === 'go' && !cancelled) this.lateGo ||= !f.seen;
    f.id = -1;
    f.role = 'none';
    f.hold = null;
  }

  /** No finger counts any more: a menu, the page in the background, the device turned round. */
  release(): void {
    for (const f of this.fingers) {
      f.id = -1;
      f.role = 'none';
      f.hold = null;
    }
    this.steer = this.tuck = this.brake = this.wedge = this.airYaw = this.airPitch = 0;
    this.jump = this.push = this.looking = this.held = this.lateJump = this.lateGo = this.flying = false;
    this.lookX = this.lookY = this.x = this.y = 0;
    this.jumped = 9;
  }

  /** Way of the looking finger since the last call. */
  look(out: { x: number; y: number }): void {
    out.x = this.lookX;
    out.y = this.lookY;
    this.lookX = this.lookY = 0;
  }

  /** Works out the controls of one frame. `air`: the skier flies. */
  read(dt: number, air: boolean): void {
    let hand: Finger | null = null;
    let jump = this.lateJump;
    let go = this.lateGo;
    let wedge = false;
    this.lateJump = this.lateGo = this.looking = false;
    for (const f of this.fingers) {
      if (f.role === 'none') continue;
      f.seen = true;
      if (f.role === 'stick' || (f.role === 'hold' && !hand)) hand = f;
      else if (f.role === 'look') this.looking = true;
      jump ||= f.hold === 'jump';
      go ||= f.hold === 'go';
      wedge ||= f.hold === 'wedge';
    }
    this.jumped = jump ? 0 : this.jumped + dt;

    let dx = 0;
    let dy = 0;
    if (hand) {
      dx = this.share(hand.x - hand.cx, hand.x >= hand.cx ? this.w - hand.cx : hand.cx);
      if (hand.role === 'stick') dy = this.share(hand.y - hand.cy, hand.y >= hand.cy ? this.h - hand.cy : hand.cy);
    }
    this.held = hand !== null && hand.role === 'stick';
    this.x = this.held ? dx : 0;
    this.y = this.held ? dy : 0;
    const side = Math.abs(dx);
    this.steer = bend(dx);
    this.brake = pull(dy, side);
    this.tuck = Math.max(pull(-dy, side), go ? 1 : 0);
    this.push = this.tuck > 0.2;
    this.wedge = wedge ? 1 : 0;
    this.jump = jump;

    /*
     * A turn or a tuck that is held over a crest is no wish to spin, nor is letting it go up there. In the air only what
     * the thumb does away from the middle counts, and at the take-off only after a jump that was meant.
     */
    if (!air || !hand) {
      this.flying = false;
      this.airYaw = this.jumped < TAKE_OFF ? spin(dx) : 0;
      this.airPitch = 0;
      return;
    }
    if (!this.flying) {
      this.flying = true;
      this.fromX = this.jumped < TAKE_OFF ? 0 : dx;
      this.fromY = dy;
    }
    this.fromX = back(this.fromX, dx);
    this.fromY = back(this.fromY, dy);
    this.airYaw = spin(dx - this.fromX);
    this.airPitch = spin(this.fromY - dy);
  }

  /** Deflection as a share of the reach, or of the room up to the edge of the picture when that is less. */
  private share(d: number, room: number): number {
    return Math.max(-1, Math.min(1, d / Math.max(REACH_CORNER, Math.min(this.reach, room - 6))));
  }

  private has(role: TouchRole): boolean {
    for (const f of this.fingers) if (f.role === role) return true;
    return false;
  }

  private find(id: number): Finger | null {
    for (const f of this.fingers) if (f.role !== 'none' && f.id === id) return f;
    return null;
  }
}

/** Angle to the way ahead at which the skier has turned towards it, and from which he pushes, rad. */
const TOWARDS = 0.2;
const PUSHES = 0.8;

/**
 * Who waits at a start stands across the hill and looks down the run. A thumb that goes up means what he sees, not where
 * his ski tips point, so he steps round first. Returns true when the skis point there or the thumb steers itself.
 */
export function setOff(c: ControlInput, heading: number, aim: number): boolean {
  if (Math.abs(c.steer) > 0.3) return true;
  const off = Math.atan2(Math.sin(aim - heading), Math.cos(aim - heading));
  if (Math.abs(off) < TOWARDS) return true;
  if (!c.push && c.tuck === 0) return false;
  c.steer = Math.max(-1, Math.min(1, off / 0.4));
  if (Math.abs(off) > PUSHES) {
    c.push = false;
    c.tuck = 0;
  }
  return false;
}

/* ---------------------------------------------------------------- what else can be done here */

/** Everything besides steering, jumping and the pause. It has a button only while it makes sense. */
export type TouchMove = 'go' | 'off' | 'fast' | 'leave' | 'skipqueue' | 'skipride' | 'skipwalk' | 'board' | 'feetoff' | 'feeton' | 'way' | 'wedge' | 'map' | 'camera' | 'restart';

/** What the player can see around him; one object that is filled again and again. */
export interface TouchScene {
  game: GameMode;
  mode: SkierState['mode'];
  speed: number;
  /** Seconds for which he has been standing. */
  still: number;
  /** On a lift or in its queue. */
  riding: boolean;
  cue: LiftCue | null;
  canSkip: boolean;
  /** On foot out of a cabin. */
  leaving: boolean;
  /** The lift does everything on its own. */
  auto: boolean;
  /** A lift can be boarded here. */
  station: boolean;
  /** skis: on; busy: changing them or looking for the way; walk: on foot; led: walks back to the run on his own. */
  foot: 'skis' | 'busy' | 'walk' | 'led';
  /** Away from the run. */
  off: boolean;
  /** The lesson asks for the plough. */
  plough: boolean;
  /** Before the start signal of a race. */
  waiting: boolean;
  /** Seconds on the lift itself, without the queue. */
  seated: number;
}

export const newScene = (): TouchScene => ({
  game: 'free', mode: 'idle', speed: 0, still: 0, riding: false, cue: null, canSkip: false, leaving: false, auto: false, station: false, foot: 'skis', off: false,
  plough: false, waiting: false, seated: 0,
});

/** Seconds at the beginning of a ride for which it can be skipped with one touch; later the pause offers it. */
export const SKIP_FOR = 8;

/** The one thing that is most likely done next here, or null when the thumb needs no button. */
export function nextMove(s: TouchScene): TouchMove | null {
  const { cue } = s;
  if (s.riding) {
    if (s.leaving) return s.canSkip ? 'skipwalk' : null;
    if (cue === null) return s.canSkip && s.seated > 0 && s.seated < SKIP_FOR ? 'skipride' : null;
    const queue = cue === 'queue' || cue === 'fast' || cue === 'gate';
    if (s.auto) return queue && s.canSkip ? 'skipqueue' : null;
    if (queue) return 'go';
    return cue === 'now' || cue === 'letgo' || cue === 'doors' ? 'off' : null;
  }
  if (s.foot === 'led') return 'skipwalk';
  if (s.foot === 'walk') return s.off ? 'way' : 'feeton';
  if (s.foot !== 'skis') return null;
  if (s.game === 'race') return s.mode !== 'crash' && s.still > 0.8 && !s.waiting ? 'restart' : null;
  if (s.mode === 'crash') return s.off && s.speed < 1 ? 'way' : null;
  if (s.station && s.speed < 6) return 'board';
  if (s.off && s.speed < 2.5) return 'way';
  return s.plough ? 'wedge' : null;
}

/** Fills `out` with everything that can be done here with one tap, for the pause. */
export function allMoves(s: TouchScene, out: TouchMove[]): void {
  out.length = 0;
  const { cue, foot } = s;
  if (s.riding) {
    const queue = cue === 'queue' || cue === 'fast';
    if (s.canSkip) out.push(s.leaving ? 'skipwalk' : s.seated > 0 ? 'skipride' : 'skipqueue');
    if (cue === 'fast') out.push('fast');
    if (queue) out.push('leave');
  } else if (foot === 'led') out.push('skipwalk');
  else if (foot === 'walk') {
    out.push('feeton');
    if (s.off) out.push('way');
  } else if (foot === 'skis' && s.game !== 'race') {
    if (s.mode !== 'crash' && s.station && s.speed < 6) out.push('board');
    if (s.off && s.speed < 1) out.push('way');
    if (s.speed < 1) out.push('feetoff');
  }
  out.push('camera');
}

/** Seconds for which another button has to make sense before it takes the place, and for which a new one is not yet pressed. */
const SETTLE = 0.3;
const GUARD = 0.25;

/**
 * Keeps one button in its place without flicker. What a lift asks for comes and goes with the moment in which it can be
 * done, also under the finger that holds it.
 */
export class OneButton {
  shown: TouchMove | null = null;
  private since = 0;
  private other = 0;

  /** Returns true when the button has changed. `held`: a finger lies on the place. */
  update(dt: number, want: TouchMove | null, held = false): boolean {
    this.since += dt;
    if (want === this.shown) {
      this.other = 0;
      return false;
    }
    this.other += dt;
    const lift = (m: TouchMove | null) => m === 'go' || m === 'off';
    if (!lift(want) && !lift(this.shown) && (held || this.other < SETTLE)) return false;
    this.shown = want;
    this.since = this.other = 0;
    return true;
  }

  /** A finger that was on its way to something else does not press what has just come up. */
  get ready(): boolean {
    return this.shown === 'off' || this.since > GUARD;
  }
}

/* ---------------------------------------------------------------- the first ride */

export type TouchHint = 'go' | 'turn' | 'stop';
export const HINTS: readonly TouchHint[] = ['go', 'turn', 'stop'];

/** Seconds of skiing before the hint how to brake, for which it stays, and after which it comes again. */
const BRAKE_AFTER = 5;
const BRAKE_FOR = 7;
const BRAKE_AGAIN = 30;

/** Shows each basic movement until the player has done it; whoever finds it out alone never sees it. */
export class FirstRide {
  /** The movement to show now. */
  hint: TouchHint | null = null;
  private left = 0;
  private right = 0;
  private fast = 0;
  private wait = 0;
  /** Seconds since the last hint but the braking was learned. */
  private late = 0;

  constructor(readonly done: Record<TouchHint, boolean> = { go: false, turn: false, stop: false }) {}

  get over(): boolean {
    return this.done.go && this.done.turn && this.done.stop;
  }

  /** `free`: the skier is on his skis and nothing else asks for attention. Returns true when a movement was learned. */
  update(dt: number, free: boolean, speed: number, t: { steer: number; push: boolean; brake: number }): boolean {
    if (this.over) {
      this.hint = null;
      return false;
    }
    const d = this.done;
    const before = Number(d.go) + Number(d.turn) + Number(d.stop);
    if (free) {
      if (t.push && speed > 1.2) d.go = true;
      if (speed > 1.5) {
        if (t.steer < -0.2) this.left += dt;
        if (t.steer > 0.2) this.right += dt;
      }
      if (this.left > 0.35 && this.right > 0.35) d.turn = true;
      this.fast = t.brake > 0.4 ? this.fast : speed;
      if (t.brake > 0.4 && speed < Math.max(1, this.fast * 0.6) && this.fast > 2.5) d.stop = true;
      /* Whoever rolls off a steep start without pushing does not need to be told how. */
      if (speed > 6) d.go = true;
    }
    const learned = Number(d.go) + Number(d.turn) + Number(d.stop) > before;
    this.wait = learned ? 1.2 : Math.max(0, this.wait - dt);
    /* Nobody has to brake to get down a run, so that hint comes for a while and again later. */
    if (d.go && d.turn && free) this.late += dt;
    const stop = speed > 3 && this.late > BRAKE_AFTER && (this.late - BRAKE_AFTER) % BRAKE_AGAIN < BRAKE_FOR;
    const next = !d.go ? (speed < 4 ? 'go' : null) : !d.turn ? (speed > 1.5 ? 'turn' : null) : stop ? 'stop' : null;
    this.hint = free && this.wait === 0 ? next : null;
    return learned;
  }
}

/** A hint without the keys a phone does not have: only what is left as a sentence is worth showing. */
export function touchPrompt(text: string): string | null {
  return text.includes('[') ? null : text;
}
