import { ABDOMEN, ARM, CHEST, FORE, HEAD, NB, P_BOOT, P_HEAD, P_SKI, PELVIS, POLE, SHANK, THIGH, type FallBody } from './fallbody';
import { bendAt, L_FORE, L_SHANK, L_THIGH, L_UPPER } from './fallpose';
import { approach, basis, clamp, fromY, mul, posture, smooth, toQuat } from './rotation';

/*
 * What the falling skier does with the muscles. The last posture is held until the skier reacts; then the arms go to the side
 * of the fall, the head comes off the snow and the trunk curls; in the slide the limbs brace on the snow, the feet are
 * brought to the front and dig in; a hard hit or fast tumbling takes the tone away; at walking pace the skier gathers.
 * All of it only sets the aims, gains and limits of the joint muscles and how hard gloves and boots are dug in.
 */

export type FallPhase = 'hold' | 'brace' | 'slide' | 'tumble' | 'gather';

/** Largest muscle torques, N m. */
const STRENGTH = [0, 220, 200, 55, 85, 85, 70, 70, 220, 220, 220, 220, 0, 0, 9, 9];
/** Stiffness, N m/rad, and damping, N m s/rad: holding the last posture, and moving on purpose. */
const HOLD_K = [0, 420, 360, 60, 70, 70, 34, 34, 420, 420, 260, 260, 0, 0, 8, 8];
const HOLD_D = [0, 75, 60, 4.2, 8, 8, 2.8, 2.8, 70, 70, 34, 34, 0, 0, 0.5, 0.5];
const MOVE_K = [0, 330, 280, 130, 75, 75, 40, 40, 430, 430, 190, 190, 0, 0, 2.2, 2.2];
const MOVE_D = [0, 52, 44, 6, 8, 8, 2.8, 2.8, 52, 52, 21, 21, 0, 0, 0.3, 0.3];
/** Time constant with which a muscle follows a new aim, s. */
const ACTIVATION = [0, 0.12, 0.12, 0.07, 0.07, 0.07, 0.06, 0.06, 0.13, 0.13, 0.11, 0.11, 0, 0, 0.1, 0.1];
/** Mean power that the muscles may put in, W. */
const POWER = 260;
const DEG = Math.PI / 180;

export class Reflexes {
  phase: FallPhase = 'hold';
  /** Muscle tone, 0..1. */
  tone = 1;
  /** How long the trunk has been on the snow, s. */
  down = 0;
  /** Mean turning rate of the trunk over a quarter of a second, rad/s. */
  whirl = 0;

  private readonly want = new Float64Array(NB * 4);
  private readonly fold = new Float64Array(NB);
  /** Direction of the fall in the snow plane. */
  private readonly u = new Float64Array(3);
  private readonly luck = new Float64Array(24);
  private react = 0.15;
  /** Which side of the body comes up when it rolls from the belly onto a hip: 1 the right one. */
  private over = 1;
  private rolling = 0;
  private spin = 0;
  /** Has been on the snow; from then on a crouch counts as lying too. */
  private fell = false;
  /** Height of pelvis and chest over the snow, m. */
  private seat = 1;
  private chest = 1;
  /** Mean deceleration, m/s2, and how long the skier stays dazed by it, s. */
  private shock = 0;
  daze = 0;
  private readonly last = new Float64Array(3);
  /** How much each hand steers, 0..1. */
  private readonly paddle = [0, 0];
  /** How far each pole points up instead of down, 0..1. */
  private readonly tip = [0, 0];
  /** Whether the feet carry, 0..1, and their share of the whole load. */
  private stand = 1;
  private share = 1;
  /** How much the legs give way, 0..1. */
  private sink = 0;
  /** 0 while the skier goes down, 1 when standing or lying; the leg that folds first. */
  private legs = 1;
  /** Slides straight with the feet or the head first, 0..1. */
  private steady = 1;
  /** Sliding, 0..1, and how much the feet still carry then: the hips let the seat down on the snow. */
  private glide = 0;
  private slump = 0;
  /** Sitting on the tails of the skis: the knees drop to one side and the seat rolls off, 0..1. */
  private flop = 0;
  /** How much each boot carries, as a share of 400 N. */
  private readonly carry = [0, 0];
  private weak = -1;
  private clock = 0;
  private work = 0;
  private readonly m = new Float64Array(18);
  private readonly p = new Float64Array(9);
  private readonly q = new Float64Array(8);
  private readonly dir = new Float64Array(12);
  /** The pelvis as the hips want it while the skier lies: leaning back in the slide, sitting up at the end. */
  private readonly lean = new Float64Array(4);

  constructor(private readonly body: FallBody) {}

  start(reason: string, random: () => number): void {
    const { body, luck } = this;
    for (let i = 0; i < luck.length; i++) luck[i] = random() * 2 - 1;
    this.react = (reason === 'balance' ? 0.1 : 0.12) + 0.06 * random();
    this.weak = -1;
    this.legs = 1;
    this.glide = this.slump = this.carry[0] = this.carry[1] = 0;
    this.phase = 'hold';
    this.tone = 1;
    this.down = this.clock = this.work = this.shock = this.daze = this.rolling = this.spin = this.whirl = 0;
    this.fell = false;
    this.paddle[0] = this.paddle[1] = 0;
    this.u.fill(0);
    this.stand = this.share = this.steady = 1;
    for (let j = 1; j < NB; j++) {
      /* The muscles already carry the posture: they aim past it by as much as the weight stretches them. */
      const a = this.carried(j), q = this.q;
      q[0] = Math.sin(a / 2);
      q[1] = q[2] = 0;
      q[3] = Math.cos(a / 2);
      mul(body.aim, j, q, 0, body.held, j);
      if ((j >= FORE && j < THIGH) || (j >= SHANK && j < POLE - 2)) body.bend[j] = body.flex(j) + a;
    }
    this.gains(1, 1);
  }

