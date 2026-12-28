import type { ControlInput, Difficulty, Piste, ResortMeta, SkierState } from '../core/types';
import { neutralInput, Pilot, SkierSim } from '../physics';
import { steerAccel, techniqueOf } from '../physics/technique';
import { Contact, encounter, type Meeting, type Site } from './contact';
import type { Ground } from './ground';
import type { Obstacles } from './obstacles';
import { Seated } from './seated';

const NEAR = 70;
const FAR = 420;
/** Distances up to which others are moved in every picture and in every second one, m; `SMALL` on a phone, where a step of theirs stays below a pixel. */
const STEPS_FULL = [120, 260] as const;
const STEPS_SMALL = [60, 150] as const;
/** Gap and relative speed from which two skiers have come too close, m and m/s. */
export const CLOSE = 1.5;
export const FAST = 20 / 3.6;
/** Time that skiers look ahead, s, and its division. */
const AHEAD = 3.2;
export const STEPS = 8;
export const STRIDE = AHEAD / STEPS;

const SKILL: Record<Difficulty, [number, number]> = {
  novice: [0.1, 0.45],
  easy: [0.25, 0.75],
  intermediate: [0.4, 0.9],
  advanced: [0.6, 1],
  expert: [0.75, 1],
  freeride: [0.8, 1],
};

/** What becomes of somebody who was knocked over; 'stands' is for the patroller next to them. */
export type Fate = 'up' | 'sits' | 'lies' | 'stands';

export class Agent {
  readonly input: ControlInput = neutralInput();
  readonly contact: Contact;
  pilot!: Pilot;
  width = 20;
  /** Accumulated time for skiers that are updated less often. */
  acc = 0;
  still = 0;
  /** Time since the last start from a standstill, s. */
  under = 99;
  /** Falls in a row without a piece of skiing in between. */
  falls = 0;
  private upright = true;
  endX = 0;
  endZ = 0;
  /** Steering away from something solid ahead, and braking for it. */
  dodge = 0;
  slow = 0;
  look = 0;
  /** Braking and steering as carried out. */
  press = 0;
  lead = 0;
  /** People whose way could cross this one. */
  crowd = 0;
  /** Something is in the way. */
  busy = false;
  /** The way they are about to take, relative to where they are, for the others to see. */
  readonly way = new Float32Array(STEPS * 2);
  /** Shock after somebody came too close, s, and the side to which they turn away. */
  alarm = 0;
  away = 0;
  /** Time until the next break and what is left of the present one, s. */
  next = 60;
  rest = 0;
  edge = 1;
  fate: Fate = 'up';
  /** Sitting up after the fall. */
  seat: Seated | null = null;
  /** Time on the snow after the slide, s. */
  lain = 0;
  /** Belongs to an accident: is neither removed nor moved elsewhere. */
  kept = false;
  /** Drives this skier instead of the line; returns whether they look out for others meanwhile. */
  order: ((a: Agent, dt: number) => boolean) | null = null;
  /** Smallest gap to the player on this pass, m. */
  gap = 9;
  quiet = 0;

  constructor(readonly sim: SkierSim, site: Site) {
    this.contact = new Contact(sim, site);
  }

  get state(): SkierState {
    return this.sim.state;
  }

  /** Counts falls; somebody who has skied for a while starts from the beginning. */
  tally(): void {
    const up = this.sim.state.mode !== 'crash';
    if (this.upright && !up) this.falls++;
    else if (up && this.under > 8) this.falls = 0;
    this.upright = up;
  }
}

export interface Guest {
  state: SkierState;
  /** Places in the next `STEPS` steps of `STRIDE` seconds, x and z relative to the present one. */
  way: Float32Array;
}

export interface TrafficEvents {
  meet?: Meeting;
  /** The player and somebody passed each other with `gap` metres between them. */
  near?(a: Agent, gap: number, relative: number): void;
}

