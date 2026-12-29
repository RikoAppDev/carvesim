import { Matrix4 } from 'three';
import type { Lift, LiftStance, SkierState, V3 } from '../core/types';
import { hypot2 } from './hypot';
import { openFrom, type Spot } from './corral';
import type { Drive, Pendulum } from './drive';
import type { ExitPath } from './exit';
import type { CarrierPose, Loop, Shuttle } from './loop';
import type { Person } from './people';
import { SWITCH } from './profile';
import type { LiftControl, StationQueue } from './queue';
import { across, ASIDE, leaveRamp, pushOff, RISE, SLIP, STEP_OFF, TURN, type Leave, type Ramp } from './unload';

/** What the player should know or do now; the interface has a text for each. */
export type LiftCue = 'queue' | 'fast' | 'gate' | 'line' | 'bar' | 'ready' | 'early' | 'now' | 'drag' | 'letgo' | 'belt' | 'doors' | 'stopped';
/** Lines of the attendant and of the people in the queue. */
export type LiftSay = 'full' | 'rail' | 'skis' | 'closed' | 'late' | 'missed' | 'helped' | 'clear' | 'thanks' | 'way';

export interface LiftRide {
  readonly lift: Lift;
  /** 0..1 */
  readonly progress: number;
  /** Seconds. */
  readonly remaining: number;
  /**
   * Seat surface centre (chair), floor spot (cabin) or hip point on the track (drag lift); -Z forward, Y up.
   * While the player stands on the snow it is the same point of a standing skier: 0.48 m (chair), 0.9 m (drag lift)
   * or 0.02 m above the snow.
   */
  readonly matrix: Matrix4;
  readonly velocity: V3;
  /** Centre of mass of the player. */
  readonly com: V3;
  /** Writes the skis into `s` while the player steps into the lane beside; false while `matrix` says where he stands. */
  steps(s: SkierState, dt: number): boolean;
  readonly done: boolean;
  /** Where the player is when the ride ends, his heading and speed. */
  readonly exit: { x: number; z: number; heading: number; speed: number };
  /** Direction of the planned way to the piste, seen from the place where the ride ends. */
  readonly hint: number;
  /** queue: in line, board: from the gate to the carrier, ride: on it, exit: getting off. */
  readonly phase: 'queue' | 'board' | 'ride' | 'exit';
  /** False while the player stands on the skis: in the queue and when gliding off. */
  readonly seated: boolean;
  /** For the pose solver. */
  readonly stance: LiftStance;
  readonly cue: LiftCue | null;
  /**
   * How far the view should turn away from the heading, radians, so that the player sees the carrier come from behind;
   * null leaves the view to the player.
   */
  readonly aside: number | null;
  /** What the player does; to be set before `update`. */
  readonly input: LiftControl;
  update(dt: number): void;
  /** In the queue: to the loading line. On the way: to shortly before the exit, never past it. On foot out of a cabin: to the snow. */
  skip(): void;
  /** True while `skip` would leave something out. */
  readonly canSkip: boolean;
}

/** The view stands beside the way of the chair and not in it. */
const SIDE_VIEW = -0.87;

export const smooth01 = (t: number) => {
  const c = t < 0 ? 0 : t > 1 ? 1 : t;
  return c * c * (3 - 2 * c);
};
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

/** Moving part of a lift as the ride needs it. */
export interface Carriage {
  loop: Loop | null;
  shuttle: Shuttle | null;
  /** Lift clock, seconds. */
  clock: number;
  readonly drive: Drive;
  /** Swing of all carriers from slowing down and starting. */
  readonly rock: Pendulum;
  /** Carrier that carries the player and its longitudinal swing, for the renderer. */
  rider: number;
  sway: number;
  /** The rider holds the bar of a drag lift. */
  held: boolean;
  /** Cord end of a drag lift, world position. */
  hip: V3;
}

export interface RideSetup {
  lift: Lift;
  car: Carriage;
  queue: StationQueue;
  me: Person;
  /** Moves the lift with its queue and its passengers. */
  advance: (dt: number) => void;
  /** Snow surface including the levelled station areas. */
  ground: (x: number, z: number) => number;
  /** Floor of the bottom station: the same, or the platform of a railway. */
  floor: (x: number, z: number) => number;
  /** World position of a place in the frame of the queue. */
  world: (s: Spot, out: { x: number; z: number; hx: number; hz: number }) => void;
  /** Frame of a seat at a table time. */
  seatAt: (tau: number, place: number, sway: number, out: Float32Array, pose: CarrierPose) => void;
  exit: ExitPath;
  /** Way off the ramp for the skier who gets off so many seconds after the line; null for cabins. */
  ramp: ((late: number) => Ramp) | null;
  /** Metres of raised platform before the way goes down to the snow. */
  deck: number;
  /** End of the way on foot, metres. */
  walk: number;
  /** Speed at which somebody who walks out of a cabin does not run into the people ahead of him. */
  free: (x: number, z: number, heading: number) => number;
  /** He is at the end of it at once: nobody is to stand there. */
  makeRoom: (x: number, z: number) => void;
  seatDrop: number;
  stand: number;
  platform1: number;
  /** Arc positions of tower passages as lift-table times, ascending. */
  towers: Float32Array;
  kind: 'hang' | 'drag' | 'belt' | 'rail';
  /** Table times of boarding and of the unloading line. */
  tStart: number;
  tEnd: number;
  /** Speed of a carrier at the loading line, m/s. */
  slow: number;
  say: (key: LiftSay) => void;
  /** The clock of the lift has been set forward. */
  skipped: () => void;
  release: () => void;
}

