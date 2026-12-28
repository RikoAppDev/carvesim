import type { LiftSystem, StationZone } from '../lifts';
import { chairWidth, GONDOLA, TRAIN, TRAM, type CabinShape } from '../lifts/carriers';
import { newPose, railAt, type CarrierPose } from '../lifts/loop';
import { GONDOLA_HALL, REF_GAUGE, TRAM_HALL } from '../lifts/structures';
import type { Obstacles } from './obstacles';

/** Hides whatever is behind it. Poles and rails do not: they cover a hand's breadth of a body. */
export const HIDES = 1;
/** Mesh of a net, which can be made to thin out. */
export const NET = 2;
/** Round ends, half as wide as the shape. */
export const ROUND = 4;
/** Frame of a chair: he is seen through it, but a view past it is better. */
export const FRAME = 8;

/** Values per shape: centre, axis, half length along it, half width, lower and upper end in the world, flags. */
const S = 9;
/** Bodies thinner than this that are no longer than this are poles, m. */
const THIN = 0.1;
/** Way after which the fixed shapes are looked up again, m. */
const STEP = 2;
/** Moments for which the carriers of lifts are known: now and so many seconds later. */
export const SOON = [0, 0.4, 0.8] as const;
/** The own carrier is reckoned with so much earlier: the camera needs that time to come round it, s. */
const EARLY = 0.8;
/** Time after which the carriers near a station are looked up again, s. */
const AGE = 1;
/** Distance from a station within which its carriers matter, m. */
const STATION = 42;

/** Upright boxes and capsules, in one array that is filled anew without allocating. */
export class Shapes {
  n = 0;
  v = new Float64Array(256 * S);

  /** An upright wall between two points with round ends. */
  bar(x0: number, z0: number, x1: number, z1: number, r: number, y0: number, y1: number, flags: number): void {
    const l = Math.hypot(x1 - x0, z1 - z0);
    this.put((x0 + x1) / 2, (z0 + z1) / 2, l > 0 ? (x1 - x0) / l : 1, l > 0 ? (z1 - z0) / l : 0, l / 2, r, y0, y1, flags | ROUND);
  }

  put(x: number, z: number, ux: number, uz: number, a: number, b: number, y0: number, y1: number, flags: number): void {
    let o = this.n * S;
    if (o + S > this.v.length) {
      const more = new Float64Array(this.v.length * 2);
      more.set(this.v);
      this.v = more;
    }
    const v = this.v;
    v[o++] = x;
    v[o++] = z;
    v[o++] = ux;
    v[o++] = uz;
    v[o++] = a;
    v[o++] = b;
    v[o++] = y0;
    v[o++] = y1;
    v[o] = flags;
    this.n++;
  }
}

/** Shares of the way at which `through` goes in and out. */
const cross = new Float64Array(2);
/** Start, way and radius of the ball that `through` follows. In an array, because numbers handed on from call to call become garbage. */
const ray = new Float64Array(7);

function aim(ax: number, ay: number, az: number, bx: number, by: number, bz: number): void {
  ray[0] = ax;
  ray[1] = ay;
  ray[2] = az;
  ray[3] = bx - ax;
  ray[4] = by - ay;
  ray[5] = bz - az;
}