  /** Angle about X of the parent by which the weight beyond joint j stretches its muscle, rad. */
  private carried(j: number): number {
    if (j >= POLE - 2 || j === HEAD) return 0;
    const { x, mass, rot: R, lb } = this.body.tree, o = j * 3, r = j * 9, X = (j >= FORE && j < THIGH ? j - 2 : j >= ARM && j < FORE ? CHEST : PELVIS) * 9;
    const leg = j >= THIGH, first = leg ? 0 : j, last = leg ? THIGH : j < ARM ? THIGH : j + 1;
    let m = 0, a = 0, b = 0, c = 0;
    const add = (i: number) => {
      m += mass[i];
      a += mass[i] * x[i * 3];
      b += mass[i] * x[i * 3 + 1];
      c += mass[i] * x[i * 3 + 2];
    };
    for (let i = first; i < last; i++) add(i);
    if (j >= ARM && j < FORE) add(j + 2);
    if (j >= SHANK) {
      add(THIGH);
      add(THIGH + 1);
    }
    /* Moment of the weight about the joint, taken about the X axis across the body */
    const d = [0, 1, 2].map((k) => x[o + k] + R[r + k] * lb[o] + R[r + 3 + k] * lb[o + 1] + R[r + 6 + k] * lb[o + 2]);
    const ax = a / m - d[0], az = c / m - d[2], w = m * 9.81, T = -(ax * R[X + 2] - az * R[X]) * w * (leg ? 0.5 : 1);
    return clamp((leg ? 1 : -1) * (T / HOLD_K[j]), -0.3, 0.3);
  }

  /** One look and decision every dt seconds; v is the velocity of the centre of mass. */
  tick(dt: number, v: Float64Array): void {
    const { body: b, dir: d } = this, { w } = b.tree;
    this.clock += dt;
    const nx = b.plane[0], ny = b.plane[1], nz = b.plane[2];

    let load = 0;
    for (let i = 0; i < P_HEAD; i++) load += b.load[i] - b.knock[i];
    /* Lying is also who slides on hands, knees and hip with the trunk just off the snow. */
    const seat = b.over(0, b.tree.x, 0), chest = b.over(1, b.tree.x, CHEST * 3);
    this.seat = seat;
    this.chest = chest;
    const { rot: R } = b.tree, flat = R[3] * nx + R[4] * ny + R[5] * nz < 0.4 && seat < 0.5 && chest < 0.5;
    this.down = clamp(this.down + (load > 80 || flat || (seat < 0.36 && chest < 0.42) || (this.fell && seat < 0.56) ? dt : -dt * 0.6), 0, 1);
    if (this.down > 0.5 || this.clock > 3) this.fell = true;
    let feet = 0;
    for (let i = 0; i < 2; i++) {
      let one = 0;
      for (let k = P_BOOT + i * 4; k < P_BOOT + i * 4 + 4; k++) one += b.load[k];
      for (let k = P_SKI + i * 6; k < P_SKI + i * 6 + 6; k++) one += b.load[k];
      feet += one;
      this.carry[i] += (clamp(one / 400, 0, 1) - this.carry[i]) * Math.min(1, dt / 0.08);
    }
    this.stand += ((feet > 60 ? 1 : 0) - this.stand) * Math.min(1, dt / 0.06);
    this.share += ((feet > 40 ? feet / (feet + load) : 0) - this.share) * Math.min(1, dt / 0.05);

    /* A body that is stopped within a hand's width is dazed for a while, m/s2 over a few hundredths. */
    const { last } = this, dv = this.clock <= dt * 1.5 ? 0 : Math.sqrt((v[0] - last[0]) ** 2 + (v[1] - last[1]) ** 2 + (v[2] - last[2]) ** 2);
    last.set(v);
    this.shock += (dv / dt - this.shock) * Math.min(1, dt / 0.04);
    this.daze = Math.max(this.daze - dt, 2.2 * clamp((this.shock - 60) / 110, 0, 1));

    /* Spinning and hard knocks take the tone away; it comes back within half a second. */
    const c = CHEST * 3, spin = Math.sqrt(w[c] * w[c] + w[c + 1] * w[c + 1] + w[c + 2] * w[c + 2]);
    this.spin = spin;
    this.whirl += (spin - this.whirl) * Math.min(1, dt / 0.25);
    const low = 1 - Math.max(0.8 * clamp((spin - 7.5) / 5, 0, 1), 0.8 * clamp((b.jolt - 4500) / 5000, 0, 1), 0.92 * clamp(this.daze / 0.2, 0, 1));
    this.tone += (low - this.tone) * Math.min(1, dt / (low < this.tone ? 0.04 : 0.4));

    const vn = v[0] * nx + v[1] * ny + v[2] * nz;
    let vx = v[0] - vn * nx, vy = v[1] - vn * ny, vz = v[2] - vn * nz;
    const speed = Math.sqrt(vx * vx + vy * vy + vz * vz);
    if (speed > 0.8) {
      vx /= speed;
      vy /= speed;
      vz /= speed;
    } else {
      /* Down the slope */
      const l = Math.sqrt(nx * nx + nz * nz) + 1e-6;
      vx = (nx * ny) / l;
      vy = -l;
      vz = (nz * ny) / l;
    }
    d[0] = nx;
    d[1] = ny;
    d[2] = nz;
    d[3] = vx;
    d[4] = vy;
    d[5] = vz;
    /* Mean velocity of the ground under the body: the snow planes stand still, the slope falls away with the slide. */
    d[6] = v[0] - vn * nx;
    d[7] = v[1] - vn * ny;
    d[8] = v[2] - vn * nz;
    this.side(dt);

    const sprawl = smooth(this.down / 0.22), calm = sprawl * smooth((2 - speed) / 1.2);
    if (this.clock < this.react) this.phase = 'hold';
    else this.phase = this.tone < 0.55 ? 'tumble' : calm > 0.5 ? 'gather' : sprawl > 0.5 ? 'slide' : 'brace';

    if (this.clock >= this.react) {
      this.trunk(sprawl, calm);
      this.recline(sprawl, calm);
      for (let i = 0; i < 2; i++) {
        this.reachArm(i, sprawl, calm);
        this.placeLeg(i, sprawl, calm);
        this.trailPole(i);
      }
      const { aim, bend } = b, { want, fold } = this;
      for (let j = 1; j < NB; j++) {
        const t = 1 - Math.exp(-dt / ACTIVATION[j]);
        if ((j >= FORE && j < THIGH) || (j >= SHANK && j < POLE - 2)) bend[j] += (fold[j] - bend[j]) * t;
        else if (j < SHANK) approach(aim, j, want, j, t);
      }
    }
    /* The legs work again only when the trunk lies on the snow; until then they fold, or they would push it up into a bridge. */
    /* On the back the feet slide away at once and let the seat down. */
    const supine = clamp(-1.4 * (R[6] * nx + R[7] * ny + R[8] * nz), 0, 1) * smooth((0.45 - chest) / 0.2);
    const on = clamp((this.clock - this.react) / 0.25, 0, 1), aloft = Math.max(1 - sprawl, smooth((this.share - 0.35) / 0.3) * clamp((0.8 - 0.7 * supine * (1 - smooth((this.share - 0.75) / 0.2)) - this.down) / 0.4, 0, 1));
    this.sink = aloft;
    this.legs = 1 - on * aloft;
    this.glide = sprawl * (1 - calm) * on;
    this.slump = this.glide * smooth((this.share - 0.25) / 0.3);
    this.flop = supine * on * smooth((this.share - 0.6) / 0.3) * (1 - calm);
    this.effort(dt);
    this.gains(1 - on, clamp((POWER * 1.6 - this.work) / POWER, 0.05, 1));
    this.dig(sprawl, calm);
  }

