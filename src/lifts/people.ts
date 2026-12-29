import { RAGDOLL_POINTS, type LiftStance, type LiftType, type SkierState, type SkiState } from '../core/types';
import type { Walker } from '../physics/walk';
import type { Berth } from './alight';

const v3 = () => ({ x: 0, y: 0, z: 0 });

const ski = (): SkiState => ({
  pos: v3(), fwd: { x: 0, y: 0, z: -1 }, up: { x: 0, y: 1, z: 0 }, right: { x: 1, y: 0, z: 0 },
  edge: 0, load: 390, slip: 0, flex: 0, contact: true, segments: new Float32Array(0),
});

/** A person who is moved by the lifts and not by the physics. */
function newSkier(kind: LiftType): SkierState & { lift: LiftStance } {
  return {
    time: 0, mode: 'idle', com: v3(), vel: v3(), speed: 0, heading: 0, skis: [ski(), ski()],
    lean: 0, angulation: 0, flexion: [0.22, 0.22], foreAft: 0, counter: 0, tuck: 0, wedge: 0, g: 1, airTime: 0, curvature: 0, skid: 0,
    forces: { gravity: v3(), snowNormal: v3(), snowLateral: v3(), friction: v3(), drag: v3() },
    polePlant: [0, 0], stroke: -1, spring: 0, gait: { kind: 'none', phase: 0, side: 0, speed: 0 }, carry: 0,
    ragdoll: new Float32Array(RAGDOLL_POINTS * 3), crashReason: '',
    lift: { kind, phase: 'queue', seat: null, sit: 0, bar: 0, look: 0 },
  };
}

/** Where somebody is: free, in line, between gate and carrier, on the carrier, or leaving at the top. */
export type Stage = 'free' | 'line' | 'go' | 'seat' | 'off';

/** Outline of a standing skier: skis of 1.7 m, 0.95 m of them in front of the boots. */
export const SKI_FRONT = 0.95;
export const SKI_BACK = 0.75;
export const SKI_HALF = 0.17;

/** Two side steps into the lane beside, seconds on skis and on foot, and how high a ski is lifted, metres. */
const SIDLE = 1.24;
const SIDLE_FOOT = 1.1;
const RAISE = 0.07;
const ease = (t: number) => {
  const c = t < 0 ? 0 : t > 1 ? 1 : t;
  return c * c * (3 - 2 * c);
};

export class Person {
  readonly s = newSkier('chair_lift');
  readonly seat = new Float32Array(16);
  stage: Stage = 'free';
  player = false;
  /** Queue lane, metres to its gate, speed. */
  lane = 0;
  u = 0;
  v = 0;
  /** Sideways distance from the middle of the lane, metres. */
  side = 0;
  /** How this person stands: a little off the middle, a little turned, slower or quicker to react. */
  sway = 0;
  turned = 0;
  delay = 0.7;
  /** Room left to the person in front on top of the usual distance, metres. */
  space = 0;
  /** Weight on one leg, metres to the side; how much lower and how far twisted this person stands; pace of the changes. */
  private shift = 0;
  private low = 0;
  private twist = 0;
  private pace = 0;
  private start = 0;
  private rise = 0;
  private calm = 1;
  react = 0;
  /** Seat, number of the arrival it belongs to, way from the gate to the loading place and distance covered. */
  place = 0;
  arrival = 0;
  len = 0;
  along = 0;
  /** Door time of the arrival at which a cabin is reached, lift seconds. */
  door = 0;
  /** Seconds since the first side step, -1 for somebody who does not step sideways. */
  sidling = -1;
  /** Sideways offset at the start, way along the lane that is left, and the lane that is not free of the skis yet. */
  private wide = 0;
  private shiftU = 0;
  old = -1;
  /** Sideways place of each ski from the body, and its height, metres. */
  private readonly foot = [0, 0];
  private readonly up = [0, 0];
  /** Not at the place in line yet, but on the way to it. */
  hold = false;
  /** Drawn once since standing still. */
  still = false;
  /** Lift seconds to the arrival when the seat touched, and how far the standing place was from the touching point. */
  since = 0;
  readonly from = { x: 0, y: 0, z: 0, hx: 0, hz: -1 };
  /** Way off the lift: lift index, distance, sideways offset. */
  lift = -1;
  off = 0;
  /** Out of a cabin: the place for putting the skis on, who moves his feet there, and the direction in which he stands then. */
  berth: Berth | null = null;
  walker: Walker | null = null;
  aim = 0;
  /** He has got there; seconds since he left the way, and for which others have kept him waiting. */
  there = false;
  clock = 0;
  wait = 0;
  /** Where his skis lie. */
  readonly lay = { x: 0, z: 0 };
  /** Last drawn position on the snow. */
  x = 0;
  y = 0;
  z = 0;
  hx = 0;
  hz = -1;
  private stepped = 0;

