import { describe, expect, it } from 'vitest';
import { Adaptation } from '../src/render/adaptation';

/** Exposure after some pictures of one brightness. */
function follow(a: Adaptation, from: number, light: number, pictures: number, fps = 60): number {
  let x = from;
  for (let k = 0; k < pictures; k++) x += (light - x) * a.next(1 / fps);
  return x;
}

describe('exposure', () => {
  it('starts at its final value, at the beginning and after a cut', () => {
    const a = new Adaptation();
    expect(follow(a, 0, -3, 1)).toBe(-3);
    follow(a, -3, -3, 60);
    a.cut();
    expect(follow(a, -3, 1, 1)).toBe(1);
  });

  it('takes in what appears in the first pictures after a cut', () => {
    const a = new Adaptation();
    follow(a, 0, 0, 3);
    expect(follow(a, 0, -1.2, 1)).toBe(-1.2);
  });

  it.each([30, 60])('goes over slowly without a cut at %i pictures per second', (fps) => {
    const a = new Adaptation();
    follow(a, 0, 0, 10, fps);
    expect(follow(a, 0, 1, 1, fps)).toBeLessThan(0.07);
    expect(follow(a, 0, 1, fps, fps)).toBeCloseTo(1 - Math.exp(-1.8), 6);
  });
});
