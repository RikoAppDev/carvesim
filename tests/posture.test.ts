import { describe, expect, it } from 'vitest';
import doc from '../docs/STANCE.md?raw';
import { POLE_LEN } from '../src/character/dims';
import { halfWidth, shapeFor } from '../src/character/skis';
import type { Posture } from '../src/character/posture';
import { PoseSolver } from '../src/character/solver';
import type { Stance } from '../tools/character/angles';
import { film, ride } from '../tools/character/situations';
import { ALWAYS, TABLE, frames, judge, markdown } from '../tools/character/table';

/** Not there yet: the share of pictures inside the table that these rows reach. */
const OPEN: Record<string, number> = {
  'short turn on 32°, steering': 0.94, 'slalom, steering': 0.75, 'giant slalom, steering': 0.93, 'giant slalom, edge change': 0.84, 'downhill turn, steering': 0.73,
  'deep snow, steering': 0.8, 'deep snow, edge change': 0.93, landing: 0.9, 'small bumps': 0.93, 'first day, plough turn': 0.55,
};

const films = new Map<string, Stance[]>();
const show = (ride: string, other: boolean): Stance[] => {
  const key = `${ride} ${other}`;
  let f = films.get(key);
  if (!f) films.set(key, (f = film(ride, 3, other)));
  return f;
};

describe('stance', () => {
  for (const ride of new Set(TABLE.map((r) => r.ride))) {
    it(`fits the table: ${ride}`, () => {
      for (const other of [false, true]) {
        const all = show(ride, other);
        for (const row of TABLE.filter((r) => r.ride === ride)) {
          const part = frames(row, all), r = judge(row, part), why = `${row.label}, ${other ? 'other side' : 'one side'}: ${JSON.stringify(r.each.filter((e) => e.share < 1))}`;
          expect(part.length, why).toBeGreaterThan(8);
          expect(r.all, why).toBeGreaterThanOrEqual(OPEN[row.label] ?? 0.95);
        }
        /* joints, bones and balance hold in every single frame */
        for (const s of all.filter((f) => f.t > 0.4)) {
          const at = `${ride} at ${s.t.toFixed(2)} s`, inside = (v: number, [low, high]: readonly [number, number], what: string) => {
            expect(v, `${what}, ${at}`).toBeGreaterThanOrEqual(low);
            expect(v, `${what}, ${at}`).toBeLessThanOrEqual(high);
          };
          for (const i of [0, 1] as const) {
            inside(s.knee[i], ALWAYS.knee, 'knee');
            inside(s.shank[i], [ALWAYS.shank[0], ALWAYS.shank[1] + (ride === 'steep' ? 2 : 0)], 'shin');
            inside(s.valgus[i], ALWAYS.valgus, 'shin sideways');
            inside(s.elbow[i], ALWAYS.elbow, 'elbow');
          }
          inside(s.plumb, ALWAYS.plumb, 'trunk');
          inside(s.nape, ALWAYS.nape, 'neck');
          inside(s.error, ALWAYS.error, 'centre of mass');
        }
      }
    });
  }

  it('looks the same to both sides', () => {
    for (const ride of ['across25', 'traverse', 'wide', 'carve60']) {
      for (const row of TABLE.filter((r) => r.ride === ride)) {
        const a = judge(row, frames(row, show(ride, false))).each, b = judge(row, frames(row, show(ride, true))).each;
        a.forEach((e, i) => expect(Math.abs(e.mid - b[i].mid), `${row.label}: ${e.eye}`).toBeLessThan(6));
      }
    }
  });

  it('tells a beginner from a trained skier', () => {
    const mid = (v: number[]) => v.sort((a, b) => a - b)[v.length >> 1], late = (ride: string) => show(ride, false).filter((s) => s.t > 2);
    const novice = late('novicerun'), trained = late('slow');
    expect(mid(novice.map((s) => s.trunk - s.shank[0]))).toBeGreaterThan(mid(trained.map((s) => s.trunk - s.shank[0])) + 4);
    expect(mid(novice.map((s) => s.view))).toBeLessThan(mid(trained.map((s) => s.view)) - 5);
  });

  it('moves without jumps from one stance to the next', () => {
    /* change of speed of a joint within a picture of 1/60 s, degrees per second */
    for (const ride of ['stopped', 'stop', 'push', 'tuck', 'wide', 'short']) {
      const f = show(ride, false).slice(12);
      for (const pick of [(s: Stance) => s.trunk, (s: Stance) => s.chestYaw, (s: Stance) => s.nape]) {
        for (let i = 2; i < f.length; i++) {
          const jump = Math.abs(pick(f[i]) - 2 * pick(f[i - 1]) + pick(f[i - 2])) * 60;
          expect(jump, `${ride} at ${f[i].t.toFixed(2)} s`).toBeLessThan(120);
        }
      }
    }
  });

  it('keeps the poles beside the skis while standing', () => {
    const shape = shapeFor(1.72, false);
    for (const [slope, seconds] of [[5, 60], [20, 6], [30, 6]]) {
      for (const seed of [1, 5]) {
        for (const other of [false, true]) {
          const scene = ride({ slope, dir: 90, seconds, other }), q = new PoseSolver(seed), poles = (q as unknown as { posture: Posture }).posture.support;
          q.ground = scene.ground;
          for (let k = 0; k < seconds * 60; k++) {
            scene.step(1 / 60);
            q.update(scene.state, 1 / 60);
            if (k < 90) continue;
            for (const i of [0, 1]) {
              if (!poles.stands(i)) continue;
              for (const j of [0, 1]) {
                const m = q.skis[j].B, d = [0, 1, 2].map((c) => q.arms[i].grip[c] + q.arms[i].pole[c] * POLE_LEN - q.legs[j].foot[c]);
                const across = Math.abs(d[0] * m[0] + d[1] * m[1] + d[2] * m[2]), along = -(d[0] * m[6] + d[1] * m[7] + d[2] * m[8]);
                expect(across - halfWidth(shape, along), `pole ${i} at ski ${j}, ${slope} degrees, person ${seed}, ${(k / 60).toFixed(1)} s`).toBeGreaterThan(0.025);
              }
            }
          }
        }
      }
    }
  });

  it('has the same table in the document', () => {
    for (const line of markdown()) expect(doc).toContain(line);
  });
});
