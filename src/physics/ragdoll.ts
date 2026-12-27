import { RAGDOLL_POINTS, type BodyShape, type Impact, type SkierState, type TerrainSampler } from '../core/types';
import { ARM, CHEST, FallBody, FORE, HEAD, NB, PELVIS, POLE, SHANK, SKI, THIGH } from './fallbody';
import { ANKLE_BACK, ANKLE_UP, fromSeen, Shape, stance } from './fallpose';
import { GetUp } from './getup';
import type { Mesh } from './net';
import { Reflexes } from './reflexes';
import { clamp, mul, toMatrix } from './rotation';

/*
 * A fall from the last skiing pose to standing again: `FallBody` is the body with its joints, equipment and contacts,
 * `Reflexes` what the skier does about it, `GetUp` the way back onto the skis. This class starts them, keeps the time and
 * writes the state.
 */

const DEG = Math.PI / 180;
/** Step of the player and of skiers in the crowd, s. */
const FINE = 1 / 480, COARSE = 1 / 240;
/** Time between two looks at the terrain and two decisions of the skier, s. */
const LOOK = 1 / 120;
/** Fastest rotation that is taken over from skiing, rad/s. */
const WHIRL = 9;

/** Which body carries each ragdoll point. */
const OWNER = [HEAD, CHEST, PELVIS, CHEST, ARM, FORE, CHEST, ARM + 1, FORE + 1, PELVIS, THIGH, SHANK, PELVIS, THIGH + 1, SHANK + 1];

/** The skier after the slide, for whoever decides what happens next. */
export interface RestReport {
  /** The slide is over and the skier has come to; from now on they can get up. */
  still: boolean;
  /** Since when, s. */
  time: number;
  /** Skis that are still on the boots. */
  attached: [boolean, boolean];
  /** Middle of each ski: x, y, z, left then right, and its direction to the tip. */
  skis: Float64Array;
  headings: Float64Array;
}

export class Ragdoll {
  /** Cheaper setting for skiers in the crowd. */
  lite = false;
  readonly body = new FallBody();
  readonly mind = new Reflexes(this.body);
  readonly up = new GetUp();
  private readonly now = new Shape();
  private readonly pl = new Float64Array(RAGDOLL_POINTS * 3);
  private readonly ski = [3.4, 0.79, 0.71];
  private acc = 0;
  private look = 0;
  private age = 0;
  private still = 0;
  private ready = false;
  private seed = 1;
  /** Hardest load on the trunk in this fall, N. */
  private worst = 0;
  /** From the centre of mass of the drawn body to the one of the skiing model at the start; the reported one glides over. */
  private readonly drift = new Float64Array(3);
  private readonly com = new Float64Array(3);
  private readonly vel = new Float64Array(3);
  private readonly report: RestReport = { still: false, time: 0, attached: [true, true], skis: new Float64Array(6), headings: new Float64Array(6) };

  private readonly random = (): number => {
    this.seed = (Math.imul(this.seed, 48271) + 11) & 0x7fffffff;
    return this.seed / 0x7fffffff;
  };

  /**
   * `moment` is the angular momentum about the centre of mass, kg m2/s; `seen` the drawn pose, if there is one;
   * `ski` the mass and the reach of a ski in front of and behind the boot centre.
   */
  start(s: SkierState, terrain: TerrainSampler, moment: ArrayLike<number>, ski: ArrayLike<number>, seen: BodyShape | null, reason: string, hit: Impact | null): void {
    this.seed = (Math.abs(Math.floor(s.com.x * 977 + s.com.z * 1409 + s.time * 6007)) % 0x7ffffffe) + 1;
    for (let i = 0; i < 3; i++) this.random();
    for (let i = 0; i < 3; i++) this.ski[i] = ski[i];
    const { body, now: g, drift, com } = this;
    const drawn = seen !== null && fromSeen(g, s, seen);
    if (!drawn) stance(g, s, 37 * DEG, true, ski[0]);
    body.attach(g, ski);
    if (drawn && s.carry > 0 && seen.skis) for (let i = 0; i < 2; i++) body.unload(i, seen.skis, i * 12, s.com);
    this.centre();
    drift[0] = s.com.x - com[0];
    drift[1] = s.com.y - com[1];
    drift[2] = s.com.z - com[2];
    for (let i = 0; i < RAGDOLL_POINTS; i++) body.toLocal(OWNER[i], g.p, i * 3, this.pl, i * 3);
    this.launch(s, moment);
    body.settle(terrain);

    this.acc = this.look = this.age = this.still = this.worst = 0;
    this.ready = false;
    this.up.active = false;
    /* A caught edge holds sideways like a rail, the longer and harder the faster the ski; a lost one gives way. */
    const speed = Math.hypot(s.vel.x, s.vel.y, s.vel.z);
    body.bite = reason === 'edge' ? clamp(0.8 + 0.1 * speed, 1.4, 3.5) : reason === 'grip' ? 0.45 : 1;
    body.biteLeft = reason === 'edge' ? clamp(0.06 + 0.015 * speed, 0.1, 0.28) : 0.7;
    body.hook = 0;
    if (reason === 'edge') {
      /* The caught ski turns in under the body, to the side to which the skier leans. */
      const a = s.skis[0], b = s.skis[1];
      const lean = (s.com.x - (a.pos.x + b.pos.x) / 2) * a.right.x + (s.com.y - (a.pos.y + b.pos.y) / 2) * a.right.y + (s.com.z - (a.pos.z + b.pos.z) / 2) * a.right.z;
      const roll = a.edge + b.edge + lean;
      body.hook = Math.abs(roll) > 0.06 ? Math.sign(roll) : this.random() < 0.5 ? -1 : 1;
    }
    this.mind.start(reason, this.random);
    this.offset.fill(0);
    body.mesh = null;
    if (this.stopped(s, reason, hit)) {
      this.centre();
      body.settle(terrain);
    }
  }

