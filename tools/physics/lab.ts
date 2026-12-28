/* Measurements shared by the physics tests and the report script. Every function returns plain numbers. */
import { Terrain } from '../../src/world/terrain';
import { makeSyntheticResort } from '../../src/world/synthetic';
import { SkierSim, neutralInput, raceParams, type SkierParams } from '../../src/physics';
import type { ControlInput, SkierState } from '../../src/core/types';
import type { SkiType } from '../../src/core/ui';

export const RAD = Math.PI / 180;
export const DT = 1 / 120;

export interface SlopeOpts {
  slope?: number;
  hard?: number;
  fresh?: number;
  temp?: number;
  wild?: boolean;
}

const cache = new Map<string, Terrain>();
export function plane(o: SlopeOpts = {}): Terrain {
  const key = JSON.stringify(o);
  let t = cache.get(key);
  if (!t) {
    t = new Terrain(makeSyntheticResort({ slopeDeg: o.slope ?? 10, plane: true, groomedAll: !o.wild }), {
      freshDepth: o.fresh ?? 0.35, temperature: o.temp ?? -6, pisteHardness: o.hard ?? 0.35,
    });
    cache.set(key, t);
  }
  return t;
}

/** Three kinds of snow off the piste: density kg/m3, friction, and the pressure scale of the layer in kPa. */
export const SNOW = {
  powder: { rho: 100, mu: 0.042, press: 0.8 },
  settled: { rho: 225, mu: 0.042, press: 3.7 },
  heavy: { rho: 400, mu: 0.07, press: 5.1 },
};

/** An even slope under such snow, everywhere or from z = `from` on behind 1.5 m of transition from the piste. */
export function softPlane(slope: number, kind: keyof typeof SNOW, depth = 0.3, from = -Infinity, hard = 0.35): Terrain {
  const base = plane({ slope, hard }), t = Object.create(base) as Terrain, q = SNOW[kind];
  t.snow = (x, z, out) => {
    base.snow(x, z, out, 1);
    const w = from === -Infinity ? 1 : Math.max(0, Math.min(1, (z - from) / 1.5)), mix = (a: number, b: number) => a + (b - a) * w;
    out.groomed = 1 - w;
    out.loose = mix(out.loose, depth);
    out.density = mix(out.density, q.rho);
    out.hardness *= (4e6 / out.hardness) ** w;
    out.shear *= (6e3 / out.shear) ** w;
    out.mu = mix(out.mu, q.mu);
    return out;
  };
  return t;
}

export function run(
  sim: SkierSim, seconds: number, input: ControlInput,
  each?: (t: number, s: SkierState, input: ControlInput) => void | boolean,
): number {
  const n = Math.round(seconds / DT);
  for (let i = 0; i < n; i++) {
    sim.step(DT, input);
    if (each && each((i + 1) * DT, sim.state, input) === false) return (i + 1) * DT;
  }
  return seconds;
}

const mean = (a: number[]) => a.reduce((x, y) => x + y, 0) / Math.max(1, a.length);

/** a. Terminal speed of a straight run and the value from the force balance with the measured posture. */
export function terminal(slope: number, tuck: number, params: Partial<SkierParams> = {}) {
  const t = plane({ slope });
  const sim = new SkierSim(t, { params: { airDensity: 1.05, ...params } });
  const input = neutralInput();
  input.tuck = tuck;
  const guess = Math.sqrt((90 * 9.81 * (Math.sin(slope * RAD) - 0.037 * Math.cos(slope * RAD))) / (0.5 * 1.05 * (tuck ? 0.185 : 0.55)));
  sim.reset(0, -1000, Math.PI, guess);
  let last = 0;
  for (let k = 0; k < 40; k++) {
    let x = 0;
    run(sim, 2, input, (_t, s) => {
      x += s.speed;
      if (s.com.z > 850) sim.reset(0, -1000, Math.PI, s.speed);
    });
    x /= 240;
    if (Math.abs(x - last) < 0.002) break;
    last = x;
  }
  const s = sim.state;
  const m = -s.forces.gravity.y / 9.81;
  const N = Math.hypot(s.forces.snowNormal.x, s.forces.snowNormal.y, s.forces.snowNormal.z);
  const F = Math.hypot(s.forces.friction.x, s.forces.friction.y, s.forces.friction.z);
  const D = Math.hypot(s.forces.drag.x, s.forces.drag.y, s.forces.drag.z);
  const mu = F / N;
  const cda = D / (0.5 * 1.05 * s.speed * s.speed);
  const snow = t.snow(0, 0, { groomed: 0, loose: 0, density: 0, hardness: 0, shear: 0, mu: 0 });
  const muKin = snow.mu * (0.95 + 0.005 * s.speed);
  const theory = Math.sqrt((m * 9.81 * (Math.sin(slope * RAD) - muKin * Math.cos(slope * RAD))) / (0.5 * 1.05 * cda));
  return { speed: last, theory, error: last / theory - 1, mu, muKin, cda, mode: s.mode };
}

