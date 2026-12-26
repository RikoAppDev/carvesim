import { Matrix4 } from 'three';
import type { Lift, TerrainSampler, V3 } from '../core/types';
import type { ExitPath } from './exit';
import { newPose, type CarrierPose, type Loop, type Shuttle } from './loop';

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
  /** Centre of mass of the player while he stands on the snow. */
  readonly com: V3;
  readonly done: boolean;
  readonly exit: { x: number; z: number; heading: number };
  /** board: walking to the carrier, ride: on it, exit: gliding off on the snow. */
  readonly phase: 'board' | 'ride' | 'exit';
  /** False while the player stands on the skis: at the loading board and when gliding off. */
  readonly seated: boolean;
  update(dt: number): void;
  skip(): void;
}

export const smooth01 = (t: number) => {
  const c = t < 0 ? 0 : t > 1 ? 1 : t;
  return c * c * (3 - 2 * c);
};

/** Moving part of a lift as the ride needs it. */
export interface Carriage {
  loop: Loop | null;
  shuttle: Shuttle | null;
  /** Lift clock, seconds. The ride advances it while it is active. */
  clock: number;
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
  terrain: TerrainSampler;
  /** Snow surface including the levelled station areas. */
  ground: (x: number, z: number) => number;
  /** Where the player starts to walk to the loading board. */
  wait: { x: number; z: number };
  exit: ExitPath;
  /** Metres of raised platform before the way goes down to the snow. */
  deck: number;
  /** Rider point relative to the grip, and above the snow while walking or gliding off. */
  seatDrop: number;
  stand: number;
  /** Sideways spot in the carrier. */
  offset: { x: number; z: number };
  platform0: number;
  platform1: number;
  /** Arc positions of tower passages as lift-table times, ascending. */
  towers: Float32Array;
  kind: 'hang' | 'drag' | 'belt' | 'rail';
  /** Straight belt from bottom to top. */
  belt?: { x0: number; z0: number; x1: number; z1: number; speed: number };
  release(): void;
}

/** Longest wait for a carrier and the time in which a skier shuffles to the board, seconds. */
const MAX_WAIT = 3;

/** Shares the time warp evenly over the wait: eases in and out, mean value 1 over MAX_WAIT. */
const warp = (t: number) => (smooth01(t / 0.4) * smooth01((MAX_WAIT - t) / 0.4) * MAX_WAIT) / (MAX_WAIT - 0.4);

/** Speed of the skier at the end of the way off the lift, m/s. */
const GLIDE = 3.4;
/** Height of the point that the camera follows during a ride, and of the centre of mass with boots and skis afterwards. */
const STAND = 0.95;
const COM = 0.885;

export class Ride implements LiftRide {
  readonly lift: Lift;
  readonly matrix = new Matrix4();
  readonly velocity: V3 = { x: 0, y: 0, z: 0 };
  readonly com: V3 = { x: 0, y: 0, z: 0 };
  readonly exit: { x: number; z: number; heading: number };
  phase: 'board' | 'ride' | 'exit' = 'board';
  seated = false;
  progress = 0;
  remaining = 0;
  done = false;

  /** Table time of the ridden carrier. */
  private tau = 0;
  private readonly tEnd: number;
  private readonly tStart: number;
  private t = 0;
  private boardFor = 2.4;
  /** Extra lift seconds that pass during the wait when no carrier would come in time. */
  private hurry = 0;
  /** Loading spot: where the rider point of the carrier is at the moment of boarding. */
  private readonly spot = { x: 0, z: 0, hx: 0, hz: -1 };
  private tauBoard = 0;
  /** Seconds from standing to sitting, or for the step into a cabin. */
  private readonly settle: number;
  private along = 0;
  private readonly cum: Float32Array;
  private readonly pose: CarrierPose = newPose();
  private swayV = 0;
  private lastSpeed = 0;
  private x = 0;
  private y = 0;
  private z = 0;
  private hx = 0;
  private hz = -1;
  private fresh = true;
  private seatY = 0;
  private seatX = 0;
  private seatZ = 0;
  private readonly exitTime: number;
  private glide = 1.4;
  private readonly pace: number;
  /** Direction of the way at its points. */
  private readonly dirs: Float32Array;
  /** Slope of the way under the skier, radians, positive downhill. */
  private pitch = 0;

