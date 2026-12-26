import {
  RAGDOLL_POINTS,
  SEG_STRIDE,
  type BodyShape,
  type ControlInput,
  type Impact,
  type SkiState,
  type SkierState,
  type SnowSample,
  type SurfaceSample,
  type TerrainSampler,
  type V3,
} from '../core/types';
import { neutralInput } from './input';
import { DEFAULT_PARAMS, G, SKIS, type SkierParams } from './params';
import { Ragdoll } from './ragdoll';
import { BASE_FRICTION, SkiContact, SkiProfile } from './ski';
import { legPush, newStep, step as skateStep, weave, type Step } from './skate';
import { leanLimit, register, steerAccel } from './technique';

/*
 * Skier: a body mass on two actuated legs, each ending in a boot with a ski (3 translational degrees of freedom
 * per mass, yaw, edge, pitch and bending per ski, attitude and angular momentum of the body in the air).
 * Everything the skier does is an internal force; gravity, snow and air are the only external ones.
 * The one exception is `assist`, a balance torque that sums to zero force and therefore creates no speed.
 *
 * Control frame: n surface normal, f mean ski direction, r = f x n to the right.
 * X, Y, H: position of the body over the middle of the boots along r, f, n.
 */

const FULL_DT = 1 / 600;
const LITE_DT = 1 / 240;
/** Lateral force of a flat ski over its load that the skier relies on without edging. */
const FLAT_GRIP = 0.07;
/** Angular acceleration with which the skier starts and ends a change of lean, rad/s2. */
const LEAN_START = 8;
const LEAN_STOP = 4.5;
const FEATHER = 0.03;
const ACC_YAW = 0.005;
/** Double poling: top speed at which the arms still help, m/s; duration of a cycle, s; end of the push in it; peak force of both poles, N. */
const PUSH_TOP = 7.5;
const PUSH_TIME = 1.1;
const PUSH_END = 0.4;
const PUSH_FORCE = 360;
/** Peak force of one leg along the path in a skating step, N. */
const SKATE_FORCE = 230;
const LEG = { rest: 1.08, tuck: 0.74, crouch: 0.6, max: 1.17, min: 0.42 } as const;

const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);
const sat = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const v3 = (): V3 => ({ x: 0, y: 0, z: 0 });
const set = (o: V3, x: number, y: number, z: number) => {
  o.x = x;
  o.y = y;
  o.z = z;
};

const profiles = new Map<string, SkiProfile>();
function profile(ski: SkierParams['ski'], n: number): SkiProfile {
  const key = `${ski}:${n}`;
  let p = profiles.get(key);
  if (!p) profiles.set(key, (p = new SkiProfile(SKIS[ski], n)));
  return p;
}

class Foot {
  x = 0;
  y = 0;
  z = 0;
  vx = 0;
  vy = 0;
  vz = 0;
  /** Previous substep, for interpolated output. */
  ox = 0;
  oy = 0;
  oz = 0;
  /** Ski direction inside the surface (on snow) or free (in the air). */
  fx = 0;
  fy = 0;
  fz = -1;
  rx = 1;
  ry = 0;
  rz = 0;
  nx = 0;
  ny = 1;
  nz = 0;
  hs = 0;
  om = 0;
  edge = 0;
  edgeV = 0;
  cmd = 0;
  cmdV = 0;
  /** Terrain shape along the ski. */
  ta = 0;
  tb = 0;
  /** Normal load, N; `touch` is its smoothed 0..1 contact signal. */
  N = 0;
  touch = 0;
  legLen = 1;
  fric = 0;
  readonly snow: SnowSample = { groomed: 1, loose: 0.02, density: 380, hardness: 4e7, shear: 9e4, mu: 0.035 };
  contact!: SkiContact;
}

function makeSki(n: number): SkiState {
  return {
    pos: v3(), fwd: { x: 0, y: 0, z: -1 }, up: { x: 0, y: 1, z: 0 }, right: { x: 1, y: 0, z: 0 },
    edge: 0, load: 0, slip: 0, flex: 0, contact: false, segments: new Float32Array(n * SEG_STRIDE),
  };
}

export class SkierSim {
  readonly state: SkierState;
  readonly params: SkierParams;
  readonly dt: number;

  private readonly n: number;
  private readonly lite: boolean;
  private readonly feet: [Foot, Foot] = [new Foot(), new Foot()];
  /** The falling body, in charge while the mode is 'crash'. */
  readonly ragdoll = new Ragdoll();
  /** The pose in which this skier is drawn; a fall starts from it. Without it the physics builds a stance of its own. */
  seen: BodyShape | null = null;
  private rising = false;
  private readonly surf: SurfaceSample = { h: 0, nx: 0, ny: 1, nz: 0 };
  private readonly baseAltitude: number;
  private acc = 0;
  private tick = 0;

  /* body */
  private px = 0;
  private py = 0;
  private pz = 0;
  private vx = 0;
  private vy = 0;
  private vz = 0;
  private ox = 0;
  private oy = 0;
  private oz = 0;
  private mf = 8;
  private total = 90;
  /** Upper-body heading relative to the skis and its rate. */
  private twist = 0;
  private bodyOm = 0;

  /* air */
  private air = false;
  private airClock = 0;
  private ux = 0;
  private uy = 1;
  private uz = 0;
  private bx = 0;
  private by = 0;
  private bz = -1;
  private lx = 0;
  private ly = 0;
  private lz = 0;
  private tuckAir = 0;

  /* controller memory */
  private steer = 0;
  private brake = 0;
  private wedge = 0;
  private tuck = 0;
  /** Reference of the lean and its rate. */
  private lr = 0;
  private lrd = 0;
  private lenRef: number = LEG.rest;
  private gN = G;
  private brakeSide = 0;
  private crouched = 0;
  private jumpLeft = 0;
  private jumpPush = 2;
  private hopLeft = 0;
  private jumpWas = false;
  /** Phase of the double-pole push, -1 without one. */
  private stroke = -1;
  /** Weight and phase of the skating step that goes with it. */
  private skate = 0;
  private skatePhase = 0;
  private readonly foot: Step = newStep();
  private poseBlend = 0;
  private loadLp = 1;
  private curv = 0;
  private skidLp = 0;
  private plant = 0;
  private lastSteerSign = 0;
  private fx = 0;
  private fy = 0;
  private fz = 0;
  private wrongEdge = 0;
  private copTrim = 0;
  private accLack = 0;
  private course = 0;
  private fricLp = 0;
  /** Pressure point ahead of the boots at which the snow gives the wanted yaw moment, m. */
  private cpStar = 0;
  private betaLp = 0;
  private bRef = 0;
  private yLast = 0;
  private lenLp: number = LEG.rest;
  private shareLp = 0.5;
  private drift = 0;
  /** Lateral acceleration the snow has shown to hold, m/s2. */
  private gripCap = 30;
  private brakeLean = 0;
  private brakeTurn = 0;
  private feather = 0;
  private aFeet = 0;
  private cpLp = 0;
  /** Height of the body over the skis that the legs allow, m. */
  private stand = 1;
  private fvx = 0;
  private fvy = 0;
  private fvz = 0;

  /* telemetry of the last substep */
  private T = {
    lean: 0, y: 0, drag: v3(), normal: v3(), lateral: v3(), friction: v3(), kappaRef: 0, slipAngle: 0, share: 0.5,
    fwdX: 0, fwdY: 0, fwdZ: -1, assistForce: 0, leg: 0, edgeCmd: 0, leanRef: 0, fp: 0, yRef: 0, aF: 0, betaRef: 0, om: 0, omRef: 0,
  };

  constructor(readonly terrain: TerrainSampler, opts: { detail?: 'full' | 'lite'; params?: Partial<SkierParams> } = {}) {
    this.lite = opts.detail === 'lite';
    this.n = this.lite ? 6 : 14;
    this.dt = this.lite ? LITE_DT : FULL_DT;
    const own = SKIS[opts.params?.ski ?? DEFAULT_PARAMS.ski];
    this.params = { ...DEFAULT_PARAMS, maxLean: own.maxLean, turnRate: own.turnRate, ...opts.params };
    const meta = (terrain as { meta?: { baseAltitude?: number } }).meta;
    this.baseAltitude = meta?.baseAltitude ?? 1500;
    const prof = profile(this.params.ski, this.n);
    for (const f of this.feet) f.contact = new SkiContact(prof);
    this.mf = this.params.bootMass + prof.preset.mass;
    this.total = this.params.bodyMass + 2 * this.mf;
    this.state = {
      time: 0, mode: 'idle', com: v3(), vel: v3(), speed: 0, heading: 0, skis: [makeSki(this.n), makeSki(this.n)],
      lean: 0, angulation: 0, flexion: [0, 0], foreAft: 0, counter: 0, tuck: 0, wedge: 0, g: 1, airTime: 0,
      curvature: 0, skid: 0,
      forces: { gravity: v3(), snowNormal: v3(), snowLateral: v3(), friction: v3(), drag: v3() },
      polePlant: [0, 0], stroke: -1, spring: 0, ragdoll: new Float32Array(RAGDOLL_POINTS * 3), crashReason: '',
    };
    register(this.state, this.params);
    this.reset(0, 0, 0);
  }

  reset(x: number, z: number, heading: number, speed = 0): void {
    const s = this.terrain.surface(x, z, this.surf);
    const nx = s.nx, ny = s.ny, nz = s.nz;
    let fx = Math.sin(heading);
    let fz = -Math.cos(heading);
    let fy = -(fx * nx + fz * nz) / ny;
    const l = 1 / Math.hypot(fx, fy, fz);
    fx *= l;
    fy *= l;
    fz *= l;
    const rx = fy * nz - fz * ny, ry = fz * nx - fx * nz, rz = fx * ny - fy * nx;
    const half = this.params.stance / 2;
    for (let i = 0; i < 2; i++) {
      const f = this.feet[i];
      const q = i === 0 ? -half : half;
      f.x = x + rx * q;
      f.z = z + rz * q;
      this.terrain.surface(f.x, f.z, this.surf);
      this.terrain.snow(f.x, f.z, f.snow);
      f.y = this.surf.h - Math.min(0.12, 0.3 * f.snow.loose);
      f.fx = fx;
      f.fy = fy;
      f.fz = fz;
      f.vx = fx * speed;
      f.vy = fy * speed;
      f.vz = fz * speed;
      f.om = f.edge = f.edgeV = f.ta = f.tb = f.fric = 0;
      f.touch = 1;
      f.N = (this.total * G * ny) / 2;
      f.legLen = LEG.rest;
      f.contact.clear();
      f.ox = f.x;
      f.oy = f.y;
      f.oz = f.z;
    }
    /* Balanced over the boots: the body stands along the direction of the snow reaction. */
    const gr = -G * ry;
    const gn = G * ny;
    const lean = Math.atan2(-gr, gn);
    const c = Math.cos(lean) * LEG.rest, q = Math.sin(lean) * LEG.rest;
    this.px = x + nx * c + rx * q;
    this.py = s.h + ny * c + ry * q;
    this.pz = z + nz * c + rz * q;
    const base = this.terrain.surface(x, z, this.surf).h;
    this.py = base + ny * c + ry * q;
    this.vx = fx * speed;
    this.vy = fy * speed;
    this.vz = fz * speed;
    this.ox = this.px;
    this.oy = this.py;
    this.oz = this.pz;
    this.lr = lean;
    this.lrd = 0;
    this.stand = LEG.rest;
    this.fvx = fx * speed;
    this.fvy = fy * speed;
    this.fvz = fz * speed;
    for (const f of this.feet) {
      f.edge = f.cmd = lean;
      f.cmdV = 0;
    }
    this.twist = this.bodyOm = 0;
    this.air = false;
    this.airClock = 0;
    this.steer = this.brake = this.wedge = this.tuck = 0;
    this.lenRef = LEG.rest;
    this.gN = gn;
    this.brakeSide = this.crouched = this.hopLeft = this.jumpLeft = this.poseBlend = this.skate = 0;
    this.stroke = -1;
    this.jumpWas = false;
    this.loadLp = 1;
    this.gripCap = 30;
    this.shareLp = 0.5;
    this.lenLp = LEG.rest;
    this.cpLp = this.aFeet = this.feather = this.brakeTurn = this.yLast = this.bRef = this.betaLp = this.fricLp = this.cpStar = this.drift = this.course = this.accLack = this.brakeLean = this.copTrim = this.curv = this.skidLp = this.plant = this.lastSteerSign = this.wrongEdge = 0;
    this.fx = this.fy = this.fz = 0;
    this.acc = 0;
    this.tick = 0;
    this.state.time = 0;
    this.state.airTime = 0;
    this.state.crashReason = '';
    this.state.mode = speed > 0.1 ? 'ski' : 'idle';
    this.state.ragdoll.fill(0);
    this.rising = false;
    this.write(1);
  }

