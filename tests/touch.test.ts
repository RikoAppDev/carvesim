import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ControlInput } from '../src/core/types';
import { Input } from '../src/game/input';
import { allMoves, bend, FirstRide, newScene, nextMove, OneButton, pull, setOff, type TouchMove, touchPrompt, type TouchScene, TouchState } from '../src/game/touch';

const DT = 1 / 60;
const W = 390;
const H = 844;

const state = (w = W, h = H) => {
  const t = new TouchState();
  t.size(w, h);
  return t;
};

describe('bend', () => {
  it('lets a resting thumb tremble', () => {
    expect(bend(0.06)).toBeCloseTo(0, 10);
    expect(bend(-0.06)).toBeCloseTo(0, 10);
  });

  it('grows without a step, fine in the middle and close at the end, the same to both sides', () => {
    let last = 0;
    for (let d = 0.07; d <= 1; d += 0.005) {
      const s = bend(d);
      expect(s).toBeGreaterThanOrEqual(last);
      expect(s - last).toBeLessThan(0.012);
      expect(bend(-d)).toBeCloseTo(-s, 10);
      last = s;
    }
    expect(bend(1)).toBe(1);
    expect(bend(0.5)).toBeGreaterThan(0.2);
    expect(bend(0.5)).toBeLessThan(0.35);
  });
});

describe('pull', () => {
  it('forgives a thumb that moves on an arc', () => {
    expect(pull(0.18, 0)).toBe(0);
    expect(pull(0.45, 1)).toBe(0);
    expect(pull(0.45, 0)).toBeGreaterThan(0.3);
    expect(pull(1, 0)).toBe(1);
    expect(pull(1, 1)).toBe(1);
  });
});

/** Puts finger `id` on the middle of the stick and moves it by shares of the reach. */
const grab = (t: TouchState, id = 1, dx = 0, dy = 0) => {
  expect(t.down(id, t.cx, t.cy)).toBe('stick');
  t.move(id, t.cx + dx * t.reach, t.cy + dy * t.reach);
};

describe('the stick', () => {
  it('stays in its lower corner, on the right unless the player wants it on the left', () => {
    const t = state();
    expect(t.cx).toBeGreaterThan(W / 2);
    expect(t.cy).toBeGreaterThan(H * 0.8);
    const { cx, cy } = t;
    grab(t);
    for (const [x, y] of [[40, 300], [W, H], [cx, 100]]) {
      t.move(1, x, y);
      t.read(DT, false);
      expect([t.cx, t.cy]).toEqual([cx, cy]);
    }
    const left = new TouchState();
    left.side = 'left';
    left.size(W, H);
    expect(left.cx).toBeCloseTo(W - cx, 6);
  });

  it('answers in the frame that follows the finger', () => {
    const t = state();
    grab(t, 1, 0.45);
    t.read(DT, false);
    expect(t.steer).toBeGreaterThan(0.1);
  });

  it('does not steer when a thumb comes down a little beside the middle', () => {
    const t = state();
    for (const [dx, dy] of [[0.3, 0], [-0.3, 0], [0, 0.3], [0.2, -0.2]]) {
      t.down(1, t.cx + dx * t.reach, t.cy + dy * t.reach);
      t.read(DT, false);
      expect([t.steer, t.tuck, t.brake, t.held, t.x, t.y]).toEqual([0, 0, 0, true, 0, 0]);
      t.up(1);
    }
  });

  it('steers at once for a thumb that comes down at its edge', () => {
    const t = state();
    t.down(1, t.cx - t.reach, t.cy);
    t.read(DT, false);
    expect(t.steer).toBeLessThan(-0.3);
    t.move(1, t.cx - 1.35 * t.reach, t.cy);
    t.read(DT, false);
    expect(t.steer).toBe(-1);
  });

  it('is full at its edge and stays full beyond it', () => {
    const t = state();
    grab(t, 1, -1);
    t.read(DT, false);
    expect(t.steer).toBe(-1);
    t.move(1, t.cx - 3 * t.reach, t.cy);
    t.read(DT, false);
    expect([t.steer, t.x]).toEqual([-1, -1]);
    t.move(1, t.cx, t.cy);
    t.read(DT, false);
    expect(t.steer).toBe(0);
  });

  it('brakes down, pushes up and leaves straight when lifted', () => {
    const t = state();
    grab(t, 1, 0, 1);
    t.read(DT, false);
    expect([t.brake, t.tuck, t.push]).toEqual([1, 0, false]);
    t.move(1, t.cx, t.cy - t.reach);
    t.read(DT, false);
    expect([t.brake, t.tuck, t.push]).toEqual([0, 1, true]);
    t.move(1, t.cx + t.reach, t.cy);
    t.up(1);
    t.read(DT, false);
    expect([t.steer, t.tuck, t.brake, t.held, t.count]).toEqual([0, 0, 0, false, 0]);
  });

  it('reaches full deflection also beside the edge of the picture', () => {
    const t = state();
    t.place(W - 34, H - 40);
    t.down(1, t.cx, t.cy);
    t.move(1, W - 4, t.cy);
    t.read(DT, false);
    expect(t.steer).toBe(1);
    t.move(1, t.cx, H - 6);
    t.read(DT, false);
    expect(t.brake).toBe(1);
  });

  it('keeps full steering while the thumb slides down its arc', () => {
    const t = state();
    grab(t, 1, 1, 0.4);
    t.read(DT, false);
    expect([t.steer, t.brake]).toEqual([1, 0]);
  });
});

