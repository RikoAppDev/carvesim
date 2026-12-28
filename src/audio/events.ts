import type { SkierState } from '../core/types';

/** A moment of the run that is heard once. */
export type Cue = 'land' | 'plant' | 'skistep' | 'release' | 'latch' | 'clatter' | 'tumble' | 'shuffle' | 'turnstile' | 'seat' | 'bar' | 'ramp';

/** `force` is 0..1. */
export type Emit = (cue: Cue, force: number) => void;

/** Vertical speed of a landing that is as loud as landings get, m/s. */
const HARD_LANDING = 9;
/** Acceleration by the snow against a falling body from which a blow is heard, m/s². */
const KNOCK = 26;
/** Change of speed in one frame of the loudest blow, m/s. */
const HARD_KNOCK = 1.5;
/** Seconds between two knocks of a fall. */
const KNOCK_GAP = 0.16;
/** Metres of shuffling in a queue for one push of the skis. */
const PUSH = 0.8;
/* Points of the change at which a ski is let go, clicks in and hits the snow: see the sequence in walk.ts. */
const OFF = [0.18, 0.38] as const;
const PICKED = 0.76;
const LAID = 0.76;
const ON = [0.35, 0.15] as const;

const up = (from: number, to: number, at: number) => from < at && to >= at;
const down = (from: number, to: number, at: number) => from > at && to <= at;

/** Turns the state of the skier, read once per frame, into moments to be heard. Allocates nothing. */
export class SkierEvents {
  private x = 0;
  private y = 0;
  private z = 0;
  private vx = 0;
  private vy = 0;
  private vz = 0;
  private airV = 0;
  private air = false;
  private crashed = false;
  private quiet = 0;
  private carry = 0;
  private walked = 0;
  private phase: string | null = null;
  private sit = 0;
  private bar = 0;
  private readonly plant = [0, 0];
  private readonly lifted = [false, false];

  /** Takes the state as given, without any sound: a new run or a jump to another place. */
  reset(s: SkierState): void {
    this.x = s.com.x;
    this.y = s.com.y;
    this.z = s.com.z;
    this.vx = s.vel.x;
    this.vy = s.vel.y;
    this.vz = s.vel.z;
    this.airV = this.walked = this.quiet = 0;
    this.air = s.mode === 'air';
    this.crashed = s.mode === 'crash';
    this.carry = s.carry;
    this.phase = null;
    this.sit = this.bar = 0;
    for (let i = 0; i < 2; i++) {
      this.plant[i] = s.polePlant[i];
      this.lifted[i] = !!s.skis[i].lifted;
    }
  }

  update(s: SkierState, dt: number, emit: Emit): void {
    if (dt <= 0) return;
    if (Math.abs(s.com.x - this.x) + Math.abs(s.com.y - this.y) + Math.abs(s.com.z - this.z) > 3) return this.reset(s);

    const air = s.mode === 'air';
    if (air) this.airV = Math.max(this.airV, -s.vel.y);
    else {
      if (this.air && s.mode === 'ski' && this.airV / HARD_LANDING > 0.12) emit('land', Math.min(1, this.airV / HARD_LANDING));
      this.airV = 0;
    }
    this.air = air;

    for (let i = 0; i < 2; i++) {
      if (s.polePlant[i] > 0.5 && this.plant[i] <= 0.5) emit('plant', 1);
      this.plant[i] = s.polePlant[i];
      const lifted = !!s.skis[i].lifted;
      if (this.lifted[i] && !lifted && (s.mode === 'ski' || s.mode === 'idle')) emit('skistep', Math.min(1, 0.4 + s.speed / 7));
      this.lifted[i] = lifted;
    }

    this.change(s, emit);
    this.fall(s, dt, emit);
    this.lift(s, dt, emit);

    this.x = s.com.x;
    this.y = s.com.y;
    this.z = s.com.z;
    this.vx = s.vel.x;
    this.vy = s.vel.y;
    this.vz = s.vel.z;
  }

  /** Skis being taken off and put on. */
  private change(s: SkierState, emit: Emit): void {
    const a = this.carry;
    const b = s.carry;
    this.carry = b;
    if (Math.abs(b - a) > 0.2) return;
    if (b > a) {
      for (const at of OFF) if (up(a, b, at)) emit('release', 1);
      if (up(a, b, PICKED)) emit('clatter', 0.7);
    } else if (b < a) {
      /* `carry` runs down while they are put on. */
      if (down(a, b, LAID)) emit('clatter', 1);
      for (const at of ON) if (down(a, b, at)) emit('latch', 1);
    }
  }

  /** Blows of the snow against a falling body: what changes its speed besides gravity. */
  private fall(s: SkierState, dt: number, emit: Emit): void {
    const crashed = s.mode === 'crash';
    this.quiet -= dt;
    if (crashed && this.crashed && this.quiet <= 0) {
      const knock = Math.hypot(s.vel.x - this.vx, s.vel.y - this.vy + 9.81 * dt, s.vel.z - this.vz);
      if (knock > KNOCK * dt) {
        emit('tumble', Math.min(1, knock / HARD_KNOCK));
        this.quiet = KNOCK_GAP;
      }
    } else if (crashed && !this.crashed) this.quiet = KNOCK_GAP;
    this.crashed = crashed;
  }

  private lift(s: SkierState, dt: number, emit: Emit): void {
    const l = s.mode === 'lift' ? s.lift : null;
    if (!l) {
      this.phase = null;
      return;
    }
    if (this.phase === null) {
      this.phase = l.phase;
      this.sit = l.sit;
      this.bar = l.bar;
      this.walked = 0;
    }
    const cabin = l.kind === 'gondola' || l.kind === 'cable_car' || l.kind === 'funicular';
    if (l.phase !== this.phase) {
      if (this.phase === 'queue' && l.phase === 'board') emit('turnstile', 1);
      /* A chair is heard when it takes the weight; a cabin and a tow have no such moment. */
      if (l.phase === 'ride' && l.kind !== 'chair_lift') emit('seat', cabin ? 0.6 : 1);
      if (l.phase === 'exit') emit(cabin ? 'turnstile' : 'ramp', 1);
      this.phase = l.phase;
    }
    if (up(this.sit, l.sit, 0.5)) emit('seat', 1);
    if (up(this.bar, l.bar, 0.5) || down(this.bar, l.bar, 0.5)) emit('bar', 1);
    this.sit = l.sit;
    this.bar = l.bar;
    if ((l.phase === 'queue' || l.phase === 'board') && l.sit < 0.1 && s.speed > 0.25) {
      this.walked += s.speed * dt;
      if (this.walked > PUSH) {
        this.walked = 0;
        emit('shuffle', Math.min(1, s.speed / 2));
      }
    }
  }
}