/** Way of the ball of `ray` through shape `o`; false when it passes by. */
function through(v: Float64Array, o: number): boolean {
  const r = ray[6];
  const ax = ray[0];
  const ay = ray[1];
  const az = ray[2];
  const dx = ray[3];
  const dy = ray[4];
  const dz = ray[5];
  const y0 = v[o + 6] - r;
  const y1 = v[o + 7] + r;
  let t0 = 0;
  let t1 = 1;
  if (dy > 1e-9 || dy < -1e-9) {
    const p = (y0 - ay) / dy;
    const q = (y1 - ay) / dy;
    t0 = Math.max(0, Math.min(p, q));
    t1 = Math.min(1, Math.max(p, q));
    if (t0 >= t1) return false;
  } else if (ay <= y0 || ay >= y1) return false;
  const rx = ax - v[o];
  const rz = az - v[o + 1];
  const ux = v[o + 2];
  const uz = v[o + 3];
  const p = rx * ux + rz * uz;
  const q = rz * ux - rx * uz;
  const dp = dx * ux + dz * uz;
  const dq = dz * ux - dx * uz;
  const a = v[o + 4];
  const b = v[o + 5] + r;
  const round = v[o + 8] & ROUND;
  const long = a + (round ? b : r);
  if ((p > long && p + dp > long) || (p < -long && p + dp < -long) || (q > b && q + dq > b) || (q < -b && q + dq < -b)) return false;
  let lo = Infinity;
  let hi = -Infinity;
  /* the straight part */
  const e = round ? a : a + r;
  let s0 = -Infinity;
  let s1 = Infinity;
  if (dp > 1e-9 || dp < -1e-9) {
    s0 = Math.min((-e - p) / dp, (e - p) / dp);
    s1 = Math.max((-e - p) / dp, (e - p) / dp);
  } else if (p < -e || p > e) s1 = -Infinity;
  if (dq > 1e-9 || dq < -1e-9) {
    s0 = Math.max(s0, Math.min((-b - q) / dq, (b - q) / dq));
    s1 = Math.min(s1, Math.max((-b - q) / dq, (b - q) / dq));
  } else if (q < -b || q > b) s1 = -Infinity;
  if (s0 < s1) {
    lo = s0;
    hi = s1;
  }
  if (round) {
    const l = dp * dp + dq * dq;
    for (let k = a > 0 ? -1 : 1; k <= 1; k += 2) {
      const f = p - k * a;
      const c = f * f + q * q - b * b;
      if (l < 1e-12) {
        if (c >= 0) continue;
        lo = -Infinity;
        hi = Infinity;
        break;
      }
      const h = f * dp + q * dq;
      const w = h * h - l * c;
      if (w <= 0) continue;
      const root = Math.sqrt(w);
      lo = Math.min(lo, (-h - root) / l);
      hi = Math.max(hi, (-h + root) / l);
    }
  }
  cross[0] = Math.max(t0, lo);
  cross[1] = Math.min(t1, hi);
  return cross[0] < cross[1];
}

/** Distance of a point from a shape, 0 inside. */
function apart(v: Float64Array, o: number, x: number, y: number, z: number): number {
  const rx = x - v[o];
  const rz = z - v[o + 1];
  const p = Math.max(0, Math.abs(rx * v[o + 2] + rz * v[o + 3]) - v[o + 4]);
  const q = Math.abs(rz * v[o + 2] - rx * v[o + 3]);
  const flat = v[o + 8] & ROUND ? Math.max(0, Math.hypot(p, q) - v[o + 5]) : Math.hypot(p, Math.max(0, q - v[o + 5]));
  return Math.hypot(flat, Math.max(0, v[o + 6] - y, y - v[o + 7]));
}

/**
 * Everything that can stand between the camera and the skier or that the camera can run into: trunks, buildings, furniture, nets with
 * the bulge that a body has pressed into them, stations, boards and the carriers of lifts, where they are now and where they will be.
 */
export class Occluders {
  private readonly still = new Shapes();
  private readonly nets = new Shapes();
  private readonly moving = SOON.map(() => new Shapes());
  private readonly pose: CarrierPose = newPose();
  private readonly rail = { x: 0, y: 0, z: 0 };
  private readonly rail2 = { x: 0, y: 0, z: 0 };
  private x = NaN;
  private z = NaN;
  private reach = 0;
  private course = -1;
  /** Carriers near a station, as pairs of lift and carrier, and the time for which they were looked up. */
  private readonly close = new Int16Array(256);
  private closeN = 0;
  private listed = -1;
  private lookups = 0;
  private readonly clocks = new Float64Array(256);

  constructor(
    private readonly obstacles: Obstacles,
    private readonly lifts: Pick<LiftSystem, 'lifts' | 'boards'>,
    private readonly height: (x: number, z: number) => number,
  ) {}

  /** Number of shapes that are looked at now. */
  get count(): number {
    return this.still.n + this.nets.n + this.moving[0].n;
  }

  /**
   * Looks up what is near a skier who moves with vx, vz. `leaves`: seconds until he gets off his carrier, which is no obstacle
   * before; 0 when he sits on none.
   */
  gather(x: number, z: number, reach: number, leaves = 0, vx = 0, vz = 0): void {
    const { obstacles } = this;
    if (!(Math.abs(x - this.x) < STEP && Math.abs(z - this.z) < STEP) || reach > this.reach || obstacles.course !== this.course) {
      this.lookups++;
      this.x = x;
      this.z = z;
      this.reach = reach;
      this.course = obstacles.course;
      this.still.n = 0;
      obstacles.shapes(x, z, reach + STEP, this.height, this.still);
      this.stations(x, z, reach + STEP);
    }
    this.nets.n = 0;
    obstacles.meshes(x, z, reach, this.nets);
    this.carriers(x, z, reach, leaves, vx, vz);
  }