/** Seconds after which he goes on although somebody stands in his way out of a cabin. */
const PATIENCE = 9;
/** Height of the centre of mass with boots and skis while standing, and as the physics sets it up. */
const STAND = 0.95;
const COM = 0.885;
/** Centre of mass above the seat of a sitting skier. */
const SEATED = 0.35;
/** Half of the time in which the player can get off, seconds around the unloading line. */
export const WINDOW = 0.9;
/** The flap at the end of a belt reacts sooner, seconds behind the line. */
export const BELT_LATE = 0.35;
/** Seconds from standing to sitting, or for the step into a cabin. */
/** How far to the right of the stem a rider of a T-bar for two stands, metres. */
export const abreast = (l: Lift, place: number) => (l.type === 'drag_lift' && l.seats > 1 ? 0.3 - 0.6 * place : 0);

export const settleTime = (cabin: boolean) => (cabin ? 1.6 : 0.4);
/** Seconds for which the doors of a cabin stay open at the top before the attendant comes. */
const DOORS = 13;
const LEAD = 13.5;

/**
 * Moves somebody from the snow to a seat that comes from behind: the seat pushes him from standing to its own speed.
 * `t`: lift seconds since the touch, `m`: frame of the seat, changed in place.
 */
export function scoop(m: Float32Array, p: Person, t: number, T: number, speed: number): number {
  const u = Math.max(0, Math.min(1, t / T));
  if (u >= 1) return 1;
  const lag = t - T / 2 - T * (u * u * u - (u * u * u * u) / 2);
  const w = smooth01(u);
  const hx = -m[8];
  const hz = -m[10];
  m[12] += -hx * speed * lag + p.from.x * (1 - w);
  m[13] += p.from.y * (1 - w);
  m[14] += -hz * speed * lag + p.from.z * (1 - w);
  if (p.from.hx !== hx || p.from.hz !== hz) {
    const a = Math.atan2(p.from.hx, -p.from.hz);
    const h = a + wrap(Math.atan2(hx, -hz) - a) * w;
    m[8] = -Math.sin(h);
    m[10] = Math.cos(h);
    m[0] = m[10] * m[5];
    m[2] = -m[8] * m[5];
  }
  return w;
}

/** Remembers how far the standing place is from the point at which the seat touches. */
export function touch(m: Float32Array, p: Person, y: number, T: number, speed: number): void {
  const f = p.from;
  f.x = p.x - (m[12] - m[8] * speed * (T / 2));
  f.y = y - m[13];
  f.z = p.z - (m[14] - m[10] * speed * (T / 2));
  f.hx = p.hx;
  f.hz = p.hz;
}

export class Ride implements LiftRide {
  readonly lift: Lift;
  readonly matrix = new Matrix4();
  readonly velocity: V3 = { x: 0, y: 0, z: 0 };
  readonly com: V3 = { x: 0, y: 0, z: 0 };
  readonly exit = { x: 0, z: 0, heading: 0, speed: 0 };
  readonly input: LiftControl;
  readonly stance: LiftStance;
  hint = 0;
  phase: 'queue' | 'board' | 'ride' | 'exit' = 'queue';
  seated = false;
  progress = 0;
  remaining = 0;
  done = false;
  cue: LiftCue | null = 'queue';
  aside: number | null = null;

  /** Table time of the ridden carrier. */
  private tau = 0;
  private t = 0;
  private sit = 0;
  private readonly cabin: boolean;
  private readonly settle: number;
  private readonly seat = new Float32Array(16);
  private readonly spot: Spot = { a: 0, b: 0, ha: 0, hb: -1 };
  private readonly at = { x: 0, z: 0, hx: 0, hz: -1 };
  private readonly pose: CarrierPose = { x: 0, y: 0, z: 0, hx: 0, hz: -1, slope: 0, speed: 0, dock: 0 };
  private lastSpeed = 0;
  private swayV = 0;
  /** Player's point as drawn last. */
  private x = 0;
  private y = 0;
  private z = 0;
  private heading = 0;
  private pitch = 0;
  private fresh = true;
  private leaving = 0;

  /* getting to the end of the line */
  private walking = false;
  private speed = 0;
  private readonly via: number[] = [];

  /* getting off */
  private missed = false;
  private seatHeading = 0;
  private touched = false;
  private early = 0;
  private mode: 'glide' | 'walk' | 'slip' = 'glide';
  private leave: Leave | null = null;
  private readonly plans: Leave[] = [];
  private led = RISE;
  private strip: Ramp['strip'] | null = null;
  private along = 0;
  /** Height above the snow and its rate of change when the skier stands up. */
  private lift0 = 0;
  private liftV = 0;
  private offX = 0;
  private offZ = 0;
  private driftX = 0;
  private driftZ = 0;
  private readonly cum: Float32Array;
  private readonly rest: number;

