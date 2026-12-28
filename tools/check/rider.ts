import { PerspectiveCamera } from 'three';
import type { ControlInput, SkierState } from '../../src/core/types';
import { Contact } from '../../src/game/contact';
import { besideLifts, Escort } from '../../src/game/escort';
import { meetLift } from '../../src/game/liftside';
import { Obstacles } from '../../src/game/obstacles';
import { OnFoot } from '../../src/game/onfoot';
import { standingRoom, type Site } from '../../src/game/spawns';
import type { LiftRide } from '../../src/lifts';
import { newPose } from '../../src/lifts/loop';
import { neutralInput, SkierSim } from '../../src/physics';
import type { buildLifts } from './lifts';
import type { Resort } from '../../src/core/types';

export type Timing = 'early' | 'time' | 'late' | 'never' | 'auto';
export type Act = 'none' | 'forward' | 'left' | 'right' | 'brake';

export interface Way {
  timing: Timing;
  act: Act;
  /** Pictures per second. */
  fps: number;
  /** Seconds between what the player sees and what he does. */
  delay: number;
  /** Steers already before he gets off. */
  before?: boolean;
}

export interface Trace {
  /** Reason of the fall, '' without one. */
  fell: string;
  /** Metres from the place of getting off and seconds after it at the fall. */
  at: number;
  after: number;
  /** Hits on something solid and on carriers, by kind. */
  hits: string[];
  /** Things through which the body went. */
  through: string[];
  /** Distance, speed and place every half metre of the way. */
  run: { d: number; v: number; x: number; z: number }[];
  x: number;
  z: number;
  /** Seconds until the skier stands on the snow. */
  off: number;
}

/** One player on the lifts of a resort: the order of the steps is the one of the game. */
export class Rider {
  readonly obstacles: Obstacles;
  readonly site: Site;
  readonly sim: SkierSim;
  readonly me: Contact;
  readonly foot: OnFoot;
  readonly input: ControlInput = neutralInput();
  readonly hits: string[] = [];
  held = false;
  readonly escort: Escort;
  /** The latest ride. */
  last: LiftRide | null = null;
  private readonly camera = new PerspectiveCamera();
  private readonly pose = newPose();

  constructor(private readonly built: ReturnType<typeof buildLifts>, resort: Resort) {
    const { ground, lifts, props, terrain } = built;
    const height = (x: number, z: number) => ground.height(x, z);
    this.obstacles = new Obstacles(resort, height, lifts.solids, props.markers, props.bodies.list);
    this.site = { terrain, ground, solid: (x, z, r) => this.obstacles.query(x, z, r) };
    this.escort = new Escort(() => this.site, lifts);
    this.sim = new SkierSim(ground);
    this.sim.room = (x, z, h, from) => standingRoom(besideLifts(this.site, lifts), x, z, h, from);
    this.me = new Contact(this.sim, { obstacles: this.obstacles, markers: props.markers, height }, { struck: (_c, kind, into) => void this.hits.push(`${kind} ${into.toFixed(1)}`) });
    this.foot = new OnFoot(this.site, resort.meta, this.sim, { t: (k) => k, toast: () => {}, curtain: () => {}, place: () => {}, ready: () => void (this.held = true) });
  }

  get state(): SkierState {
    return this.sim.state;
  }

  /** Lift, people and pictures after the skier has moved. */
  world(dt: number, riding: boolean): void {
    const { lifts } = this.built;
    const { com, heading } = this.state;
    lifts.player = riding ? null : this.state;
    this.camera.position.set(com.x - Math.sin(heading) * 6, com.y + 2, com.z + Math.cos(heading) * 6);
    this.camera.lookAt(com.x, com.y, com.z);
    this.camera.updateMatrixWorld();
    lifts.update(dt, com, this.camera);
  }

  /** One picture on the snow. */
  ski(dt: number): void {
    const { lifts } = this.built;
    const s = this.state;
    const c = this.input;
    this.me.rest(dt);
    const down = s.mode === 'crash';
    if (!this.foot.active) this.held = this.escort.update(s, c, dt, this.held);
    if (this.held && (c.push || Math.abs(c.steer) + c.brake + c.tuck > 0.05)) this.held = false;
    if (this.foot.update(dt, c)) return;
    if (this.held) {
      s.mode = 'idle';
      if (lifts.contact(s)?.kind === 'carrier') this.held = false;
      return;
    }
    this.me.advance(dt, c);
    if (down && (s.mode as string) !== 'crash') this.held = true;
    if (s.mode !== 'ski' && s.mode !== 'idle' && s.mode !== 'crash') return;
    const hit = lifts.contact(s);
    if (!hit) return;
    const lay = s.mode === 'crash';
    const into = meetLift(this.me, hit, lifts.lifts[hit.lift].lift.type === 'gondola');
    if (!lay && (hit.kind === 'carrier' || into > 0.5)) this.hits.push(`${hit.kind} ${into.toFixed(1)}`);
  }

