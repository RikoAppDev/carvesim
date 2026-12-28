import { beforeAll, describe, expect, it, vi } from 'vitest';
import { BodyTracker } from '../src/motion';
import { play, replay, Writer } from '../src/motion/recording';
import { LANDMARKS, LM_STRIDE } from '../src/motion/solve';
import { Player, ramp } from './player';

beforeAll(() => {
  vi.stubGlobal('document', { createElement: () => ({}) });
});

describe('recording', () => {
  it('keeps the points to a quarter of a millimetre and the gaps without a person', () => {
    const w = new Writer(1000);
    const made: (Float32Array | null)[] = [];
    for (let n = 0; n < 1900; n++) {
      const d = n % 7 === 3 ? null : Float32Array.from({ length: LANDMARKS * LM_STRIDE }, (_, i) => Math.sin(i * 1.3 + n) * 1.8);
      made.push(d);
      w.add(d, 1000 + n * 33.3, 80);
    }
    const r = JSON.parse(JSON.stringify(w.finish('', ''))) as ReturnType<Writer['finish']>;
    let worst = 0, count = 0;
    play(r, (data, t, delay, n) => {
      expect(data === null).toBe(made[n] === null);
      expect(t).toBeCloseTo(n * 33.3, 1);
      expect(delay).toBe(80);
      if (data) for (let i = 0; i < data.length; i++) worst = Math.max(worst, Math.abs(data[i] - made[n]![i]));
      count++;
    });
    expect(count).toBe(1900);
    expect(worst).toBeLessThan(0.0001);
  });

  it('notes only changes', () => {
    const w = new Writer(0);
    for (const v of [0, 0, 1, 1, 0]) w.note(10, 'rest', v);
    expect(w.finish('', '').events.map((e) => e[2])).toEqual([0, 1, 0]);
  });

  it('leads to the same signs when it is played again', () => {
    const p = new Player(4, { jitter: 0.007, rate: 25, delay: 0.09, lost: 0.02, swap: 0.01 });
    const w = new Writer(0);
    const b = p.tracker;
    const signs = () => `${Math.sign(b.pose.turn)}${Math.sign(b.pose.stop)}${b.pose.brake}${b.pose.wedge > 0 ? 'w' : ''}${b.pose.push ? 'p' : ''}`;
    const live: string[] = [], again: string[] = [];
    // The switches are noted before the result is worked out, as in the game.
    const take = b.take.bind(b);
    b.take = (data, aspect, dt, now) => {
      const t = now - 90;
      w.note(t, 'aspect', aspect);
      w.note(t, 'whole', 1);
      w.note(t, 'seek', b.seeking ? 1 : 0);
      w.note(t, 'rest', 0);
      w.add(data, t, 90);
      take(data, aspect, dt, now);
      live.push(signs());
    };
    p.settle();
    expect(b.calibrated).toBe(true);
    p.run(3, (t) => ({ lean: 0.16 * ramp(t, 0.5, 0.3) }));
    p.run(3, (t) => ({ yaw: 1.1 * (ramp(t, 0.5, 0.3) - ramp(t, 2, 0.3)) }));
    p.run(3, (t) => ({ feet: 0.3 + 0.5 * ramp(t, 0.5, 0.3) }));

    const r = JSON.parse(JSON.stringify(w.finish('', ''))) as ReturnType<Writer['finish']>;
    const c = new BodyTracker();
    c.latencyMs = 90;
    const q = c.pose;
    replay(r, c, () => again.push(`${Math.sign(q.turn)}${Math.sign(q.stop)}${q.brake}${q.wedge > 0 ? 'w' : ''}${q.push ? 'p' : ''}`));
    expect(again.length).toBe(live.length);
    const same = again.filter((s, i) => s === live[i]).length / live.length;
    expect(same).toBeGreaterThan(0.99);
    expect(new Set(again).size).toBeGreaterThan(3);
  });
});
