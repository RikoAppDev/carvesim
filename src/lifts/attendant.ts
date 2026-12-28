import type { SkierState } from '../core/types';
import { GONDOLA, TRAIN, TRAM } from './carriers';
import { BRAKE } from './drive';
import { hypot2 } from './hypot';
import type { LiftTouch, Moving } from './index';
import type { StationZone } from './layout';
import { newPose, type CarrierPose } from './loop';
import type { LiftSay } from './ride';

/** Seconds until the attendant has seen that somebody lies, or stands, where the carriers pass. */
const SEES = 0.4;
const WAITS = 0.7;
/** How far ahead he sees where somebody is going, seconds. */
const AHEAD = 1.75;
/** Room that he wants between a carrier and a person, metres. */
const SPARE = 0.6;
/** Half the depth of a skier, and what a standing one is wider than a point, metres. */
const BODY = 0.22;
/** Reach of the limbs of somebody who lies, metres. */
const LIMBS = 0.95;

/** Body of a carrier in plan, half its width and length, and its floor or seat below the pose, metres. */
interface Bulk {
  half: number;
  deep: number;
  drop: number;
}
const ON_SNOW: Bulk = { half: 0.3, deep: 0.35, drop: 0 };
const CABIN: Bulk = { half: GONDOLA.a + 0.05, deep: GONDOLA.b + 0.07, drop: -GONDOLA.floor };
const CAR: Bulk = { half: TRAM.a + 0.05, deep: TRAM.b + 0.05, drop: -TRAM.floor };
const COACHES: Bulk = { half: TRAIN.a + 0.1, deep: 7.9 + TRAIN.b, drop: 0 };

function bulkOf(l: Moving): Bulk {
  switch (l.lift.type) {
    case 'chair_lift':
      return { half: 0.25 * l.lift.seats + BODY, deep: 0.35, drop: 3 };
    case 'gondola':
      return CABIN;
    case 'cable_car':
      return CAR;
    case 'funicular':
      return COACHES;
    default:
      return ON_SNOW;
  }
}

/** True where the carriers of a lift pass low through a station, or `more` metres beside them. */
export function strip(l: Moving, z: StationZone, x: number, y: number, more = 0.45): boolean {
  const { type, gauge, seats } = z.spec;
  if (!l.loop) return false;
  const a = (x - z.x) * z.dx + (y - z.z) * z.dz;
  const b = (x - z.x) * -z.dz + (y - z.z) * z.dx;
  if (a > z.front + 4 || a < -gauge) return false;
  const half = (type === 'chair_lift' ? 0.25 * seats + 0.22 : type === 'gondola' ? 1.1 : 0.5) + more;
  return Math.abs((a >= 0 ? Math.abs(b) : hypot2(a, b)) - gauge / 2) < half;
}

/**
 * The person at the stop button. He keeps what moves away from the player: he slows the lift for somebody who stands in the
 * way, and stops it for whoever lies there or is about to be met. The rope brakes as evenly as a real one, so a carrier that
 * is too near still arrives; it then pushes the player ahead of it and never passes through.
 */
export class Attendant {
  /** Seconds for which the player has been in the way. */
  private standing = 0;
  private readonly pose: CarrierPose = newPose();
  private along = 0;
  private over = 0;
  private readonly bulks = new Map<Moving, Bulk>();
  private readonly hit: LiftTouch = { nx: 0, nz: 1, depth: 0, vx: 0, vz: 0, kind: 'carrier', lift: 0 };

  constructor(private readonly say: (key: LiftSay) => void) {}

  update(lifts: readonly Moving[], o: SkierState | null, dt: number): void {
    let way = false;
    if (o && (o.mode === 'ski' || o.mode === 'idle' || o.mode === 'crash')) for (const l of lifts) way = this.watch(l, o, dt) || way;
    this.standing = way ? this.standing + dt : 0;
  }

