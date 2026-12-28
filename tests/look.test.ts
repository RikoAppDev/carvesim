import { describe, expect, it } from 'vitest';
import { FASTEST, LINGER, Look, type Rule } from '../src/game/look';

const DEG = Math.PI / 180;
const W = 390;
const STAY: Rule = { stay: true, lead: 0 };
const SKI: Rule = { stay: false, lead: 0 };

/** Pictures without a hand on the view; `each` sees the time and the turn of the view. */
const run = (l: Look, seconds: number, rule: Rule, held = false, fps = 60, each?: (t: number, yaw: number) => void) => {
  for (let k = 1; k <= Math.round(seconds * fps); k++) {
    l.update(1 / fps, held, rule);
    each?.(k / fps, l.yaw);
  }
};

/** A finger that moves evenly and rests at the end, or is lifted on the move. */
const swipe = (l: Look, px: number, seconds: number, rule: Rule, rest = true, fps = 60) => {
  const n = Math.round(seconds * fps);
  for (let k = 0; k < n; k++) {
    l.finger(px / n, 0, W);
    l.update(1 / fps, true, rule);
  }
  if (rest) run(l, 0.4, rule, true, fps);
};

describe('turning the view', () => {
  it('turns half round for a swipe over the width of a phone', () => {
    const l = new Look();
    swipe(l, W, 0.6, STAY);
    expect(l.yaw / DEG).toBeCloseTo(180, 3);
  });

  it('keeps within its range up and down', () => {
    const l = new Look();
    l.low = -0.4;
    l.high = 0.3;
    l.finger(0, -W, W);
    l.update(1 / 60, true, STAY);
    expect(l.pitch).toBeCloseTo(0.3, 6);
    l.finger(0, 2 * W, W);
    l.update(1 / 60, true, STAY);
    expect(l.pitch).toBeCloseTo(-0.4, 6);
  });

  it('glides out for a moment, equally far at any number of pictures', () => {
    const far = [30, 60, 120].map((fps) => {
      const l = new Look();
      swipe(l, 100, 0.4, STAY, false, fps);
      const at = l.yaw;
      run(l, 1, STAY, false, fps);
      return (l.yaw - at) / DEG;
    });
    for (const f of far) {
      expect(f).toBeGreaterThan(8);
      expect(f).toBeLessThan(25);
      expect(f).toBeCloseTo(far[1], 0);
    }
  });

  it('does not glide after a finger that has rested', () => {
    const l = new Look();
    swipe(l, 100, 0.3, STAY);
    const at = l.yaw;
    run(l, 1, STAY);
    expect(Math.abs(l.yaw - at) / DEG).toBeLessThan(0.2);
  });
});

describe('the way back', () => {
  it('waits on a lift until something calls, then takes about a second', () => {
    const l = new Look();
    swipe(l, 0.4 * W, 0.4, STAY);
    const left = l.yaw;
    run(l, 60, STAY);
    expect(l.yaw).toBeCloseTo(left, 1);
    l.call();
    run(l, 0.3, STAY);
    expect(l.yaw).toBeGreaterThan(0.4 * left);
    run(l, 0.9, STAY);
    expect(Math.abs(l.yaw)).toBeLessThan(0.08 * left);
  });

  it('starts in a second when a standing skier sets off', () => {
    const l = new Look();
    swipe(l, 0.4 * W, 0.4, STAY);
    run(l, 20, { stay: true, lead: null });
    const left = l.yaw;
    expect(left / DEG).toBeGreaterThan(70);
    run(l, 1.2, SKI);
    expect(Math.abs(l.yaw)).toBeLessThan(0.08 * left);
  });

  it(`waits ${LINGER} s while skiing`, () => {
    const l = new Look();
    swipe(l, 0.3 * W, 0.4, SKI);
    const left = l.yaw;
    run(l, 2, SKI, true);
    expect(l.yaw).toBeCloseTo(left, 2);
    run(l, LINGER - 0.03, SKI);
    expect(l.yaw).toBeCloseTo(left, 1);
    run(l, 0.9, SKI);
    expect(Math.abs(l.yaw)).toBeLessThan(0.05 * left);
  });

  it('takes the short way round and never hurries', () => {
    const l = new Look();
    swipe(l, 1.8 * W, 1, STAY);
    expect(l.yaw / DEG).toBeCloseTo(324, 1);
    l.call();
    let last = -36 * DEG;
    let top = 0;
    run(l, 2, STAY, false, 60, (_t, yaw) => {
      const step = Math.atan2(Math.sin(yaw - last), Math.cos(yaw - last));
      top = Math.max(top, Math.abs(step) * 60);
      last = yaw;
    });
    expect(Math.abs(l.yaw)).toBeLessThan(0.01);
    expect(top).toBeLessThan(FASTEST + 1e-6);
  });

  it('goes on under a finger that rests, and stops when it moves again', () => {
    const l = new Look();
    swipe(l, 0.4 * W, 0.4, STAY);
    l.call();
    run(l, 0.4, STAY, true);
    expect(l.mine).toBe(false);
    const at = l.yaw;
    l.finger(3, 0, W);
    l.update(1 / 60, true, STAY);
    expect(l.mine).toBe(true);
    expect(l.yaw - at).toBeCloseTo((3 / W) * Math.PI, 6);
  });

  it('is held by a finger that comes down, without a jump, and goes on after a mere tap', () => {
    const l = new Look();
    swipe(l, 0.4 * W, 0.4, STAY);
    l.call();
    run(l, 0.3, STAY);
    const at = l.yaw;
    run(l, 0.5, STAY, true);
    expect(l.yaw).toBeCloseTo(at, 6);
    run(l, 1.5, STAY);
    expect(Math.abs(l.yaw)).toBeLessThan(0.02);
    expect(l.mine).toBe(false);
  });

  it('leads the view of whoever does not turn it, and leaves alone the one of whoever does', () => {
    const led = new Look();
    run(led, 2.5, { stay: true, lead: -0.87 });
    expect(led.yaw).toBeCloseTo(-0.87, 2);
    const own = new Look();
    swipe(own, 60, 0.3, STAY);
    const at = own.yaw;
    run(own, 2.5, { stay: true, lead: -0.87 });
    expect(own.yaw).toBeCloseTo(at, 1);
  });

  it('leaves a stick of a gamepad where it was let go', () => {
    const l = new Look();
    for (let k = 0; k < 60; k++) {
      l.stick(1, 0, 1 / 60);
      l.update(1 / 60, true, STAY);
    }
    expect(l.yaw / DEG).toBeCloseTo(150, 1);
    run(l, 5, STAY);
    expect(l.yaw / DEG).toBeLessThan(180);
    expect(l.mine).toBe(true);
  });
});
