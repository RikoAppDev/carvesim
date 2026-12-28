import type { ControlInput, Gait, SurfaceSample, TerrainSampler } from '../core/types';
import { G } from './params';

/*
 * Standing and stepping on skis. A foot either stands where it was put or swings to its next place; the pair of places
 * the skier is heading for is moved by the keys at the start of a step. One ski always holds.
 */

const RAD = Math.PI / 180;
/** Boots side by side, m. */
const NARROW = 0.3;
/** On a steep slope the skis lie closer, so that the upper leg need not fold, and the upper one goes ahead, m. */
const CLOSE = 0.2;
const AHEAD = 0.1;
/** Distance from the boot to the points about which the skis are stepped round: behind it near the tails, ahead near the tips, m. */
const TAIL = -0.66;
const TIP = 0.72;
/** Pull along the skis that static friction and the poles hold, m/s2. */
const HOLD = 0.75;
/** Climb along the skis from which W means herringbone steps, sine. */
const CLIMB = Math.sin(5.5 * RAD);
/** Speed of a sideslip, m/s, and how quickly it builds up and dies away when the edges grip, m/s2. */
const SLIP = 1.25;
const SLIP_ON = 1.4;
const SLIP_OFF = 5;
/** Slope on which the herringbone ends, rad. */
const STEEP = 26 * RAD;

const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);
const sat = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const ease = (t: number) => t * t * (3 - 2 * t);
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
/** Angle of each ski from the line of ascent that rises by `rise` degrees, rad. */
const vee = (rise: number) => Math.min(38, 8 + 1.7 * rise) * RAD;
/** Length of a ski behind the boot, m. */
const REAR = 0.78;
/** Distance of the boots at which the tails of skis with open tips do not cross, one foot being `ahead` of the other, m. */
const apart = (open: number, ahead: number) => Math.max(NARROW, 0.1 + 2 * REAR * Math.sin(open) - ahead * Math.tan(open));

/** Place of a boot: position in plan view, heading, height above the snow and wanted edge angle. */
export interface Place {
  x: number;
  z: number;
  h: number;
  lift: number;
  edge: number;
}
const place = (): Place => ({ x: 0, z: 0, h: 0, lift: 0, edge: 0 });

type Move = 'none' | 'side' | 'turn' | 'back' | 'herringbone' | 'settle';

export class Stepper {
  active = false;
  readonly feet: [Place, Place] = [place(), place()];
  /** Share of the weight on the right foot. */
  share = 0.5;
  /** Foot in the air, -1 while both stand. */
  swinging = -1;
  readonly gait: Gait = { kind: 'none', phase: 0, side: 0, speed: 0 };
  /** Pull along the skis that the loose snow holds on top of friction, m/s2. */
  stuck = 0;
  /** Speed down the hill across the skis, m/s: a skier who stands across the slope lets go of the edges. */
  slide = 0;
  /** That speed in the world, m/s. */
  readonly slip = { x: 0, y: 0, z: 0 };

  /** The pair of places the steps lead to. */
  private gx = 0;
  private gz = 0;
  private gh = 0;
  private open = 0;
  private wide = NARROW;

  private move: Move = 'none';
  private u = 0;
  private half = 0.5;
  private high = 0.08;
  private second = false;
  /** Foot of the last step. */
  private last = 0;
  private side = 0;
  /** What is left of the slide with which the skier came to a stand, m/s. */
  private sx = 0;
  private sz = 0;
  private readonly from: Place = place();
  private readonly to: Place = place();

  /** The skis still lie as the skier came to rest on them. */
  private arrived = false;
  /** The wedge key counts for a sideslip once it was released at rest. */
  private slipReady = false;
  private wasBack = true;
  private backing = false;
  private turnReady = false;
  /** Time at rest with a steering key and no brake, s. */
  private asked = 0;
  private readonly n: SurfaceSample = { h: 0, nx: 0, ny: 1, nz: 0 };
  /** Ski direction and its right-hand normal in the snow surface at the last `frame` call. */
  private fx = 0;
  private fy = 0;
  private fz = 0;
  private rx = 0;
  private ry = 0;
  private rz = 0;

  constructor(private readonly terrain: TerrainSampler) {}

  private frame(x: number, z: number, h: number): void {
    const n = this.terrain.surface(x, z, this.n);
    const s = Math.sin(h), c = -Math.cos(h);
    const y = -(s * n.nx + c * n.nz) / n.ny;
    const l = 1 / Math.sqrt(1 + y * y);
    this.fx = s * l;
    this.fy = y * l;
    this.fz = c * l;
    this.rx = this.fy * n.nz - this.fz * n.ny;
    this.ry = this.fz * n.nx - this.fx * n.nz;
    this.rz = this.fx * n.ny - this.fy * n.nx;
  }

