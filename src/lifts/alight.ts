import type { TerrainSampler, V3 } from '../core/types';
import { Walker, type WalkInput } from '../physics/walk';
import type { ExitPath } from './exit';
import { hypot2 } from './hypot';
import type { Person } from './people';
import { across } from './unload';

/** Place beside the way out on which somebody puts his skis on. */
export interface Berth {
  x: number;
  z: number;
  /** Direction of the skis, across the slope. */
  heading: number;
  /** Metres along the way and to its right. */
  off: number;
  side: number;
  /** Close to another one: only when the rest are taken. */
  tight: boolean;
  by: Person | null;
}

/** What the people who leave a cabin have to know of the station. */
export interface Station {
  exit: ExitPath;
  /** Metres on foot, and from which one on there is snow under the boots. */
  walk: number;
  snow: number;
  /** Two people fit through the door side by side. */
  wide: boolean;
  /** Platform or snow at a place `along` metres on the way. */
  floor: (x: number, z: number, along: number) => number;
  /** Circles of everything solid: x, z, radius. */
  solid: Float32Array;
  /** In the station or on the way of its carriers. */
  inside: (x: number, z: number) => boolean;
}

/** The player among them. */
export interface Other {
  com: V3;
  vel: V3;
}

/** Pace of people who carry their skis, m/s, and how quickly they reach it and turn, m/s2 and rad/s. */
const PACE = 1.35;
const START = 1.1;
const TURN = 3;
/** Distance to the one ahead on foot and on skis, and half the width of a person who walks, metres. */
const BEHIND = 0.72;
const BEHIND_SKIS = 2;
const BESIDE = 1.2;
const HALF = 0.5;
/** Way from the seat through the door, and how far from its middle people go through a narrow and a wide one, metres. */
const DOOR = 2.6;
const DOOR_HALF = 0.22;
const DOOR_WIDE = 0.5;
/** Room to somebody who stands in the way, metres. */
const PASS = 1.15;
/** Metres before the place for the skis at which people leave the way. */
const BRANCH = 2.2;
/** Places for the skis: metres behind the end of the walk, distance to the middle of the way, steepest slope. */
const ROWS = 17;
const SIDES = [1.7, 2.3, 3, 3.8];
const STEEP = Math.tan((16 * Math.PI) / 180);
/** Points along a pair of skis from the boots, and the room around each, metres. */
const SKIS = [-0.75, 0, 0.92];
const APART = 0.72;
/** Berths on one side whose skiers would be in each other's way are this close along the way, metres. */
const ROW = 1.7;
/** Seconds after which somebody puts the skis on where he is, and for which he waits for the player and for others. */
const LATE = 7;
const PATIENCE = 5;
const PATIENCE_LONG = 12;
/** Who is nearer to the door, and beyond it who is further on the way. */
const turn = (off: number, side: number) => (off < DOOR ? off - Math.abs(side) : off);

const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);

/** Ways of the people who come out of the cabins of one lift: on foot to the snow, onto the skis, and down to the run. */
export class Alighting {
  readonly berths: Berth[] = [];
  private readonly at = { x: 0, z: 0, hx: 0, hz: -1 };
  private readonly to: WalkInput = { forward: 0, turn: 0, face: null };
  private readonly end: number;
  /** Sides on which people walk along the way and through the door: left and right. */
  private readonly lanes: readonly [number, number];
  private readonly doors: readonly [number, number];
  /* Whom `solid` leaves out, and the others. */
  private self: Person | null = null;
  private others: readonly Person[] = [];
  private me: Other | null = null;
  private readonly hit = { nx: 0, nz: 1, depth: 0 };

  constructor(private readonly s: Station, private readonly ground: TerrainSampler) {
    this.end = s.exit.pts.length / 2 - 1;
    let free = 3;
    for (let u = DOOR; u < s.walk; u += 0.5) {
      this.place(u, 0);
      free = Math.min(free, this.room(this.at.x, this.at.z));
    }
    const lane = clamp(free - 0.4, 0.15, 0.7);
    const door = s.wide ? DOOR_WIDE : DOOR_HALF;
    this.lanes = [this.inside(-lane, DOOR, s.walk), this.inside(lane, DOOR, s.walk)];
    this.doors = [this.inside(-door, 0, DOOR), this.inside(door, 0, DOOR)];
    this.plan();
  }