  /** Mean power of the muscles over a tenth of a second. */
  private effort(dt: number): void {
    this.work += (Math.max(0, this.body.power) - this.work) * Math.min(1, dt / 0.12);
  }

  private gains(hold: number, budget: number): void {
    const { kp, kd, strength } = this.body, tone = this.tone;
    for (let j = 1; j < NB; j++) {
      const k = MOVE_K[j] + (HOLD_K[j] - MOVE_K[j]) * hold, d = MOVE_D[j] + (HOLD_D[j] - MOVE_D[j]) * hold;
      let s = tone;
      /* The neck guards the head as long as the skier is awake. */
      if (j === HEAD && this.daze < 0.1) s = Math.max(s, 0.9);
      if (j >= THIGH && j < POLE - 2) {
        /* Going down, the quadriceps give way and the hamstrings fold the knees; the hips keep the trunk up. */
        if (j < SHANK) s *= (1 - 0.2 * this.glide) * (1 - 0.45 * this.slump);
        /* In the slide the legs give way to the skis, or every bump would twist the bindings open. */
        else s *= 1 - ((j - SHANK) % 2 === this.weak ? 0.45 : 0.65) * (1 - this.legs);
      }
      kp[j] = k * s * budget;
      kd[j] = d * (0.25 + 0.75 * s);
      if (j >= POLE) {
        /* No hand holds a pole up: it tips over in the strap, whether the skier is awake or not. */
        kp[j] = Math.max(kp[j], 7 * this.tip[j - POLE]);
        strength[j] = STRENGTH[j];
        continue;
      }
      /* The legs of a dazed skier do not carry any more. */
      strength[j] = STRENGTH[j] * (j >= THIGH && this.daze > 0 ? s : 0.12 + 0.88 * s);
    }
  }

  /** To which side the body goes down: where the chest stands and moves relative to the feet. */
  private side(dt: number): void {
    const { u, luck, dir: d } = this, { x, v } = this.body.tree, c = CHEST * 3, a = SHANK * 3;
    let ex = x[c] - (x[a] + x[a + 3]) / 2 + 0.25 * (v[c] - (v[a] + v[a + 3]) / 2);
    let ey = x[c + 1] - (x[a + 1] + x[a + 4]) / 2 + 0.25 * (v[c + 1] - (v[a + 1] + v[a + 4]) / 2);
    let ez = x[c + 2] - (x[a + 2] + x[a + 5]) / 2 + 0.25 * (v[c + 2] - (v[a + 2] + v[a + 5]) / 2);
    const k = ex * d[0] + ey * d[1] + ez * d[2];
    /* Nobody falls exactly on the spot: a small push of chance. */
    ex += luck[0] * 0.12 - k * d[0];
    ey -= k * d[1];
    ez += luck[1] * 0.12 - k * d[2];
    const l = 1 / Math.max(0.05, Math.sqrt(ex * ex + ey * ey + ez * ez)), t = this.clock <= dt ? 1 : Math.min(1, dt / 0.08);
    u[0] += (ex * l - u[0]) * t;
    u[1] += (ey * l - u[1]) * t;
    u[2] += (ez * l - u[2]) * t;
    if (this.weak >= 0) return;
    const R = this.body.tree.rot, lean = ex * R[0] + ey * R[1] + ez * R[2];
    this.weak = Math.abs(lean) > 0.12 ? (lean > 0 ? 1 : 0) : luck[22] > 0 ? 1 : 0;
  }