  applyForce(x: number, y: number, z: number): void {
    this.fx += x;
    this.fy += y;
    this.fz += z;
  }

  /** `hit` describes the contact with an obstacle or a person, if it is known. */
  crash(reason: string, hit: Impact | null = null): void {
    if (this.state.mode === 'crash') return;
    this.write(1);
    this.state.mode = 'crash';
    this.state.crashReason = reason;
    this.rising = false;
    const p = this.feet[0].contact.prof;
    this.reach[0] = p.preset.mass;
    this.reach[1] = p.frontLength;
    this.reach[2] = p.rearLength;
    this.ragdoll.start(this.state, this.terrain, this.moment(), this.reach, this.seen, reason, hit);
    this.ragdoll.write(this.state);
  }
  private readonly reach = [0, 0, 0];

  /** Angular momentum about the centre of mass, kg m2/s. */
  private moment(): [number, number, number] {
    const o = this.spin, c = this.state.com, v = this.state.vel;
    if (this.air) {
      o[0] = this.lx;
      o[1] = this.ly;
      o[2] = this.lz;
      return o;
    }
    o[0] = o[1] = o[2] = 0;
    const add = (m: number, x: number, y: number, z: number, vx: number, vy: number, vz: number) => {
      o[0] += m * (y * vz - z * vy);
      o[1] += m * (z * vx - x * vz);
      o[2] += m * (x * vy - y * vx);
    };
    add(this.params.bodyMass, this.px - c.x, this.py - c.y, this.pz - c.z, this.vx - v.x, this.vy - v.y, this.vz - v.z);
    for (const f of this.feet) {
      add(this.mf, f.x - c.x, f.y - c.y, f.z - c.z, f.vx - v.x, f.vy - v.y, f.vz - v.z);
      const yaw = -f.om * f.contact.prof.yawInertia - this.bodyOm * 1.3;
      o[0] += yaw * f.nx;
      o[1] += yaw * f.ny;
      o[2] += yaw * f.nz;
    }
    return o;
  }

  /** The skier gets up at once instead of waiting until the slide is over. */
  standUp(): void {
    if (this.state.mode !== 'crash' || this.rising) return;
    const S = this.state, { time, crashReason, heading: before } = S;
    const x = S.com.x, z = S.com.z;
    const s = this.terrain.surface(x, z, this.surf);
    /* Skis across the fall line, on the side to which they already point; on the flat they stay as they lie. */
    const hx = S.skis[0].fwd.x + S.skis[1].fwd.x, hz = S.skis[0].fwd.z + S.skis[1].fwd.z;
    let heading = Math.hypot(hx, hz) > 0.3 ? Math.atan2(hx, -hz) : S.heading;
    if (s.ny < 0.997) {
      const across = Math.atan2(s.nx, -s.nz) + Math.PI / 2;
      heading = Math.cos(heading - across) >= 0 ? across : across + Math.PI;
    }
    /* The skis end up a little below the place where the body lies. */
    const x1 = x + s.nx * 0.5, z1 = z + s.nz * 0.5;
    this.T.lean = this.T.y = 0;
    this.reset(x1, z1, heading, 0);
    this.ragdoll.rise(S, this.terrain);
    this.rising = true;
    S.mode = 'crash';
    S.time = time;
    S.crashReason = crashReason;
    this.ragdoll.riseStep(0, this.terrain);
    this.ragdoll.write(S);
    this.swing = Math.atan2(Math.sin(before - S.heading), Math.cos(before - S.heading));
    S.heading += this.swing;
  }
  /** What is left of the turn from the direction of the slide to that of the skis, rad. */
  private swing = 0;

  private fall(dt: number): void {
    const S = this.state, r = this.ragdoll;
    S.time += dt;
    S.lean *= Math.exp(-dt / 0.3);
    if (!this.rising) {
      const still = r.step(dt, this.terrain);
      r.write(S);
      if (S.speed > 1.5) S.heading = Math.atan2(S.vel.x, -S.vel.z);
      if (still) this.standUp();
    } else if (r.riseStep(dt, this.terrain)) {
      this.rising = false;
      S.mode = 'idle';
      S.crashReason = '';
      this.write(1);
    } else {
      r.write(S);
      const turn = this.swing * (1 - Math.exp(-dt / 0.3));
      this.swing -= turn;
      S.heading -= turn;
    }
  }

  private spin: [number, number, number] = [0, 0, 0];
  /** Angular velocity of the body axis when it lets go. */
  private bodySpin(): [number, number, number] {
    const L = this.feet[0], R = this.feet[1];
    const ex = this.px - (L.x + R.x) / 2, ey = this.py - (L.y + R.y) / 2, ez = this.pz - (L.z + R.z) / 2;
    const wx = this.vx - (L.vx + R.vx) / 2, wy = this.vy - (L.vy + R.vy) / 2, wz = this.vz - (L.vz + R.vz) / 2;
    const l = 1 / Math.max(0.1, ex * ex + ey * ey + ez * ez);
    this.spin[0] = (ey * wz - ez * wy) * l;
    this.spin[1] = (ez * wx - ex * wz) * l;
    this.spin[2] = (ex * wy - ey * wx) * l;
    const e = Math.sqrt(l);
    this.ux = ex * e;
    this.uy = ey * e;
    this.uz = ez * e;
    return this.spin;
  }

  step(dt: number, input: ControlInput): void {
    if (!(dt > 0)) return;
    const h = this.dt;
    this.acc += Math.min(dt, 0.25);
    if (this.state.mode === 'crash') {
      this.acc = 0;
      this.fall(Math.min(dt, 0.25));
      this.fx = this.fy = this.fz = 0;
      return;
    }
    while (this.acc >= h) {
      this.acc -= h;
      if (this.air) this.airStep(h, input);
      else this.groundStep(h, input);
      this.tick++;
      this.state.time += h;
      if ((this.state.mode as string) === 'crash') {
        this.fx = this.fy = this.fz = 0;
        /* The rest of the step already belongs to the fall. */
        if (this.acc > 0) this.fall(this.acc);
        this.acc = 0;
        return;
      }
    }
    this.fx = this.fy = this.fz = 0;
    this.write(this.acc / h);
  }

  /* ------------------------------------------------------------------ terrain under one ski */

  private sense(f: Foot, i: number): void {
    const t = this.terrain;
    const s = t.surface(f.x, f.z, this.surf);
    f.hs = s.h;
    f.nx = s.nx;
    f.ny = s.ny;
    f.nz = s.nz;
    const every = this.lite ? 4 : 8;
    if ((this.tick + i * (every >> 1)) % every === 0) t.snow(f.x, f.z, f.snow);
    const shape = 2;
    if ((this.tick + i) % shape === 0) {
      const a = 0.62;
      const hy = f.hs;
      const px = f.fx - s.nx * (f.fx * s.nx + f.fy * s.ny + f.fz * s.nz);
      const pz = f.fz - s.nz * (f.fx * s.nx + f.fy * s.ny + f.fz * s.nz);
      const slope = -(s.nx * px + s.nz * pz) / s.ny;
      const ny = s.ny;
      const hf = (t.height(f.x + px * a, f.z + pz * a) - hy - slope * a) * ny;
      const hb = (t.height(f.x - px * a, f.z - pz * a) - hy + slope * a) * ny;
      f.ta = (hf + hb) / (2 * a * a);
      f.tb = (hf - hb) / (2 * a * a * a);
    }
  }

  private airDensity(): number {
    if (this.params.airDensity !== null) return this.params.airDensity;
    /* Standard atmosphere, scale height 8.4 km, 0 C at the slope. */
    return 1.29 * Math.exp(-(this.baseAltitude + this.py) / 8400);
  }

  /* ------------------------------------------------------------------ on snow */

  private groundStep(h: number, input: ControlInput): void {
    const P = this.params;
    const L = this.feet[0];
    const R = this.feet[1];
    const Mb = P.bodyMass;
    const mf = this.mf;
    const M = this.total;
    const assist = sat(input.assist);
    const T = this.T;

    this.sense(L, 0);
    this.sense(R, 1);

    /* control frame */
    let nx = L.nx + R.nx, ny = L.ny + R.ny, nz = L.nz + R.nz;
    let q = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz);
    nx *= q;
    ny *= q;
    nz *= q;
    /* The loaded ski leads. */
    this.shareLp += (clamp(R.N / Math.max(60, L.N + R.N), 0.1, 0.9) - this.shareLp) * Math.min(1, h / 0.05);
    const dR = this.shareLp + (0.5 - this.shareLp) * sat(this.wedge * 3), dL = 1 - dR;
    let fx = L.fx * dL + R.fx * dR, fy = L.fy * dL + R.fy * dR, fz = L.fz * dL + R.fz * dR;
    q = fx * nx + fy * ny + fz * nz;
    fx -= q * nx;
    fy -= q * ny;
    fz -= q * nz;
    q = 1 / Math.max(1e-6, Math.sqrt(fx * fx + fy * fy + fz * fz));
    fx *= q;
    fy *= q;
    fz *= q;
    const rx = fy * nz - fz * ny, ry = fz * nx - fx * nz, rz = fx * ny - fy * nx;

