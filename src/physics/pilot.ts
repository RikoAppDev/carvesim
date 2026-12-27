import type { ControlInput, SkierState, SurfaceSample, TerrainSampler } from '../core/types';
import { G } from './params';
import { LinePlan, type PlanOptions } from './plan';
import { steerAccel, techniqueOf } from './technique';

export type PilotStyle = 'school' | 'cruise' | 'carve' | 'race';

export interface PilotOptions {
  /** 0 beginner .. 1 expert. */
  skill: number;
  style: PilotStyle;
  /** Corridor width, m. */
  width: number;
  seed: number;
  /** Distance to the right of the line at which a racer comes to its end, m. */
  lane?: number;
}

const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);
const sat = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const wrap = (a: number) => a - 2 * Math.PI * Math.round(a / (2 * Math.PI));

/** Hardest braking on a straight, m/s2, and the time from the command to the bite of the skis, s. */
const CHECK = 6, CHECK_LEAD = 0.8;
/** Brake command for a deceleration on a straight, m/s2: skis at speed run on until they are well across, then each bit brakes a lot. */
const checkFor = (a: number) => (a <= 0 ? 0 : a < 1 ? 0.45 * a : 0.41 + 0.038 * a);

/** How fast a racer lets a loaded turn go in a compression, m/s3: whoever eases it at once is thrown over the skis. */
const EASE = 8;

/** Distance at which a racer passes somebody, m, and how fast the line moves over for it, m/s. */
const ROOM = 2.4, ASIDE = 2;
/** Length of the way to the finish on which every racer takes an own lane, m. */
const HOME = 220;

/** Skiers on the same line share its plan. */
const plans = new WeakMap<TerrainSampler, WeakMap<number[], Map<string, LinePlan>>>();
function planFor(terrain: TerrainSampler, line: number[], o: PlanOptions): LinePlan {
  let byLine = plans.get(terrain);
  if (!byLine) plans.set(terrain, (byLine = new WeakMap()));
  let byKey = byLine.get(line);
  if (!byKey) byLine.set(line, (byKey = new Map()));
  const key = `${o.platform.toFixed(2)}:${o.jerk.toFixed(0)}:${o.slack.toFixed(1)}:${o.braking.toFixed(2)}:${o.check.toFixed(2)}:${o.top.toFixed(0)}`;
  let p = byKey.get(key);
  if (!p) byKey.set(key, (p = new LinePlan(line, terrain, o)));
  return p;
}

/**
 * AI skier that follows a line by real turns through the same input as the player.
 *
 * 'race' tracks the straightened line with the planned speed. The other styles ski their own linked turns
 * inside the corridor and hold their speed with the shape of the turn: the faster, the further across the hill.
 */
export class Pilot {
  /** Course information of the last call, for displays and tests. */
  readonly debug = { s: 0, offset: 0, headingError: 0, planned: 0, wanted: 0 };

  private plan: LinePlan | null = null;
  private terrain: TerrainSampler | null = null;
  private at = 0;
  private known = false;
  /** Time from a steering command to the turn it causes, s. */
  private lag = 0.3;
  private lastX = 0;
  private lastZ = 0;
  private readonly surf: SurfaceSample = { h: 0, nx: 0, ny: 1, nz: 0 };

  /* linked turns */
  private side = 1;
  private hold = 0;
  private still = 0;
  private turnTime = 0;
  private lastTime = 0;
  private brake = 0;
  private wedge = 0;

  /* going round somebody: distance to the right of the line, wanted and present, m, and the plan point of the other */
  private wish = 0;
  private aside = 0;
  /** What is steered beyond that because the skis do not get there, m. */
  private more = 0;
  private wishAt = -1;
  /** Correction towards the line, m/s2. */
  private back = 0;
  private readonly vary: number;

  constructor(readonly line: number[], readonly opts: PilotOptions) {
    const r = Math.sin((opts.seed + 1) * 12.9898) * 43758.5453;
    this.vary = (r - Math.floor(r)) * 2 - 1;
    this.side = this.vary >= 0 ? 1 : -1;
  }

  drive(state: SkierState, terrain: TerrainSampler, out: ControlInput): void {
    out.steer = 0;
    out.brake = 0;
    out.wedge = 0;
    out.tuck = 0;
    out.jump = false;
    out.push = false;
    out.airYaw = 0;
    out.airPitch = 0;
    out.pose = null;
    if (this.line.length < 6) return;
    if (!this.plan || this.terrain !== terrain) {
      this.terrain = terrain;
      this.plan = planFor(terrain, this.line, this.planOptions(state));
      this.known = false;
    }
    const p = this.plan;
    this.locate(p, state);
    const dt = clamp(state.time - this.lastTime, 0, 0.1);
    this.lastTime = state.time;
    if (this.opts.style === 'race') this.race(p, state, out, dt);
    else this.free(p, state, out, dt);
  }

