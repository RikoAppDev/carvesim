import type { ControlInput, Piste, ResortMeta, SkierState, SurfaceSample } from '../core/types';
import { Pilot } from '../physics';
import type { Rescue } from '../props/rescue';
import { change, Conduct, harm, judge, Scene, type Consequence, type Entry, type Party, type Place, type Verdict } from './conduct';
import { FALL_PERSON, type Contact } from './contact';
import type { Ground } from './ground';
import type { Blow } from './impacts';
import type { Obstacles } from './obstacles';
import type { Agent, Traffic, TrafficEvents } from './traffic';

export type Tone = 'info' | 'good' | 'bad';

/** A word of the patrol. The same key is the same matter, which is not brought up again at once. */
export interface Word {
  key: string;
  text: string;
  kind: 'danger' | 'rule' | 'info';
  tone: Tone;
}

/** What the rules on the slope need from the game. */
export interface PatrolHost {
  t(key: string): string;
  say(w: Word): void;
  shout(): void;
  /** Puts somebody into the red of the patrol, or back into their own clothes. */
  dress(who: SkierState, patrol: boolean): void;
  /** The lift pass is gone: the day is over. */
  dayOver(entries: readonly Entry[]): void;
  /** The player hit something hard. */
  hurt(blow: Blow): void;
}

export interface Hill {
  meta: ResortMeta;
  ground: Ground;
  obstacles: Obstacles;
  rescue: Rescue;
}

/** Contact below this speed is a jostle that nobody talks about, m/s. */
const JOSTLE = 1.6;
/** Time until help is called for, until it arrives at the latest, and until the day ends, s. */
const CALL = 5;
const LATEST = 55;
const ENDS = 2.6;
/** Longest wait for somebody hurt who still slides, s, and the speed below which they lie, m/s. */
const SLIDES = 40;
const LIES = 0.5;
/** Way that the patroller comes down, m, their speed on it, m/s, and how far from the chosen place they may stop, m. */
const WAY = 125;
const HURRY = 9;
const NEAR = 2.6;
/** Time for which the notes of near misses are not repeated, s. */
const PAUSE = 7;
/**
 * Somebody who comes at 50 km/h needs 30 m to react and stop: whoever is seen later than that stands in a blind place.
 * Connecting tracks are up to this wide, m.
 */
const BLIND = 32;
const NARROW = 12.5;

/** Stands still on the slope: the skis step round until they lie across it, then the edges hold. */
export function stance(s: SkierState, n: SurfaceSample, input: ControlInput): void {
  const slope = Math.hypot(n.nx, n.nz);
  input.brake = 1;
  input.steer = 0;
  if (slope < 0.03 || s.speed > 1.6) return;
  /* Share of the ski's direction that points down the slope. */
  const down = (Math.sin(s.heading) * n.nx - Math.cos(s.heading) * n.nz) / slope;
  const side = (Math.cos(s.heading) * n.nx + Math.sin(s.heading) * n.nz) / slope;
  if (Math.abs(down) < 0.06) return;
  input.steer = Math.max(-1, Math.min(1, -Math.sign(side || 1) * down * 2.2));
}

interface Accident {
  scene: Scene;
  victim: Agent;
  rescuer: Agent | null;
  /** Place where the patroller stops, and direction uphill. */
  x: number;
  z: number;
  ux: number;
  uz: number;
  called: number;
  /** The patroller has seen the accident and comes to a stop there. */
  close: boolean;
  /** The patroller stands at the accident. */
  stands: boolean;
  /** Time for which the patroller has stood somewhere else, s. */
  lost: number;
  over: boolean;
}

/** Watches the player in free skiing: judges incidents, sends help and keeps the record of the day. */
export class Patrol {
  readonly conduct = new Conduct();
  /** What the player has to do now, already translated. */
  prompt: string | null = null;
  /** The player waits at an accident: without a command the skier stands still. */
  waits = false;
  readonly events: TrafficEvents;
  accident: Accident | null = null;
  /** Last judgement, for checks. */
  verdict: (Verdict & { mine: boolean; closing: number }) | null = null;
  private under = 99;
  private stood = 0;
  private outside = false;
  private quiet = 0;
  private ending = 0;
  private lying = 0;
  private noted = false;
  private look = 0;
  private done = false;
  private readonly n: SurfaceSample = { h: 0, nx: 0, ny: 1, nz: 0 };
  private readonly height = (x: number, z: number) => this.hill.ground.height(x, z);

