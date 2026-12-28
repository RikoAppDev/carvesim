import type { ControlInput, Impact } from '../core/types';
import { neutralInput, type SkierSim } from '../physics';
import { Mesh, netForce, NETS } from '../physics/net';
import type { NetRun } from '../props/nets';
import { SAPLING, type Boughs, type Hit, type NetHit, type Obstacles, type Solid } from './obstacles';

/** Half width of the trunk, and of a skier with arms and skis, m. */
const BODY = 0.25;
const ARMS = 0.42;
/** Reach of the limbs and skis of a lying skier, m. */
const LIMBS = 0.95;
/** Longest way between two tests close to something, m. */
const CHUNK = 0.12;
/** Speed across a hard body, a cushion, a person and a net above which nobody stays on their feet, m/s. */
const FALL_HARD = 2.2;
const FALL_SOFT = 4;
export const FALL_PERSON = 3;
const FALL_NET = 2.5;
/** Disturbance of the balance that a skier can still correct, N s, and the time in which it is corrected, s. */
export const UPSET = 75;
const CORRECT = 0.4;
/** Impulse of a marker pole per m/s: about 4 % of the momentum of a skier of 90 kg. */
const MARKER = 3.6;
const FAR_NET = 10;
/** Radius of the cylinder that stands for a flat side, m. */
const FLAT = 60;

export interface Site {
  obstacles: Obstacles;
  /** Marker poles that give way. */
  markers: { hit(i: number, vx: number, vz: number, height: number, side: number): void } | null;
  height(x: number, z: number): number;
}

/** Learns about every contact, for sound, snow and the rules on the slope. */
export interface Witness {
  /** `into` is the speed across the surface, m/s; `fell` tells whether it ended in a fall. */
  struck?(c: Contact, kind: Solid, into: number, fell: boolean, hit: Hit): void;
  boughs?(c: Contact, b: Boughs, force: number): void;
  marker?(c: Contact, speed: number): void;
  /** Total force of the net on the body, N; `first` when the body has just reached it. */
  net?(c: Contact, run: NetRun, force: number, first: boolean): void;
}

/**
 * Moves one skier and lets everything on the way act on them. The way is tested as a path, in steps short enough for
 * the contact itself; where nothing is near, one step and one query do.
 */
export class Contact {
  /** Disturbance of the balance, N s, and the side to which it turns the skier, -1..1. */
  upset = 0;
  private pull = 0;
  /** Time in which the skier only finds their feet again after a bump, s. */
  stagger = 0;
  /** Place at the start of the last step. */
  fromX = 0;
  fromZ = 0;
  /** Who was met last, and for how long that is not news, s. */
  met: Contact | null = null;
  metLeft = 0;

  /** Nothing moves this skier at present, or they are on foot. */
  fixed = false;

  private jx = 0;
  private jz = 0;
  private grazed = 0;
  private bumped = 0;
  private run: NetRun | null = null;
  private to = 1;
  private row = 0;
  private readonly mesh = new Mesh();
  private readonly cmd = neutralInput();
  private readonly impact: Impact & { x?: number; z?: number; r?: number } = { nx: 0, nz: 1, depth: 0.1 };

  constructor(readonly sim: SkierSim, private readonly site: Site, private readonly witness: Witness = {}) {
    this.reset();
  }

  /** After the skier was put somewhere else. */
  reset(): void {
    this.upset = this.pull = this.stagger = this.jx = this.jz = this.grazed = this.bumped = this.metLeft = 0;
    this.met = null;
    this.run = null;
    this.fromX = this.sim.state.com.x;
    this.fromZ = this.sim.state.com.z;
  }

  /** Instead of `advance` while the skier stands at a start or is moved by something else. */
  rest(dt: number): void {
    const { com } = this.sim.state;
    this.fixed = true;
    this.fromX = com.x;
    this.fromZ = com.z;
    this.metLeft -= dt;
    this.grazed -= dt;
    this.bumped -= dt;
    this.stagger = Math.max(0, this.stagger - dt);
    const k = Math.exp(-dt / CORRECT);
    this.upset *= k;
    this.jx *= k;
    this.jz *= k;
  }

