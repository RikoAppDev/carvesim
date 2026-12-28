import { describe, expect, it } from 'vitest';
import type { Action } from '../src/game/input';
import { BUTTON, PadState, RESTART_HOLD, padPrompt, stick, type PadLike } from '../src/game/pad';

const DT = 1 / 60;

interface Fake extends PadLike {
  axes: number[];
  buttons: { value: number }[];
}

const fake = (mapping = 'standard'): Fake => ({ connected: true, mapping, axes: [0, 0, 0, 0], buttons: Array.from({ length: 17 }, () => ({ value: 0 })) });

function rig(...pads: Fake[]) {
  const state = new PadState();
  const acts: Action[] = [];
  const list: (Fake | null)[] = pads;
  const read = (n = 1) => {
    for (let i = 0; i < n; i++) state.read(list, DT, (a) => acts.push(a));
  };
  return { state, acts, list, read };
}

describe('stick', () => {
  it('ignores the play of a worn stick', () => {
    expect(stick(0.11)).toBe(0);
    expect(stick(-0.11)).toBe(0);
  });

  it('grows without a step from fine to full, the same to both sides', () => {
    let last = 0;
    for (let v = 0.12; v <= 1; v += 0.01) {
      const s = stick(v);
      expect(s).toBeGreaterThanOrEqual(last);
      expect(s - last).toBeLessThan(0.025);
      expect(stick(-v)).toBeCloseTo(-s, 10);
      last = s;
    }
    expect(stick(1)).toBe(1);
    expect(stick(1.2)).toBe(1);
  });
});

describe('PadState', () => {
  it('maps the standard layout to the controls', () => {
    const p = fake();
    const { state, read } = rig(p);
    p.axes = [1, -1, 0, 0];
    for (const i of [BUTTON.rt, BUTTON.lt, BUTTON.lb, BUTTON.a, BUTTON.b]) p.buttons[i].value = 1;
    read();
    expect([state.steer, state.pitch, state.tuck, state.brake, state.wedge]).toEqual([1, 1, 1, 1, 1]);
    expect([state.jump, state.push, state.feet, state.active]).toEqual([true, true, true, true]);
  });

  it('looks around with the right stick', () => {
    const p = fake();
    const { state, read } = rig(p);
    p.axes = [0, 0, 0.6, -1];
    read();
    expect(state.lookX).toBeGreaterThan(0.2);
    expect(state.lookX).toBeLessThan(0.6);
    expect([state.lookY, state.steer, Math.abs(state.pitch), state.active]).toEqual([1, 0, 0, true]);
  });

  it('keeps a resting trigger and a drifting stick from counting as use', () => {
    const p = fake();
    const { state, read } = rig(p);
    p.axes[0] = 0.2;
    p.buttons[BUTTON.rt].value = 0.04;
    read();
    expect(state.tuck).toBe(0);
    expect(state.active).toBe(false);
  });

  it('acts once for each press', () => {
    const p = fake();
    const { acts, read } = rig(p);
    for (const i of [BUTTON.menu, BUTTON.view, BUTTON.y, BUTTON.x, BUTTON.up]) p.buttons[i].value = 1;
    read(10);
    expect(acts).toEqual(['pause', 'map', 'camera', 'interact', 'telemetry']);
  });

  it('restarts only when the button is held, and only once', () => {
    const p = fake();
    const { acts, read } = rig(p);
    p.buttons[BUTTON.rb].value = 1;
    read(Math.floor((RESTART_HOLD / DT) * 0.8));
    p.buttons[BUTTON.rb].value = 0;
    read();
    expect(acts).toEqual([]);
    p.buttons[BUTTON.rb].value = 1;
    read(Math.ceil((RESTART_HOLD / DT) * 3));
    expect(acts).toEqual(['restart']);
  });

  it('ignores what was held in a menu until it is let go', () => {
    const p = fake();
    const { state, acts, read } = rig(p);
    state.release();
    p.buttons[BUTTON.a].value = 1;
    p.buttons[BUTTON.b].value = 1;
    p.buttons[BUTTON.menu].value = 1;
    read(30);
    expect([state.jump, state.feet, state.active]).toEqual([false, false, false]);
    expect(acts).toEqual([]);
    p.buttons[BUTTON.a].value = 0;
    read();
    p.buttons[BUTTON.a].value = 1;
    read();
    expect(state.jump).toBe(true);
    expect(state.feet).toBe(false);
  });

  it('tells when the pad is taken away, once', () => {
    const p = fake();
    const { state, list, read } = rig(p);
    read();
    list[0] = null;
    read();
    expect(state.lost).toBe(true);
    read();
    expect(state.lost).toBe(false);
  });

  it('reads two pads as one and skips unknown layouts', () => {
    const a = fake();
    const b = fake();
    const c = fake('');
    const { state, read } = rig(a, b, c);
    a.axes[0] = -0.8;
    b.buttons[BUTTON.rt].value = 1;
    c.buttons[BUTTON.a].value = 1;
    read();
    expect(state.steer).toBeCloseTo(stick(-0.8), 10);
    expect(state.tuck).toBe(1);
    expect(state.jump).toBe(false);
  });
});

describe('padPrompt', () => {
  it('names the buttons of the pad in every hint', () => {
    expect(padPrompt('[W] a [A] [D] b [S] c')).toBe('[RT] a [L] b [LT] c');
    expect(padPrompt('[E] Board')).toBe('[X] Board');
    expect(padPrompt('[F] Skis on')).toBe('[B] Skis on');
    expect(padPrompt('[podrž F] a [hold F] b')).toBe('[podrž B] a [hold B] b');
  });

  it('leaves other brackets alone', () => {
    expect(padPrompt('[FIS] rules, [3]')).toBe('[FIS] rules, [3]');
  });
});