/** Other skiers on the runs around the player, driven by the same physics at reduced detail. */
export class Traffic {
  readonly states: SkierState[] = [];
  readonly agents: Agent[] = [];
  private readonly pistes: Piste[];
  private readonly site: Site;
  private frame = 0;
  private seed = 1;

  constructor(
    meta: ResortMeta,
    private readonly terrain: Ground,
    private readonly obstacles: Obstacles,
    private max: number,
    markers: Site['markers'] = null,
    private readonly small = false,
  ) {
    this.pistes = meta.pistes.filter((p) => p.groomed && p.line.length >= 40);
    this.site = { obstacles, markers, height: (x, z) => terrain.height(x, z) };
  }

  /** Changes how many there are: new ones come down the runs, those who are too many leave where nobody looks. */
  limit(n: number): void {
    this.max = n;
  }

  /** Too many, and out of the player's sight or far away. */
  private leaves(a: Agent, d: number, player: SkierState): boolean {
    if (this.agents.length <= this.max || d < NEAR) return false;
    if (d > 300) return true;
    const s = a.state.com;
    return (s.x - player.com.x) * Math.sin(player.heading) - (s.z - player.com.z) * Math.cos(player.heading) < 0;
  }

  private rand(): number {
    this.seed = (Math.imul(this.seed, 48271) + 11) & 0x7fffffff;
    return this.seed / 0x7fffffff;
  }

  /** A start on a piste in a ring around the player; close ones only behind the player's back. */
  private place(player: SkierState, first: boolean): { line: number[]; piste: Piste } | null {
    for (let tries = 0; tries < 24; tries++) {
      const p = this.pistes[Math.floor(this.rand() * this.pistes.length)];
      if (!p) return null;
      const i = Math.floor(this.rand() * (p.line.length / 2 - 12)) * 2;
      const dx = p.line[i] - player.com.x;
      const dz = p.line[i + 1] - player.com.z;
      const d = Math.hypot(dx, dz);
      if (d < (first ? 18 : NEAR) || d > FAR) continue;
      const ahead = (dx * player.vel.x + dz * player.vel.z) / (d * Math.max(1, player.speed));
      if (!first && ahead > 0.4 && d < 200) continue;
      return { line: p.line.slice(i), piste: p };
    }
    return null;
  }

  private spawn(a: Agent | null, player: SkierState, first: boolean): void {
    const at = this.place(player, first);
    if (!at) return;
    const [lo, hi] = SKILL[at.piste.difficulty];
    const skill = lo + (hi - lo) * this.rand();
    const style = skill < 0.3 ? 'school' : skill < 0.65 ? 'cruise' : 'carve';
    const width = at.piste.width * 0.72;
    const l = at.line;
    const side = (this.rand() - 0.5) * width * 0.5;
    const dx = l[2] - l[0];
    const dz = l[3] - l[1];
    const n = Math.hypot(dx, dz) || 1;
    const x = l[0] - (dz / n) * side;
    const z = l[1] + (dx / n) * side;
    if (this.obstacles.room(x, z, 2) < 1.2) return;
    for (const b of this.agents) if (b !== a && Math.hypot(b.state.com.x - x, b.state.com.z - z) < 14) return;
    const e = a ?? this.join(new SkierSim(this.terrain, { detail: 'lite' }));
    e.pilot = new Pilot(l, { skill, style, width, seed: Math.floor(this.rand() * 1e6) });
    e.state.skill = skill;
    this.settle(e, x, z, Math.atan2(dx, -dz), first ? 3 + 6 * skill : 1.5);
    e.width = width;
    e.endX = l[l.length - 2];
    e.endZ = l[l.length - 1];
    e.next = 30 + 120 * this.rand();
    e.edge = this.rand() < 0.5 ? -1 : 1;
  }

  private join(sim: SkierSim): Agent {
    const a = new Agent(sim, this.site);
    this.agents.push(a);
    this.states.push(sim.state);
    return a;
  }

