import { describe, expect, it } from 'vitest';
import type { SkierState } from '../src/core/types';
import { Path, setCourse } from '../src/game/gates';
import { Race, startOf } from '../src/game/race';
import { finishLane, keepRoom, stopBehind } from '../src/game/traffic';
import { neutralInput, Pilot, raceParams, SkierSim } from '../src/physics';
import { LinePlan, type PlanOptions } from '../src/physics/plan';
import { makeSyntheticResort } from '../src/world/synthetic';
import { Terrain } from '../src/world/terrain';
import { plane } from '../tools/physics/lab';

const DT = 1 / 60;
/** The slope falls to +Z; heading pi looks down the hill, +X is on its left. */
const DOWN = Math.PI;

const resort = makeSyntheticResort();
const terrain = new Terrain(resort);

describe('start interval of a downhill', () => {
  /** Everybody skis the line at an even speed from his own start on. */
  function race(runners: { start: number; speed: number }[], until: number) {
    const setup = setCourse({ ...resort.meta.courses[0], discipline: 'DH' }, terrain);
    const line = new Path(setup.raceLine);
    const r = new Race(setup, () => {}, 'test');
    const p = { x: 0, z: 0, dx: 0, dz: 0 };
    const states = runners.map((q, i) => {
      line.at(0, p);
      const skis = [0, 1].map(() => ({ pos: { x: p.x, y: 0, z: p.z } }));
      const state = { com: { x: p.x, y: 0, z: p.z }, speed: q.speed, mode: 'ski', skis } as unknown as SkierState;
      r.add(`${i}`, state, i === 0, q.start);
      return state;
    });
    for (let t = -5 + DT; t < until; t += DT) {
      runners.forEach((q, i) => {
        const s = Math.max(0, t - q.start) * q.speed;
        line.at(s, p);
        const over = Math.max(0, s - line.length);
        for (const o of [states[i].com, states[i].skis[0].pos, states[i].skis[1].pos]) {
          o.x = p.x + p.dx * over;
          o.z = p.z + p.dz * over;
        }
      });
      r.update(DT);
    }
    return { r, length: line.length };
  }

  it('sends the opponents off one after the other, the last one before the player', () => {
    const starts = [0, 1, 2, 3, 4].map((i) => startOf(i, 5));
    for (let i = 1; i < 5; i++) expect(starts[i] - starts[i - 1]).toBeGreaterThan(0.8);
    expect(starts[0]).toBeGreaterThan(-5);
    expect(starts[4]).toBeLessThan(-0.8);
  });

  it('counts the time of everybody from the own start', () => {
    const { r, length } = race([{ start: 0, speed: 20 }, { start: -3, speed: 20 }, { start: -1, speed: 22 }], 400);
    const rows = r.results();
    expect(rows[0].name).toBe('2');
    expect(rows[0].time).toBeCloseTo(length / 22, 0);
    for (const row of rows.slice(1)) expect(Math.abs(row.time! - length / 20)).toBeLessThan(0.05);
  });

  it('shows the place by time at the same distance, not by who is farther down', () => {
    /* The slower one is still ahead on the course after ten seconds. */
    expect(race([{ start: 0, speed: 21 }, { start: -4, speed: 18 }], 10).r.view.position).toBe(1);
    expect(race([{ start: 0, speed: 18 }, { start: -4, speed: 21 }], 10).r.view.position).toBe(2);
  });
});