  /**
   * Free share of the way of a ball from a to b, `when` counts through `SOON`. A ball that starts against something may leave it.
   * Without `nets` it passes through them.
   */
  free(ax: number, ay: number, az: number, bx: number, by: number, bz: number, r: number, when = 0, nets = true): number {
    aim(ax, ay, az, bx, by, bz);
    let t = this.first(this.still, r, 1);
    if (nets) t = this.first(this.nets, r, t);
    return this.first(this.moving[when], r, t);
  }

  private first(s: Shapes, r: number, t: number): number {
    const { v } = s;
    ray[6] = r;
    for (let k = 0, o = 0; k < s.n; k++, o += S) {
      if (!(v[o + 8] & (HIDES | FRAME)) || !through(v, o) || cross[0] >= t) continue;
      /* He leans against it: what counts is whether the middle of the ball goes through. */
      if (cross[0] <= 0) {
        ray[6] = 0;
        const past = !through(v, o) || (cross[0] <= 0 && cross[1] < 0.12) || cross[0] >= t;
        ray[6] = r;
        if (past) continue;
      }
      t = cross[0];
    }
    return t;
  }

  /** Distance of a point from the nearest solid or net, up to `most`, m; 0 inside. */
  gap(x: number, y: number, z: number, most: number): number {
    return this.nearest(this.moving[0], x, y, z, this.nearest(this.nets, x, y, z, this.nearest(this.still, x, y, z, most)));
  }

  /** Moves a point sideways until it is `r` away from everything. */
  keepOff(p: { x: number; y: number; z: number }, r: number): void {
    this.shove(this.still, p, r);
    this.shove(this.nets, p, r);
    this.shove(this.moving[0], p, r);
  }

  private shove(s: Shapes, e: { x: number; y: number; z: number }, r: number): void {
    const { v } = s;
    for (let k = 0, o = 0; k < s.n; k++, o += S) {
      if (apart(v, o, e.x, e.y, e.z) >= r) continue;
      const rx = e.x - v[o];
      const rz = e.z - v[o + 1];
      const ux = v[o + 2];
      const uz = v[o + 3];
      const p = rx * ux + rz * uz;
      const q = rz * ux - rx * uz;
      const a = v[o + 4];
      const round = v[o + 8] & ROUND;
      const side = q < 0 ? -1 : 1;
      const high = Math.max(0, v[o + 6] - e.y, e.y - v[o + 7]);
      const away = Math.sqrt(r * r - high * high) + (round ? v[o + 5] : 0);
      /* From the nearest point of the axis or of the box. */
      const np = Math.max(-a, Math.min(a, p));
      const nq = round ? 0 : Math.max(-v[o + 5], Math.min(v[o + 5], q));
      const d = Math.hypot(p - np, q - nq);
      const tp = d > 1e-6 ? np + ((p - np) / d) * away : p;
      const tq = d > 1e-6 ? nq + ((q - nq) / d) * away : side * (v[o + 5] + (round ? r : away));
      e.x += (tp - p) * ux - (tq - q) * uz;
      e.z += (tp - p) * uz + (tq - q) * ux;
    }
  }

  private nearest(s: Shapes, x: number, y: number, z: number, d: number): number {
    for (let k = 0, o = 0; k < s.n; k++, o += S) d = Math.min(d, apart(s.v, o, x, y, z));
    return d;
  }

  /** True when a net or something solid lies between a point of the body and the camera; what touches the body does not count. */
  hidden(px: number, py: number, pz: number, ex: number, ey: number, ez: number, nets = true): boolean {
    aim(px, py, pz, ex, ey, ez);
    const own = 0.15 / Math.hypot(ray[3], ray[4], ray[5]);
    return this.between(this.still, 0, own) || this.between(this.moving[0], 0, own) || (nets && this.between(this.nets, 0, own));
  }

  /** True when a net lies near the line from the body to the camera. */
  meshed(px: number, py: number, pz: number, ex: number, ey: number, ez: number): boolean {
    aim(px, py, pz, ex, ey, ez);
    return this.between(this.nets, 0.35, 0.02);
  }