  /** Puts something solid in the way. True if the body had to go back to the moment of the touch. */
  private stopped(s: SkierState, kind: string, hit: Impact | null, later = false): boolean {
    const { offset, back } = this, k = this.fade();
    back.fill(0);
    this.body.obstacle(s, kind, hit, this.random(), back, later);
    if (!back[0] && !back[2]) return false;
    /* The drawn body goes back smoothly. */
    for (let i = 0; i < 3; i++) offset[i] = offset[i] * k - back[i];
    this.since = 0;
    return true;
  }

  /** What is left of `offset`. */
  private fade(): number {
    return Math.exp(-((this.since / 0.06) ** 2));
  }
  /** From the body to the drawn one just after an impact, and the time since then. */
  private readonly offset = new Float64Array(3);
  private readonly back = new Float64Array(3);
  private since = 9;

  /** One rigid motion with the linear and angular momentum that the skier had. */
  private launch(s: SkierState, L: ArrayLike<number>): void {
    const { x, v, w, mass, inertia, rot: R } = this.body.tree, c = this.com;
    let xx = 0, yy = 0, zz = 0, xy = 0, xz = 0, yz = 0;
    for (let i = 0; i < NB; i++) {
      const m = mass[i], dx = x[i * 3] - c[0], dy = x[i * 3 + 1] - c[1], dz = x[i * 3 + 2] - c[2];
      xx += m * (dy * dy + dz * dz);
      yy += m * (dx * dx + dz * dz);
      zz += m * (dx * dx + dy * dy);
      xy -= m * dx * dy;
      xz -= m * dx * dz;
      yz -= m * dy * dz;
      for (let k = 0; k < 3; k++) {
        const e = inertia[i * 3 + k], o = i * 9 + k * 3;
        xx += e * R[o] * R[o];
        yy += e * R[o + 1] * R[o + 1];
        zz += e * R[o + 2] * R[o + 2];
        xy += e * R[o] * R[o + 1];
        xz += e * R[o] * R[o + 2];
        yz += e * R[o + 1] * R[o + 2];
      }
    }
    const a = yy * zz - yz * yz, b = xz * yz - xy * zz, d = xy * yz - xz * yy;
    const det = 1 / (xx * a + xy * b + xz * d);
    let wx = (a * L[0] + b * L[1] + d * L[2]) * det;
    let wy = (b * L[0] + (xx * zz - xz * xz) * L[1] + (xy * xz - xx * yz) * L[2]) * det;
    let wz = (d * L[0] + (xy * xz - xx * yz) * L[1] + (xx * yy - xy * xy) * L[2]) * det;
    const k = Math.min(1, WHIRL / Math.max(1e-6, Math.hypot(wx, wy, wz)));
    wx *= k;
    wy *= k;
    wz *= k;
    for (let i = 0; i < NB; i++) {
      const o = i * 3, dx = x[o] - c[0], dy = x[o + 1] - c[1], dz = x[o + 2] - c[2];
      v[o] = s.vel.x + wy * dz - wz * dy;
      v[o + 1] = s.vel.y + wz * dx - wx * dz;
      v[o + 2] = s.vel.z + wx * dy - wy * dx;
      w[o] = wx;
      w[o + 1] = wy;
      w[o + 2] = wz;
    }
  }

  /** The lying body slides against something solid; may be called in every step. Of several obstacles the nearest one counts. */
  meet(s: SkierState, kind: string, hit: Impact): void {
    if (!this.up.active) this.stopped(s, kind, hit, true);
  }

