import type { SkierState, SkiState, SnowSample, SurfaceSample, TerrainSampler, V3 } from '../core/types';

const DEG = 180 / Math.PI;
const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);
const sat = (v: number) => clamp(v, 0, 1);
const ease = (t: number) => {
  const u = sat(t);
  return u * u * (3 - 2 * u);
};
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

/** Comfortable speed on a firm, flat run in ski boots with the skis on the shoulder, m/s. */
const FLAT = 1.35;
/** Metabolic power above rest that a loaded walker keeps up, W per kg of body mass. */
const POWER = 8;
/** Steepest ground that can be walked on in ski boots, degrees. */
export const WALK_LIMIT = 40;
/** Radius of a person on the ground plane, metres. */
export const WALK_RADIUS = 0.28;
/** Seconds to take the skis off and onto the shoulder, and to lay them down and step in. */
const TAKE_OFF = 2.6;
const PUT_ON = 2.8;
/** Half distance between the footprints of a normal step, metres. */
const TRACK = 0.1;
/** Part of a half cycle in which the foot is in the air; both feet stand on the snow for the rest. */
const LIFT = 0.08;
const LAND = 0.88;
/** Longest swing of a foot, seconds. */
const SWING = 0.72;
/** Distance between the skis on the snow and the skier who stands beside them, metres. */
const ASIDE = 0.36;

/** How deep a boot sinks in, metres. */
export function sinkDepth(s: SnowSample): number {
  return clamp(s.loose * (1.15 - s.density / 450), 0, 0.45);
}

/** Energy cost of walking, J per kg and metre: Minetti et al. 2002; beyond the measured range the cost follows the climb. */
function cost(i: number): number {
  const q = clamp(i, -0.45, 0.45);
  const c = ((((280.5 * q - 58.7) * q - 76.8) * q + 51.9) * q + 19.6) * q + 2.5;
  if (i <= 0.45) return Math.max(1.6, c);
  return (c * i * Math.sqrt(1 + 0.45 * 0.45)) / (0.45 * Math.sqrt(1 + i * i));
}

/**
 * Walking speed along the slope, m/s. `gradient` is the climb per horizontal metre in the direction of travel, `slope` the
 * slope of the ground in degrees, `sink` the depth of the footprints.
 */
export function walkSpeed(gradient: number, slope: number, sink: number): number {
  if (slope >= WALK_LIMIT) return 0;
  /* Terrain factor of snow after Pandolf et al., relative to a packed run. */
  const snow = (1.3 + 8.2 * sink) / 1.3;
  const down = gradient < -0.05 ? Math.exp(2 * (gradient + 0.05)) : 1;
  const v = Math.min(FLAT * down * Math.exp(-1.9 * sink), POWER / (cost(gradient) * snow));
  const side = Math.tan(slope / DEG) ** 2 - gradient * gradient;
  return v * (1 - 0.45 * sat(Math.sqrt(Math.max(0, side)) / 0.8)) * sat((WALK_LIMIT - slope) / 3);
}

/** Length of a step, metres: long on the flat, short when climbing, descending or wading. */
export function stepLength(speed: number, gradient: number, sink: number): number {
  return clamp(0.4 + 0.2 * speed - 0.12 * Math.abs(gradient) - 0.1 * sink, 0.45, 0.68);
}

export interface WalkInput {
  /** -1 backwards .. 1 forwards. */
  forward: number;
  /** -1 left .. 1 right. */
  turn: number;
  /** Heading to turn to instead of `turn`, or null. */
  face: number | null;
}

/** Overlap of a circle with something solid. */
export type Solid = (x: number, z: number, radius: number) => { nx: number; nz: number; depth: number } | null;

export type WalkPhase = 'off' | 'taking' | 'walk' | 'putting';

/** Position and tilt of a boot sole. */
interface Sole {
  x: number;
  y: number;
  z: number;
  yaw: number;
  ux: number;
  uy: number;
  uz: number;
}

interface Boot {
  at: Sole;
  from: Sole;
  to: Sole;
  /** 0..1 through the swing, -1 on the snow. */
  swing: number;
  pitch: number;
}

interface Pose {
  com: V3;
  heading: number;
  lean: number;
  flexion: [number, number];
  boots: [Sole, Sole];
}

