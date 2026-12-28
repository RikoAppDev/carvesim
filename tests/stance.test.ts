import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Stand } from '../src/motion/figure';
import { anyBuild, anyRough, arm, CLEAN, dice, placeFor, Player, RAD, ramp } from './player';

beforeEach(() => {
  vi.stubGlobal('document', { createElement: () => ({}) });
});
afterEach(() => vi.unstubAllGlobals());

const sway = (t: number, seed: number) => 0.7 * RAD * Math.sin(t * 1.6 + seed) + 0.3 * RAD * Math.sin(t * 4.1 + seed * 3);

/** Stances that must not become the middle, and the hint that belongs to each. */
const WRONG: Record<string, { s: (r: () => number) => Partial<Stand>; hint: string[] }> = {
  'bent to the keyboard': { s: () => ({ crouch: 0.3, pitch: 0.5, lean: -8 * RAD, feet: 0.4, left: arm(0.1, 1.5, 0.1) }), hint: ['hand', 'bend', 'lean'] },
  'bent knees': { s: (r) => ({ crouch: 0.24 + 0.12 * r(), pitch: 0.15 }), hint: ['bend'] },
  'bent forward': { s: (r) => ({ pitch: 0.7 + 0.3 * r(), crouch: 0.05 }), hint: ['bend'] },
  'leaning': { s: (r) => ({ lean: (r() < 0.5 ? -1 : 1) * (7 + 3 * r()) * RAD }), hint: ['lean'] },
  'feet too wide': { s: () => ({ feet: 0.78 }), hint: ['wide', 'bend'] },
  'one hand forward': { s: () => ({ right: arm(0.1, 1.5, 0.1) }), hint: ['hand'] },
  'turned': { s: (r) => ({ yaw: (r() < 0.5 ? -1 : 1) * (0.7 + 0.3 * r()) }), hint: ['turn'] },
};