  constructor(private readonly hill: Hill, private readonly traffic: Traffic | null, private readonly player: SkierState, private readonly host: PatrolHost) {
    this.events = { meet: (a, b, closing) => this.met(a, b, closing), near: (a, _gap, relative) => this.missed(a, relative) };
  }

  /* ------------------------------------------------------------ incidents */

  private me(): Party {
    const s = this.player;
    return { x: s.com.x, y: s.com.y, z: s.com.z, vx: s.vel.x, vz: s.vel.z, under: this.under, stood: this.stood, down: s.mode === 'crash' };
  }

  private them(a: Agent): Party {
    const s = a.state;
    return { x: s.com.x, y: s.com.y, z: s.com.z, vx: s.vel.x, vz: s.vel.z, under: a.under, stood: a.still, down: s.mode === 'crash' };
  }

  private met(a: Contact, b: Contact, closing: number): void {
    const { traffic, conduct, host } = this;
    if (this.done || closing < JOSTLE || !traffic) return;
    const agent = traffic.agents.find((q) => q.contact === a || q.contact === b);
    if (!agent) return;
    const other = this.them(agent);
    const v = judge(this.me(), other, this.placeAt(other.x, other.z));
    const mine = v.fault === 'first' || v.fault === 'both';
    this.verdict = { ...v, mine, closing };
    if (closing <= FALL_PERSON) {
      traffic.scare(agent, this.player);
      if (!mine) return;
      host.shout();
      this.announce(conduct.record('near', v.rule, closing), 'bumped', v.rule);
      return;
    }
    const hurt = harm(change(closing));
    if (this.accident?.victim === agent) return;
    const first = this.accident === null;
    agent.fate = !first ? 'up' : hurt === 'badly' ? 'lies' : hurt === 'hurt' ? 'sits' : 'up';
    if (mine) this.announce(conduct.record('collision', v.rule, closing, hurt), 'collided', v.rule);
    else this.tell(v.fault === 'none' ? 'collided' : 'was_hit', 'info');
    if (first && hurt !== 'none') this.open(agent, new Scene(other.x, other.z, hurt));
  }

  private missed(agent: Agent, relative: number): void {
    const { traffic, conduct, host } = this;
    if (this.done || !traffic || agent.order || this.accident?.victim === agent) return;
    const other = this.them(agent);
    const v = judge(this.me(), other, this.placeAt(other.x, other.z));
    const mine = v.fault === 'first' || v.fault === 'both';
    this.verdict = { ...v, mine, closing: relative };
    traffic.scare(agent, this.player);
    if (!mine) {
      if (this.quiet > 0 || v.fault === 'none') return;
      this.quiet = PAUSE;
      this.tell('was_near', 'info');
      return;
    }
    host.shout();
    const was = this.quiet;
    this.quiet = PAUSE;
    const next = conduct.record('near', v.rule, relative);
    if (next !== 'note' || was <= 0) this.announce(next, 'too_near', v.rule);
  }

  private tell(what: string, tone: Tone): void {
    this.host.say({ key: what, text: this.host.t(what), kind: 'info', tone });
  }

  /** One line for what happened and what follows from it; the rule in full stands in the pause. */
  private announce(c: Consequence, what: string, rule: number): void {
    const { host } = this;
    if (c === 'withdrawn') host.say({ key: c, text: host.t(c), kind: 'danger', tone: 'bad' });
    else if (c === 'warning') host.say({ key: c, text: `${host.t(what)}: ${host.t('last_warning')}`, kind: 'danger', tone: 'bad' });
    else host.say({ key: `rule ${rule}`, text: `${host.t(what)}: ${host.t(`rule_${rule}_short`)}`, kind: 'rule', tone: 'bad' });
  }

  /* ----------------------------------------------------------------- place */

  private pisteAt(x: number, z: number): { p: Piste; i: number } | null {
    let best = Infinity;
    let out: { p: Piste; i: number } | null = null;
    for (const p of this.hill.meta.pistes) {
      const l = p.line;
      const most = (p.width * 0.5 + 14) ** 2;
      for (let i = 0; i < l.length; i += 2) {
        const d = (l[i] - x) ** 2 + (l[i + 1] - z) ** 2;
        if (d < best && d < most) {
          best = d;
          out = { p, i };
        }
      }
    }
    return out;
  }