  /** Nothing fixed is near any more. */
  clear(): void {
    this.body.freed();
  }

  /** Safety net the body lies in; whoever steps the fall moves it along with the body. */
  get mesh(): Mesh | null {
    return this.body.mesh;
  }
  set mesh(m: Mesh | null) {
    this.body.mesh = m;
  }

  /** Runs the fall for dt seconds. True once the skier lies still and can get up. */
  step(dt: number, terrain: TerrainSampler): boolean {
    const { body, mind, vel } = this, h = this.lite ? COARSE : FINE;
    this.age += dt;
    this.since += dt;
    this.acc += dt;
    while (this.acc >= h) {
      this.acc -= h;
      this.look -= h;
      if (this.look < h * 0.5) {
        this.look += LOOK;
        body.sense(terrain);
        this.centre();
        mind.tick(LOOK, vel);
        body.skew = clamp(mind.down * 4 - 0.2, 0, 1);
      }
      body.sub(h);
      if (body.jolt > this.worst) this.worst = body.jolt;
    }
    this.centre();
    const v = Math.sqrt(vel[0] * vel[0] + vel[1] * vel[1] + vel[2] * vel[2]);
    this.still = v < 0.4 && (mind.down > 0.5 || (this.age > 1.2 && body.netted) || this.age > 6) ? this.still + dt : 0;
    /* After a hard fall the skier lies for a moment first. */
    this.ready = this.age > 0.5 && ((this.still > 0.22 + 0.9 * this.hurt && mind.daze <= 0) || (this.age > 14 && v < 3));
    return this.ready;
  }

  /** Centre of mass and its velocity; skis that came off do not count. */
  private centre(): void {
    const { com: c, vel: u } = this, { mass, x, v } = this.body.tree;
    let m = 0, a = 0, b = 0, d = 0, e = 0, f = 0, g = 0;
    for (let i = 0; i < NB; i++) {
      if (i >= SKI && i < POLE && !this.body.on[i - SKI]) continue;
      const k = mass[i], o = i * 3;
      m += k;
      a += k * x[o];
      b += k * x[o + 1];
      d += k * x[o + 2];
      e += k * v[o];
      f += k * v[o + 1];
      g += k * v[o + 2];
    }
    c[0] = a / m;
    c[1] = b / m;
    c[2] = d / m;
    u[0] = e / m;
    u[1] = f / m;
    u[2] = g / m;
  }

  get phase(): string {
    return this.up.active ? 'rise' : this.mind.phase;
  }

  /** How hard the fall was, 0..1. */
  get hurt(): number {
    return clamp((this.worst - 2500) / 9000, 0, 1);
  }

  /** Whether the skier lies still, and where the skis are. The object is reused. */
  get rest(): RestReport {
    const r = this.report, { x, rot: R } = this.body.tree;
    r.still = this.ready;
    r.time = this.still;
    for (let i = 0; i < 2; i++) {
      const b = SKI + i;
      r.attached[i] = this.body.on[i];
      for (let k = 0; k < 3; k++) {
        r.skis[i * 3 + k] = x[b * 3 + k];
        r.headings[i * 3 + k] = -R[b * 9 + 6 + k];
      }
    }
    return r;
  }

  /** Kinetic energy, J, and the height of the centre of mass, m, of everything that fell, and of a person who was hit. */
  energy(): { kinetic: number; height: number; mass: number } {
    const { tree, mass } = this.body;
    let e = this.body.struck, h = 0;
    for (let i = 0; i < NB; i++) {
      e += tree.kinetic(i);
      h += tree.mass[i] * tree.x[i * 3 + 1];
    }
    return { kinetic: e, height: h / mass, mass };
  }

  /** Angle of joint j (number of its lower body) out of its range, rad; 0 inside. For checks. */
  excess(j: number): number {
    return this.body.excess(j);
  }

  attached(i: number): boolean {
    return this.body.on[i];
  }

  /* ------------------------------------------------------------------ output */

  private put(s: SkierState, g: Shape): void {
    const f = (s.ragdollFrames ??= new Float32Array(45)), d = (s.ragdollPoles ??= new Float32Array(6));
    for (let i = 0; i < 45; i++) {
      s.ragdoll[i] = g.p[i];
      f[i] = g.f[i];
    }
    for (let i = 0; i < 6; i++) d[i] = g.d[i];
    for (let i = 0; i < 2; i++) {
      const k = s.skis[i], o = i * 9, m = g.kf;
      k.pos.x = g.k[i * 3];
      k.pos.y = g.k[i * 3 + 1];
      k.pos.z = g.k[i * 3 + 2];
      k.right.x = m[o];
      k.right.y = m[o + 1];
      k.right.z = m[o + 2];
      k.up.x = m[o + 3];
      k.up.y = m[o + 4];
      k.up.z = m[o + 5];
      k.fwd.x = -m[o + 6];
      k.fwd.y = -m[o + 7];
      k.fwd.z = -m[o + 8];
      k.load = k.slip = k.flex = 0;
      k.contact = false;
    }
    s.speed = Math.sqrt(s.vel.x * s.vel.x + s.vel.y * s.vel.y + s.vel.z * s.vel.z);
    s.g = s.curvature = s.airTime = 0;
  }

