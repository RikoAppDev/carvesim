import { describe, expect, it } from 'vitest';
import { SkierSim, neutralInput } from '../src/physics';
import { type Turns, MEASURES, RIDES, follow, measure } from '../tools/character/flow';
import { plane } from '../tools/physics/lab';

const TOP = { swivel: 3, knee: 9, hips: 9, side: 13, feet: 8, body: 8, trunk: 8, turn: 0.8 };
/** In slow turns with the key held all the time single pictures go further. */
const SLOW = { swivel: 3, knee: 15, hips: 17, side: 18, feet: 17, body: 16, trunk: 8, turn: 1 };

describe('change of turn', () => {
  for (const [name, o] of Object.entries(RIDES)) {
    if (o.real) continue;
    const slow = o.kmh === 30;
    it(`moves knees, hips and trunk evenly: ${name}`, () => {
      for (const other of [false, true]) {
        const { rows } = follow(o, other), f = measure(o, rows), why = `${name}${other ? ', other side' : ''}`;
        for (const m of MEASURES) expect(f.worst[m], `${why}: ${m} at ${rows[f.at[m]].t.toFixed(2)} s`).toBeLessThan((slow ? SLOW : TOP)[m]);
        for (const m of ['knee', 'hips', 'feet', 'body'] as const) expect(f.over[m] / f.pictures, `${why}: share of ${m}`).toBeLessThan(slow ? 0.05 : 0.01);
      }
    });
  }

  it('starts to lean as soon as a key is pressed', () => {
    const o: Turns = { slope: 13, kmh: 50, half: 1.3, key: 1, seconds: 2 }, { rows, keys } = follow(o, false);
    const at = (t: number) => Math.abs(rows[Math.round(t * 60)].lean);
    expect(at(keys[0].t + 0.1)).toBeGreaterThan(1);
    expect(at(keys[0].t + 0.3)).toBeGreaterThan(12);
  });

  it('stays on the skis in full turns on a gentle slope', () => {
    for (const slope of [6, 11]) for (const v0 of [12, 14]) for (const half of [0.95, 1.1, 1.24, 1.5, 2]) for (const hold of [1, 0.8]) {
      const sim = new SkierSim(plane({ slope, hard: 0.6 }), { params: { ski: 'allmountain' } }), input = neutralInput(), s = sim.state;
      input.assist = 0.7;
      sim.reset(200, -500, Math.PI, v0);
      for (let k = 0, steer = 0; k < 600; k++) {
        const u = (k / 60 - 0.4) / half, want = u > 0 && u % 1 < hold ? (Math.floor(u) % 2 ? 1 : -1) : 0;
        if (want * steer < 0) steer = 0;
        steer += Math.max(-1 / 9.6, Math.min(1 / 9.6, want - steer));
        input.steer = steer;
        sim.step(1 / 60, input);
        if (s.mode === 'crash') expect.fail(`fall after ${(k / 60).toFixed(1)} s: ${slope} degrees, ${v0} m/s, turns of ${half} s, key held ${hold}`);
      }
    }
  });
});