describe('calibration by itself', () => {
  it('takes upright people of every size within four seconds', () => {
    const r = dice(11);
    const times: number[] = [];
    for (let i = 0; i < 200; i++) {
      const build = anyBuild(r);
      const p = new Player(i, anyRough(r), build);
      p.tracker.findPlace(true);
      const z = placeFor(build);
      p.run(6, (t) => ({ z, lean: sway(t, i), crouch: 0.03 * r(), feet: 0.15 * build.height + 0.08 * r() }), () => {});
      times.push(p.ready || 99);
    }
    const share = times.filter((t) => t <= 4).length / times.length;
    console.log(`upright: ${(share * 100).toFixed(1)} % within 4 s, median ${times.sort((a, b) => a - b)[100].toFixed(2)} s, not at all ${times.filter((t) => t > 6.2).length}`);
    expect(share).toBeGreaterThanOrEqual(0.95);
  });

  it('refuses every wrong stance and names what to change', () => {
    const r = dice(5);
    const names = Object.keys(WRONG);
    const count: Record<string, { taken: number; hint: number; n: number }> = {};
    for (let i = 0; i < 210; i++) {
      const name = names[i % names.length];
      const c = (count[name] ??= { taken: 0, hint: 0, n: 0 });
      const { s, hint } = WRONG[name];
      const build = anyBuild(r);
      const p = new Player(1000 + i, anyRough(r), build);
      const z = placeFor(build);
      const wrong = s(r);
      p.tracker.findPlace(true);
      // The player comes to the place upright and then stands wrongly.
      const k = (t: number) => ramp(t, 0.6, 0.5);
      const hints: string[] = [];
      p.run(7, (t) => {
        const u = k(t);
        const o: Partial<Stand> = { z, lean: sway(t, i) + (wrong.lean ?? 0) * u, crouch: (wrong.crouch ?? 0) * u, pitch: (wrong.pitch ?? 0) * u, yaw: (wrong.yaw ?? 0) * u };
        const feet = 0.15 * build.height;
        o.feet = feet + ((wrong.feet ? (wrong.feet * build.height) / 1.8 : feet) - feet) * u;
        if (u > 0.5) Object.assign(o, wrong.left && { left: wrong.left }, wrong.right && { right: wrong.right });
        return o;
      }, (t) => t > 2 && hints.push(p.tracker.stance));
      c.n++;
      if (p.ready) c.taken++;
      const right = hints.filter((h) => hint.includes(h)).length / hints.length;
      if (right > 0.8) c.hint++;
    }
    console.log(Object.entries(count).map(([k, c]) => `${k}: taken ${c.taken}/${c.n}, right hint ${c.hint}`).join('\n'));
    expect(Object.values(count).reduce((a, c) => a + c.taken, 0)).toBe(0);
    for (const c of Object.values(count)) expect(c.hint / c.n).toBeGreaterThan(0.9);
  });

  it('does not send away somebody whose front the tracker takes for the back', () => {
    for (const hood of [1, 0.8]) {
      const p = new Player(8, { jitter: 0.006, rate: 25, delay: 0.09, lost: 0.02, swap: 0.01 });
      p.hood = hood;
      p.tracker.findPlace(true);
      p.run(3, () => ({}));
      if (hood === 1) expect(p.tracker.advice).toBe('face');
      p.run(6, () => ({}));
      if (hood === 1) expect(p.ready).toBeGreaterThan(4);
      // One look at the front is enough to know better.
      else expect(p.ready).toBeLessThan(4);
      expect(p.ready).toBeGreaterThan(0);
      const q = p.tracker.pose;
      p.run(1, () => ({ lean: 9 * RAD }));
      expect(q.lean).toBeGreaterThan(0.2);
      p.run(1, () => ({ lean: -9 * RAD }));
      expect(q.lean).toBeLessThan(-0.2);
      p.run(1, () => ({}));
      p.run(1, (t) => ({ yaw: 1.1 * ramp(t, 0, 0.3) }));
      expect(q.stop).toBeGreaterThan(0.5);
      p.run(1, () => ({}));
      p.run(1, () => ({ crouch: 0.35, pitch: 0.7 }));
      expect(q.flexion).toBeGreaterThan(0.7);
      expect(q.torsoPitch).toBeGreaterThan(0.3);
    }
  });

  it('is not misled by a tracker that mixes up front and back on the way down', () => {
    const p = new Player(9, { jitter: 0.006, rate: 20, delay: 0.09, lost: 0.02, swap: 0.01 }).settle();
    const q = p.tracker.pose;
    let stops = 0, blind = 0;
    for (let i = 0; i < 20; i++) {
      p.hood = i % 2;
      p.run(1.5, (t) => ({ lean: 2 * RAD * Math.sin(t * 2) }), () => {
        stops += q.stop ? 1 : 0;
        blind += q.confidence < 0.4 ? 1 : 0;
      });
    }
    expect(stops).toBe(0);
    expect(blind).toBe(0);
  });

  it('still sees somebody who really turns their back', () => {
    const p = new Player(10, { jitter: 0.006, rate: 20, delay: 0.09, lost: 0.02, swap: 0.01 }).settle();
    p.run(1, () => ({}));
    p.run(3, (t) => ({ yaw: Math.PI * ramp(t, 0, 0.8) }));
    expect(p.tracker.body.reversed).toBe(true);
    expect(p.tracker.pose.confidence).toBeLessThan(0.2);
  });

  it('starts the ring again when the player moves, and forgives a short loss', () => {
    const p = new Player(3, CLEAN);
    p.tracker.findPlace(true);
    p.run(1, () => ({}));
    expect(p.tracker.progress).toBeGreaterThan(0.3);
    const before = p.tracker.progress;
    p.run(0.15, () => null);
    expect(p.tracker.progress).toBeGreaterThanOrEqual(before);
    p.run(0.4, (t) => ({ x: t * 1.2 }));
    expect(p.tracker.progress).toBeLessThan(before);
  });

  it('needs no feet when there is no room for them', () => {
    const p = new Player(4, { ...CLEAN, jitter: 0.008 }, undefined, { tilt: 12 * RAD });
    p.tracker.whole = false;
    p.tracker.findPlace(false);
    p.run(4, (t) => ({ z: 1.7, lean: sway(t, 1) }));
    expect(p.ready).toBeGreaterThan(0);
    expect(p.ready).toBeLessThan(4);
  });
});

