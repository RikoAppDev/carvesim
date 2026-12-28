import type { ControlInput, SkierState } from '../core/types';
import type { LiftSystem } from '../lifts';
import type { Site } from './spawns';

/** Grid of the search for a way, and how far it goes, metres. */
const CELL = 0.5;
const FAR = 18;
/** Room beside the middle of the skier on the way, metres. */
const ROOM = 0.42;
/** Pace of somebody who is led away, m/s. */
const PACE = 1;
/** Longest time for it, seconds. */
const LONGEST = 25;

/** Where somebody who has fallen can stand up: not in a carrier and not among those who wait. */
export function besideLifts(site: Site, lifts: LiftSystem): Site {
  const hit = { nx: 0, nz: 1, depth: 0.1 };
  return { ...site, solid: (x, z, r) => site.solid(x, z, r) ?? (lifts.occupied(x, z, r) ? hit : null) };
}

const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

/**
 * The attendant leads somebody who has fallen in a station out of it. The skier goes there on the skis: this only holds the
 * keys, so that nothing moves without a reason. The first key of the player ends it.
 */
export class Escort {
  /** Points of the way, x, z pairs. */
  readonly way: number[] = [];
  active = false;
  private i = 0;
  private time = 0;
  private down = false;
  private arrived = false;
  private x = 0;
  private z = 0;

  constructor(private readonly site: () => Site, private readonly lifts: LiftSystem) {}

  /**
   * To be called in every step in which the player has the skis, before the keys act. `held`: the skier waits for a key.
   * Returns the new value of that.
   */
  update(s: SkierState, c: ControlInput, dt: number, held: boolean): boolean {
    const { x, z } = s.com;
    const lies = s.mode === 'crash';
    const up = this.down && !lies && held;
    this.down = lies;
    const jumped = Math.hypot(x - this.x, z - this.z) > 3;
    this.x = x;
    this.z = z;
    if (up && this.lifts.busy(x, z)) {
      this.active = this.plan(x, z, besideLifts(this.site(), this.lifts), this.lifts);
      this.i = this.time = 0;
      this.arrived = false;
      if (this.active) this.lifts.say('helped');
    } else if (jumped) this.active = false;
    if (!this.active) return held;
    if (lies || c.push || c.back || c.jump || c.pose || Math.abs(c.steer) + c.brake + c.wedge + c.tuck > 0.05) {
      this.active = false;
      return held;
    }
    return !this.steer(s, c, dt);
  }

  /** Shortest way to the nearest free place, over cells that are tested only when the search reaches them. */
  private plan(x: number, z: number, site: Site, lifts: LiftSystem): boolean {
    const n = Math.floor(FAR / CELL);
    const w = 2 * n + 1;
    const cost = new Float32Array(w * w).fill(Infinity);
    const from = new Int32Array(w * w).fill(-1);
    const open: number[] = [n * w + n];
    cost[open[0]] = 0;
    while (open.length) {
      let b = 0;
      for (let k = 1; k < open.length; k++) if (cost[open[k]] < cost[open[b]]) b = k;
      const c = open[b];
      open[b] = open[open.length - 1];
      open.pop();
      const i = c % w;
      const k = (c - i) / w;
      const px = x + (i - n) * CELL;
      const pz = z + (k - n) * CELL;
      if (c !== n * w + n && !lifts.busy(px, pz)) {
        this.trace(c, from, w, n, x, z);
        return true;
      }
      if (i < 1 || k < 1 || i > w - 2 || k > w - 2) continue;
      for (let q = 0; q < 9; q++) {
        const di = (q % 3) - 1;
        const dk = Math.floor(q / 3) - 1;
        const to = c + di + dk * w;
        const d = cost[c] + Math.hypot(di, dk);
        if (d >= cost[to]) continue;
        // Whoever has just got up may stand close to something.
        const near = Math.hypot(i + di - n, k + dk - n) * CELL < 1;
        if (site.solid(px + di * CELL, pz + dk * CELL, near ? 0.2 : ROOM)) continue;
        if (cost[to] === Infinity) open.push(to);
        cost[to] = d;
        from[to] = c;
      }
    }
    return false;
  }

  private trace(end: number, from: Int32Array, w: number, n: number, x: number, z: number): void {
    const { way } = this;
    way.length = 0;
    for (let c = end; c >= 0; c = from[c]) way.unshift(x + ((c % w) - n) * CELL, z + (Math.floor(c / w) - n) * CELL);
    // A step beyond, so that the skis are out as well.
    const l = way.length;
    if (l >= 4) way.push(2 * way[l - 2] - way[l - 4], 2 * way[l - 1] - way[l - 3]);
  }

  /** Holds the keys for one step. False when the skier has arrived. */
  private steer(s: SkierState, c: ControlInput, dt: number): boolean {
    this.time += dt;
    const { way } = this;
    const last = way.length / 2 - 1;
    const { x, z } = s.com;
    // Points that are nearer to the end than the skier's place count as passed.
    for (let k = this.i; k < last; k++) if (Math.hypot(way[k * 2] - x, way[k * 2 + 1] - z) < 1.2) this.i = k + 1;
    const dx = way[this.i * 2] - x;
    const dz = way[this.i * 2 + 1] - z;
    c.steer = c.brake = c.tuck = c.wedge = 0;
    c.push = c.jump = c.back = false;
    if (this.time > LONGEST || (this.arrived ||= !this.lifts.busy(x, z))) {
      c.brake = 1;
      if (s.speed < 0.25 || this.time > LONGEST) this.active = false;
      return this.active;
    }
    const off = wrap(Math.atan2(dx, -dz) - s.heading);
    c.steer = Math.max(-1, Math.min(1, off * 1.6));
    if (s.speed > PACE + 0.8) c.brake = Math.min(1, s.speed - PACE - 0.8);
    else c.push = s.speed < PACE && Math.abs(off) < 0.6;
    return true;
  }
}