    const ex = this.px - (L.x + R.x) / 2, ey = this.py - (L.y + R.y) / 2, ez = this.pz - (L.z + R.z) / 2;
    const mvx = (L.vx + R.vx) / 2, mvy = (L.vy + R.vy) / 2, mvz = (L.vz + R.vz) / 2;
    const wx = this.vx - mvx, wy = this.vy - mvy, wz = this.vz - mvz;
    const om = L.om * dL + R.om * dR;
    const H = Math.max(0.2, ex * nx + ey * ny + ez * nz);
    const X = ex * rx + ey * ry + ez * rz;
    const Y = ex * fx + ey * fy + ez * fz;
    const Xd = wx * rx + wy * ry + wz * rz - om * Y;
    const Yd = wx * fx + wy * fy + wz * fz + om * X;
    const len = Math.sqrt(ex * ex + ey * ey + ez * ez);
    const lenD = (ex * wx + ey * wy + ez * wz) / len;
    const vf = mvx * fx + mvy * fy + mvz * fz;
    const vl = mvx * rx + mvy * ry + mvz * rz;
    const speed = Math.sqrt(vf * vf + vl * vl);
    const lean = Math.atan2(X, H);
    /* Sideways acceleration of the feet over the last substep. */
    const rawA = ((mvx - this.fvx) * rx + (mvy - this.fvy) * ry + (mvz - this.fvz) * rz) / h;
    this.fvx = mvx;
    this.fvy = mvy;
    this.fvz = mvz;
    this.aFeet += (clamp(rawA, -60, 60) - this.aFeet) * Math.min(1, h / 0.03);
    const aFeet = this.aFeet;
    const dir = vf < -1.5 && Math.abs(vl) < -vf ? -1 : 1;

    /* ---------------------------------------------------------------- intent */
    const lp = (a: number, b: number, tau: number) => a + (b - a) * Math.min(1, h / tau);
    const pose = input.pose;
    this.poseBlend = lp(this.poseBlend, pose ? sat((pose.confidence - 0.35) / 0.25) : 0, 0.25);
    const pb = this.poseBlend;
    let steerIn = clamp(input.steer, -1, 1);
    let tuckIn = sat(input.tuck);
    let wedgeIn = sat(input.wedge);
    if (pose && pb > 0) {
      tuckIn += (sat((pose.flexion - 0.45) / 0.4) * sat((pose.torsoPitch - 0.35) / 0.5) - tuckIn) * pb;
      wedgeIn += (sat(pose.wedge) - wedgeIn) * pb;
    }
    /* Nobody pushes from a tuck: the poles come first, the tuck follows once the skis run. */
    if (input.push && (this.stroke >= 0 || speed < PUSH_TOP - 1.5)) tuckIn = 0;
    this.steer = lp(this.steer, steerIn, 0.05);
    this.brake = lp(this.brake, sat(input.brake), 0.08);
    this.wedge = lp(this.wedge, wedgeIn, 0.14);
    this.tuck = lp(this.tuck, tuckIn, 0.2);
    const wedge = this.wedge;
    /* Light braking inside a turn is a drift; without a turn, or near full braking, the skis go across the path. */
    const inTurn = sat(Math.abs(this.steer) * 3 - 0.5) * (1 - sat((this.brake - 0.45) / 0.3));
    this.brakeTurn = lp(this.brakeTurn, inTurn, inTurn > this.brakeTurn ? 0.05 : 0.35);
    const brake = this.brake * (1 - this.brakeTurn);
    const drifting = this.brake * this.brakeTurn;

    /* ---------------------------------------------------------------- desired path */
    const bend = L.ta + R.ta;
    const gravN = G * ny;
    const gNow = clamp(gravN + vf * vf * bend, 0.15 * G, 5 * G);
    this.gN = lp(this.gN, gNow, 0.03);
    const gN = this.gN;
    const gr = -G * ry;
    const leanMax = leanLimit(speed, P);
    const v2 = Math.max(0.4, speed * speed);
    let aTurn = steerAccel(speed, gN, P);
    aTurn *= 1 - 0.45 * wedge - 0.5 * brake;
    let aWant = this.steer * aTurn * dir;
    if (pose && pb > 0) {
      const a = gN * Math.tan(clamp(pose.lean * 1.5, -leanMax, leanMax)) * dir;
      aWant += (a - aWant) * pb;
    }
    /* The slope already uses part of the platform force. */
    const specMax = Math.max(0.55 * Math.abs(aWant), 1.05 * gN * Math.tan(leanMax) + (aWant > 0 ? gr : -gr));
    aWant = clamp(aWant, -specMax, specMax);
    /* A skier who feels the edges let go asks for less; without help this is left to the player. */
    if (Math.abs(aWant) > this.gripCap) aWant = Math.sign(aWant) * this.gripCap;
    /* Nobody turns uphill until the skis run backwards: at walking pace the turn ends across the slope. */
    const climb = fy * dir * Math.sign(aWant * ry) < 0 ? sat((fy * dir) / 0.05 + 0.4) * sat(1.6 - speed / 4) * sat(assist * 2) : 0;
    aWant *= 1 - climb;
    const kappa = (aWant * dir) / v2;
    T.kappaRef = kappa;
    /* Tighter than the sidecut can carve at the edge angle within reach: the skis have to drift. */
    const Rsc = L.contact.prof.preset.radius;
    const kCarve = 1 / (Rsc * Math.cos(Math.min(1.12, Math.max(Math.atan(Math.abs(aWant) / gN), Math.abs(lean)) + 0.8 * P.maxAngulation)));
    const kNeed = Math.max(Math.abs(kappa), Math.min(1.6 * Math.abs(kappa), (0.85 * Math.max(0, T.aF * Math.sign(kappa))) / v2));
    this.drift = lp(this.drift, sat((kNeed / kCarve - 0.85) / 0.4), 0.1);
    const drift = this.drift;

    const slow0 = sat(speed / 1.5);
    /* Slip angle: direction of travel seen from the ski, positive to the right. */
    let beta = Math.atan2(dir * vl, brake > 0.05 ? dir * vf + 0.25 * (1 - slow0) : Math.max(0.25, dir * vf));
    T.slipAngle = beta;
    /* A braking skier sets the skis across the path that the slope will give in half a second, so a stop ends across the slope. */
    if (brake > 0.05) {
      const ahead = 0.5 * brake;
      beta = Math.atan2(dir * (vl + ahead * gr), dir * (vf - ahead * G * fy) + 0.25 * (1 - slow0));
    }
    if (brake > 0.08) {
      if (this.brakeSide === 0) {
        const down = -gr;
        this.brakeSide = Math.abs(this.steer) > 0.2 ? Math.sign(this.steer) * dir
          : Math.abs(beta) > 0.12 ? -Math.sign(beta) : Math.abs(down) > 0.4 ? Math.sign(down) : this.lastSteerSign || 1;
      } else if (Math.abs(this.steer) > 0.3 && brake < 0.75) this.brakeSide = Math.sign(this.steer) * dir;
    } else this.brakeSide = 0;
    if (Math.abs(this.steer) > 0.25) this.lastSteerSign = Math.sign(this.steer);

    const slow = sat(speed / 1.5);
    /* Skid braking uses the platform force that is left after holding the slope. */
    const aBrake = brake * slow * Math.min(0.72 * gN, Math.max(0.12 * gN, 1.02 * gN - Math.abs(gr)), Math.max(0, speed - 0.2) / 0.42);
    /* First pivot on flat skis, then lean and set the edges: leaning while the skis still turn throws the body forward. */
    const turned = sat((Math.abs(beta) / (1.42 * Math.min(1, brake * 1.6) + 0.01) - 0.5) / 0.4);
    const aLat = aWant - Math.sign(vl) * aBrake * turned;

    /* ---------------------------------------------------------------- balance: reference for the lateral offset X */
    const w0 = P.stance + 0.5 * wedge + 0.1 * Math.abs(Math.sin(lean));
    const sideW = Math.max(0.16, (R.x - L.x) * rx + (R.y - L.y) * ry + (R.z - L.z) * rz);
    const cpMax = sideW * 0.46;
    const spec = aLat - gr;
    let cp0 = -Math.sign(spec) * sideW * 0.27 * sat(Math.abs(spec) / 5);
    /*
     * Plough: the skier sets the edges by the speed. Half a wedge glides at about 3 m/s, a full one stops. Both skis
     * push towards the middle, so the path is steered by the share of the load on each of them.
     */
    const gliding = 6 * (1 - wedge);
    const wEdge = clamp(wedge * (0.3 + 0.16 * wedge) + 0.16 * (speed - gliding), 0.05, (0.3 + 0.3 * wedge) * (1 - 0.2 * sat((speed - 7) / 5)));
    const wEdgeN = wEdge * sat(wedge * 4);
    cp0 += (clamp((-spec / (gN * Math.max(0.12, Math.tan(wEdgeN + BASE_FRICTION)))) * 0.5, -0.4, 0.4) * sideW - cp0) * sat(wedge * 1.5);
    /* Course keeping: a slow correction of the lean until the path has the wanted curvature. */
    const miss = clamp(aWant - this.curv * v2 * dir, -3, 3);
    this.course = clamp((this.course + miss * 0.09 * h) * (1 - h * 0.25), -0.07, 0.07);
    this.lenLp = lp(this.lenLp, clamp(len, 0.7, 1.1), 0.3);
    const half = L.contact.prof.half;
    const tl0 = Math.atan(spec / gN);
    const leanT = tl0 + ((cp0 + half * clamp(spec / 1.5, -1, 1)) * Math.cos(tl0)) / this.lenLp + this.course * slow;
    /* Reference: a lean that starts and stops with angular accelerations the edges can really produce. */
    const er = leanT - this.lr;
    const v0 = LEAN_STOP / 5.5;
    const vr = Math.sign(er) * (Math.sqrt(2 * LEAN_STOP * Math.abs(er) + v0 * v0) - v0);
    const lrdd = clamp((vr - this.lrd) * 14, -LEAN_START, LEAN_START);
    this.lrd += lrdd * h;
    this.lr += this.lrd * h;