  constructor(private readonly s: RideSetup, from: { x: number; z: number; heading: number; speed: number } | null) {
    this.lift = s.lift;
    this.input = s.queue.control;
    this.stance = { kind: s.lift.type, phase: 'queue', seat: null, sit: 0, bar: 0, look: 0 };
    this.cabin = s.kind === 'rail' || (s.kind === 'hang' && s.lift.type !== 'chair_lift');
    this.settle = settleTime(this.cabin);
    const { pts } = s.exit;
    const n = pts.length / 2;
    this.cum = new Float32Array(n);
    for (let i = 1; i < n; i++) this.cum[i] = this.cum[i - 1] + hypot2(pts[i * 2] - pts[i * 2 - 2], pts[i * 2 + 1] - pts[i * 2 - 1]);
    this.rest = Math.min(s.walk, this.cum[n - 1]);

    const { queue, me } = s;
    const { c } = queue;
    const lane = from ? queue.laneAt((from.x - c.x) * c.dx + (from.z - c.z) * c.dz, (from.z - c.z) * c.dx - (from.x - c.x) * c.dz - c.gates[0].b) : queue.shortest();
    const away = from ? this.away(lane, from.x, from.z) : Infinity;
    queue.enter(me, lane, queue.tail(lane, away), 0, 0, away);
    if (from) {
      me.hold = this.walking = true;
      this.x = from.x;
      this.z = from.z;
      this.heading = from.heading;
      this.speed = from.speed;
      this.locate();
      this.driftX = Math.sin(from.heading) * from.speed;
      this.driftZ = -Math.cos(from.heading) * from.speed;
      this.plan();
    }
    this.update(0);
  }

  update(dt: number): void {
    if (this.done) return;
    // Long steps (time lapse) are split so that the swing stays stable.
    let left = dt;
    do {
      const h = Math.min(left, 0.05);
      this.step(h);
      left -= h;
    } while (left > 1e-6 && !this.done);
    this.write(dt);
    this.tell();
  }

  private step(h: number): void {
    const { s } = this;
    const { me } = s;
    s.advance(h);
    if (this.phase === 'queue' || this.phase === 'board') {
      if (this.walking) {
        const { left, right } = this.input;
        const { queue } = s;
        const { c } = queue;
        const next = me.lane + (left ? 1 : -1);
        this.locate();
        if (left !== right) {
          if (next >= 0 && next < c.gates.length && queue.height > openFrom(c, me.lane, next) && this.over(next) > queue.height + 0.3) queue.tell('full');
          else if (queue.choose(me, next, this.speed)) this.plan();
        }
        this.input.left = this.input.right = false;
        this.approach(h);
      }
      this.leaving = this.input.out && me.stage === 'line' ? this.leaving + h : 0;
      if (this.leaving > 0.5) {
        this.write(h);
        this.x = me.x;
        this.z = me.z;
        this.heading = Math.atan2(me.hx, -me.hz);
        this.speed = 0;
        this.finish();
        return;
      }
      if (me.stage === 'go') {
        this.phase = 'board';
        s.car.rider = this.carrier();
      }
      if (me.stage === 'seat') {
        this.phase = 'ride';
        this.seated = s.car.held = true;
        s.car.rider = this.carrier();
        this.t = 0;
        this.lastSpeed = s.slow;
        this.swayV = 0;
      }
    }
    this.t += h;
    if (this.phase === 'ride') this.go(h);
    else if (this.phase === 'exit') this.getOff(h);
  }

  /** Carrier that belongs to the arrival of the player. */
  private carrier(): number {
    const { car, me } = this.s;
    return car.loop ? (((-me.arrival % car.loop.count) + car.loop.count) % car.loop.count) : 0;
  }

  /* --------------------------------------------------------------- queue */

  /** Metres from a point to the gate of a lane. */
  private away(lane: number, x: number, z: number): number {
    const { c } = this.s.queue;
    const g = c.gates[Math.max(0, Math.min(c.gates.length - 1, lane))];
    return hypot2((x - c.x) * c.dx + (z - c.z) * c.dz - g.a, (x - c.x) * -c.dz + (z - c.z) * c.dx - g.b);
  }

  steps(s: SkierState, dt: number): boolean {
    const { me } = this.s;
    if (this.phase !== 'queue' || this.walking || me.sidling < 0 || this.cabin) {
      if (this.stepped) s.gait.kind = 'none';
      return (this.stepped = false);
    }
    this.stepped = true;
    const e = this.matrix.elements;
    const y = e[13] - this.s.stand;
    const { floor } = this.s;
    const rise = floor(e[12] - e[8], e[14] - e[10]) - floor(e[12] + e[8], e[14] + e[10]);
    me.stand(e[12], y, e[14], -e[8], -e[10], rise / 2, 0, dt);
    for (let i = 0; i < 2; i++) {
      const a = s.skis[i];
      const b = me.s.skis[i];
      Object.assign(a.pos, b.pos);
      Object.assign(a.fwd, b.fwd);
      Object.assign(a.up, b.up);
      Object.assign(a.right, b.right);
      a.edge = a.slip = a.flex = 0;
      a.contact = !b.lifted;
      a.lifted = b.lifted;
    }
    Object.assign(s.gait, me.s.gait);
    s.stroke = -1;
    s.lean = s.angulation = s.foreAft = s.counter = s.tuck = s.wedge = s.spring = 0;
    s.flexion[0] = s.flexion[1] = 0.3;
    return true;
  }
  private stepped = false;

