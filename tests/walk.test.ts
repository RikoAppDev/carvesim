import { describe, expect, it } from 'vitest';
import type { SkierState, SnowSample, SurfaceSample, TerrainSampler } from '../src/core/types';
import { SkierSim, stepLength, Walker, walkSpeed, type Solid, type WalkInput } from '../src/physics';

const DEG = 180 / Math.PI;
const DT = 1 / 60;

/** Plane that falls to the south, with a second slope beyond `bend` metres north. */
function hill(deg: number, loose = 0.01, density = 380, bend = Infinity, beyond = 0): TerrainSampler {
  const a = Math.tan(deg / DEG);
  const b = Math.tan(beyond / DEG);
  const h = (z: number) => (-z < bend ? -z * a : bend * a + (-z - bend) * b);
  return {
    height: (_x, z) => h(z),
    surface(_x: number, z: number, out: SurfaceSample) {
      const t = -z < bend ? a : b;
      const l = 1 / Math.hypot(1, t);
      out.h = h(z);
      out.nx = 0;
      out.ny = l;
      out.nz = t * l;
      return out;
    },
    snow(_x: number, _z: number, out: SnowSample) {
      out.groomed = loose < 0.05 ? 1 : 0;
      out.loose = loose;
      out.density = density;
      out.hardness = 4e7;
      out.shear = 9e4;
      out.mu = 0.04;
      return out;
    },
  };
}

const nothing: Solid = () => null;
const go = (forward = 1, turn = 0, face: number | null = null): WalkInput => ({ forward, turn, face });

interface Log {
  speed: number;
  slip: number;
  steps: number[];
  bob: number;
  leap: number;
  climb: number;
}

/** Walks for some seconds and measures the feet and the body. */
function walk(w: Walker, s: SkierState, seconds: number, input: WalkInput, ground: TerrainSampler): Log {
  const last = s.skis.map((k) => ({ ...k.pos, lifted: true }));
  const prints: { x: number; z: number; y: number }[] = [];
  let slip = 0;
  let leap = 0;
  let lo = Infinity;
  let hi = -Infinity;
  w.onStep = (_k, x, y, z) => prints.push({ x, y, z });
  const from = { ...s.com };
  let before = { ...s.com };
  for (let t = 0; t < seconds; t += DT) {
    w.step(DT, input, s);
    s.skis.forEach((k, i) => {
      const p = last[i];
      if (!k.lifted && !p.lifted) slip = Math.max(slip, Math.hypot(k.pos.x - p.x, k.pos.y - p.y, k.pos.z - p.z));
      if (!k.lifted && p.lifted) Object.assign(p, k.pos);
      if (k.lifted) Object.assign(p, k.pos);
      p.lifted = !!k.lifted;
    });
    leap = Math.max(leap, Math.hypot(s.com.x - before.x, s.com.y - before.y, s.com.z - before.z));
    before = { ...s.com };
    if (t > 2) {
      const h = s.com.y - ground.height(s.com.x, s.com.z);
      lo = Math.min(lo, h);
      hi = Math.max(hi, h);
    }
  }
  const steps = prints.slice(2).map((p, i) => Math.hypot(p.x - prints[i + 1].x, p.z - prints[i + 1].z, p.y - prints[i + 1].y));
  w.onStep = null;
  return { speed: Math.hypot(s.com.x - from.x, s.com.y - from.y, s.com.z - from.z) / seconds, slip, steps, bob: hi - lo, leap, climb: (s.com.y - from.y) / seconds };
}

function onFoot(ground: TerrainSampler, solid: Solid = nothing, heading = 0): { w: Walker; s: SkierState } {
  const sim = new SkierSim(ground);
  const w = new Walker(ground, solid);
  w.place(sim.state, 0, 0, heading);
  return { w, s: sim.state };
}