    /*
     * The body on its legs is an inverted pendulum with a moving foot point. In polar coordinates the leg force drops out:
     * len lean'' + 2 len' lean' = cos(lean) (gr + gN tan(lean) - aF + fb / Mb - pend * load point), pend = leg force / (Mb len)
     */
    const cl = Math.max(0.3, Math.cos(lean));
    const leanV = (Xd * H - X * (wx * nx + wy * ny + wz * nz)) / (H * H + X * X);
    const pend = Math.max(0.5 * gN, T.leg / Mb) / len;
    /* The snow pushes on the loaded edges, not on the middle of the skis. */
    const eo0 = half * ((1 - T.share) * clamp(L.edge / 0.06, -1, 1) + T.share * clamp(R.edge / 0.06, -1, 1));
    const aEq = gr + gN * clamp(Math.tan(lean), -3.2, 3.2) - pend * (eo0 + cp0);
    const kp = 50;
    const kd = 12;
    let need = (len * (lrdd + kp * (this.lr - lean) + kd * (this.lrd - leanV)) + 2 * lenD * leanV) / cl;
    /*
     * Leaning further in: push off the outside ski, then balance torque, then let the feet run wide.
     * Coming back up: turn tighter first (the feet catch up with the body), then torque, and only then the inside ski.
     */
    const fbMax = 90 + 520 * assist + 700 * assist * (1 - sat((speed - 7) / 5));
    const inside = Math.sign(spec);
    const into = need * inside >= 0 || (Math.abs(spec) < 1 && Math.abs(lean) < 0.12);
    let cp: number;
    let fb: number;
    if (into) {
      cp = clamp(cp0 - need / pend, -cpMax, cpMax);
      need -= (cp0 - cp) * pend;
      fb = clamp(need * Mb, -fbMax, fbMax);
      need -= fb / Mb;
    } else {
      const fs0 = 0.4;
      fb = clamp(need * Mb * fs0, -fbMax, fbMax);
      need -= fb / Mb;
      const xm = 4 / cl;
      const extra = clamp(need, -xm, xm);
      const rest = need - extra;
      const fb1 = clamp(fb + rest * Mb, -fbMax, fbMax);
      const mid = cpMax;
      cp = clamp(cp0 - (rest - (fb1 - fb) / Mb) / pend, inside > 0 ? -cpMax : -mid, inside > 0 ? mid : cpMax);
      fb = fb1;
      need = extra;
    }
    /* Shifting the weight from one leg to the other takes a moment. */
    this.cpLp = lp(this.cpLp, cp, 0.012);
    cp = this.cpLp;
    const aF0 = aEq - need;
    /* The feet answer late, so the command leads by a part of what is still missing. */
    const aF = clamp(aF0, -2.8 * G, 2.8 * G);
    T.assistForce = fb;
    T.aF = aF * dir;
    T.leanRef = this.lr;

    /* ---------------------------------------------------------------- edge command */
    /* The edge follows its command about 0.1 s late, so the command looks that far ahead. */
    const latForce = Mb * gN * (Math.tan(clamp(lean + 0.09 * leanV, -1.25, 1.25)) - (eo0 + cp) / Math.max(0.3, H)) + (into ? fb : 0) + 2 * mf * (aF - gr);
    /* A flat ski already holds a little sideways force, so small demands need no edge. */
    const raw = (latForce / (M * gN)) * (1 - 0.92 * sat(wedge * 1.6));
    const ratio = raw - clamp(raw, -FLAT_GRIP, FLAT_GRIP) * (1 - sat((Math.abs(raw) - FLAT_GRIP) / 0.25));
    /* Platform needed to carry the lateral force, and the edge angle whose carved radius fits the path. */
    const holdEst = 0.92;
    let edgeCmd = Math.atan(ratio / holdEst);
    const skidding = sat((Math.abs(beta) - 0.1) / 0.2) * slow;
    edgeCmd += Math.sign(edgeCmd) * (BASE_FRICTION * sat(Math.abs(edgeCmd) / 0.15));
    const kc = (aF / v2) * Rsc;
    if (speed > 3 && skidding < 0.5) {
      const a = Math.abs(kc);
      const c = Math.sign(kc) * (a > 1.02 ? Math.acos(Math.max(0.38, 1 / a)) : 0.17 * a * (0.6 + 0.55 * a * a));
      if (c * edgeCmd > 0 && Math.abs(c) > Math.abs(edgeCmd)) edgeCmd += (c - edgeCmd) * (1 - 2 * skidding) * (1 - drift) * (1 - sat(wedge * 1.6)) * sat(Math.abs(edgeCmd) / 0.03);
    }
    /* Skis that turn tighter than the balance needs are flattened until they drift to the wider path. */
    const tight = aFeet * Math.sign(aF) - Math.abs(aF);
    this.feather = lp(this.feather, clamp((tight - 1) * FEATHER, 0, 0.3) * sat((Math.abs(edgeCmd) - 0.3) / 0.3) * (1 - brake), 0.05);
    edgeCmd -= Math.sign(edgeCmd) * this.feather;
    let angMax = P.maxAngulation * (1 - 0.35 * this.tuck);
    if (pose && pb > 0) edgeCmd += clamp(pose.angulation * 0.6, -0.25, 0.25) * pb;
    const rel = Math.min(angMax, 0.17);
    edgeCmd = clamp(edgeCmd, lean - (lean > 0 ? rel : angMax), lean + (lean < 0 ? rel : angMax));
    T.edgeCmd = edgeCmd;

    /* ---------------------------------------------------------------- yaw command */
    /* A ski that carries load always runs at a small angle to its path; holding against it would only twist the trunk. */
    this.betaLp = lp(this.betaLp, clamp(beta, -0.06, 0.06) * sat(Math.abs(lean) / 0.2) * (1 - brake), 0.25);
    let betaRef = this.betaLp * (1 - drift) - Math.sign(kappa) * Math.max(0.26 * drift, 0.95 * drifting);
    /* Point the skis further into the turn while the feet lack the sideways acceleration that balance asks for. */
    this.accLack = lp(this.accLack, (aF - aFeet) * dir, 0.04);
    betaRef -= clamp(ACC_YAW * this.accLack, -0.1, 0.1) * sat(speed / 4) * sat(Math.abs(lean) / 0.35 - 0.2) * (1 - brake);
    if (brake > 0.02) {
      const b = this.brakeSide * dir;
      betaRef += (-b * 1.42 - betaRef) * Math.min(1, brake * 1.6);
    }
    /* The body has to swing round with the skis, so the skis can only be pivoted quickly while it is above them. */
    const ahead0 = sat((Y - this.yLast - 0.04) / 0.1) * sat(Math.abs(X) / 0.25);
    const pivot = ((0.32 + 0.3 * brake) / (Math.abs(X) + 0.08)) * (1 - 0.8 * ahead0);
    this.bRef += clamp((betaRef - this.bRef) / 0.02, -pivot, pivot) * h;
    if (Math.abs(this.bRef) > Math.abs(betaRef) || this.bRef * betaRef < 0) this.bRef += (betaRef - this.bRef) * Math.min(1, h / 0.05);
    betaRef = this.bRef;
    T.betaRef = betaRef;
    const track = sat((speed - 0.6) / 1.4);
    /* Follow the path that is really being skied, not the one that is wanted. */
    const omPath = ((aFeet + 0.8 * clamp(aF - aFeet, -12, 12)) * dir) / Math.max(1, speed);
    const steerTurn = this.steer * wedge * 0.6;
    let omRef = track * (omPath + (11 - 4 * brake) * clamp(beta - betaRef, -1.2, 1.2) + steerTurn - 0.9 * (1 - brake) * clamp(this.twist, -0.6, 0.6)) + (1 - track) * this.steer * 1.1;
    omRef = clamp(omRef, -5, 5);
    T.om = om;
    T.omRef = omRef;
    const twistFade = this.twist * (omRef - om) > 0 ? 1 - sat((Math.abs(this.twist) - 0.55 - 0.5 * brake) / 0.45) : 1;
    /* A ski that runs clean in its groove cannot be twisted; the legs only guide it. */
    const locked = (1 - sat(Math.max(L.contact.slipMean, R.contact.slipMean) / 0.6)) * sat(Math.abs(lean) / 0.25) * track;
    const yawFree = P.yawTorque * twistFade * (1 + 0.5 * assist * Math.max(brake, 1 - track));
    const yawMax = yawFree * (1 - 0.7 * locked * (1 - brake) * (1 - drift));

    /* ---------------------------------------------------------------- legs */
    let lenT: number = LEG.rest - 0.04 * sat(Math.abs(aLat) / G) - 0.03 * sat(speed / 20) - 0.24 * brake;
    lenT += (LEG.tuck - lenT) * this.tuck;
    if (pose && pb > 0) lenT += (LEG.rest + 0.08 - 0.45 * sat(pose.flexion) - lenT) * pb;
    /* A hop seen by the camera is a short press of the jump key. */
    if (pose && pose.hop && this.hopLeft <= 0 && this.jumpLeft <= 0) this.hopLeft = 0.18;
    this.hopLeft = Math.max(0, this.hopLeft - h);
    const wantJump = input.jump || this.hopLeft > 0;
    if (this.stroke >= 0) {
      /* The body rises for the plant and drops onto the poles. */
      const c = this.stroke;
      lenT += c < PUSH_END ? 0.05 - 0.15 * sat(c / 0.3) : -0.1 + 0.15 * sat((c - PUSH_END) / 0.5);
    }
    /* A leg can only reach out sideways from a lower hip. */
    lenT -= 0.045 * this.skate;
    if (wantJump) lenT = LEG.crouch;
    this.lenRef = lp(this.lenRef, lenT, wantJump ? 0.12 : 0.16);
    this.crouched = sat((LEG.rest - len) / (LEG.rest - LEG.crouch));
    if (this.jumpWas && !wantJump) {
      this.jumpLeft = 0.45;
      /* A deep crouch allows a stronger push; a hop comes mostly from the ankles. */
      this.jumpPush = 1.7 + 0.05 * sat((LEG.rest - len) / 0.3);
    }
    this.jumpWas = wantJump;
    const jumping = wantJump || this.jumpLeft > 0;
    const sp = Math.sin(lean);
    /* Carry the body at the lean it really has, also when it hangs further inside than planned. */
    const ff = Mb * Math.max(0, gN * cl + (aFeet - gr) * sp - len * leanV * leanV, gN / Math.max(0.36, cl) - 0.5 * gN * sat((0.3 - Math.abs(lean)) / 0.3));
    const wl = 7.5;
    const strength = P.legStrength * M * G * (1 + 0.35 * assist);
    const fade = sat((LEG.max - len) / 0.07);
    /* A leaning skier does not give up the support of the outside leg to get lower. */
    const rising = sat(-Math.sign(lean) * leanV * 1.5 - 0.3);
    const give = ff * (0.9 - 0.8 * sat((Math.abs(lean) - 0.15) / 0.5) * (1 - sat((len - 1) / 0.1)) * (1 - rising));
    /* From edge to edge the body passes low over the skis: the legs fold so that it is not thrown up by standing upright. */
    this.stand = Math.min(this.stand + 0.4 * h, H + 0.04, LEG.max);
    const lenC = jumping ? this.lenRef : Math.min(this.lenRef, this.stand / Math.max(0.35, Math.cos(lean)));
    let leg = ff + Math.max(-give, Mb * (wl * wl * (lenC - len) - 1.7 * wl * lenD));
    if (this.jumpLeft > 0) {
      this.jumpLeft -= h;
      leg = this.jumpPush * M * gN * sat((LEG.max - 0.02 - len) / 0.05);
      if (len > LEG.max - 0.03) this.jumpLeft = 0;
    }
    leg = clamp(leg, 0.06 * M * G, strength) * fade;
    T.leg = leg;

    const shareR = clamp(0.5 + cp / sideW, 0.1, 0.9);
    T.share = shareR;
    const tl = L.touch, tr = R.touch;
    const wL = (1 - shareR) * (0.06 + tl);
    const wR = shareR * (0.06 + tr);
    const contact = Math.min(1, tl + tr);
    const legL = (leg * contact * wL) / (wL + wR) + 25;
    const legR = (leg * contact * wR) / (wL + wR) + 25;

