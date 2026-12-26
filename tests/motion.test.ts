import { describe, expect, it } from 'vitest';
import { emptyMeasure, LANDMARKS, LM_STRIDE, measure, neutralFrom, OneEuro, PoseSolver } from '../src/motion/solve';

/**
 * Synthetic person facing the camera, 1.8 m tall, filling 80 % of a 4:3 picture.
 * lean > 0 tips the body to the person's own right, which is the left side of the picture.
 */
function person(o: { lean?: number; crouch?: number; stance?: number; lift?: number; armsUp?: boolean } = {}): Float32Array {
  const lm = new Float32Array(LANDMARKS * LM_STRIDE);
  const aspect = 4 / 3;
  const px = 0.8 / 1.8;
  const lean = o.lean ?? 0;
  const leg = 0.88 * (1 - (o.crouch ?? 0));
  const set = (i: number, right: number, up: number, back: number, rooted = false) => {
    const r = rooted ? right : right * Math.cos(lean) + up * Math.sin(lean);
    const u = rooted ? up : up * Math.cos(lean) - right * Math.sin(lean);
    const y = 0.92 - (u + (o.lift ?? 0)) * px;
    lm.set([(0.5 * aspect - r * px) / aspect, y, 0.95, -r, -(u - leg), back], i * LM_STRIDE);
  };
  const st = (o.stance ?? 0.24) / 2;
  set(0, 0, leg + 0.72, -0.1);
  set(11, -0.19, leg + 0.52, 0);
  set(12, 0.19, leg + 0.52, 0);
  const handUp = o.armsUp ? 0.55 : -0.5;
  set(13, -0.24, leg + 0.52 + handUp * 0.5, 0);
  set(14, 0.24, leg + 0.52 + handUp * 0.5, 0);
  set(15, -0.24, leg + 0.52 + handUp, 0);
  set(16, 0.24, leg + 0.52 + handUp, 0);
  set(23, -0.12, leg, 0);
  set(24, 0.12, leg, 0);
  set(25, -0.12, leg / 2, -0.1);
  set(26, 0.12, leg / 2, -0.1);
  for (const [i, s] of [[27, -st], [28, st], [31, -st], [32, st]] as const) set(i, s, 0.05, 0, true);
  return lm;
}

function settled(frames: Float32Array[], repeat = 40) {
  const solver = new PoseSolver();
  const m = emptyMeasure();
  const neutral = Array.from({ length: 20 }, () => ({ ...measure(person(), 4 / 3, m) }));
  solver.neutral = neutralFrom(neutral);
  let hops = 0;
  for (const f of frames)
    for (let i = 0; i < repeat; i++) if (solver.update(measure(f, 4 / 3, m), 1 / 30, 0).hop) hops++;
  return { pose: solver.pose, hops };
}

describe('webcam pose', () => {
  it('is neutral when the person stands as calibrated', () => {
    const { pose } = settled([person()]);
    for (const k of ['lean', 'angulation', 'flexion', 'torsoPitch', 'twist', 'wedge'] as const) expect(Math.abs(pose[k])).toBeLessThan(0.02);
    expect(pose.confidence).toBeGreaterThan(0.9);
  });

  it('leans to the side the person leans, amplified', () => {
    expect(settled([person({ lean: 0.17 })]).pose.lean).toBeGreaterThan(0.4);
    expect(settled([person({ lean: -0.17 })]).pose.lean).toBeLessThan(-0.4);
  });

  it('reads crouching and a wide stance', () => {
    expect(settled([person({ crouch: 0.38 })]).pose.flexion).toBeGreaterThan(0.85);
    expect(settled([person({ crouch: 0.1 })]).pose.flexion).toBeLessThan(0.3);
    const wide = settled([person({ stance: 0.95 })]).pose;
    expect(wide.wedge).toBeGreaterThan(0.9);
    expect(wide.flexion).toBeLessThan(0.15);
  });

  it('gives arm directions in the torso frame', () => {
    const up = settled([person({ armsUp: true })]).pose.arms;
    expect(up.upperL.y).toBeGreaterThan(0.9);
    const down = settled([person()]).pose.arms;
    expect(down.upperR.y).toBeLessThan(-0.9);
    expect(down.upperR.x).toBeGreaterThan(0);
    expect(down.upperL.x).toBeLessThan(0);
  });

  it('detects one hop, and none in a slow stand-up', () => {
    const rise = (t: number) => Array.from({ length: t }, (_, i) => person({ crouch: 0.3 * (1 - (i + 1) / t) }));
    expect(settled([person({ crouch: 0.3 })]).hops).toBe(0);
    const s = (n: number) => {
      const solver = new PoseSolver();
      const m = emptyMeasure();
      solver.neutral = neutralFrom([{ ...measure(person(), 4 / 3, m) }]);
      let hops = 0;
      const seq = [...Array.from({ length: 15 }, () => person({ crouch: 0.3 })), ...rise(n), ...Array.from({ length: 20 }, () => person())];
      for (const f of seq) if (solver.update(measure(f, 4 / 3, m), 1 / 30, 0).hop) hops++;
      return hops;
    };
    expect(s(5)).toBe(1);
    expect(s(30)).toBe(0);
  });
});

describe('one-euro filter', () => {
  it('kills jitter at rest and follows a fast move within 100 ms', () => {
    const f = new OneEuro(1.6, 5);
    let max = 0;
    for (let i = 0; i < 90; i++) {
      const v = f.next(i % 2 ? 0.01 : -0.01, 1 / 30);
      if (i > 30) max = Math.max(max, Math.abs(v));
    }
    expect(max).toBeLessThan(0.004);
    let v = 0;
    for (let i = 0; i < 3; i++) v = f.next(0.5, 1 / 30);
    expect(v).toBeGreaterThan(0.35);
  });
});
