import type { ControlInput, ResortMeta, SkierState } from '../core/types';
import { neutralInput, Pilot, raceParams, SkierSim, SKIS } from '../physics';
import type { GateRun, Place } from '../physics/gaterun';
import type { Contact, Site } from './contact';
import { gateField } from './gatefield';
import { Path, type CourseSetup } from './gates';
import type { Ground } from './ground';
import type { Obstacles } from './obstacles';
import { startOf } from './race';
import { STEPS, STRIDE, Traffic, type Agent, type Guest } from './traffic';

/** Time that a racer looks ahead for somebody who stands or lies on the way, and for somebody who skis there, s. */
const SEES = 2.3;
const MEETS = 1.3;
/** Time in which also somebody from behind or from the side is as good as there, and step of the search, s. */
const SOON = 0.1;
const STEP = 0.05;
/** Room between the middle of somebody and the body of the racer that is enough to go on, m. */
const ROOM = 0.95;
const PASSING = 0.8;
/** Way down for those who are out of the race: distance of its middle from the poles, and width, m. */
const BESIDE = 5;
const WIDTH = 9;
/** Speed from which they brake with the skis across, and to which, m/s. */
const FAST = 11.5;
const CALM = 7;
/** Time without getting on after which they stay where they are, s. */
const PATIENCE = 20;

export interface Opponent {
  sim: SkierSim;
  agent: Agent;
  run: GateRun;
  /** Start on the clock of the race, and time since then, s. */
  start: number;
  time: number;
  ready: boolean;
  /** Skis by the simulation since somebody was in the way. */
  free: boolean;
  guest: Guest;
  /** Farthest place on the way down beside the gates, m, and time since it was reached, s. */
  far: number;
  wait: number;
}

/**
 * The opponents of a slalom or giant slalom. Each follows a run that was solved before the start, until somebody touches
 * them or is about to be in their way. From that moment the simulation goes on with them as an ordinary skier who evades,
 * falls and gets up. As in a real race (ICR 623) whoever was hindered leaves the course: they ski down beside the gates.
 */
export class GateOpponents {
  readonly list: Opponent[] = [];
  private readonly traffic: Traffic;
  private readonly path: Path;
  private readonly at: Place = { x: 0, z: 0, bx: 0, bz: 0 };

  /** `retire` is told who is out of the race. */
  constructor(
    private readonly setup: CourseSetup, meta: ResortMeta, private readonly ground: Ground, private readonly obstacles: Obstacles,
    markers: Site['markers'], count: number, seed: number, private readonly retire: (s: SkierState) => void,
  ) {
    this.path = new Path(setup.course.line);
    this.traffic = new Traffic(meta, ground, obstacles, 0, markers);
    const runs = gateField(setup, ground, count, seed);
    runs.forEach((run, i) => {
      const sim = new SkierSim(ground, { detail: 'lite', params: raceParams(run.racer.ski) });
      run.write(sim.state, 0);
      const guest = { state: sim.state, way: new Float32Array(STEPS * 2) };
      this.traffic.guests.push(guest);
      this.list.push({ sim, agent: this.traffic.enlist(sim), run, start: startOf(i, runs.length), time: 0, ready: false, free: false, guest, far: 0, wait: 0 });
    });
  }

  /** One frame; `clock` is the time of the race at its beginning. */
  update(dt: number, clock: number, me: Contact): void {
    const player = me.sim.state;
    /* The runs are solved over the first pictures of the countdown, the next starter first. */
    for (const o of this.list) {
      if (o.ready) continue;
      o.ready = o.run.refine();
      break;
    }
    let free = 0;
    for (const o of this.list) {
      if (!o.free && o.time > 0 && this.hindered(o, player)) this.release(o);
      if (o.free) {
        free++;
        continue;
      }
      o.agent.contact.rest(dt);
      const next = clock + dt - o.start;
      if (o.time > 0) o.time += dt;
      else if (next > 0) o.time = next;
      else continue;
      o.run.write(o.sim.state, o.time);
    }
    if (free === 0) return;
    for (const o of this.list) if (!o.free) this.foretell(o);
    this.traffic.update(dt, player, me);
    const f = this.setup.finish;
    for (const o of this.list) {
      if (!o.free) continue;
      const { agent } = o, { com: { x, z }, speed } = o.sim.state, { s } = agent.pilot.debug;
      o.wait += dt;
      if (s > o.far + 3) {
        o.far = s;
        o.wait = 0;
      }
      if ((x - f.x) * f.dx + (z - f.z) * f.dz > 0 || o.wait > PATIENCE || speed > FAST) agent.order = brake;
      else if (speed < CALM) agent.order = null;
    }
  }

  /** The others see where a racer on the course is about to go. */
  private foretell({ run, time, guest: { state, way } }: Opponent): void {
    for (let i = 0; i < STEPS; i++) {
      const p = run.place(time + (i + 1) * STRIDE, this.at);
      way[i * 2] = p.bx - state.com.x;
      way[i * 2 + 1] = p.bz - state.com.z;
    }
  }