  private trunk(sprawl: number, calm: number): void {
    const { want, luck, clock, dir: d } = this, { rot: R } = this.body.tree, c = CHEST * 9;
    /* Snow normal in the chest frame: +x right side up, +y upright, -z on the back. */
    const lx = R[c] * d[0] + R[c + 1] * d[1] + R[c + 2] * d[2], ly = R[c + 3] * d[0] + R[c + 4] * d[1] + R[c + 5] * d[2];
    const lz = R[c + 6] * d[0] + R[c + 7] * d[1] + R[c + 8] * d[2];
    if (Math.abs(lx) > 0.25 || this.down === 0) this.over = lx + 0.15 * luck[19] > 0 ? 1 : -1;
    /* Speed at which the right side comes up, 1/s; the arm and the leg on the side that goes down catch the roll. */
    const { w } = this.body.tree, o = CHEST * 3;
    {
      const ax = w[o + 1] * R[c + 2] - w[o + 2] * R[c + 1], ay = w[o + 2] * R[c] - w[o] * R[c + 2], az = w[o] * R[c + 1] - w[o + 1] * R[c];
      this.rolling = (ax * d[0] + ay * d[1] + az * d[2]) * clamp(-lz + 0.4, 0, 1);
    }
    const back = clamp(-lz, 0, 1), belly = clamp(lz, 0, 1), sway = 3 * DEG * Math.sin(clock * 9 + luck[2] * 3);
    /* Curled on the back and on the side, stretched and chest off the snow on the belly. */
    const wx = R[c] * w[o] + R[c + 1] * w[o + 1] + R[c + 2] * w[o + 2], wy = R[c + 3] * w[o] + R[c + 4] * w[o + 1] + R[c + 5] * w[o + 2], wz = R[c + 6] * w[o] + R[c + 7] * w[o + 1] + R[c + 8] * w[o + 2];
    /* The trunk where it will be in a moment; falling backwards the skier rounds the back and tucks the chin in. */
    const T = 0.2 * (1 - sprawl);
    let sx = lx + (ly * wz - lz * wy) * T, sy = ly + (lz * wx - lx * wz) * T, sz = lz + (lx * wy - ly * wx) * T;
    const sl = 1 / Math.max(0.2, Math.sqrt(sx * sx + sy * sy + sz * sz));
    sx *= sl;
    sy *= sl;
    sz *= sl;
    const tuck = clamp(-sz * 1.4 - 0.2, 0, 1);
    const low = clamp(-(R[3] * d[0] + R[4] * d[1] + R[5] * d[2]) * 1.6 - 0.3, 0, 1) * sprawl, curl = ((16 + 6 * luck[3]) * DEG + 30 * DEG * tuck * (1 - 0.6 * sprawl)) * (1 - low) + (6 * back - 24 * belly - 10 * low) * DEG * sprawl + 10 * DEG * calm * (1 - belly);
    /* On the side the trunk comes down until the elbow carries it: the drag of elbow and shoulder behind keeps the feet in front. */
    const lean = lx * DEG * sprawl * (26 * smooth((this.chest - 0.24) / 0.2) - 10) + sway;
    posture(want, ABDOMEN, clamp(curl * 0.55, -14 * DEG, 36 * DEG), clamp(lean * 0.5, -0.3, 0.3), luck[4] * 4 * DEG);
    posture(want, CHEST, clamp(curl * 0.45, -11 * DEG, 27 * DEG), clamp(lean * 0.5, -0.3, 0.3), luck[5] * 10 * DEG + sway);
    /* Head up off the snow, face towards where the slide goes. */
    const lift = 1 + 0.25 * sprawl + 0.8 * tuck, vx = R[c] * d[3] + R[c + 1] * d[4] + R[c + 2] * d[5], vz = R[c + 6] * d[3] + R[c + 7] * d[4] + R[c + 8] * d[5];
    const e = 1 - 0.8 * Math.max(0, sy) ** 2;
    fromY(this.q, 0, sx * lift * e, 1, clamp(sz * lift, -1, 1.1) * e + 0.04);
    const turn = clamp(Math.atan2(-vx, -vz + 0.6), -40 * DEG, 40 * DEG) * 0.7;
    this.q[4] = 0;
    this.q[5] = Math.sin(turn / 2);
    this.q[6] = 0;
    this.q[7] = Math.cos(turn / 2);
    mul(want, HEAD, this.q, 0, this.q, 1);
  }