/** b. Steady carved turn at a prescribed edge angle: the speed is chosen so that the lean fits the radius. */
export function carve(ski: SkierParams['ski'], edgeDeg: number, leanDeg: number, hard = 0.6) {
  const t = plane({ slope: 0.5, hard });
  const R0 = { allmountain: 15.5, slalom: 13, giant: 30, downhill: 50, freeride: 20 }[ski];
  const Rc = R0 * Math.cos(edgeDeg * RAD);
  const v = Math.sqrt(9.81 * Rc * Math.tan(leanDeg * RAD));
  const sim = new SkierSim(t, { params: { ski, maxLean: 1.2 } });
  const input = neutralInput();
  sim.reset(0, 0, Math.PI, v);
  const R: number[] = [], lean: number[] = [], edge: number[] = [], want: number[] = [], skid: number[] = [], sp: number[] = [];
  let steer = 0.3;
  let filt = 0;
  run(sim, 7, input, (tt, s) => {
    const k = s.speed;
    /* hold the speed: a tow force along the path, so that the turn is steady */
    const f = 90 * 3 * (v - k) + 45;
    sim.applyForce((s.vel.x / k) * f, (s.vel.y / k) * f, (s.vel.z / k) * f);
    const e = (Math.abs(s.skis[0].edge) + Math.abs(s.skis[1].edge)) / 2;
    filt += (e - filt) * 0.03;
    steer += (edgeDeg * RAD - filt) * 0.006;
    steer = Math.max(0.02, Math.min(1, steer));
    input.steer = steer;
    if (s.mode === 'crash') return false;
    if (tt > 5) {
      const Rm = 1 / Math.max(1e-4, Math.abs(s.curvature));
      R.push(1 / Rm);
      lean.push(Math.abs(s.lean));
      want.push(Math.atan((k * k) / (9.81 * Rm)));
      edge.push(e);
      skid.push(s.skid);
      sp.push(k);
    }
  });
  const e = mean(edge) / RAD;
  const radius = 1 / mean(R);
  const theory = R0 * Math.cos(mean(edge));
  return {
    edge: e, radius, theory, error: radius / theory - 1, lean: mean(lean) / RAD, leanTheory: mean(want) / RAD,
    skid: mean(skid), speed: mean(sp), mode: sim.state.mode,
  };
}

/** c. Hockey stop: distance and mean deceleration from 50 km/h. */
export function stop(hard: number, slope = 10, params: Partial<SkierParams> = {}) {
  const sim = new SkierSim(plane({ slope, hard }), { params });
  const input = neutralInput();
  sim.reset(0, -300, Math.PI, 50 / 3.6);
  run(sim, 0.3, input);
  const x0 = sim.state.com.x, z0 = sim.state.com.z, y0 = sim.state.com.y;
  const v0 = sim.state.speed;
  input.brake = 1;
  let maxEdge = 0;
  const time = run(sim, 12, input, (_t, s) => {
    maxEdge = Math.max(maxEdge, Math.abs(s.skis[0].edge));
    return !(s.speed < 0.4 || s.mode === 'crash');
  });
  const s = sim.state;
  const dist = Math.hypot(s.com.x - x0, s.com.y - y0, s.com.z - z0);
  return { distance: dist, time, decel: (v0 * v0) / (2 * dist), maxEdge: maxEdge / RAD, end: s.speed, mode: s.mode, reason: s.crashReason };
}

/** d. Snowplough on a gentle slope. */
export function plough(slope: number, v0 = 6, wedge = 1) {
  const sim = new SkierSim(plane({ slope }));
  const input = neutralInput();
  input.wedge = wedge;
  sim.reset(0, -300, Math.PI, v0);
  run(sim, 14, input);
  return { speed: sim.state.speed * 3.6, mode: sim.state.mode, wedge: sim.state.wedge };
}