  private between(s: Shapes, r: number, own: number): boolean {
    ray[6] = r;
    for (let k = 0, o = 0; k < s.n; k++, o += S) if (s.v[o + 8] & HIDES && through(s.v, o) && cross[1] > own) return true;
    return false;
  }

  /** Housings, halls, platforms and boards of the stations. */
  private stations(x: number, z: number, reach: number): void {
    const s = this.still;
    for (const b of this.lifts.boards) {
      if (Math.abs(b.x - x) > reach || Math.abs(b.z - z) > reach) continue;
      const y = this.height(b.x, b.z);
      s.put(b.x, b.z, b.hx, b.hz, 0.04, 0.87, y + 1.35, y + 2.2, HIDES);
    }
    for (const l of this.lifts.lifts)
      for (const q of [l.bottom, l.top]) {
        if (Math.abs(q.x - x) > reach + STATION || Math.abs(q.z - z) > reach + STATION) continue;
        if (l.rail) {
          const at = q.top ? l.rail.length - 19 : 19;
          railAt(l.rail, at, this.rail);
          railAt(l.rail, at + (q.top ? -5 : 5), this.rail2);
          const k = Math.hypot(this.rail2.x - this.rail.x, this.rail2.z - this.rail.z) || 1;
          this.platform((this.rail2.x - this.rail.x) / k, (this.rail2.z - this.rail.z) / k, q.top ? -1 : 1);
        } else if (l.profile) this.station(q, q.top ? l.profile.y1 : l.profile.y0);
      }
  }

  /** Part of a station: from..to along the line, `side` metres off its middle, `half` wide. */
  private part(q: StationZone, from: number, to: number, side: number, half: number, y0: number, y1: number): void {
    const a = (from + to) / 2;
    this.still.put(q.x + q.dx * a - q.dz * side, q.z + q.dz * a + q.dx * side, q.dx, q.dz, Math.abs(to - from) / 2, half, y0, y1, HIDES);
  }

  private station(q: StationZone, y: number): void {
    const { spec, enclosed } = q;
    const up = y + spec.railUp;
    const wheel = REF_GAUGE / 2;
    if (enclosed) {
      const h = spec.type === 'cable_car' ? TRAM_HALL : GONDOLA_HALL;
      this.part(q, -h.z1 - 1.4, -h.z0 + 1.4, 0, h.w + 1.3, y + h.h - 0.1, y + h.h + 1);
      this.part(q, -h.z0 - 0.3, -h.z0, 0, h.w, y + h.front, y + h.h);
      for (const e of [-1, 1]) this.part(q, -h.open[1], -h.open[0], e * (h.w - 0.15), 0.15, y + h.openH, y + h.h);
      if (spec.type === 'gondola') this.part(q, -2.5, 20.5, 0, 3.8, up + 0.2, up + 1.2);
    } else if (spec.type === 'drag_lift') this.part(q, -0.85, 0.85, 0, 0.48, up + 0.24, up + 1.2);
    else if (spec.detachable) {
      const wide = spec.type === 'chair_lift' ? spec.gauge / REF_GAUGE : 1;
      this.part(q, -wheel - 2.3, spec.terminal + 0.55, 0, (wheel + 1.25) * wide, up + 0.04, up + 3.15);
    } else this.part(q, -1.8, 2, 0, 0.95, up + 0.5, up + 2.25);
  }

  /** Platform of a railway beside its track, with roof, columns and waiting room. */
  private platform(dx: number, dz: number, side: 1 | -1): void {
    const { rail, still } = this;
    const y = rail.y + 0.95;
    const put = (along: number, off: number, a: number, b: number, y0: number, y1: number) =>
      still.put(rail.x + dx * along - dz * off * side, rail.z + dz * along + dx * off * side, dx, dz, a, b, y + y0, y + y1, HIDES);
    put(0, 4.35, 20, 2.8, -3.2, 0);
    put(0, 4.35, 18.8, 3.1, 3.44, 4.3);
    put(-6 * side, 6.2, 4.5, 0.85, 0, 2.64);
    for (let i = 0; i < 7; i++) put(-17 + (34 * i) / 6, 4.95, 0.13, 0.13, 0, 3.5);
  }