const sole = (): Sole => ({ x: 0, y: 0, z: 0, yaw: 0, ux: 0, uy: 1, uz: 0 });
const pose = (): Pose => ({ com: { x: 0, y: 0, z: 0 }, heading: 0, lean: 0, flexion: [0, 0], boots: [sole(), sole()] });

/** A person on foot: the feet stay where they are put down, the body moves over them. */
export class Walker {
  phase: WalkPhase = 'off';
  /** What keeps the walker from going on. */
  blocked: 'none' | 'solid' | 'steep' = 'none';
  /** Called for every foot that is put down: 0 left, 1 right. */
  onStep: ((foot: number, x: number, y: number, z: number, yaw: number, sink: number) => void) | null = null;
  /** Speed over ground, negative backwards, m/s. */
  speed = 0;
  /** Metres walked. */
  distance = 0;

  private x = 0;
  private z = 0;
  private heading = 0;
  private omega = 0;
  private cycle = 0;
  /** The foot of the present half cycle has made its step. */
  private swung = false;
  /** 0 standing .. 1 full movement of the body. */
  private sway = 0;
  private base = 0;
  /** Height of the centre of mass over the soles of a standing skier, metres. */
  private tall = 0.95;
  private clock = 0;
  private sink = 0;
  private readonly boots: [Boot, Boot] = [0, 1].map(() => ({ at: sole(), from: sole(), to: sole(), swing: -1, pitch: 0 })) as [Boot, Boot];
  private readonly a = pose();
  private readonly b = pose();
  private readonly surf: SurfaceSample = { h: 0, nx: 0, ny: 1, nz: 0 };
  private readonly snow: SnowSample = { groomed: 1, loose: 0, density: 380, hardness: 4e7, shear: 9e4, mu: 0.035 };

  constructor(
    private readonly ground: TerrainSampler,
    private readonly solid: Solid,
  ) {}

  get busy(): boolean {
    return this.phase === 'taking' || this.phase === 'putting';
  }

  /** True when the walker stands with both feet on the snow. */
  get still(): boolean {
    return Math.abs(this.speed) < 0.02 && Math.abs(this.omega) < 0.03 && this.boots[0].swing < 0 && this.boots[1].swing < 0;
  }

  get position(): { x: number; z: number; heading: number } {
    return { x: this.x, z: this.z, heading: this.heading };
  }

  /** From standing on the skis: the skis come off and onto the shoulder. */
  takeOff(state: SkierState): void {
    this.read(state, this.a);
    const p = this.a;
    const mx = (p.boots[0].x + p.boots[1].x) / 2;
    const mz = (p.boots[0].z + p.boots[1].z) / 2;
    this.ground.surface(mx, mz, this.surf);
    this.tall = clamp(p.com.y - (p.boots[0].y + p.boots[1].y) / 2, 0.8, 1.05);
    /* He steps off to the side above the skis. */
    const uphill = -(Math.cos(p.heading) * this.surf.nx + Math.sin(p.heading) * this.surf.nz) >= 0 ? 1 : -1;
    const spot = this.beside(mx, mz, p.heading, uphill);
    this.stand(spot.x, spot.z, p.heading);
    this.write(state);
    this.read(state, this.b);
    this.phase = 'taking';
    this.clock = 0;
    this.lay(state, p);
    this.change(state);
  }

  /** Where the skis go when they are put on here: on the snow beside the skier, below him on a slope. */
  layPlace(): { x: number; z: number } {
    this.ground.surface(this.x, this.z, this.surf);
    const downhill = Math.cos(this.heading) * this.surf.nx + Math.sin(this.heading) * this.surf.nz >= 0 ? 1 : -1;
    return this.beside(this.x, this.z, this.heading, downhill);
  }

  /** From standing on foot onto the skis. `state` holds the pose of the skier on the skis, in which the change ends. */
  putOn(state: SkierState): void {
    this.read(state, this.b);
    this.write(state);
    this.read(state, this.a);
    this.phase = 'putting';
    this.clock = 0;
    this.lay(state, this.b);
    this.change(state);
  }