  /** Puts somebody on the snow with nothing left of what they did before. */
  settle(a: Agent, x: number, z: number, heading: number, speed: number): void {
    a.sim.reset(x, z, heading, speed);
    a.contact.reset();
    a.input.assist = 0.9;
    a.acc = a.still = a.dodge = a.slow = a.look = a.press = a.lead = a.alarm = a.rest = a.lain = a.quiet = 0;
    a.under = 99;
    a.falls = 0;
    a.busy = false;
    a.gap = 9;
    a.fate = 'up';
    a.seat = null;
    a.kept = false;
    a.order = null;
  }

  /** Somebody who can be sent elsewhere: a new skier, or the one farthest away. */
  spare(player: SkierState, most: number): Agent | null {
    if (this.agents.length < most) return this.join(new SkierSim(this.terrain, { detail: 'lite' }));
    let far = 60;
    let best: Agent | null = null;
    for (const a of this.agents) {
      const d = Math.hypot(a.state.com.x - player.com.x, a.state.com.z - player.com.z);
      if (a.kept || d < far) continue;
      far = d;
      best = a;
    }
    return best;
  }

  /** Somebody whom something else moves until they are admitted. */
  enlist(sim: SkierSim): Agent {
    return new Agent(sim, this.site);
  }

  /** From now on this skier belongs to the others and stays for good. */
  admit(a: Agent): void {
    a.kept = true;
    a.next = Infinity;
    this.agents.push(a);
    this.states.push(a.state);
  }

  /** Skiers whom something else moves, for the others to look out for; whoever moves them fills in their way. */
  readonly guests: Guest[] = [];

  /** An accident is over for somebody: they ski on, or they start again elsewhere once nobody is near. */
  dismiss(a: Agent, on: boolean): void {
    a.kept = false;
    a.order = null;
    a.fate = 'up';
    if (!on) a.falls = 3;
  }

  /** Steps into which a frame has to be cut so that nobody passes through the player, 1 in the usual case. */
  parts(dt: number, player: SkierState): number {
    let most = 1;
    for (const { state: s } of this.agents) {
      const dx = s.com.x - player.com.x;
      const dz = s.com.z - player.com.z;
      const rel = Math.hypot(s.vel.x - player.vel.x, s.vel.z - player.vel.z);
      const reach = rel * dt + 1;
      if (dx * dx + dz * dz < reach * reach) most = Math.max(most, Math.ceil((rel * dt) / 0.35));
    }
    return Math.min(8, most);
  }

  update(dt: number, player: SkierState, me: Contact | null = null, events: TrafficEvents = {}): void {
    this.frame++;
    if (this.agents.length < this.max && this.pistes.length > 0) {
      const first = this.frame === 1;
      for (let k = first ? this.max : 1; k > 0; k--) this.spawn(null, player, first);
    }
    const px = player.com.x;
    const pz = player.com.z;
    const [near, mid] = this.small ? STEPS_SMALL : STEPS_FULL;
    for (let i = 0; i < this.agents.length; i++) {
      const a = this.agents[i];
      const s = a.state;
      const d = Math.hypot(s.com.x - px, s.com.z - pz);
      if (!a.kept && this.leaves(a, d, player)) {
        this.agents.splice(i, 1);
        this.states.splice(i--, 1);
        continue;
      }
      a.acc += dt;
      a.quiet -= dt;
      const every = d < near ? 1 : d < mid ? 2 : 4;
      if ((this.frame + i) % every !== 0) continue;
      const step = a.acc;
      a.acc = 0;
      if (this.down(a, step)) continue;
      this.command(a, player, me !== null, step);
      a.contact.advance(step, a.input);
      if (a.alarm > 0) this.gesture(a, step);

      a.still = s.speed < 0.4 ? a.still + step : 0;
      a.under = s.speed < 0.6 ? 0 : a.under + step;
      a.tally();
      if (a.kept) continue;
      const finished = Math.hypot(s.com.x - a.endX, s.com.z - a.endZ) < 18;
      const lost = Math.abs(a.pilot.debug.offset) > a.width + 12 && this.terrain.terrain.pisteDistance(s.com.x, s.com.z) < -12;
      if (d > FAR * 1.25 || (d > NEAR && (finished || lost || a.falls > 2 || (a.still > 12 && a.rest <= 0))) || !Number.isFinite(s.com.y)) this.spawn(a, player, false);
    }
    this.meet(dt, player, me, events);
  }