    /* ---------------------------------------------------------------- fore-aft balance */
    const lead = (R.x - L.x) * fx + (R.y - L.y) * fy + (R.z - L.z) * fz;
    const mr = (Mb * 2 * mf) / M;
    /* Snow force on the skis against the control direction, also from skis that stand in a wedge. */
    const back0 = -((T.friction.x + T.lateral.x) * fx + (T.friction.y + T.lateral.y) * fy + (T.friction.z + T.lateral.z) * fz);
    this.fricLp = lp(this.fricLp, back0, 0.04 + 0.4 * (1 - sat(speed / 2)));
    /* The air pushes the body back, the snow pushes the feet back; the ankles balance the difference. */
    const dragF = -(T.drag.x * fx + T.drag.y * fy + T.drag.z * fz);
    const fricAcc = this.fricLp / (2 * mf) - dragF / Mb;
    /* Shifting the pressure along the ski keeps the snow from turning the skis out of the path. */
    const pressN = Math.max(0, L.N + R.N);
    const Fs = L.contact.lateral + R.contact.lateral;
    const FsS = Fs < 0 ? -Math.max(400, -Fs) : Math.max(400, Fs);
    const turning = sat(Math.abs(Fs) / 250 - 0.3) * (1 - brake) * (1 - sat(wedge * 2));
    const kwAll = 2 * L.contact.prof.yawInertia * 55;
    const tqWant = kwAll * (omRef - om);
    /* The legs only pass angular momentum to the trunk; in the end the snow has to give it, through the pressure point. */
    const tqBody = 10 * (omPath - this.bodyOm) + 40 * this.twist;
    const Mdes = clamp(tqWant - clamp(tqWant, -2 * yawMax, 2 * yawMax) + tqBody, -90, 90);
    const cpNow = pressN > 100 ? clamp((-T.fp * H) / pressN, -0.3, 0.3) : 0;
    const star = clamp(cpNow - (L.contact.yawMoment + R.contact.yawMoment - Mdes) / FsS, -0.2, 0.2);
    this.cpStar = lp(this.cpStar, this.copTrim + (star - this.copTrim) * turning, 0.04);
    this.copTrim += (clamp(this.cpStar, -0.13, 0.13) - this.copTrim) * turning * Math.min(1, h / 0.22) - (this.copTrim * h) / 3;
    /* Coriolis acceleration of the body while it leans in or out on a curved path. */
    const aCor = 2 * omPath * Xd * turning;
    /* Lean against the braking force of the snow so that the pressure stays under the boots. */
    const lead0 = clamp((-H * mr * (fricAcc + aCor)) / Math.max(400, pressN), -0.3, 0.3);
    this.brakeLean = lp(this.brakeLean, lead0, 0.05);
    const yRef = 0.02 + 0.03 * this.tuck + this.copTrim + this.brakeLean;
    /* Lever of the loaded foot: the boots are not side by side in a turn. */
    const Yl = Y - lead * (shareR - 0.5);
    /* Pressure point wanted ahead of the boots for the balance. */
    const pull = (mr * (130 * (Y - yRef) + 20 * (Yd - (1 - brake) * (om - omPath) * X) + fricAcc + aCor) * H) / Math.max(150, pressN);
    const cpWant = Yl + pull;
    /*
     * In a turn the pressure point also steers the skis, so it stays near the place where they turn as wanted.
     * What the balance lacks comes from the arms, the trunk and the balance help; far off balance the skis have to wait.
     */
    const band = 0.06 + 0.4 * (1 - turning) + 0.4 * sat((Math.abs(Y - yRef) - 0.12) / 0.25);
    const cpHas = clamp(clamp(cpWant, this.cpStar - band, this.cpStar + band), -0.28, 0.28);
    let fp = (-pressN * cpHas) / H;
    const faMax = 70 + 330 * assist;
    const fa = clamp((-Math.max(150, pressN) * (cpWant - cpHas)) / H, -faMax, faMax);
    const fpMax = (pressN * 0.26) / H + 60;
    fp = clamp(fp, -fpMax, fpMax);
    const fq = fp + fa;
    T.fp = fp;
    T.yRef = this.yLast = yRef;

    /* ---------------------------------------------------------------- poles and skating */
    let push = 0;
    const mayPush = speed < PUSH_TOP && !wantJump && this.jumpLeft <= 0 && brake < 0.1 && this.brake < 0.1;
    if (this.stroke < 0 && input.push && mayPush && speed < PUSH_TOP - 1.5) this.stroke = 0.84;
    if (this.stroke >= 0) {
      const was = this.stroke;
      this.stroke += h / PUSH_TIME;
      /* A tap gives one whole push; the arms only come forward again for another one. */
      if (this.stroke >= 1) this.stroke -= 1;
      if ((was < 0.62 && this.stroke >= 0.62 && !(input.push && mayPush)) || this.jumpLeft > 0 || this.brake > 0.5) this.stroke = -1;
    }
    const press = this.stroke >= 0 && this.stroke < PUSH_END ? Math.sin((Math.PI * this.stroke) / PUSH_END) : 0;
    /* Skis turned out hold only where the slope does not pull sideways. */
    const step = this.stroke < 0 ? 0 : (1 - sat((Math.abs(gr) - 1) / 1.2)) * (1 - sat((speed - PUSH_TOP + 1) / 1.5));
    this.skate += clamp(step - this.skate, -h / 0.3, h / 0.4);
    this.skatePhase = this.stroke >= 0 ? this.stroke : (this.skatePhase + h / PUSH_TIME) % 1;
    push = (PUSH_FORCE * press + SKATE_FORCE * this.skate * (legPush(this.skatePhase, true) + legPush(this.skatePhase, false))) * (1 - 0.7 * sat(speed / PUSH_TOP));
    this.plant = press;

    /* ---------------------------------------------------------------- forces on the body */
    const rho = this.airDensity();
    const tk = this.tuck * sat((0.95 - len) / 0.15);
    const cda = P.cdaUpright + (P.cdaTuck - P.cdaUpright) * tk - (P.cdaUpright - P.cdaTuck) * 0.35 * sat((LEG.rest - len) / 0.3) * (1 - tk);
    const va = Math.sqrt(this.vx * this.vx + this.vy * this.vy + this.vz * this.vz);
    const kD = 0.5 * rho * cda * va;
    set(T.drag, -kD * this.vx, -kD * this.vy, -kD * this.vz);
    const ka = Mb / M;
    const kb = mf / M;
    /* The trunk hands the push on to the feet, so that they do not stay behind. */
    const pf = push * kb * dir;
    let Bx = T.drag.x + this.fx * ka + fb * rx + fq * fx + push * ka * fx * dir;
    let By = T.drag.y + this.fy * ka + fb * ry + fq * fy + push * ka * fy * dir - Mb * G;
    let Bz = T.drag.z + this.fz * ka + fb * rz + fq * fz + push * ka * fz * dir;

    /* ---------------------------------------------------------------- stance: keep the skis apart and level */
    const leadD = ((R.vx - L.vx) * fx + (R.vy - L.vy) * fy + (R.vz - L.vz) * fz);
    const sideD = ((R.vx - L.vx) * rx + (R.vy - L.vy) * ry + (R.vz - L.vz) * rz);
    const leadRef = 0.16 * sp;
    /* The slanted legs push the boots apart; adductors hold against it. */
    const fs = clamp(1900 * (w0 - sideW) - 170 * sideD - (0.25 * leg * sideW) / H, -420, 420);
    const fl = clamp(900 * (leadRef - lead) - 120 * leadD, -200, 200);

    /* Hips and trunk pull the upper body back over the skis; the joint stops near 65 degrees. */
    const stop = Math.max(0, Math.abs(this.twist) - 0.95) * Math.sign(this.twist);
    const yawJoint = -26 * this.twist - 260 * stop + (7 + (stop !== 0 ? 12 : 0)) * (this.bodyOm - om);
    let bodyTorque = 0;
    set(T.normal, 0, 0, 0);
    set(T.lateral, 0, 0, 0);
    set(T.friction, 0, 0, 0);
    let hbar = 0;
    /* Both shanks belong to one body, so a light ski cannot tip onto its shovel or tail on its own. */
    const level = clamp(1200 * (L.contact.al - R.contact.al) + 40 * (L.contact.alVel - R.contact.alVel), -120, 120);
    /* The same holds for turning them apart: thighs and boots keep them parallel, or in the wedge that is asked for. */
    const apart = Math.atan2(R.fx * rx + R.fy * ry + R.fz * rz, R.fx * fx + R.fy * fy + R.fz * fz) - Math.atan2(L.fx * rx + L.fy * ry + L.fz * rz, L.fx * fx + L.fy * fy + L.fz * fz);
    const pair = clamp(300 * (apart + wedge * 1.04) + 20 * (R.om - L.om), -90, 90);
    /* Fore-aft pressure goes through the leg that stands firmly. */
    const pe = 2;
    const pressL = Math.pow(1 - this.shareLp, pe) / (Math.pow(1 - this.shareLp, pe) + Math.pow(this.shareLp, pe));