  /** What the middle of the body is in: posts, walls, boards, carriers. `mine`: the carrier that he has just left. */
  inside(index: number, mine: number): string {
    const { lifts, ground } = this.built;
    const { com } = this.state;
    const hit = this.obstacles.query(com.x, com.z, 0.12);
    if (hit && hit.depth > 0.06) return hit.kind;
    const boards = (lifts as unknown as { boards: { x: number; z: number; hx: number; hz: number }[] }).boards;
    for (const b of boards) {
      const dx = com.x - b.x;
      const dz = com.z - b.z;
      if (Math.abs(dx * b.hx + dz * b.hz) < 0.2 && Math.abs(dx * -b.hz + dz * b.hx) < 0.85) return 'board';
    }
    const l = lifts.lifts[index];
    if (!l.loop || l.lift.type === 'drag_lift') return '';
    const cabin = l.lift.type === 'gondola';
    for (let k = 0; k < l.loop.count; k++) {
      if (k === mine) continue;
      l.loop.at(l.clock + k * l.loop.headway, this.pose);
      const dx = com.x - this.pose.x;
      const dz = com.z - this.pose.z;
      if (dx * dx + dz * dz > 9) continue;
      const low = this.pose.y - (cabin ? 3.9 : 3.4);
      if (low > com.y + 0.5 || low > ground.height(com.x, com.z) + 1.7) continue;
      if (Math.abs(dx * this.pose.hx + dz * this.pose.hz) < (cabin ? 1 : 0.2) && Math.abs(dx * -this.pose.hz + dz * this.pose.hx) < (cabin ? 0.9 : 0.25 * l.lift.seats)) return 'carrier';
    }
    return '';
  }

  private act(act: Act, on: boolean): void {
    const c = Object.assign(this.input, neutralInput());
    if (!on) return;
    if (act === 'forward') {
      c.push = true;
      c.tuck = 1;
    } else if (act === 'left') c.steer = -1;
    else if (act === 'right') c.steer = 1;
    else if (act === 'brake') {
      c.brake = 1;
      c.back = true;
    }
  }

  /** Rides a lift from shortly before its end and gets off in the given way. */
  ride(index: number, way: Way, seconds = 16, far = 17): Trace {
    const { lifts } = this.built;
    const dt = 1 / way.fps;
    const s = this.state;
    this.hits.length = 0;
    this.held = false;
    this.foot.cancel();
    this.act('none', false);
    this.sim.reset(lifts.boarding(index).x, lifts.boarding(index).z, 0);
    this.me.reset();
    const ride = lifts.board(index);
    this.last = ride;
    for (let n = 0; n < 4000 && ride.phase !== 'ride'; n++) {
      if (ride.canSkip) ride.skip();
      ride.update(dt);
    }
    ride.skip();
    const cabin = !['chair_lift', 'drag_lift', 'magic_carpet'].includes(ride.lift.type);
    const press = cabin ? 0.3 : { early: -0.8, time: 0, late: 0.75, never: Infinity, auto: Infinity }[way.timing] + way.delay * (way.timing === 'time' ? 1 : 0);
    ride.input.auto = way.timing === 'auto';
    const end = lifts.lifts[index].service.end;
    const start = (ride as unknown as { tau: number });
    let t = 0;
    let mine = -1;
    const out: Trace = { fell: '', at: 0, after: 0, hits: [], through: [], run: [], x: 0, z: 0, off: 0 };
    const seen = (what: string) => {
      if (what && !out.through.includes(what)) out.through.push(what);
    };
    for (; !ride.done && t < 120; t += dt) {
      const left = start.tau - end;
      ride.input.go = ride.phase === 'ride' && left >= press && left < press + 0.25;
      if (lifts.lifts[index].rider >= 0) mine = lifts.lifts[index].rider;
      const was = ride.phase;
      ride.update(dt);
      Object.assign(s.com, ride.com);
      s.mode = 'lift';
      if (ride.phase === 'exit') {
        if (was !== 'exit') {
          out.x = s.com.x;
          out.z = s.com.z;
        }
        if (!cabin) seen(this.inside(index, mine));
      }
      this.world(dt, true);
    }
    const e = ride.exit;
    this.sim.reset(e.x, e.z, e.heading, e.speed);
    this.me.reset();
    if (cabin) {
      this.foot.arrive(e.x, ride.com.y, e.z, e.heading, ride.hint);
      out.x = e.x;
      out.z = e.z;
    }
    this.hits.length = 0;
    let d = cabin ? 0 : Math.hypot(e.x - out.x, e.z - out.z);
    let px = e.x;
    let pz = e.z;
    let letGo = 1.2;
    let steered = 0;
    let clock = 0;
    for (t = 0; t < seconds; t += dt) {
      const on = this.foot.active ? false : clock >= (way.before || cabin ? 0 : way.delay);
      if (!this.foot.active) clock += dt;
      this.act(way.act, on);
      const c = this.input;
      // Keys reach their full value within a moment, and the key that let go of the carrier does not push.
      steered += Math.max(-dt / 0.12, Math.min(dt / 0.12, c.steer - steered));
      c.steer = steered;
      if (letGo > 0) {
        letGo = c.push ? letGo - dt : 0;
        c.push = false;
        c.tuck = 0;
      }
      this.ski(dt);
      this.world(dt, false);
      if (s.mode === 'crash') {
        if (!out.fell) {
          out.fell = s.crashReason || 'fall';
          out.at = d;
          out.after = t;
        }
        seen(this.inside(index, mine));
        if (t > out.after + 6) break;
        continue;
      }
      if (this.foot.active) continue;
      d += Math.hypot(s.com.x - px, s.com.z - pz);
      px = s.com.x;
      pz = s.com.z;
      seen(this.inside(index, mine));
      if (!out.run.length || d > out.run[out.run.length - 1].d + 0.5) out.run.push({ d, v: s.speed, x: px, z: pz });
      if (d > far && !out.fell) break;
      if (s.speed < 0.05 && clock > 4) break;
    }
    out.hits = [...new Set(this.hits.map((h) => h.split(' ')[0]))].map((k) => `${k} x${this.hits.filter((h) => h.startsWith(k)).length}`);
    out.off = t;
    this.act('none', false);
    return out;
  }
}