  /** As far to the side as people can go one behind the other: on the inner side of a sharp bend their distance shrinks. */
  private inside(side: number, from: number, to: number): number {
    const { at } = this;
    for (let c = side; Math.abs(c) > 0.1; c -= 0.05 * Math.sign(side)) {
      let least = Infinity;
      for (let u = from - 0.5; u < to; u += 0.1) {
        this.place(u, c);
        const { x, z } = at;
        this.place(u + BEHIND, c);
        least = Math.min(least, hypot2(at.x - x, at.z - z));
      }
      if (least > 0.5) return c;
    }
    return 0.1 * Math.sign(side);
  }

  /** Somebody leaves his place in a cabin: he starts from where he stands in it. */
  begin(p: Person, speed: number): void {
    this.place(0, 0);
    const { x, z, hx, hz } = this.at;
    p.off = (p.x - x) * hx + (p.z - z) * hz;
    p.side = (p.x - x) * -hz + (p.z - z) * hx;
    p.v = speed;
    p.wait = p.clock = 0;
    this.leave(p);
  }

  /** One step of somebody on his way. */
  step(p: Person, dt: number, others: readonly Person[], me: Other | null): void {
    this.others = others;
    this.me = me;
    if (p.s.carry === 0) this.glide(p, dt);
    else if (p.walker?.phase === 'walk' || p.walker?.busy) this.dress(p, dt);
    else this.walk(p, dt);
  }

  /** Speed at which the player does not run into anybody on his way out. */
  free(others: readonly Person[], x: number, z: number, heading: number): number {
    const hx = Math.sin(heading);
    const hz = -Math.cos(heading);
    let top = 9;
    for (const q of others) {
      if (q.stage !== 'off') continue;
      const ex = q.x - x;
      const ez = q.z - z;
      const along = ex * hx + ez * hz;
      if (along < 0.15 || along > BEHIND + 1 || Math.abs(ez * hx - ex * hz) > HALF) continue;
      top = Math.min(top, Math.max(0, q.s.vel.x * hx + q.s.vel.z * hz + (along - BEHIND) * 1.5));
    }
    return top;
  }

  /** The player is at the end of his way at once: whoever is there stands beside him. */
  makeRoom(others: readonly Person[], x: number, z: number): void {
    for (const p of others) {
      if (p.stage !== 'off' || hypot2(p.x - x, p.z - z) > 1) continue;
      const side = Math.sign(p.side || p.sway) * PASS;
      if (this.files(p)) p.side = side;
      else if (p.s.carry === 0) {
        this.place(p.off, side);
        p.set(this.at.x, this.at.z, Math.atan2(p.hx, -p.hz));
      }
    }
  }

  /** He is gone. */
  leave(p: Person): void {
    if (p.berth?.by === p) p.berth.by = null;
    p.berth = null;
    p.walker?.stop();
  }

  /* --------------------------------------------------------------- places */

  /** Point `off` metres along the way and `side` metres to its right, with the direction of the way there. */
  private place(off: number, side: number): void {
    const { at } = this;
    this.point(off + 0.8);
    const ax = at.x;
    const az = at.z;
    this.point(off - 0.8);
    const dx = ax - at.x;
    const dz = az - at.z;
    const l = hypot2(dx, dz);
    this.point(off);
    if (l > 0.05) {
      at.hx = dx / l;
      at.hz = dz / l;
    }
    at.x -= at.hz * side;
    at.z += at.hx * side;
  }

  private point(off: number): void {
    const { pts, heading } = this.s.exit;
    const { at, end } = this;
    if (off >= end) {
      at.x = pts[end * 2] + Math.sin(heading) * (off - end);
      at.z = pts[end * 2 + 1] - Math.cos(heading) * (off - end);
      return;
    }
    // Before its first point the way goes on straight.
    const i = Math.max(0, Math.floor(off));
    at.x = pts[i * 2] + (pts[i * 2 + 2] - pts[i * 2]) * (off - i);
    at.z = pts[i * 2 + 1] + (pts[i * 2 + 3] - pts[i * 2 + 1]) * (off - i);
  }

  private room(x: number, z: number): number {
    const { solid } = this.s;
    let d = 3;
    for (let i = 0; i < solid.length; i += 3) d = Math.min(d, hypot2(solid[i] - x, solid[i + 1] - z) - solid[i + 2]);
    return d;
  }

