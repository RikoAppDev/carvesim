import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Stand } from '../src/motion/figure';
import { Hands } from '../src/motion/gestures';
import { emptyMeasure } from '../src/motion/solve';
import { anyRough, arm, dice, mixArm, Player, RAD, RAISED, ramp, REST, SPREAD } from './player';

beforeEach(() => {
  vi.stubGlobal('document', { createElement: () => ({}) });
});
afterEach(() => vi.unstubAllGlobals());

const CASES = 100;
/** Share of noisy cases in which `hit` is true within `limit` seconds after the move has arrived. */
function tried(seed: number, move: (t: number, side: number) => Partial<Stand>, hit: (p: Player, side: number) => boolean, arrive: number, limit: number) {
  const r = dice(seed);
  const late: number[] = [];
  for (let i = 0; i < CASES; i++) {
    const p = new Player(seed * 1000 + i, anyRough(r)).settle();
    const side = i % 2 ? 1 : -1;
    let at = 0;
    p.run(arrive + limit + 1.2, (t) => ({ lean: 1.2 * RAD * Math.sin(t * 2 + i), ...move(t, side) }), (t) => {
      if (!at && hit(p, side)) at = t;
    });
    late.push(at ? at - arrive : 9);
  }
  const s = [...late].sort((a, b) => a - b);
  return { share: late.filter((t) => t <= limit).length / CASES, mid: s[CASES >> 1], most: s[Math.floor(CASES * 0.95)] };
}
const say = (name: string, r: ReturnType<typeof tried>) => console.log(`${name}: ${(r.share * 100).toFixed(0)} % in time, median ${r.mid.toFixed(2)} s, 95 % ${r.most.toFixed(2)} s after the body has arrived`);

/**
 * Linked turns as somebody does them in front of a screen: leaning from side to side with bent knees, the shoulders turned
 * against the turn, hands moving, now and then a tuck, a jump or a wider stance.
 */
export const skiing = (i: number) => (t: number): Partial<Stand> => {
  const w = Math.sin(t * (1.5 + 0.2 * Math.sin(i)) + i);
  const deep = 0.5 + 0.5 * Math.sin(t * 0.31 + i);
  const beat = (t + i * 3) % 23;
  const tuck = beat > 18 ? ramp(beat, 18, 0.5) - ramp(beat, 22, 0.5) : 0;
  // A dip, then a take-off with 1.5 m/s that lifts the feet by 12 cm.
  const dip = ramp(beat, 9.6, 0.3) - ramp(beat, 10, 0.16);
  const air = beat - 10.12;
  const jump = air > 0 && air < 0.31 ? 1.5 * air - 4.9 * air * air : 0;
  const hands = 0.25 * Math.sin(t * 2.3 + i);
  const side = arm(0.35 + 0.25 * Math.max(0, w), 0.45 + hands, 1.1), other = arm(0.35 + 0.25 * Math.max(0, -w), 0.45 - hands, 1.1);
  return {
    lean: 7 * RAD * w,
    side: -4 * RAD * w * deep,
    twist: -25 * RAD * w,
    yaw: 8 * RAD * w,
    crouch: 0.06 + 0.08 * deep + 0.22 * tuck + 0.16 * dip,
    pitch: 0.12 + 0.12 * deep + 0.8 * tuck,
    lift: jump,
    feet: 0.3 + 0.08 * Math.sin(t * 0.4 + i),
    x: 0.08 * Math.sin(t * 0.5 + i),
    left: tuck > 0.3 ? arm(0.1, 1.1, 1.2) : side,
    right: tuck > 0.3 ? arm(0.1, 1.1, 1.2) : other,
  };
};