  /** Tells the line where he is. */
  private locate(): void {
    const { queue } = this.s;
    const { c } = queue;
    queue.height = c.ub ? (this.x - c.x) * -c.dz + (this.z - c.z) * c.dx - c.gates[0].b : Infinity;
    queue.column = (this.x - c.x) * c.dx + (this.z - c.z) * c.dz;
  }

  /** Nearest place to the gates at which he can turn over to a lane: behind the people whom he passes and past the barriers. */
  private over(lane: number): number {
    const { queue } = this.s;
    const { c } = queue;
    const a = (this.x - c.x) * c.dx + (this.z - c.z) * c.dz;
    let mine = 0;
    for (let k = 1; k < c.gates.length; k++) if (Math.abs(c.gates[k].a - a) < Math.abs(c.gates[mine].a - a)) mine = k;
    const step = Math.sign(lane - mine);
    let u = 0;
    for (let k = mine; k !== lane; k += step) {
      const l = queue.lanes[k];
      let last = l.length - 1;
      while (last >= 0 && (l[last].player || l[last].u > queue.height + 0.3)) last--;
      u = Math.max(u, openFrom(c, k, k + step), k === mine || last < 0 ? 0 : l[last].u + c.pitch);
    }
    return u;
  }

  /** Around the end of the fence, if the player comes from the side, and past the people in the other lanes. */
  private plan(): void {
    const { queue, me } = this.s;
    const { c } = queue;
    const a = (this.x - c.x) * c.dx + (this.z - c.z) * c.dz;
    const b = (this.x - c.x) * -c.dz + (this.z - c.z) * c.dx;
    const g = c.gates[me.lane];
    const lo = Math.min(...c.gates.map((q) => q.a)) - 0.5;
    const hi = Math.max(...c.gates.map((q) => q.a)) + 0.5;
    const end = g.b + Math.max(c.fence, c.rows * c.pitch) + 1;
    this.via.length = 0;
    if (c.ua || !c.fence || (Math.abs(a - g.a) < 0.6 && b > g.b + me.u - 0.5)) return;
    if (a > lo && a < hi) {
      // Between the fences he turns over to his lane ahead of him.
      const over = Math.max(me.u, this.over(me.lane));
      if (over <= b - g.b - (this.speed * this.speed) / 6.6 + 0.35) {
        if (over > me.u) this.via.push(g.a, g.b + over);
        return;
      }
    }
    if (b < end - 0.6 && (a < lo || a > hi || b < g.b + me.u - 0.5)) this.via.push(Math.abs(a - lo) < Math.abs(a - hi) ? lo - 0.3 : hi + 0.3, end);
    if (me.u < c.fence) this.via.push(g.a, end);
  }

  /** Speed at which he does not run into the people ahead of him, m/s. */
  private clear(): number {
    const { queue } = this.s;
    const { c } = queue;
    const near = c.foot ? 0.75 : 1.85;
    const hx = Math.sin(this.heading);
    const hz = -Math.cos(this.heading);
    let top = 9;
    for (const l of queue.lanes)
      for (const p of l) {
        // Whoever is farther from the gates waits for him.
        if (p.player || p.u > queue.height) continue;
        queue.place(p, this.spot);
        this.s.world(this.spot, this.at);
        const dx = this.at.x - this.x;
        const dz = this.at.z - this.z;
        const f = dx * hx + dz * hz;
        if (f > 0 && f < near + 2 && Math.abs(dx * -hz + dz * hx) < 0.5) top = Math.min(top, p.v + 1.3 * Math.max(0, f - near));
      }
    return top;
  }
  private stuck = 0;
  /** There is no place ahead of him any more, so he may go back. */
  private turned = false;

  /** Speed at which somebody gets ahead of him who is in the way beside him; 9 if nobody is. `da`: way across the lanes, `to`: metres from the gates at its end. */
  private beside(da: number, to: number): number {
    const { queue } = this.s;
    const { c } = queue;
    let top = 9;
    if (!c.ub || Math.abs(da) < 0.05) return top;
    for (let k = 0; k < c.gates.length; k++) {
      const off = (c.gates[k].a - queue.column) * Math.sign(da);
      if (off < 0.3 || off > 1.35 || off > Math.abs(da) + 0.6) continue;
      for (const p of queue.lanes[k]) if (!p.player && Math.abs(p.u - queue.height) < (c.foot ? 0.6 : 1.72)) top = Math.min(top, p.u > to ? 2.3 : Math.max(0, p.v - 0.6));
    }
    return top;
  }