  /** Looks for places on both sides of the way, nearest to the station first, that leave its middle free. */
  private plan(): void {
    const { walk, inside } = this.s;
    const h = (x: number, z: number) => this.ground.height(x, z);
    this.place(walk, 0);
    const taken: number[] = [];
    const ends = (x: number, z: number, a: number) => SKIS.map((q) => [x + Math.sin(a) * q, z - Math.cos(a) * q] as const);
    // The player puts his on where the walk ends.
    for (const q of ends(this.at.x, this.at.z, across(h, this.at.x, this.at.z, Math.atan2(this.at.hx, -this.at.hz)))) taken.push(...q);
    const middle: number[] = [];
    for (let u = 0; u < walk + ROWS + 3; u += 0.5) {
      this.place(u, 0);
      middle.push(this.at.x, this.at.z);
      // And the way around him.
      if (Math.abs(u - walk) < PASS + 0.6)
        for (const side of [-PASS, PASS]) {
          this.place(u, side);
          middle.push(this.at.x, this.at.z);
        }
    }
    const near = (list: number[], x: number, z: number) => {
      let d = Infinity;
      for (let i = 0; i < list.length; i += 2) d = Math.min(d, hypot2(list[i] - x, list[i + 1] - z));
      return d;
    };
    const free = (x: number, z: number) => !inside(x, z) && this.room(x, z) > 0.45 && near(taken, x, z) > APART && near(middle, x, z) > APART;
    for (const tight of [false, true])
      for (let r = 0; r < ROWS; r += 0.5)
        for (const w of SIDES)
          for (const side of [w, -w]) {
            const off = walk + r;
            // Whoever is further out would have to wait for the one between him and the way.
            if (!tight && this.berths.some((b) => b.side * side > 0 && Math.abs(b.off - off) < ROW)) continue;
            this.place(off, side);
            const { x, z } = this.at;
            if (hypot2(h(x + 0.5, z) - h(x - 0.5, z), h(x, z + 0.5) - h(x, z - 0.5)) > STEEP) continue;
            const heading = across(h, x, z, Math.atan2(this.at.hx, -this.at.hz));
            const skis = ends(x, z, heading);
            if (!skis.every(([a, b]) => free(a, b)) || !this.clear(off, side)) continue;
            for (const q of skis) taken.push(...q);
            this.berths.push({ x, z, heading, off, side, tight, by: null });
          }
    this.last = this.berths.reduce((u, b) => Math.max(u, b.off), walk);
  }
  /** Where the last place is, metres along the way. */
  private last = 0;

  /** Nothing solid and no step between the way and a place beside it. */
  private clear(off: number, side: number): boolean {
    let y = NaN;
    for (let t = 0; t <= 1; t += 0.125) {
      this.place(off - BRANCH * (1 - t), side * t);
      const h = this.ground.height(this.at.x, this.at.z);
      if (this.room(this.at.x, this.at.z) < 0.4 || Math.abs(h - y) > 0.35) return false;
      y = h;
    }
    return true;
  }

  /** The nearest free place, rather on his own side. */
  private choose(p: Person): Berth | null {
    let best: Berth | null = null;
    let cost = Infinity;
    for (const b of this.berths) {
      if ((b.by && b.by !== p && b.by.berth === b && b.by.stage === 'off') || b.off < p.off + BRANCH - 0.5) continue;
      const c = b.off + 0.5 * Math.abs(b.side) + (b.side * p.sway < 0 ? 2.5 : 0) + (b.tight ? 12 : 0);
      if (c < cost) {
        cost = c;
        best = b;
      }
    }
    return best;
  }

  /* -------------------------------------------------------------- on foot */