describe('walking', () => {
  it('has the speed of a person in ski boots', () => {
    expect(walkSpeed(0, 0, 0.004)).toBeGreaterThan(1.2);
    expect(walkSpeed(0, 0, 0.004)).toBeLessThan(1.5);
    const up = walkSpeed(Math.tan(25 / DEG), 25, 0.01);
    expect(up).toBeGreaterThan(0.35);
    expect(up).toBeLessThan(0.5);
    expect(up * Math.sin(25 / DEG)).toBeGreaterThan(0.15);
    expect(up * Math.sin(25 / DEG)).toBeLessThan(0.25);
    expect(walkSpeed(0, 0, 0.3)).toBeLessThan(0.9);
    expect(walkSpeed(Math.tan(40 / DEG), 40, 0)).toBe(0);
    for (const g of [-0.7, -0.3, 0, 0.3, 0.7]) expect(stepLength(walkSpeed(g, Math.atan(Math.abs(g)) * DEG, 0), g, 0)).toBeGreaterThanOrEqual(0.45);
  });

  it.each([
    [0, 0, 0.01, 380],
    [25, 0, 0.01, 380],
    [20, Math.PI, 0.01, 380],
    [15, Math.PI / 2, 0.3, 120],
  ])('keeps the feet where they are put down: %i degrees, heading %f, %f m of loose snow', (deg, heading, loose, density) => {
    const ground = hill(deg, loose, density);
    const { w, s } = onFoot(ground, nothing, heading);
    const m = walk(w, s, 14, go(), ground);
    expect(m.slip).toBeLessThan(1e-6);
    expect(m.leap).toBeLessThan(0.03);
    expect(m.bob).toBeGreaterThan(0.02);
    expect(m.bob).toBeLessThan(0.045);
    expect(m.steps.length).toBeGreaterThan(8);
    const steady = m.steps.slice(2, -1);
    for (const l of steady) {
      expect(l).toBeGreaterThan(0.42);
      expect(l).toBeLessThan(0.72);
    }
    const g = -Math.tan(deg / DEG) * -Math.cos(heading);
    const expected = walkSpeed(g, deg, w['sink']);
    expect(m.speed).toBeGreaterThan(expected * 0.88);
    expect(m.speed).toBeLessThan(expected * 1.05);
  });

  it('stands with the feet together after a stop and after a turn on the spot', () => {
    const ground = hill(10);
    const { w, s } = onFoot(ground);
    walk(w, s, 3.3, go(), ground);
    walk(w, s, 2.5, go(0), ground);
    expect(w.still).toBe(true);
    expect(Math.hypot(s.skis[0].pos.x - s.skis[1].pos.x, s.skis[0].pos.z - s.skis[1].pos.z)).toBeLessThan(0.3);
    walk(w, s, 3, go(0, 0, 2), ground);
    expect(w.still).toBe(true);
    expect(s.heading).toBeCloseTo(2, 2);
    for (const k of s.skis) expect(Math.abs(Math.atan2(k.fwd.x, -k.fwd.z) - 2)).toBeLessThan(0.3);
  });

  it('stops at a trunk and at a wall without trembling or passing', () => {
    const trunk: Solid = (x, z, r) => {
      const d = Math.hypot(x - 0.02, z + 3) || 1e-6;
      const depth = r + 0.25 - d;
      return depth > 0 ? { nx: (x - 0.02) / d, nz: (z + 3) / d, depth } : null;
    };
    const wall: Solid = (_x, z, r) => (z - r < -3 ? { nx: 0, nz: 1, depth: r - 3 - z } : null);
    for (const [solid, edge] of [[trunk, -3 + 0.25], [wall, -3]] as const) {
      const ground = hill(4);
      const { w, s } = onFoot(ground, solid);
      walk(w, s, 5, go(), ground);
      const at = { ...s.com };
      let far = 0;
      for (let i = 0; i < 180; i++) {
        w.step(DT, go(), s);
        far = Math.max(far, Math.hypot(s.com.x - at.x, s.com.z - at.z));
      }
      expect(far).toBeLessThan(0.004);
      expect(w.position.z - 0.28).toBeGreaterThan(edge - 0.002);
      expect(w.position.z).toBeLessThan(edge + 0.36);
      expect(w.blocked).toBe('solid');
      expect(w.still).toBe(true);
    }
  });

  it('does not climb a slope of 45 degrees', () => {
    const ground = hill(10, 0.01, 380, 3, 45);
    const { w, s } = onFoot(ground);
    walk(w, s, 8, go(), ground);
    expect(-w.position.z).toBeLessThan(3);
    expect(w.blocked).toBe('steep');
    const at = { ...s.com };
    walk(w, s, 3, go(), ground);
    expect(Math.hypot(s.com.x - at.x, s.com.z - at.z)).toBeLessThan(0.004);
    expect(w.still).toBe(true);
  });

  it.each([0, 20, 32])('changes between skis and boots without a jump on %i degrees', (deg) => {
    const ground = hill(deg, 0.06, 200);
    const sim = new SkierSim(ground);
    const s = sim.state;
    sim.reset(0, 0, Math.PI / 2);
    const w = new Walker(ground, nothing);
    let before = { ...s.com };
    let leap = 0;
    let foot = 0;
    let feet = s.skis.map((k) => ({ ...k.pos }));
    const seen = () => {
      leap = Math.max(leap, Math.hypot(s.com.x - before.x, s.com.y - before.y, s.com.z - before.z));
      s.skis.forEach((k, i) => (foot = Math.max(foot, Math.hypot(k.pos.x - feet[i].x, k.pos.y - feet[i].y, k.pos.z - feet[i].z))));
      before = { ...s.com };
      feet = s.skis.map((k) => ({ ...k.pos }));
    };
    w.takeOff(s);
    seen();
    expect(s.carry).toBe(0);
    let n = 0;
    while (w.phase === 'taking' && n++ < 400) {
      w.step(DT, go(0), s);
      seen();
    }
    expect(n * DT).toBeGreaterThan(2);
    expect(n * DT).toBeLessThan(3);
    expect(s.carry).toBe(1);
    for (let i = 0; i < 300; i++) {
      w.step(DT, go(1, 0.2), s);
      seen();
    }
    for (let i = 0; i < 200; i++) {
      w.step(DT, go(0, 0, Math.PI / 2), s);
      seen();
    }
    expect(w.still).toBe(true);
    const p = w.layPlace();
    sim.reset(p.x, p.z, Math.PI / 2);
    w.putOn(s);
    seen();
    n = 0;
    while (w.phase === 'putting' && n++ < 400) {
      w.step(DT, go(0), s);
      seen();
    }
    expect(s.mode).toBe('idle');
    expect(s.carry).toBe(0);
    sim.reset(p.x, p.z, Math.PI / 2);
    seen();
    expect(leap).toBeLessThan(0.03);
    expect(foot).toBeLessThan(0.12);
  });
});