  /** Puts the walker down at a place, skis on the shoulder. `y`: height of the centre of mass that he comes with. */
  place(state: SkierState, x: number, z: number, heading: number, y?: number): void {
    this.stand(x, z, heading);
    if (y !== undefined) this.tall = clamp(y - this.base, 0.8, 1.05);
    this.phase = 'walk';
    this.write(state);
  }

  stop(): void {
    this.phase = 'off';
  }

  /** Returns true in the step in which a change of the skis is finished. */
  step(dt: number, input: WalkInput, state: SkierState): boolean {
    state.time += dt;
    if (this.phase === 'off') return false;
    if (this.phase === 'walk') {
      this.move(dt, input);
      this.write(state);
      return false;
    }
    this.clock += dt / (this.phase === 'taking' ? TAKE_OFF : PUT_ON);
    if (this.clock < 1) {
      this.change(state);
      return false;
    }
    this.clock = 1;
    this.change(state);
    if (this.phase === 'taking') {
      this.phase = 'walk';
      this.write(state);
    } else {
      this.phase = 'off';
      state.mode = 'idle';
      state.gait.kind = 'none';
    }
    return true;
  }

  /* ----------------------------------------------------------------- moving */

  private move(dt: number, input: WalkInput): void {
    const { surf, ground } = this;
    /* Turning. */
    let turn = input.turn * (Math.abs(this.speed) > 0.3 ? 1.1 : 1.5);
    const error = input.face === null ? 0 : wrap(input.face - this.heading);
    if (input.face !== null) turn = clamp(error * 3.5, -1.7, 1.7);
    this.omega += clamp(turn - this.omega, -9 * dt, 9 * dt);
    if (input.face !== null && Math.abs(error) < 0.004 && Math.abs(this.omega) < 0.1) this.omega = 0;
    this.heading = wrap(this.heading + this.omega * dt);

    /* Speed that the ground allows in this direction. */
    const way = input.forward < 0 ? -1 : 1;
    let dx = Math.sin(this.heading) * way;
    let dz = -Math.cos(this.heading) * way;
    ground.surface(this.x, this.z, surf);
    const gradient = -(surf.nx * dx + surf.nz * dz) / surf.ny;
    const slope = Math.acos(Math.min(1, surf.ny)) * DEG;
    ground.snow(this.x, this.z, this.snow);
    this.sink += (sinkDepth(this.snow) - this.sink) * Math.min(1, dt / 0.25);
    let want = Math.abs(input.forward) * walkSpeed(gradient, Math.min(slope, WALK_LIMIT - 1), this.sink);
    if (way < 0) want = Math.min(want * 0.5, 0.6);
    if (input.face !== null) want *= Math.max(0, Math.cos(error)) ** 2;
    this.blocked = 'none';
    if (want > 0) {
      ground.surface(this.x + dx * 0.5, this.z + dz * 0.5, surf);
      const ahead = Math.acos(Math.min(1, surf.ny)) * DEG;
      /* Off ground that is too steep only downwards to where it gets flatter. */
      if (ahead > WALK_LIMIT && (ahead >= slope || gradient > 0)) {
        want = 0;
        this.blocked = 'steep';
      }
    }
    if (want > 0) {
      const probe = 0.3;
      const hit = this.solid(this.x + dx * probe, this.z + dz * probe, WALK_RADIUS);
      const into = hit ? -(dx * hit.nx + dz * hit.nz) : 0;
      if (hit && into > 0) {
        const free = Math.max(0, probe - hit.depth / Math.max(0.3, into));
        if (into > (input.face === null ? 0.8 : 0.985)) {
          want = Math.min(want, free < 0.012 ? 0 : free * 4);
          if (want < 0.05) this.blocked = 'solid';
        } else {
          /* Along the obstacle. */
          const k = into * (1 - free / probe);
          dx += hit.nx * k;
          dz += hit.nz * k;
          want *= 1 - 0.5 * into;
        }
      }
    }
    const signed = want * way;
    const rate = Math.abs(signed) < Math.abs(this.speed) || signed * this.speed < 0 ? 3 : 1.8;
    this.speed += clamp(signed - this.speed, -rate * dt, rate * dt);
    if (this.speed * way < 0) {
      dx = -dx;
      dz = -dz;
    }

    /* Two paces of the ground plane: the speed counts along the slope. */
    const flat = Math.sqrt(1 + gradient * gradient);
    const v = Math.abs(this.speed);
    let nx = this.x + (dx * v * dt) / flat;
    let nz = this.z + (dz * v * dt) / flat;
    let clear = false;
    for (let k = 0; k < 4 && !clear; k++) {
      const hit = this.solid(nx, nz, WALK_RADIUS);
      if (!hit || hit.depth < 1e-3) clear = true;
      else {
        nx += hit.nx * hit.depth;
        nz += hit.nz * hit.depth;
      }
    }
    if (!clear && this.solid(nx, nz, WALK_RADIUS)) {
      nx = this.x;
      nz = this.z;
      this.blocked = 'solid';
    }
    const mx = nx - this.x;
    const mz = nz - this.z;
    const moved = Math.hypot(mx, mz);
    if (moved * flat < v * dt * 0.5) this.speed *= Math.max(0, 1 - 12 * dt);
    this.x = nx;
    this.z = nz;
    this.distance += moved * flat;
    this.walkOn(dt, dt > 0 ? mx / dt : 0, dt > 0 ? mz / dt : 0, gradient);
    const h = ground.height(this.x, this.z) - this.sink - this.crouch(gradient);
    this.base += (h - this.base) * Math.min(1, dt / 0.09);
  }