  private carriers(x: number, z: number, reach: number, leaves: number, vx: number, vz: number): void {
    const { moving, pose } = this;
    for (let i = 0; i < moving.length; i++) moving[i].n = 0;
    this.list(x, z, reach);
    for (let c = 0; c < this.closeN; c += 2) {
      const l = this.lifts.lifts[this.close[c]];
      const k = this.close[c + 1];
      const { loop, shuttle } = l;
      const { type } = l.lift;
      const own = leaves > 0 && k === l.rider;
      for (let i = 0; i < SOON.length; i++) {
        if (own && (i === 0 || leaves > SOON[i] + EARLY)) continue;
        const t = l.clock + SOON[i] * l.drive.rate;
        if (loop) loop.at(t + k * loop.headway, pose);
        else shuttle!.at(t, k as 0 | 1, pose);
        if (Math.max(Math.abs(pose.x - x), Math.abs(pose.z - z)) > reach + 8) continue;
        /* From inside a cabin one is seen through its windows. */
        if (type !== 'chair_lift' && this.within(type === 'gondola' ? GONDOLA : type === 'cable_car' ? TRAM : TRAIN, x + vx * SOON[i], z + vz * SOON[i])) continue;
        if (type === 'chair_lift') this.chair(moving[i], chairWidth(l.lift.seats) / 2, l.bottom.spec.bubble);
        else this.cabin(moving[i], type === 'gondola' ? GONDOLA : type === 'cable_car' ? TRAM : TRAIN);
      }
    }
  }

  /** Looks up which carriers can come near: anew when the skier or a lift has gone on by a little. */
  private list(x: number, z: number, reach: number): void {
    const { lifts } = this.lifts;
    const { clocks, close, pose } = this;
    let old = this.listed !== this.lookups;
    for (let i = 0; i < lifts.length && !old; i++) old = Math.abs(lifts[i].clock - clocks[i]) > AGE;
    if (!old) return;
    this.listed = this.lookups;
    this.closeN = 0;
    for (let i = 0; i < lifts.length; i++) {
      const l = lifts[i];
      clocks[i] = l.clock;
      if ((!l.loop && !l.shuttle) || l.lift.type === 'drag_lift') continue;
      if (Math.hypot(x - l.top.x, z - l.top.z) > STATION && Math.hypot(x - l.bottom.x, z - l.bottom.z) > STATION) continue;
      const n = l.loop ? l.loop.count : 2;
      for (let k = 0; k < n && this.closeN < close.length; k++) {
        if (l.loop) l.loop.at(l.clock + k * l.loop.headway, pose);
        else l.shuttle!.at(l.clock, k as 0 | 1, pose);
        /* Nothing moves by more than its speed. */
        if (Math.max(Math.abs(pose.x - x), Math.abs(pose.z - z)) > reach + STEP + 8 + Math.abs(pose.speed) * (AGE + 0.8) + 6) continue;
        close[this.closeN++] = i;
        close[this.closeN++] = k;
      }
    }
  }

  private within(c: CabinShape, x: number, z: number): boolean {
    const p = this.pose;
    const dx = x - p.x;
    const dz = z - p.z;
    return Math.abs(dx * p.hx + dz * p.hz) < c.b + 0.1 && Math.abs(dz * p.hx - dx * p.hz) < c.a + 0.1;
  }

  private chair(s: Shapes, half: number, bubble: boolean): void {
    const p = this.pose;
    const y = p.y - 3;
    this.slab(s, half, -0.43, -0.28, y - 0.1, y + (bubble ? 0.76 : 0.6), HIDES);
    this.slab(s, half, -0.28, 0.27, y - 0.1, y + 0.03, HIDES);
    this.slab(s, half, -0.47, bubble ? 0.75 : 0.3, y - 0.15, y + 1.45, FRAME);
  }

  /** Part of a chair over its whole width, from..to along the line. */
  private slab(s: Shapes, half: number, from: number, to: number, y0: number, y1: number, flags: number): void {
    const p = this.pose;
    const a = (from + to) / 2;
    s.put(p.x + p.hx * a, p.z + p.hz * a, p.hx, p.hz, (to - from) / 2, half + 0.06, y0, y1, flags);
  }

  private cabin(s: Shapes, c: CabinShape): void {
    const p = this.pose;
    const y = p.y + c.floor;
    s.put(p.x, p.z, p.hx, p.hz, c.b, c.a, y - 0.2, y + c.h, HIDES);
  }
}

/** Flags of a body by its size. */
export const flagsOf = (length: number, half: number): number => (half < THIN && length < 0.3 ? 0 : HIDES);