  advance(dt: number, input: ControlInput): void {
    const { sim } = this;
    const s = sim.state;
    this.fixed = false;
    this.fromX = s.com.x;
    this.fromZ = s.com.z;
    this.metLeft -= dt;
    this.pressed = this.touched;
    this.touched = false;
    if (s.mode === 'lift' || (s.mode as string) === 'walk') {
      sim.step(dt, input);
      return;
    }
    const cmd = Object.assign(this.cmd, input);
    let left = dt;
    for (let n = 0; left > 1e-6 && n < 400; n++) {
      const down = s.mode === 'crash';
      const reach = down ? LIMBS + 0.15 : ARMS + 0.03;
      const v = Math.hypot(s.vel.x, s.vel.z);
      const way = v * left * 1.1 + 0.1;
      const x = s.com.x;
      const z = s.com.z;
      const room = this.site.obstacles.room(x, z, way + reach);
      const calm = room >= way + reach;
      const h = calm ? left : Math.min(left, Math.max((room - reach - 0.05) / (v * 1.1 + 1), Math.min(1 / 60, Math.max(1 / 400, CHUNK / Math.max(v, 0.1)))));
      this.disturb(h, cmd, input);
      sim.step(h, cmd);
      left -= h;
      if (down && Math.hypot(s.com.x - x, s.com.z - z) > v * h * 1.5 + 0.9) {
        /* They got up where there was room, not where they lay. */
        this.free();
        this.fromX = s.com.x;
        this.fromZ = s.com.z;
        continue;
      }
      if (calm) {
        if ((s.mode as string) === 'crash') this.free();
        break;
      }
      if ((s.mode as string) === 'crash') this.lying(x, z);
      else this.upright(x, z, h);
    }
  }

  /** Balance, pull and impulses that are still to be passed on. */
  private disturb(h: number, cmd: ControlInput, input: ControlInput): void {
    this.upset *= Math.exp(-h / CORRECT);
    this.grazed -= h;
    this.bumped -= h;
    this.stagger -= h;
    if (this.jx !== 0 || this.jz !== 0) {
      const k = Math.min(1, h / 0.05);
      const f = k / h;
      this.sim.applyForce(this.jx * f, 0, this.jz * f);
      this.jx *= 1 - k;
      this.jz *= 1 - k;
      if (Math.abs(this.jx) + Math.abs(this.jz) < 0.1) this.jx = this.jz = 0;
    }
    if (this.stagger > 0) {
      cmd.push = cmd.jump = false;
      cmd.brake = 1;
      cmd.steer = cmd.tuck = 0;
    } else if (this.upset > 12) {
      const w = Math.min(0.55, ((this.upset - 12) / UPSET) * 0.9);
      cmd.steer = Math.max(-1, Math.min(1, input.steer * (1 - w) + this.pull * w));
      cmd.tuck = input.tuck * (1 - w);
    } else {
      cmd.steer = input.steer;
      cmd.tuck = input.tuck;
    }
  }

  /** Impulse on the body, N s, passed on within a few hundredths. */
  shove(jx: number, jz: number, upset: number): void {
    this.jx += jx;
    this.jz += jz;
    this.trouble(upset, 0);
  }

  private trouble(upset: number, side: number): void {
    if (upset <= 0) return;
    const all = this.upset + upset;
    this.pull = Math.max(-1, Math.min(1, (this.pull * this.upset + side * upset) / all));
    this.upset = all;
  }

  /** What the ragdoll needs to know about a hard body. */
  private describe(hit: Hit): Impact {
    const i = this.impact;
    const c = this.sim.state.com;
    i.nx = hit.nx;
    i.nz = hit.nz;
    i.vx = i.vz = 0;
    if (hit.flat) {
      /* A flat side is part of a very wide cylinder. */
      const back = FLAT - hit.r;
      i.depth = 0.28 + hit.r - (c.x - hit.x) * hit.nx - (c.z - hit.z) * hit.nz;
      i.x = hit.x - hit.nx * back;
      i.z = hit.z - hit.nz * back;
      i.r = FLAT;
    } else {
      i.depth = 0.28 + hit.r - Math.hypot(c.x - hit.x, c.z - hit.z);
      i.x = hit.x;
      i.z = hit.z;
      i.r = hit.r;
    }
    return i;
  }