    for (let i = 0; i < 2; i++) {
      const f = this.feet[i];
      const o = this.feet[1 - i];
      const c = f.contact;
      const sgn = i === 0 ? -1 : 1;
      const Fl = i === 0 ? legL : legR;
      /* The ankles press through the ski that carries the load. */
      const part = i === 0 ? wL / (wL + wR) : wR / (wL + wR);
      const pitchMoment = fp * H * (i === 0 ? pressL : 1 - pressL) + sgn * level;
      /* The leg pushes from the loaded edge towards the body. */
      const eo = c.prof.half * clamp(f.edge / 0.06, -1, 1);
      let dx = this.px - f.x - rx * eo, dy = this.py - f.y - ry * eo, dz = this.pz - f.z - rz * eo;
      const l = Math.sqrt(dx * dx + dy * dy + dz * dz);
      f.legLen = l;
      const il = 1 / l;
      dx *= il;
      dy *= il;
      dz *= il;
      let F = Fl;
      if (l < LEG.min + 0.04) {
        const ld = (this.vx - f.vx) * dx + (this.vy - f.vy) * dy + (this.vz - f.vz) * dz;
        F += Math.max(0, 45000 * (LEG.min + 0.04 - l) - 900 * ld);
      } else if (l > LEG.max) {
        /* A stretched leg takes the foot along. */
        const ld = (this.vx - f.vx) * dx + (this.vy - f.vy) * dy + (this.vz - f.vz) * dz;
        F -= clamp(25000 * (l - LEG.max) + 550 * ld, 0, 4000);
      }
      Bx += F * dx;
      By += F * dy;
      Bz += F * dz;
      /* Predicted velocity of the boot without snow contact. */
      const px = -F * dx - 0.5 * fb * rx - part * fq * fx + sgn * (fs * rx + fl * fx) + this.fx * kb + pf * fx;
      const py = -F * dy - 0.5 * fb * ry - part * fq * fy + sgn * (fs * ry + fl * fy) + this.fy * kb + pf * fy - mf * G;
      const pz = -F * dz - 0.5 * fb * rz - part * fq * fz + sgn * (fs * rz + fl * fz) + this.fz * kb + pf * fz;
      const hm = h / mf;
      const ux = f.vx + px * hm, uy = f.vy + py * hm, uz = f.vz + pz * hm;

      /* ski frame */
      const fnx = f.nx, fny = f.ny, fnz = f.nz;
      let gx = f.fx, gy = f.fy, gz = f.fz;
      let k = gx * fnx + gy * fny + gz * fnz;
      gx -= k * fnx;
      gy -= k * fny;
      gz -= k * fnz;
      k = 1 / Math.sqrt(gx * gx + gy * gy + gz * gz);
      gx *= k;
      gy *= k;
      gz *= k;
      const sx = gy * fnz - gz * fny, sy = gz * fnx - gx * fnz, sz = gx * fny - gy * fnx;
      const un = ux * fnx + uy * fny + uz * fnz;
      let uf = ux * gx + uy * gy + uz * gz;
      const ul = ux * sx + uy * sy + uz * sz;

      /* edge angle: muscles turn boot and ski about the long axis (critically damped, limited torque) */
      const wedgeEdge = -sgn * wEdgeN;
      const cmd = clamp(edgeCmd + wedgeEdge, -1.32, 1.32);
      const we = 19;
      /* The skier knows how fast the lean changes, so the edge does not trail behind it. */
      f.cmdV += (clamp((cmd - f.cmd) / h, -7, 7) - f.cmdV) * Math.min(1, h / 0.04);
      f.cmd = cmd;
      f.edgeV += clamp(we * we * (cmd - f.edge) + 2 * we * (0.7 * f.cmdV - f.edgeV), -170, 170) * h;
      f.edge += f.edgeV * h;
      const th = f.edge;

      const height = (f.y - f.hs) * fny;
      c.solveNormal(h, mf, 0.9, height, un, th, f.ta, f.tb, pitchMoment, f.snow, uf, ul, 2);
      f.N = c.normal;
      /* Contact is felt at once; a foot that loses it keeps pressing down for a moment. */
      const tch = sat(c.normal / (0.1 * M * G));
      f.touch += (tch - f.touch) * Math.min(1, h / (tch > f.touch ? 0.008 : 0.06));

      /* yaw: parallel skis follow omRef, the wedge adds a toe-in angle */
      const cross = (o.fx * gx + o.fy * gy + o.fz * gz);
      const rel = Math.atan2(o.fx * sx + o.fy * sy + o.fz * sz, cross);
      const toe = -sgn * wedge * 0.52;
      const omI = omRef + 9 * (toe + rel * 0.5);
      const kw = c.prof.yawInertia * 55;
      const unload = 1 - 0.75 * (1 - track) * sat(Math.abs(this.steer) * 2);
      const yawAid = clamp(kw * (omI - f.om), -1, 1) * 45 * assist * slow;
      const om0 = f.om + ((yawJoint * 0.5 + yawAid - sgn * pair) * h) / c.prof.yawInertia;
      /* The inside leg is free to turn its ski along. */
      const yawLeg = part < 0.45 ? yawFree : yawMax;
      c.solveLateral(h, mf, uf, ul, om0, th, f.snow, kw, omI, yawLeg * (wedge > 0.1 ? 1.4 : 1), unload, 3);
      const tq = clamp(kw * (omI - c.yawRate), -yawLeg, yawLeg);
      bodyTorque -= tq + yawJoint * 0.5;
      f.om = c.yawRate;

      /* kinetic friction along the ski; grows slowly with speed as the melt film shears (Colbeck 1992) */
      const press = Math.sqrt(c.normal * c.normal + c.lateral * c.lateral);
      const sv = Math.abs(uf);
      const mu = f.snow.mu * c.prof.preset.glide * (0.95 + 0.005 * sv + 0.5 * Math.exp(-sv / 0.4));
      const drive = c.along * hm;
      uf += drive;
      const stop = (mu * press + c.compaction) * hm;
      const af = uf > stop ? uf - stop : uf < -stop ? uf + stop : 0;
      f.fric = (uf - af) / hm - c.along;
      const ff2 = -(uf - af) / hm;
      uf = af;

      const vn = c.velNormal;
      const vq = c.velLat;
      f.vx = gx * uf + sx * vq + fnx * vn;
      f.vy = gy * uf + sy * vq + fny * vn;
      f.vz = gz * uf + sz * vq + fnz * vn;
      f.ox = f.x;
      f.oy = f.y;
      f.oz = f.z;
      f.x += f.vx * h;
      f.y += f.vy * h;
      f.z += f.vz * h;
      const w = f.om * h;
      f.fx = gx + sx * w;
      f.fy = gy + sy * w;
      f.fz = gz + sz * w;
      f.rx = sx;
      f.ry = sy;
      f.rz = sz;

      T.normal.x += c.normal * fnx;
      T.normal.y += c.normal * fny;
      T.normal.z += c.normal * fnz;
      T.lateral.x += c.lateral * sx + c.along * gx;
      T.lateral.y += c.lateral * sy + c.along * gy;
      T.lateral.z += c.lateral * sz + c.along * gz;
      T.friction.x += ff2 * gx;
      T.friction.y += ff2 * gy;
      T.friction.z += ff2 * gz;
      hbar += c.normal;
    }

    /* upper body yaw: reacts to the leg torques */
    /*
     * Inertia of the body about the surface normal, kg m2: 2.6 about its long axis with arms and poles held wide,
     * about 9 about a transverse axis when crouched; a leaning body turns about a mix of both.
     */
    const Ib = 2.6 + 6.4 * sp * sp;
    this.bodyOm += (bodyTorque / Ib) * h;
    this.twist += (om - this.bodyOm) * h;

    const hb = h / Mb;
    this.vx += Bx * hb;
    this.vy += By * hb;
    this.vz += Bz * hb;
    this.ox = this.px;
    this.oy = this.py;
    this.oz = this.pz;
    this.px += this.vx * h;
    this.py += this.vy * h;
    this.pz += this.vz * h;

    /* ---------------------------------------------------------------- telemetry and events */
    T.lean = lean;
    T.y = Y;
    T.fwdX = fx * dir;
    T.fwdY = fy * dir;
    T.fwdZ = fz * dir;
    const eTot = 1 / len;
    this.ux = ex * eTot;
    this.uy = ey * eTot;
    this.uz = ez * eTot;
    this.loadLp = lp(this.loadLp, Math.hypot(T.normal.x + T.lateral.x, T.normal.y + T.lateral.y, T.normal.z + T.lateral.z) / (M * G), 0.03);
    const latA = (T.lateral.x * rx + T.lateral.y * ry + T.lateral.z * rz) / M + gr;
    this.curv = lp(this.curv, speed > 1 ? clamp((latA * Math.abs(vf) * dir) / (speed * v2), -0.5, 0.5) : 0, 0.06);
    const slipping = Math.min(L.contact.use, R.contact.use) > 0.93 && Math.max(L.contact.slipMean, R.contact.slipMean) > 0.06 * speed + 0.4 && this.brake < 0.05 && drift < 0.1;
    const have = Math.abs(this.curv) * v2;
    if (slipping && assist > 0 && Math.abs(aWant) > have) this.gripCap += (Math.max(3, have * 0.97) - this.gripCap) * Math.min(1, (h * sat(assist * 1.6)) / 0.1);
    else this.gripCap = Math.min(30, this.gripCap + 5 * h);
    const sk = speed > 0.5 ? sat((Math.max(L.contact.slipMean, R.contact.slipMean) / speed) / 0.35) : 0;
    this.skidLp = lp(this.skidLp, sk, 0.06);

    if (hbar < 15) this.airClock += h;
    else this.airClock = 0;
    this.state.airTime = this.airClock;
    if (this.airClock > (len > LEG.max - 0.03 ? 0.015 : 0.05)) {
      this.takeOff(input, fx, fy, fz, rx, ry, rz, om);
      return;
    }
    this.state.mode = speed < 0.1 && !input.push && Math.abs(input.steer) < 0.1 ? 'idle' : 'ski';