  constructor(private readonly s: RideSetup) {
    this.lift = s.lift;
    const { car, exit } = s;
    const n = exit.pts.length / 2;
    this.cum = new Float32Array(n);
    for (let i = 1; i < n; i++) this.cum[i] = this.cum[i - 1] + Math.hypot(exit.pts[i * 2] - exit.pts[i * 2 - 2], exit.pts[i * 2 + 1] - exit.pts[i * 2 - 1]);
    this.exit = { x: exit.pts[n * 2 - 2], z: exit.pts[n * 2 - 1], heading: exit.heading };
    // People skate over a long flat, but arrive at the piste at walking pace.
    this.pace = Math.min(4.8, GLIDE + 0.04 * Math.max(0, this.cum[n - 1] - 30));
    this.exitTime = this.cum[n - 1] / (this.pace * 0.82);
    this.dirs = new Float32Array(n * 2);
    for (let i = 0; i < n; i++) {
      const a = Math.max(0, i - 1) * 2;
      const b = Math.min(n - 1, i + 1) * 2;
      const l = Math.hypot(exit.pts[b] - exit.pts[a], exit.pts[b + 1] - exit.pts[a + 1]) || 1;
      this.dirs[i * 2] = (exit.pts[b] - exit.pts[a]) / l;
      this.dirs[i * 2 + 1] = (exit.pts[b + 1] - exit.pts[a + 1]) / l;
    }
    this.dirs[n * 2 - 2] = Math.sin(exit.heading);
    this.dirs[n * 2 - 1] = -Math.cos(exit.heading);
    const walk = (x: number, z: number) => Math.max(1.1, Math.min(2.7, Math.hypot(x - s.wait.x, z - s.wait.z) / 3.2 + 0.4));
    if (car.loop) {
      const L = car.loop;
      const { spec } = L.p;
      // Detachable carriers creep through the terminal, so the board may be anywhere along the conveyor.
      const [from, to] = spec.detachable ? [L.timeAt(2.5), L.timeAt(spec.type === 'gondola' ? 8.5 : 8)] : [L.tBoard, L.tBoard];
      L.at(L.tBoard, this.pose);
      const least = walk(this.pose.x, this.pose.z);
      const w0 = (((L.tBoard - car.clock) % L.headway) + L.headway) % L.headway;
      let best = Infinity;
      for (let k = -2; k <= 3; k++) {
        const w = w0 + k * L.headway;
        const shift = Math.max(from - L.tBoard, Math.min(to - L.tBoard, Math.max(least, Math.min(MAX_WAIT, w)) - w));
        const wait = w + shift;
        if (wait < least - 1e-6) continue;
        const cost = Math.abs(shift) * 0.05 + wait * 0.1 + Math.max(0, wait - MAX_WAIT) * 10;
        if (cost >= best) continue;
        best = cost;
        this.boardFor = Math.min(MAX_WAIT, wait);
        this.hurry = Math.max(0, wait - MAX_WAIT);
        this.tauBoard = L.tBoard + shift;
        this.tau = this.tauBoard - wait;
      }
      const lap = (((this.tau - car.clock) % L.total) + L.total) % L.total;
      car.rider = Math.round(lap / L.headway) % L.count;
      this.tEnd = L.tUnload;
    } else if (car.shuttle) {
      car.clock = -5;
      this.tau = -5;
      this.tauBoard = -5 + this.boardFor;
      this.tEnd = car.shuttle.run + 0.8;
      car.rider = 0;
    } else {
      const b = s.belt!;
      this.tEnd = Math.hypot(b.x1 - b.x0, b.z1 - b.z0) / b.speed;
      this.boardFor = walk(b.x0, b.z0);
      this.tau = -this.boardFor;
    }
    this.tStart = this.tauBoard;
    // The board is where the carrier will take the rider up; into cabins one steps from the side.
    const tau = this.tau;
    this.tau = this.tauBoard;
    car.loop?.at(this.tau, this.pose);
    car.shuttle?.at(this.tau, 0, this.pose);
    this.seat();
    const side = s.kind === 'rail' || (s.kind === 'hang' && s.lift.type !== 'chair_lift') ? 1.9 : 0;
    this.settle = side ? 0.9 : 0.4;
    this.spot.x = this.seatX - this.hz * side;
    this.spot.z = this.seatZ + this.hx * side;
    this.spot.hx = this.hx;
    this.spot.hz = this.hz;
    this.tau = tau;
    this.lastSpeed = this.pose.speed;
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
  }