export function energy(s: SkierState): number {
  const m = -s.forces.gravity.y / 9.81;
  return m * (0.5 * s.speed * s.speed + 9.81 * s.com.y);
}

interface Ride { hard?: number; assist?: number; brake?: number; off?: number }

/** A racer who runs straight, `off` degrees to the right of the fall line, with the controls in hand. */
function racer(ski: SkiType, slope: number, off: number, kmh: number, o: Ride) {
  const sim = new SkierSim(plane({ slope, hard: o.hard ?? 0.9 }), { params: raceParams(ski) }), input = neutralInput(), s = sim.state;
  sim.reset(200, -300, Math.PI + off * RAD, kmh / 3.6);
  input.assist = o.assist ?? 0.7;
  /** Direction of the path from the fall line, deg, positive to the right. */
  const way = () => turned(Math.atan2(s.vel.x, -s.vel.z) - Math.PI) / RAD;
  return { sim, s, input, way, fall: () => (s.mode === 'crash' ? `FALL ${s.crashReason}` : '') };
}
const turned = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

/** e. The brake alone, 1.5 s long, on a straight run across the slope: how far the path leaves the straight, positive to the right. */
export function courseKept(ski: SkiType, slope: number, off: number, kmh: number, o: Ride = {}) {
  const { sim, s, input, way, fall } = racer(ski, slope, off, kmh, o);
  run(sim, 0.4, input);
  const h0 = way(), x0 = s.com.x, z0 = s.com.z, ux = s.vel.x / Math.hypot(s.vel.x, s.vel.z), uz = s.vel.z / Math.hypot(s.vel.x, s.vel.z);
  let most = 0;
  input.brake = o.brake ?? 1;
  run(sim, 1.5, input, () => {
    if (s.speed * 3.6 > 30) most = Math.max(most, Math.abs(turned((way() - h0) * RAD) / RAD));
  });
  const end = turned((way() - h0) * RAD) / RAD, metres = -(s.com.x - x0) * uz + (s.com.z - z0) * ux, slow = s.speed * 3.6;
  input.brake = 0;
  run(sim, 0.7, input);
  return { end, most, metres, kmh: slow, after: turned((way() - h0) * RAD) / RAD, slip: sim.debug.slipAngle / RAD, fall: fall() };
}

/** Seconds, steering to the side of the ride, brake. */
export const MIXES: Record<string, [number, number, number][]> = {
  'steer, then brake': [[1, 1, 0], [1.5, 1, 1], [1, 1, 0]],
  'steer and brake at once, let go': [[1.2, 1, 1], [1.2, 1, 0]],
  'both let go': [[1.2, 1, 1], [1.2, 0, 0]],
  'brake let go, other key': [[1.2, 1, 1], [1.2, -1, 0]],
  'brake, then steer': [[0.7, 0, 1], [1.2, 1, 1], [1, 1, 0]],
  'brake, short, then steer': [[0.25, 0, 1], [1.2, 1, 1], [1, 1, 0]],
  'other side under the brake': [[1, 1, 1], [1.2, -1, 1], [1, -1, 0]],
  'other side out of a turn': [[1, 1, 0], [1.2, -1, 1], [1, -1, 0]],
  'key let go under the brake': [[1, 1, 1], [0.8, 0, 1], [1, 0, 0]],
  'brake in two pulls': [[0.5, 1, 0], [0.3, 1, 1], [0.3, 1, 0], [0.3, 1, 1], [1, 1, 0]],
  'half a key and full brake': [[1.2, 0.5, 1], [1, 0.5, 0]],
  'a third of the key': [[1.2, 0.3, 1], [1, 0.3, 0]],
};

