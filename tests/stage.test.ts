import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Stage, type Playing, type Question, type StageHost } from '../src/game/stage';
import type { Stand } from '../src/motion/figure';
import { sign } from '../src/ui/signs';
import { arm, mixArm, Player, RAD, ramp, REST, SPREAD } from './player';

const REAL = { jitter: 0.007, rate: 25, delay: 0.09, lost: 0.02, swap: 0.01 };
const UP = arm(2.7, 0.2, 0.15);

let now = 0;
beforeEach(() => {
  vi.stubGlobal('document', { createElement: () => ({}) });
  vi.spyOn(performance, 'now').mockImplementation(() => now);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** A player, the tracker that sees them, and a game that only takes notes. */
function setup(o: { practised?: boolean; whole?: boolean; counts?: boolean; lens?: ConstructorParameters<typeof Player>[3] } = {}) {
  const p = new Player(3, REAL, undefined, o.lens);
  const done: string[] = [], sounds: string[] = [];
  const memory = { practised: o.practised ?? true, whole: o.whole ?? true };
  const doing: Playing = { speed: 0, wild: false, prompt: false, waits: false };
  let loaded = 1;
  const host: StageHost = {
    freeze: () => done.push('freeze'), run: () => done.push('run'), loaded: () => loaded, counts: () => !!o.counts,
    pause: () => (done.push('pause'), stage.ask('pause', 'Pause')), act: () => done.push('act'),
    answer: (q: Question, side) => done.push(`${q} ${side}`), play: (s) => sounds.push(s),
  };
  const stage = new Stage(p.tracker, host, memory);
  const run = (time: number, at: (t: number) => Partial<Stand> | null = () => ({}), until?: () => boolean): number => {
    const from = p.t;
    while (p.t - from < time) {
      const t = p.t - from;
      now = (p.t + 1 / REAL.rate) * 1000;
      p.run(0.9 / REAL.rate, () => at(Math.max(0, t - REAL.delay)));
      stage.update(1 / REAL.rate, doing);
      // A name without a drawing would show a tick.
      const s = stage.view.sign;
      if (s && s !== 'ok' && sign(s) === sign('ok')) throw new Error(`no sign ${s}`);
      if (until?.()) return p.t - from;
    }
    return until ? 0 : time;
  };
  return { p, stage, done, sounds, memory, doing, run, load: (k: number) => (loaded = k) };
}
const raise = (side: 'left' | 'right', from = 0.3, hold = 1.5) => (t: number): Partial<Stand> => ({ [side]: mixArm(REST, UP, ramp(t, from, 0.35) - ramp(t, from + hold, 0.35)) });
const swing = (t: number): Partial<Stand> => {
  const u = t % 1.3, k = ramp(u, 0, 0.45) - ramp(u, 0.6, 0.35);
  const a = mixArm(arm(0.15, -0.35, 0.15), arm(0.2, 1.25, 1.2), k);
  return { left: a, right: a, pitch: 0.35 * (1 - k) };
};

describe('hands free in front of the camera', () => {
  it('leads over calibration and countdown into the run in less than fifteen seconds', () => {
    const g = setup();
    g.stage.enter();
    expect(g.stage.view.act).toBe('place');
    const t = g.run(15, undefined, () => g.stage.playing);
    expect(t).toBeGreaterThan(3);
    expect(t).toBeLessThan(10);
    expect(g.done).toEqual(['freeze', 'run']);
    expect(g.sounds).toEqual(['ready', 'done', 'beep', 'beep', 'beep', 'start']);
  });

  it('asks for the moves one after another and remembers that they were done', () => {
    const g = setup({ practised: false });
    const v = g.stage.view;
    g.stage.enter();
    g.run(8, undefined, () => v.act === 'practice');
    expect(v.moves).toEqual(['left', 'right', 'crouch', 'plough', 'stop', 'push']);
    const moves: ((t: number) => Partial<Stand>)[] = [
      (t) => ({ lean: -0.16 * ramp(t, 0.8, 0.3) }),
      (t) => ({ lean: 0.16 * ramp(t, 0.8, 0.3) }),
      (t) => ({ crouch: 0.35 * ramp(t, 0.8, 0.4), pitch: 0.8 * ramp(t, 0.8, 0.4) }),
      (t) => ({ feet: 0.26 + 0.55 * ramp(t, 0.8, 0.3) }),
      (t) => ({ yaw: 1.1 * ramp(t, 0.8, 0.3), crouch: 0.1 * ramp(t, 0.8, 0.3) }),
      swing,
    ];
    moves.forEach((m, i) => {
      expect(v.move).toBe(i);
      expect(v.done).toBe((1 << i) - 1);
      expect(g.run(6, m, () => v.tone === 'good')).toBeGreaterThan(0);
      g.run(2, undefined, () => v.tone === 'do' || v.act !== 'practice');
    });
    expect(v.act).toBe('count');
    expect(g.memory.practised).toBe(true);
  });

  it('goes on alone when a move does not succeed, and skips the rest with the right hand', () => {
    const g = setup({ practised: false });
    const v = g.stage.view;
    g.stage.enter();
    g.run(8, undefined, () => v.act === 'practice');
    g.run(13);
    expect(v.move).toBe(1);
    expect(v.done).toBe(0);
    g.run(3, raise('right'), () => v.act === 'count');
    expect(v.act).toBe('count');
  });

  it('stops the run when the player leaves, and calibrates anew on the return', () => {
    const g = setup();
    g.stage.enter();
    g.run(12, undefined, () => g.stage.playing);
    g.doing.speed = 9;
    g.run(1.2, () => null);
    expect(g.stage.playing).toBe(true);
    g.run(0.8, () => null);
    expect(g.stage.view.act).toBe('place');
    expect(g.stage.view.say).toBe('tr_do_return');
    expect(g.done.slice(-1)).toEqual(['freeze']);
    expect(g.sounds.slice(-1)).toEqual(['lost']);
    expect(g.run(15, undefined, () => g.stage.playing)).toBeGreaterThan(3);
    expect(g.p.tracker.calibrated).toBe(true);
  });

  it('pauses with either hand, goes on with the right one and quits with the left one', () => {
    for (const [side, answer] of [['right', 'pause right'], ['left', 'pause left']] as const) {
      const g = setup();
      g.stage.enter();
      g.run(12, undefined, () => g.stage.playing);
      g.doing.speed = 12;
      const t = g.run(3, raise(side), () => g.done.includes('pause'));
      expect(t).toBeGreaterThan(1.1);
      expect(t).toBeLessThan(1.8);
      // The hand that is still up must not answer the pause at once.
      g.run(1.5, (q) => ({ [side]: mixArm(UP, REST, ramp(q, 0.8, 0.4)) }));
      expect(g.done.filter((d) => d.startsWith('pause '))).toEqual([]);
      const wait = g.run(4, raise(side, 0.3, 2.6), () => g.done.includes(answer));
      expect(wait).toBeGreaterThan(side === 'left' ? 1.9 : 1.1);
    }
  });

  it('does not listen to the arms in a fall', () => {
    const g = setup();
    g.stage.enter();
    g.run(12, undefined, () => g.stage.playing);
    g.doing.wild = true;
    g.run(3, raise('right', 0.2, 2.4));
    expect(g.done).not.toContain('pause');
  });

  it('does what the prompt offers with the right hand and still pauses with the left', () => {
    const g = setup();
    g.stage.enter();
    g.run(12, undefined, () => g.stage.playing);
    g.doing.prompt = true;
    g.run(3, raise('right'));
    expect(g.done).toContain('act');
    expect(g.done).not.toContain('pause');
    g.run(3, raise('left'));
    expect(g.done).toContain('pause');
  });

  it('offers to play without feet when there is no room, and says how to stop', () => {
    const g = setup({ practised: false, lens: { tilt: 8 * RAD } });
    const v = g.stage.view;
    const near = (o: Partial<Stand> = {}) => ({ z: 1.7, ...o });
    g.stage.enter();
    g.run(7, () => near());
    expect(v.right).toBe('');
    g.run(4, () => near());
    expect(v.right).toBe('tr_near_go');
    g.run(3, (t) => near(raise('right')(t)), () => !g.memory.whole);
    expect(g.memory.whole).toBe(false);
    expect(g.run(8, () => near(), () => v.act === 'practice')).toBeGreaterThan(0);
    expect(v.moves).toEqual(['left', 'right', 'crouch', 'spread', 'push']);
    const steps: ((t: number) => Partial<Stand>)[] = [
      (t) => ({ side: -0.3 * ramp(t, 0.6, 0.3) }),
      (t) => ({ side: 0.3 * ramp(t, 0.6, 0.3) }),
      (t) => ({ crouch: 0.35 * ramp(t, 0.6, 0.4), pitch: 0.5 * ramp(t, 0.6, 0.4) }),
      (t) => ({ left: mixArm(REST, SPREAD, ramp(t, 0.6, 0.3)), right: mixArm(REST, SPREAD, ramp(t, 0.6, 0.3)) }),
      swing,
    ];
    steps.forEach((m, i) => {
      expect(g.run(7, (t) => near(m(t)), () => v.tone === 'good'), v.moves[i]).toBeGreaterThan(0);
      g.run(2, () => near(), () => v.tone === 'do' || v.act !== 'practice');
    });
    expect(v.done).toBe(0b11111);
  });

  it('takes the feet back into the control as soon as they can be seen', () => {
    const g = setup({ whole: false });
    g.stage.enter();
    g.run(12, undefined, () => g.stage.playing);
    expect(g.memory.whole).toBe(true);
    expect(g.p.tracker.whole).toBe(true);
  });

  it('starts at once when the player still stands at the place', () => {
    const g = setup();
    g.stage.enter();
    g.run(12, undefined, () => g.stage.playing);
    g.stage.ask('pause');
    g.run(1);
    g.stage.enter();
    expect(g.stage.view.act).toBe('count');
    expect(g.run(6, undefined, () => g.stage.playing)).toBeLessThan(3.3);
  });

  it('leaves the counting to a race and waits for a resort on its way', () => {
    const g = setup({ counts: true });
    g.load(0.4);
    g.stage.enter();
    g.run(8);
    expect(g.stage.view.say).toBe('tr_wait_resort');
    expect(g.stage.playing).toBe(false);
    g.load(1);
    expect(g.run(2, undefined, () => g.stage.playing)).toBeLessThan(0.2);
  });

  it('names the stop that works where a plough does not hold', () => {
    const g = setup();
    g.stage.enter();
    g.run(12, undefined, () => g.stage.playing);
    const wide = (): Partial<Stand> => ({ feet: 0.82 });
    g.doing.speed = 12;
    g.run(2.4, () => ((g.doing.speed -= 0.08), wide()));
    expect(g.stage.view.say).toBe('');
    g.run(1);
    g.doing.speed = 12;
    g.run(1.4, wide);
    expect(g.stage.view.say).toBe('');
    g.run(1, wide);
    expect(g.stage.view.say).toBe('tr_hint_steep');
    g.run(1, (t) => ({ yaw: 1.2 * ramp(t, 0, 0.3) }));
    expect(g.stage.view.say).toBe('');
  });

  it('shows how to push off to somebody who stands and waits', () => {
    const g = setup();
    g.stage.enter();
    g.run(12, undefined, () => g.stage.playing);
    g.doing.waits = true;
    g.run(2);
    expect(g.stage.view.say).toBe('');
    g.run(1);
    expect(g.stage.view.say).toBe('tr_hint_push');
    g.doing.waits = false;
    g.run(0.1);
    expect(g.stage.view.say).toBe('');
  });
});