describe('the middle while playing', () => {
  const turned = (p: Player, time: number, at: (t: number) => Partial<Stand>) => {
    let on = 0;
    p.run(time, at, () => (on += p.tracker.pose.turn !== 0 ? 1 / p.rough.rate : 0));
    return on;
  };

  it('does not turn a standing skier for a minute of swaying and shifting the weight', () => {
    const r = dice(21);
    let worst = 0;
    for (let i = 0; i < 20; i++) {
      const p = new Player(50 + i, anyRough(r)).settle();
      p.tracker.rest = true;
      // Sway of 2 degrees, and every few seconds the weight on the other foot: 4 degrees.
      const on = turned(p, 60, (t) => ({ lean: 2 * RAD * Math.sin(t * 1.3 + i), shift: 0.065 * Math.tanh(4 * Math.sin(t * 0.7 + i)) }));
      worst = Math.max(worst, on);
    }
    console.log(`at rest, sway and weight shift, 20 x 60 s: turning for at most ${worst.toFixed(2)} s`);
    expect(worst).toBeLessThan(0.05);
  });

  it('turns soon after a lean that is meant, and stops with it', () => {
    const r = dice(8);
    const on: number[] = [], off: number[] = [];
    for (let i = 0; i < 100; i++) {
      const p = new Player(300 + i, anyRough(r)).settle();
      p.tracker.rest = true;
      p.run(1, () => ({}));
      let a = 0, b = 0;
      p.run(3, (t) => ({ lean: 9 * RAD * (ramp(t, 0.5, 0.35) - ramp(t, 1.8, 0.35)) }), (t) => {
        if (!a && p.tracker.pose.turn > 0) a = t;
        if (a && !b && t > 1.8 && !p.tracker.pose.turn) b = t;
      });
      on.push(a ? a - 0.5 - 0.35 : 9);
      off.push(b ? b - 1.8 : 9);
    }
    const q = (l: number[], k: number) => [...l].sort((x, y) => x - y)[Math.floor(k * l.length)];
    console.log(`intended lean: turns ${q(on, 0.5).toFixed(2)} s after the body has arrived (95 %: ${q(on, 0.95).toFixed(2)}), ends ${q(off, 0.5).toFixed(2)} s after the way back began (95 %: ${q(off, 0.95).toFixed(2)})`);
    expect(q(on, 0.95)).toBeLessThan(0.3);
    expect(q(off, 0.95)).toBeLessThan(0.6);
  });

  it('follows a new way of standing at rest', () => {
    const p = new Player(9, { ...CLEAN, jitter: 0.008 }).settle();
    p.tracker.rest = true;
    p.run(70, (t) => ({ lean: 4 * RAD * ramp(t, 0.5, 3) }));
    expect(Math.abs(p.tracker.pose.lean)).toBeLessThan(4 * RAD);
    expect(p.tracker.pose.turn).toBe(0);
  });

  it('stops turning when somebody simply stands at a slant', () => {
    const p = new Player(15, { ...CLEAN, jitter: 0.008 }).settle();
    p.tracker.rest = true;
    const on = turned(p, 12, (t) => ({ lean: 8 * RAD * ramp(t, 0.5, 1) }));
    expect(on).toBeGreaterThan(4);
    expect(on).toBeLessThan(7);
    expect(p.tracker.pose.turn).toBe(0);
  });

  it('keeps a long carved turn', () => {
    const p = new Player(10, { ...CLEAN, jitter: 0.008 }).settle();
    p.tracker.rest = false;
    const mean = (time: number) => {
      let sum = 0, n = 0;
      p.run(time, () => ({ lean: 7 * RAD }), () => ((sum += p.tracker.pose.lean), n++));
      return sum / n;
    };
    mean(1);
    const first = mean(5);
    mean(20);
    expect(mean(5)).toBeGreaterThan(first * 0.93);
  });

  it('puts a middle right that was taken with bent knees', () => {
    const p = new Player(12, { ...CLEAN, jitter: 0.008 });
    // Pressed by hand while bent: the button does not judge.
    p.tracker.findPlace(true);
    p.run(0.5, () => ({ crouch: 0.3 }));
    const n = { ...p.tracker.body };
    p.tracker.adopt(n);
    p.run(3, (t) => ({ crouch: 0.3 * (1 - ramp(t, 0.3, 0.6)) }));
    p.run(2, (t) => ({ crouch: 0.3 * ramp(t, 0.2, 0.5) }));
    expect(p.tracker.pose.flexion).toBeGreaterThan(0.6);
  });
});