  private recline(sprawl: number, calm: number): void {
    const { lean, dir: d, luck, q } = this, { rot: R, q: Q } = this.body.tree, nx = d[0], ny = d[1], nz = d[2];
    const up = clamp(R[3] * nx + R[4] * ny + R[5] * nz, -1, 1), belly = clamp(R[6] * nx + R[7] * ny + R[8] * nz, 0, 1);
    /* On the side the trunk lies down along the snow: propped up, it would roll over the hip and take the skis along. */
    const aside = Math.abs(R[0] * nx + R[1] * ny + R[2] * nz);
    const want = ((3 + 5 * luck[15]) * (1 - belly) + 4 * belly - 25 * aside * aside) * (1 - calm) + (40 * (1 - belly) + 8 * belly) * calm;
    const a = (clamp(want * DEG - Math.asin(up), -0.7, 0.7) * sprawl * (1 - smooth((-up - 0.25) / 0.35))) / 2;
    /* About the level axis across the trunk */
    let ax = R[4] * nz - R[5] * ny, ay = R[5] * nx - R[3] * nz, az = R[3] * ny - R[4] * nx;
    const l = Math.sin(a) / Math.max(0.2, Math.sqrt(ax * ax + ay * ay + az * az));
    ax *= l;
    ay *= l;
    az *= l;
    q[0] = ax;
    q[1] = ay;
    q[2] = az;
    q[3] = Math.sqrt(Math.max(0, 1 - ax * ax - ay * ay - az * az));
    mul(lean, 0, q, 0, Q, PELVIS);
    /* Whoever sits on a boot rolls off it, to the side of the fall. */
    const roll = this.slump * (1 - belly) * (this.weak === 1 ? -0.4 : 0.4);
    q[0] = q[2] = 0;
    q[1] = Math.sin(roll);
    q[3] = Math.cos(roll);
    mul(lean, 0, lean, 0, q, 0);
  }

  /** Target of the hand in the world, then the two joints that bring it there. */
  private reachArm(i: number, sprawl: number, calm: number): void {
    const { body: b, u, luck, dir: d, p, clock } = this, { x, rot: R, la } = b.tree, s = i ? 1 : -1, c = CHEST * 9, j = ARM + i, k = j * 3;
    const nx = d[0], ny = d[1], nz = d[2];
    /* Shoulder */
    for (let a = 0; a < 3; a++) p[a] = x[CHEST * 3 + a] + R[c + a] * la[k] + R[c + 3 + a] * la[k + 1] + R[c + 6 + a] * la[k + 2];
    /* Outwards, to the front and to the head, and the same laid into the snow plane */
    const ox = R[c] * s, oy = R[c + 1] * s, oz = R[c + 2] * s, fx = -R[c + 6], fy = -R[c + 7], fz = -R[c + 8];
    const on = ox * nx + oy * ny + oz * nz, fn = fx * nx + fy * ny + fz * nz, hn = R[c + 3] * nx + R[c + 4] * ny + R[c + 5] * nz;
    const high = b.over(1, p, 0);
    const us = u[0] * ox + u[1] * oy + u[2] * oz, uf = u[0] * fx + u[1] * fy + u[2] * fz;

    /* The arm on the side of the fall goes to the snow, the other one out for balance; forwards and backwards both go. */
    const { v } = b.tree, down0 = v[CHEST * 3] * nx + v[CHEST * 3 + 1] * ny + v[CHEST * 3 + 2] * nz - (d[6] * nx + d[7] * ny + d[8] * nz);
    /* What counts is where the shoulder will be when the arm is out. */
    const soon = smooth((1.12 - high - 0.28 * Math.min(0, down0)) / 0.36);
    const near = soon * Math.max(smooth((us + 0.2) / 0.55), smooth((uf - 0.35) / 0.45), smooth((-uf - 0.15) / 0.4));
    const out = 0.2 + 0.1 * luck[6 + i], sl = 1 - near, wob = 0.08 * (1 - calm) * Math.sin(clock * (5 + 2 * luck[8 + i]) + i * 2) + 0.03 * Math.sin(clock * (11 + 3 * luck[8 + i]));
    /* Arms circle while the skier still fights for balance. */
    const mill = clock * (10 + 2 * luck[8]) + i * 2.6 + luck[9] * 3, mc = 0.2 * (1 - soon) * Math.cos(mill), ms = 0.17 * (1 - soon) * Math.sin(mill);
    let tx = 0, ty = 0, tz = 0, hx: number, hy: number, hz: number;
    {
      const top = clamp(on * 1.5 - 0.3, 0, 1), down = -(high - 0.03) * near + (0.12 + 0.1 * luck[10 + i] + mc) * sl, r = 0.26 * near - 0.16 * sl;
      /* An arm that comes out on top does not stay up in the air. */
      const o = out * near + (0.42 - 0.32 * top) * sl, f = 0.08 * near + (0.24 + ms + 0.1 * top) * sl;
      tx = nx * down + u[0] * r + (ox - on * nx) * o + (fx - fn * nx) * f;
      ty = ny * down + u[1] * r + (oy - on * ny) * o + (fy - fn * ny) * f;
      tz = nz * down + u[2] * r + (oz - on * nz) * o + (fz - fn * nz) * f;
      hx = ox * 0.5 - fx * 0.5 + nx * (0.3 * near - 0.5 * sl);
      hy = oy * 0.5 - fy * 0.5 + ny * (0.3 * near - 0.5 * sl);
      hz = oz * 0.5 - fz * 0.5 + nz * (0.3 * near - 0.5 * sl);
    }
    if (sprawl > 0) {
      /* Braced on the snow: apart on the back, beside the head on the belly, in front of the chest on the side. */
      const belly = clamp(-fn, 0, 1), back = clamp(fn, 0, 1);
      let ax = R[c + 3] - hn * nx, ay = R[c + 4] - hn * ny, az = R[c + 5] - hn * nz;
      const l = 1 / Math.max(0.2, Math.sqrt(ax * ax + ay * ay + az * az));
      ax *= l;
      ay *= l;
      az *= l;
      const lead = ax * d[3] + ay * d[4] + az * d[5];
      const roll = belly * smooth(this.down * 2 - 0.5) * (s === this.over ? 1 : -1), spread = (0.4 + 0.07 * luck[6 + i]) * (1 - 0.45 * belly) + 0.1 * roll + 0.24 * this.paddle[i], front = (0.34 + 0.08 * luck[12 + i]) * (1 - 0.5 * this.paddle[i]);
      const up = (0.24 - 0.18 * roll) * belly - (0.16 + 0.1 * luck[10 + i]) * back + 0.12 * clamp(lead, 0, 1) + wob, trail = -0.1 * (1 - belly);
      const hold = clamp(-s * this.rolling * 0.12, 0, 0.35), low = -(high - 0.02 + 0.14 * b.dig[FORE + i] + 0.1 * this.paddle[i] + 0.12 * belly + hold) + 0.1 * clamp(on, 0, 1) * calm - 0.3 * Math.max(0, roll);
      const qx = (ox - on * nx) * (spread + 0.4 * hold) + (fx - fn * nx) * front + ax * up + d[3] * trail + nx * low;
      const qy = (oy - on * ny) * (spread + 0.4 * hold) + (fy - fn * ny) * front + ay * up + d[4] * trail + ny * low;
      const qz = (oz - on * nz) * (spread + 0.4 * hold) + (fz - fn * nz) * front + az * up + d[5] * trail + nz * low;
      /* The arm on the upper side lies along the body, the hand in front of the hip. */
      const top = clamp(on * 1.6 - 0.5, 0, 1) * (1 - this.paddle[i]), a = 0.28 + 0.08 * luck[6 + i], g1 = 0.24 + 0.1 * luck[12 + i], g2 = -0.12 - 0.06 * luck[10 + i];
      tx += (qx + (fx * g1 - R[c + 3] * a + nx * g2 - qx) * top - tx) * sprawl;
      ty += (qy + (fy * g1 - R[c + 4] * a + ny * g2 - qy) * top - ty) * sprawl;
      tz += (qz + (fz * g1 - R[c + 5] * a + nz * g2 - qz) * top - tz) * sprawl;
      const e = 0.7 * belly + 0.45 * back + 0.3, g = 0.35 * belly - 0.25 * back;
      hx += (ox * e + nx * g - fx * 0.35 - ax * 0.3 - hx) * sprawl;
      hy += (oy * e + ny * g - fy * 0.35 - ay * 0.3 - hy) * sprawl;
      hz += (oz * e + nz * g - fz * 0.35 - az * 0.3 - hz) * sprawl;
    }
    /* A limp or spinning skier keeps the arms in front of the face. */
    const guard = 1 - this.tone;
    if (guard > 0.05) {
      const g = smooth(guard * 1.2);
      tx += (fx * 0.33 + ox * -0.02 + R[c + 3] * 0.14 - tx) * g;
      ty += (fy * 0.33 + oy * -0.02 + R[c + 4] * 0.14 - ty) * g;
      tz += (fz * 0.33 + oz * -0.02 + R[c + 5] * 0.14 - tz) * g;
    }
    p[6] = p[0] + tx;
    p[7] = p[1] + ty;
    p[8] = p[2] + tz;
    bendAt(p, 0, 6, L_UPPER, L_FORE + 0.06, hx, hy, hz);
    this.solve(j, FORE + i, CHEST, 1, this.body.tree.q, CHEST);
  }

