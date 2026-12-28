import {
  POLE_RELEASE,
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
import { BASE_FRICTION, SkiContact, SkiProfile, frontArea, snowPush, staticSink } from './ski';
import { newStep, step as skateStep, weave, type Step } from './skate';
import { Stepper } from './steps';
import { PUSH_TOP, Stroke } from './stroke';
import { leanLimit, register, skidFor, steerAccel, steered } from './technique';

/*
 * Skier: a body mass on two actuated legs, each ending in a boot with a ski (3 translational degrees of freedom
 * per mass, yaw, edge, pitch and bending per ski, attitude and angular momentum of the body in the air).
 * Everything the skier does is an internal force; gravity, snow and air are the only external ones.
 * The one exception is `assist`, a balance torque that sums to zero force and therefore creates no speed.
 *
 * Control frame: n surface normal, f mean ski direction, r = f x n to the right.
 * X, Y, H: position of the body over the middle of the boots along r, f, n.
 */

/** Velocity of the feet, m/s, and the rates at which skis and trunk turn and the body rolls over the feet, rad/s; what a `SkierState` does not say. */
export interface Flow extends V3 {
  turn: number;
  trunk: number;
  roll: number;
}

const FULL_DT = 1 / 600;
const LITE_DT = 1 / 240;
/** Lateral force of a flat ski over its load that the skier relies on without edging. */
const FLAT_GRIP = 0.07;
/** Like a pendulum a skier who leans far comes back faster, 1/s2. Without it one side of quick turns stays deeper than the other. */
const UPWARD = 20;
/** Knees and hips tip the boots against the body: how firmly they follow, 1/s, how fast, rad/s, and how quickly that builds up, rad/s2. */
const TIP = { firm: 25, rate: 1.9, start: 45 } as const;
/** Angular acceleration with which the legs turn the skis, rad/s2. */
const PIVOT = 35;
/** Skis that drift come back into the path under a body that leans over them: rate times its distance from them, m/s. */
const RETURN = 4;
/** Speed with which the weight moves from one foot to the other in a steered turn, m/s. */
const SHIFT = 3;
/** Damping of one foot against the other: along the legs, across and along the skis, N s/m. */
const APART = { up: 800, side: 800, along: 500 } as const;
const FEATHER = 0.03;
/** Angle between the skis and the path of a full skid, rad. */
const ACROSS = 1.43;
/** Speed above which a skier who steers and brakes drifts through the turn instead of stopping, m/s, and the angle of that drift at full steering, rad. */
const DRIFT_FROM = 6;
const DRIFT = 0.48;
/** Share of the platform force of a carved turn that sliding edges are trusted with. */
const DRIFT_HOLD = 0.95;
/** Braking force of skis that skid, share of the load on the snow. */
const SKID = 0.88;
/** Direction from the fall line in which a steered turn ends, rad: across the hill and a little up. */
const UPHILL = 1.83;
/** Fastest turning of the path with skating steps, about 40 degrees with each of them, rad/s. */
const STEP_RATE = 1.45;
/** Angle of each ski to the path in a full plough, rad. */
const TOE = 0.48;
/** Speed below which the skier comes to a stand, m/s. */
const STAND = 0.35;
const ACC_YAW = 0.005;
/** Contact time of the pole in a turn, s, and the torque with which it holds the trunk, N m. */
const TAP_TIME = 0.2;
const TAP_TORQUE = 80;
/** Seconds for which the legs bend after a tap on the jump key, however short it was. */
const TAP = 0.18;
/** Share of the weight that the legs can take away from the snow to stop a rising body or to bend quickly. */
const HOLD_BACK = 0.65;
const LEG = { rest: 1.08, outside: 1.09, tuck: 0.74, crouch: 0.6, max: 1.17, min: 0.42 } as const;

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
  /** Height of the ski above the snow in a step, and how deep it stands, m. */
  lift = 0;
  sink = 0;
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
  /** Standing and stepping on skis; the dynamics rest meanwhile. */
  private readonly steps: Stepper;
  /** Velocity without the sway of single steps, m/s. */
  private paceX = 0;
  private paceY = 0;
  private paceZ = 0;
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
  /** How far a steering skier has to come back up, rad, eased in. */
  private upward = 0;
  private lenRef: number = LEG.rest;
  private gN = G;
  private brakeSide = 0;
  private crouched = 0;
  private jumpLeft = 0;
  private jumpPush = 2;
  private hopLeft = 0;
  private jumpWas = false;
  /** How far the legs bend for a jump while a step is still being finished, m. */
  private dip = 0;
  /** The jump key was down in the last step. */
  private jumpKey = false;
  private readonly stroke = new Stroke();
  private readonly foot: Step = newStep();
  private poseBlend = 0;
  private loadLp = 1;
  private curv = 0;
  private skidLp = 0;
  /** Pole plant at a turn change: rest of the pulse 1..0, its side, and the side of a plant that is still due. */
  private tap = 0;
  private tapSide = 0;
  private tapDue = 0;
  private lastSteerSign = 1;
  private sinceSteer = 99;
  private lastBrake = -1;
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
  /** Slip angle left over from a stop that was broken off, rad. */
  private swung = 0;
  /** 1 while the skis skid under the brake, running out afterwards. */
  private runOut = 0;
  /** Lean of the last half second, rad. */
  private came = 0;
  /** Share of a drift in the last third of a second, 0..1. */
  private skids = 0;
  private yLast = 0;
  private lenLp: number = LEG.rest;
  private shareLp = 0.5;
  private drift = 0;
  /** 1 while the skier pushes along with poles and skating steps. */
  private strides = 0;
  /** Share of the steered technique, 0..1. */
  private rot = 0;
  /** Speed with which the present series of turns began, m/s. */
  private tempo = 0;
  /** Time for which the present steering side has been held, s. */
  private held = 0;
  private heldSide = 0;
  /** How much the keys alternate in the rhythm of short swings, 0..1. */
  private quick = 0;
  /** How much the body hangs further inside than the turn supports, 0..1. */
  private hang = 0;
  /** Length of the last turn, s. */
  private beat = 9;
  /** Deceleration that the skid has to provide, m/s2. */
  private surplus = 0;
  /** Lateral acceleration the snow has shown to hold, m/s2. */
  private gripCap = 30;
  private brakeLean = 0;
  /** Side of the lean, the deepest lean of the last turn to the left and to the right, rad, and the share of full steering that keeps both even. */
  private leanSide = 0;
  private readonly peak = [0, 0];
  private readonly even = [1, 1];
  /** Wanted rotation of the skis against the trunk while braking, rad, and its rate, rad/s. */
  private turnOut = 0;
  private turnRate = 0;
  /** 0 = on a firm base, 1 = deep in loose snow. */
  private deep = 0;
  /** Angle of the boots against the lean of the body, rad, and its rate. */
  private ang = 0;
  private angV = 0;
  /** Speed with which the legs turn the skis, rad/s. */
  private pivot = 0;
  /** Depth of the loose layer that the skier is used to, and how much the last change of it surprises. */
  private layer = 0;
  private bite = 0;
  /** Correction of the side force of a plough, share of the weight. */
  private feel = 0;
  /** Lean that the skier brought into the braking, 0..1. */
  private keep = 1;
  private brakeTurn = 0;
  /** Direction of travel that a stop without steering began with, rad to the right of -z, and how much the skier still minds it. */
  private bound = 0;
  private minds = 0;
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
    this.params = { ...DEFAULT_PARAMS, maxLean: own.maxLean, turnRate: own.turnRate, carveFrom: own.carveFrom, swingTo: own.swingTo, swingLean: own.swingLean, leanStart: own.leanStart, leanStop: own.leanStop, ...opts.params };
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
      polePlant: [0, 0], stroke: -1, spring: 0, gait: { kind: 'none', phase: 0, side: 0, speed: 0 }, carry: 0, ragdoll: new Float32Array(RAGDOLL_POINTS * 3), crashReason: '',
    };
    register(this.state, this.params);
    this.steps = new Stepper(terrain);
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
      f.om = f.edge = f.edgeV = f.ta = f.tb = f.fric = f.lift = 0;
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
    this.goOn(lean, 0);
    this.twist = this.bodyOm = 0;
    this.air = false;
    this.airClock = 0;
    this.steer = this.brake = this.wedge = this.tuck = 0;
    this.lenRef = LEG.rest;
    this.gN = gn;
    this.brakeSide = this.crouched = this.hopLeft = this.jumpLeft = this.poseBlend = 0;
    this.stroke.reset();
    this.strides = 0;
    this.jumpWas = false;
    this.loadLp = 1;
    this.gripCap = 30;
    this.shareLp = 0.5;
    this.lenLp = LEG.rest;
    this.layer = 1;
    this.deep = this.bite = this.cpLp = this.aFeet = this.feather = this.brakeTurn = this.yLast = this.bRef = this.swung = this.runOut = this.came = this.skids = this.minds = this.betaLp = this.fricLp = this.cpStar = this.drift = this.rot = this.course = this.accLack = this.brakeLean = this.copTrim = this.curv = this.skidLp = this.wrongEdge = 0;
    this.lastSteerSign = 1;
    this.sinceSteer = 99;
    this.lastBrake = -1;
    this.tempo = speed;
    this.beat = 9;
    this.hang = this.surplus = this.held = this.heldSide = this.quick = this.tap = this.tapSide = this.tapDue = 0;
    this.steps.end();
    this.placed = speed < STAND;
    this.fx = this.fy = this.fz = 0;
    this.acc = 0;
    this.tick = 0;
    this.state.time = 0;
    this.state.airTime = 0;
    this.state.crashReason = '';
    this.state.mode = speed > 0.1 ? 'ski' : 'idle';
    this.state.carry = 0;
    this.state.ragdoll.fill(0);
    this.rising = false;
    this.write(1);
  }

  applyForce(x: number, y: number, z: number): void {
    this.fx += x;
    this.fy += y;
    this.fz += z;
  }

  /** Takes over somebody on foot who is about to fall: where he stands, as he is drawn and with the skis that he carries. */
  fromFeet(): void {
    const s = this.state, { x, y, z } = s.com, { time, heading, carry } = s, p = this.seen;
    this.reset(x, z, heading);
    s.time = time;
    s.carry = carry;
    if (!p?.live) return;
    const shift = [x - s.com.x, y - s.com.y, z - s.com.z];
    for (let i = 0; i < p.points.length; i++) p.points[i] += shift[i % 3];
    if (p.skis) for (let i = 0; i < 6; i++) p.skis[Math.floor(i / 3) * 12 + (i % 3)] += shift[i % 3];
  }

  /**
   * Takes over a skier who was moved from outside: goes on from the state as it stands, in the same stance and turn.
   * `flow` is the motion of the feet, which the state does not contain.
   */
  resume(flow: Flow): void {
    const S = this.state, [a, b] = S.skis, { time, heading, speed, lean, counter, curvature, tuck, foreAft } = S;
    const from = [a, b].map((k) => ({ ...k.pos, fx: k.fwd.x, fy: k.fwd.y, fz: k.fwd.z, edge: k.edge, load: k.load, flex: k.flex, slip: k.slip }));
    const c = { ...S.com }, v = { ...S.vel }, stroke = S.stroke, press = S.g, skid = S.skid;
    this.reset((from[0].x + from[1].x) / 2, (from[0].z + from[1].z) / 2, heading, speed);
    S.time = time;
    if (speed < STAND) return;
    const { bodyMass } = this.params, { mf, total, T } = this;
    let bx = total * c.x, by = total * c.y, bz = total * c.z, wx = total * v.x, wy = total * v.y, wz = total * v.z;
    for (let i = 0; i < 2; i++) {
      const f = this.feet[i], o = from[i], side = i === 0 ? -0.5 : 0.5, w = flow.turn * side * this.params.stance;
      f.x = f.ox = o.x;
      f.y = f.oy = o.y;
      f.z = f.oz = o.z;
      f.fx = o.fx;
      f.fy = o.fy;
      f.fz = o.fz;
      this.sense(f, i);
      this.terrain.snow(f.x, f.z, f.snow);
      f.rx = f.fy * f.nz - f.fz * f.ny;
      f.ry = f.fz * f.nx - f.fx * f.nz;
      f.rz = f.fx * f.ny - f.fy * f.nx;
      f.vx = flow.x - w * f.fx;
      f.vy = flow.y - w * f.fy;
      f.vz = flow.z - w * f.fz;
      f.om = flow.turn;
      f.edge = f.cmd = o.edge;
      f.edgeV = f.cmdV = flow.roll;
      f.N = o.load;
      const k = f.contact, deep = Math.max(0.002, k.prof.half * Math.abs(Math.sin(o.edge)) - (f.y - f.hs) * f.ny);
      k.normal = o.load;
      k.f1 = k.r1 = o.flex;
      k.slipMean = Math.abs(o.slip);
      k.depth.fill(deep);
      k.groove.fill(deep);
      k.load.fill(o.load / k.n);
      bx -= mf * f.x;
      by -= mf * f.y;
      bz -= mf * f.z;
      wx -= mf * f.vx;
      wy -= mf * f.vy;
      wz -= mf * f.vz;
    }
    const [L, R] = this.feet;
    this.px = this.ox = bx / bodyMass;
    this.py = this.oy = by / bodyMass;
    this.pz = this.oz = bz / bodyMass;
    this.vx = wx / bodyMass;
    this.vy = wy / bodyMass;
    this.vz = wz / bodyMass;
    for (const f of this.feet) f.legLen = Math.hypot(this.px - f.x, this.py - f.y, this.pz - f.z);
    const len = Math.hypot(this.px - (L.x + R.x) / 2, this.py - (L.y + R.y) / 2, this.pz - (L.z + R.z) / 2);
    const side = curvature * speed * speed;
    T.lean = this.lr = lean;
    this.lrd = flow.roll;
    this.goOn(lean, flow.turn);
    T.y = foreAft * (total / bodyMass);
    T.share = this.shareLp = R.N / Math.max(1, L.N + R.N);
    T.leg = press * bodyMass * G;
    T.aF = this.aFeet = side;
    this.loadLp = press;
    this.stand = len * Math.cos(lean);
    this.lenRef = clamp(len, LEG.tuck, LEG.rest);
    this.lenLp = clamp(len, 0.7, 1.1);
    this.twist = -counter;
    this.bodyOm = flow.trunk;
    this.tuck = tuck;
    this.curv = curvature;
    this.skidLp = skid;
    this.fvx = flow.x;
    this.fvy = flow.y;
    this.fvz = flow.z;
    this.steer = clamp(side / steerAccel(speed, G * L.ny, this.params), -1, 1);
    this.heldSide = Math.sign(this.steer);
    /* Skis that slip point into the turn; from there the skier takes them back. */
    this.bRef = Math.atan2(flow.x * L.rx + flow.y * L.ry + flow.z * L.rz, Math.max(1, flow.x * L.fx + flow.y * L.fy + flow.z * L.fz));
    if (stroke >= 0 && stroke < POLE_RELEASE) this.stroke.phase = stroke;
    this.write(1);
    /* What is shown lies up to one step behind; without this one the skier would stand still for that long. */
    this.acc = this.dt;
  }

  /** `hit` describes the contact with an obstacle or a person, if it is known. */
  crash(reason: string, hit: Impact | null = null): void {
    if (this.state.mode === 'crash') return;
    this.steps.end();
    this.write(1);
    this.state.mode = 'crash';
    this.state.crashReason = reason;
    this.rising = false;
    const p = this.feet[0].contact.prof;
    this.reach[0] = p.preset.mass;
    this.reach[1] = p.frontLength;
    this.reach[2] = p.rearLength;
    this.ragdoll.lite = this.lite;
    this.ragdoll.start(this.state, this.terrain, this.moment(), this.reach, this.seen, reason, hit);
    this.state.carry = 0;
    this.ragdoll.write(this.state);
  }
  private readonly reach = [0, 0, 0];
  /** Whether the skier gets up unasked when the slide is over. Otherwise they lie until `standUp`; see `ragdoll.rest`. */
  getsUp = true;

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

  /** Finds a place near a point where the skis fit between trees and walls, on the side where the body lies; set by the game. */
  room: ((x: number, z: number, heading: number, from: { x: number; z: number }) => { x: number; z: number; heading: number } | null) | null = null;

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
    const room = this.room?.(x1, z1, heading, { x, z });
    if (room) this.reset(room.x, room.z, room.heading, 0);
    else this.reset(x1, z1, heading, 0);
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
      if (still && this.getsUp) this.standUp();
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
      if (this.steps.active) this.standStep(h, input);
      else if (this.air) this.airStep(h, input);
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

  /**
   * Side to which braking turns the skis: the steering key, else the turn that is running, else uphill, which is where a
   * traversing skier leans anyway. Straight down the hill the last steering counts for a while, then the sides alternate.
   */
  private pickSide(h: number, brakeIn: number, steerIn: number, dir: number, uphill: number): void {
    const st = Math.abs(this.steer) > 0.25 ? Math.sign(this.steer) * dir : 0;
    this.sinceSteer = st !== 0 ? 0 : this.sinceSteer + h;
    if (brakeIn < 0.03 && this.brake < 0.06) this.brakeSide = 0;
    else if (st !== 0) this.brakeSide = st;
    else if (this.brakeSide === 0) {
      this.brakeSide = Math.abs(steerIn) > 0.03 ? Math.sign(steerIn) * dir : this.sinceSteer < 0.35 ? this.lastSteerSign
        : Math.abs(uphill) > 0.08 ? Math.sign(uphill)
          : this.sinceSteer < 4 ? this.lastSteerSign : -this.lastBrake;
    }
    if (st !== 0) this.lastSteerSign = st;
    if (this.brakeSide !== 0) this.lastBrake = this.brakeSide;
  }

  /** The key, or in front of the camera the body turned sideways or the arms spread. */
  private brakeAsked(input: ControlInput): number {
    const key = sat(input.brake), pose = input.pose;
    return pose ? Math.max(key, Math.max(Math.abs(pose.stop), pose.brake) * this.poseBlend) : key;
  }

  /* ------------------------------------------------------------------ standing and stepping */

  /** Set at rest by `reset` until the first stand. */
  private placed = false;

  /** The skier has come to rest on skis that hold: from here on the feet stand and step instead of gliding. */
  private comeToRest(input: ControlInput, x: number, z: number): boolean {
    if (input.push || input.jump || this.jumpLeft > 0 || this.hopLeft > 0 || this.stroke.phase >= 0 || Math.abs(this.T.y) > 0.3) return false;
    const L = this.feet[0], R = this.feet[1];
    /* A body on its way up from a jump or down from it is not at rest. */
    if (Math.abs(this.vx * L.nx + this.vy * L.ny + this.vz * L.nz) > 0.4) return false;
    const hl = Math.atan2(L.fx, -L.fz), hr = Math.atan2(R.fx, -R.fz);
    const h = hl + Math.atan2(Math.sin(hr - hl), Math.cos(hr - hl)) / 2;
    this.steps.stuck = this.snowHold();
    if (!this.steps.holds(x, z, h, this.wedge, 0.85)) return false;
    this.steps.begin({ x: L.x, z: L.z, h: hl, lift: 0, edge: L.edge }, { x: R.x, z: R.z, h: hr, lift: 0, edge: R.edge }, (L.vx + R.vx) / 2, (L.vz + R.vz) / 2, input, this.placed);
    this.placed = false;
    this.paceX = this.vx;
    this.paceY = this.vy;
    this.paceZ = this.vz;
    for (const f of this.feet) {
      f.sink = f.hs - f.y;
      f.contact.clear();
      /* The skis stay on the snow: the state is read before the first step of the stand. */
      f.contact.normal = f.N = (this.total * G * f.ny) / 2;
      f.om = f.cmdV = f.fric = 0;
    }
    this.stroke.reset();
    this.strides = 0;
    this.skidLp = this.curv = 0;
    return true;
  }

  /** Pull that the loose snow around the skis and boots holds before a skier at rest starts to glide, m/s2. */
  private snowHold(): number {
    let sum = 0;
    for (const f of this.feet) {
      const sink = staticSink(f.contact.prof, this.total * G * f.ny, f.snow);
      sum += (frontArea(sink, f.snow) * snowPush(f.snow, 0)) / this.total + 0.18 * (1 - f.snow.groomed) * sat(f.snow.loose / 0.1);
    }
    return sum;
  }

  private standStep(h: number, input: ControlInput): void {
    const T = this.T, M = this.total, L = this.feet[0], R = this.feet[1], st = this.steps;
    const lp = (a: number, b: number, tau: number) => a + (b - a) * Math.min(1, h / tau);
    const pose = input.pose;
    this.poseBlend = lp(this.poseBlend, pose ? sat((pose.confidence - 0.35) / 0.25) : 0, 0.25);
    let steer = clamp(input.steer, -1, 1);
    let wedgeIn = sat(input.wedge);
    if (pose && this.poseBlend > 0.5) {
      if (pose.turn !== 0) steer = pose.turn;
      wedgeIn = Math.max(wedgeIn, sat(pose.wedge));
    }
    this.steer = lp(this.steer, 0, 0.05);
    this.brake = lp(this.brake, this.brakeAsked(input), 0.08);
    this.brakeTurn = lp(this.brakeTurn, 0, 0.1);
    this.wedge = lp(this.wedge, st.slide > 0 ? 0 : wedgeIn, 0.14);
    this.tuck = lp(this.tuck, 0, 0.2);
    this.jumpWas = false;
    if ((input.jump && !this.jumpKey) || (pose?.hop && this.poseBlend > 0.5 && this.hopLeft <= 0)) this.hopLeft = TAP;
    this.jumpKey = input.jump;
    /* While a foot is still in the air the legs bend already; the push follows as soon as both feet are down. */
    const jump = input.jump || this.hopLeft > 0;
    if (this.hopLeft > 0) this.hopLeft = Math.max(0.06, this.hopLeft - h);
    this.dip = lp(this.dip, jump ? LEG.rest - LEG.tuck : 0, 0.14);
    /* Somebody or something pushes: the stance gives way. */
    if (this.fx !== 0 || this.fz !== 0) st.shift(clamp(this.fx * 0.0012, -0.8, 0.8) * h, clamp(this.fz * 0.0012, -0.8, 0.8) * h);
    if (this.tick % 32 === 0) st.stuck = this.snowHold();
    const stays = st.step(h, input, steer, this.wedge, Math.max(L.snow.loose, R.snow.loose), jump);

    let sx = 0, sy = 0, sz = 0, top = 1e9;
    for (let i = 0; i < 2; i++) {
      const f = this.feet[i], p = st.feet[i];
      const w = i === 0 ? 1 - st.share : st.share;
      f.x = p.x;
      f.z = p.z;
      const sn = Math.sin(p.h), cs = -Math.cos(p.h);
      f.fx = sn;
      f.fz = cs;
      this.sense(f, i);
      const y = -(sn * f.nx + cs * f.nz) / f.ny, l = 1 / Math.sqrt(1 + y * y);
      f.fx = sn * l;
      f.fy = y * l;
      f.fz = cs * l;
      f.rx = f.fy * f.nz - f.fz * f.ny;
      f.ry = f.fz * f.nx - f.fx * f.nz;
      f.rz = f.fx * f.ny - f.fy * f.nx;
      f.lift = p.lift;
      f.sink = lp(f.sink, staticSink(f.contact.prof, M * G * f.ny, f.snow), 0.15);
      /* The boots go on turning with the speed they arrive with. */
      f.edgeV += 22 * (22 * (p.edge - f.edge) - 2 * f.edgeV) * h;
      f.cmd = f.edge += f.edgeV * h;
      const y0 = f.y;
      f.y = f.hs + p.lift - f.sink * (1 - sat(p.lift / 0.05));
      f.vx = (f.x - f.ox) / h;
      f.vy = (f.y - y0) / h;
      f.vz = (f.z - f.oz) / h;
      f.ox = f.x;
      f.oy = f.y;
      f.oz = f.z;
      f.N = p.lift > 0.004 ? 0 : w * M * G * f.ny;
      f.touch = sat(f.N / (0.1 * M * G));
      const c = f.contact;
      c.normal = f.N;
      c.al = lp(c.al, 0, 0.05);
      c.f1 = c.f2 = c.r1 = c.r2 = 0;
      c.slipMean = st.slide;
      for (let j = 0; j < c.n; j++) {
        c.load[j] = f.N / c.n;
        c.depth[j] = f.sink;
        c.slip[j] = st.slide;
      }
      sx += f.x * w;
      sy += (f.hs - f.sink) * w;
      sz += f.z * w;
    }
    /* The body stands plumb over the foot that holds, no higher than both legs reach. */
    let ty = sy + LEG.rest - 0.02 - 0.05 * Math.max(L.lift, R.lift) / 0.1 - this.dip;
    for (const f of this.feet) {
      const dx = sx - f.x, dz = sz - f.z;
      top = Math.min(top, f.y + Math.sqrt(Math.max(0.2, 1.14 * 1.14 - dx * dx - dz * dz)));
    }
    ty = Math.min(ty, top);
    const w = 9, a = w * w, b = 2 * w;
    this.ox = this.px;
    this.oy = this.py;
    this.oz = this.pz;
    this.vx += clamp(a * (sx - this.px) - b * (this.vx - st.slip.x), -9, 9) * h;
    this.vy += clamp(a * (ty - this.py) - b * (this.vy - st.slip.y), -9, 9) * h;
    this.vz += clamp(a * (sz - this.pz) - b * (this.vz - st.slip.z), -9, 9) * h;
    this.px += this.vx * h;
    this.py += this.vy * h;
    this.pz += this.vz * h;

    const k = 1 / Math.hypot(L.fx + R.fx, L.fy + R.fy, L.fz + R.fz);
    const fx = (L.fx + R.fx) * k, fy = (L.fy + R.fy) * k, fz = (L.fz + R.fz) * k;
    let nx = L.nx + R.nx, ny = L.ny + R.ny, nz = L.nz + R.nz;
    const kn = 1 / Math.hypot(nx, ny, nz);
    nx *= kn;
    ny *= kn;
    nz *= kn;
    const rx = fy * nz - fz * ny, ry = fz * nx - fx * nz, rz = fx * ny - fy * nx;
    const ex = this.px - (L.x + R.x) / 2, ey = this.py - (L.y + R.y) / 2, ez = this.pz - (L.z + R.z) / 2;
    const X = ex * rx + ey * ry + ez * rz, H = ex * nx + ey * ny + ez * nz;
    T.lean = Math.atan2(X, H);
    T.y = ex * fx + ey * fy + ez * fz;
    T.share = st.share;
    T.leg = M * G;
    T.edgeCmd = (L.edge + R.edge) / 2;
    T.fwdX = fx;
    T.fwdY = fy;
    T.fwdZ = fz;
    const el = 1 / Math.hypot(ex, ey, ez);
    this.ux = ex * el;
    this.uy = ey * el;
    this.uz = ez * el;
    for (const f of this.feet) f.legLen = Math.hypot(this.px - f.x, this.py - f.y, this.pz - f.z);
    const N = M * G * ny;
    set(T.drag, 0, 0, 0);
    set(T.friction, 0, 0, 0);
    set(T.normal, nx * N, ny * N, nz * N);
    set(T.lateral, -nx * N, M * G - ny * N, -nz * N);
    this.loadLp = lp(this.loadLp, 1, 0.05);
    this.paceX = lp(this.paceX, this.vx, 0.3);
    this.paceY = lp(this.paceY, this.vy, 0.3);
    this.paceZ = lp(this.paceZ, this.vz, 0.3);
    this.skidLp = lp(this.skidLp, sat(st.slide / 0.4), 0.1);
    /* While the skis slip sideways the chest looks down the hill. */
    this.twist = lp(this.twist, Math.sign(ry) * 0.45 * sat(st.slide / 0.6), 0.25);
    this.bodyOm = 0;
    this.airClock = 0;
    this.state.airTime = 0;
    this.state.mode = st.gait.kind === 'none' && st.slide < 0.05 ? 'idle' : 'ski';

    if (stays) return;
    /* Off again: the dynamics take over the body and the feet as they are. */
    st.end();
    this.dip = 0;
    this.lr = T.lean;
    this.lrd = 0;
    this.goOn(T.lean, 0);
    this.gN = G * ny;
    this.stand = H;
    this.lenRef = clamp(Math.hypot(ex, ey, ez), LEG.tuck, LEG.rest);
    this.lenLp = this.lenRef;
    this.fvx = (L.vx + R.vx) / 2;
    this.fvy = (L.vy + R.vy) / 2;
    this.fvz = (L.vz + R.vz) / 2;
    this.shareLp = 0.5;
    this.gripCap = 30;
    this.aFeet = this.cpLp = this.course = this.copTrim = this.cpStar = this.fricLp = this.brakeLean = this.betaLp = this.bRef = this.swung = this.runOut = this.came = this.skids = this.minds = this.drift = this.feather = this.accLack = this.yLast = this.wrongEdge = 0;
    for (const f of this.feet) {
      f.lift = 0;
      f.contact.clear();
    }
  }

  /** The legs go on from the boots and skis as they are. */
  private goOn(lean: number, turning: number): void {
    this.ang = (this.feet[0].edge + this.feet[1].edge) / 2 - lean;
    this.angV = 0;
    this.pivot = turning;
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
    const dir = vf < -1.5 && Math.abs(vl) < -vf && this.brake < 0.1 ? -1 : 1;
    /* Slope under the skis: pull along it, and the direction of the skis from the fall line, positive to the right. */
    const sinA = Math.sqrt(Math.max(0, 1 - ny * ny));
    const tilted = sat((sinA - 0.03) / 0.04);
    const psi = tilted > 0 ? Math.atan2(ry, -fy) : 0;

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
      /* The lean itself sets the path further down; as a key it gives the rhythm of the turns and the side of a stop. */
      const key = pose.stop !== 0 ? 0.3 * Math.sign(pose.stop) : Math.sign(pose.lean) * sat((Math.abs(pose.lean) - 0.05) / 0.25);
      steerIn += (key - steerIn) * pb;
    }
    /* Nobody pushes from a tuck: the poles come first, the tuck follows once the skis run. */
    if (input.push && (this.stroke.phase >= 0 || speed < PUSH_TOP - 1.5)) tuckIn = 0;
    let brakeIn = this.brakeAsked(input);
    /* A stop against the running turn: the body comes over the skis first, then they go across. */
    if (pose && pose.stop !== 0 && this.brake < 0.1 && lean * Math.sign(pose.stop) * dir < -0.15) brakeIn = sat(input.brake);
    this.steer = lp(this.steer, steerIn, 0.05);
    this.brake = lp(this.brake, brakeIn, 0.08);
    this.wedge = lp(this.wedge, wedgeIn, 0.14);
    this.tuck = lp(this.tuck, tuckIn, 0.2);
    const wedge = this.wedge;
    /*
     * Braking inside a turn is a drift: the skis point further into the turn than the path runs. Without a turn, for a
     * stop, and at a slow pace also when the brake is pulled far, they go across the path at once.
     */
    const hard = sat((this.brake - 0.45) / 0.3), halt = pose && pose.stop !== 0 ? pb : 0;
    const inTurn = sat(Math.abs(this.steer) * 3 - 0.5) * (1 - hard) + sat(Math.abs(this.steer) * 6 - 0.5) * sat((speed - DRIFT_FROM - this.brake * (1 - this.brakeTurn)) / 2) * (1 - halt) * hard;
    this.brakeTurn = lp(this.brakeTurn, inTurn, inTurn > this.brakeTurn ? 0.05 : 0.35 - 0.25 * sat((brakeIn - 0.7) / 0.2));
    const brake = this.brake * (1 - this.brakeTurn);
    const across = Math.min(1, brake * 1.6);
    /* A brake that is let go ends the drift at once. */
    const drifting = Math.min(this.brake, brakeIn) * this.brakeTurn;
    this.pickSide(h, brakeIn, steerIn, dir, lean + ry);

    /* How far the skis run inside the loose layer instead of on a firm base. */
    this.deep = lp(this.deep, (1 - (L.snow.groomed + R.snow.groomed) / 2) * sat((Math.min(L.snow.loose, R.snow.loose) - 0.05) / 0.1) * sat(((L.hs - L.y + R.hs - R.y) / 2 - 0.004) / 0.025), 0.1);
    const deep = this.deep;
    /* Snow that suddenly gets deeper takes the skier by surprise: the body tips forward before the ankles answer. */
    const layer = (L.snow.loose + R.snow.loose) / 2;
    this.bite = Math.max(this.bite - h / 0.35, sat((layer - this.layer) / 0.12) * sat(speed / 6));
    this.layer = lp(this.layer, layer, 0.15);

    /* ---------------------------------------------------------------- desired path */
    const bend = L.ta + R.ta;
    const gravN = G * ny;
    const gNow = clamp(gravN + vf * vf * bend, 0.15 * G, 5 * G);
    this.gN = lp(this.gN, gNow, 0.03);
    const gN = this.gN;
    const gr = -G * ry;
    /* Keys that alternate quickly mean short swings: the skier stays with the steered technique at higher speeds too. */
    if (Math.abs(this.steer) > 0.3 && this.steer * this.heldSide <= 0) {
      this.quick = this.held < 1.25 && this.heldSide !== 0 ? Math.min(1, this.quick + 0.5) : 0;
      if (this.heldSide !== 0) this.tapDue = Math.sign(this.steer);
      this.beat = this.held;
      this.held = 0;
      this.heldSide = Math.sign(this.steer);
    } else this.held += h;
    if (this.held > 1.25) this.quick = lp(this.quick, 0, 0.2);
    const quick = this.quick;
    const help = sat((assist - 0.15) / 0.5);
    /* A platform of loose snow gives way, so turns are rounder and the body leans less. */
    const leanMax = leanLimit(speed, P, quick, help) * (1 - 0.3 * deep);
    const v2 = Math.max(0.4, speed * speed);
    /* What a steep slope asks for in braking is set against a stronger platform. */
    const firmer = 1 + 0.6 * help * sat((speed - 5.5) / 3) * this.rot * sat((this.surplus - 5.5) / 4);
    this.strides = lp(this.strides, this.stroke.phase >= 0 ? 1 - sat((speed - 4.5) / 1.5) : 0, 0.1);
    let aTurn = steerAccel(speed, gN, P, quick, help) * firmer;
    aTurn += (Math.min(aTurn, STEP_RATE * Math.max(speed, 0.7)) - aTurn) * this.strides;
    /* In a plough the path is bent by the load on the outside ski only, at the pace of a beginner. */
    const plough = sat(wedge * 1.6);
    aTurn += (Math.min(((speed + 0.4) * speed) / 5, 0.3 * gN) - aTurn) * plough;
    aTurn *= (1 - 0.5 * brake) * (1 - 0.5 * deep);
    /*
     * Turns in a rhythm stay even. A deeper lean takes longer to come back from, which leaves less time for the next turn:
     * left alone, big and small turns would alternate for ever. So the side with the deeper lean gets a little less.
     */
    const now = lean > 0 ? 1 : 0;
    if (Math.sign(lean) !== this.leanSide && Math.abs(lean) > 0.04) {
      const was = this.peak[1 - now], other = this.peak[now];
      if (quick < 0.4) this.even[0] = this.even[1] = 1;
      else if (this.leanSide !== 0 && was > 0.2 && other > 0.2) {
        const e = this.even[1 - now] * (1 + 0.8 * ((was + other) / (2 * was) - 1));
        this.even[1 - now] = clamp(e + 0.05 * (1 - e), 0.55, 1);
      }
      this.leanSide = Math.sign(lean);
      this.peak[now] = 0;
    }
    this.peak[now] = Math.max(this.peak[now], Math.abs(lean));
    aTurn *= 1 + (this.even[this.steer > 0 ? 1 : 0] - 1) * quick;
    let aWant = this.steer * aTurn * dir;
    /* Direction of travel from the fall line, positive to the right. */
    const over = tilted > 0 ? psi + Math.atan2(vl, Math.max(0.25, vf)) : 0;
    /* Short swings lean the same to both sides, so the slope tightens those that lead back into the fall line. */
    aWant -= 0.5 * G * sinA * Math.sin(over) * quick * tilted * Math.abs(this.steer);
    /* Turned sideways for a stop, the player still carries the lean of the turn before: it must not pull against the skis. */
    if (pose && pb > 0 && pose.stop === 0) {
      /* The same lean of the player asks for the same share of what is possible at this speed. */
      const a = gN * Math.tan(clamp(pose.lean * 1.5 * Math.min(1, leanMax / 0.72), -leanMax, leanMax)) * dir;
      aWant += (a - aWant) * pb;
    }
    /*
     * Who brakes without steering wants to go on in the same direction: the skis that swing back under a leaning body carry
     * it off, and the skier steers against that until the old course is reached.
     */
    if (Math.abs(this.steer) > 0.05 || speed < 2) this.minds = 0;
    else if (brakeIn > 0.05 && this.brake > 0.05) {
      if (this.minds === 0) this.bound = Math.atan2(this.vx, -this.vz);
      this.minds = 1;
    } else this.minds = Math.max(0, this.minds - h / 1.2);
    if (this.minds > 0 && brakeIn < 0.05) {
      const off = Math.atan2(this.vx, -this.vz) - this.bound, slip = Math.atan2(vl, vf);
      const strays = Math.atan2(Math.sin(off), Math.cos(off)) + (X * Math.cos(slip) - Y * Math.sin(slip)) / speed;
      aWant -= clamp(2.5 * speed * strays, -0.35 * gN, 0.35 * gN) * Math.min(1, 2 * this.minds) * (1 - pb) * help;
    }
    /* The slope already uses part of the platform force. */
    const specMax = Math.max(0.55 * Math.abs(aWant), 1.05 * gN * Math.tan(leanMax) * firmer + (aWant > 0 ? gr : -gr));
    aWant = clamp(aWant, -specMax, specMax);
    /* A skier who feels the edges let go asks for less; without help this is left to the player. */
    if (Math.abs(aWant) > this.gripCap) aWant = Math.sign(aWant) * this.gripCap;
    /*
     * Nobody turns uphill until the skis run backwards: at walking pace the turn ends across the slope. On a gentle hill
     * friction holds the skis, and who pushes along steps round into any direction.
     */
    const back = sat((sinA - 0.045) / 0.045) * (1 - this.strides);
    const climb = back * (fy * dir * Math.sign(aWant * ry) < 0 ? sat((fy * dir) / 0.05 + 0.4) * sat(1.6 - speed / 4) * sat(assist * 2) : 0);
    aWant *= 1 - climb;
    /* A turn that has closed across the hill is done; the skis are not turned on uphill until they run backwards. */
    const closed = back * sat((9.5 - speed) / 3) * sat((over * Math.sign(this.steer) * dir - UPHILL + 0.33) / 0.25);
    aWant *= 1 - closed;
    const ask = Math.abs(aWant) / Math.max(0.5, aTurn);
    /*
     * Drifted turn. The snow pushes at right angles to the skis: at a slip angle b the share cos b bends the path and sin b
     * brakes. So the force across the path that turn and slope need and the braking that is asked for give both the angle
     * and the platform force; where the platform cannot carry both, the turn comes first.
     */
    const fullDrift = sat((this.brake - 0.65) / 0.25) * this.brakeTurn;
    let skidTo = 0.95 * drifting, aDrift = aWant;
    if (fullDrift > 0) {
      const slipNow = T.slipAngle, sideways = aWant - (gr * Math.cos(slipNow) + G * fy * dir * Math.sin(slipNow));
      const slipTo = Math.max(DRIFT, Math.atan2(SKID * gN, Math.abs(sideways)));
      skidTo += (slipTo * this.brakeTurn - skidTo) * fullDrift;
      const holds = DRIFT_HOLD * 1.05 * gN * Math.tan(leanMax) * firmer;
      aDrift += (Math.sign(aWant || 1) * Math.min(holds, Math.abs(sideways) / Math.cos(slipTo)) + gr - aWant) * fullDrift;
    }
    const kappa = (aWant * dir) / v2;
    T.kappaRef = kappa;
    /* Share of the steered technique in this turn, by speed and by how much steering is asked for. */
    /* Skating steps set the skis down in the new direction instead of skidding them round, which keeps the speed. */
    const rot = steered(speed, P, quick) * sat(ask / 0.5 - 0.2) * (1 - this.strides) * (1 - plough) * (1 - across) * (dir > 0 ? 1 : 0);
    this.rot = lp(this.rot, rot, rot > this.rot ? 0.04 : 0.12);
    /* Direction of travel from the fall line, positive to the side of the turn: 0 straight down, pi/2 across the slope. */
    const chi = over * Math.sign(aWant || 1);
    /*
     * What gravity adds along the path has to go into the skid; past the fall line the turn is closed and takes out more.
     * A skier who steers hard also keeps the pace with which the turns began, unless a tuck asks for more.
     */
    const firm = sat((ask - 0.55) / 0.35);
    const closing = sat((this.held - 1) / 0.4);
    if (firm === 0) this.tempo = lp(this.tempo, speed, 0.6);
    else this.tempo += speed > this.tempo ? 0.04 * h : ((speed - this.tempo) * h) / (closing > 0 ? 0.4 : 15);
    const surplus = (-G * mvy) / Math.max(1, speed) * (1.3 + 6.5 * quick * clamp(1 - this.beat, 0, 0.45)) - 0.4
      + (3 * closing * tilted * sat((chi - 0.75) / 0.6) + firm * clamp(5 * (speed - this.tempo), -4, 6)) * (1 - this.tuck);
    this.surplus = lp(this.surplus, surplus, 0.05);
    /* The skis end up across the hill or a little above, never further. */
    const steerSkid = Math.min(skidFor(surplus, aWant), 0.9, tilted > 0.5 ? Math.max(0, UPHILL - chi) : 1) * this.rot * (1 - 0.6 * deep);
    /* Tighter than the sidecut can carve at the edge angle within reach: the skis have to drift. */
    const Rsc = L.contact.prof.preset.radius;
    const kCarve = 1 / (Rsc * Math.cos(Math.min(1.12, Math.max(Math.atan(Math.abs(aWant) / gN), Math.abs(lean)) + 0.8 * P.maxAngulation * (1 - this.rot))));
    const kNeed = Math.max(Math.abs(kappa), Math.min(1.6 * Math.abs(kappa), (0.85 * Math.max(0, T.aF * Math.sign(kappa))) / v2));
    this.drift = lp(this.drift, sat((kNeed / kCarve - 0.85) / 0.4), 0.1);
    const drift = this.drift;

    const slow0 = sat(speed / 1.5);
    /* Slip angle: direction of travel seen from the ski, positive to the right. */
    let beta = Math.atan2(dir * vl, brake > 0.05 ? dir * vf + 0.25 * (1 - slow0) : Math.max(0.25, dir * vf));
    T.slipAngle = beta;
    /*
     * Braking sets the skis across the path. The path bends towards the fall line meanwhile, and a stop has to end across
     * the slope: so the target is a direction on the slope, limited uphill, and the slower the skier, the closer it is to
     * the contour line. `veer` is what the skis still have to turn, always through the fall line.
     */
    const bs = this.brakeSide;
    let veer = 0;
    if (brake > 0.02 && bs !== 0) {
      const flat = (beta + bs * ACROSS * across) * slow0;
      const path = (psi + beta) * bs;
      /* A turn that ends in a stop has come round already: its skis are back across the hill before they stand. */
      const round = 1.8 * Math.abs(this.steer), far = 1.62 + 0.8 * sat((speed - 0.7 - round) / (2 + round));
      const aim = Math.min(path + ACROSS * across, Math.max(far, path + (0.35 + 0.3 * Math.abs(this.steer) * (1 - sat((sinA - 0.1) / 0.2))) * across));
      /* Skis that still run along the slope are turned uphill until they stop. */
      const rest = Math.PI / 2 + 0.6 * sat((vf - 0.3) / 1.2);
      const onSlope = (aim + (rest - aim) * across * (1 - sat((speed - 0.6) / 1.2))) * bs - psi;
      veer = flat + (onSlope - flat) * tilted;
    }

    const slow = sat(speed / 1.5);
    /* Skid braking uses the platform force that is left after holding the slope. */
    const aBrake = brake * slow * Math.min(0.78 * gN, Math.max(0.12 * gN, 1.06 * gN - Math.abs(gr)), Math.max(0, Math.abs(vl) - 0.2) / 0.42);
    /* First pivot on flat skis, then lean and set the edges: leaning while the skis still turn throws the body forward. */
    let turned = sat((-beta * bs) / (ACROSS * across + 0.01) / 0.4 - 0.75) * (1 - sat((Math.abs(veer) - 0.55) / 0.5));
    /* Loose snow pushes back as soon as the skis leave the path, so there the body leans while they turn. */
    if (deep > 0) turned += (sat((-beta * bs) / 1.1) - turned) * deep;
    /* While they turn they slip down flat with the body, so nothing has to be leaned against. */
    /* A skier who already leans to that side when the braking begins keeps that lean and lets the tails break away. */
    this.keep = brake < 0.02 ? 1 : Math.min(this.keep, sat(lean * bs * 2.2 - 0.2));
    const kept = across * this.keep * (1 - turned);
    const loose = across * (1 - turned - kept) * sat(Math.abs(veer) / 0.3 - 0.5) * slow;
    /* Out of a stop into a turn: the skis swing round while the body stands light above them, then the edges are set. */
    const astray = beta * Math.sign(aWant * dir);
    const light = 1 - this.runOut * (astray > 0 ? sat((astray - 0.03) / 0.2) : 0.9 * sat(Math.abs(this.swung) / 0.6)) * (1 - brake);
    this.runOut = Math.max(this.runOut - h / 0.6, across, fullDrift);
    /* Without steering both skis of a plough carry the same, so the slope draws the path into the fall line. */
    const aLat = (aDrift * light + gr * (1 - light)) * (1 - brake) + bs * aBrake * (turned + 0.75 * kept) + gr * Math.max(loose, 0.4 * plough * (1 - Math.abs(this.steer)));
    /* The legs turn under a trunk that keeps facing down the hill. */
    const quiet = Math.max(across, 1.3 * this.rot, fullDrift);
    const twistRef = clamp(-beta, -1.3, 1.3) * 0.55 * quiet * slow;
    this.turnRate = lp(this.turnRate, clamp((twistRef - this.turnOut) / h, -4, 4) * across, 0.04);
    this.turnOut = twistRef;

    /* ---------------------------------------------------------------- balance: reference for the lateral offset X */
    const w0 = P.stance + 0.6 * wedge + 0.1 * Math.abs(Math.sin(lean));
    const sideW = Math.max(0.16, (R.x - L.x) * rx + (R.y - L.y) * ry + (R.z - L.z) * rz);
    const cpMax = sideW * 0.46;
    const spec = aLat - gr;
    /* In loose snow both skis carry nearly the same, so that they stay on one level. */
    let cp0 = -Math.sign(spec) * sideW * 0.27 * sat(Math.abs(spec) / 5) * (1 - 0.6 * deep);
    /*
     * Plough: the skier sets the edges by the speed. Half a wedge glides at about 3 m/s, a full one stops. Both skis
     * push towards the middle, so the path is steered by the share of the load on each of them.
     */
    const gliding = 6 * (1 - wedge);
    let wEdge = wedge * (0.3 + 0.16 * wedge) + 0.16 * (speed - gliding);
    /* Who steers in a plough wants to go on: about 9 km/h on a nursery slope, 17 km/h on 20 degrees. */
    wEdge += (Math.min(wEdge, 0.14 + 0.2 * (speed - 2.8)) - wEdge) * Math.abs(this.steer);
    wEdge = clamp(wEdge, 0.05, 0.3 + 0.46 * wedge);
    /* The knees tip the skis no further than the legs are spread. */
    wEdge = Math.min(wEdge, Math.max(0.05, 1.35 * sideW - 0.27));
    const wEdgeN = wEdge * sat(wedge * 4);
    cp0 += (clamp((-spec / (gN * Math.max(0.12, Math.tan(wEdgeN + BASE_FRICTION)))) * 0.5, -0.4, 0.4) * sideW - cp0) * sat(wedge * 1.5);
    /* Course keeping: a slow correction of the lean until the path has the wanted curvature. */
    const miss = clamp(aWant - this.curv * v2 * dir, -3, 3);
    this.course = clamp((this.course + miss * 0.09 * h) * (1 - h * 0.25), -0.07, 0.07);
    this.lenLp = lp(this.lenLp, clamp(len, 0.7, 1.1), 0.3);
    const half = L.contact.prof.half;
    const tl0 = Math.atan(spec / gN);
    /* Parallel skis stand on the edges of one side, a plough on both inside edges. */
    const eoT = half * (clamp(spec / 1.5, -1, 1) * (1 - plough) - (2 * plough * cp0) / sideW);
    const leanT = tl0 + ((cp0 + eoT) * Math.cos(tl0)) / this.lenLp + this.course * slow;
    /* Reference: a lean that starts and stops with angular accelerations the edges can really produce. */
    const er = leanT - this.lr;
    const quickly = 1 + Math.max(1.1 * loose, this.rot * (1 + 2 * help));
    /* A body that comes over from the other side meets skis that carry little yet: they can neither throw nor catch it as fast as from a straight run. */
    this.came = lp(this.came, this.lr, 0.3);
    const crossing = Math.max(across, sat((-this.came * Math.sign(leanT)) / 0.35 - 0.1) * sat(Math.abs(leanT) / 0.35));
    const racing = P.leanStop / DEFAULT_PARAMS.leanStop - 1;
    const leanStop = (P.leanStop + (DEFAULT_PARAMS.leanStop - P.leanStop) * crossing) * quickly;
    /* The slower the ride, the faster the skis have to swing round under the same lean: there the body arrives more gently. */
    const v0 = leanStop / (5.5 - 2 * racing * sat((18 - speed) / 3) * (1 - crossing));
    /* The body rolls over the feet on an arc: any faster, and the skis would leave the snow under it. */
    const cr = Math.max(0.35, Math.cos(this.lr)), rest = (0.7 * gN) / cr;
    const carried = 0.45 * Math.min(gN / cr, gN * cr + Math.max(0, aFeet * Math.sin(this.lr)));
    const roll = Math.sqrt((rest + (carried - rest) * racing * crossing) / len) * (1 + this.rot);
    const vr = clamp(Math.sign(er) * (Math.sqrt(2 * leanStop * Math.abs(er) + v0 * v0) - v0), -roll, roll);
    this.upward = lp(this.upward, this.rot * Math.max(0, -this.lr * Math.sign(vr - this.lrd)) * sat((Math.abs(vr - this.lrd) * 14) / P.leanStart), 0.1);
    const leanStart = P.leanStart + (DEFAULT_PARAMS.leanStart - P.leanStart) * crossing + UPWARD * this.upward;
    const lrdd = clamp((vr - this.lrd) * 14, -leanStart, leanStart);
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
    const kp = 50 - 20 * plough;
    const kd = 12 - 2 * plough;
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
    const all = need;
    if (into) {
      cp = clamp(cp0 - need / pend, -cpMax, cpMax);
      need -= (cp0 - cp) * pend;
      fb = clamp(need * Mb, -fbMax, fbMax);
      need -= fb / Mb;
    } else {
      const fs0 = 0.4;
      fb = clamp(need * Mb * fs0, -fbMax, fbMax);
      need -= fb / Mb;
      const xm = (4 * (1 - 0.6 * this.rot)) / cl;
      const extra = clamp(need, -xm, xm);
      const rest = need - extra;
      const fb1 = clamp(fb + rest * Mb, -fbMax, fbMax);
      const mid = cpMax;
      cp = clamp(cp0 - (rest - (fb1 - fb) / Mb) / pend, inside > 0 ? -cpMax : -mid, inside > 0 ? mid : cpMax);
      fb = fb1;
      need = extra;
    }
    if (plough > 0) {
      /* In a plough the load on the two skis steers; the balance comes from the feet, which the edges move under the body. */
      const fp1 = clamp(all * Mb * 0.4, -fbMax, fbMax);
      cp += (cp0 - cp) * plough;
      fb += (fp1 - fb) * plough;
      need += (all - fp1 / Mb - need) * plough;
    }
    /* Shifting the weight from one leg to the other takes a moment. */
    const shift = (SHIFT + 20 * (1 - this.rot)) * h;
    this.cpLp += clamp(lp(this.cpLp, cp, 0.012) - this.cpLp, -shift, shift);
    cp = this.cpLp;
    const aF0 = aEq - need;
    /* The feet answer late, so the command leads by a part of what is still missing. */
    const aF = clamp(aF0, -2.8 * G, 2.8 * G);
    T.assistForce = fb;
    T.aF = aF * dir;
    T.leanRef = this.lr;

    /* ---------------------------------------------------------------- edge command */
    /* Skis still held by the edges of the last turn cannot be turned; trying would only spin the trunk. They are released first. */
    const wait = this.rot * sat((-(L.edge + R.edge) * 0.5 * Math.sign(aWant * dir) - 0.12) / 0.15);
    /* The edge follows its command about 0.1 s late, so the command looks that far ahead. */
    const latForce = Mb * gN * (Math.tan(clamp(lean + 0.09 * leanV, -1.25, 1.25)) - (eo0 + cp) / Math.max(0.3, H)) + fb * (into ? 1 : plough) + 2 * mf * (aF - gr);
    /* A flat ski already holds a little sideways force, so small demands need no edge. */
    const whole = latForce / (M * gN);
    const raw = whole * (1 - 0.92 * plough);
    const ratio = raw - clamp(raw, -FLAT_GRIP, FLAT_GRIP) * (1 - sat((Math.abs(raw) - FLAT_GRIP) / 0.25));
    /* Platform needed to carry the lateral force, and the edge angle whose carved radius fits the path. */
    const holdEst = 0.92;
    let edgeCmd = Math.atan(ratio / holdEst);
    const skidding = sat((Math.abs(beta) - 0.1) / 0.2) * slow;
    edgeCmd += Math.sign(edgeCmd) * (BASE_FRICTION * sat(Math.abs(edgeCmd) / 0.15));
    const kc = (aF / v2) * Rsc;
    if (speed > 3 && skidding < 0.5 && this.rot < 1) {
      const a = Math.abs(kc);
      const c = Math.sign(kc) * (a > 1.02 ? Math.acos(Math.max(0.38, 1 / a)) : 0.17 * a * (0.6 + 0.55 * a * a));
      if (c * edgeCmd > 0 && Math.abs(c) > Math.abs(edgeCmd)) edgeCmd += (c - edgeCmd) * (1 - this.rot) * (1 - 2 * skidding) * (1 - drift) * (1 - sat(wedge * 1.6)) * sat(Math.abs(edgeCmd) / 0.03);
    }
    /* Skis that turn tighter than the balance needs are flattened until they drift to the wider path. */
    const tight = aFeet * Math.sign(aF) - Math.abs(aF);
    this.feather = lp(this.feather, clamp((tight - 1) * FEATHER, 0, 0.3) * sat((Math.abs(edgeCmd) - 0.3) / 0.3) * (1 - brake), 0.05);
    edgeCmd -= Math.sign(edgeCmd) * this.feather;
    /* Flat skis would dive into loose snow sideways: the base is tilted so that it glides over it. */
    if (deep > 0) {
      const start = across * slow, slide = sat((Math.abs(beta) - 0.06) / 0.3);
      const tilt = deep * 0.3 * Math.max(start, slide) * (1 - plough) * (1 - wait);
      const s = start > 0.1 ? bs : -Math.sign(beta) * dir;
      if (edgeCmd * s < tilt) edgeCmd = s * tilt;
    }
    /* The end of a stop: the knees press the edges into the hill, more than the slope alone needs. */
    if (across > 0) edgeCmd += bs * 0.2 * across * turned * (1 - sat((speed - 0.6) / 1.8));
    let angMax = P.maxAngulation * (1 - 0.35 * this.tuck);
    /* Nobody angulates much before the body leans. */
    angMax = Math.min(angMax, Math.max(wEdge, 0.1 + 0.4 * Math.abs(lean)) + brake);
    if (pose && pb > 0) edgeCmd += clamp(pose.angulation * 0.6, -0.25, 0.25) * pb;
    const rel = Math.min(angMax, 0.17);
    edgeCmd = clamp(edgeCmd, lean - (lean > 0 ? rel : angMax), lean + (lean < 0 ? rel : angMax));
    /* Boots tip against the body only as fast as hip and knee can turn. On downhill skis they hold a carved turn against the terrain, and any delay there would make it swing. */
    const deepIn = 1 + 7 * (Rsc > 40 ? 1 : sat(drifting * 4)) * (1 - this.rot) * sat((Math.abs(lean) - 0.44) / 0.2), tipFirm = TIP.firm * deepIn, tipMax = TIP.rate * deepIn, tipStart = TIP.start * deepIn * deepIn;
    const tipV = clamp((edgeCmd - lean - this.ang) * tipFirm * 0.5, -tipMax, tipMax);
    this.angV += clamp(tipFirm * (tipV - this.angV), -tipStart, tipStart) * h;
    this.ang += this.angV * h;
    edgeCmd = lean + this.ang;
    T.edgeCmd = edgeCmd;
    /*
     * Plough: each ski slides and pushes towards the middle with its load times the tangent of its edge angle. More load on
     * one leg alone would drive the feet out from under the body, so the two edge angles are set apart until both skis
     * together give the side force that balance and path need.
     */
    let edgeL = 0, edgeR = 0;
    if (plough > 0) {
      const sr = clamp(this.shareLp, 0.12, 0.88), sl = 1 - sr;
      const t0 = Math.tan(Math.max(0, wEdgeN - BASE_FRICTION));
      const top = 0.85;
      /* Sliding edges have no groove that would guide them: what the feet drift is felt and corrected. */
      const off = clamp(aF - aFeet, -12, 12);
      this.feel = clamp(this.feel + 0.06 * off * h, -0.35, 0.35);
      const tau = clamp((0.92 * plough * (whole + this.feel + 0.01 * off)) / Math.cos(wedge * TOE) - (sl - sr) * t0, -top, top);
      let a = t0 + tau, b = t0 - tau;
      if (b < 0) a -= (b * sr) / sl;
      else if (a < 0) b -= (a * sl) / sr;
      edgeL = Math.atan(clamp(a, 0, top)) + BASE_FRICTION * sat(wedge * 4);
      edgeR = -Math.atan(clamp(b, 0, top)) - BASE_FRICTION * sat(wedge * 4);
    } else this.feel = 0;

    /* ---------------------------------------------------------------- yaw command */
    /* A ski that carries load always runs at a small angle to its path; holding against it would only twist the trunk. */
    this.betaLp = lp(this.betaLp, clamp(beta, -0.06, 0.06) * sat(Math.abs(lean) / 0.2) * (1 - brake), 0.25);
    /* Nothing is turned into the new side before the edges of the old one let go. Skis that skid across their path have no groove that holds them. */
    this.skids = Math.max(this.skids - h / 0.3, sat((Math.abs(beta) - 0.2) / 0.3) * sat(drifting * 2));
    const groove = 1 - this.skids;
    const oldEdge = sat((-(L.edge + R.edge) * 0.5 * Math.sign(aWant * dir) - 0.02) / 0.15);
    /* Skis that come flat out of the old turn already point a little into the new one, so that the snow turns the feet when the body arrives. */
    const enter = racing * (crossing - across) * (1 - this.rot) * (1 - plough) * (1 - oldEdge) * Math.min(1, ask);
    let betaRef = this.betaLp * (1 - drift) * (1 - this.rot) * (1 - enter * (this.betaLp * kappa > 0 ? 1 : 0)) - Math.sign(kappa) * Math.max(0.08 * enter, 0.26 * drift * (1 - closed) * (1 - plough) * (1 - 0.8 * this.strides), skidTo * (1 - oldEdge * groove), steerSkid);
    /* Point the skis further into the turn while the feet lack the sideways acceleration that balance asks for. */
    this.accLack = lp(this.accLack, (aF - aFeet) * dir, 0.04);
    betaRef -= clamp(ACC_YAW * this.accLack, -0.1, 0.1) * sat(speed / 4) * sat(Math.abs(lean) / 0.35 - 0.2) * (1 - brake);
    /* The body has to swing round with the skis, so the skis can only be pivoted quickly while it is above them. */
    const ahead0 = sat((Y - this.yLast - 0.04) / 0.1) * sat(Math.abs(X) / 0.25);
    const pivot = ((0.32 + 0.3 * Math.max(brake, this.rot)) / (Math.abs(X) + 0.08)) * (1 - 0.8 * ahead0);
    this.bRef += clamp((betaRef - this.bRef) / 0.02, -pivot, pivot) * h;
    /* A steered skid runs out while the edges change; skis torn back at once would jerk the knees along. */
    if (Math.abs(this.bRef) > Math.abs(betaRef) || this.bRef * betaRef < 0) {
      const back = (betaRef - this.bRef) * Math.min(1, h / (0.05 + 0.07 * this.rot * (1 - brake))), most = (RETURN / (Math.abs(X) + 0.08)) * h;
      this.bRef += this.runOut > 0 ? clamp(back, -most, most) : back;
    }
    /* Skis that stand across for a stop come back from where they are, no faster than the body swings round with them. */
    const stopping = sat(brakeIn * 5) * (1 - this.brakeTurn);
    if (brake > 0.02) this.swung += (clamp(beta, -1.6, 1.6) - this.bRef - this.swung) * stopping;
    const home = (RETURN / (Math.abs(X) + 0.08)) * h * (1 - stopping);
    this.swung -= clamp(this.swung, -home, home);
    betaRef = this.bRef + this.swung * (1 - stopping);
    T.betaRef = betaRef;
    /* The pole on the side of the new turn is planted as the edges let go. Up the hill there is nothing to plant it for. */
    if (this.tapDue !== 0 && (L.edge + R.edge) * this.tapDue > -0.36) {
      if ((L.ry + R.ry) * this.tapDue < 0.32 && speed > 2.5 && this.tuck < 0.3 && this.brake < 0.1 && wedge < 0.1 && this.stroke.phase < 0) {
        this.tap = 1;
        this.tapSide = this.tapDue;
      }
      this.tapDue = 0;
    }
    this.tap = Math.max(0, this.tap - h / TAP_TIME);
    const track = sat((speed - 0.6) / 1.4);
    /* Follow the path that is really being skied, not the one that is wanted. */
    const aPath = aFeet + 0.8 * clamp(aF - aFeet, -12, 12);
    const omPath = (((aPath + (aLat - aPath) * plough) * dir) / Math.max(1, speed)) * (1 - across * (1 - Math.max(0, Math.cos(beta))));
    let omRef = track * (omPath * (1 - 0.6 * wait) + 11 * clamp(beta - betaRef, -1.2, 1.2) * (1 - wait * groove) - 0.9 * clamp(this.twist - twistRef, -0.6, 0.6)) + (1 - track) * this.steer * 1.1 * (1 - closed);
    if (across > 0) {
      /* The body leans across the skis, so they can only be pivoted quickly while it stands above them. */
      const rate = clamp(0.62 / (Math.abs(X) + 0.08), 1.2, 6) * (1 - 0.4 * deep);
      omRef += (clamp(7 * veer, -rate, rate) - omRef) * across;
    }
    /* Turning the skis towards the side of the lean leaves the body behind their tips, so it goes slower the further it leans. */
    if (this.rot > 0 && omRef * X > 0) {
      const along = Math.max(0, Math.min(2.6, omPath * Math.sign(X))) * 0.5;
      const most = along + 0.9 / (Math.abs(X) + 0.08) * (1 - 0.8 * sat((Y - this.yLast - 0.1) / 0.12));
      if (Math.abs(omRef) > most) omRef += (Math.sign(omRef) * most - omRef) * this.rot;
    }
    omRef = clamp(omRef, -5, 5);
    omRef = this.pivot += clamp(omRef - this.pivot, -PIVOT * deepIn * h, PIVOT * deepIn * h);
    T.om = om;
    T.omRef = omRef;
    const twistFade = this.twist * (omRef - om) > 0 ? 1 - sat((Math.abs(this.twist) - 0.55 - 0.5 * brake) / 0.45) : 1;
    /* A ski that runs clean in its groove cannot be twisted; the legs only guide it. */
    const locked = (1 - sat(Math.max(L.contact.slipMean, R.contact.slipMean) / 0.6)) * sat(Math.abs(lean) / 0.25) * track;
    const yawFree = P.yawTorque * twistFade * (1 + 0.5 * assist * Math.max(brake, 1 - track));
    const yawMax = yawFree * (1 - 0.7 * locked * (1 - brake) * (1 - drift) * (1 - this.rot) * (1 - this.strides));

    /* ---------------------------------------------------------------- legs */
    let lenT: number = LEG.rest - 0.07 * sat(Math.abs(aLat) / G) - 0.03 * sat(speed / 20) - 0.1 * brake - 0.05 * wedge - 0.14 * Math.max(0, wedgeIn - wedge * wedge);
    lenT += (LEG.tuck - lenT) * this.tuck;
    if (pose && pb > 0) lenT += (LEG.rest + 0.08 - 0.45 * sat(pose.flexion) - lenT) * pb;
    /* A hop seen by the camera is a tap on the jump key. */
    const pressed = input.jump && !this.jumpKey;
    /* Pressed again before the skis are off the snow: the legs bend once more, unless the body rises too fast to be held. */
    if (pressed && this.jumpLeft > 0 && Math.max(0, lenD) * lenD < 2 * HOLD_BACK * gN * (LEG.max - len)) this.jumpLeft = 0;
    if (this.jumpLeft <= 0 && (pressed || (pose && pose.hop && this.hopLeft <= 0))) this.hopLeft = TAP;
    this.jumpKey = input.jump;
    this.hopLeft = Math.max(0, this.hopLeft - h);
    const wantJump = input.jump || this.hopLeft > 0;
    lenT += this.stroke.height();
    /* A leg can only reach out sideways from a lower hip. */
    lenT -= 0.045 * this.stroke.skate;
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
    /*
     * Carry the body at the lean it really has, also when it hangs further inside than planned.
     * In a steered turn the legs carry the planned load and give way to a sudden bite of the edges.
     */
    const held = Math.max(8, 1.2 * Math.abs(aWant));
    let aHeld = this.rot > 0 ? aFeet + (clamp(aFeet, -held, held) - aFeet) * this.rot : aFeet;
    /* Skis that drift push the more, the more they carry: legs that answered every bite with more load would make them chatter. */
    aHeld += (gr + gN * clamp(Math.tan(lean), -3.2, 3.2) - aHeld) * sat(drifting * 2) * (1 - this.rot);
    /* Legs that pushed with the whole weight while the body rolls into the turn would be straight before the skis carry. */
    const rolls = lean * leanV > 0 ? 1.4 * racing * crossing * len * leanV * leanV : 0;
    const ff = Mb * Math.max(0, gN * cl + (aHeld * (1 - wait) - gr) * sp - len * leanV * leanV, gN / Math.max(0.36, cl) - Math.max(0.5 * gN * sat((0.3 - Math.abs(lean)) / 0.3), rolls)) * (1 - 0.6 * wait) * (1 - 0.55 * deep * loose);
    const wl = 7.5;
    const strength = P.legStrength * M * G * (1 + 0.35 * assist);
    /* A straight leg carries but cannot grow longer, and the one outside of a turn is straight first. */
    const far = Math.sqrt(len * len + 0.25 * sideW * sideW + len * sideW * Math.abs(sp));
    const farD = (len * lenD + 0.5 * sideW * (Math.abs(sp) * lenD + len * cl * Math.sign(lean) * leanV)) / far;
    const fade = sat((LEG.max - len) / 0.07) * (jumping ? 1 : 1 - 0.45 * sat((far - LEG.max + 0.05) / 0.05) * sat(farD / 0.1) * sat((1.3 - this.loadLp) / 0.4));
    /* A leaning skier does not give up the support of the outside leg to get lower. */
    const rising = sat(-Math.sign(lean) * leanV * 1.5 - 0.3);
    const sinks = 0.9 - 0.8 * sat((Math.abs(lean) - 0.15) / 0.5) * (1 - sat((len - 1) / 0.1)) * (1 - rising);
    const give = ff * (this.hopLeft > 0 ? Math.max(HOLD_BACK, sinks) : sinks);
    /* From edge to edge the body passes low over the skis: the legs fold so that it is not thrown up by standing upright. */
    this.stand = Math.min(this.stand + (0.6 + 0.45 * racing * crossing) * h, H + 0.06, LEG.max);
    /* The foot outside of a turn is further away than the middle of the feet; its knee stays bent, except at walking pace. */
    const longest = LEG.max + (LEG.outside - LEG.max) * sat((speed - 2) / 3);
    const wide = 0.5 * sideW * Math.abs(sp), most = Math.sqrt(longest * longest - 0.25 * sideW * sideW + wide * wide) - wide;
    const lenC = jumping ? this.lenRef : Math.min(this.lenRef, most, this.stand / Math.max(0.35, Math.cos(lean)));
    let leg = ff + Math.max(-give, Mb * (wl * wl * (lenC - len) - 1.7 * wl * lenD));
    if (this.jumpLeft > 0) {
      this.jumpLeft -= h;
      /* In a turn the legs carry more than the weight, and the push comes on top of it. */
      leg = Math.max(this.jumpPush * M * gN, ff + (this.jumpPush - 1) * M * gN) * sat((LEG.max - 0.02 - len) / 0.05);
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
    this.fricLp = lp(this.fricLp, back0, 0.04 + 0.4 * (1 - sat(speed / 2)) + 0.09 * this.bite);
    /* The air pushes the body back, the snow pushes the feet back; the ankles balance the difference. */
    const dragF = -(T.drag.x * fx + T.drag.y * fy + T.drag.z * fz);
    const fricAcc = this.fricLp / (2 * mf) - dragF / Mb;
    /* Shifting the pressure along the ski keeps the snow from turning the skis out of the path. */
    const pressN = Math.max(0, L.N + R.N);
    /* Fore-aft pressure goes through the leg that stands firmly. */
    const pressL = (1 - this.shareLp) ** 2 / ((1 - this.shareLp) ** 2 + this.shareLp ** 2);
    /* Side force that turns the skis when the pressure moves along them; in a plough it is that of the loaded ski. */
    let Fs = L.contact.lateral + R.contact.lateral;
    if (plough > 0) Fs += ((pressL * L.contact.lateral) / Math.max(60, L.N) + ((1 - pressL) * R.contact.lateral) / Math.max(60, R.N)) * pressN * plough - Fs * plough;
    const FsS = Fs < 0 ? -Math.max(400, -Fs) : Math.max(400, Fs);
    const turning = sat(Math.abs(Fs) / 250 - 0.3) * (1 - across * (1 - turned));
    const kwAll = 2 * L.contact.prof.yawInertia * 55;
    const tqWant = kwAll * (omRef - om);
    /* The legs only pass angular momentum to the trunk; in the end the snow has to give it, through the pressure point. */
    const tqBody = 10 * (omPath - this.bodyOm) + 40 * (this.twist - twistRef);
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
    const yRef = 0.02 + this.copTrim + this.brakeLean;
    /* Lever of the loaded foot: the boots are not side by side in a turn. */
    const Yl = Y - lead * (shareR - 0.5);
    /* Pressure point wanted ahead of the boots for the balance. */
    const pull = (mr * ((130 - 35 * this.bite) * (Y - yRef) + 20 * (Yd - (1 - Math.max(brake, this.runOut)) * (om - omPath) * X) + fricAcc + aCor) * H) / Math.max(150, pressN);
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
    const mayPush = speed < PUSH_TOP && !wantJump && this.jumpLeft <= 0 && brake < 0.1 && this.brake < 0.1;
    if (this.jumpLeft > 0 || this.brake > 0.5) this.stroke.stop();
    /* Skis turned out hold only where the slope does not pull sideways. */
    const push = this.stroke.step(h, speed, fy * dir, input.push && mayPush, 1 - sat((Math.abs(gr) - 1) / 1.2));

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
    const leadRef = 0.2 * sp;
    /* The slanted legs push the boots apart; adductors hold against it. In a steered turn a ski that slides must not drag the other one along. */
    const fs = clamp(1900 * (w0 - sideW) - (170 + (APART.side - 170) * (1 - this.rot)) * sideD - (0.25 * leg * sideW) / H, -420, 420);
    const fl = clamp(2400 * (leadRef - lead) - APART.along * leadD, -400, 400);

    /* Hips and trunk pull the upper body back over the skis; the joint stops near 65 degrees. */
    const stop = Math.max(0, Math.abs(this.twist) - 0.95) * Math.sign(this.twist);
    const yawJoint = -26 * (this.twist - twistRef) - 260 * stop + (7 + (stop !== 0 ? 12 : 0)) * (this.bodyOm - om + this.turnRate);
    let bodyTorque = 0;
    set(T.normal, 0, 0, 0);
    set(T.lateral, 0, 0, 0);
    set(T.friction, 0, 0, 0);
    let hbar = 0;
    /* Both shanks belong to one body, so a light ski cannot tip onto its shovel or tail on its own. */
    const level = clamp(1200 * (L.contact.al - R.contact.al) + 40 * (L.contact.alVel - R.contact.alVel), -120, 120);
    /* The same holds for turning them apart: thighs and boots keep them parallel, or in the wedge that is asked for. */
    const apart = Math.atan2(R.fx * rx + R.fy * ry + R.fz * rz, R.fx * fx + R.fy * fy + R.fz * fz) - Math.atan2(L.fx * rx + L.fy * ry + L.fz * rz, L.fx * fx + L.fy * fy + L.fz * fz);
    const pair = clamp(300 * (apart + wedge * 2 * TOE) + 20 * (R.om - L.om), -90, 90);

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
      /* Two legs move one body: what one foot does against the other is damped in knees and hips. */
      const apartD = (f.vx - o.vx) * dx + (f.vy - o.vy) * dy + (f.vz - o.vz) * dz;
      let F = Math.max(0, Fl + APART.up * apartD);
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
      const cmd = clamp(edgeCmd + (i === 0 ? edgeL : edgeR), -1.32, 1.32);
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
      const toe = -sgn * wedge * TOE;
      const omI = omRef + 9 * (toe + rel * 0.5);
      const kw = c.prof.yawInertia * 55;
      /* A ski that is stepped round hangs in the air for half of the time. */
      const unload = 1 - 0.75 * Math.max(1 - track, this.strides) * sat(Math.abs(this.steer) * 2);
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
      /* The shovel breaks the snow open, boots and shins push through what stands above the binding. */
      const front = frontArea(f.hs - f.y, f.snow);
      const stop = (mu * press + c.compaction + (front > 0 ? front * snowPush(f.snow, uf) : 0)) * hm;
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
    /*
     * The planted pole blocks the trunk: about 110 N on a lever of 0.7 m take up what the legs need to turn the skis,
     * so the trunk goes on facing down the hill.
     */
    /* The help also keeps the chest quiet while the legs turn the skis across and hold them there. */
    if (across > 0) bodyTorque += clamp(60 * (this.twist - twistRef) - 9 * this.bodyOm, -20, 20) * across * assist * slow;
    if (fullDrift > 0) bodyTorque += clamp(60 * (this.twist - twistRef) + 9 * (omPath - this.bodyOm), -20, 20) * fullDrift * assist;
    if (this.tap > 0) bodyTorque += clamp(90 * (this.twist - twistRef) + 22 * (omPath - this.bodyOm), -TAP_TORQUE, TAP_TORQUE) * Math.sin(Math.PI * this.tap) * this.rot;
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
    /* Flat skis between two turns always slide a little: that says nothing about the hold of the edges to come. */
    const slipping = lean * aWant > 0 && Math.abs(lean) > 0.15 && Math.min(L.contact.use, R.contact.use) > 0.93 && Math.max(L.contact.slipMean, R.contact.slipMean) > 0.06 * speed + 0.4 && this.brake < 0.05 && drift < 0.1 && this.rot < 0.1;
    const have = Math.abs(this.curv) * v2;
    /* Balance torque that keeps on holding the body up from the inside: the skis do not run the turn it leans for. */
    this.hang = lp(this.hang, this.rot * sat((-fb * Math.sign(lean)) / 200), 0.08);
    if (this.hang > 0.05 && Math.abs(aWant) > have) {
      /* Skis with a long sidecut never carry a slow turn in their groove: the skier gives in at once. */
      const from = this.rot > 0 && Rsc > 22 ? Math.min(this.gripCap, Math.abs(aWant)) : this.gripCap;
      this.gripCap = from + (Math.max(3, have) - from) * Math.min(1, (h * this.hang) / 0.12);
    }
    else if (slipping && assist > 0 && Math.abs(aWant) > have) this.gripCap += (Math.max(3, have * 0.97) - this.gripCap) * Math.min(1, (h * sat(assist * 1.6)) / 0.1);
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
    if (speed < STAND && this.airClock === 0 && this.comeToRest(input, (L.x + R.x) / 2, (L.z + R.z) / 2)) return;

    /* ---------------------------------------------------------------- falls */
    this.wrongEdge = lp(this.wrongEdge, (L.edge + R.edge) * vl > 0.2 && Math.abs(vl) > 1.5 ? 1 : 0, 0.1);
    const s = this.terrain.surface(this.px, this.pz, this.surf);
    /* Hips that brush through loose snow are no fall: what counts is the height over the track of the skis. */
    const clear = (this.py - s.h) * s.ny + 0.85 * Math.max(0, (L.hs - L.y + R.hs - R.y) / 2) * this.deep;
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
    this.jumpLeft = this.hopLeft = 0;
    this.stroke.reset();
    this.strides = 0;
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
    this.jumpKey = input.jump;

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
    this.goOn(this.lr, (L.om + R.om) / 2);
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
    const sk = this.air ? 0 : this.stroke.skate;
    const phase = this.stroke.skatePhase;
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
      let hdx = f.fx, hdy = f.fy, hdz = f.fz, sdx = f.rx, sdy = f.ry, sdz = f.rz, edge = f.edge, lifted = f.lift > 0.006;
      if (sk > 0) {
        /* The step moves the skis around the path that the physics follows. */
        const p = skateStep(this.foot, phase, i === 1, S.speed, this.stroke.time);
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
    if (this.steps.active) set(S.vel, this.paceX, this.paceY, this.paceZ);
    else set(S.vel, vx * iM, vy * iM, vz * iM);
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
    const tap = Math.sin(Math.PI * this.tap);
    S.polePlant[0] = Math.max(this.stroke.press, this.tapSide < 0 ? tap : 0);
    S.polePlant[1] = Math.max(this.stroke.press, this.tapSide > 0 ? tap : 0);
    S.stroke = this.stroke.phase;
    const g = this.steps.gait;
    S.gait.kind = g.kind;
    S.gait.phase = g.phase;
    S.gait.side = g.side;
    S.gait.speed = g.speed;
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
      sink: (this.feet[0].hs - this.feet[0].y + this.feet[1].hs - this.feet[1].y) / 2,
      legLen: this.feet[0].legLen, aFeet: this.aFeet, feather: this.feather, use: this.feet[0].contact.use,
    };
  }
}

export { neutralInput };