    /* ---------------------------------------------------------------- falls */
    this.wrongEdge = lp(this.wrongEdge, (L.edge + R.edge) * vl > 0.2 && Math.abs(vl) > 1.5 ? 1 : 0, 0.1);
    const s = this.terrain.surface(this.px, this.pz, this.surf);
    const clear = (this.py - s.h) * s.ny;
    if (!(len < 10)) this.crash('error');
    else if (clear < 0.27 || Math.abs(lean) > 1.32) {
      this.crash(this.wrongEdge > 0.3 ? 'edge' : Math.max(L.contact.use, R.contact.use) > 0.9 && skidding > 0.3 ? 'grip' : 'balance');
    } else if (Math.abs(Y) > 0.72 * len) this.crash('balance');
    else if (len < LEG.min - 0.02) this.crash('landing');
  }

  /* ------------------------------------------------------------------ in the air */

  private inertia(out: [number, number, number], len: number): [number, number, number] {
    const t = sat((LEG.rest - len) / 0.5);
    /* Pitch, yaw and roll inertia about the centre of mass, kg m2: standing on skis and tucked. */
    out[0] = 17 - 8.5 * t;
    out[1] = 5.2 - 1.6 * t;
    out[2] = 15.5 - 8 * t;
    return out;
  }
  private readonly I: [number, number, number] = [0, 0, 0];

  private takeOff(input: ControlInput, fx: number, fy: number, fz: number, rx: number, ry: number, rz: number, om: number): void {
    this.air = true;
    const s = this.bodySpin();
    const ux = this.ux, uy = this.uy, uz = this.uz;
    /* Body forward: ski direction made perpendicular to the body axis. */
    let k = fx * ux + fy * uy + fz * uz;
    let bx = fx - k * ux, by = fy - k * uy, bz = fz - k * uz;
    k = 1 / Math.hypot(bx, by, bz);
    bx *= k;
    by *= k;
    bz *= k;
    this.bx = bx;
    this.by = by;
    this.bz = bz;
    const I = this.inertia(this.I, LEG.rest);
    const qx = by * uz - bz * uy, qy = bz * ux - bx * uz, qz = bx * uy - by * ux;
    const jump = this.state.mode === 'ski' ? 1 : 0;
    /* A turn or somersault starts with a push against the snow at take-off. */
    const wp = clamp((s[0] * qx + s[1] * qy + s[2] * qz) * 0.35, -1.2, 1.2) - input.airPitch * 3.6 * jump;
    const wr = clamp((s[0] * bx + s[1] * by + s[2] * bz) * 0.35, -1.2, 1.2);
    const wy = -clamp(om, -2.5, 2.5) * 0.5 - input.airYaw * 3.4 * jump;
    this.lx = I[0] * wp * qx + I[1] * wy * ux + I[2] * wr * bx;
    this.ly = I[0] * wp * qy + I[1] * wy * uy + I[2] * wr * by;
    this.lz = I[0] * wp * qz + I[1] * wy * uz + I[2] * wr * bz;
    this.tuckAir = 0;
    this.jumpLeft = 0;
    this.stroke = -1;
    this.plant = this.skate = 0;
  }

  private airStep(h: number, input: ControlInput): void {
    const P = this.params;
    const L = this.feet[0], R = this.feet[1];
    const Mb = P.bodyMass, mf = this.mf, M = this.total;
    const T = this.T;
    const assist = sat(input.assist);
    const lp = (a: number, b: number, tau: number) => a + (b - a) * Math.min(1, h / tau);
    this.airClock += h;
    this.state.airTime = this.airClock;
    this.state.mode = this.airClock > 0.12 ? 'air' : 'ski';
    this.tuck = lp(this.tuck, sat(input.tuck), 0.2);
    this.steer = lp(this.steer, 0, 0.1);
    this.brake = lp(this.brake, 0, 0.1);
    this.wedge = lp(this.wedge, 0, 0.15);
    this.jumpWas = false;

    /* attitude: angular momentum is conserved, the posture sets the inertia */
    const spinIn = Math.abs(input.airYaw) + Math.abs(input.airPitch);
    this.tuckAir = lp(this.tuckAir, Math.max(sat(spinIn), this.tuck, input.jump ? 1 : 0), 0.18);
    let ux = this.ux, uy = this.uy, uz = this.uz, bx = this.bx, by = this.by, bz = this.bz;
    let qx = by * uz - bz * uy, qy = bz * ux - bx * uz, qz = bx * uy - by * ux;
    const s = this.terrain.surface(this.px, this.pz, this.surf);
    const clear = (this.py - s.h) * s.ny;
    const vn = -(this.vx * s.nx + this.vy * s.ny + this.vz * s.nz);
    /* Time to landing on the slope below, from the ballistic path. */
    const gap = Math.max(0, clear - 1.05);
    const gn = G * s.ny;
    const land = Math.min(2, (Math.sqrt(vn * vn + 2 * gn * gap) - vn) / gn);
    const prepare = sat((0.55 - land) / 0.35);
    /* The legs are pulled up after take-off, more in a high jump, and reach for the snow before landing. */
    const legRef = 1.13 - 0.13 * sat(this.airClock / 0.12) * sat((land - 0.1) / 0.12) - 0.09 * sat((land - 0.25) / 0.3) - 0.15 * sat((land - 0.6) / 0.5) - 0.25 * this.tuckAir * (1 - prepare);
    const I = this.inertia(this.I, legRef);
    let wp = (this.lx * qx + this.ly * qy + this.lz * qz) / I[0];
    let wy = (this.lx * ux + this.ly * uy + this.lz * uz) / I[1];
    let wr = (this.lx * bx + this.ly * by + this.lz * bz) / I[2];
    /*
     * Arms and trunk can hold the attitude for a short flight; assist adds torque so that the skis meet the slope
     * under the body. Neither changes the flight path.
     */
    const vh = Math.hypot(this.vx, this.vy, this.vz) || 1;
    const mixN = sat(land < 1.2 ? 1 - land / 1.6 : 0.3);
    let tx = s.nx * mixN, ty = s.ny * mixN + (1 - mixN), tz = s.nz * mixN;
    const tl = 1 / Math.hypot(tx, ty, tz);
    tx *= tl;
    ty *= tl;
    tz *= tl;
    const errP = tx * bx + ty * by + tz * bz;
    const errR = tx * qx + ty * qy + tz * qz;
    const free = 1 - sat(Math.abs(input.airPitch) * 2);
    const hold = 0.35 + 0.65 * assist;
    const tqP = clamp((-errP * 26 - wp * 9) * I[0] * 0.45, -60, 60) * hold * free;
    const tqR = clamp((errR * 26 - wr * 9) * I[2] * 0.45, -60, 60) * hold * free;
    const dirT = (this.vx * bx + this.vy * by + this.vz * bz) >= -0.3 * vh ? 1 : -1;
    const side = ((this.vx * qx + this.vy * qy + this.vz * qz) / vh) * dirT;
    const freeY = 1 - sat(Math.abs(input.airYaw) * 2);
    const tqY = freeY * hold * (0.35 + prepare) * clamp((-side * 16 - wy * 6) * I[1], -26, 26) - input.airYaw * 9 * assist;
    const pitchUser = -input.airPitch * 14 * assist;
    this.lx += (qx * (tqP + pitchUser) + bx * tqR + ux * tqY) * h;
    this.ly += (qy * (tqP + pitchUser) + by * tqR + uy * tqY) * h;
    this.lz += (qz * (tqP + pitchUser) + bz * tqR + uz * tqY) * h;
    wp = (this.lx * qx + this.ly * qy + this.lz * qz) / I[0];
    wy = (this.lx * ux + this.ly * uy + this.lz * uz) / I[1];
    wr = (this.lx * bx + this.ly * by + this.lz * bz) / I[2];
    const ox = wp * qx + wy * ux + wr * bx, oy = wp * qy + wy * uy + wr * by, oz = wp * qz + wy * uz + wr * bz;
    ux += (oy * uz - oz * uy) * h;
    uy += (oz * ux - ox * uz) * h;
    uz += (ox * uy - oy * ux) * h;
    let k = 1 / Math.hypot(ux, uy, uz);
    ux *= k;
    uy *= k;
    uz *= k;
    bx += (oy * bz - oz * by) * h;
    by += (oz * bx - ox * bz) * h;
    bz += (ox * by - oy * bx) * h;
    k = bx * ux + by * uy + bz * uz;
    bx -= k * ux;
    by -= k * uy;
    bz -= k * uz;
    k = 1 / Math.hypot(bx, by, bz);
    bx *= k;
    by *= k;
    bz *= k;
    qx = by * uz - bz * uy;
    qy = bz * ux - bx * uz;
    qz = bx * uy - by * ux;
    this.ux = ux;
    this.uy = uy;
    this.uz = uz;
    this.bx = bx;
    this.by = by;
    this.bz = bz;

    const rho = this.airDensity();
    const tk = this.tuck * 0.9;
    const cda = P.cdaUpright * 1.08 + (P.cdaTuck - P.cdaUpright * 1.08) * tk;
    const va = Math.hypot(this.vx, this.vy, this.vz);
    const kD = 0.5 * rho * cda * va;
    /* Small lift of the stretched body and skis, Cl*A about 0.05 m2, perpendicular to the path. */
    const kL = 0.5 * rho * 0.05 * va * (1 - tk);
    const hv = Math.hypot(this.vx, this.vz) || 1;
    const lxA = (-this.vy * this.vx) / hv, lzA = (-this.vy * this.vz) / hv;
    set(T.drag, -kD * this.vx + kL * lxA, -kD * this.vy + kL * hv, -kD * this.vz + kL * lzA);
    let Bx = T.drag.x + (this.fx * Mb) / M;
    let By = T.drag.y + (this.fy * Mb) / M - Mb * G;
    let Bz = T.drag.z + (this.fz * Mb) / M;
    set(T.normal, 0, 0, 0);
    set(T.lateral, 0, 0, 0);
    set(T.friction, 0, 0, 0);

    let touched = 0;
    for (let i = 0; i < 2; i++) {
      const f = this.feet[i];
      const c = f.contact;
      const sgn = i === 0 ? -1 : 1;
      this.sense(f, i);
      /* legs hold the skis under the body */
      const off = sgn * P.stance * 0.5;
      const gx = this.px - ux * legRef + qx * off, gy = this.py - uy * legRef + qy * off, gz = this.pz - uz * legRef + qz * off;
      const rvx = this.vx + oy * (gz - this.pz) - oz * (gy - this.py);
      const rvy = this.vy + oz * (gx - this.px) - ox * (gz - this.pz);
      const rvz = this.vz + ox * (gy - this.py) - oy * (gx - this.px);
      const kf = mf * 170, df = mf * 22;
      const Fx = clamp(kf * (gx - f.x) + df * (rvx - f.vx), -900, 900);
      const Fy = clamp(kf * (gy - f.y) + df * (rvy - f.vy), -900, 900);
      const Fz = clamp(kf * (gz - f.z) + df * (rvz - f.vz), -900, 900);
      Bx -= Fx;
      By -= Fy;
      Bz -= Fz;
      const hm = h / mf;
      f.vx += (Fx + (this.fx * mf) / M) * hm;
      f.vy += (Fy + (this.fy * mf) / M) * hm - G * h;
      f.vz += (Fz + (this.fz * mf) / M) * hm;
      f.legLen = Math.hypot(this.px - f.x, this.py - f.y, this.pz - f.z);
      /* skis follow the body; ankles tilt them towards the slope before landing */
      const slope = bx * f.nx + by * f.ny + bz * f.nz;
      const ankle = clamp(-slope, -0.45, 0.45) * (0.3 + 0.7 * prepare);
      let wx = bx + ux * ankle, wy2 = by + uy * ankle, wz = bz + uz * ankle;
      const wl = 1 / Math.hypot(wx, wy2, wz);
      wx *= wl;
      wy2 *= wl;
      wz *= wl;
      const kq = Math.min(1, h / 0.05);
      f.fx += (wx - f.fx) * kq;
      f.fy += (wy2 - f.fy) * kq;
      f.fz += (wz - f.fz) * kq;
      const fl = 1 / Math.hypot(f.fx, f.fy, f.fz);
      f.fx *= fl;
      f.fy *= fl;
      f.fz *= fl;
      f.om = -wy;
      const height = (f.y - f.hs) * f.ny;
      /* surface frame of the ski for the contact test */
      const dn = f.fx * f.nx + f.fy * f.ny + f.fz * f.nz;
      let sx = f.fx - dn * f.nx, sy = f.fy - dn * f.ny, sz = f.fz - dn * f.nz;
      const sl = 1 / Math.max(1e-4, Math.hypot(sx, sy, sz));
      sx *= sl;
      sy *= sl;
      sz *= sl;
      const rx = sy * f.nz - sz * f.ny, ry = sz * f.nx - sx * f.nz, rz = sx * f.ny - sy * f.nx;
      f.rx = rx;
      f.ry = ry;
      f.rz = rz;
      const edgeAir = clamp(Math.atan2(ux * rx + uy * ry + uz * rz, ux * f.nx + uy * f.ny + uz * f.nz), -1.4, 1.4);
      f.edge = edgeAir;
      f.edgeV = 0;
      f.N = 0;
      f.touch = 0;
      f.fric = 0;
      const al = Math.asin(clamp(dn, -1, 1));
      c.velLat = 0;
      c.yawRate = 0;
      c.normal = 0;
      c.lateral = 0;
      c.slipMean = 0;
      c.al = al;
      c.alVel = 0;
      c.f1 *= 0.98;
      c.f2 *= 0.98;
      c.r1 *= 0.98;
      c.r2 *= 0.98;
      c.lat.fill(0);
      c.delta.fill(0);
      c.load.fill(0);
      c.groove.fill(0);
      const reach = Math.abs(Math.sin(al)) * c.prof.frontLength + 0.06;
      if (height < reach + 0.05) {
        const un = f.vx * f.nx + f.vy * f.ny + f.vz * f.nz;
        const uf = f.vx * sx + f.vy * sy + f.vz * sz;
        const ul = f.vx * rx + f.vy * ry + f.vz * rz;
        c.solveNormal(h, mf, 0.9, height, un, f.edge, f.ta, f.tb, 0, f.snow, uf, ul, 2);
        if (c.normal > 40) touched += c.normal;
        const dv = c.velNormal - un;
        f.vx += f.nx * dv;
        f.vy += f.ny * dv;
        f.vz += f.nz * dv;
        f.N = c.normal;
        f.touch = sat(c.normal / 400);
      }
      f.ox = f.x;
      f.oy = f.y;
      f.oz = f.z;
      f.x += f.vx * h;
      f.y += f.vy * h;
      f.z += f.vz * h;
    }
    const hb = h / Mb;
    this.vx += Bx * hb;
    this.vy += By * hb;
    this.vz += Bz * hb;
    this.ox = this.px;
    this.oy = this.py;
    this.oz = this.pz;
    this.px += this.vx * h;
    this.py += this.vy * h;
    this.pz += this.vz * h;
    this.loadLp = lp(this.loadLp, 0, 0.03);
    this.curv = lp(this.curv, 0, 0.05);
    T.leg = 0;
    T.fwdX = bx;
    T.fwdY = by;
    T.fwdZ = bz;
    this.bodyOm = -wy;

    const up = ux * s.nx + uy * s.ny + uz * s.nz;
    /* The body touches down with the seat or, head over heels, with the head. */
    const p = this.seen?.live ? this.seen.points : null;
    const head = p ? p[0] * s.nx + p[1] * s.ny + p[2] * s.nz : 0.7 * up;
    if (clear < 0.24 || clear + head < 0.24) {
      this.crash('landing');
      return;
    }
    if (touched > 0) {
      if (up < 0.35) {
        this.crash('landing');
        return;
      }
      this.landFrom(h);
    }
  }

  private landFrom(h: number): void {
    const s = this.surf;
    this.air = false;
    this.airClock = 0;
    const L = this.feet[0], R = this.feet[1];
    const nx = s.nx, ny = s.ny, nz = s.nz;
    let fx = L.fx + R.fx, fy = L.fy + R.fy, fz = L.fz + R.fz;
    const k = fx * nx + fy * ny + fz * nz;
    fx -= k * nx;
    fy -= k * ny;
    fz -= k * nz;
    const l = 1 / Math.max(1e-6, Math.hypot(fx, fy, fz));
    fx *= l;
    fy *= l;
    fz *= l;
    const rx = fy * nz - fz * ny, ry = fz * nx - fx * nz, rz = fx * ny - fy * nx;
    const ex = this.px - (L.x + R.x) / 2, ey = this.py - (L.y + R.y) / 2, ez = this.pz - (L.z + R.z) / 2;
    this.lr = Math.atan2(ex * rx + ey * ry + ez * rz, ex * nx + ey * ny + ez * nz);
    this.lrd = 0;
    this.fvx = (L.vx + R.vx) / 2;
    this.fvy = (L.vy + R.vy) / 2;
    this.fvz = (L.vz + R.vz) / 2;
    this.aFeet = 0;
    this.lenRef = clamp(Math.hypot(ex, ey, ez), LEG.tuck, LEG.rest);
    this.gN = G * ny;
    this.twist = 0;
    this.brakeSide = 0;
    for (const f of this.feet) f.om = clamp(f.om, -3, 3);
  }

  /* ------------------------------------------------------------------ output */

  private write(alpha: number): void {
    const S = this.state;
    const T = this.T;
    const L = this.feet[0], R = this.feet[1];
    const Mb = this.params.bodyMass, mf = this.mf, M = this.total;
    const bx = this.ox + (this.px - this.ox) * alpha;
    const by = this.oy + (this.py - this.oy) * alpha;
    const bz = this.oz + (this.pz - this.oz) * alpha;
    let cx = bx * Mb, cy = by * Mb, cz = bz * Mb;
    let vx = this.vx * Mb, vy = this.vy * Mb, vz = this.vz * Mb;
    let hx = 0, hz = 0;
    const sk = this.air ? 0 : this.skate;
    const phase = this.skatePhase;
    const sway = sk > 0 ? sk * weave(phase) : 0;
    for (let i = 0; i < 2; i++) {
      const f = this.feet[i];
      const c = f.contact;
      const k = S.skis[i];
      let x = f.ox + (f.x - f.ox) * alpha, y = f.oy + (f.y - f.oy) * alpha, z = f.oz + (f.z - f.oz) * alpha;
      cx += x * mf;
      cy += y * mf;
      cz += z * mf;
      vx += f.vx * mf;
      vy += f.vy * mf;
      vz += f.vz * mf;
      set(k.pos, x, y, z);
      const ca = this.air ? 1 : Math.cos(c.al);
      const sa = this.air ? 0 : Math.sin(c.al);
      let hdx = f.fx, hdy = f.fy, hdz = f.fz, sdx = f.rx, sdy = f.ry, sdz = f.rz, edge = f.edge, lifted = false;
      if (sk > 0) {
        /* The step moves the skis around the path that the physics follows. */
        const p = skateStep(this.foot, phase, i === 1, S.speed, PUSH_TIME);
        const sgn = i === 0 ? -1 : 1;
        const a = sway + sgn * (p.out - this.params.stance * 0.5) * sk, b = p.fwd * sk, u = p.lift * sk;
        x += f.rx * a + f.fx * b + f.nx * u;
        y += f.ry * a + f.fy * b + f.ny * u;
        z += f.rz * a + f.fz * b + f.nz * u;
        set(k.pos, x, y, z);
        const cy0 = Math.cos(p.yaw * sk), sy0 = Math.sin(p.yaw * sk) * sgn;
        hdx = f.fx * cy0 + f.rx * sy0; hdy = f.fy * cy0 + f.ry * sy0; hdz = f.fz * cy0 + f.rz * sy0;
        sdx = f.rx * cy0 - f.fx * sy0; sdy = f.ry * cy0 - f.fy * sy0; sdz = f.rz * cy0 - f.fz * sy0;
        edge -= sgn * p.roll * sk;
        lifted = u > 0.006;
      }
      let fx = hdx * ca + f.nx * sa, fy = hdy * ca + f.ny * sa, fz = hdz * ca + f.nz * sa;
      const l = 1 / Math.hypot(fx, fy, fz);
      fx *= l;
      fy *= l;
      fz *= l;
      const ce = Math.cos(edge), se = Math.sin(edge);
      let ux = f.nx * ce + sdx * se, uy = f.ny * ce + sdy * se, uz = f.nz * ce + sdz * se;
      const d = ux * fx + uy * fy + uz * fz;
      ux -= d * fx;
      uy -= d * fy;
      uz -= d * fz;
      const m = 1 / Math.hypot(ux, uy, uz);
      ux *= m;
      uy *= m;
      uz *= m;
      set(k.fwd, fx, fy, fz);
      set(k.up, ux, uy, uz);
      const rx = fy * uz - fz * uy, ry = fz * ux - fx * uz, rz = fx * uy - fy * ux;
      set(k.right, rx, ry, rz);
      const N = lifted ? 0 : c.normal;
      k.edge = edge;
      k.load = N;
      k.slip = c.slipMean;
      k.contact = N > 5;
      k.lifted = lifted;
      const p = c.prof;
      k.flex = 0.5 * (c.f1 + c.f2 + c.r1 + c.r2);
      const sg = k.segments;
      const g = f.snow.groomed;
      for (let j = 0, o = 0; j < c.n; j++, o += SEG_STRIDE) {
        const s = p.s[j];
        const w = p.c[j] + (j >= p.mid ? c.f1 * p.p1[j] + c.f2 * p.p2[j] : c.r1 * p.p1[j] + c.r2 * p.p2[j]);
        sg[o] = x + fx * s + ux * w;
        sg[o + 1] = y + fy * s + uy * w;
        sg[o + 2] = z + fz * s + uz * w;
        sg[o + 3] = N > 0 ? Math.max(0, c.depth[j]) : 0;
        sg[o + 4] = N > 0 ? c.load[j] : 0;
        sg[o + 5] = N > 0 ? Math.abs(c.slip[j]) : 0;
        sg[o + 6] = g;
      }
      hx += f.fx;
      hz += f.fz;
      S.flexion[i] = sat((LEG.max - 0.1 - f.legLen) / (LEG.max - 0.1 - LEG.min - 0.05));
    }
    const iM = 1 / M;
    set(S.com, cx * iM + R.rx * sway, cy * iM + R.ry * sway, cz * iM + R.rz * sway);
    set(S.vel, vx * iM, vy * iM, vz * iM);
    S.speed = Math.hypot(S.vel.x, S.vel.y, S.vel.z);
    S.heading = Math.atan2(hx, -hz);
    if (this.air) {
      const s = L;
      S.lean = Math.atan2(this.ux * s.rx + this.uy * s.ry + this.uz * s.rz, this.ux * s.nx + this.uy * s.ny + this.uz * s.nz);
      S.angulation = 0;
      S.foreAft = 0;
      S.counter = 0;
    } else {
      S.lean = T.lean;
      S.angulation = (L.edge + R.edge) / 2 - T.lean;
      S.foreAft = T.y;
      S.counter = -this.twist;
    }
    S.tuck = this.tuck;
    S.wedge = this.wedge;
    S.g = this.loadLp;
    S.curvature = this.curv;
    S.skid = this.skidLp;
    const F = S.forces;
    set(F.gravity, 0, -M * G, 0);
    set(F.snowNormal, T.normal.x, T.normal.y, T.normal.z);
    set(F.snowLateral, T.lateral.x, T.lateral.y, T.lateral.z);
    set(F.friction, T.friction.x, T.friction.y, T.friction.z);
    set(F.drag, T.drag.x, T.drag.y, T.drag.z);
    S.polePlant[0] = this.plant;
    S.polePlant[1] = this.plant;
    S.stroke = this.stroke;
    S.spring = this.jumpWas ? this.crouched : 0;
  }

  /** Internal numbers for tests. */
  get debug(): Readonly<Record<string, number>> {
    const T = this.T;
    return {
      edgeCmd: T.edgeCmd, leanRef: T.leanRef, assistForce: T.assistForce, leg: T.leg, share: T.share, kappaRef: T.kappaRef,
      slipAngle: T.slipAngle, gN: this.gN, twist: this.twist, grip: this.feet[0].contact.grip,
      om: T.om, omRef: T.omRef, fp: T.fp, yRef: T.yRef, aF: T.aF, betaRef: T.betaRef, copTrim: this.copTrim, cpStar: this.cpStar, drift: this.drift, gripCap: this.gripCap, brakeLean: this.brakeLean,
      fric: this.feet[0].fric + this.feet[1].fric, yawSnow: this.feet[0].contact.yawMoment + this.feet[1].contact.yawMoment,
      legLen: this.feet[0].legLen, aFeet: this.aFeet, feather: this.feather, use: this.feet[0].contact.use,
    };
  }
}

export { neutralInput };