describe('braking with the body', () => {
  it('reads a full plough', () => {
    const r = tried(1, (t) => ({ feet: 0.3 + 0.52 * ramp(t, 0.5, 0.35), crouch: 0.05 * ramp(t, 0.5, 0.35) }), (p) => p.tracker.pose.wedge > 0.6, 0.85, 0.4);
    say('plough', r);
    expect(r.share).toBeGreaterThanOrEqual(0.95);
  });

  it('gives the plough in steps', () => {
    const depth = (feet: number) => {
      const p = new Player(5, { jitter: 0.006, rate: 25, delay: 0.1, lost: 0.02, swap: 0.02 }).settle();
      p.run(1, () => ({ feet }));
      let sum = 0, n = 0;
      p.run(3, () => ({ feet }), () => ((sum += p.tracker.pose.wedge), n++));
      return sum / n;
    };
    const steps = [0.3, 0.4, 0.5, 0.58, 0.66, 0.74, 0.82].map((f) => [f, depth(f)]);
    console.log('plough by distance of the feet: ' + steps.map(([f, d]) => `${f} m ${(d * 100).toFixed(0)} %`).join(', '));
    expect(steps[1][1]).toBeLessThan(0.05);
    expect(steps[3][1]).toBeGreaterThan(0.3);
    expect(steps[6][1]).toBeGreaterThan(0.9);
    for (let i = 3; i < steps.length; i++) expect(steps[i][1]).toBeGreaterThan(steps[i - 1][1]);
  });

  it('reads a body turned sideways as a stop to that side', () => {
    const r = tried(2, (t, s) => ({ yaw: s * 1.1 * ramp(t, 0.5, 0.35), crouch: 0.12 * ramp(t, 0.5, 0.35) }), (p, s) => p.tracker.pose.stop * s > 0.5, 0.85, 0.4);
    say('hockey stop', r);
    expect(r.share).toBeGreaterThanOrEqual(0.95);
  });

  it('reads spread arms as a stop', () => {
    const r = tried(3, (t) => ({ left: mixArm(REST, SPREAD, ramp(t, 0.5, 0.35)), right: mixArm(REST, SPREAD, ramp(t, 0.5, 0.35)) }), (p) => p.tracker.pose.brake > 0.5, 0.85, 0.4);
    say('arms spread', r);
    expect(r.share).toBeGreaterThanOrEqual(0.95);
  });

  it('does not brake or pause in ten minutes of linked turns, tucks and jumps', () => {
    const r = dice(31);
    const n = { plough: 0, stop: 0, spread: 0, hand: 0, push: 0 };
    let hops = 0;
    for (let i = 0; i < 10; i++) {
      const p = new Player(700 + i, anyRough(r)).settle();
      p.tracker.handsOn = true;
      const was = { plough: 0, stop: 0, spread: 0, push: 0 };
      const z = [2.4, 2.7, 3][i % 3], ski = skiing(i);
      p.run(60, (t) => ({ z, ...ski(t) }), () => {
        const q = p.tracker.pose;
        const now = { plough: q.wedge > 0 ? 1 : 0, stop: q.stop ? 1 : 0, spread: q.brake ? 1 : 0, push: q.push ? 1 : 0 };
        for (const k of ['plough', 'stop', 'spread', 'push'] as const) if (now[k] && !was[k]) n[k]++;
        Object.assign(was, now);
        if (q.hop) hops++;
      });
      n.hand += p.hands.length;
    }
    console.log(`10 min of linked turns: false plough ${n.plough}, stop ${n.stop}, spread ${n.spread}, raised hand ${n.hand}, push ${n.push}; ${hops} jumps seen of about 26`);
    expect(n.plough + n.stop + n.spread).toBeLessThanOrEqual(1);
    expect(n.hand).toBe(0);
  });
});

describe('hands', () => {
  it('presses after a second of a raised hand', () => {
    const r = tried(4, (t, s) => {
      const k = ramp(t, 0.5, 0.4);
      return s > 0 ? { right: mixArm(REST, RAISED, k) } : { left: mixArm(REST, RAISED, k) };
    }, (p, s) => {
      p.tracker.handsOn = true;
      return p.hands.some((h) => h.side === (s > 0 ? 'right' : 'left'));
    }, 0.9, 1.4);
    say('raised hand', r);
    expect(r.share).toBeGreaterThanOrEqual(0.95);
  });

  it('knows a hand that has left the picture at its top', () => {
    const m = emptyMeasure();
    Object.assign(m, { fullBody: true, confidence: 1, noseY: 0.12, trunk: 0.28 });
    const press = (up: number, elbow: number, other: number) => {
      const h = new Hands();
      Object.assign(m.right, { up, elbow, seen: 0.94 });
      Object.assign(m.left, { up: other, elbow: -0.4, seen: 0.94 });
      for (let t = 0; t < 2; t += 0.04) if (h.update(m, true, 0.04)) return +t.toFixed(1);
      return 0;
    };
    // Values of the real tracker for a figure at 2.4 m whose stretched arm ends above the picture.
    expect(press(0.2, -0.14, -0.67)).toBeCloseTo(1.3, 0);
    expect(press(0.12, -0.22, -0.7)).toBeGreaterThan(0);
    // Hands in front of the body while skiing, both hands lifted, an arm stretched forward.
    expect(press(-0.35, -0.4, -0.4)).toBe(0);
    expect(press(0.1, -0.3, 0.1)).toBe(0);
    expect(press(0, -0.1, -0.6)).toBe(0);
    m.noseY = 0.3;
    expect(press(0.2, -0.14, -0.67)).toBe(0);
  });

  it('does nothing while both hands are up, and needs the hand to come down between two presses', () => {
    const p = new Player(6).settle();
    p.tracker.handsOn = true;
    p.run(3, () => ({ left: RAISED, right: RAISED }));
    expect(p.hands).toHaveLength(0);
    p.run(1, () => ({}));
    p.run(5, () => ({ right: RAISED }));
    expect(p.hands).toHaveLength(1);
    p.run(0.6, () => ({}));
    p.run(2, () => ({ right: RAISED }));
    expect(p.hands).toHaveLength(2);
  });

  it('gives one push for every swing of the poles', () => {
    const r = dice(41);
    let seen = 0;
    const swings = 5;
    for (let i = 0; i < 20; i++) {
      const p = new Player(900 + i, anyRough(r)).settle();
      let was = false;
      p.run(swings * 1.3 + 0.5, (t) => {
        const u = Math.min(t, swings * 1.3 - 0.01) % 1.3;
        const k = ramp(u, 0, 0.45) - ramp(u, 0.6, 0.35);
        const up = arm(0.2, 1.25, 1.2), down = arm(0.15, -0.35, 0.15);
        const a = mixArm(down, up, k);
        return { left: a, right: a, pitch: 0.35 * (1 - k), crouch: 0.05 * (1 - k) };
      }, () => {
        const on = p.tracker.pose.push;
        if (on && !was) seen++;
        was = on;
      });
    }
    console.log(`pole pushes: ${seen} of ${20 * swings}`);
    expect(seen).toBeGreaterThanOrEqual(20 * swings * 0.95);
    expect(seen).toBeLessThanOrEqual(20 * swings * 1.05);
  });
});