  /** Glides from where the player is to the end of the line. */
  private approach(h: number): void {
    const { queue, me, world } = this.s;
    const { via } = this;
    const { c } = queue;
    const free = this.clear();
    queue.place(me, this.spot);
    world(this.spot, this.at);
    const lane = Math.atan2(this.at.hx, -this.at.hz);
    while (via.length) {
      this.at.x = c.x + c.dx * via[0] - c.dz * via[1];
      this.at.z = c.z + c.dz * via[0] + c.dx * via[1];
      if (hypot2(this.at.x - this.x, this.at.z - this.z) > 0.8) break;
      via.splice(0, 2);
      if (!via.length) world(this.spot, this.at);
    }
    const last = !via.length;
    let dx = this.at.x - this.x;
    let dz = this.at.z - this.z;
    const pass = this.beside(dx * c.dx + dz * c.dz, queue.height - dx * c.dz + dz * c.dx);
    if (pass < 9) {
      // Somebody is beside him: straight on until that one is out of the way.
      const on = Math.max(0, dx * c.dz - dz * c.dx);
      dx = c.dz * on;
      dz = -c.dx * on;
    }
    const d = hypot2(dx, dz);
    // The one before him goes on in a moment: he waits for that and does not turn round.
    const wait = last && c.ub && me.u > queue.height + 0.05 && !this.turned;
    const top = Math.min(2.3, last ? Math.sqrt(2 * 1.1 * d) : 2.3, free, wait ? 0 : pass);
    // Somebody has come to a stand in the way.
    this.stuck = top < 0.1 && (d > 0.3 || pass < 9) ? this.stuck + h : 0;
    if (this.stuck > 2.5) {
      this.stuck = 0;
      this.turned = true;
      queue.after(me);
      this.plan();
    }
    // The speed changes its size and its direction only as fast as somebody on skis can do it.
    const ax = (d > 1e-4 ? (dx / d) * top : 0) - this.driftX;
    const az = (d > 1e-4 ? (dz / d) * top : 0) - this.driftZ;
    const f = Math.min(1, (3.4 * h) / (hypot2(ax, az) || 1));
    this.driftX += ax * f;
    this.driftZ += az * f;
    this.x += this.driftX * h;
    this.z += this.driftZ * h;
    this.speed = hypot2(this.driftX, this.driftZ);
    const want = (last && d < 0.5) || this.speed < 0.15 ? (last && d < 0.5 ? lane : this.heading) : Math.atan2(this.driftX, -this.driftZ);
    this.heading = wrap(this.heading + Math.max(-2.6 * h, Math.min(2.6 * h, wrap(want - this.heading))));
    if (!last || Math.abs(wrap(lane - this.heading)) > 0.04) return;
    // In the lane, at the pace of the line: from here on he is one of those who wait.
    const { a, b, ha, hb } = this.spot;
    const da = (this.x - c.x) * c.dx + (this.z - c.z) * c.dz - a;
    const db = (this.x - c.x) * -c.dz + (this.z - c.z) * c.dx - b;
    const back = -da * ha - db * hb;
    const side = db * ha - da * hb;
    if (Math.abs(side) < 0.05 && back > -0.25 && (back < 0.25 || me.u + back < queue.depth)) {
      this.walking = false;
      queue.arrived(me, me.u + back, side, this.speed);
      this.speed = this.driftX = this.driftZ = 0;
    }
  }

  /* ---------------------------------------------------------------- ride */

  private go(h: number): void {
    const { s } = this;
    const { car, me, queue } = s;
    this.tau = s.tStart - queue.tau(me.arrival);
    if (s.kind === 'hang' && h > 0) {
      const v = Math.abs(this.pose.speed) * car.drive.rate;
      const acc = Math.max(-3, Math.min(3, (v - this.lastSpeed) / h));
      this.lastSpeed = v;
      const L = Math.max(2.4, s.seatDrop * 0.8);
      // Guide rails hold the carriers in the terminals.
      const { dock } = this.pose;
      this.swayV += (-(9.81 / L) * car.sway - (0.55 + 3.5 * dock) * this.swayV - (acc / L) * (1 - 0.8 * dock)) * h;
      car.sway = Math.max(-0.22, Math.min(0.22, car.sway + this.swayV * h));
    }
    this.place();
    // The ways off are worked out on the way, one per frame.
    if (s.ramp && this.plans.length < 3) this.plans.push(leaveRamp(s.ramp((this.plans.length - 1) * WINDOW * 0.8)));
    this.arrive(h);
  }

  private place(): void {
    const { s } = this;
    s.seatAt(this.tau, s.me.place, s.kind === 'hang' ? s.car.sway : 0, this.seat, this.pose);
    if (s.kind === 'hang') this.seat[13] += this.rumble();
    const w = scoop(this.seat, s.me, s.me.since - s.queue.tau(s.me.arrival), this.settle, s.slow);
    this.sit = s.lift.type === 'chair_lift' ? w : 0;
  }

  /** The end of the ride: getting off in time, or not. */
  private arrive(h: number): void {
    const { s, input } = this;
    const { drive } = s.car;
    const left = s.tEnd - this.tau;
    if (left > LEAD + 8) return;
    if (this.cabin) {
      if (left > 0) return;
      this.early += h;
      if (input.go || (input.auto && this.early > 0.6)) this.stepOff('walk');
      else if (this.early > (s.car.shuttle ? 30 : DOORS)) {
        s.say('helped');
        this.stepOff('walk');
      }
      return;
    }
    if (left <= WINDOW && !this.missed) {
      if (input.go || (input.auto && left <= 0.1)) return this.stepOff('glide');
      if (left < (s.kind === 'belt' ? -BELT_LATE : -WINDOW)) {
        this.missed = true;
        this.t = 0;
      }
    }
    if (!this.missed) return;
    if (s.kind === 'belt') {
      // The flap at the end of the belt stops it; the attendant helps the skier off.
      drive.stop(2.5);
      if (drive.rate > 0.02) return;
      if (!this.touched) s.say('helped');
      this.touched = true;
      if (this.t > 2.2 || input.go) this.stepOff('glide');
      return;
    }
    if (left < -SWITCH && !this.touched) {
      this.touched = true;
      drive.stop(4);
      s.say('missed');
    }
    if (this.touched) drive.stop(2);
    if (this.touched && drive.rate < (s.kind === 'drag' ? 0.3 : 0.02)) {
      s.say('helped');
      this.stepOff('slip');
    }
  }