  /** Somebody hurt, or who looks after them, stays where they are. True while they need no simulation. */
  private down(a: Agent, dt: number): boolean {
    const s = a.state;
    if (a.fate === 'stands') {
      if (s.mode === 'crash' || s.speed > 0.7) return false;
      s.vel.x = s.vel.y = s.vel.z = s.speed = 0;
      return true;
    }
    if (s.mode !== 'crash') {
      a.lain = 0;
      return false;
    }
    if (a.fate === 'up') return false;
    if (s.speed < 0.45) a.lain += dt;
    if (a.lain < 0.16) return false;
    if (a.fate === 'sits') {
      /* A moment on the snow, then they sit up. Who lies too awkwardly for that waits for help as they are. */
      if (!a.seat) {
        a.seat = new Seated();
        if (!a.seat.plan(s, this.terrain)) a.fate = 'lies';
      } else if (a.lain < 1.1) a.lain += dt;
      else a.seat.step(s, this.terrain, dt);
    }
    return true;
  }

  private meet(dt: number, player: SkierState, me: Contact | null, events: TrafficEvents): void {
    const n = this.agents.length;
    for (let i = 0; i < n; i++) {
      const a = this.agents[i];
      const p = a.state.com;
      for (let j = i + 1; j < n; j++) {
        const q = this.agents[j].state.com;
        const x = p.x - q.x;
        const z = p.z - q.z;
        if (x * x + z * z < 9) encounter(a.contact, this.agents[j].contact, dt);
      }
      if (!me) continue;
      const x = p.x - player.com.x;
      const z = p.z - player.com.z;
      if (x * x + z * z > 36) {
        a.gap = 9;
        continue;
      }
      const vx = a.state.vel.x - player.vel.x;
      const vz = a.state.vel.z - player.vel.z;
      const relative = Math.hypot(vx, vz);
      const gap = encounter(me, a.contact, dt, events.meet);
      if (me.met === a.contact && me.metLeft > 0) {
        a.gap = 9;
        a.quiet = 3;
        continue;
      }
      /* Shoulders and skis reach half a metre from the centre on both sides. */
      a.gap = Math.min(a.gap, gap - 0.5);
      if (a.gap < CLOSE && relative > FAST && x * vx + z * vz > 0 && a.quiet <= 0 && a.state.mode !== 'crash' && player.mode !== 'crash') {
        events.near?.(a, Math.max(0, a.gap), relative);
        a.quiet = 4;
      }
    }
  }

  /** Startles somebody: they turn away from the player, brake and shake a pole. */
  scare(a: Agent, player: SkierState): void {
    const s = a.state;
    const side = (player.com.x - s.com.x) * Math.cos(s.heading) + (player.com.z - s.com.z) * Math.sin(s.heading);
    a.alarm = 2.6;
    a.away = side > 0 ? -1 : 1;
  }

  private gesture(a: Agent, dt: number): void {
    a.alarm -= dt;
    const s = a.state;
    if (s.mode !== 'ski' && s.mode !== 'idle') return;
    const t = 2.6 - a.alarm;
    /* First both arms go up, then the pole on the side of the other skier is shaken. */
    const start = Math.max(0, 1 - Math.abs(t - 0.22) / 0.22);
    const shake = t > 0.8 ? Math.max(0, Math.sin(Math.min(1, (t - 0.8) / 1.6) * Math.PI)) * (0.6 + 0.4 * Math.sin(t * 19)) : 0;
    const k = a.away > 0 ? 0 : 1;
    s.polePlant[k] = Math.max(s.polePlant[k], start * 0.9, shake);
    s.polePlant[1 - k] = Math.max(s.polePlant[1 - k], start * 0.8);
  }