  placeAt(x: number, z: number): Place {
    const { ground } = this.hill;
    const n = ground.surface(x, z, this.n);
    const l = Math.hypot(n.nx, n.nz);
    const gx = l > 0.02 ? n.nx / l : 0;
    const gz = l > 0.02 ? n.nz / l : 1;
    const slope = Math.acos(Math.min(1, n.ny)) * 57.3;
    const at = this.pisteAt(x, z);
    let crowd = 0;
    if (this.traffic) for (const a of this.traffic.agents) if (Math.hypot(a.state.com.x - x, a.state.com.z - z) < 50) crowd++;
    return { gx, gz, slope, width: at ? at.p.width : 60, crowd: Math.max(0, crowd - 1), sight: this.sightTo(x, z, gx, gz, at) };
  }

  /** Farthest place uphill, along the piste or the fall line, from which a skier sees somebody at (x, z), m. */
  private sightTo(x: number, z: number, gx: number, gz: number, at: { p: Piste; i: number } | null): number {
    const target = this.height(x, z) + 0.9;
    let px = x;
    let pz = z;
    let far = 0;
    let i = at ? at.i : 0;
    for (let s = 5; s <= 90; s += 5) {
      if (at && i >= 2) {
        const l = at.p.line;
        /* Along the line, 5 m at a time. */
        let left = 5;
        while (left > 0 && i >= 2) {
          const dx = l[i - 2] - px;
          const dz = l[i - 1] - pz;
          const d = Math.hypot(dx, dz);
          if (d > left) {
            px += (dx / d) * left;
            pz += (dz / d) * left;
            left = 0;
          } else {
            left -= d;
            i -= 2;
            px = l[i];
            pz = l[i + 1];
          }
        }
      } else {
        px -= gx * 5;
        pz -= gz * 5;
      }
      const d = Math.hypot(px - x, pz - z);
      const eye = this.height(px, pz) + 1.55;
      let free = true;
      for (let q = 2; q < d - 1; q += 2) {
        const t = q / d;
        if (this.height(px + (x - px) * t, pz + (z - pz) * t) > eye + (target - eye) * t) {
          free = false;
          break;
        }
      }
      if (!free) return Math.max(far, 5);
      far = s;
    }
    return 120;
  }

  /* -------------------------------------------------------------- accident */

  private open(victim: Agent, scene: Scene): void {
    if (this.accident) this.close();
    victim.kept = true;
    this.accident = { scene, victim, rescuer: null, x: scene.x, z: scene.z, ux: 0, uz: -1, called: -1, close: false, stands: false, lost: 0, over: false };
  }

  /** The patroller stops above the person and to the side, and the sled stays above both. */
  private stop(a: Accident): void {
    const v = a.victim.state.com;
    const n = this.hill.ground.surface(v.x, v.z, this.n);
    const l = Math.hypot(n.nx, n.nz);
    a.ux = l > 0.02 ? -n.nx / l : 0;
    a.uz = l > 0.02 ? -n.nz / l : -1;
    a.x = v.x + a.ux * 4 - a.uz * 2.1;
    a.z = v.z + a.uz * 4 + a.ux * 2.1;
  }

  /** Sends a patroller with the sled down the piste to the accident. */
  private call(a: Accident): void {
    const { traffic } = this;
    if (!traffic) return;
    const { obstacles, rescue } = this.hill;
    const v = a.victim.state.com;
    this.stop(a);
    const back: number[] = [a.x, a.z];
    const at = this.pisteAt(v.x, v.z);
    let way = 0;
    let x = a.x;
    let z = a.z;
    let i = at ? at.i - 2 : -1;
    while (way < WAY) {
      let nx = x + a.ux * 12;
      let nz = z + a.uz * 12;
      if (at && i >= 0) {
        nx = at.p.line[i];
        nz = at.p.line[i + 1];
        i -= 2;
      } else if (this.height(nx, nz) < this.height(x, z)) break;
      const d = Math.hypot(nx - x, nz - z);
      if (d < 4) continue;
      if (obstacles.sweep(x, z, nx, nz, 0.8)) break;
      way += d;
      x = nx;
      z = nz;
      back.push(x, z);
    }
    a.called = a.scene.time;
    const r = traffic.spare(this.player, 60);
    if (!r) return;
    a.rescuer = r;
    const line: number[] = [];
    for (let k = back.length - 2; k >= 0; k -= 2) line.push(back[k], back[k + 1]);
    const heading = line.length > 2 ? Math.atan2(line[2] - line[0], -(line[3] - line[1])) : Math.atan2(-a.ux, a.uz);
    traffic.settle(r, line[0], line[1], heading, way > 30 ? 6 : 0);
    r.kept = true;
    r.width = 7;
    r.pilot = new Pilot(line, { skill: 0.85, style: 'cruise', width: 7, seed: 11 });
    r.order = (q) => this.drive(q, a);
    this.host.dress(r.state, true);
    rescue.bring(line[0], line[1], heading);
  }