  private stepOff(mode: 'glide' | 'walk' | 'slip'): void {
    const { s } = this;
    this.shake = 0;
    this.phase = 'exit';
    this.mode = mode;
    this.t = 0;
    this.along = 0;
    this.speed = Math.abs(this.pose.speed) * s.car.drive.rate;
    const m = this.seat;
    this.x = m[12];
    this.y = m[13];
    this.z = m[14];
    this.heading = this.seatHeading = Math.atan2(-m[8], m[10]);
    const { velocity: v } = this;
    this.lift0 = this.y - s.stand - s.ground(this.x, this.z);
    this.liftV = v.y - (s.ground(this.x + v.x * 0.1, this.z + v.z * 0.1) - s.ground(this.x, this.z)) / 0.1;
    s.car.held = false;
    this.seated = false;
    if (mode === 'walk') {
      this.driftX = this.velocity.x;
      this.driftZ = this.velocity.z;
      this.speed = 0;
      this.offX = m[12] - s.exit.pts[0];
      this.offZ = m[14] - s.exit.pts[1];
      return;
    }
    if (mode === 'slip' && s.ramp) {
      // The attendant leads him out of the way of the carriers.
      const ramp = s.ramp(this.tau - s.tEnd);
      this.leave = leaveRamp(ramp, true);
      this.leave.turn = wrap(this.leave.heading - this.heading);
      this.led = Math.abs(this.leave.turn) / TURN;
      this.strip = ramp.strip;
      return;
    }
    const late = (this.tau - s.tEnd) / (WINDOW * 0.8);
    if (s.ramp) while (this.plans.length < 3) this.plans.push(leaveRamp(s.ramp((this.plans.length - 1) * WINDOW * 0.8)));
    this.leave = this.plans[Math.max(0, Math.min(2, Math.round(late) + 1))] ?? null;
    const turn = this.leave ? wrap(this.leave.heading - this.heading) : 0;
    this.led = Math.max(RISE, Math.abs(turn) / TURN);
    this.leave = this.leave && { ...this.leave, turn };
  }

  private getOff(h: number): void {
    const { s } = this;
    if (this.mode === 'walk') return this.walkOut(h);
    const { kind } = s;
    const slip = this.mode === 'slip';
    // Slipping off the edge of the seat, or pushed gently by it.
    const end = slip ? SLIP : kind === 'belt' ? STEP_OFF : pushOff(Math.abs(this.pose.speed));
    this.speed += (end - this.speed) * Math.min(1, h / Math.max(h, (slip ? 0.6 : RISE) - this.t + h));
    if (this.t <= this.led + 1e-6) this.heading = wrap(this.heading + ((this.leave?.turn ?? 0) * h) / this.led);
    this.x += Math.sin(this.heading) * this.speed * h;
    this.z -= Math.cos(this.heading) * this.speed * h;
    if (this.t < this.led) return;
    if (slip) {
      this.along = this.strip?.(this.x, this.z, ASIDE) ? 0 : this.along + this.speed * h;
      if (this.along < 0.6 && this.t < 9) return;
    }
    this.finish();
  }

  /** Seconds for which somebody has been in his way. */
  private held = 0;
  /** On foot with the skis in the hand, out of the station to the snow. */
  private walkOut(h: number): void {
    const { s } = this;
    const left = this.rest - this.along;
    // Where he goes, which is not yet where he looks.
    const { x, z, along } = this;
    this.along = Math.min(this.rest, along + 0.3);
    this.follow();
    const free = left > 0.1 ? s.free(x, z, Math.atan2(this.x - x, -(this.z - z))) : 9;
    this.along = along;
    this.held = free < 0.1 ? this.held + h : 0;
    this.speed = Math.min(1.35, this.speed + 1.2 * h, Math.sqrt(2 * 1.2 * Math.max(0, left)) + 0.02, this.held > PATIENCE ? 0.6 : free);
    this.along = Math.min(this.rest, this.along + this.speed * h);
    // The carrier may be a little beside the planned spot and still moving.
    const slow = Math.exp(-h / 0.35);
    this.offX += this.driftX * h;
    this.offZ += this.driftZ * h;
    this.driftX *= slow;
    this.driftZ *= slow;
    let want = this.follow();
    if (left < 1) want = across(s.ground, this.x, this.z, want);
    const off = wrap(want - this.heading);
    this.heading = wrap(this.heading + Math.max(-2.4 * h, Math.min(2.4 * h, off)));
    if (left < 0.02 && Math.abs(off) < 0.05) {
      this.speed = 0;
      this.finish();
    }
  }

  /** Puts him on the way at `along`; returns its direction there. */
  private follow(): number {
    const { pts } = this.s.exit;
    let i = 1;
    while (i < this.cum.length - 1 && this.cum[i] < this.along) i++;
    const f = (this.along - this.cum[i - 1]) / (this.cum[i] - this.cum[i - 1] || 1);
    const rest = 1 - smooth01(this.along / 4);
    const dx = pts[i * 2] - pts[i * 2 - 2];
    const dz = pts[i * 2 + 1] - pts[i * 2 - 1];
    this.x = pts[i * 2 - 2] + dx * f + this.offX * rest;
    this.z = pts[i * 2 - 1] + dz * f + this.offZ * rest;
    return Math.atan2(dx, -dz);
  }

