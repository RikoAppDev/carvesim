import { describe, expect, it } from 'vitest';
import type { SkiType } from '../src/core/ui';
import { neutralInput, raceParams, SkierSim } from '../src/physics';
import { courseKept, edgeChange, heldControl, hockey, MIXES, mixed, plane, RAD, run, tapped } from '../tools/physics/lab';

const RACE: SkiType[] = ['giant', 'downhill'];

describe('braking in a turn at racing speed', () => {
  it('keeps the skier turning and takes the speed', () => {
    for (const ski of RACE) for (const kmh of [70, 90, 110]) {
      const free = heldControl(ski, 18, kmh, 1, 0), braked = heldControl(ski, 18, kmh, 1, 1);
      expect(braked.fall).toBe('');
      expect(braked.at[0].course).toBeGreaterThan(0.85 * free.at[0].course);
      expect(braked.at[1].course).toBeGreaterThan(0.85 * free.at[1].course);
      expect(braked.at[1].kmh).toBeLessThan(free.at[1].kmh - 25);
      if (kmh === 90) expect(braked.at[1].kmh).toBeLessThan(50);
    }
  });

  it('gets from every mix of brake and steering into the next without a fall', () => {
    for (const ski of RACE) for (const [name, script] of Object.entries(MIXES)) for (const side of [-1, 1]) {
      expect(`${ski}, ${name}: ${mixed(ski, 18, 90, side, script).fall}`).toBe(`${ski}, ${name}: `);
    }
  });

  it('lets the edges bite soon after the brake is let go', () => {
    for (const ski of RACE) for (const kmh of [80, 100, 120]) {
      const r = mixed(ski, 18, kmh, 1, MIXES['steer, then brake']);
      expect(r.bite).toBeGreaterThanOrEqual(0);
      expect(r.bite).toBeLessThan(0.45);
    }
  });

  it('is still a stop across the hill, to the steered side, when the skier is slow', () => {
    for (const ski of RACE) for (const side of [-1, 1]) {
      const r = hockey(ski, 18, 24, side);
      expect(r.fall).toBe('');
      expect(r.across * side).toBeGreaterThan(75);
      expect(r.across * side).toBeLessThan(105);
      expect(r.way).toBeLessThan(16);
    }
  });
});

describe('the brake alone', () => {
  it('keeps the course across a slope, also after it is let go', () => {
    for (const ski of RACE) for (const off of [-40, -20, 20, 40]) for (const kmh of [50, 70, 90]) {
      const r = courseKept(ski, 10, off, kmh);
      expect(r.fall).toBe('');
      expect(r.most).toBeLessThan(8);
      expect(Math.abs(r.metres)).toBeLessThan(1);
      expect(Math.abs(r.after)).toBeLessThan(10);
    }
  });
});

describe('the beginning of a turn on race skis', () => {
  it('brings the skier off the straight within a second', () => {
    const { from, at, fall } = heldControl('giant', 18, 90, 1, 0);
    expect(fall).toBe('');
    expect(from).toBeGreaterThan(85);
    expect(at[0].course).toBeGreaterThan(26);
    expect(at[0].aside).toBeGreaterThan(3.1);
    expect(heldControl('downhill', 18, 90, 1, 0).at[0].course).toBeGreaterThan(23.5);
  });

  it('takes the body from one full turn into the other in the time of a racer', () => {
    for (const ski of [...RACE, 'slalom'] as SkiType[]) {
      const r = edgeChange(ski, 18, 60);
      expect(r.fall).toBe('');
      expect(r.first).toBeLessThan(0.57);
      expect(r.lean).toBeGreaterThan(0.8);
      expect(r.lean).toBeLessThan(1.2);
    }
  });

  it('leans as far into the second turn as into the first', () => {
    const sim = new SkierSim(plane({ slope: 24, hard: 0.9 }), { params: raceParams('slalom') }), input = neutralInput(), s = sim.state, leans: number[] = [];
    sim.reset(200, -300, Math.PI, 70 / 3.6);
    input.assist = 0.7;
    for (let turn = 0; turn < 6; turn++) {
      input.steer = turn % 2 ? -1 : 1;
      let most = 0;
      run(sim, 1.4, input, () => {
        most = Math.max(most, s.lean * input.steer / RAD);
      });
      leans.push(most);
    }
    expect(s.mode).toBe('ski');
    expect(Math.min(...leans)).toBeGreaterThan(0.85 * Math.max(...leans));
  });

  it('answers a touched key with a small bend only', () => {
    for (const kmh of [60, 90, 130]) {
      const r = tapped('giant', 18, kmh);
      expect(r.fall).toBe('');
      expect(r.lean).toBeLessThan(20);
      expect(Math.abs(r.course)).toBeLessThan(6);
      expect(Math.abs(r.aside)).toBeLessThan(1.6);
    }
  });
});
