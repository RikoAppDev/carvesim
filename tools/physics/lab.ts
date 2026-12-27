/* Measurements shared by the physics tests and the report script. Every function returns plain numbers. */
import { Terrain } from '../../src/world/terrain';
import { makeSyntheticResort } from '../../src/world/synthetic';
import { SkierSim, neutralInput, type SkierParams } from '../../src/physics';
import type { ControlInput, SkierState } from '../../src/core/types';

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