  /** Whether a skier at rest would stay where he is without a key. A wedge holds on gentle slopes. */
  holds(x: number, z: number, h: number, wedge: number, margin = 1): boolean {
    this.frame(x, z, h);
    return this.n.ny > 0.64 && -G * this.fy < margin * (HOLD + this.stuck + 2 * sat((wedge - 0.4) / 0.4));
  }

  /**
   * Keys held since skiing mean nothing until they are pressed again, unless they point the skis back to the valley or
   * are held on. For a skier who was just placed here (`fresh`) every key counts at once.
   */
  begin(l: Readonly<Place>, r: Readonly<Place>, vx: number, vz: number, input: ControlInput, fresh = false): void {
    this.active = true;
    Object.assign(this.feet[0], l);
    Object.assign(this.feet[1], r);
    this.feet[0].lift = this.feet[1].lift = 0;
    this.gx = (l.x + r.x) / 2;
    this.gz = (l.z + r.z) / 2;
    this.gh = l.h + wrap(r.h - l.h) / 2;
    this.open = 0;
    this.wide = NARROW;
    this.share = 0.5;
    this.swinging = -1;
    this.last = 0;
    this.sx = vx;
    this.sz = vz;
    this.move = 'none';
    this.second = false;
    this.wasBack = input.back && !fresh;
    this.backing = false;
    this.slipReady = fresh;
    this.arrived = !fresh;
    this.halt();
    this.turnReady = fresh;
    this.asked = 0;
    this.rest();
  }

  private halt(): void {
    this.slide = this.slip.x = this.slip.y = this.slip.z = 0;
  }

  end(): void {
    this.active = false;
    this.halt();
    this.swinging = -1;
    this.rest();
  }

  private rest(): void {
    const g = this.gait;
    g.kind = 'none';
    g.phase = g.side = g.speed = 0;
  }

  /** Displaces the whole stance, for instance when an obstacle pushes. */
  shift(dx: number, dz: number): void {
    for (const p of [this.feet[0], this.feet[1], this.from, this.to]) {
      p.x += dx;
      p.z += dz;
    }
    this.gx += dx;
    this.gz += dz;
  }

  /** Skis across the hill slip sideways while the wedge key is held: the ankles flatten them until the edges let go. */
  private sideslip(dt: number, input: ControlInput, steer: number, loose: number): void {
    if (input.wedge < 0.3) this.slipReady = true;
    this.frame(this.gx, this.gz, this.gh);
    const n = this.n, s = Math.hypot(n.nx, n.nz);
    /* The skis lie within 40 degrees of the contour line, on a slope of at least 3.5 degrees. */
    const across = s > 0.06 && n.ny > 0.64 && Math.abs(this.ry) > 0.77 * s;
    const go = across && this.slipReady && this.swinging < 0 && !this.second && !input.back && input.brake < 0.3 && Math.abs(steer) < 0.3;
    const want = go ? SLIP * sat((input.wedge - 0.25) / 0.75) * (1 - 0.75 * sat(loose / 0.35)) : 0;
    this.slide += clamp(want - this.slide, -SLIP_OFF * dt, SLIP_ON * dt);
    if (this.slide <= 0 || s < 1e-6) {
      this.halt();
      return;
    }
    this.slip.x = (this.slide * n.ny * n.nx) / s;
    this.slip.y = -this.slide * s;
    this.slip.z = (this.slide * n.ny * n.nz) / s;
    this.shift(this.slip.x * dt, this.slip.z * dt);
  }

  /**
   * Advances the steps. Returns false when the skier starts to glide: he pushes off with the poles, or stands on skis
   * that point down the hill without a key that keeps him stepping. A jump waits until both feet are on the snow.
   */
  step(dt: number, input: ControlInput, steer: number, wedge: number, loose: number, jump = input.jump): boolean {
    if (!input.back) this.backing = false;
    else if (!this.wasBack) this.backing = true;
    this.wasBack = input.back;
    this.asked = input.brake < 0.3 && wedge < 0.3 ? this.asked + dt : 0;
    if (Math.abs(steer) < 0.15) this.turnReady = true;
    else if (!this.turnReady && this.asked > 0.4) {
      this.frame(this.gx, this.gz, this.gh);
      const off = wrap(this.gh - Math.atan2(this.n.nx, -this.n.nz));
      if (this.asked > 1.5 || (this.n.ny < 0.9986 && off * steer < 0)) this.turnReady = true;
    }

    if (this.sx !== 0 || this.sz !== 0) {
      this.shift(this.sx * dt, this.sz * dt);
      const k = Math.exp(-dt / 0.09);
      this.sx = Math.abs(this.sx) < 0.004 ? 0 : this.sx * k;
      this.sz = Math.abs(this.sz) < 0.004 ? 0 : this.sz * k;
    }
    if (this.swinging >= 0) this.fly(dt);
    this.sideslip(dt, input, steer, loose);
    if (this.slide > 0) wedge = 0;
    if (this.swinging < 0 && (this.slide < 0.05 || input.push || jump)) {
      const next = jump ? null : this.choose(input, steer, wedge);
      if (next === null) return false;
      this.start(next, steer, wedge, loose);
    }
    for (let i = 0; i < 2; i++) this.edge(i, wedge);
    /* The weight goes to the standing foot before the other one leaves the snow. */
    const want = this.swinging < 0 ? 0.5 : this.u > 0.86 ? 0.5 : this.swinging === 0 ? 0.96 : 0.04;
    this.share += (want - this.share) * Math.min(1, dt / 0.08);
    return true;
  }