describe('looking around', () => {
  it('happens above the stick and steers nothing', () => {
    const t = state();
    expect(t.down(1, 200, 100)).toBe('look');
    t.move(1, 240, 90);
    t.move(1, 260, 90);
    t.read(DT, false);
    expect([t.looking, t.steer, t.tuck, t.held]).toEqual([true, 0, 0, false]);
    const d = { x: 0, y: 0 };
    t.look(d);
    expect(d).toEqual({ x: 60, y: -10 });
    t.look(d);
    expect(d).toEqual({ x: 0, y: 0 });
  });

  it('has everything but the corner of the stick, also for the other thumb', () => {
    for (const side of ['left', 'right'] as const) {
      const t = new TouchState();
      t.side = side;
      t.size(W, H);
      const far = side === 'right' ? 60 : W - 60;
      const edge = side === 'right' ? W - 4 : 4;
      for (const [x, y] of [[far, H - 30], [far, 420], [t.cx, H * 0.6]]) {
        expect(t.down(1, x, y)).toBe('look');
        t.up(1);
      }
      expect(t.down(1, edge, H - 4)).toBe('stick');
      t.up(1);
      grab(t, 1, side === 'right' ? -1 : 1);
      expect(t.down(2, far, 600)).toBe('look');
      t.move(2, far + 20, 600);
      t.read(DT, false);
      expect([Math.abs(t.steer), t.looking]).toEqual([1, true]);
      expect(t.down(3, t.cx, t.cy)).toBe('none');
    }
  });

  it('has the whole picture on a lift, takes over a thumb that steered before and gives it back', () => {
    const t = state();
    grab(t, 1, -1);
    t.roam(true);
    t.read(DT, false);
    expect([t.steer, t.held, t.steers, t.looking]).toEqual([0, false, false, true]);
    const d = { x: 0, y: 0 };
    t.look(d);
    expect(d).toEqual({ x: 0, y: 0 });
    t.up(1);
    for (const [x, y] of [[20, 20], [60, H - 20], [W - 20, H - 20], [200, 400]]) {
      expect(t.down(2, x, y)).toBe('look');
      t.up(2);
    }
    t.down(3, t.cx + 0.8 * t.reach, t.cy);
    t.roam(false);
    t.read(DT, false);
    expect([t.steer, t.held, t.looking]).toEqual([0, true, false]);
    t.move(3, t.cx - 0.2 * t.reach, t.cy);
    t.read(DT, false);
    expect(t.steer).toBe(-1);
  });

  it('does not jump when a second finger comes or the first one goes', () => {
    const t = state();
    t.roam(true);
    const d = { x: 0, y: 0 };
    t.down(1, 100, 300);
    t.down(2, 300, 600);
    t.look(d);
    expect(d).toEqual({ x: 0, y: 0 });
    t.move(1, 110, 300);
    t.move(2, 200, 100);
    t.look(d);
    expect(d).toEqual({ x: 10, y: 0 });
    t.up(1);
    t.move(2, 250, 200);
    t.look(d);
    expect(d).toEqual({ x: 0, y: 0 });
  });
});