describe('room between racers', () => {
  const at = (x: number, z: number, speed: number) =>
    ({ com: { x, y: 0, z }, vel: { x: 0, y: 0, z: speed }, speed, heading: DOWN, mode: 'ski' }) as unknown as SkierState;

  it('nobody brakes for people who stand beside the start', () => {
    const input = neutralInput();
    keepRoom(at(0, 0, 4), at(2, 0.3, 0), input, true);
    expect(input.brake).toBe(0);
  });

  it('a fast racer is not pushed off the line by somebody alongside', () => {
    const slow = neutralInput(), fast = neutralInput();
    keepRoom(at(0, 0, 5), at(1, 0, 5), slow, true);
    keepRoom(at(0, 0, 30), at(1, 0, 30), fast, true);
    expect(Math.abs(slow.steer)).toBeGreaterThan(0.2);
    expect(Math.abs(fast.steer)).toBeGreaterThan(0);
    expect(Math.abs(fast.steer)).toBeLessThan(0.08);
  });

  it('every racer has a lane to the finish and stops straight on', () => {
    const lanes = [0, 1, 2, 3, 4].map(finishLane);
    expect(new Set(lanes).size).toBe(5);
    for (let i = 1; i < lanes.length; i++) expect(Math.abs(lanes[i] - lanes[i - 1])).toBeGreaterThan(3);
    /* The middle stays free for the player, and the last gate is 10 m wide. */
    for (const l of lanes) {
      expect(Math.abs(l)).toBeGreaterThan(1);
      expect(Math.abs(l)).toBeLessThan(4);
    }
    for (const speed of [30, 13, 6, 2]) {
      const input = neutralInput();
      stopBehind({ x: 0, z: 0, dx: 0, dz: 1 }, at(0, 30, speed), input, 0);
      expect(input.brake).toBe(1);
      expect(input.steer).toBe(0);
    }
  });

  it('the later one starts, the earlier the braking begins, so nobody passes those who stand', () => {
    const f = { x: 0, z: 0, dx: 0, dz: 1 };
    const begin = (i: number) => {
      for (let z = -60; z < 60; z++) {
        const input = neutralInput();
        stopBehind(f, at(0, z, 30), input, i);
        if (input.brake > 0) return z;
      }
      return 60;
    };
    for (let i = 1; i < 5; i++) expect(begin(i - 1) - begin(i)).toBeGreaterThan(3);
    expect(begin(0)).toBeLessThan(0);
  });
});

