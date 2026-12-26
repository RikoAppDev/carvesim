import type { ControlInput, Difficulty, Piste, ResortMeta, SkierState } from '../core/types';
import { neutralInput, Pilot, SkierSim } from '../physics';
import type { Ground } from './ground';
import type { Obstacles } from './obstacles';

const NEAR = 70;
const FAR = 420;

const SKILL: Record<Difficulty, [number, number]> = {
  novice: [0.1, 0.45],
  easy: [0.25, 0.75],
  intermediate: [0.4, 0.9],
  advanced: [0.6, 1],
  expert: [0.75, 1],
  freeride: [0.8, 1],
};

interface Agent {
  sim: SkierSim;
  pilot: Pilot;
  input: ControlInput;
  /** Accumulated time for skiers that are updated less often. */
  acc: number;
  still: number;
  endX: number;
  endZ: number;
}

/** Other skiers on the runs around the player, driven by the same physics at reduced detail. */
export class Traffic {
  readonly states: SkierState[] = [];
  private readonly agents: Agent[] = [];
  private readonly pistes: Piste[];
  private frame = 0;
  private seed = 1;

  constructor(
    meta: ResortMeta,
    private readonly terrain: Ground,
    private readonly obstacles: Obstacles,
    private readonly max: number,
  ) {
    this.pistes = meta.pistes.filter((p) => p.groomed && p.line.length >= 40);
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
    const pilot = new Pilot(l, { skill, style, width, seed: Math.floor(this.rand() * 1e6) });
    const sim = a?.sim ?? new SkierSim(this.terrain, { detail: 'lite' });
    sim.reset(l[0] - (dz / n) * side, l[1] + (dx / n) * side, Math.atan2(dx, -dz), first ? 3 + 6 * skill : 1.5);
    const e = { sim, pilot, input: a?.input ?? neutralInput(), acc: 0, still: 0, endX: l[l.length - 2], endZ: l[l.length - 1] };
    e.input.assist = 0.9;
    if (a) this.agents[this.agents.indexOf(a)] = e;
    else {
      this.agents.push(e);
      this.states.push(sim.state);
    }
  }

  /** Returns the index of a skier that ran into the player, or -1. */
  update(dt: number, player: SkierState): number {
    this.frame++;
    if (this.agents.length < this.max && this.pistes.length > 0) {
      const first = this.frame === 1;
      for (let k = first ? this.max : 1; k > 0; k--) this.spawn(null, player, first);
    }
    let hit = -1;
    const px = player.com.x;
    const pz = player.com.z;
    for (let i = 0; i < this.agents.length; i++) {
      const a = this.agents[i];
      const s = a.sim.state;
      const d = Math.hypot(s.com.x - px, s.com.z - pz);
      a.acc += dt;
      const every = d < 120 ? 1 : d < 260 ? 2 : 4;
      if ((this.frame + i) % every !== 0) continue;
      const step = a.acc;
      a.acc = 0;
      a.pilot.drive(s, this.terrain, a.input);
      a.input.assist = 0.9;
      this.avoid(i, player, a.input);
      a.sim.step(step, a.input);

      a.still = s.speed < 0.4 ? a.still + step : 0;
      const finished = Math.hypot(s.com.x - a.endX, s.com.z - a.endZ) < 18;
      if (d > FAR * 1.25 || (d > NEAR && (finished || a.still > 12)) || !Number.isFinite(s.com.y)) {
        this.spawn(a, player, false);
        continue;
      }
      const o = this.obstacles.query(s.com.x, s.com.z, 0.3);
      if (o && s.mode === 'ski' && s.speed > 3) a.sim.crash(o.kind);

      if (d < 1 && Math.abs(s.com.y - player.com.y) < 1.4) {
        const rel = Math.hypot(s.vel.x - player.vel.x, s.vel.y - player.vel.y, s.vel.z - player.vel.z);
        const push = (900 * (1 - d)) / Math.max(d, 0.1);
        a.sim.applyForce((s.com.x - px) * push, 0, (s.com.z - pz) * push);
        if (rel > 3.5) {
          a.sim.crash('collision');
          hit = i;
        }
      }
    }
    return hit;
  }

  /** Steers around skiers in the next two seconds of travel. */
  private avoid(self: number, player: SkierState, input: ControlInput): void {
    const s = this.agents[self].sim.state;
    if (s.speed < 1.5) return;
    const fx = s.vel.x / s.speed;
    const fz = s.vel.z / s.speed;
    let steer = 0;
    let slow = 0;
    const consider = (o: SkierState) => {
      const dx = o.com.x - s.com.x;
      const dz = o.com.z - s.com.z;
      const ahead = dx * fx + dz * fz;
      if (ahead < 0.5 || ahead > 6 + s.speed * 1.6) return;
      const side = -dx * fz + dz * fx;
      if (Math.abs(side) > 2.4) return;
      const w = (1 - Math.abs(side) / 2.4) * (1 - ahead / (6 + s.speed * 1.6));
      steer += side > 0 ? -w : w;
      if (o.speed < s.speed) slow = Math.max(slow, w);
    };
    consider(player);
    for (let j = 0; j < this.agents.length; j++) if (j !== self) consider(this.agents[j].sim.state);
    if (steer !== 0) input.steer = Math.max(-1, Math.min(1, input.steer * (1 - Math.min(1, Math.abs(steer))) + steer * 1.4));
    if (slow > 0.4) input.brake = Math.max(input.brake, (slow - 0.4) * 1.5);
  }
}