  private upright(ax: number, az: number, h: number): void {
    const { sim, site, witness } = this;
    const { obstacles } = site;
    const s = sim.state;
    const { com, vel } = s;
    const ground = site.height(com.x, com.z);
    /** Height of the skis over the snow. */
    const up = Math.max(0, com.y - ground - 1.05);
    const v = Math.hypot(vel.x, vel.z);

    let hit = up < 8 ? obstacles.housed(com.x, com.z) : null;
    if (hit) hit.depth += BODY;
    else {
      hit = obstacles.sweep(ax, az, com.x, com.z, BODY, up, up + 1.75);
      if (hit) hit.depth = BODY + hit.r - (hit.flat ? (com.x - hit.x) * hit.nx + (com.z - hit.z) * hit.nz : Math.hypot(com.x - hit.x, com.z - hit.z));
    }
    if (hit) {
      const into = -(vel.x * hit.nx + vel.z * hit.nz);
      if (into > (hit.padded ? FALL_SOFT : hit.kind === 'person' ? FALL_PERSON : FALL_HARD)) {
        witness.struck?.(this, hit.kind, into, true, hit);
        sim.crash(hit.flat ? 'building' : hit.kind, this.describe(hit));
        return;
      }
      const f = 9000 * Math.max(0, hit.depth) + 1600 * Math.max(0, into);
      const tx = vel.x + hit.nx * into;
      const tz = vel.z + hit.nz * into;
      const t = (0.3 * f) / Math.max(1, Math.hypot(tx, tz) * 4);
      sim.applyForce(hit.nx * f - tx * t, 0, hit.nz * f - tz * t);
      if (into > 0.5) {
        if (this.bumped <= 0) {
          witness.struck?.(this, hit.kind, into, false, hit);
          this.stagger = 0.35 + 0.15 * into;
          this.trouble(25 * into, 0);
        }
        this.bumped = 0.5;
      }
    } else if (v > 2 && this.grazed <= 0) this.graze(ax, az, up, v);

    if ((s.mode as string) === 'crash') return;
    this.brush(obstacles.foliage(com.x, com.z, up), h, v);

    if (site.markers && up < 1.6) {
      const m = obstacles.marker(ax, az, com.x, com.z, 0.36);
      if (m && v > 0.3) {
        const { index, side } = m;
        site.markers.hit(index, vel.x, vel.z, 0.95, side);
        witness.marker?.(this, v);
        const j = MARKER * v;
        this.jx -= vel.x * MARKER;
        this.jz -= vel.z * MARKER;
        /* Struck by the middle of the body the pole goes between the skis. */
        this.trouble(Math.abs(side) < 0.23 ? j * 1.3 : j * 0.6, side);
        if (this.upset > UPSET) {
          const i = this.impact;
          i.nx = -vel.x / v;
          i.nz = -vel.z / v;
          i.depth = 0.26;
          i.x = i.z = i.r = undefined;
          sim.crash('marker', i);
          return;
        }
      }
    }
    this.hang(ax, az, up);
  }

  /** An arm, a shoulder or a ski catches a post that the body passes. */
  private graze(ax: number, az: number, up: number, v: number): void {
    const { sim, site } = this;
    const { com, vel } = sim.state;
    const hit = site.obstacles.sweep(ax, az, com.x, com.z, ARMS, up, up + 1.6);
    if (!hit || hit.flat) return;
    const off = ((hit.x - ax) * vel.z - (hit.z - az) * vel.x) / v;
    const g = (ARMS + hit.r - Math.abs(off)) / (ARMS - BODY);
    if (g <= 0 || g > 1) return;
    this.grazed = 0.4;
    const j = 2 * g * v;
    this.jx -= (vel.x / v) * j;
    this.jz -= (vel.z / v) * j;
    /* A positive offset lies on the left. */
    this.trouble(3 * g * v, off > 0 ? -1 : 1);
    this.witness.struck?.(this, hit.kind, 0.3 * g * v, false, hit);
    if (this.upset > UPSET) sim.crash(hit.kind, this.describe(hit));
  }