  /** The wrist lets the pole trail behind the hand, close over the snow; one that points up or lies over the body drops to the side to which it leans. */
  private trailPole(i: number): void {
    const { q: Q, rot: R } = this.body.tree, { q, dir: d } = this, j = POLE + i, r = j * 9 + 3, k = CHEST * 9, s = i ? 1 : -1;
    const top = (R[k] * d[0] + R[k + 1] * d[1] + R[k + 2] * d[2]) * s, up = R[r] * d[0] + R[r + 1] * d[1] + R[r + 2] * d[2];
    this.tip[i] = clamp(0.35 - up, 0, 1);
    const own = Math.max(clamp(top * 3 - 0.7, 0, 1), this.tip[i]), l0 = own / Math.max(0.12, Math.sqrt(1 - up * up)), way = 0.85 * (1 - own), over = 0.4 + 0.25 * own;
    const x = (R[r] - up * d[0]) * l0 + d[3] * way + d[0] * over, y = (R[r + 1] - up * d[1]) * l0 + d[4] * way + d[1] * over, z = (R[r + 2] - up * d[2]) * l0 + d[5] * way + d[2] * over;
    /* Shortest turn from the present direction */
    const a = R[r + 1] * z - R[r + 2] * y, b = R[r + 2] * x - R[r] * z, c = R[r] * y - R[r + 1] * x, w = Math.max(0.05, 1 + R[r] * x + R[r + 1] * y + R[r + 2] * z);
    const l = 1 / Math.sqrt(a * a + b * b + c * c + w * w);
    q[0] = a * l;
    q[1] = b * l;
    q[2] = c * l;
    q[3] = w * l;
    mul(q, 1, q, 0, Q, j);
    mul(this.body.aim, j, Q, FORE + i, q, 1, -1);
  }