  /** In a file out of the cabin and along the way, the skis in the hand. */
  private walk(p: Person, dt: number): void {
    if (!p.berth && p.off > 0 && (p.berth = this.choose(p))) p.berth.by = p;
    const { berth } = p;
    if (berth && p.off > Math.max(berth.off - BRANCH, this.s.snow)) return this.turnOff(p, dt);
    const door = p.off < DOOR;
    const { wide } = this.s;
    const [left, right] = door ? this.doors : this.lanes;
    let top = PACE;
    // One after the other, whoever is nearer to the door first; through a narrow one nobody goes beside another one.
    const mine = turn(p.off, p.side);
    // Inside a bend two people are closer than along the middle of the way.
    const file = (off: number, side: number, v: number, first: boolean, apart = Infinity) => {
      if (first && !((!door || wide) && Math.abs(side - p.side) > HALF)) top = Math.min(top, Math.max(0, v + (Math.min(off - p.off, apart) - BEHIND) * 1.6));
    };
    for (const q of this.others) {
      if (q === p || !this.files(q)) continue;
      const ahead = turn(q.off, q.side) - mine;
      file(q.off, q.side, q.v, ahead > 0.02 || (ahead > -0.02 && q.place < p.place), hypot2(q.x - p.x, q.z - p.z));
    }
    // So does the player, but nobody waits long for him.
    const all = top;
    if (!door) top = this.behind(p, BEHIND, top);
    else if (this.me && p.clock < PATIENCE) {
      const { com, vel } = this.me;
      const { off, side } = this.whereIs(com);
      this.place(off, 0);
      if (off < DOOR + 1) file(off, side, vel.x * this.at.hx + vel.z * this.at.hz, off > p.off - 0.1, hypot2(com.x - p.x, com.z - p.z));
      if (top < 0.1 && all >= 0.1) p.clock += dt;
    }
    if (door && (p.side > right + 0.12 || p.side < left - 0.12)) top = Math.min(top, p.off > 0.35 ? 0.2 : 0.6);
    p.wait = top < 0.1 ? p.wait + dt : 0;
    if (p.wait > (all < 0.1 ? PATIENCE_LONG : PATIENCE)) top = 0.7;
    p.v += clamp(top - p.v, -3 * dt, START * dt);
    // The hall is as wide as the way through it; outside there is more room.
    let want = door && wide ? (p.side || p.sway) : clamp(p.sway * 10, -1, 1);
    want = door && wide ? (want < 0 ? left : right) : want < 0 ? -want * left : want * right;
    if (!door) want = this.around(p, want);
    const over = clamp(want - p.side, -0.65 * dt, 0.65 * dt) * (p.v > 0.05 ? 1 : 0);
    const { x: x0, z: z0 } = p;
    p.off += p.v * dt;
    p.side += this.crowded(p, over) ? 0 : over;
    this.place(p.off, p.side);
    const { x, z, hx, hz } = this.at;
    const h = this.face(p, Math.atan2(hx, -hz) + (dt > 0 ? Math.atan2(over, Math.max(0.3, p.v) * dt) : 0), TURN * dt);
    p.afoot(x, this.s.floor(x, z, p.off), z, h, dt > 0 ? hypot2(x - x0, z - z0) / dt : 0, dt);
  }

  /** Where the player is along the way near the door. */
  private whereIs(com: V3): { off: number; side: number } {
    const { mine, at } = this;
    if (mine.x === com.x && mine.z === com.z) return mine;
    mine.x = com.x;
    mine.z = com.z;
    let best = Infinity;
    for (let u = -1.5; u < DOOR + 1.6; u += 0.1) {
      this.place(u, 0);
      const d = hypot2(com.x - at.x, com.z - at.z);
      if (d >= best) continue;
      best = d;
      mine.off = u;
      mine.side = (com.z - at.z) * at.hx - (com.x - at.x) * at.hz;
    }
    return mine;
  }
  private readonly mine = { x: NaN, z: NaN, off: 0, side: 0 };

  /** On foot along the way, not at his place yet. */
  private files(q: Person): boolean {
    return q.stage === 'off' && q.s.lift.seat !== null;
  }

  /** Heading of p after a turn towards `to` by at most `by`. */
  private face(p: Person, to: number, by: number): number {
    const now = Math.atan2(p.hx, -p.hz);
    return now + clamp(wrap(to - now), -by, by);
  }

  /** Speed at which p does not run into anybody ahead of him. */
  private behind(p: Person, gap: number, top: number): number {
    const check = (x: number, z: number, vx: number, vz: number, room: number, from = 0.05) => {
      const ex = x - p.x;
      const ez = z - p.z;
      const along = ex * p.hx + ez * p.hz;
      if (along < from || along > room + 2 || Math.abs(ez * p.hx - ex * p.hz) > HALF + 0.1) return;
      top = Math.min(top, Math.max(0, vx * p.hx + vz * p.hz + (along - room) * 1.5));
    };
    for (const q of this.others) if (q !== p && q.stage === 'off' && !(this.files(q) && this.files(p))) check(q.x, q.z, q.s.vel.x, q.s.vel.z, gap);
    // Whoever comes to walk right beside the player lets him go first.
    if (this.me) check(this.me.com.x, this.me.com.z, this.me.vel.x, this.me.vel.z, gap + 0.2, -0.1);
    return top;
  }