  private brush(b: Boughs | null, h: number, v: number): void {
    if (!b || v < 0.05) return;
    const { sim } = this;
    const { vel } = sim.state;
    const stem = b.h < SAPLING;
    let f = b.density * (100 + 500 * Math.min(1, v / 15));
    let lever = 1;
    if (stem) {
      /* The whole tree bends down: at its middle also the stem has to be bent. */
      lever = 0.5;
      const d = Math.hypot(sim.state.com.x - b.x, sim.state.com.z - b.z);
      if (d < 0.35) f += 110 * b.h * (1 - d / 0.35);
    }
    f = Math.min(f, (45 * v) / h);
    /* The boughs hold the arm and the shoulder on their side. */
    const side = -(b.nx * vel.z - b.nz * vel.x) / v;
    sim.applyForce(-(vel.x / v) * f - b.nx * f * 0.2, 0, -(vel.z / v) * f - b.nz * f * 0.2);
    this.trouble(f * h * lever, side > 0 ? 1 : -1);
    this.witness.boughs?.(this, b, f);
    if (this.upset > UPSET) sim.crash('branches');
  }

  /** A net or fence that a skier on their feet leans against or rides into. */
  private hang(ax: number, az: number, up: number): void {
    const { sim, site } = this;
    const { com, vel } = sim.state;
    const q = site.obstacles.net(com.x, com.z, FAR_NET);
    if (!q || up > q.run!.top - 0.3) return;
    const run = q.run!;
    const law = NETS[run.kind];
    const before = q.d - (com.x - ax) * q.nx - (com.z - az) * q.nz;
    let force = 0;
    for (let r = 0; r < run.rows; r++) {
      const at = run.row(r, q.u);
      const to = before <= at ? 1 : -1;
      if ((to > 0 ? q.d + BODY - at : at - q.d + BODY) <= 0) continue;
      const into = (vel.x * q.nx + vel.z * q.nz) * to;
      if (into > FALL_NET) {
        const i = this.impact;
        i.nx = -q.nx * to;
        i.nz = -q.nz * to;
        i.depth = 0.28;
        i.x = i.z = i.r = undefined;
        this.witness.net?.(this, run, 0, true);
        sim.crash('net', i);
        this.catch(q, to, r);
        return;
      }
      const deep = (q.d - run.hung(r, q.u)) * to + BODY;
      const f = Math.max(0, netForce(law, deep, run.peak(r, q.u)) + 350 * into);
      const tx = vel.x - q.nx * to * into;
      const tz = vel.z - q.nz * to * into;
      const t = (law.mu * f) / Math.max(0.6, Math.hypot(tx, tz));
      sim.applyForce(-q.nx * to * f - tx * t, 0, -q.nz * to * f - tz * t);
      run.press(r, q.u, deep, to);
      if (into > 0.8 && this.bumped <= 0) {
        this.stagger = 0.4;
        this.bumped = 0.6;
        this.witness.net?.(this, run, f, true);
      }
      force += f;
    }
    if (force > 0) this.witness.net?.(this, run, force, false);
  }

  /** The falling body is in the net from now on. */
  private catch(q: NetHit, to: number, row: number): void {
    const run = q.run!;
    const m = this.mesh;
    this.run = run;
    this.to = to;
    this.row = row;
    m.clear();
    m.law = NETS[run.kind];
    m.gap = run.gap;
    m.rows = to > 0 ? run.rows - row : row + 1;
    for (let k = 0; k < m.rows; k++) {
      const r = row + k * to;
      if ((run.row(r, q.u) - run.hung(r, q.u)) * to > 0.02) m.depth[k] = run.peak(r, q.u);
    }
    this.lay(q);
    this.sim.ragdoll.mesh = m;
  }