describe('buttons', () => {
  it('jumps out of a turn with one thumb', () => {
    const t = state();
    t.down(1, 340, 760, 'jump');
    t.move(1, 340 - t.reach, 760);
    t.read(DT, false);
    expect([t.jump, t.steer]).toEqual([true, -1]);
    t.up(1);
    t.read(DT, false);
    expect(t.jump).toBe(false);
  });

  it('counts a tap that is shorter than a frame', () => {
    const t = state();
    t.down(1, 340, 760, 'jump');
    t.up(1);
    t.read(DT, false);
    expect(t.jump).toBe(true);
    t.read(DT, false);
    expect(t.jump).toBe(false);
    t.down(1, 340, 700, 'go');
    t.up(1);
    t.read(DT, false);
    expect(t.push).toBe(true);
  });

  it('does not jump when the system takes the finger away', () => {
    const t = state();
    t.down(1, 340, 760, 'jump');
    t.up(1, true);
    t.read(DT, false);
    expect(t.jump).toBe(false);
  });

  it('leaves the steering to the thumb on the stick', () => {
    const t = state();
    t.down(2, 60, 760, 'jump');
    grab(t, 1, 1);
    t.move(2, 60 - t.reach, 760);
    t.read(DT, false);
    expect([t.steer, t.jump]).toEqual([1, true]);
  });
});

describe('in the air', () => {
  it('does not spin a skier who holds a turn over a crest', () => {
    const t = state();
    grab(t, 1, 1);
    for (let i = 0; i < 60; i++) t.read(DT, false);
    t.read(DT, true);
    expect(t.airYaw).toBe(0);
    t.move(1, t.cx - t.reach, t.cy);
    t.read(DT, true);
    expect(t.airYaw).toBe(-1);
  });

  it('does not spin a skier who lets a turn and a tuck go up there', () => {
    const t = state();
    grab(t, 1, 1, -1);
    for (let i = 0; i < 60; i++) t.read(DT, false);
    t.read(DT, true);
    for (let k = 10; k >= 0; k--) {
      t.move(1, t.cx + (t.reach * k) / 10, t.cy - (t.reach * k) / 10);
      t.read(DT, true);
      expect([Math.abs(t.airYaw), Math.abs(t.airPitch)]).toEqual([0, 0]);
    }
    t.move(1, t.cx, t.cy - t.reach);
    t.read(DT, true);
    expect(t.airPitch).toBe(1);
  });

  it('takes the spin of a jump that was meant', () => {
    const t = state();
    grab(t, 1, 1);
    t.down(2, 60, 760, 'jump');
    t.read(DT, false);
    t.up(2);
    t.read(DT, false);
    t.read(DT, true);
    expect(t.airYaw).toBe(1);
  });
});

describe('fingers that get lost', () => {
  /** A repeatable dice. */
  const dice = (seed: number) => () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  it('leave nothing behind after 500 random sequences of two fingers', () => {
    const t = state();
    for (let run = 0; run < 500; run++) {
      const r = dice(run + 1);
      const on = new Set<number>();
      let next = run * 100;
      for (let step = 0; step < 40; step++) {
        const id = [...on][Math.floor(r() * on.size)];
        const what = r();
        if (what < 0.3 && on.size < 2) {
          on.add(next);
          t.down(next++, r() * W, r() * H, r() < 0.3 ? 'jump' : null);
        } else if (what < 0.7 && id !== undefined) t.move(id, r() * W, r() * H);
        else if (what < 0.85 && id !== undefined) {
          on.delete(id);
          t.up(id, r() < 0.4);
        } else if (what < 0.88) {
          on.clear();
          t.release();
          t.size(r() < 0.5 ? W : H, r() < 0.5 ? H : W);
        }
        t.read(DT, r() < 0.2);
        for (const v of [t.steer, t.airYaw, t.airPitch]) expect(Math.abs(v)).toBeLessThanOrEqual(1);
        for (const v of [t.tuck, t.brake]) expect(v >= 0 && v <= 1).toBe(true);
        expect(t.count).toBeLessThanOrEqual(on.size);
      }
      for (const id of on) t.up(id, r() < 0.5);
      t.read(DT, false);
      t.read(DT, false);
      expect([t.count, t.steer, t.tuck, t.brake, t.wedge, t.jump, t.push, t.held, t.looking]).toEqual([0, 0, 0, 0, 0, false, false, false, false]);
    }
  });

  it('take the place of a finger with the same number whose end never came', () => {
    const t = state();
    grab(t, 1, 1);
    t.down(1, t.cx, t.cy);
    t.read(DT, false);
    expect([t.count, t.steer]).toEqual([1, 0]);
  });
});