  private finish(): void {
    const { s } = this;
    this.done = true;
    this.progress = 1;
    this.remaining = 0;
    Object.assign(this.exit, { x: this.x, z: this.z, heading: this.heading, speed: this.speed });
    this.hint = this.ahead(12);
    s.release();
    s.car.rider = -1;
    s.car.held = false;
    s.car.sway = 0;
  }

  /** Heading to the point of the planned way `d` metres beyond the nearest one. */
  private ahead(d: number): number {
    const { pts, heading } = this.s.exit;
    const n = pts.length / 2;
    let k = 0;
    let best = Infinity;
    for (let i = 0; i < n; i++) {
      const q = hypot2(pts[i * 2] - this.x, pts[i * 2 + 1] - this.z);
      if (q < best) {
        best = q;
        k = i;
      }
    }
    while (k < n - 1 && hypot2(pts[k * 2] - this.x, pts[k * 2 + 1] - this.z) < d) k++;
    const dx = pts[k * 2] - this.x;
    const dz = pts[k * 2 + 1] - this.z;
    return hypot2(dx, dz) < 2 ? heading : Math.atan2(dx, -dz);
  }

  skip(): void {
    const { s } = this;
    if (!this.canSkip) return;
    if (this.phase === 'exit') {
      this.along = this.rest;
      this.offX = this.offZ = this.driftX = this.driftZ = 0;
      const way = this.follow();
      this.heading = across(s.ground, this.x, this.z, way);
      this.speed = 0;
      s.makeRoom(this.x, this.z);
      this.finish();
      this.fresh = true;
      this.write(0);
      this.tell();
      return;
    }
    if (this.phase !== 'ride') {
      this.walking = s.me.hold = false;
      s.queue.jump();
      this.fresh = true;
      this.update(0);
      return;
    }
    // At least two carriers before the end, so that the arrival of those ahead can be watched.
    s.car.clock += s.tEnd - this.tau - this.lead;
    s.queue.resume();
    s.car.sway = this.swayV = 0;
    this.go(0);
    this.lastSpeed = Math.abs(this.pose.speed) * s.car.drive.rate;
    this.fresh = true;
    this.write(0);
    s.skipped();
    this.tell();
  }

  /** Seconds before the end of the ride to which a skip leads. */
  private get lead(): number {
    const { kind, car } = this.s;
    return kind === 'belt' ? 7 : this.cabin ? LEAD : Math.max(LEAD, 2 * (car.loop?.headway ?? 0) + 0.3);
  }

  get canSkip(): boolean {
    const { me, tEnd } = this.s;
    if (this.phase === 'ride') return tEnd - this.tau > this.lead + 1;
    if (this.phase === 'exit') return !this.done && this.mode === 'walk' && this.rest - this.along > 1.5;
    return !this.done && (me.stage === 'line' || (me.stage === 'go' && this.s.queue.tau(me.arrival) > 6));
  }

  /** Rumble of the sheaves: a few millimetres at the beat of the wheels while the grip runs over a tower. */
  private rumble(): number {
    const w = this.tower;
    return (this.shake = w * w * (0.006 * Math.sin(this.tau * 62) + 0.004 * Math.sin(this.tau * 101)));
  }

  /** 1 while the grip is on the sheaves of a tower, 0 between the towers. */
  get tower(): number {
    if (this.phase !== 'ride') return 0;
    const t = this.s.towers;
    let near = 1e9;
    for (let i = 0; i < t.length; i++) near = Math.min(near, Math.abs(t[i] - this.tau));
    return Math.max(0, 1 - near / 0.7) * this.s.car.drive.rate;
  }

  private tell(): void {
    const { s, stance } = this;
    const { queue, me } = s;
    const left = s.tEnd - this.tau;
    stance.phase = this.phase;
    const on = this.tau - s.tStart;
    if (this.cabin || s.kind === 'belt') this.aside = null;
    // He leaves the standing chair at its end: from behind him the view would go through the chair.
    else if (this.phase === 'exit' && this.mode === 'slip') {
      const a = this.seatHeading - this.heading;
      this.aside = Math.atan2(Math.sin(a), Math.cos(a));
    }
    // Grows with the turn from the queue into the direction of the line, and goes back once the carrier has left the station.
    else if (this.phase === 'board') this.aside = SIDE_VIEW * Math.max(0, Math.min(1, Math.atan2(this.spot.ha, -this.spot.hb) / (Math.PI / 2)));
    else this.aside = this.phase === 'ride' && on < 9 ? (on < 1.5 ? SIDE_VIEW : 0) : null;
    stance.sit = this.phase === 'exit' ? this.sit * (1 - smooth01(this.t / 0.55)) : this.sit;
    stance.look = me.stage === 'go' ? me.s.lift.look : 0;
    stance.stem = -abreast(s.lift, me.place);
    stance.bar = this.phase === 'ride' && s.lift.type === 'chair_lift' ? smooth01((this.tau - s.tStart - 3) / 2.5) * smooth01((left - 4) / 2.5) : 0;
    if (this.done) this.cue = null;
    else if (this.phase === 'queue') this.cue = queue.gate ? 'gate' : queue.canPass ? 'fast' : 'queue';
    else if (this.phase === 'board') this.cue = me.len - me.along > 0.3 ? 'gate' : 'line';
    else if (this.phase === 'exit') this.cue = null;
    else if (this.cabin) this.cue = left <= 0 ? 'doors' : null;
    else if (this.missed) this.cue = 'stopped';
    else if (s.kind === 'belt') this.cue = left < WINDOW ? 'now' : left < 5 ? 'belt' : null;
    else if (left < WINDOW) this.cue = s.kind === 'drag' ? 'letgo' : 'now';
    else if (left < 3.6) this.cue = this.input.go ? 'early' : s.kind === 'drag' ? 'drag' : 'ready';
    else if (left < 11) this.cue = s.kind === 'drag' ? 'drag' : 'bar';
    else this.cue = null;
  }