  private hindered(o: Opponent, player: SkierState): boolean {
    if (this.meets(o, player)) return true;
    for (const q of this.list) if (q.free && this.meets(o, q.sim.state)) return true;
    return false;
  }

  /** Whether the run leads into somebody within the time that the racer looks ahead, or they are as good as there. */
  private meets(o: Opponent, p: SkierState): boolean {
    const s = o.sim.state, still = p.mode === 'crash' || p.speed < 1.2;
    const dx = p.com.x - s.com.x, dz = p.com.z - s.com.z, see = still ? SEES : MEETS, reach = 2 + (s.speed + p.speed) * see;
    if (p.mode === 'lift' || dx * dx + dz * dz > reach * reach || Math.abs(p.com.y - s.com.y) > 30) return false;
    const end = dx * s.vel.x + dz * s.vel.z > 0 ? see : SOON, room = still ? ROOM : PASSING, { at } = this;
    for (let t = 0; t <= end; t += STEP) {
      o.run.place(o.time + t, at);
      /* Who fell slides on for a while. */
      const on = p.mode === 'crash' ? Math.min(t, p.speed / 7) : t;
      const x = p.com.x + p.vel.x * on - at.x, z = p.com.z + p.vel.z * on - at.z;
      /* From the boots to the head, which is about twice as far inside the turn as the centre of mass. */
      const hx = 1.8 * (at.bx - at.x), hz = 1.8 * (at.bz - at.z), l = hx * hx + hz * hz;
      const u = l > 1e-6 ? Math.max(0, Math.min(1, (x * hx + z * hz) / l)) : 0;
      if ((x - hx * u) ** 2 + (z - hz * u) ** 2 < room * room) return true;
    }
    return false;
  }

  private release(o: Opponent): void {
    const { sim, agent, run } = o, { swingTo, swingLean } = SKIS[run.racer.ski];
    o.free = true;
    this.traffic.guests.splice(this.traffic.guests.indexOf(o.guest), 1);
    sim.resume(run.flow);
    /* No race technique any more: short turns that hold the speed. */
    Object.assign(sim.params, { swingTo, swingLean });
    agent.contact.reset();
    agent.pilot = new Pilot(this.beside(sim.state), { skill: 0.6, style: 'cruise', width: WIDTH, seed: run.racer.seed });
    agent.width = WIDTH;
    agent.order = brake;
    this.traffic.admit(agent);
    this.retire(sim.state);
  }

  /** Way down on the side of the poles that has more room, back between the posts of the finish at the end. */
  private beside(s: SkierState): number[] {
    const { path, setup, ground, obstacles } = this;
    const p = { x: 0, z: 0, dx: 0, dz: 1 };
    const from = path.project(s.com.x, s.com.z).s, last = setup.gates[setup.gates.length - 1].at;
    let wide = 0;
    for (const g of setup.gates) {
      path.at(g.at, p);
      wide = Math.max(wide, Math.abs((g.inner.z - p.z) * p.dx - (g.inner.x - p.x) * p.dz));
    }
    const ways = [-1, 1].map((side) => {
      const off: number[] = [];
      let sum = 0;
      for (let at = from; at < path.length; at += 6) {
        path.at(at, p);
        let w = at > last ? 2 : wide + BESIDE;
        for (; w > 0; w--) {
          const x = p.x - p.dz * side * w, z = p.z + p.dx * side * w;
          if (ground.terrain.pisteDistance(x, z) > 1.5 && obstacles.room(x, z, 2.5) > 2 && !obstacles.net(x, z, 2.5)) break;
        }
        off.push(w * side);
        sum += w;
      }
      return { off, sum };
    });
    const { off } = ways[0].sum > ways[1].sum ? ways[0] : ways[1];
    for (let pass = 0; pass < 6; pass++) for (let i = 1; i + 1 < off.length; i++) off[i] = (off[i - 1] + 2 * off[i] + off[i + 1]) / 4;
    const line: number[] = [];
    off.forEach((w, i) => {
      path.at(from + i * 6, p);
      line.push(p.x - p.dz * w, p.z + p.dx * w);
    });
    path.at(path.length, p);
    const w = off.length ? Math.sign(off[off.length - 1]) * 2 : 0;
    for (const on of [0, 40]) line.push(p.x - p.dz * w + p.dx * on, p.z + p.dx * w + p.dz * on);
    return line;
  }
}

/** Skis across the way, until somebody ahead has to be passed: skis that brake do not turn. */
function brake(a: Agent): boolean {
  Object.assign(a.input, NOTHING);
  a.input.brake = a.busy ? 0 : 1;
  return true;
}
const NOTHING: ControlInput = { ...neutralInput(), assist: 0.9 };