  /** True while the player is where this lift passes. */
  private watch(l: Moving, o: SkierState, dt: number): boolean {
    const { x, y, z } = o.com;
    const lies = o.mode === 'crash';
    if (!this.near(l, x, z)) {
      l.guard = -1;
      return false;
    }
    if (l.guard >= 0) {
      this.keep(l, o, dt);
      return true;
    }
    const { drive } = l;
    if (!lies && o.speed >= 0.4) {
      for (let t = 0; t <= AHEAD; t += 0.25) {
        const px = x + o.vel.x * t;
        const pz = z + o.vel.z * t;
        if (this.passes(l, px, pz, BODY) && this.reaches(l, px, y, pz, BODY, t * drive.rate)) {
          this.stop(l);
          break;
        }
      }
      return false;
    }
    if (!this.passes(l, x, z, lies ? LIMBS : 0.35)) return false;
    if (this.standing <= (lies ? SEES : WAITS)) return true;
    if (lies) {
      this.stop(l);
      return true;
    }
    if (this.standing - dt <= WAITS) this.say('clear');
    // A slow walk, until the next carrier needs its whole braking way.
    drive.slow(Math.max(0.25, 0.4 / l.service.slow));
    const brake = (drive.rate * drive.rate * drive.speed) / (2 * BRAKE) + 0.4;
    for (let t = 0; t <= brake + 0.25; t += 0.25)
      if (this.reaches(l, x, y, z, SPARE, Math.min(t, brake))) {
        this.stop(l);
        break;
      }
    return true;
  }

  private stop(l: Moving): void {
    l.guard = 0;
    l.drive.stop(1.4);
  }

  /** Keeps the lift standing until the way is free. */
  private keep(l: Moving, o: SkierState, dt: number): void {
    const was = l.guard;
    const lies = o.mode === 'crash';
    l.guard += dt;
    if (this.passes(l, o.com.x, o.com.z, lies ? LIMBS + 0.1 : 0.7)) {
      l.drive.stop(1.4);
      if (lies) l.guard = 0;
      else if (Math.floor((was + 9) / 12) !== Math.floor((l.guard + 9) / 12)) this.say('clear');
      return;
    }
    l.guard = -1;
    this.say('thanks');
  }

  /** Quick test before the exact ones. */
  private near(l: Moving, x: number, z: number): boolean {
    const { type } = l.lift;
    if (type === 'chair_lift' || type === 'gondola') return hypot2(x - l.top.x, z - l.top.z) < 24 || hypot2(x - l.bottom.x, z - l.bottom.z) < 34;
    return hypot2(x - l.cx, z - l.cz) < l.r + 20;
  }

  /** True on the way of what moves near the ground, or `more` metres beside it. */
  passes(l: Moving, x: number, z: number, more: number): boolean {
    const { lift, bottom: s, rail } = l;
    const { type, line } = lift;
    if (type === 'chair_lift' || type === 'gondola') return strip(l, l.top, x, z, more) || strip(l, l.bottom, x, z, more);
    if (rail) {
      for (let i = 0; i < rail.x.length; i++) if (hypot2(rail.x[i] - x, rail.z[i] - z) < rail.step) return this.beside(rail.x[Math.max(0, i - 1)], rail.z[Math.max(0, i - 1)], rail.x[Math.min(rail.x.length - 1, i + 1)], rail.z[Math.min(rail.x.length - 1, i + 1)], x, z) < COACHES.half + more;
      return false;
    }
    if (type === 'magic_carpet') return this.beside(line[0], line[1], line[line.length - 2], line[line.length - 1], x, z) < 0.55 + more;
    const a = (x - s.x) * s.dx + (z - s.z) * s.dz;
    const b = (x - s.x) * -s.dz + (z - s.z) * s.dx;
    const g = s.spec.gauge / 2;
    if (type === 'cable_car') return a > -8 && a < l.profile!.length + 8 && Math.abs(Math.abs(b) - g) < CAR.half + more;
    return (a > 0 && a < l.profile!.length && Math.abs(b - g) < 0.5 + more) || strip(l, l.top, x, z, more) || strip(l, s, x, z, more);
  }

