import { describe, expect, it } from 'vitest';
import type { ControlInput } from '../src/core/types';
import { SkierSim, neutralInput } from '../src/physics';
import { plane } from '../tools/physics/lab';

const FRAME = 1 / 60;

/** Presses the jump key for `frames` pictures after `wait` of them and returns the height both skis reach over the snow. */
function press(o: { slope: number; heading: number; speed?: number; wait: number; frames: number; keys?: Partial<ControlInput> }) {
  const sim = new SkierSim(plane({ slope: o.slope }));
  const input = Object.assign(neutralInput(), { assist: 0.7 }, o.keys);
  const s = sim.state;
  sim.reset(0, -300, o.heading, o.speed ?? 0);
  for (let i = 0; i < o.wait; i++) sim.step(FRAME, input);
  let top = 0;
  let stretch = 0;
  for (let i = 0; i < o.frames + 80; i++) {
    input.jump = i < o.frames;
    sim.step(FRAME, input);
    const low = Math.min(...s.skis.map((k) => k.pos.y - sim.terrain.height(k.pos.x, k.pos.z)));
    top = Math.max(top, low);
    stretch = Math.max(stretch, s.com.y - Math.max(...s.skis.map((k) => k.pos.y)));
    if (s.mode === 'crash') break;
  }
  return { top, stretch, mode: s.mode };
}

const DOWN = Math.PI;
const ACROSS = Math.PI / 2;

describe('jump', () => {
  it('leaves the snow from a quiet stand, higher after a longer press', () => {
    for (const [slope, heading] of [[0.5, DOWN], [15, ACROSS]] as const) {
      const heights = [2, 15, 40].map((frames) => press({ slope, heading, wait: 120, frames }));
      for (const h of heights) expect(h.mode).not.toBe('crash');
      expect(heights[0].top).toBeGreaterThan(0.06);
      expect(heights[1].top).toBeGreaterThan(heights[0].top);
      expect(heights[2].top).toBeGreaterThan(0.35);
      /* The skis go up with the body. */
      for (const h of heights) expect(h.stretch).toBeLessThan(1.25);
    }
  });

  it('answers a press at any moment of a step', () => {
    for (let wait = 30; wait < 78; wait += 4) {
      const flat = press({ slope: 0.5, heading: DOWN, wait, frames: 3, keys: { steer: 1 } });
      const side = press({ slope: 15, heading: ACROSS, wait, frames: 3, keys: { steer: -1 } });
      for (const r of [flat, side]) {
        expect(r.top, `after ${wait} pictures`).toBeGreaterThan(0.05);
        expect(r.mode).not.toBe('crash');
      }
    }
  });

  it('bends again when the key is pressed before the skis are off, and jumps on letting go', () => {
    const cases = [[0.5, DOWN, 0], [15, ACROSS, 0], [12, DOWN, 12]] as const;
    for (const [slope, heading, speed] of cases) {
      for (const pause of [3, 8, 14]) {
        const sim = new SkierSim(plane({ slope }));
        const input = Object.assign(neutralInput(), { assist: 0.7 });
        sim.reset(0, -300, heading, speed);
        for (let i = 0; i < 90; i++) sim.step(FRAME, input);
        const off = () => Math.min(...sim.state.skis.map((k) => k.pos.y - sim.terrain.height(k.pos.x, k.pos.z)));
        const second = 3 + pause, release = second + 48;
        let held = 0, after = 0;
        for (let i = 0; i < release + 60; i++) {
          input.jump = i < 3 || (i >= second && i < release);
          sim.step(FRAME, input);
          if (i < release) held = Math.max(held, off());
          else after = Math.max(after, off());
        }
        expect(held, `${slope} deg, pause of ${pause} pictures`).toBeLessThan(0.03);
        expect(after, `${slope} deg, pause of ${pause} pictures`).toBeGreaterThan(0.3);
      }
    }
  });

  it('answers a tap of a single picture while gliding', () => {
    for (const speed of [3, 12, 20]) expect(press({ slope: 12, heading: DOWN, speed, wait: 60, frames: 1 }).top).toBeGreaterThan(0.06);
  });
});