  /** Reads the pose of the bodies at the present moment into g. */
  private read(g: Shape): void {
    const { body, pl } = this, { x, q, v, w, rot: R } = body.tree, a = this.acc;
    for (let i = 0; i < RAGDOLL_POINTS; i++) {
      const b = OWNER[i], o = b * 3, r = b * 9, l = i * 3;
      const px = R[r] * pl[l] + R[r + 3] * pl[l + 1] + R[r + 6] * pl[l + 2], py = R[r + 1] * pl[l] + R[r + 4] * pl[l + 1] + R[r + 7] * pl[l + 2];
      const pz = R[r + 2] * pl[l] + R[r + 5] * pl[l + 1] + R[r + 8] * pl[l + 2];
      g.p[l] = x[o] + px + (v[o] + w[o + 1] * pz - w[o + 2] * py) * a;
      g.p[l + 1] = x[o + 1] + py + (v[o + 1] + w[o + 2] * px - w[o] * pz) * a;
      g.p[l + 2] = x[o + 2] + pz + (v[o + 2] + w[o] * py - w[o + 1] * px) * a;
    }
    for (let k = 0; k < 9; k++) {
      g.f[k] = R[PELVIS * 9 + k];
      g.f[9 + k] = R[CHEST * 9 + k];
      g.f[18 + k] = R[HEAD * 9 + k];
    }
    for (let i = 0; i < 2; i++) {
      const b = SKI + i, o = b * 3, r = b * 9;
      if (body.on[i]) for (let k = 0; k < 9; k++) g.f[27 + i * 9 + k] = R[r + k];
      else {
        mul(this.boot, 0, q, SHANK + i, body.lost, i, 1);
        toMatrix(this.boot, 0, g.f, 27 + i * 9);
      }
      for (let k = 0; k < 9; k++) g.kf[i * 9 + k] = R[r + k];
      for (let k = 0; k < 3; k++) {
        g.k[i * 3 + k] = x[o + k] - R[r + 3 + k] * 0.015 + v[o + k] * a;
        g.d[i * 3 + k] = -R[(POLE + i) * 9 + 3 + k];
      }
      /* The boot in the binding decides where a ski is that is still on. */
      if (body.on[i]) for (let k = 0; k < 3; k++) g.k[i * 3 + k] = g.p[(11 + i * 3) * 3 + k] - R[r + 3 + k] * ANKLE_UP - R[r + 6 + k] * ANKLE_BACK;
    }
    const e = this.fade();
    if (e < 1e-4) return;
    for (let i = 0; i < 45; i++) g.p[i] += this.offset[i % 3] * e;
    for (let i = 0; i < 6; i++) g.k[i] += this.offset[i % 3] * e;
  }
  private readonly boot = new Float64Array(4);

  write(s: SkierState): void {
    const { com, vel, drift, now } = this;
    if (this.up.active) {
      this.up.centre(now, s);
      s.vel.x = s.vel.y = s.vel.z = 0;
      this.put(s, now);
      return;
    }
    this.read(now);
    this.centre();
    s.vel.x = vel[0];
    s.vel.y = vel[1];
    s.vel.z = vel[2];
    const { offset } = this, a = this.acc, l = Math.exp(-((this.age / 0.25) ** 2)), e = this.fade();
    s.com.x = com[0] + vel[0] * a + drift[0] * l + offset[0] * e;
    s.com.y = com[1] + vel[1] * a + drift[1] * l + offset[1] * e;
    s.com.z = com[2] + vel[2] * a + drift[2] * l + offset[2] * e;
    this.put(s, now);
  }

  /* ------------------------------------------------------------------ getting up */

  /** Plans the way from lying to the stance of `s`, which already stands where the skier will ski on. */
  rise(s: SkierState, terrain: TerrainSampler): void {
    this.read(this.now);
    this.up.plan(this.now, s, terrain, this.ski, this.body.on, this.hurt, this.random);
  }

  /** True when the skier stands. */
  riseStep(dt: number, terrain: TerrainSampler): boolean {
    const done = this.up.step(dt, terrain, this.now);
    if (done) this.up.active = false;
    return done;
  }
}