  private step(h: number) {
    const { car } = this.s;
    let g = h;
    if (this.phase === 'board' && this.hurry) {
      const rest = this.tauBoard - this.tau;
      g = this.t + h >= this.boardFor ? Math.max(h, rest) : Math.min(rest, h * (1 + (this.hurry / MAX_WAIT) * warp(this.t + h / 2)));
    }
    car.clock += g;
    this.t += h;
    if (this.phase !== 'exit') this.tau += g;
    if (car.loop) {
      const p = car.loop.at(this.tau, this.pose);
      const acc = h > 0 ? (p.speed - this.lastSpeed) / h : 0;
      this.lastSpeed = p.speed;
      this.swing(h, Math.max(-3, Math.min(3, acc)));
    } else if (car.shuttle) {
      const p = car.shuttle.at(this.tau, 0, this.pose);
      const acc = h > 0 ? (p.speed - this.lastSpeed) / h : 0;
      this.lastSpeed = p.speed;
      if (this.s.kind === 'hang') this.swing(h, Math.max(-3, Math.min(3, acc)));
    }
    if (this.phase === 'board' && this.t >= this.boardFor) {
      this.phase = 'ride';
      this.seated = car.held = true;
    }
    if (this.phase === 'ride' && this.tau >= this.tEnd) {
      this.phase = 'exit';
      this.seated = car.held = false;
      this.along = 0;
      this.glide = Math.max(1.2, Math.abs(this.pose.speed));
    }
    if (this.phase === 'exit') {
      const left = this.cum[this.cum.length - 1] - this.along;
      this.glide = Math.min(this.pace, Math.sqrt(GLIDE * GLIDE + 1.6 * left), this.glide + 0.9 * h);
      this.along += this.glide * h;
      if (this.along >= this.cum[this.cum.length - 1]) {
        this.along = this.cum[this.cum.length - 1];
        this.finish();
      }
    }
  }

  /** Damped pendulum below the grip, driven by the acceleration of the rope. */
  private swing(h: number, acc: number) {
    const L = Math.max(2.4, this.s.seatDrop * 0.8);
    const th = this.s.car.sway;
    this.swayV += (-(9.81 / L) * th - 0.55 * this.swayV - acc / L) * h;
    this.s.car.sway = Math.max(-0.22, Math.min(0.22, th + this.swayV * h));
  }

  private finish() {
    this.done = true;
    this.progress = 1;
    this.remaining = 0;
    this.s.car.rider = -1;
    this.s.car.held = false;
    this.s.car.sway = 0;
    this.s.release();
  }

  skip(): void {
    if (this.done) return;
    this.phase = 'exit';
    this.seated = false;
    this.along = this.cum[this.cum.length - 1];
    this.finish();
    this.fresh = true;
    this.write(0);
    this.velocity.x = Math.sin(this.exit.heading) * 2.5;
    this.velocity.y = 0;
    this.velocity.z = -Math.cos(this.exit.heading) * 2.5;
  }