  private command(a: Agent, player: SkierState, watched: boolean, dt: number): void {
    const { input } = a;
    const s = a.state;
    if (a.order) {
      if (a.order(a, dt)) this.foresee(a, player, dt);
      else a.busy = false;
      return;
    }
    a.pilot.drive(s, this.terrain, input);
    input.assist = 0.9;
    if (a.falls > 1 && a.rest <= 0 && s.speed < 1.5 && s.mode !== 'crash') {
      /* Too steep or too narrow for them: they get their breath back first. */
      a.rest = 12;
      a.falls = 1;
    }
    this.pause(a, player, watched, dt);
    /* Faster than one feels safe with: a skidded turn, not only a longer traverse. */
    const over = s.speed / Math.max(3, a.pilot.debug.planned) - 1.35;
    if (over > 0 && s.mode === 'ski') input.brake = Math.max(input.brake, Math.min(0.5, over));
    /* Among others everybody takes some speed off. */
    if (a.crowd > 1 && s.speed > 15) {
      input.brake = Math.max(input.brake, Math.min(0.45, (s.speed - 15) * 0.06 * a.crowd));
      input.tuck = 0;
    }
    this.foresee(a, player, dt);
    /* Skis are turned across and stood on step by step, not from one moment to the next. */
    a.press = Math.min(input.brake, a.press + (a.busy ? 4 : 2) * dt);
    if (s.speed > 4) input.brake = a.press;
    const swing = (a.busy ? 11 : 6) * dt;
    a.lead += Math.max(-swing, Math.min(swing, input.steer - a.lead));
    input.steer = a.lead;
    if (a.alarm > 1.6) {
      input.steer = Math.max(-1, Math.min(1, input.steer * 0.3 + a.away * 0.7));
      input.brake = Math.max(input.brake, 0.7);
      input.push = false;
    }
  }

  /** Breaks at the edge of the piste, never in the middle; before going on they look uphill. */
  private pause(a: Agent, player: SkierState, watched: boolean, dt: number): void {
    const { input } = a;
    const s = a.state;
    if (a.rest > 0) {
      a.rest -= dt;
      if (a.rest <= 0 && this.above(a, player, watched)) a.rest = 0.6;
      input.steer = input.wedge = input.tuck = 0;
      input.push = false;
      input.brake = 1;
      return;
    }
    a.next -= dt;
    if (a.next > 0 || s.mode !== 'ski') return;
    const { offset, headingError } = a.pilot.debug;
    const target = a.width * 0.5;
    if (offset * a.edge > target - 0.8) {
      a.rest = 7 + 14 * this.rand();
      a.next = 60 + 120 * this.rand();
      a.edge = this.rand() < 0.5 ? -1 : 1;
      return;
    }
    if (a.next < -14) {
      a.next = 40;
      return;
    }
    input.steer = Math.max(-1, Math.min(1, (a.edge * 0.55 - headingError) * 1.4));
    if (s.speed > 6) input.brake = Math.max(input.brake, 0.5);
  }

  /** Somebody comes down on this place within the next seconds. */
  private above(a: Agent, player: SkierState, watched: boolean): boolean {
    const p = a.state.com;
    const comes = (o: SkierState): boolean => {
      if (o === a.state || o.speed < 2 || o.com.y < p.y + 0.5) return false;
      const dx = p.x - o.com.x;
      const dz = p.z - o.com.z;
      const t = (dx * o.vel.x + dz * o.vel.z) / (o.speed * o.speed);
      return t > 0 && t < 4.5 && Math.hypot(dx - o.vel.x * t, dz - o.vel.z * t) < 6;
    };
    if (watched && comes(player)) return true;
    for (const b of this.agents) if (comes(b.state)) return true;
    return false;
  }