/** f. Brake and steering one after the other (`brake` scales the first): way of the path, evenness of force and lean, and the seconds from letting go of the brake until the slip angle is that of the turn without it, or below 8 degrees. */
export function mixed(ski: SkiType, slope: number, kmh: number, side: number, script: [number, number, number][], o: Ride = {}) {
  const { sim, s, input, way, fall } = racer(ski, slope, 0, kmh, o);
  run(sim, 0.4, input);
  const force = () => Math.hypot(s.forces.snowNormal.x + s.forces.snowLateral.x, s.forces.snowNormal.y + s.forces.snowLateral.y, s.forces.snowNormal.z + s.forces.snowLateral.z) / -s.forces.gravity.y;
  let jolt = 0, tip = 0, f = force(), lean = s.lean, rate = 0, braked = 0, k = 0;
  let slips: number[] = [];
  for (const [time, steer, brake] of script) {
    input.steer = steer * side;
    if (brake > 0.5 || braked > 0.5) slips = [];
    braked = brake;
    input.brake = brake * (o.brake ?? 1);
    run(sim, time, input, () => {
      if (s.mode === 'crash') return false;
      if (brake <= 0.5) slips.push(Math.abs(sim.debug.slipAngle) / RAD);
      if (k++ % 2) return;
      const g = force(), w = (s.lean - lean) / RAD / (2 * DT);
      jolt = Math.max(jolt, Math.abs(g - f));
      if (k > 3) tip = Math.max(tip, Math.abs(w - rate));
      f = g;
      lean = s.lean;
      rate = w;
    });
  }
  const own = Math.max(8, 1.2 * mean(slips.slice(-24)));
  return { way: way() * side, kmh: s.speed * 3.6, jolt, tip, bite: slips.findIndex((a) => a < own) * DT, fall: fall() };
}

/** g. From a straight run into a full turn and from there into the opposite one: seconds until the body and the edges are over. */
export function edgeChange(ski: SkiType, slope: number, kmh: number, o: Ride = {}) {
  const { sim, s, input, fall } = racer(ski, slope, 0, kmh, o), lean: number[] = [], edge: number[] = [];
  run(sim, 0.4, input);
  const half = 1.8, n = Math.round(half / DT);
  for (const dir of [1, -1]) {
    input.steer = dir;
    run(sim, half, input, () => {
      lean.push(s.lean / RAD);
      edge.push((s.skis[0].edge + s.skis[1].edge) / 2 / RAD);
    });
  }
  const steady = (a: number[], end: number) => mean(a.slice(end - 48, end)), when = (a: number[], from: number, v: number) => {
    for (let i = from; i < a.length; i++) if (Math.sign(v) * (a[i] - v) >= 0) return (i - from + 1) * DT;
    return NaN;
  };
  const top = steady(lean, 2 * n), upright = when(lean, n, -0.01), flat = when(edge, n, -0.01), l = when(lean, n, 0.8 * top), e = when(edge, n, 0.8 * steady(edge, 2 * n));
  let rate = 0;
  for (let i = n + 4; i < 2 * n; i++) rate = Math.max(rate, Math.abs(lean[i] - lean[i - 4]) / (4 * DT));
  return { upright, lean: l, edge: e, leanUp: l - upright, edgeUp: e - flat, first: when(lean, 0, 0.8 * steady(lean, n)), rate, top, fall: fall() };
}

/** h. A key that is only touched. */
export function tapped(ski: SkiType, slope: number, kmh: number, o: Ride = {}) {
  const { sim, s, input, way, fall } = racer(ski, slope, 0, kmh, o);
  run(sim, 0.4, input);
  const h0 = way(), x0 = s.com.x;
  let lean = 0;
  input.steer = 1;
  run(sim, 0.1, input);
  input.steer = 0;
  run(sim, 1.4, input, () => {
    lean = Math.max(lean, Math.abs(s.lean) / RAD);
  });
  return { lean, course: way() - h0, aside: x0 - s.com.x, fall: fall() };
}

/** i. Brake until the skier stands. */
export function hockey(ski: SkiType, slope: number, kmh: number, steer: number, o: Ride = {}) {
  const { sim, s, input, fall } = racer(ski, slope, o.off ?? 0, kmh, o);
  run(sim, 0.3, input);
  let path = 0;
  input.brake = 1;
  input.steer = steer;
  const time = run(sim, 14, input, () => {
    path += s.speed * DT;
    return s.speed > 0.4 && s.mode !== 'crash';
  });
  return { way: path, time, across: turned(s.heading - Math.PI) / RAD, fall: fall() };
}

/** j. A control held for 2 s out of a straight run down the fall line: course change deg, way to the side m and speed km/h after 1 s and 2 s. */
export function heldControl(ski: SkiType, slope: number, kmh: number, steer: number, brake: number, o: Ride = {}) {
  const { sim, s, input, way, fall } = racer(ski, slope, 0, kmh, o);
  run(sim, 0.5, input);
  const h0 = way(), x0 = s.com.x, from = s.speed * 3.6;
  input.steer = steer;
  input.brake = brake;
  const at = [1, 2].map(() => {
    run(sim, 1, input);
    return { course: way() - h0, aside: x0 - s.com.x, kmh: s.speed * 3.6 };
  });
  return { from, at, fall: fall() };
}