describe('Input', () => {
  afterEach(() => vi.unstubAllGlobals());

  const blank = (): ControlInput => ({ steer: 0, tuck: 0, brake: 0, wedge: 0, jump: false, push: false, back: false, airYaw: 0, airPitch: 0, assist: 0.7, pose: null });

  it('mixes fingers with the other ways to steer and lets go of them in a menu', () => {
    vi.stubGlobal('addEventListener', () => {});
    const i = new Input(() => {});
    i.touch.size(W, H);
    grab(i.touch, 1, -1, 1);
    const c = blank();
    i.read(DT, c);
    expect([c.steer, c.brake, c.back]).toEqual([-1, 1, true]);
    i.releasePad();
    i.read(DT, c);
    expect([c.steer, c.brake, c.back]).toEqual([0, 0, false]);
  });
});

describe('the one button', () => {
  const next = (x: Partial<TouchScene>) => nextMove({ ...newScene(), ...x });

  it('leaves the place to the jump while skiing and while standing on the run', () => {
    expect(next({ mode: 'ski', speed: 14 })).toBe(null);
    expect(next({ mode: 'ski', speed: 0, still: 9 })).toBe(null);
  });

  it('is the lift at its station, but not in a race', () => {
    expect(next({ mode: 'ski', speed: 3, station: true })).toBe('board');
    expect(next({ mode: 'ski', speed: 3, station: true, off: true })).toBe('board');
    expect(next({ mode: 'ski', speed: 9, station: true })).toBe(null);
    expect(next({ mode: 'ski', speed: 3, station: true, game: 'race' })).toBe(null);
  });

  it('follows the ride and asks to get off only while that can be done', () => {
    for (const cue of ['queue', 'fast', 'gate'] as const) expect(next({ riding: true, cue, canSkip: true })).toBe('go');
    for (const cue of ['line', 'bar', 'ready', 'early', 'drag', 'belt', 'stopped'] as const) expect(next({ riding: true, cue })).toBe(null);
    for (const cue of ['now', 'letgo', 'doors'] as const) expect(next({ riding: true, cue })).toBe('off');
    expect(next({ riding: true, cue: 'now', auto: true })).toBe(null);
    expect(next({ riding: true, cue: 'queue', auto: true, canSkip: true })).toBe('skipqueue');
  });

  it('offers to skip a ride at its beginning only', () => {
    expect(next({ riding: true, cue: null, canSkip: true, seated: 2 })).toBe('skipride');
    expect(next({ riding: true, cue: null, canSkip: true, seated: 20 })).toBe(null);
  });

  it('offers to skip every walk: out of a cabin and back to the run', () => {
    expect(next({ riding: true, leaving: true, cue: null, canSkip: true })).toBe('skipwalk');
    expect(next({ riding: true, leaving: true, cue: null })).toBe(null);
    expect(next({ mode: 'walk', foot: 'led', off: true })).toBe('skipwalk');
  });

  it('is the way back beside the run, the skis on foot, the restart in a race', () => {
    expect(next({ mode: 'ski', speed: 1, off: true })).toBe('way');
    expect(next({ mode: 'crash', speed: 0, off: true })).toBe('way');
    expect(next({ mode: 'walk', foot: 'walk', off: true })).toBe('way');
    expect(next({ mode: 'walk', foot: 'walk' })).toBe('feeton');
    expect(next({ mode: 'ski', game: 'race', still: 2 })).toBe('restart');
    expect(next({ mode: 'ski', game: 'race', still: 2, waiting: true })).toBe(null);
    expect(next({ mode: 'ski', game: 'school', speed: 4, plough: true })).toBe('wedge');
  });
});

describe('the place of the one button', () => {
  const run = (b: OneButton, seconds: number, want: TouchMove | null, held = false) => {
    for (let t = 0; t < seconds; t += DT) b.update(DT, want, held);
  };

  it('takes "get off" away in the very frame in which the skier is off, also under a finger', () => {
    const b = new OneButton();
    b.update(DT, 'off');
    expect([b.shown, b.ready]).toEqual(['off', true]);
    expect(b.update(DT, null, true)).toBe(true);
    expect(b.shown).toBe(null);
  });

  it('does not flicker when something makes sense for a moment only', () => {
    const b = new OneButton();
    run(b, 0.2, 'board');
    expect(b.shown).toBe(null);
    run(b, 0.2, null);
    run(b, 0.2, 'board');
    expect(b.shown).toBe(null);
    run(b, 0.4, 'board');
    expect(b.shown).toBe('board');
  });

  it('does not change under a finger, and is not pressed by one that was on its way', () => {
    const b = new OneButton();
    run(b, 2, 'way', true);
    expect(b.shown).toBe(null);
    b.update(DT, 'way');
    expect([b.shown, b.ready]).toEqual(['way', false]);
    run(b, 0.3, 'way');
    expect(b.ready).toBe(true);
  });
});