  /**
   * Looks three seconds ahead: follows the way that every possible turn would take, against trunks, posts and walls on
   * it and against the ways of the others, and takes the one that differs least from what the skier wants.
   * Others show by their stance where they are about to turn, so their next turn counts, not only the present one.
   * A turn that was begun is kept unless another one is clearly better: skis need half a second to come round.
   */
  private foresee(a: Agent, player: SkierState, dt: number): void {
    const s = a.state;
    const { input } = a;
    a.look -= dt;
    if (s.speed < 1.2 || s.mode !== 'ski') {
      a.slow = a.crowd = 0;
      a.busy = false;
      if (a.look <= 0) {
        a.look = 0.2;
        this.trace(s, a.way, 0, 3);
      }
      return;
    }
    if (a.look <= 0) {
      a.look = a.busy ? 0.1 : 0.14;
      this.choose(a, player);
    }
    if (!a.busy) return;
    input.steer = a.dodge;
    if (a.slow > 0.15) {
      /* Slow skiers who throw their skis across at once lose their balance. */
      input.brake = Math.max(input.brake, a.slow * Math.min(1, 0.35 + s.speed / 14));
      input.tuck = 0;
      input.push = false;
    }
  }

  /** The way of the next seconds with the curvature `k` and the deceleration `stop`, relative to the present place. */
  private trace(s: SkierState, way: Float32Array, k: number, stop: number): void {
    const v0 = Math.hypot(s.vel.x, s.vel.z);
    let x = 0;
    let z = 0;
    let h = v0 > 0.3 ? Math.atan2(s.vel.x, -s.vel.z) : s.heading;
    const k0 = Math.max(-0.3, Math.min(0.3, s.curvature));
    for (let i = 0; i < STEPS; i++) {
      const t = (i + 1) * STRIDE;
      const v = s.mode === 'crash' ? Math.max(0, v0 - 3.5 * t) : Math.max(Math.min(1, v0), v0 - stop * Math.max(0, t - 0.4));
      /* A new turn takes hold within about 0.4 s and is not held for longer than 1.7 s. */
      const now = t < 1.8 ? k + (k0 - k) * Math.exp(-(t - STRIDE / 2) / 0.45) : k * 0.3;
      h += now * v * STRIDE;
      x += Math.sin(h) * v * STRIDE;
      z -= Math.cos(h) * v * STRIDE;
      way[i * 2] = x;
      way[i * 2 + 1] = z;
    }
  }

  private readonly others: SkierState[] = [];
  private readonly ways: Float32Array[] = [];
  /** Others behind a skier have to look out themselves. */
  private readonly weight = new Float64Array(16);
  private readonly mine = new Float32Array(STEPS * 2);
  private readonly theirs = new Float32Array(STEPS * 2);