  /** The plane of the net where the body is now. */
  private lay(q: NetHit): void {
    const m = this.mesh;
    const { com } = this.sim.state;
    const off = q.run!.hung(this.row, q.u) - q.d;
    m.x = com.x + q.nx * off;
    m.z = com.z + q.nz * off;
    m.nx = -q.nx * this.to;
    m.nz = -q.nz * this.to;
    m.top = this.edge(q);
  }

  /** Upper edge of a net. It hangs at the line of the poles, also where the ground falls away behind. */
  private edge(q: NetHit): number {
    const { com } = this.sim.state;
    return Math.max(this.site.height(com.x, com.z), q.run!.y[Math.round(q.u)]) + q.run!.top;
  }

  private lying(ax: number, az: number): void {
    const { sim, site } = this;
    const { obstacles } = site;
    const s = sim.state;
    const { com, vel } = s;
    const hit = obstacles.housed(com.x, com.z) ?? obstacles.sweep(ax, az, com.x, com.z, LIMBS, 0, 0.8);
    if (hit) {
      const into = -(vel.x * hit.nx + vel.z * hit.nz);
      const i = this.describe(hit);
      sim.ragdoll.meet(s, hit.flat ? 'building' : hit.kind, i);
      if (into > 2 && i.depth > -0.05 && this.bumped <= 0) {
        this.witness.struck?.(this, hit.kind, into, true, hit);
        this.bumped = 0.8;
      }
    } else if (!this.pressed && obstacles.room(com.x, com.z, LIMBS + 0.4) > LIMBS + 0.3) sim.ragdoll.clear();

    const v = Math.hypot(vel.x, vel.z);
    const up = com.y - site.height(com.x, com.z);
    if (site.markers && v > 0.5 && up < 1.6) {
      const m = obstacles.marker(ax, az, com.x, com.z, 0.5);
      if (m) {
        site.markers.hit(m.index, vel.x, vel.z, Math.max(0.3, up), m.side);
        this.witness.marker?.(this, v);
      }
    }

    const q = obstacles.net(com.x, com.z, FAR_NET);
    if (this.run) {
      const m = this.mesh;
      if (q?.run === this.run && sim.ragdoll.mesh === m) {
        let force = 0;
        let near = -9;
        for (let k = 0; k < m.rows; k++) {
          near = Math.max(near, m.now[k]);
          force += m.load[k];
          if (m.now[k] > 0.02) this.run.press(this.row + k * this.to, q.u, m.now[k], this.to);
        }
        this.lay(q);
        if (force > 0) this.witness.net?.(this, this.run, force, false);
        if (near > -1.2) return;
      }
      this.free();
      return;
    }
    if (!q || com.y > this.edge(q)) return;
    const run = q.run!;
    const before = q.d - (com.x - ax) * q.nx - (com.z - az) * q.nz;
    const across = vel.x * q.nx + vel.z * q.nz;
    let best = -1;
    let gap = LIMBS;
    let to = 1;
    for (let r = 0; r < run.rows; r++) {
      const at = run.row(r, q.u);
      const side = before <= at ? 1 : -1;
      const d = (at - q.d) * side;
      if (across * side < 0.2 || d > gap) continue;
      gap = d;
      best = r;
      to = side;
    }
    if (best < 0) return;
    this.witness.net?.(this, run, 0, true);
    this.catch(q, to, best);
  }

  private free(): void {
    if (!this.pressed) this.sim.ragdoll.clear();
    if (this.run) this.sim.ragdoll.mesh = null;
    this.run = null;
  }

  /** The flat front of something that moves meets the lying body and pushes it ahead; to be called in every step. */
  press(hit: Impact): void {
    const i = this.impact;
    Object.assign(i, hit);
    i.depth = hit.depth + 0.06;
    i.x = i.z = undefined;
    i.r = FLAT;
    const v = Math.hypot(hit.vx ?? 0, hit.vz ?? 0);
    // The body keeps the speed of the first touch.
    if (Math.abs(v - this.pressing) > 0.15) this.sim.ragdoll.clear();
    this.pressing = v;
    this.touched = true;
    this.sim.ragdoll.meet(this.sim.state, 'building', i);
  }
  /** Something pushed the lying body in the last step, and at which speed. */
  private pressed = false;
  private touched = false;
  private pressing = 0;