  /** Target of the ankle in the world: knees drawn up, feet to the front of the slide. */
  private placeLeg(i: number, sprawl: number, calm: number): void {
    const { body: b, luck, dir: d, p, clock } = this, { x, rot: R, la } = b.tree, s = i ? 1 : -1, j = THIGH + i, k = j * 3;
    const nx = d[0], ny = d[1], nz = d[2];
    for (let a = 0; a < 3; a++) p[a] = x[a] + R[a] * la[k] + R[3 + a] * la[k + 1] + R[6 + a] * la[k + 2];
    const ox = R[0] * s, oy = R[1] * s, oz = R[2] * s, fx = -R[6], fy = -R[7], fz = -R[8];
    const on = ox * nx + oy * ny + oz * nz, fn = fx * nx + fy * ny + fz * nz, hn = R[3] * nx + R[4] * ny + R[5] * nz;
    /* In the air and while going down: half bent below the pelvis; whoever falls backwards sits down */
    const weak = i === this.weak ? 1 : 0, sit = clamp(fn * 1.4 - 0.2, 0, 1) * (1 - sprawl), l0 = (0.76 - 0.26 * weak + 0.06 * luck[14 + i]) * (1 - 0.7 * sit), f0 = 0.24 + 0.14 * weak + 0.1 * luck[16 + i] + 0.3 * sit;
    let tx = -R[3] * l0 + fx * f0 + ox * 0.08, ty = -R[4] * l0 + fy * f0 + oy * 0.08, tz = -R[5] * l0 + fz * f0 + oz * 0.08;
    if (sprawl > 0) {
      const belly = clamp(-fn, 0, 1), side = Math.abs(on);
      /* The feet aim for a seat that lies on the snow; measured from a raised one they would hold it up as a bridge. */
      const rest = 0.12 + 0.17 * clamp(on, 0, 1), high = Math.min(b.over(0, p, 0), rest - 0.5 * clamp(b.over(0, p, 0) - rest, 0, 0.3));
      let ax = -(R[3] - hn * nx), ay = -(R[4] - hn * ny), az = -(R[5] - hn * nz);
      const l = 1 / Math.max(0.25, Math.sqrt(ax * ax + ay * ay + az * az));
      ax *= l;
      ay *= l;
      az *= l;
      const lead = ax * d[3] + ay * d[4] + az * d[5], behind = clamp(0.55 - lead, 0, 1);
      const roll = belly * smooth(this.down * 2 - 0.5) * (s === this.over ? 1 : 0), kick = (0.07 + 0.03 * luck[17]) * (1 - calm);
      const far = (0.66 + 0.07 * luck[14 + i] - 0.12 * calm * (1 - belly)) * (1 + 0.06 * behind) * (1 - belly) + (0.84 - 0.24 * roll) * belly + kick * Math.sin(clock * (4.4 + 1.6 * luck[18 + i]) + i * 2.4);
      const hold = clamp(-s * this.rolling * 0.1, 0, 0.3), lift = (b.on[i] ? 0.12 : 0.08) + (0.08 * (1 - this.steady) - 0.1 * b.dig[SHANK + i]) * clamp(lead, 0, 1) - 0.3 * hold + 0.03 * (1 - belly) * (1 - calm) + 0.1 * clamp(on, 0, 1) + kick * Math.sin(clock * (5.7 + 1.5 * luck[13]) + i * 3.6) - 0.04 * roll;
      const wide = (0.13 + 0.05 * luck[16 + i]) * (1 - side) + 0.22 * roll + hold + 0.35 * this.slump * this.carry[i], front = (0.16 + 0.12 * luck[20 + i] * side) * side * (1 - 0.6 * behind);
      const qx = ax * far + (ox - on * nx) * wide + (fx - fn * nx) * front + nx * (lift - high) + d[3] * 0.12 * (1 - belly);
      const qy = ay * far + (oy - on * ny) * wide + (fy - fn * ny) * front + ny * (lift - high) + d[4] * 0.12 * (1 - belly);
      const qz = az * far + (oz - on * nz) * wide + (fz - fn * nz) * front + nz * (lift - high) + d[5] * 0.12 * (1 - belly);
      tx += (qx - tx) * sprawl;
      ty += (qy - ty) * sprawl;
      tz += (qz - tz) * sprawl;
    }
    const loose = smooth((1 - this.tone) * 1.2);
    if (loose > 0.05) {
      tx += (-R[3] * 0.52 + fx * 0.36 + ox * 0.05 - tx) * loose;
      ty += (-R[4] * 0.52 + fy * 0.36 + oy * 0.05 - ty) * loose;
      tz += (-R[5] * 0.52 + fz * 0.36 + oz * 0.05 - tz) * loose;
    }
    p[6] = p[0] + tx;
    p[7] = p[1] + ty;
    p[8] = p[2] + tz;
    const flop = this.flop * sprawl, aside = (this.weak === 1 ? 1 : -1) * 2.5 * flop, front = 1 - 0.5 * flop, away = 0.25 * (1 - flop);
    bendAt(p, 0, 6, L_THIGH, L_SHANK, fx * front + ox * away + R[0] * aside, fy * front + oy * away + R[1] * aside, fz * front + oz * away + R[2] * aside);
    this.solve(j, SHANK + i, PELVIS, -1, this.lean, 0);

    /* The hamstrings pull the seat down behind the boots, first on the side of the fall. */
    this.fold[SHANK + i] += ((weak ? -2.3 : -1.95) - this.fold[SHANK + i]) * this.stand * this.sink;

    /* As long as the feet carry, the hips do not hold the legs but the trunk: upright, a little to the side of the fall. */
    const keep = this.stand * (1 - sprawl) * smooth(this.tone * 1.5 - 0.4) * smooth((R[3] * nx + R[4] * ny + R[5] * nz) * 2);
    if (keep < 0.02) return;
    const { u, m, q, want } = this, us = u[0] * R[0] + u[1] * R[1] + u[2] * R[2], uf = u[0] * fx + u[1] * fy + u[2] * fz;
    /* Falling backwards the trunk curls in instead of leaning back. */
    const g = 0.28 * us + (0.2 + 0.3 * clamp(-uf, 0, 1)) * (this.weak === 1 ? 1 : -1), e = 0.16 - 0.14 * luck[23] - 1.1 * clamp(-uf - 0.1, 0, 0.7);
    const ux = nx + R[0] * g - fx * e, uy = ny + R[1] * g - fy * e, uz = nz + R[2] * g - fz * e;
    basis(m, 0, ux, uy, uz, fy * uz - fz * uy, fz * ux - fx * uz, fx * uy - fy * ux);
    toQuat(m, 0, q, 0);
    mul(q, 1, q, 0, b.tree.q, j, -1);
    b.within(q, j, 1);
    approach(want, j, q, 1, keep);
  }