  private choose(a: Agent, player: SkierState): void {
    const s = a.state;
    const want = a.input.steer;
    const { others, ways, weight } = this;
    others.length = ways.length = 0;
    const x = s.com.x;
    const z = s.com.z;
    const v = Math.max(1, Math.hypot(s.vel.x, s.vel.z));
    const add = (o: SkierState, way: Float32Array): void => {
      const dx = o.com.x - x;
      const dz = o.com.z - z;
      const r2 = dx * dx + dz * dz;
      if (r2 > 4900 || others.length >= 12) return;
      const wx = o.vel.x - s.vel.x;
      const wz = o.vel.z - s.vel.z;
      const w2 = wx * wx + wz * wz;
      const t = w2 > 0.01 ? Math.max(0, Math.min(AHEAD, -(dx * wx + dz * wz) / w2)) : 0;
      /* Both can turn: what could still become close counts. */
      if (Math.hypot(dx + wx * t, dz + wz * t) > 8 + 4 * t) return;
      const ahead = (dx * s.vel.x + dz * s.vel.z) / (Math.sqrt(r2) * v + 1e-6);
      weight[others.length] = o.mode === 'crash' ? 2 : ahead > 0.25 ? 1 : ahead > -0.25 ? 0.8 : 0.4;
      others.push(o);
      ways.push(way);
    };
    this.trace(player, this.theirs, player.curvature, 0);
    add(player, this.theirs);
    for (const b of this.agents) if (b !== a) add(b.state, b.way);
    for (const g of this.guests) add(g.state, g.way);

    a.crowd = others.length;
    const most = steerAccel(v, G, techniqueOf(s)) / (v * v);
    const free = this.cost(s, want * most, 0);
    if (free < 0.08) {
      a.busy = false;
      a.slow = 0;
      this.trace(s, a.way, want * most, 0);
      return;
    }
    const inside = this.terrain.terrain.pisteDistance(x, z) > 1.5;
    if (inside) this.trace(s, this.mine, want * most, 0);
    let best = Infinity;
    let turn = want;
    let brake = 0;
    for (let k = -2; k < TURNS.length; k++) {
      const steer = k < 0 ? want : TURNS[k];
      const stops = k === -1 || k >= TURNS.length - 3;
      let c = k === -2 ? free : this.cost(s, steer * most, stops ? BRAKING : 0);
      c += 0.15 * Math.abs(steer - want) + (stops ? 0.12 : 0);
      if (inside && this.strays(s)) c += 0.3;
      if (a.busy) c += steer * a.dodge < 0 ? 0.6 : 0.2 * Math.abs(steer - a.dodge);
      if (c >= best) continue;
      best = c;
      turn = steer;
      brake = stops ? 0.8 : 0;
    }
    a.busy = true;
    a.dodge = turn;
    a.slow = Math.max(brake, Math.min(1, best * 0.7 - 0.2));
    this.trace(s, a.way, turn * most, a.slow > 0.4 ? BRAKING : 0);
  }

  /** Danger on the way with the curvature `k` and the deceleration `stop`, 0 when it is free. */
  private cost(s: SkierState, k: number, stop: number): number {
    const { others, ways, weight, obstacles, mine } = this;
    this.trace(s, mine, k, stop);
    const ox = s.com.x;
    const oz = s.com.z;
    let sx = ox;
    let sz = oz;
    let danger = 0;
    let end = AHEAD;
    for (let i = 1; i < STEPS; i += 2) {
      const x = ox + mine[i * 2];
      const z = oz + mine[i * 2 + 1];
      /* The farther ahead, the less certain the way. */
      const hit = obstacles.sweep(sx, sz, x, z, 0.65 + 0.16 * i);
      if (hit) {
        end = (i - 1 + 2 * hit.t) * STRIDE;
        danger = 3.2 * (1 - end / (AHEAD + 0.8));
        break;
      }
      sx = x;
      sz = z;
    }
    for (let j = 0; j < others.length; j++) {
      const o = others[j];
      const w = ways[j];
      const margin = o.mode === 'crash' ? 2.8 : 2;
      let x0 = o.com.x - ox;
      let z0 = o.com.z - oz;
      let worst = 0;
      for (let i = 0; i < STEPS && i * STRIDE < end; i++) {
        /* Closest approach within the step, not only at its end: two skiers can close by five metres in it. */
        const x1 = o.com.x - ox + w[i * 2] - mine[i * 2];
        const z1 = o.com.z - oz + w[i * 2 + 1] - mine[i * 2 + 1];
        const ex = x1 - x0;
        const ez = z1 - z0;
        const e2 = ex * ex + ez * ez;
        const u = e2 > 1e-6 ? Math.max(0, Math.min(1, -(x0 * ex + z0 * ez) / e2)) : 0;
        const d = Math.hypot(x0 + ex * u, z0 + ez * u);
        const t = (i + u) * STRIDE;
        const need = margin + 0.75 * t;
        if (d < need) {
          const closing = Math.sqrt(e2) / STRIDE;
          worst = Math.max(worst, (1 - d / need) * (1 - t / (AHEAD + 0.8)) * Math.min(1.3, 0.35 + closing / 6));
        }
        x0 = x1;
        z0 = z1;
      }
      danger += 3.2 * weight[j] * worst;
    }
    return danger;
  }

