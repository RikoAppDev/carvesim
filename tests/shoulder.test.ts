import { describe, expect, it } from 'vitest';
import { faded } from '../src/character/crowd';
import { overShoulder } from '../src/game/shoulder';

const DEG = Math.PI / 180;

describe('look over the shoulder', () => {
  it('turns no further than needed to have it in the picture', () => {
    expect(overShoulder(-100 * DEG, -1, 40 * DEG) / DEG).toBeCloseTo(-60 - 0.14 / DEG, 4);
    expect(overShoulder(-10 * DEG, -1, 40 * DEG)).toBeCloseTo(0, 9);
    expect(overShoulder(-160 * DEG, 1, 40 * DEG)).toBe(1.9);
  });
});

describe('people near the eyes', () => {
  it('are whole at a metre, gone before they fill the picture, and fade in between', () => {
    expect(faded(1)).toBe(0);
    expect(faded(0.55)).toBe(1);
    let last = 1;
    for (let d = 0.55; d <= 1; d += 0.01) {
      const f = faded(d);
      expect(f).toBeLessThanOrEqual(last);
      expect(last - f).toBeLessThan(0.05);
      last = f;
    }
  });
});