describe('a downhill racer', () => {
  const straight = (length: number) => Array.from({ length: Math.round(length / 4) + 1 }, (_, i) => [200, -900 + i * 4]).flat();

  function racer(line: number[], slope: number, x: number, z: number, speed: number) {
    const snow = plane({ slope, hard: 0.9, fresh: 0 });
    const sim = new SkierSim(snow, { detail: 'lite', params: raceParams('downhill') });
    sim.reset(x, z, DOWN, speed);
    const pilot = new Pilot(line, { skill: 0.85, style: 'race', width: 3, seed: 1 });
    const input = neutralInput();
    input.assist = 0.9;
    return { sim, s: sim.state, pilot, input, step: () => { pilot.drive(sim.state, snow, input); sim.step(DT, input); } };
  }

  it('gets away from a place beside the start instead of standing across the hill', () => {
    const r = racer(straight(600), 12, 206, -899, 0);
    for (let t = 0; t < 9; t += DT) r.step();
    expect(r.s.speed).toBeGreaterThan(9);
    expect(Math.abs(r.s.com.x - 200)).toBeLessThan(2);
  });

  it('goes round somebody who stands on the line and comes back to it', () => {
    const r = racer(straight(800), 12, 200, -880, 20);
    const other = { com: { x: 200.2, y: 0, z: -720 }, vel: { x: 0, y: 0, z: 0 }, speed: 0, mode: 'idle' } as unknown as SkierState;
    let near = 1e9, jump = 0, was = r.s.com.x;
    for (let t = 0; t < 14; t += DT) {
      other.com.y = r.s.com.y;
      r.pilot.around(r.s, other);
      r.step();
      near = Math.min(near, Math.hypot(r.s.com.x - other.com.x, r.s.com.z - other.com.z));
      jump = Math.max(jump, Math.abs(r.s.com.x - was));
      was = r.s.com.x;
    }
    expect(r.s.mode).not.toBe('crash');
    expect(near).toBeGreaterThan(1.5);
    expect(jump).toBeLessThan(0.12);
    expect(Math.abs(r.s.com.x - 200)).toBeLessThan(0.7);
  });

  it('waits with the way back to the line in a turn through a compression, but not with going round somebody', () => {
    const flat = plane({ slope: 12, hard: 0.9, fresh: 0 });
    const dip = Object.create(flat) as Terrain;
    dip.surface = (x, z, out) => {
      flat.surface(x, z, out);
      const d = Math.abs(z + 720);
      out.h += 0.003 * (d < 60 ? d * d : 120 * d - 3600);
      return out;
    };
    /** Down the fall line into a turn of 60 m radius. */
    const line = straight(140);
    for (let a = 0.06; a <= 1.2; a += 0.06) line.push(200 + 60 * (1 - Math.cos(a)), -760 + 60 * Math.sin(a));
    const moved = (ground: Terrain, ahead: boolean) => {
      const r = racer(line, 12, 201.2, -748, 22);
      r.sim.reset(201.2, -748, Math.atan2(0.2, -0.98), 22);
      const own = r.pilot as unknown as { wish: number; wishAt: number; aside: number };
      own.aside = 2.4;
      for (let t = 0; t < 1; t += DT) {
        own.wish = 0;
        if (ahead) own.wishAt = 1;
        r.pilot.drive(r.s, ground, r.input);
        r.sim.step(DT, r.input);
      }
      return 2.4 - own.aside;
    };
    expect(moved(flat, false)).toBeGreaterThan(1.8);
    expect(moved(dip, false)).toBeLessThan(0.7);
    expect(moved(dip, true)).toBeGreaterThan(1.8);
  });

  it('does not set out to pass somebody just as fast on a steep slope', () => {
    const steep = plane({ slope: 35, hard: 0.9, fresh: 0 });
    const wish = (share: number) => {
      const r = racer(straight(400), 35, 200, -600, 20);
      r.pilot.drive(r.s, steep, r.input);
      r.sim.step(DT, r.input);
      const { vel, com, speed } = r.s;
      const v = { x: vel.x * share, y: vel.y * share, z: vel.z * share };
      r.pilot.around(r.s, { com: { x: 200.2, y: com.y, z: com.z + 12 }, vel: v, speed: speed * share, mode: 'ski' } as unknown as SkierState);
      return (r.pilot as unknown as { wish: number }).wish;
    };
    expect(wish(1)).toBe(0);
    expect(wish(0.4)).not.toBe(0);
  });

  it('does not set out to pass somebody who only brakes earlier for the same bend', () => {
    const line = straight(300);
    for (let a = 0.1; a <= 1.2; a += 0.1) line.push(200 + 25 * (1 - Math.cos(a)), -600 + 25 * Math.sin(a));
    const wish = (share: number) => {
      const r = racer(line, 12, 200, -627, 28);
      r.pilot.drive(r.s, plane({ slope: 12, hard: 0.9, fresh: 0 }), r.input);
      const own = r.pilot as unknown as { wish: number; plan: LinePlan };
      const at = Math.round(288 / own.plan.ds);
      const speed = own.plan.v[at] * share;
      r.pilot.around(r.s, { com: { x: 200.2, y: r.s.com.y, z: -612 }, vel: { x: 0, y: 0, z: speed }, speed, mode: 'ski' } as unknown as SkierState);
      expect(r.s.speed - speed).toBeGreaterThan(5);
      return own.wish;
    };
    expect(wish(1)).toBe(0);
    expect(wish(0.4)).not.toBe(0);
  });

  describe('plan', () => {
    const options = (check: number): PlanOptions => ({
      platform: 1.4, jerk: 40, slack: 1.5, cut: 0.25, braking: 0.25, scrub: 0.06, check, top: 45, drag: 0.00104, wind: 0.0029, mu: 0.03, start: 25,
    });
    /** 500 m down the fall line into a bend of 25 m radius. */
    const line = straight(500);
    for (let a = 0.1; a <= 1.2; a += 0.1) line.push(200 + 25 * (1 - Math.cos(a)), -400 + 25 * Math.sin(a));
    const lastX = line[line.length - 2], lastZ = line[line.length - 1];
    for (let i = 1; i < 20; i++) line.push(lastX + Math.sin(1.2) * 4 * i, lastZ + Math.cos(1.2) * 4 * i);

    it('brakes for a bend shortly before it, not half the slope earlier', () => {
      const snow = plane({ slope: 12, hard: 0.9, fresh: 0 });
      const slowing = (check: number) => {
        const p = new LinePlan(line, snow, options(check));
        let top = 0;
        for (let i = 0; i < p.n && i * p.ds < 500; i++) if (p.v[i] > p.v[top]) top = i;
        return 500 - top * p.ds;
      };
      expect(slowing(0)).toBeGreaterThan(300);
      expect(slowing(0.3)).toBeLessThan(200);
    });

    it('does not count on braking over a crest', () => {
      const flat = plane({ slope: 12, hard: 0.9, fresh: 0 });
      const crest = Object.create(flat) as Terrain;
      crest.surface = (x, z, out) => {
        flat.surface(x, z, out);
        out.h += 2.5 * Math.exp(-(((z + 480) / 14) ** 2));
        return out;
      };
      const p = new LinePlan(line, crest, options(0.3));
      const at = (z: number) => Math.round((z + 900) / p.ds);
      expect(p.even[at(-480)]).toBe(0);
      expect(p.even[at(-550)]).toBeGreaterThan(0.2);
    });
  });
});