  private planOptions(state: SkierState): PlanOptions {
    const { style, width } = this.opts;
    const q = sat(this.opts.skill);
    const tech = techniqueOf(state);
    const drag = (0.5 * 0.98 * 0.2) / 94;
    const wind = (0.5 * 0.98 * 0.55) / 94;
    if (style === 'race')
      return {
        platform: Math.tan(tech.maxLean) * (0.62 + 0.3 * q), jerk: 14 + 34 * q, slack: width / 2, cut: 0.25,
        braking: 0.1 + 0.2 * q, scrub: 0.06, check: tech.ski === 'downhill' ? 0.3 : 0, top: 45, drag, wind, mu: 0.03, start: 45,
      };
    return {
      platform: 0.25 + 0.35 * q, jerk: 5 + 8 * q, slack: Math.min(6, width * 0.3), cut: 6,
      braking: 0.2, scrub: 0.12, check: 0, top: 30, drag, wind, mu: 0.04, start: 30,
    };
  }

  /** Index of the closest plan point: a walk along the line, or a full search after a jump or reset. */
  private locate(p: LinePlan, state: SkierState): void {
    const x = state.com.x, z = state.com.z;
    const d2 = (i: number) => (p.x[i] - x) * (p.x[i] - x) + (p.z[i] - z) * (p.z[i] - z);
    let i = this.at;
    if (!this.known || Math.abs(x - this.lastX) + Math.abs(z - this.lastZ) > 8) {
      let best = Infinity;
      for (let j = 0; j < p.n; j += 4) {
        const d = d2(j);
        if (d < best) {
          best = d;
          i = j;
        }
      }
      this.known = true;
    }
    this.lastX = x;
    this.lastZ = z;
    let d = d2(i);
    for (let m = 0; m < 60; m++) {
      const a = i < p.n - 1 ? d2(i + 1) : Infinity;
      const b = i > 0 ? d2(i - 1) : Infinity;
      if (a < d && a <= b) {
        i++;
        d = a;
      } else if (b < d) {
        i--;
        d = b;
      } else break;
    }
    this.at = i;
  }

  private sample(a: Float32Array, i: number): number {
    const n = a.length - 1;
    if (i <= 0) return a[0];
    if (i >= n) return a[n];
    const k = Math.floor(i);
    return a[k] + (a[k + 1] - a[k]) * (i - k);
  }

  /** Lateral acceleration of the path to a steering command. */
  private steerFor(state: SkierState, acc: number, terrain: TerrainSampler): number {
    const s = terrain.surface(state.com.x, state.com.z, this.surf);
    return clamp(acc / steerAccel(state.speed, G * s.ny, techniqueOf(state)), -1, 1);
  }

  /** Takes a racer round a slower skier on the line ahead. Called before `drive` for everybody who may be in the way. */
  around(state: SkierState, o: SkierState): void {
    const p = this.plan;
    if (!p || !this.known || o.mode === 'lift') return;
    const v = Math.max(1, state.speed);
    const closing = v - Math.max(0, (o.vel.x * state.vel.x + o.vel.y * state.vel.y + o.vel.z * state.vel.z) / v);
    const reach = Math.min(130, closing * 3.5);
    const dx = o.com.x - state.com.x, dz = o.com.z - state.com.z;
    if (closing < 3 || dx * dx + dz * dz > reach * reach) return;
    let best = -1, near = Infinity;
    for (let i = Math.max(0, this.at - 2), end = Math.min(p.n - 1, this.at + Math.ceil(reach / p.ds)); i <= end; i++) {
      const d = (p.x[i] - o.com.x) * (p.x[i] - o.com.x) + (p.z[i] - o.com.z) * (p.z[i] - o.com.z);
      if (d < near) {
        near = d;
        best = i;
      }
    }
    if (best < this.at - 1 || (this.wishAt >= 0 && this.wishAt < best)) return;
    /* Somebody who only brakes earlier for the same bend is not slower. */
    if (Math.min(v, p.v[best]) - v + closing < 3) return;
    const e = -(o.com.x - p.x[best]) * p.tz[best] + (o.com.z - p.z[best]) * p.tx[best];
    if (Math.abs(e) > ROOM) return;
    const left = Math.abs(e) < 0.6 && this.aside !== 0 ? this.aside < 0 : e > 0;
    this.wish = left ? e - ROOM : e + ROOM;
    this.wishAt = best;
  }