  /** The feet reach further down on a slope, so the body is carried a little lower. */
  private crouch(gradient: number): number {
    return 0.012 + 0.4 * Math.min(0.7, Math.abs(gradient)) * (0.3 + 0.7 * this.sway) + 0.12 * this.sink;
  }

  /** Moves the feet: `vx`, `vz` is the velocity of the body in the ground plane. */
  private walkOn(dt: number, vx: number, vz: number, gradient: number): void {
    const v = Math.hypot(vx, vz);
    const step = stepLength(v, gradient, this.sink);
    /* Steps per second: from the way, or from the turn on the spot. */
    let pace = Math.max(v / step, Math.abs(this.omega) / 0.55);
    const going = v > 0.04 || Math.abs(this.omega) > 0.12;
    this.sway += clamp((going ? Math.min(1, 0.25 + v) : 0) - this.sway, -2.5 * dt, 2.5 * dt);
    const flying = this.boots.findIndex((b) => b.swing >= 0);
    if (going) pace = clamp(pace, 0.6, 2.3);
    else if (flying >= 0) pace = 1.5;
    else {
      /* One more step until the feet are side by side. */
      const k = this.untidy();
      if (k < 0) return;
      this.cycle = k * 0.5 + LIFT * 0.5;
      this.swung = false;
      pace = 1.5;
    }
    if (going && flying < 0 && this.sway < 0.05) {
      /* Off with the foot that has to go further. */
      const f = this.boots.map((b) => (b.at.x - this.x) * vx + (b.at.z - this.z) * vz);
      this.cycle = (this.omega > 0.12 && v < 0.04) || f[1] < f[0] - 0.02 ? 0.5 : 0;
      this.swung = false;
    }
    const before = this.cycle < 0.5 ? 0 : 1;
    this.cycle = (this.cycle + (pace * dt) / 2) % 1;
    const k = this.cycle < 0.5 ? 0 : 1;
    const u = (this.cycle * 2) % 1;
    if (k !== before) {
      this.swung = false;
      if (this.boots[before].swing >= 0) this.plant(before);
    }
    const b = this.boots[k];
    if (this.swung || u < LIFT) return;
    /* A slow walker does not move the foot slowly, but rests on both. */
    const rate = Math.max(pace / (LAND - LIFT), 1 / SWING);
    const land = LIFT + pace / rate;
    const start = b.swing < 0;
    if (start) {
      copySole(b.from, b.at);
      b.swing = 0;
    }
    b.swing += rate * dt;
    if (b.swing >= 1) {
      this.plant(k);
      this.swung = true;
      return;
    }
    /* Place of the foot at landing: half a stance ahead of the body. */
    const rest = (1 - b.swing) / rate;
    /* Climbing puts the weight over the toes, going down over the heels. */
    const poise = -0.17 * clamp(gradient, -0.5, 0.6);
    const lead = v > 1e-3 ? ((0.5 * (2 - land + LIFT) * step + poise) * Math.min(1, v / 0.4)) / v : 0;
    this.aim(start ? b.to : this.spare, k, this.x + vx * (rest + lead), this.z + vz * (rest + lead), this.heading + this.omega * rest);
    if (!start) mixSole(b.to, this.spare, Math.min(1, dt * 14) * (1 - b.swing ** 3));
    const w = b.swing;
    const s = w * w * w * (w * (w * 6 - 15) + 10);
    const { from, to, at } = b;
    copySole(at, from);
    mixSole(at, to, s);
    const arc = Math.sin(Math.PI * w);
    const reach = Math.hypot(to.x - from.x, to.z - from.z);
    at.y += arc * (0.035 + 0.055 * Math.min(1, reach / 0.6) + 0.7 * this.sink);
    const roll = this.speed < 0 ? 0 : Math.min(1, reach / 0.7);
    b.pitch = roll * (w < 0.5 ? -0.42 * Math.sin(2 * Math.PI * w) : 0.24 * Math.sin(Math.PI * (2 * w - 1)));
  }