  /** Distance of a point from a piece of a line. */
  private beside(ax: number, az: number, bx: number, bz: number, x: number, z: number): number {
    const dx = bx - ax;
    const dz = bz - az;
    const f = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)));
    return hypot2(ax + dx * f - x, az + dz * f - z);
  }

  /**
   * True if a carrier, or somebody on a drag lift or a belt, is at a place `later` lift seconds from now, or less than `grow`
   * metres from it. Its pose is in `pose` then.
   */
  private reaches(l: Moving, x: number, y: number, z: number, grow: number, later: number): boolean {
    const p = this.pose;
    let b = this.bulks.get(l);
    if (!b) this.bulks.set(l, (b = bulkOf(l)));
    const { loop, shuttle, lift } = l;
    if (lift.type === 'drag_lift' || lift.type === 'magic_carpet') {
      for (const r of l.riders) {
        if (r.stage !== 'seat') continue;
        const m = r.seat;
        p.hx = -m[8];
        p.hz = -m[10];
        p.speed = lift.speed;
        p.x = m[12] + p.hx * p.speed * later;
        p.y = m[13] - (lift.type === 'drag_lift' ? 0.9 : 0);
        p.z = m[14] + p.hz * p.speed * later;
        if (this.inside(b, x, y, z, grow)) return true;
      }
      return false;
    }
    if (loop) {
      for (let k = 0; k < loop.count; k++) {
        if (k === l.rider || (k === l.left && l.leftFor > 0)) continue;
        loop.at(l.clock + later + k * loop.headway, p);
        if (this.inside(b, x, y, z, grow)) return true;
      }
      return false;
    }
    // Of the two trains of a railway only one is on its way.
    for (let k = 0; k < (lift.type === 'funicular' ? 1 : 2); k++) {
      shuttle!.at(l.clock + later, k as 0 | 1, p);
      if (this.inside(b, x, y, z, grow)) return true;
    }
    return false;
  }

  private inside(b: Bulk, x: number, y: number, z: number, grow: number): boolean {
    const p = this.pose;
    const dx = x - p.x;
    const dz = z - p.z;
    if (Math.abs(dx) > b.deep + 4 || Math.abs(dz) > b.deep + 4 || Math.abs(p.y - b.drop + 0.3 - y) > 1.1) return false;
    this.along = dx * p.hx + dz * p.hz;
    this.over = dz * p.hx - dx * p.hz;
    return Math.abs(this.along) <= b.deep + grow && Math.abs(this.over) <= b.half + grow;
  }

  /** The carrier that touches a player on the snow, standing or lying. */
  contact(l: Moving, s: SkierState): LiftTouch | null {
    const { x, y, z } = s.com;
    const lies = s.mode === 'crash';
    if (!this.near(l, x, z) || !this.passes(l, x, z, lies ? LIMBS : 0.5) || !this.reaches(l, x, y, z, lies ? LIMBS : BODY, 0)) return null;
    const { pose: p, hit: t, along, over } = this;
    const b = this.bulks.get(l)!;
    const v = Math.abs(p.speed) * l.drive.rate;
    const dir = p.speed < 0 ? -1 : 1;
    const long = b.deep + BODY - Math.abs(along);
    const wide = b.half + BODY - Math.abs(over);
    t.lift = l.index;
    const side = over < 0 ? -1 : 1;
    // Speed at which he comes in over the end of the row, and the one at which the front or the back comes near.
    const inward = (s.vel.x * p.hz - s.vel.z * p.hx) * side;
    const onward = Math.abs(s.vel.x * p.hx + s.vel.z * p.hz - dir * v);
    if (b.deep > 1 ? wide < long : !lies && inward > Math.max(0.1, onward) && wide < 0.3 + inward * 0.08) {
      // Beside a cabin, which glides past, or into the side of a chair.
      t.nx = -p.hz * side;
      t.nz = p.hx * side;
      t.depth = wide;
      t.vx = t.vz = 0;
    } else {
      const ahead = along * dir >= -0.1 ? dir : -dir;
      t.nx = p.hx * ahead;
      t.nz = p.hz * ahead;
      t.depth = long;
      t.vx = p.hx * dir * v;
      t.vz = p.hz * dir * v;
    }
    if (l.guard < 0) this.say('way');
    l.guard = 0;
    l.drive.stop(3);
    return t;
  }

  /** True where a carrier stands or arrives, so that nobody can get up there. */
  occupied(l: Moving, x: number, y: number, z: number, r: number): boolean {
    return this.near(l, x, z) && this.passes(l, x, z, r) && this.reaches(l, x, y, z, r, 0);
  }
}