  /** Aims of the ball joint j and the hinge below it for the limb in `p`; `sign` tells to which side the hinge bends, `base` number `at` how the parent stands. */
  private solve(j: number, below: number, parent: number, sign: number, base: Float64Array, at: number): void {
    const { p, m, q, want, fold } = this, c = parent * 9, R = this.body.tree.rot;
    const ax = p[0] - p[3], ay = p[1] - p[4], az = p[2] - p[5], bx = p[3] - p[6], by = p[4] - p[7], bz = p[5] - p[8];
    let hx = (ay * bz - az * by) * sign, hy = (az * bx - ax * bz) * sign, hz = (ax * by - ay * bx) * sign;
    const la = Math.sqrt(ax * ax + ay * ay + az * az), lb = Math.sqrt(bx * bx + by * by + bz * bz), h = Math.sqrt(hx * hx + hy * hy + hz * hz) / (la * lb);
    /* A straight limb keeps the hinge across the trunk. */
    const k = clamp((0.15 - h) / 0.15, 0, 1) * 0.15 * la * lb;
    hx += R[c] * k;
    hy += R[c + 1] * k;
    hz += R[c + 2] * k;
    basis(m, 0, ax, ay, az, hx, hy, hz);
    toQuat(m, 0, q, 0);
    mul(want, j, base, at, q, 0, -1);
    this.body.within(want, j);
    fold[below] = sign * Math.acos(clamp((ax * bx + ay * by + az * bz) / (la * lb), -1, 1));
  }

  /** Gloves and forearms, boots and hip are pressed into the snow to turn the feet to the front and then to stop. */
  private dig(sprawl: number, calm: number): void {
    const { dig, tree } = this.body, { rot: R } = tree, d = this.dir;
    const lead = -(R[3] * d[3] + R[4] * d[4] + R[5] * d[5]), late = clamp((this.clock - 0.9) / 1.1, 0, 1), tone = sprawl * smooth(this.tone * 1.3 - 0.2);
    /* Lying across the slide, a body that brakes hard rolls over: it brakes with full force only when the feet lead or trail. */
    const c = CHEST * 9, w = CHEST * 3, x = tree.x, px = d[1] * d[5] - d[2] * d[4], py = d[2] * d[3] - d[0] * d[5], pz = d[0] * d[4] - d[1] * d[3];
    const across = R[c + 3] * px + R[c + 4] * py + R[c + 5] * pz, yaw = tree.w[w] * d[0] + tree.w[w + 1] * d[1] + tree.w[w + 2] * d[2];
    const stop = Math.max(late, calm), hard = tone * stop * (1 + 0.6 * this.steady * clamp((this.clock - 3) / 3, 0, 1)) * (1 - 0.35 * across * across) * (1 - 0.85 * smooth((this.whirl - 2.2) / 2.2));
    /*
     * The drag of a hand beside the body turns it: head first, the hand on the side to which the head points works like a
     * paddle until the feet come round; then the hands trail and keep the feet in front.
     */
    const turn = clamp((across + 0.12 * this.luck[21] * clamp(-lead, 0, 1)) * (lead > 0 ? 1.1 : 2.6), -1.9, 1.9), steer = clamp((turn - yaw) * 1.2, -1, 1);
    /* What drags in front of the middle of the body turns it round: boots and thighs brake only as long as it slides straight. */
    this.steady = Math.max(calm, 0.55 * clamp((this.clock - 6) / 2, 0, 1), (1 - smooth(Math.abs(across) * 3 - 0.45)) * (1 - smooth(Math.abs(yaw) / 1.1 - 0.4)));
    for (let i = 0; i < 2; i++) {
      const j = (ARM + i) * 3, k = (x[j] - x[w]) * px + (x[j + 1] - x[w + 1]) * py + (x[j + 2] - x[w + 2]) * pz;
      const paddle = Math.max(0, k > 0 ? steer : -steer);
      this.paddle[i] += (tone * paddle - this.paddle[i]) * 0.08;
      dig[FORE + i] = Math.min(1, tone * (paddle + 0.8 * stop * (1 - Math.abs(steer))));
      dig[SHANK + i] = hard * this.steady * clamp(lead - 0.2, 0, 1);
      dig[THIGH + i] = hard * this.steady;
      dig[ARM + i] = hard;
    }
    dig[CHEST] = hard;
    dig[PELVIS] = dig[ABDOMEN] = hard * (0.6 + 0.4 * this.steady);
  }
}