  private write(dt: number): void {
    const { s } = this;
    const m = this.seat;
    let x = this.x;
    let y = this.y;
    let z = this.z;
    let hx: number;
    let hz: number;
    let c = 1;
    let q = 0;
    let sit = 0;
    if (this.phase === 'ride') {
      x = m[12];
      y = m[13];
      z = m[14];
      hx = -m[8];
      hz = -m[10];
      const l = hypot2(hx, hz) || 1;
      hx /= l;
      hz /= l;
      c = m[5];
      q = -m[9];
      sit = this.sit;
    } else if (this.phase === 'exit') {
      hx = Math.sin(this.heading);
      hz = -Math.cos(this.heading);
      const g = s.ground(x, z);
      if (this.mode === 'walk') {
        // From the platform down to the snow within the first metres.
        const off = smooth01((this.along - s.deck) / 7);
        y = Math.max(g, s.platform1 + (g - s.platform1) * off) + s.stand;
        y = m[13] + (y - m[13]) * smooth01(this.along / 1.5);
      } else {
        const T = s.kind === 'belt' ? 1.1 : 0.6;
        const u = Math.min(1, this.t / T);
        y = g + s.stand + this.lift0 * (1 - smooth01(u)) + this.liftV * T * u * (1 - u) * (1 - u);
      }
      sit = s.lift.type === 'chair_lift' ? 1 - smooth01(this.t / 0.55) : 0;
    } else {
      if (!this.walking) {
        s.queue.place(s.me, this.spot);
        s.world(this.spot, this.at);
        x = this.at.x;
        z = this.at.z;
        hx = this.at.hx;
        hz = this.at.hz;
      } else {
        hx = Math.sin(this.heading);
        hz = -Math.cos(this.heading);
      }
      y = s.floor(x, z) + s.stand;
    }
    const e = this.matrix.elements;
    e[0] = -hz; e[1] = 0; e[2] = hx; e[3] = 0;
    e[4] = -hx * q; e[5] = c; e[6] = -hz * q; e[7] = 0;
    e[8] = -hx * c; e[9] = -q; e[10] = -hz * c; e[11] = 0;
    e[12] = x; e[13] = y; e[14] = z; e[15] = 1;
    if (this.done) {
      this.velocity.x = hx * this.speed;
      this.velocity.z = hz * this.speed;
    } else if (dt > 0 && !this.fresh) {
      const k = 1 / dt;
      this.velocity.x = (x - this.lx) * k;
      this.velocity.y = (y - this.shake - this.ly) * k;
      this.velocity.z = (z - this.lz) * k;
    } else if (this.fresh) this.velocity.x = this.velocity.y = this.velocity.z = 0;
    // On a slope the body stands square to the skis, as the physics sets it up afterwards.
    let pitch = 0;
    if (this.phase === 'exit' && this.mode !== 'walk') {
      const a = s.ground(x - hx * 0.5, z - hz * 0.5) - s.ground(x + hx * 0.5, z + hz * 0.5);
      pitch = Math.atan(a) * smooth01(this.t / this.led);
    }
    this.pitch = dt > 0 ? this.pitch + (pitch - this.pitch) * Math.min(1, dt / 0.12) : pitch;
    // On the skis the body sinks into its working height; who walks stays upright.
    const f = this.phase === 'exit' && this.mode !== 'walk' ? smooth01(this.t / this.led) : 0;
    const tall = STAND + (COM - STAND) * f;
    const up = Math.cos(this.pitch) * tall - s.stand;
    this.com.x = x + hx * Math.sin(this.pitch) * tall;
    this.com.y = y + up + (SEATED - up) * sit;
    this.com.z = z + hz * Math.sin(this.pitch) * tall;
    this.fresh = false;
    this.lx = x;
    this.ly = y - this.shake;
    this.lz = z;
    // The person of the player keeps the place in line for the others.
    s.me.x = x;
    s.me.y = y - s.stand;
    s.me.z = z;
    s.me.hx = hx;
    s.me.hz = hz;
    if (this.done) return;
    const way = s.tEnd - s.tStart;
    this.remaining = this.phase === 'exit' ? 0 : this.phase === 'ride' ? Math.max(0, s.tEnd - this.tau) : way + Math.max(0, s.me.stage === 'go' ? s.queue.tau(s.me.arrival) : (s.queue.ahead + 1) * s.queue.c.period);
    this.progress = this.phase === 'ride' ? Math.max(0, Math.min(1, (this.tau - s.tStart) / way)) : this.phase === 'exit' ? 1 : 0;
  }
  /** Part of the height that is only rumble and no travel. */
  private shake = 0;
  private lx = 0;
  private ly = 0;
  private lz = 0;
}