  /** Puts the skis on the snow. `rise`: climb of the snow per metre along the skis. */
  stand(x: number, y: number, z: number, hx: number, hz: number, rise: number, speed: number, dt: number): void {
    const { s } = this;
    const c = 1 / Math.sqrt(1 + rise * rise);
    const n = rise * c;
    for (let i = 0; i < 2; i++) {
      const k = s.skis[i];
      const q = i ? 1 : -1;
      // One ski a little ahead, a different one for everybody.
      const b = 0.05 * q * (this.turned > 0 ? 1 : -1);
      const w = 0.115 * q + (this.sidling < 0 ? 0 : this.foot[i]);
      const lift = this.sidling < 0 ? 0 : this.up[i];
      k.fwd.x = hx * c; k.fwd.y = n; k.fwd.z = hz * c;
      k.up.x = -hx * n; k.up.y = c; k.up.z = -hz * n;
      k.right.x = -hz; k.right.y = 0; k.right.z = hx;
      k.pos.x = x - hz * w + hx * b;
      k.pos.y = y + rise * b + lift;
      k.pos.z = z + hx * w + hz * b;
      k.lifted = lift > 0.006;
    }
    this.move(x, y, z, hx, hz, dt);
    this.rise = n;
    s.speed = speed;
    this.rest(this.stage === 'line' ? 1 - Math.min(1, speed / 0.6) : 0, dt);
    s.mode = speed > 0.05 ? 'ski' : 'idle';
    // Shuffling: short steps of about 0.35 m.
    this.stepped = (this.stepped + (speed * dt) / 0.7) % 1;
    if (this.sidling >= 0) return;
    s.gait.phase = this.stepped;
    s.gait.speed = speed;
  }

  /** On foot at `v` m/s: a pair of steps is 1.3 m long. */
  stride(v: number, dt: number): void {
    const { gait } = this.s;
    gait.kind = v > 0.1 ? 'walk' : 'none';
    gait.speed = v;
    gait.phase = (gait.phase + (v * dt) / 1.3) % 1;
  }

  /** On a floor or on snow of height `y` with the skis in the hand. */
  afoot(x: number, y: number, z: number, heading: number, v: number, dt: number): void {
    const { seat: m } = this;
    const hx = Math.sin(heading);
    const hz = -Math.cos(heading);
    m[0] = -hz; m[1] = 0; m[2] = hx; m[3] = 0;
    m[4] = 0; m[5] = 1; m[6] = 0; m[7] = 0;
    m[8] = -hx; m[9] = 0; m[10] = -hz; m[11] = 0;
    m[12] = x; m[13] = y + 0.02; m[14] = z; m[15] = 1;
    this.s.lift.seat = m;
    this.sitOn(0, 0, dt, 0.02);
    this.stride(v, dt);
  }

  /** Where he is when somebody else moves him. */
  set(x: number, z: number, heading: number): void {
    this.x = x;
    this.z = z;
    this.hx = Math.sin(heading);
    this.hz = -Math.cos(heading);
  }

  /** Starts two side steps from the lane `from`; `side`: where he stands seen from the new one, `du`: way along the lane. */
  sidle(from: number, side: number, du: number): void {
    this.old = from;
    this.sidling = this.v = 0;
    this.side = this.wide = side;
    this.shiftU = du;
    this.u += du;
    const { gait } = this.s;
    gait.kind = this.s.carry ? 'none' : 'side';
    gait.side = side < 0 ? 1 : -1;
    gait.speed = Math.abs(side) / SIDLE;
  }

  /** One ski goes, takes the weight, and the other one follows; twice. */
  sidestep(dt: number): void {
    const { foot, up } = this;
    const { gait } = this.s;
    this.sidling += dt;
    const h = (this.sidling / (this.s.carry ? SIDLE_FOOT : SIDLE)) * 4;
    if (h >= 4) {
      this.sidling = this.old = -1;
      this.side = foot[0] = foot[1] = up[0] = up[1] = 0;
      gait.kind = 'none';
      gait.side = 0;
      return;
    }
    const n = Math.floor(h);
    const u = h - n;
    const first = this.wide < 0 ? 1 : 0;
    const now = n % 2 ? 1 - first : first;
    const go = ease((u - 0.1) / 0.78);
    // Share of the way behind each ski: the first one is a step ahead.
    const lead = (n >> 1) + (n % 2 ? 1 : go);
    const last = (n >> 1) + (n % 2 ? go : 0);
    const mid = (lead + last) / 4;
    this.side = this.wide * (1 - mid);
    foot[first] = -this.wide * (lead / 2 - mid);
    foot[1 - first] = -this.wide * (last / 2 - mid);
    up[now] = RAISE * Math.sin(Math.PI * Math.max(0, Math.min(1, (u - 0.06) / 0.86)));
    up[1 - now] = 0;
    gait.phase = (now ? 0.5 : 0) + 0.5 * Math.min(0.9999, u);
    if (Math.abs(this.side) < 0.45 * Math.abs(this.wide)) this.old = -1;
  }