  private race(p: LinePlan, state: SkierState, out: ControlInput, dt: number): void {
    const q = sat(this.opts.skill);
    const terrain = this.terrain!;
    const v = Math.max(0.5, state.speed);
    const flat = Math.max(0.5, Math.hypot(state.vel.x, state.vel.z));
    const cx = state.vel.x / flat, cz = state.vel.z / flat;

    /*
     * Where the skier will be when a command given now takes effect. The body starts and stops to lean with a limited
     * angular acceleration, so a large change takes longer: the time grows with the root of the angle.
     */
    const kAhead = p.k[Math.min(p.n - 1, this.at + Math.round((flat * this.lag) / p.ds))];
    const change = Math.abs(Math.atan((kAhead * v * v) / G) - state.lean);
    this.lag += (0.12 + 0.33 * Math.sqrt(change) - this.lag) * 0.1;
    const lag = this.lag;
    const turn = clamp(state.curvature * flat * lag, -0.8, 0.8);
    const c = Math.cos(turn / 2), s = Math.sin(turn / 2);
    const mx = cx * c - cz * s, mz = cz * c + cx * s;
    const X = state.com.x + mx * flat * lag, Z = state.com.z + mz * flat * lag;
    const c1 = Math.cos(turn), s1 = Math.sin(turn);
    const hx = cx * c1 - cz * s1, hz = cz * c1 + cx * s1;
    let i = Math.min(p.n - 1, this.at + Math.round((flat * lag) / p.ds));
    for (let m = 0; m < 12; m++) {
      const along = (X - p.x[i]) * p.tx[i] + (Z - p.z[i]) * p.tz[i];
      const st = Math.round(along / p.ds);
      if (st === 0) break;
      const j = clamp(i + clamp(st, -6, 6), 0, p.n - 1);
      if (j === i) break;
      i = j;
    }
    const along = clamp((X - p.x[i]) * p.tx[i] + (Z - p.z[i]) * p.tz[i], -p.ds, p.ds);
    const fi = i + along / p.ds;
    const e = -(X - p.x[i]) * p.tz[i] + (Z - p.z[i]) * p.tx[i] - 0.5 * p.k[i] * along * along;
    const sinE = p.tx[i] * hz - p.tz[i] * hx;
    const cosE = p.tx[i] * hx + p.tz[i] * hz;
    const psi = Math.atan2(sinE, cosE);
    const k = this.sample(p.k, fi);
    const om = (1.3 + 0.7 * q) * Math.sqrt(clamp(13 / v, 0.4, 1.4));
    /* Back to the line at a flat angle: a slow racer who turned across the hill for it would stand still. */
    const far = p.opts.check > 0 ? Math.min(4, (0.7 * v) / om) : 4;
    const soon = Math.min(p.n - 1, this.at + Math.round((flat * 0.5) / p.ds));
    const dip = (Math.max(p.bend[this.at], p.bend[soon]) * v * v) / G;
    const pressed = p.opts.check > 0 ? sat((dip - 0.1) / 0.15) : 0;
    /* A turn through a compression leaves no room to change the line, so the way back waits, but not somebody ahead. */
    const turned = Math.max(Math.abs(k), Math.abs(p.k[soon])) * v * v;
    const slide = ASIDE * dt * (this.wishAt >= 0 ? 1 : 1 - pressed * sat((turned - 2) / 4));
    this.aside += clamp(this.wish - this.aside, -slide, slide);
    /* What a side slope or a light spot leaves over is steered out while somebody is in the way. */
    const off = -(state.com.x - p.x[this.at]) * p.tz[this.at] + (state.com.z - p.z[this.at]) * p.tx[this.at];
    this.more = clamp(this.more + (this.wishAt >= 0 ? 0.4 * clamp(this.aside - off, -2, 2) : -this.more) * dt, -1.5, 1.5);
    this.wish = p.n - this.at < HOME / p.ds ? (this.opts.lane ?? 0) : 0;
    this.wishAt = -1;
    let acc = k * v * v - 1.7 * om * v * Math.sin(clamp(psi, -1.2, 1.2)) - om * om * clamp(e - this.aside - this.more, -far, far);
    if (p.opts.check > 0) {
      const bend = k * v * v;
      let back = acc - bend;
      if (bend * back < 0 && Math.abs(bend) > 4) {
        /* Off the line or on even ground the turn is let go as fast as needed. */
        const free = sat((Math.abs(e - this.aside) - 1.2) / 0.8) + sat((Math.abs(psi) - 0.14) / 0.1) + 1 - pressed;
        const most = Math.max(0, -Math.sign(bend) * this.back) + EASE * (1 + 12 * free) * dt;
        back = -Math.sign(bend) * Math.min(Math.abs(back), most);
        acc = bend + back;
      }
      this.back = back;
    }

    out.steer = this.steerFor(state, acc, terrain);

    /*
     * Speed. Braking builds up over almost half a second, so the plan is read that far ahead. What gravity gives more
     * than the plan allows is taken out by drifting: skis at an angle beta to the path brake with sin(beta) times the
     * lateral force. On a straight standing up is the only brake.
     */
    const j0 = this.at, j1 = Math.min(p.n - 1, this.at + Math.max(2, Math.round((flat * 0.45) / p.ds)));
    const ahead = p.v[j1];
    const over = v - Math.min(ahead, p.v[j0] * 1.03);
    const airborne = state.mode === 'air';
    const load = Math.abs(k * v * v);
    const planned = (p.v[j1] * p.v[j1] - p.v[j0] * p.v[j0]) / (2 * Math.max(1, j1 - j0) * p.ds);
    const surplus = -G * p.grade[j1] * p.ny[j1] - 0.03 * (G + load) - 0.0029 * v * v - planned + 1.2 * (v - p.v[j0]);
    const lateral = Math.max(5, Math.abs(state.curvature) * v * v, load);
    const turning = sat((Math.abs(acc) - 2) / 3) * (acc * k > 0 ? 1 : 0);
    /* Far too fast for what comes, a racer checks the speed with a harder drift, on a straight as well. */
    const hard = p.opts.check > 0 ? sat((over - 2) / 3) : sat((over - 3) / 6);
    let drift = over > -0.5 ? sat(over + 0.5) * Math.min(0.35 + 0.3 * hard, Math.max(0, surplus) / lateral) * Math.max(turning, 0.6 * hard) : 0;
    if (p.opts.check > 0) {
      /* Out of a straight run the skis need most of a second to come across, so a check begins that much earlier. */
      const j2 = Math.min(p.n - 4, j0 + Math.round((flat * CHECK_LEAD) / p.ds));
      const slowing = (p.v[j2] * p.v[j2] - p.v[j2 + 3] * p.v[j2 + 3]) / (6 * p.ds);
      const wanted = slowing - G * p.grade[j2] * p.ny[j2] - 0.03 * G - 0.0029 * v * v + 1.2 * (v - p.v[j0]);
      const free = p.even[Math.min(p.n - 1, j0 + 3)] * (1 - sat((Math.abs(acc) - 2) / 4));
      if (slowing > 0 && v > p.v[j2]) drift = Math.max(drift, checkFor(Math.min(wanted, CHECK * free)));
      /* From one side to the other the skis have to come under the body first. */
      if (acc * state.lean < 0) drift *= 1 - sat((Math.abs(state.lean) - 0.1) / 0.2);
    }
    this.brake += (drift - this.brake) * 0.2;
    out.brake = airborne || this.brake < 0.04 ? 0 : this.brake;
    out.tuck = over < 0.3 ? sat((7 - load) / 3) : 0;
    out.push = v < 6 && over < -1;
    if (airborne) out.steer = 0;

    const D = this.debug;
    D.s = this.at * p.ds;
    D.offset = -(state.com.x - p.x[this.at]) * p.tz[this.at] + (state.com.z - p.z[this.at]) * p.tx[this.at];
    D.headingError = psi;
    D.planned = p.v[this.at];
    D.wanted = acc;
  }