  /** The foot that stands furthest from its place under a standing person, or -1. */
  private untidy(): number {
    let k = -1;
    let worst = 0.06;
    for (let i = 0; i < 2; i++) {
      const s = i ? 1 : -1;
      const p = this.boots[i].at;
      const d =
        Math.hypot(p.x - this.x - Math.cos(this.heading) * TRACK * s, p.z - this.z - Math.sin(this.heading) * TRACK * s) + 0.25 * Math.max(0, Math.abs(wrap(p.yaw - this.heading)) - 0.15);
      if (d > worst) {
        worst = d;
        k = i;
      }
    }
    return k;
  }

  private plant(k: number): void {
    const b = this.boots[k];
    copySole(b.at, b.to);
    b.swing = -1;
    b.pitch = 0;
    this.onStep?.(k, b.at.x, b.at.y, b.at.z, b.at.yaw, this.sink);
  }

  /** Footprint of foot `k` for a body at x, z. */
  private aim(out: Sole, k: number, x: number, z: number, heading: number): void {
    const s = k ? 1 : -1;
    out.x = x + Math.cos(heading) * TRACK * s;
    out.z = z + Math.sin(heading) * TRACK * s;
    out.yaw = heading + s * 0.09;
    this.settle(out);
  }

  /** Height and tilt of a sole on the snow: kicked in flatter than a steep or soft surface. */
  private settle(out: Sole): void {
    const n = this.ground.surface(out.x, out.z, this.surf);
    this.ground.snow(out.x, out.z, this.snow);
    const sink = sinkDepth(this.snow);
    out.y = n.h - sink;
    const flat = clamp(0.5 * (sink / 0.15) + 0.6 * sat((0.94 - n.ny) / 0.12), 0, 0.65);
    const l = 1 / Math.hypot(n.nx * (1 - flat), n.ny * (1 - flat) + flat, n.nz * (1 - flat));
    out.ux = n.nx * (1 - flat) * l;
    out.uy = (n.ny * (1 - flat) + flat) * l;
    out.uz = n.nz * (1 - flat) * l;
  }

  private stand(x: number, z: number, heading: number): void {
    this.x = x;
    this.z = z;
    this.heading = wrap(heading);
    this.speed = this.omega = this.sway = this.cycle = 0;
    this.swung = false;
    this.blocked = 'none';
    this.ground.snow(x, z, this.snow);
    this.sink = sinkDepth(this.snow);
    for (let k = 0; k < 2; k++) {
      const b = this.boots[k];
      this.aim(b.at, k, x, z, heading);
      copySole(b.from, b.at);
      copySole(b.to, b.at);
      b.swing = -1;
      b.pitch = 0;
    }
    const s = this.ground.surface(x, z, this.surf);
    const g = -(s.nx * Math.sin(heading) - s.nz * Math.cos(heading)) / s.ny;
    this.base = s.h - this.sink - this.crouch(g);
  }

  /* ------------------------------------------------------- taking the skis off and on */