describe('what the pause offers', () => {
  const at = (x: Partial<TouchScene>): TouchMove[] => {
    const out: TouchMove[] = [];
    allMoves({ ...newScene(), ...x }, out);
    return out;
  };

  it('has everything that has no button on the picture', () => {
    expect(at({ mode: 'ski', still: 2 })).toEqual(['feetoff', 'camera']);
    expect(at({ mode: 'ski', off: true, station: true })).toEqual(['board', 'way', 'feetoff', 'camera']);
    expect(at({ riding: true, cue: 'fast', canSkip: true })).toEqual(['skipqueue', 'fast', 'leave', 'camera']);
    expect(at({ riding: true, cue: null, canSkip: true, seated: 60 })).toEqual(['skipride', 'camera']);
    expect(at({ riding: true, leaving: true, cue: null, canSkip: true })).toEqual(['skipwalk', 'camera']);
    expect(at({ mode: 'walk', foot: 'led', off: true })).toEqual(['skipwalk', 'camera']);
    expect(at({ mode: 'walk', foot: 'walk', off: true })).toEqual(['feeton', 'way', 'camera']);
    expect(at({ mode: 'ski', game: 'race' })).toEqual(['camera']);
  });
});

describe('the first ride', () => {
  const run = (f: FirstRide, seconds: number, speed: number, x: { steer?: number; push?: boolean; brake?: number } = {}) => {
    for (let t = 0; t < seconds; t += DT) f.update(DT, true, speed, { steer: 0, push: false, brake: 0, ...x });
  };

  it('shows one movement after the other until it was done', () => {
    const f = new FirstRide();
    run(f, 0.1, 0);
    expect(f.hint).toBe('go');
    run(f, 0.5, 2, { push: true });
    run(f, 1.5, 4);
    expect(f.hint).toBe('turn');
    run(f, 0.5, 6, { steer: -0.6 });
    expect(f.hint).toBe('turn');
    run(f, 0.5, 6, { steer: 0.6 });
    run(f, 1.5, 6);
    expect(f.hint).toBe(null);
    run(f, 5, 6);
    expect(f.hint).toBe('stop');
    run(f, 7, 6);
    expect(f.hint).toBe(null);
    run(f, 24, 6);
    expect(f.hint).toBe('stop');
    run(f, 0.5, 6, { brake: 1 });
    run(f, 0.2, 2, { brake: 1 });
    run(f, 1.5, 2);
    expect([f.hint, f.over]).toEqual([null, true]);
  });

  it('says nothing to whoever has done it before', () => {
    const f = new FirstRide({ go: true, turn: true, stop: true });
    run(f, 1, 0);
    expect(f.hint).toBe(null);
  });
});

describe('touchPrompt', () => {
  it('shows no key to somebody who has none', () => {
    expect(touchPrompt('[W] posun v rade [A] [D] iný rad [S] odísť')).toBe(null);
    expect(touchPrompt('Potiahni nabok: iný rad')).toBe('Potiahni nabok: iný rad');
  });
});

describe('setting off from a start', () => {
  const input = (c: Partial<ControlInput> = {}): ControlInput => ({ steer: 0, tuck: 0, brake: 0, wedge: 0, jump: false, push: false, back: false, airYaw: 0, airPitch: 0, assist: 0.7, pose: null, ...c });

  it('turns to the run before the skier pushes', () => {
    const c = input({ push: true, tuck: 1 });
    expect(setOff(c, 1.5, 0)).toBe(false);
    expect(c).toMatchObject({ steer: -1, push: false, tuck: 0 });
  });

  it('takes the short way round', () => {
    const c = input({ push: true, tuck: 1 });
    setOff(c, 3, -3);
    expect(c.steer).toBeGreaterThan(0);
  });

  it('pushes while the last bit is turned, then lets go', () => {
    const c = input({ push: true, tuck: 0.6 });
    expect(setOff(c, 0.5, 0)).toBe(false);
    expect(c).toMatchObject({ push: true, tuck: 0.6 });
    expect(setOff(input({ push: true }), 0.1, 0)).toBe(true);
  });

  it('waits for the thumb and leaves the steering to it', () => {
    const still = input();
    expect(setOff(still, 1.5, 0)).toBe(false);
    expect(still.steer).toBe(0);
    const own = input({ push: true, steer: 0.6 });
    expect(setOff(own, 1.5, 0)).toBe(true);
    expect(own.steer).toBe(0.6);
  });
});