  /** The way that was tried last ends beside the piste. */
  private strays(s: SkierState): boolean {
    const { mine } = this;
    return this.terrain.terrain.pisteDistance(s.com.x + mine[STEPS * 2 - 2], s.com.z + mine[STEPS * 2 - 1]) < 0.5;
  }
}

const G = 9.81;
/** Steering that is tried besides the one that the skier wants; the last three while braking. */
const TURNS = [-1, 1, -0.5, 0.5, 0, 0, -0.6, 0.6] as const;
/** Deceleration of a skidded turn, m/s2. */
const BRAKING = 3;

/**
 * Racers on the same line keep room for each other: the one behind brakes, two side by side move apart.
 * `second` decides who gives way when they are level. Whoever is much slower is not followed but passed (`Pilot.around`).
 */
export function keepRoom(s: SkierState, o: SkierState, input: ControlInput, second: boolean): void {
  if (o.mode === 'lift' || Math.abs(o.com.y - s.com.y) > 4) return;
  const dx = o.com.x - s.com.x;
  const dz = o.com.z - s.com.z;
  const far = 5 + s.speed * 0.8;
  if (dx * dx + dz * dz > far * far) return;
  const sin = Math.sin(s.heading);
  const cos = Math.cos(s.heading);
  const along = dx * sin - dz * cos;
  const side = dx * cos + dz * sin;
  const apart = Math.abs(side);
  if (apart > 2.4 || along < -2.5) return;
  const closing = (s.vel.x - o.vel.x) * sin - (s.vel.z - o.vel.z) * cos;
  /* Nobody brakes for people who stand level at the side. */
  if (along > 1 || (along > -1 && second && o.speed > 1)) {
    const gap = Math.max(0.5, along - 2.2);
    /* Deceleration that ends the approach before the skis of the other. */
    const need = closing > 0 ? (closing * closing) / (2 * gap) : 0;
    const near = Math.max(0, 1 - along / (3 + s.speed * 0.25));
    const follow = 1 - Math.max(0, Math.min(1, (closing - 5) / 4));
    const brake = Math.min(1, need / 3.5 + near * 0.35) * (1 - apart / 2.4) * follow;
    input.brake = Math.max(input.brake, brake);
    if (brake > 0.05) input.tuck = 0;
  }
  if (closing > 1.5 && o.speed < 3 && s.speed < 7 && along > 0 && along < 4 + 2 * closing && apart < 1.8) {
    /* Slow enough to turn, a racer goes round somebody who stands ahead; skis that brake do not turn. */
    input.steer = side > 0 || (side === 0 && second) ? -0.8 : 0.8;
    input.brake = Math.min(input.brake, 0.3);
  } else if (Math.abs(along) < 2.5 && apart < 2) {
    const away = side > 0 || (side === 0 && second) ? -1 : 1;
    /* The same steering moves a fast skier much farther. */
    const push = 0.5 * Math.min(1, 6 / Math.max(1, s.speed));
    input.steer = Math.max(-1, Math.min(1, input.steer + away * push * (1 - apart / 2)));
  }
}

/** Where racer `i` crosses the finish, m to the right of the line: in turns left and right of the middle, which stays free, and within the last gate. */
export const finishLane = (i: number): number => (i % 2 ? 1 : -1) * Math.max(1.5, 3.5 - (i >> 1));

/** Racers brake straight on behind the finish line, each in the lane they came in. Skis across the way only hold while nobody steers. */
export function stopBehind(f: { x: number; z: number; dx: number; dz: number }, s: SkierState, input: ControlInput, i: number): void {
  const x = s.com.x - f.x;
  const z = s.com.z - f.z;
  const past = x * f.dx + z * f.dz;
  const side = z * f.dx - x * f.dz;
  /* The skis take most of a second to come across. The later one starts, the earlier that begins, so nobody has to pass those who stand. */
  if (past < -(0.3 + 0.15 * i) * s.speed || past > 150 || Math.abs(side) > 40) return;
  input.tuck = 0;
  input.brake = 1;
  input.steer = 0;
}