  /** A free place beside the skis, on the side `side` if there is room. */
  private beside(x: number, z: number, heading: number, side: number): { x: number; z: number } {
    for (const s of [side, -side]) {
      const px = x + Math.cos(heading) * ASIDE * s;
      const pz = z + Math.sin(heading) * ASIDE * s;
      if (!this.solid(px, pz, WALK_RADIUS)) return { x: px, z: pz };
    }
    return { x, z };
  }

  private lay(state: SkierState, p: Pose): void {
    state.laid ??= [frame(), frame()];
    for (let k = 0; k < 2; k++) orient(state.laid[k], p.boots[k], 0);
  }

  private change(state: SkierState): void {
    const { a, b } = this;
    const taking = this.phase === 'taking';
    const t = this.clock;
    /* The feet leave or enter the bindings one after the other; the skis are picked up afterwards or laid down before. */
    const first = taking ? 0.18 : 0.46;
    const second = first + 0.2;
    const dip = taking ? ease((t - 0.56) / 0.17) * (1 - ease((t - 0.76) / 0.2)) : ease(t / 0.17) * (1 - ease((t - 0.24) / 0.2));
    const lead = this.leadFoot();
    const body = ease((t - first + 0.04) / 0.44);
    state.mode = 'walk';
    state.carry = taking ? t : 1 - t;
    state.gait.kind = 'walk';
    state.gait.phase = 0;
    state.gait.side = 0;
    state.gait.speed = 0;
    state.com.x = a.com.x + (b.com.x - a.com.x) * body;
    state.com.y = a.com.y + (b.com.y - a.com.y) * body - 0.2 * dip;
    state.com.z = a.com.z + (b.com.z - a.com.z) * body;
    state.vel.x = state.vel.y = state.vel.z = 0;
    state.speed = 0;
    state.heading = a.heading + wrap(b.heading - a.heading) * body;
    state.lean = a.lean + (b.lean - a.lean) * body;
    for (let k = 0; k < 2; k++) {
      state.flexion[k] = sat(a.flexion[k] + (b.flexion[k] - a.flexion[k]) * body + 0.55 * dip);
      const w = sat((t - (k === lead ? first : second)) / 0.19);
      const s = ease(w);
      const p = a.boots[k];
      const q = b.boots[k];
      const c = this.boots[k].at;
      const out = taking ? c : this.spare;
      copySole(out, p);
      mixSole(out, q, s);
      out.y += Math.sin(Math.PI * w) * (0.12 + 0.7 * this.sink);
      const ski = state.skis[k];
      orient(ski, out, 0);
      this.rest(ski, w > 0 && w < 1);
    }
    state.foreAft = state.counter = state.angulation = 0;
  }
  private readonly spare = sole();

  /** The foot on the side to which he steps goes first. */
  private leadFoot(): number {
    const h = this.a.heading;
    const side = (this.b.com.x - this.a.com.x) * Math.cos(h) + (this.b.com.z - this.a.com.z) * Math.sin(h);
    return side >= 0 ? 1 : 0;
  }

  /* ------------------------------------------------------------------ state */

  private read(state: SkierState, p: Pose): void {
    p.com.x = state.com.x;
    p.com.y = state.com.y;
    p.com.z = state.com.z;
    p.heading = state.heading;
    p.lean = state.lean;
    p.flexion[0] = state.flexion[0];
    p.flexion[1] = state.flexion[1];
    for (let k = 0; k < 2; k++) {
      const s = state.skis[k];
      const b = p.boots[k];
      b.x = s.pos.x;
      b.y = s.pos.y;
      b.z = s.pos.z;
      b.yaw = Math.atan2(s.fwd.x, -s.fwd.z);
      b.ux = s.up.x;
      b.uy = s.up.y;
      b.uz = s.up.z;
    }
  }