  /** The patroller follows the piste and stops above the accident. Returns whether they look out for others. */
  private drive(r: Agent, a: Accident): boolean {
    const { input } = r;
    const s = r.state;
    const dx = a.x - s.com.x;
    const dz = a.z - s.com.z;
    const d = Math.hypot(dx, dz);
    const v = s.speed;
    const n = this.hill.ground.surface(s.com.x, s.com.z, this.n);
    /* One stop with the skis across: they need a moment to turn, then the edges hold against the pull of the slope. */
    const hold = Math.max(3.2, Math.min(5.2, 8.2 - 9.81 * Math.hypot(n.nx, n.nz)));
    const stop = 0.4 * v + (v * v) / (2 * hold);
    const past = d < 25 && dx * a.ux + dz * a.uz > 0.3;
    if (d < Math.max(18, stop + 2) || past) a.close = true;
    if (!a.close && r.pilot.line.length >= 6) {
      r.pilot.drive(s, this.hill.ground, input);
      input.assist = 0.95;
      if (v > HURRY) {
        input.brake = Math.max(input.brake, Math.min(1, 0.45 + (v - HURRY) * 0.5));
        input.tuck = 0;
      }
      return true;
    }
    input.wedge = input.tuck = 0;
    input.push = input.jump = false;
    input.assist = 1;
    if (past || a.scene.helped || d < stop) a.stands = true;
    else if (a.stands && v < 0.8 && d > NEAR) a.stands = false;
    if (a.stands) {
      stance(s, n, input);
      return false;
    }
    let e = Math.atan2(dx, -dz) - s.heading;
    e -= 2 * Math.PI * Math.round(e / (2 * Math.PI));
    input.steer = Math.max(-1, Math.min(1, e * 1.6));
    input.brake = 0;
    input.push = v < 1.2;
    return d > 16;
  }

  private attend(a: Accident, dt: number): void {
    const { host, traffic } = this;
    const { scene, victim, rescuer } = a;
    const { com } = this.player;
    const { rescue } = this.hill;
    const sliding = victim.state.mode === 'crash' && victim.state.speed > LIES && scene.time < SLIDES;
    if (a.called < 0) {
      /* The place of the accident is where they come to lie. */
      scene.x = victim.state.com.x;
      scene.z = victim.state.com.z;
    }
    if (rescuer) {
      const s = rescuer.state;
      const v = victim.state.com;
      const d = Math.hypot(v.x - s.com.x, v.z - s.com.z);
      if (!scene.helped) {
        a.lost = a.close && s.speed < 0.8 ? a.lost + dt : 0;
        if (d < 7 && s.speed < 0.8 && s.mode !== 'crash') {
          scene.helped = true;
          rescuer.fate = 'stands';
          rescue.mark(victim.state.com.x + a.ux * 8, victim.state.com.z + a.uz * 8, a.ux, a.uz);
        } else if (scene.time - a.called > LATEST || s.mode === 'crash' || a.lost > 3) {
          this.stop(a);
          traffic!.settle(rescuer, a.x, a.z, Math.atan2(-a.ux, a.uz), 0);
          rescuer.kept = a.stands = true;
          a.lost = 0;
          rescuer.order = (q) => this.drive(q, a);
          rescue.bring(a.x, a.z, Math.atan2(-a.ux, a.uz));
        }
      }
      rescue.tow(s.com.x, s.com.z);
    } else if (scene.harm === 'light') scene.helped = victim.state.mode !== 'crash';
    else if (scene.time > CALL && a.called < 0 && !sliding) this.call(a);
    else if (a.called >= 0 && scene.time - a.called > 25) scene.helped = true;

    if (!a.over) {
      const duty = scene.update(dt, com.x, com.z, this.player.mode === 'crash', this.player.speed);
      if (duty === 'left') {
        a.over = true;
        this.announce(this.conduct.record('left', scene.harm === 'light' ? 10 : 9, 0, scene.harm), 'left_scene', scene.harm === 'light' ? 10 : 9);
      } else if (duty === 'free') {
        a.over = true;
        this.tell(scene.harm === 'light' ? 'they_are_fine' : 'help_is_there', 'good');
      }
      const down = this.player.mode === 'crash';
      this.waits = !a.over && !down && this.player.speed < 3;
      this.prompt = a.over || down ? null : host.t(duty === 'wait' ? (scene.harm === 'light' ? 'duty_check' : 'duty_wait') : duty === 'return' ? 'duty_return' : 'duty_stay');
      return;
    }
    this.prompt = null;
    this.waits = false;
    /* Everybody stays as they are until nobody looks. */
    if (Math.hypot(com.x - scene.x, com.z - scene.z) > 130 || (scene.harm === 'light' && scene.helped)) this.close();
  }

