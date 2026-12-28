import { describe, expect, it } from 'vitest';
import { firstLevel, Pace } from '../src/render/power';

interface Load {
  /** The browser tells nothing about the graphics card. */
  mute?: boolean;
  /** Time of the graphics card at full resolution and that of the processor with all skiers, ms, at a moment. */
  gpu: (t: number) => number;
  work?: (t: number) => number;
  /** Rate of the display at a moment. */
  hz?: (t: number) => number;
}

/** A display with fixed refresh times, a processor and a graphics card that work one after the other. */
function play(pace: Pace, seconds: number, { gpu, work = () => 4, hz = () => 60, mute = false }: Load, from = 0) {
  const changes: { t: number; step: number; thin: number }[] = [];
  let t = from;
  let free = from;
  let shown = 0;
  let lateShare = 0;
  pace.start(t);
  while (t < from + seconds * 1000) {
    const tick = 1000 / hz(t);
    // The browser asks for the next picture when the queue of the graphics card has room again.
    let now = t + tick;
    while (now < free - tick) now += tick;
    t = now;
    if (!pace.begin(t)) continue;
    shown++;
    const w = work(t) * (0.4 + 0.6 * pace.crowd);
    const g = gpu(t) * (0.15 + 0.85 * pace.scale ** 2);
    const start = Math.max(t + w, free);
    free = start + g;
    if (w > tick) t += Math.floor(w / tick) * tick;
    if (free - t > 1.5 * pace.due) lateShare++;
    if (pace.end(w, mute ? NaN : free - t - w)) changes.push({ t: (t - from) / 1000, step: pace.step, thin: pace.thin });
  }
  return { changes, end: t, late: lateShare / shown };
}

const monotone = (c: { step: number }[]) => c.every((x, i) => i === 0 || x.step >= c[i - 1].step);