  /** Rumble of the sheaves: a few millimetres at the beat of the wheels while the grip runs over a tower. */
  private rumble(): number {
    const t = this.s.towers;
    let near = 1e9;
    for (let i = 0; i < t.length; i++) near = Math.min(near, Math.abs(t[i] - this.tau));
    const w = Math.max(0, 1 - near / 0.7);
    return w * w * (0.006 * Math.sin(this.tau * 62) + 0.004 * Math.sin(this.tau * 101));
  }

  private seat() {
    const { s, pose: p } = this;
    const { car, terrain } = s;
    let hx = p.hx;
    let hz = p.hz;
    let x = p.x;
    let y = p.y;
    let z = p.z;
    if (s.kind === 'belt') {
      const b = s.belt!;
      const f = Math.max(0, Math.min(1, this.tau / this.tEnd));
      const l = Math.hypot(b.x1 - b.x0, b.z1 - b.z0) || 1;
      hx = (b.x1 - b.x0) / l;
      hz = (b.z1 - b.z0) / l;
      x = b.x0 + (b.x1 - b.x0) * f;
      z = b.z0 + (b.z1 - b.z0) * f;
      y = terrain.height(x, z) + s.stand;
    } else if (s.kind === 'drag') {
      // The rider trails behind the grip; the cord pulls forward and up.
      x -= hx * 2.1;
      z -= hz * 2.1;
      y = terrain.height(x, z) + s.stand;
      car.hip.x = x;
      car.hip.y = y;
      car.hip.z = z;
      // A single rider stands on the left of the T, the stem passes the right shoulder.
      if (s.lift.seats !== 1) {
        x += hz * 0.3;
        z -= hx * 0.3;
      }
    } else {
      const th = car.sway;
      const down = s.seatDrop;
      const zz = Math.sin(th) * down;
      // Local offset (right, back) plus the swing.
      const ox = s.offset.x;
      const oz = s.offset.z - zz;
      x += -hz * ox - hx * oz;
      z += hx * ox - hz * oz;
      y -= Math.cos(th) * down;
      if (s.kind === 'hang') y += this.rumble();
    }
    this.seatX = x;
    this.seatY = y;
    this.seatZ = z;
    this.hx = hx;
    this.hz = hz;
  }

