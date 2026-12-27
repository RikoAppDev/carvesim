import { describe, expect, it } from 'vitest';
import { netForce, NETS, netStop } from '../src/physics/net';

const MASS = 90;
const GAP = 2.2;
const km = (v: number) => v / 3.6;

describe('safety nets', () => {
  it('type A goes through the measured point: about 8 kN at 1.5 m', () => {
    expect(netForce(NETS.A, 1.5, 1.5)).toBeGreaterThan(7500);
    expect(netForce(NETS.A, 1.5, 1.5)).toBeLessThan(8500);
  });

  it('take up the energy of the body', () => {
    for (const [law, rows] of [[NETS.A, 1], [NETS.B, 3], [NETS.fence, 1]] as const)
      for (const v of [30, 60, 90]) {
        const s = netStop(law, rows, GAP, MASS, km(v));
        let work = 0;
        for (let x = 0; x < s.depth; x += 1e-3) for (let r = 0; r < rows; r++) work += netForce(law, x - r * GAP, 0) * 1e-3;
        expect(work).toBeCloseTo(0.5 * MASS * km(v) ** 2, -2);
      }
  });

  // Worked out by hand: the area under the force of all rows equals the energy of 90 kg.
  it.each([
    ['A', 1, 30, 1.26, 6.2],
    ['A', 1, 60, 2.2, 14.2],
    ['A', 1, 90, 3.04, 23.1],
    ['B', 3, 30, 1.28, 4.0],
    ['B', 3, 60, 3.05, 9.0],
    ['B', 3, 90, 4.51, 12.7],
    ['fence', 1, 30, 0.85, 6.0],
    ['fence', 1, 60, 2.4, 6.6],
    ['fence', 1, 90, 4.34, 9.5],
  ] as const)('type %s, %i row(s), stops a body at %i km/h within %f m and %f kN', (kind, rows, v, depth, force) => {
    const s = netStop(NETS[kind], rows, GAP, MASS, km(v));
    expect(Math.abs(s.depth - depth)).toBeLessThan(0.05);
    expect(Math.abs(s.force / 1000 - force)).toBeLessThan(0.15);
  });

  it('spring back with little of what they took', () => {
    for (const law of Object.values(NETS)) {
      let out = 0;
      let into = 0;
      for (let x = 0; x < 2; x += 1e-3) {
        into += netForce(law, x, x) * 1e-3;
        out += netForce(law, x, 2) * 1e-3;
      }
      expect(out / into).toBeLessThan(0.12);
    }
  });
});