  private choose(input: ControlInput, steer: number, wedge: number): Move | null {
    this.frame(this.gx, this.gz, this.gh);
    const slope = Math.acos(Math.min(1, this.n.ny));
    const climb = this.fy;
    const turn = this.turnReady && Math.abs(steer) > 0.3;
    /* The second foot always follows the first. */
    if (this.second) return this.move;
    if (input.push) return climb < CLIMB ? null : slope < STEEP ? 'herringbone' : 'settle';
    /* Skis that were stepped round towards the valley run off by themselves, unless the brake holds them. */
    if (turn) return input.brake < 0.3 && !this.holds(this.gx, this.gz, this.gh, wedge) ? null : 'turn';
    if (this.backing || (input.brake > 0.5 && !this.holds(this.gx, this.gz, this.gh, wedge))) {
      if (slope < 3 * RAD) return this.backing ? 'back' : 'settle';
      const off = Math.abs(wrap(this.gh - Math.atan2(this.n.nx, -this.n.nz)));
      if (off < 55 * RAD) return 'turn';
      return !this.backing ? 'settle' : off > 125 * RAD ? 'back' : 'side';
    }
    return this.holds(this.gx, this.gz, this.gh, wedge) ? 'settle' : null;
  }

  private start(move: Move, steer: number, wedge: number, loose: number): void {
    const soft = sat(loose / 0.35);
    this.frame(this.gx, this.gz, this.gh);
    const slope = Math.acos(Math.min(1, this.n.ny));
    const { fx, fy, fz, rx, ry, rz } = this;
    this.high = 0.07 + 0.5 * Math.min(0.3, loose);
    let foot = this.last;

    if (move === 'settle') {
      /* Standing: skis parallel, in the wedge that is held, or with the tips apart when they point up the hill. */
      const rise = Math.asin(clamp(fy, -1, 1)) / RAD;
      this.open = rise > 4 ? vee(rise) : -0.48 * wedge;
      this.wide = rise > 4 ? apart(this.open, 0) : NARROW + (CLOSE - NARROW) * this.steep() * (1 - wedge) + 0.6 * wedge;
      const away = (i: number) => {
        this.goal(i);
        const p = this.feet[i], t = this.to;
        return Math.hypot(p.x - t.x, p.z - t.z) + 0.5 * Math.abs(wrap(p.h - t.h));
      };
      const l = away(0), r = away(1);
      this.second = false;
      /* Skis that lie a little wide after a stop stay where they are; only a steep slope asks for the closer stance. */
      if (Math.max(l, r) < 0.07 + (this.arrived ? 0.06 * (1 - sat((slope / RAD - 16) / 8)) : 0)) {
        this.move = 'none';
        this.rest();
        return;
      }
      this.arrived = false;
      if (this.move === 'none') this.gait.kind = 'turn';
      this.half = 0.32;
      this.launch(l > r ? 0 : 1);
      return;
    }

    const down = Math.atan2(this.n.nx, -this.n.nz);
    if (move === 'turn') {
      if (!this.second) {
        const key = this.turnReady && Math.abs(steer) > 0.3 ? Math.sign(steer) : 0;
        const off = wrap(this.gh - down);
        this.side = key || Math.sign(off) || 1;
        this.half = 0.25 * (1 + 0.3 * soft);
        const angle = (27 * RAD) * (key ? Math.min(1, Math.abs(steer)) : 1);
        /* Towards the valley the tails are stepped up and the tips stay, so that the skis brake; otherwise the tips open. */
        const about = slope > 4 * RAD && Math.cos(off + this.side * angle) > Math.cos(off) ? TIP : TAIL;
        const qx = this.gx + fx * about, qz = this.gz + fz * about;
        this.gh += this.side * angle;
        this.frame(qx, qz, this.gh);
        this.gx = qx - this.fx * about;
        this.gz = qz - this.fz * about;
        this.open = 0;
        this.wide = NARROW;
        foot = (this.side > 0) === (about === TAIL) ? 1 : 0;
      } else foot = 1 - foot;
      this.second = !this.second;
      this.gait.speed = 0;
    } else if (move === 'side') {
      if (!this.second) {
        const up = ry >= 0 ? 1 : -1;
        this.side = up;
        /* Shorter and slower where it is steep or deep. */
        this.half = 0.5 * (1 + 0.35 * sat((slope / RAD - 25) / 15)) * (1 + 0.15 * soft);
        const way = 0.35 * (1 - 0.06 * soft) * (1 - 0.25 * sat((slope / RAD - 30) / 12));
        this.gx += rx * up * way;
        this.gz += rz * up * way;
        /* Each step brings the skis closer to the contour line. */
        const contour = down + (wrap(this.gh - down) >= 0 ? Math.PI / 2 : -Math.PI / 2);
        this.gh += clamp(wrap(contour - this.gh), -9 * RAD, 9 * RAD);
        this.open = 0;
        this.wide = NARROW;
        this.gait.speed = way / (2 * this.half);
        foot = up > 0 ? 1 : 0;
      } else foot = 1 - foot;
      this.second = !this.second;
    } else {
      const rise = Math.asin(clamp(fy, -1, 1)) / RAD;
      const climbing = move === 'herringbone';
      this.second = false;
      const speed = climbing ? clamp(0.86 - 0.03 * rise, 0.2, 0.75) * (1 - 0.35 * soft) : -0.36 * (1 - 0.3 * sat(slope / RAD / 25));
      this.half = (climbing ? 0.44 + 0.006 * rise : 0.46) * (1 + 0.2 * soft);
      const way = speed * this.half;
      this.open = climbing || rise > 4 ? vee(rise) : 0;
      this.wide = apart(this.open, Math.abs(way));
      if (climbing) this.gh += clamp(steer, -1, 1) * 32 * RAD * this.half;
      this.gx += fx * way;
      this.gz += fz * way;
      this.gait.speed = Math.abs(speed);
      this.side = 0;
      foot = this.move === move ? 1 - foot : ry >= 0 ? 1 : 0;
    }
    this.move = move;
    this.gait.kind = move === 'none' ? 'none' : move;
    this.gait.side = this.side;
    this.goal(foot);
    this.launch(foot);
  }