  private free(p: LinePlan, state: SkierState, out: ControlInput, dt: number): void {
    const { style, width } = this.opts;
    const q = sat(this.opts.skill);
    const terrain = this.terrain!;
    const school = style === 'school';
    const carve = style === 'carve';
    const v = Math.max(0.3, state.speed);
    const flat = Math.max(0.3, Math.hypot(state.vel.x, state.vel.z));
    const i = this.at;
    const look = Math.min(p.n - 1, i + Math.round((flat * 0.8 + 2) / p.ds));
    const heading = flat > 0.6 ? Math.atan2(state.vel.x, -state.vel.z) : state.heading;
    const lineH = Math.atan2(p.tx[look], -p.tz[look]);
    const psi = wrap(heading - lineH);
    const e = -(state.com.x - p.x[i]) * p.tz[i] + (state.com.z - p.z[i]) * p.tx[i];

    const cruiseV = (school ? 3.6 + 3 * q : carve ? 9 + 8 * q : 6 + 7 * q) * (1 + 0.12 * this.vary);
    const vT = Math.min(cruiseV, p.v[look], p.v[i]);
    const aC = (school ? 1.8 + q : carve ? 4 + 3 * q : 2.6 + 2.2 * q) * (1 + 0.1 * this.vary);
    const half = Math.max(0.8, width * 0.42);

    /* Slope under the skier: direction of the fall line and its steepness. */
    const s = terrain.surface(state.com.x, state.com.z, this.surf);
    const steep = Math.hypot(s.nx, s.nz) / s.ny;
    const fall = steep > 0.02 ? Math.atan2(s.nx, -s.nz) : lineH;

    /* Turn shape: faster than wanted means longer traverses, slower means closer to the fall line. */
    const fast = (v - vT) / Math.max(2, vT);
    const shape = (school ? 0.75 : carve ? 0.8 : 0.85) + 1.1 * fast;
    let theta = clamp(shape, 0.12, 1.35) * sat((steep - 0.04) / 0.1);
    if (half < 2) theta *= half / 2;

    this.turnTime += dt;
    const across = Math.sin(Math.abs(psi));
    const R = (v * v) / aC;
    const outgoing = psi * this.side > 0 || e * this.side > half;
    const reach = e * this.side + (outgoing ? v * across * (0.55 + (school ? 0.35 : 0.1)) + R * (1 - Math.cos(psi)) : 0);
    const reached = psi * this.side > theta - 0.14;
    this.hold = reached ? this.hold + dt : 0;
    const rhythm = school ? 0.7 : carve ? 0.25 : 0.4;
    if (outgoing && this.turnTime > 0.5 && (reach > half || (this.hold > rhythm && e * this.side > -0.25 * half))) {
      this.side = -this.side;
      this.hold = 0;
      this.turnTime = 0;
    }
    let want = lineH + this.side * theta;
    /* Off the corridor: come back first. */
    const out0 = Math.abs(e) - half;
    if (out0 > 0) want = lineH - Math.sign(e) * clamp(0.15 + out0 * 0.12, 0, 0.9);
    /* Never turn uphill unless there is speed to lose. */
    /* Skis that stand across the hill hold: whoever wants to go on points them down again. */
    const rest = sat((1.1 - state.speed) / 0.5);
    this.still = state.speed < 0.4 || state.gait.kind !== 'none' ? this.still + dt : 0;
    const stuck = sat((this.still - 0.8) / 1.5);
    if (steep > 0.05) {
      const lim = 1.35 + 0.35 * sat(fast) - 0.45 * rest - 0.6 * stuck;
      want = fall + clamp(wrap(want - fall), -lim, lim);
    }
    const err = wrap(want - heading);
    const acc = clamp(v * (carve ? 2.4 : 2) * err, -aC, aC) + p.k[look] * v * v;
    out.steer = this.steerFor(state, acc, terrain);
    if (rest > 0) out.steer += (clamp(err / 0.25, -1, 1) - out.steer) * rest;

    /* Turn shape alone cannot always hold the speed: skid or plough for the rest. */
    if (school) {
      const base = 0.35 + 0.5 * sat(steep / 0.25) + 0.6 * fast;
      this.wedge += (clamp(base, v < vT * 0.6 ? 0 : 0.15, 1) - this.wedge) * Math.min(1, dt / 0.3);
      out.wedge = this.wedge;
      out.brake = 0;
    } else {
      const b = fast > 0.22 ? sat((fast - 0.22) * 1.3) * 0.6 : 0;
      this.brake += (b - this.brake) * Math.min(1, dt / 0.15);
      out.brake = this.brake > 0.06 ? this.brake : 0;
      out.tuck = carve && fast < -0.3 && theta < 0.3 ? 0.5 : 0;
    }
    /* Deep snow holds even skis that point down: the poles help to get them going. */
    out.push = (v < Math.min(2.5, vT * 0.6) && steep < 0.12) || (stuck > 0.9 && Math.abs(wrap(state.heading - fall)) < 0.7);
    if (state.mode === 'air') out.steer = out.brake = out.wedge = 0;

    const D = this.debug;
    D.s = i * p.ds;
    D.offset = e;
    D.headingError = psi;
    D.planned = vT;
    D.wanted = acc;
  }
}