  /** Takes everything about an accident off the slope. */
  close(): void {
    const a = this.accident;
    if (!a) return;
    this.accident = null;
    this.prompt = null;
    this.waits = false;
    this.hill.rescue.hide();
    const light = a.scene.harm === 'light' && a.scene.helped;
    for (const q of [a.victim, a.rescuer]) {
      if (!q) continue;
      if (q === a.rescuer) this.host.dress(q.state, false);
      this.traffic?.dismiss(q, light);
    }
  }

  /** Keeps the player standing at the accident as long as they do not want to go anywhere. */
  hold(input: ControlInput): void {
    if (!this.waits || input.push || input.jump || input.steer !== 0 || input.tuck !== 0 || input.pose) return;
    stance(this.player, this.hill.ground.surface(this.player.com.x, this.player.com.z, this.n), input);
  }

  /* ------------------------------------------------------------------ time */

  /**
   * `held` is true while the player has not moved yet from the place where they were put; `blow` is the worst hit of
   * their present fall. Returns true when it was taken.
   */
  update(dt: number, skis: boolean, held: boolean, blow: Blow | null): boolean {
    const s = this.player;
    this.quiet -= dt;
    if (this.done) {
      if (this.accident) this.attend(this.accident, dt);
      return false;
    }
    const { terrain } = this.hill.ground;
    const moving = s.speed > 0.8;
    this.stood = moving || !skis ? 0 : this.stood + dt;
    this.under = moving ? this.under + dt : 0;
    if (skis) {
      /* Coming onto a piste from beside it is like setting off. */
      const d = terrain.pisteDistance(s.com.x, s.com.z);
      if (d < -3) this.outside = true;
      else if (d > 0 && this.outside) {
        this.outside = false;
        this.under = 0;
      }
    }
    if (this.conduct.update(dt, skis && s.speed > 2)) this.tell('cleared', 'good');
    if (this.accident) this.attend(this.accident, dt);
    else if (skis && !held) this.stand(dt);
    if (this.conduct.standing === 'withdrawn' && (!this.accident || this.accident.over)) {
      this.ending += dt;
      if (this.ending > ENDS && s.mode !== 'crash') {
        this.done = true;
        this.host.dayOver(this.conduct.entries);
      }
      return false;
    }
    if (!blow) {
      this.lying = 0;
      return false;
    }
    /* The report comes when the body has come to rest. */
    this.lying = s.speed < 0.7 || s.mode !== 'crash' ? this.lying + dt : 0;
    if (this.lying < 1.3) return false;
    this.lying = 0;
    this.host.hurt(blow);
    return true;
  }

  /** Rule 6: a word to somebody who has stopped where nobody can see them or pass. */
  private stand(dt: number): void {
    const s = this.player;
    if (this.stood < 6 || s.mode === 'crash') {
      if (this.stood === 0) this.noted = false;
      return;
    }
    this.look -= dt;
    if (this.noted || this.look > 0) return;
    this.look = 2;
    const d = this.hill.ground.terrain.pisteDistance(s.com.x, s.com.z);
    if (d < 2.5) return;
    const place = this.placeAt(s.com.x, s.com.z);
    const blind = place.sight < BLIND && place.slope > 4;
    if (!blind && place.width > NARROW) return;
    this.noted = true;
    this.verdict = { fault: 'first', rule: 6, mine: true, closing: 0 };
    this.conduct.record('blind', 6, 0);
    this.host.say({ key: 'rule 6', text: `${this.host.t(blind ? 'stands_blind' : 'stands_narrow')}: ${this.host.t('rule_6_short')}`, kind: 'rule', tone: 'info' });
  }
}