  /** How much of the stance of a steep slope is needed with the skis as they lie at the last `frame` call, 0..1. */
  private steep(): number {
    return ease(sat((Math.abs(this.ry) - 0.03) / 0.22));
  }

  /** Place of a foot in the pair the steps lead to. */
  private goal(i: number): void {
    const s = i === 0 ? -1 : 1;
    this.frame(this.gx, this.gz, this.gh);
    const lead = 0.5 * AHEAD * s * Math.sign(this.ry) * this.steep() * (1 - sat(Math.abs(this.open) / 0.2));
    this.to.x = this.gx + this.rx * s * this.wide * 0.5 + this.fx * lead;
    this.to.z = this.gz + this.rz * s * this.wide * 0.5 + this.fz * lead;
    this.to.h = this.gh + s * this.open;
  }

  private launch(i: number): void {
    this.goal(i);
    Object.assign(this.from, this.feet[i]);
    this.swinging = i;
    this.u = 0;
  }

  private fly(dt: number): void {
    const i = this.swinging, p = this.feet[i], a = this.from, b = this.to;
    this.u += dt / this.half;
    const u = Math.min(1, this.u);
    const s = ease(sat((u - 0.18) / 0.68));
    p.x = a.x + (b.x - a.x) * s;
    p.z = a.z + (b.z - a.z) * s;
    p.h = a.h + wrap(b.h - a.h) * s;
    const t = sat((u - 0.12) / 0.78);
    p.lift = this.high * Math.sin(Math.PI * t);
    this.gait.phase = (i === 0 ? 0 : 0.5) + 0.5 * Math.min(0.9999, u);
    if (this.u >= 1) {
      p.lift = 0;
      this.last = i;
      this.swinging = -1;
      this.u = 0;
    }
  }

  /** Edge angle: the body stands plumb, the knees press the skis a little into the hill, much more on skis that climb with the tips apart. */
  private edge(i: number, wedge: number): void {
    const p = this.feet[i], s = i === 0 ? -1 : 1;
    this.frame(p.x, p.z, p.h);
    const plumb = Math.atan2(this.ry, this.n.ny);
    const steep = sat(Math.abs(plumb) / 0.6), climb = sat(this.open / 0.2);
    const more = Math.sign(plumb) * (3 + 3 * steep + (5 + 4 * steep) * climb) * RAD * sat(Math.abs(plumb) / 0.09);
    const tips = Math.max(0, this.open) * sat(this.fy / 0.08);
    const flat = sat(this.slide / 0.5);
    p.edge = plumb * (1 - 0.22 * flat) + more * (1 - flat) - s * (0.35 * tips + 0.45 * wedge * sat(-this.fy / 0.05));
  }
}