  /** Sideways place on the way that leaves room to the player when he stands there, and on skis also to those who still put theirs on. */
  private around(p: Person, want: number): number {
    const { me } = this;
    this.place(p.off, 0);
    const { hx, hz } = this.at;
    const pass = (x: number, z: number) => {
      const ex = x - p.x;
      const ez = z - p.z;
      const along = ex * hx + ez * hz;
      if (along < -0.9 || along > 3.4) return;
      const over = p.side + ez * hx - ex * hz;
      const at = Math.sign(p.side - over || p.sway);
      if ((want - over) * at < PASS) want = over + at * PASS;
    };
    if (me && hypot2(me.vel.x, me.vel.z) <= 0.5) pass(me.com.x, me.com.z);
    if (p.s.carry === 0) for (const q of this.others) if (q !== p && q.stage === 'off' && q.s.carry > 0 && q.there && q.v < 0.3) pass(q.x, q.z);
    return want;
  }

  /** A step to the side would lead him into somebody. */
  private crowded(p: Person, over: number): boolean {
    if (over === 0) return false;
    this.place(p.off, p.side);
    const sx = -this.at.hz * Math.sign(over);
    const sz = this.at.hx * Math.sign(over);
    const near = (x: number, z: number) => {
      const ex = x - p.x;
      const ez = z - p.z;
      return ex * ex + ez * ez < 0.3 && ex * sx + ez * sz > 0.1;
    };
    if (this.me && near(this.me.com.x, this.me.com.z)) return true;
    for (const q of this.others) if (q !== p && q.stage === 'off' && near(q.x, q.z)) return true;
    return false;
  }

  /** From the way over to his place, the skis on the shoulder. */
  private turnOff(p: Person, dt: number): void {
    const b = p.berth!;
    const w = (p.walker ??= new Walker(this.ground, (x, z, r) => Alighting.now!.solid(x, z, r)));
    p.s.lift.seat = null;
    p.there = false;
    p.clock = 0;
    const a = Math.atan2(b.x - p.x, -(b.z - p.z));
    p.aim = Math.abs(wrap(b.heading - a)) < Math.PI / 2 ? b.heading : wrap(b.heading + Math.PI);
    w.place(p.s, p.x, p.z, Math.atan2(p.hx, -p.hz), p.s.com.y);
    w.speed = p.v;
    this.dress(p, dt);
  }
  /** Whose surroundings the walkers ask for; they are shared by all lifts. */
  private static now: Alighting | null = null;

  private solid(x: number, z: number, r: number): { nx: number; nz: number; depth: number } | null {
    const { hit } = this;
    hit.depth = 0;
    const test = (px: number, pz: number, pr: number) => {
      const dx = x - px;
      const dz = z - pz;
      const d = Math.max(1e-4, hypot2(dx, dz));
      const depth = pr + r - d;
      if (depth <= hit.depth) return;
      hit.depth = depth;
      hit.nx = dx / d;
      hit.nz = dz / d;
    };
    const { solid } = this.s;
    for (let i = 0; i < solid.length; i += 3) test(solid[i], solid[i + 1], solid[i + 2]);
    for (const q of this.others) if (q !== this.self && q.stage === 'off') test(q.x, q.z, 0.25);
    if (this.me) test(this.me.com.x, this.me.com.z, 0.4);
    return hit.depth > 0 ? hit : null;
  }