  /** Another person is hit: `n` points from them to this skier, their velocity is (vx, vz). */
  collide(nx: number, nz: number, vx: number, vz: number): void {
    const s = this.sim.state;
    const i = this.impact;
    i.nx = nx;
    i.nz = nz;
    i.depth = 0.05;
    i.r = 0.2;
    i.x = s.com.x - nx * 0.43;
    i.z = s.com.z - nz * 0.43;
    i.vx = vx;
    i.vz = vz;
    if ((s.mode as string) === 'walk') this.sim.fromFeet();
    if (s.mode === 'crash') this.sim.ragdoll.meet(s, 'collision', i);
    else this.sim.crash('collision', i);
  }
}

const TOUCH = 0.5;

/** Called before the bodies act on each other; `closing` is the speed across the contact, m/s, `n` points from b to a. */
export type Meeting = (a: Contact, b: Contact, closing: number, nx: number, nz: number) => void;

/**
 * Two skiers whose last steps are known: tests their relative way and exchanges momentum between them.
 * Returns the smallest distance of the two during the step, m.
 */
export function encounter(a: Contact, b: Contact, dt: number, report?: Meeting): number {
  const p = a.sim.state;
  const q = b.sim.state;
  const x0 = a.fromX - b.fromX;
  const z0 = a.fromZ - b.fromZ;
  const x1 = p.com.x - q.com.x;
  const z1 = p.com.z - q.com.z;
  const dx = x1 - x0;
  const dz = z1 - z0;
  const l = dx * dx + dz * dz;
  const t = l > 1e-9 ? Math.max(0, Math.min(1, -(x0 * dx + z0 * dz) / l)) : 0;
  const gap = Math.hypot(x0 + dx * t, z0 + dz * t);
  if (gap > TOUCH || Math.abs(p.com.y - q.com.y) > 1.5 || p.mode === 'lift' || q.mode === 'lift') return gap;
  const both = p.mode === 'crash' && q.mode === 'crash';
  if (both && a.met === b && a.metLeft > 0) return gap;
  /* Place at the first touch */
  const e = x0 * dx + z0 * dz;
  const f = x0 * x0 + z0 * z0 - TOUCH * TOUCH;
  const w = f <= 0 || l < 1e-9 ? 0 : Math.max(0, (-e - Math.sqrt(Math.max(0, e * e - l * f))) / l);
  let nx = x0 + dx * w;
  let nz = z0 + dz * w;
  const d = Math.hypot(nx, nz);
  if (d > 1e-4) {
    nx /= d;
    nz /= d;
  } else {
    nx = 1;
    nz = 0;
  }
  const closing = -((p.vel.x - q.vel.x) * nx + (p.vel.z - q.vel.z) * nz);
  const news = a.met !== b || a.metLeft <= 0;
  const down = p.mode === 'crash' || q.mode === 'crash';
  if (closing > 0.6 && news) {
    report?.(a, b, closing, nx, nz);
    a.met = b;
    b.met = a;
    a.metLeft = b.metLeft = 1.2;
  }
  if (closing > (down ? 2.2 : FALL_PERSON)) {
    if (!news) return gap;
    const { x: ax, z: az } = p.vel;
    const { x: bx, z: bz } = q.vel;
    a.collide(nx, nz, bx, bz);
    b.collide(-nx, -nz, ax, az);
    return gap;
  }
  if (closing > 1.6 && news) {
    const j = 45 * closing * 1.15;
    a.shove(nx * j, nz * j, 24 * closing);
    b.shove(-nx * j, -nz * j, 24 * closing);
    a.stagger = b.stagger = 0.4;
    return gap;
  }
  const push = 3000 * Math.max(0, TOUCH - Math.hypot(x1, z1)) + 300 * Math.max(0, closing);
  if (!a.fixed) a.sim.applyForce(nx * push, 0, nz * push);
  if (!b.fixed) b.sim.applyForce(-nx * push, 0, -nz * push);
  void dt;
  return gap;
}