  /** Way along the lane that he still has to cover while he steps sideways, metres. It is done with the first step. */
  get behind(): number {
    return this.sidling < 0 ? 0 : this.shiftU * (1 - ease(this.sidling / 0.5));
  }

  /** Centre of mass over the skis. Who waits (`target` = 1) puts the weight on one leg and now and then on the other. */
  rest(target: number, dt: number): void {
    const { s, x, y, z, hx, hz } = this;
    const calm = (this.calm += Math.max(-1.5 * dt, Math.min(1.5 * dt, target - this.calm)));
    const turn = Math.max(-1, Math.min(1, 2.2 * Math.sin(this.start + s.time * this.pace)));
    const side = this.shift * turn * calm;
    const ahead = 0.045 - this.rise * 0.35;
    s.com.x = x + hx * ahead - hz * side;
    s.com.y = y + 0.975 - this.low * calm;
    s.com.z = z + hz * ahead + hx * side;
    s.counter = this.twist * turn * calm;
    s.flexion[0] = s.flexion[1] = 0.22 + 3 * this.low * calm;
  }

  /** Everybody stands differently. `r`: random numbers 0..1. `foot`: with the skis in the hand. */
  character(r: (k: number) => number, foot: boolean): void {
    this.sway = (r(1) - 0.5) * 0.2;
    this.turned = (r(2) - 0.5) * (foot ? 0.6 : 0.28);
    this.delay = 0.5 + 0.5 * r(3);
    this.space = 0.45 * r(4);
    this.shift = foot ? 0 : 0.015 + 0.025 * r(6);
    this.low = foot ? 0 : 0.045 * r(7);
    this.twist = (r(8) - 0.5) * 1.8;
    this.pace = 0.3 + 0.35 * r(9);
    this.start = 6.283 * r(10);
  }

  /** Puts the person on a carrier; `m` is the frame of the seat or of the cabin floor. */
  sitOn(up: number, bar: number, dt: number, stand: number): void {
    const { s, seat: m } = this;
    const x = m[12];
    const y = m[13];
    const z = m[14];
    this.move(x, y, z, -m[8], -m[10], dt);
    // Sitting, the centre of mass is 0.35 m above the seat; standing, 0.975 m above the snow.
    const h = 0.975 - stand + (0.35 - 0.975 + stand) * up;
    s.com.x = x + m[4] * h;
    s.com.y = y + m[5] * h;
    s.com.z = z + m[6] * h;
    s.mode = 'lift';
    s.lift.sit = up;
    s.lift.bar = bar;
  }

  private move(x: number, y: number, z: number, hx: number, hz: number, dt: number): void {
    const { s } = this;
    if (dt > 0) {
      const k = 1 / dt;
      const vx = (x - this.x) * k;
      const vy = (y - this.y) * k;
      const vz = (z - this.z) * k;
      const v = Math.sqrt(vx * vx + vy * vy + vz * vz);
      // A new place is not a movement.
      const real = v > 25 ? 0 : 1;
      s.vel.x = vx * real;
      s.vel.y = vy * real;
      s.vel.z = vz * real;
      s.speed = Math.min(25, v);
      s.time += dt;
    }
    s.heading = Math.atan2(hx, -hz);
    this.x = x;
    this.y = y;
    this.z = z;
    this.hx = hx;
    this.hz = hz;
  }
}

/** Reused people of all stations. */
export class People {
  readonly all: Person[] = [];
  /** Those who are on the mountain now, for the crowd renderer. */
  readonly states: SkierState[] = [];

  constructor(private readonly max: number) {}

  take(kind: LiftType, foot: boolean, seed: number): Person | null {
    let p = this.all.find((q) => q.stage === 'free');
    if (!p) {
      if (this.all.length >= this.max) return null;
      p = new Person();
      this.all.push(p);
    }
    const r = (k: number) => {
      const f = Math.sin(seed * 78.233 + k * 37.719) * 43758.5453;
      return f - Math.floor(f);
    };
    p.stage = 'line';
    p.player = p.hold = p.still = false;
    p.v = p.react = p.along = p.off = p.side = 0;
    p.berth = null;
    p.walker?.stop();
    p.sidling = p.old = -1;
    p.lift = -1;
    p.character(r, foot);
    p.s.lift.kind = kind;
    p.s.lift.phase = 'queue';
    p.s.lift.seat = null;
    p.s.lift.sit = p.s.lift.bar = p.s.lift.look = 0;
    p.s.carry = foot ? 1 : 0;
    p.s.gait.kind = 'none';
    p.s.gait.side = 0;
    return p;
  }

  release(p: Person): void {
    p.stage = 'free';
  }

  get free(): number {
    let n = this.max - this.all.length;
    for (const p of this.all) if (p.stage === 'free') n++;
    return n;
  }
}