  /** To his place, across the slope, and into the bindings. */
  private dress(p: Person, dt: number): void {
    const w = p.walker!;
    const { to } = this;
    const b = p.berth;
    this.self = p;
    Alighting.now = this;
    p.clock += dt;
    const at = w.position;
    const d = b ? hypot2(b.x - at.x, b.z - at.z) : 0;
    if (d < 0.18 || p.clock > LATE) p.there = true;
    to.forward = p.there ? 0 : Math.min(1, 0.3 + d);
    to.face = p.there || !b ? p.aim : Math.atan2(b.x - at.x, -(b.z - at.z));
    const done = w.step(dt, to, p.s);
    p.v = w.speed;
    p.set(p.s.com.x, p.s.com.z, p.s.heading);
    if (w.phase === 'walk' && p.there && ((w.still && Math.abs(wrap(p.aim - at.heading)) < 0.03) || p.clock > LATE + 4)) {
      const lay = w.layPlace();
      const hx = Math.sin(at.heading);
      const hz = -Math.cos(at.heading);
      const h = this.ground;
      p.stand(lay.x, h.height(lay.x, lay.z), lay.z, hx, hz, (h.height(lay.x + hx * 0.6, lay.z + hz * 0.6) - h.height(lay.x - hx * 0.6, lay.z - hz * 0.6)) / 1.2, 0, 0);
      p.lay.x = lay.x;
      p.lay.z = lay.z;
      w.putOn(p.s);
      p.set(p.s.com.x, p.s.com.z, p.s.heading);
    }
    if (!done) return;
    p.s.carry = p.v = p.wait = 0;
    p.set(p.lay.x, p.lay.z, at.heading);
    // Where that is along the way.
    p.off = b?.off ?? p.off;
    this.locate(p, 6);
  }

  /** Works out where along the way somebody is, from where that was before. */
  private locate(p: Person, rounds: number): void {
    const { at } = this;
    for (let k = 0; k < rounds; k++) {
      this.place(p.off, 0);
      p.off += clamp((p.x - at.x) * at.hx + (p.z - at.z) * at.hz, -0.6, 0.6);
    }
    this.place(p.off, 0);
    p.side = (p.z - at.z) * at.hx - (p.x - at.x) * at.hz;
  }

  /* -------------------------------------------------------------- on skis */

  /** Down the way: the skis always go where they point, and turn no faster than somebody who has just set off. */
  private glide(p: Person, dt: number): void {
    this.place(p.off, p.side);
    const way = Math.atan2(this.at.hx, -this.at.hz);
    const h0 = Math.atan2(p.hx, -p.hz);
    const want = this.around(p, p.off < this.last + 3 ? 0.3 * Math.sign(p.sway) : clamp(p.sway * 14, -1.4, 1.4));
    const aim = way + clamp(Math.atan2(want - p.side, 1.2 + 1.5 * p.v), -1.1, 1.1);
    const off = wrap(aim - h0);
    let top = this.behind(p, BEHIND_SKIS, p.off > this.end ? 5 : 3);
    for (const q of this.others) {
      if (q === p || q.stage !== 'off' || (q.s.carry > 0 && !this.files(q))) continue;
      // Nobody sets off in front of somebody who comes down the way.
      if (p.berth && p.v < 0.3 && !q.berth && q.v > 0.3 && q.off < p.off + 0.5 && q.off > p.off - 2 - 2.5 * q.v) top = 0;
      // Two who come onto it side by side, also one of them on foot: whoever is further goes first, unless he is the one who waits.
      if (q.off < p.off || (q.off === p.off && q.place > p.place) || q.wait > 0.5) continue;
      const d = hypot2(q.x - p.x, q.z - p.z);
      if (d < BESIDE + 1) top = Math.min(top, Math.max(0, q.v + (d - BESIDE) * 1.5));
    }
    p.wait = top < 0.1 ? p.wait + dt : 0;
    // Without patience he takes no notice of whose turn it is, but still stops behind whoever stands there.
    if (p.wait > PATIENCE_LONG) top = p.wait > 2 * PATIENCE_LONG ? 1 : this.behind(p, 0.7, 1);
    if (Math.abs(off) > 0.5) top = Math.min(top, 0.45);
    p.v += clamp(top - p.v, -3 * dt, START * dt);
    const by = Math.min(1.5, 0.9 + 0.3 * p.v) * dt;
    const h = h0 + clamp(off, -by, by);
    const hx = Math.sin(h);
    const hz = -Math.cos(h);
    const x = p.x + hx * p.v * dt;
    const z = p.z + hz * p.v * dt;
    const g = this.ground;
    p.stand(x, g.height(x, z), z, hx, hz, (g.height(x + hx * 0.6, z + hz * 0.6) - g.height(x - hx * 0.6, z - hz * 0.6)) / 1.2, p.v, dt);
    this.locate(p, 1);
    if (p.berth && hypot2(x - p.berth.x, z - p.berth.z) > 1.8) this.leave(p);
  }
}