  private write(dt: number) {
    const { s } = this;
    let x: number;
    let y: number;
    let z: number;
    if (this.phase === 'exit') {
      const { pts } = s.exit;
      let i = 1;
      while (i < this.cum.length - 1 && this.cum[i] < this.along) i++;
      const f = (this.along - this.cum[i - 1]) / (this.cum[i] - this.cum[i - 1] || 1);
      x = pts[i * 2 - 2] + (pts[i * 2] - pts[i * 2 - 2]) * f;
      z = pts[i * 2 - 1] + (pts[i * 2 + 1] - pts[i * 2 - 1]) * f;
      const { dirs } = this;
      const tx = dirs[i * 2 - 2] + (dirs[i * 2] - dirs[i * 2 - 2]) * f;
      const tz = dirs[i * 2 - 1] + (dirs[i * 2 + 1] - dirs[i * 2 - 1]) * f;
      const l = Math.hypot(tx, tz) || 1;
      const w = Math.min(1, this.along / 3);
      this.hx += (tx / l - this.hx) * w;
      this.hz += (tz / l - this.hz) * w;
      // The carrier may let go a little beside the planned spot.
      const rest = 1 - smooth01(this.along / 3);
      x += (this.seatX - pts[0]) * rest;
      z += (this.seatZ - pts[1]) * rest;
      // From the platform down to the snow within the first metres.
      const off = smooth01((this.along - s.deck) / 7);
      const g = s.ground(x, z);
      y = Math.max(g, s.platform1 + (g - s.platform1) * off) + s.stand;
      const from = smooth01(this.along / 1.5);
      y = this.seatY + (y - this.seatY) * from;
    } else {
      this.seat();
      x = this.seatX;
      y = this.seatY;
      z = this.seatZ;
      const up = this.phase === 'board' ? 0 : smooth01((this.t - this.boardFor) / this.settle);
      if (up < 1) {
        const { spot, boardFor } = this;
        // Shuffle over to the board, turn into the direction of travel and stand still until the carrier is there.
        // Even pace with short ramps: the integral of a trapezoid with 0.3 s of speeding up and slowing down.
        const T = Math.max(0.8, boardFor - 0.2);
        const u = Math.min(T, this.t);
        const R = 0.3;
        const run = u < R ? (u * u) / (2 * R) : u > T - R ? T - R - ((T - u) * (T - u)) / (2 * R) : u - R / 2;
        const w = run / (T - R);
        const dx = spot.x - s.wait.x;
        const dz = spot.z - s.wait.z;
        const px = s.wait.x + dx * w;
        const pz = s.wait.z + dz * w;
        const l = Math.hypot(dx, dz);
        const turn = l > 0.5 ? smooth01((w - 0.45) / 0.45) : 1;
        const wx = (dx / (l || 1)) * (1 - turn) + spot.hx * turn;
        const wz = (dz / (l || 1)) * (1 - turn) + spot.hz * turn;
        const py = s.ground(px, pz) + (s.kind === 'belt' ? 0.02 : s.stand);
        this.hx = wx + (this.hx - wx) * up;
        this.hz = wz + (this.hz - wz) * up;
        x = px + (x - px) * up;
        y = py + (y - py) * up;
        z = pz + (z - pz) * up;
      }
    }
    const e = this.matrix.elements;
    const l = 1 / (Math.hypot(this.hx, this.hz) || 1);
    const hx = this.hx * l;
    const hz = this.hz * l;
    const th = this.phase === 'ride' && s.kind === 'hang' ? s.car.sway : 0;
    const c = Math.cos(th);
    const q = Math.sin(th);
    e[0] = -hz; e[1] = 0; e[2] = hx; e[3] = 0;
    e[4] = -hx * q; e[5] = c; e[6] = -hz * q; e[7] = 0;
    e[8] = -hx * c; e[9] = -q; e[10] = -hz * c; e[11] = 0;
    e[12] = x; e[13] = y; e[14] = z; e[15] = 1;
    if (this.done) {
      // The last step only covers the rest of the way, so its length says nothing about the speed.
      this.velocity.x = hx * this.glide;
      this.velocity.z = hz * this.glide;
    } else if (dt > 0 && !this.fresh) {
      const k = 1 / dt;
      this.velocity.x = (x - this.x) * k;
      this.velocity.y = (y - this.y) * k;
      this.velocity.z = (z - this.z) * k;
    }
    // On a slope the body stands square to the skis, as the physics sets it up afterwards.
    let pitch = 0;
    if (this.phase === 'exit') {
      const a = s.ground(x - hx * 0.5, z - hz * 0.5) - s.ground(x + hx * 0.5, z + hz * 0.5);
      pitch = Math.atan(a) * smooth01(this.along / (s.deck + 4));
    }
    this.pitch = dt > 0 ? this.pitch + (pitch - this.pitch) * Math.min(1, dt / 0.12) : pitch;
    const tall = STAND + (COM - STAND) * smooth01(this.along / (this.cum[this.cum.length - 1] || 1));
    this.com.x = x + hx * Math.sin(this.pitch) * tall;
    this.com.y = y - s.stand + Math.cos(this.pitch) * tall;
    this.com.z = z + hz * Math.sin(this.pitch) * tall;
    this.fresh = false;
    this.x = x;
    this.y = y;
    this.z = z;
    if (this.done) return;
    const total = this.boardFor + this.tEnd - this.tStart + this.exitTime;
    this.remaining = this.phase === 'exit' ? Math.max(0, (this.cum[this.cum.length - 1] - this.along) / (this.pace * 0.82)) : this.phase === 'board' ? this.boardFor - this.t + this.tEnd - this.tauBoard + this.exitTime : this.tEnd - this.tau + this.exitTime;
    this.progress = Math.max(0, Math.min(1, 1 - this.remaining / total));
  }
}