  private write(state: SkierState): void {
    const phase = this.cycle * 2 * Math.PI;
    const rx = Math.cos(this.heading);
    const rz = Math.sin(this.heading);
    /* Over the foot that carries, and highest when the legs pass each other. */
    const side = 0.018 * this.sway * Math.sin(phase);
    const x = this.x + rx * side;
    const z = this.z + rz * side;
    const y = this.base + this.tall - 0.016 * this.sway * Math.cos(2 * phase);
    const sx = Math.sin(this.heading) * this.speed;
    const sz = -Math.cos(this.heading) * this.speed;
    state.mode = 'walk';
    state.carry = 1;
    state.com.x = x;
    state.com.y = y;
    state.com.z = z;
    const n = this.ground.surface(this.x, this.z, this.surf);
    state.vel.x = sx;
    state.vel.y = -(n.nx * sx + n.nz * sz) / n.ny;
    state.vel.z = sz;
    state.speed = Math.abs(this.speed);
    state.heading = this.heading;
    /* The body stands upright: inclination against the surface normal. */
    const across = -(n.nx * rx + n.nz * rz) / n.ny;
    state.lean = Math.atan2(across / Math.sqrt(1 + across * across), n.ny);
    state.angulation = state.foreAft = state.counter = state.tuck = state.wedge = state.curvature = state.skid = state.airTime = state.spring = 0;
    state.stroke = -1;
    state.g = 1;
    state.polePlant[0] = state.polePlant[1] = 0;
    state.gait.kind = 'walk';
    state.gait.phase = this.cycle;
    state.gait.side = Math.abs(this.omega) > 0.12 ? Math.sign(this.omega) : 0;
    state.gait.speed = this.speed;
    for (let k = 0; k < 2; k++) {
      const b = this.boots[k];
      const ski = state.skis[k];
      orient(ski, b.at, b.pitch);
      this.rest(ski, b.swing >= 0);
      state.flexion[k] = sat(0.08 + (b.swing >= 0 ? 0.45 * Math.sin(Math.PI * b.swing) * this.sway : 0) + (b.at.y - this.base) * 0.8);
    }
  }

  private rest(ski: SkiState, lifted: boolean): void {
    ski.lifted = lifted;
    ski.contact = !lifted;
    ski.edge = ski.slip = ski.flex = 0;
    ski.load = lifted ? 0 : 400;
  }
}

interface Frame {
  pos: V3;
  fwd: V3;
  up: V3;
  right: V3;
}

const frame = (): Frame => ({ pos: { x: 0, y: 0, z: 0 }, fwd: { x: 0, y: 0, z: -1 }, up: { x: 0, y: 1, z: 0 }, right: { x: 1, y: 0, z: 0 } });

function copySole(a: Sole, b: Sole): void {
  a.x = b.x;
  a.y = b.y;
  a.z = b.z;
  a.yaw = b.yaw;
  a.ux = b.ux;
  a.uy = b.uy;
  a.uz = b.uz;
}

/** Moves a sole by the share `t` towards another one. */
function mixSole(a: Sole, b: Sole, t: number): void {
  a.x += (b.x - a.x) * t;
  a.y += (b.y - a.y) * t;
  a.z += (b.z - a.z) * t;
  a.yaw += wrap(b.yaw - a.yaw) * t;
  a.ux += (b.ux - a.ux) * t;
  a.uy += (b.uy - a.uy) * t;
  a.uz += (b.uz - a.uz) * t;
  const l = 1 / Math.hypot(a.ux, a.uy, a.uz);
  a.ux *= l;
  a.uy *= l;
  a.uz *= l;
}

/** Frame of a sole; `pitch` lifts the toe. */
function orient(out: Frame, s: Sole, pitch: number): void {
  let fx = Math.sin(s.yaw);
  let fz = -Math.cos(s.yaw);
  let fy = -(fx * s.ux + fz * s.uz) / s.uy;
  const l = 1 / Math.hypot(fx, fy, fz);
  fx *= l;
  fy *= l;
  fz *= l;
  const c = Math.cos(pitch);
  const q = Math.sin(pitch);
  out.pos.x = s.x;
  out.pos.y = s.y;
  out.pos.z = s.z;
  out.right.x = fy * s.uz - fz * s.uy;
  out.right.y = fz * s.ux - fx * s.uz;
  out.right.z = fx * s.uy - fy * s.ux;
  out.fwd.x = fx * c + s.ux * q;
  out.fwd.y = fy * c + s.uy * q;
  out.fwd.z = fz * c + s.uz * q;
  out.up.x = s.ux * c - fx * q;
  out.up.y = s.uy * c - fy * q;
  out.up.z = s.uz * c - fz * q;
}