describe('pace with the display', () => {
  it('changes nothing while everything is in time', () => {
    const p = new Pace(true);
    expect(play(p, 300, { gpu: () => 9 }).changes).toEqual([]);
    expect(p.scale).toBe(1);
  });

  it('does not mind one hiccup', () => {
    const p = new Pace(true);
    expect(play(p, 120, { gpu: (t) => (t > 60000 && t < 60200 ? 90 : 9), work: (t) => (t > 80000 && t < 80030 ? 160 : 4) }).changes).toEqual([]);
  });

  it('ignores the slow first moments of a run', () => {
    const p = new Pace(true);
    expect(play(p, 60, { gpu: (t) => (t < 1300 ? 60 : 9), work: (t) => (t < 1000 ? 50 : 4) }).changes).toEqual([]);
  });

  it('finds the resolution that holds within seconds after a start and stays there', () => {
    const p = new Pace(true);
    const { changes } = play(p, 240, { gpu: () => 26 });
    expect(changes.length).toBeGreaterThan(0);
    expect(changes[changes.length - 1].t).toBeLessThan(20);
    expect(monotone(changes)).toBe(true);
    expect(26 * (0.15 + 0.85 * p.scale ** 2)).toBeLessThan(16.7 * 1.02);
  });

  it('goes down step by step while the device gets hot and never comes back', () => {
    const p = new Pace(true);
    const { changes } = play(p, 600, { gpu: (t) => 13 + (t / 600000) * 13 });
    expect(changes.length).toBeGreaterThan(1);
    expect(monotone(changes)).toBe(true);
    for (let i = 1; i < changes.length; i++) {
      expect(changes[i].t - changes[i - 1].t).toBeGreaterThanOrEqual(20);
      expect(changes[i].step - changes[i - 1].step).toBe(1);
    }
    expect(p.thin).toBe(0);
  });

  it('takes a display with 30 pictures a second for what it is', () => {
    const p = new Pace(true);
    expect(play(p, 60, { gpu: () => 9, hz: () => 30 }).changes).toEqual([]);
    expect(p.cadence).toBeCloseTo(33.33, 1);
    expect(p.scale).toBe(1);
  });

  it('follows a display that saves power for a while', () => {
    const p = new Pace(true);
    const { changes } = play(p, 180, { gpu: () => 10, hz: (t) => (t > 60000 && t < 120000 ? 30 : 60) });
    expect(changes).toEqual([]);
    expect(p.cadence).toBeCloseTo(16.67, 1);
  });

  it('finds out about the slow display also where the graphics card cannot be asked', () => {
    const p = new Pace(true);
    play(p, 300, { gpu: () => 10, hz: () => 30, mute: true });
    expect(p.cadence).toBeCloseTo(33.33, 1);
    expect(p.scale).toBe(1);
  });

  it('does not take a slow graphics card for a slow display', () => {
    const p = new Pace(true);
    // The card is late for every second refresh, so that pictures come exactly half as often.
    let t = 0;
    p.start(t);
    for (let i = 0; i < 4000; i++) {
      const g = 21 * (0.15 + 0.85 * p.scale ** 2);
      t += Math.ceil((g + 1) / 16.667) * 16.667;
      if (p.begin(t)) p.end(3);
    }
    expect(p.cadence).toBeCloseTo(16.67, 1);
    expect(p.rate).toBeCloseTo(60, 0);
    expect(p.scale).toBeGreaterThan(0.6);
  });

  it('draws 60 pictures a second on a phone with 120 Hz and all of them on a computer', () => {
    const phone = new Pace(true);
    const computer = new Pace(false);
    play(phone, 20, { gpu: () => 6, work: () => 2, hz: () => 120 });
    play(computer, 20, { gpu: () => 6, work: () => 2, hz: () => 120 });
    expect(phone.rate).toBeCloseTo(60, 0);
    expect(computer.rate).toBeCloseTo(120, 0);
    expect(phone.step + computer.step).toBe(0);
  });

  it('halves the rate of a 90 Hz display when that is too much, before the picture suffers', () => {
    const p = new Pace(true);
    const { changes, end } = play(p, 30, { gpu: () => 17, hz: () => 90 });
    expect(p.every).toBe(2);
    expect(p.step).toBeLessThanOrEqual(3);
    expect(changes.length).toBeLessThanOrEqual(3);
    // With twice the time for each picture the full resolution comes back.
    play(p, 300, { gpu: () => 17, hz: () => 90 }, end);
    expect(p.every).toBe(2);
    expect(p.step).toBe(0);
  });

  it('keeps the resolution and sends skiers home when the processor is the slow part', () => {
    const p = new Pace(true);
    const { changes } = play(p, 120, { gpu: () => 6, work: () => 24 });
    expect(changes.length).toBeGreaterThan(0);
    expect(p.step).toBe(0);
    expect(p.crowd).toBeLessThan(0.75);
  });

  it('never goes to and fro at a load that just does not hold', () => {
    const p = new Pace(true);
    const { changes } = play(p, 1800, { gpu: (t) => 16.5 + 2.5 * Math.sin(t / 90000) });
    let turns = 0;
    for (let i = 2; i < changes.length; i++) if (Math.sign(changes[i].step - changes[i - 1].step) !== Math.sign(changes[i - 1].step - changes[i - 2].step)) turns++;
    expect(turns).toBeLessThanOrEqual(1);
    expect(changes.length).toBeLessThan(8);
  });

  it('gives the resolution back, once and slowly, when the load is gone for good', () => {
    const p = new Pace(true);
    play(p, 600, { gpu: (t) => (t < 60000 ? 24 : 5) });
    expect(p.scale).toBeGreaterThan(0.85);
  });

  it('helps a device that manages only three pictures a second', () => {
    const p = new Pace(true);
    const { changes } = play(p, 60, { gpu: () => 330 });
    expect(changes.length).toBeGreaterThan(1);
    expect(p.step).toBe(10);
    expect(p.rate).toBeGreaterThan(0);
  });

  it('comes to a verdict although every second has its hiccup', () => {
    const p = new Pace(true);
    let t = 0;
    p.start(t);
    for (let i = 0; i < 900; i++) {
      t += i % 24 === 23 ? 300 : 33.33;
      if (p.begin(t)) p.end(3, 30);
    }
    expect(p.step).toBeGreaterThan(0);
  });

  it('leaves the picture alone when only the processor is slow and nobody is left to send home', () => {
    const p = new Pace(true);
    play(p, 240, { gpu: () => 3, work: () => 60 });
    expect(p.crowd).toBe(0.25);
    expect(p.step).toBe(0);
  });

  it('forgets a pause', () => {
    const p = new Pace(true);
    const a = play(p, 60, { gpu: () => 9 });
    expect(play(p, 60, { gpu: () => 9 }, a.end + 50000).changes).toEqual([]);
  });
});

describe('level at the first visit', () => {
  const memory = (first: Record<string, string>) => {
    const m = new Map(Object.entries(first));
    return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
  };

  it('is the one for phones on a phone, also when an older visit has stored another one', () => {
    expect(firstLevel(true, 'high', memory({}))).toBe('mobile');
    const m = memory({ 'skier.settings.v1': '{"quality":"high","volume":0.4}' });
    firstLevel(true, 'high', m);
    expect(JSON.parse(m.getItem('skier.settings.v1')!)).toEqual({ quality: 'mobile', volume: 0.4 });
  });

  it('leaves the choice to the player afterwards, and computers alone', () => {
    const m = memory({ 'skier.level.v1': '1', 'skier.settings.v1': '{"quality":"low"}' });
    firstLevel(true, 'high', m);
    expect(m.getItem('skier.settings.v1')).toBe('{"quality":"low"}');
    expect(firstLevel(false, 'high', m)).toBe('high');
    expect(firstLevel(true, 'high', null)).toBe('mobile');
  });
});
