import { describe, expect, it } from 'vitest';
import { CLEARS, Conduct, change, dropOf, HARD, harm, judge, safeSpeed, Scene, type Party, type Place } from '../src/game/conduct';
import { translate } from '../src/ui/i18n';

const km = (v: number) => v / 3.6;

/** Slope of 14 degrees that falls towards +z, 40 m wide, open view, two others around. */
const PISTE: Place = { gx: 0, gz: 1, slope: 14, width: 40, crowd: 2, sight: 120 };

/** Somebody at (x, z) who skis at `v` km/h, `turn` degrees from the fall line; positive is towards +x. */
function skier(x: number, z: number, v: number, turn = 0, more: Partial<Party> = {}): Party {
  const a = (turn * Math.PI) / 180;
  return { x, y: -z * 0.25, z, vx: Math.sin(a) * km(v), vz: Math.cos(a) * km(v), under: 30, stood: v < 2 ? 20 : 0, down: false, ...more };
}

describe('who had to give way', () => {
  it('blames the player who runs into somebody from behind', () => {
    expect(judge(skier(0, 0, 38), skier(0.3, 1, 18), PISTE)).toEqual({ fault: 'first', rule: 3 });
  });

  it('does not blame the player who is hit from behind', () => {
    expect(judge(skier(0, 1, 18), skier(0.2, 0, 38), PISTE)).toEqual({ fault: 'second', rule: 3 });
  });

  it('is the same from both sides', () => {
    const cases: [Party, Party][] = [
      [skier(0, 0, 40), skier(0.4, 1, 20)],
      [skier(0, 0, 30, 50), skier(2, 2.5, 30, -50)],
      [skier(0, 0, 45), skier(0, 1, 0)],
      [skier(0, 0, 8, 80, { under: 1 }), skier(0, -2, 35)],
    ];
    const other = { first: 'second', second: 'first', both: 'both', none: 'none' } as const;
    for (const [a, b] of cases) {
      const v = judge(a, b, PISTE);
      expect(judge(b, a, PISTE)).toEqual({ fault: other[v.fault], rule: v.rule });
    }
  });

  it('gives way to the one below where tracks cross', () => {
    expect(judge(skier(-1, 0, 32, 45), skier(1, 2.2, 32, -60), PISTE)).toMatchObject({ fault: 'first', rule: 3 });
    expect(judge(skier(-1, 2.2, 32, 45), skier(1, 0, 32, -60), PISTE)).toMatchObject({ fault: 'second', rule: 3 });
  });

  it('calls a pass with too little room overtaking', () => {
    expect(judge(skier(1.3, 0.2, 36), skier(0, 0.8, 22), PISTE)).toEqual({ fault: 'first', rule: 4 });
  });

  it('names the speed when it was too high for a busy place', () => {
    const busy = { ...PISTE, crowd: 14, width: 18, sight: 60 };
    expect(safeSpeed(busy)).toBeLessThan(km(40));
    expect(judge(skier(0, 0, 65), skier(0.3, 1, 18), busy)).toEqual({ fault: 'first', rule: 2 });
  });

  it('blames whoever sets off without looking uphill', () => {
    const start = skier(0, 2, 9, 70, { under: 1.2 });
    expect(judge(start, skier(0, 0, 34), PISTE)).toEqual({ fault: 'first', rule: 5 });
    expect(judge(skier(0, 0, 34), start, PISTE)).toEqual({ fault: 'second', rule: 5 });
  });

  it('blames whoever hits a person who stands in full view', () => {
    expect(judge(skier(0, 0, 30), skier(0, 1, 0), PISTE)).toEqual({ fault: 'first', rule: 3 });
  });

  it('blames whoever stands where nobody can see them', () => {
    const blind = { ...PISTE, sight: 8 };
    expect(judge(skier(0, 1, 0), skier(0, 0, 18.5), blind)).toEqual({ fault: 'first', rule: 6 });
    // Somebody who comes over the edge faster than their view allows shares it.
    expect(judge(skier(0, 1, 0), skier(0, 0, 60), blind)).toEqual({ fault: 'both', rule: 6 });
    // A person who has just fallen there did not choose the place.
    expect(judge(skier(0, 0, 25), skier(0, 1, 0, 0, { down: true, stood: 1 }), blind).fault).toBe('first');
  });
});

describe('the record of the day', () => {
  it('warns first and takes the lift pass the second time', () => {
    const c = new Conduct();
    expect(c.record('collision', 3, km(30), 'light')).toBe('warning');
    expect(c.record('collision', 3, km(30), 'hurt')).toBe('withdrawn');
    expect(c.record('near', 3, km(30))).toBe('none');
    expect(c.entries).toHaveLength(2);
  });

  it('lets two near misses pass with a note and counts three within five minutes', () => {
    const c = new Conduct();
    expect([1, 2, 3].map(() => c.record('near', 4, km(30)))).toEqual(['note', 'note', 'warning']);
    expect([1, 2].map(() => c.record('near', 4, km(30)))).toEqual(['note', 'note']);
    const slow = new Conduct();
    for (let i = 0; i < 5; i++) {
      expect(slow.record('near', 4, km(30))).toBe('note');
      slow.update(200, true);
    }
  });

  it('clears a warning after ten minutes of careful skiing, not of standing about', () => {
    const c = new Conduct();
    c.record('collision', 3, km(30));
    for (let t = 0; t < CLEARS; t++) expect(c.update(1, false)).toBe(false);
    expect(c.standing).toBe('warned');
    let after = 0;
    while (!c.update(1, true)) after++;
    expect(after + 1).toBe(600);
    expect(c.standing).toBe('clear');
    expect(c.record('collision', 3, km(30))).toBe('warning');
  });

  it('starts the ten minutes again after a near miss', () => {
    const c = new Conduct();
    c.record('collision', 3, km(30));
    c.update(590, true);
    c.record('near', 4, km(30));
    expect(c.update(20, true)).toBe(false);
    expect(c.standing).toBe('warned');
  });

  it('only gives a hint to somebody who stands in a bad place', () => {
    const c = new Conduct();
    for (let i = 0; i < 9; i++) expect(c.record('blind', 6, 0)).toBe('note');
    expect(c.standing).toBe('clear');
  });
});

describe('the place of an accident', () => {
  it('lets the player go when help is there', () => {
    const s = new Scene(0, 0, 'hurt');
    expect(s.update(0.1, 2, 5, true, 6)).toBe('stay');
    expect(s.update(0.1, 2, 9, false, 0)).toBe('stay');
    expect(s.update(0.1, 2, 9, false, 0)).toBe('wait');
    s.helped = true;
    expect(s.update(0.1, 2, 9, false, 0)).toBe('free');
  });

  it('calls the player back and takes skiing away for leaving', () => {
    const s = new Scene(0, 0, 'hurt');
    s.update(0.1, 0, 5, false, 0);
    expect(s.update(0.1, 0, 20, false, 5)).toBe('stay');
    expect(s.update(0.1, 0, 40, false, 8)).toBe('return');
    expect(s.update(0.1, 0, 20, false, 5)).toBe('stay');
    expect(s.update(0.1, 0, 56, false, 8)).toBe('left');
  });

  it('starts where the slide of the player ends', () => {
    const s = new Scene(0, 0, 'badly');
    for (let z = 0; z < 80; z += 4) expect(s.update(0.2, 0, z, true, 10)).toBe('stay');
    s.update(0.1, 0, 80, false, 0);
    expect(s.update(0.1, 0, 80, false, 0)).toBe('wait');
    expect(s.update(0.1, 0, 106, false, 6)).toBe('left');
  });
});

it('ranks the harm by the change of velocity', () => {
  expect([10, 22, 35, 70].map((v) => harm(change(km(v))))).toEqual(['light', 'light', 'hurt', 'badly']);
  expect(harm(change(2))).toBe('none');
  // The shock test of ski helmets lets the head form drop 1.5 m.
  expect(dropOf(HARD)).toBeCloseTo(1.5, 2);
});

it('has every text of the rules in Slovak and English', () => {
  const keys = ['too_near', 'bumped', 'collided', 'was_hit', 'was_near', 'warned', 'cleared', 'withdrawn', 'left_scene', 'they_are_fine', 'help_is_there', 'duty_stay', 'duty_return', 'duty_wait', 'duty_check', 'stands_blind', 'stands_narrow', 'day_over', 'day_over_text', 'hard_hit', 'hard_hit_text', 'go_on', 'taken_down', 'did_near', 'did_collision', 'did_left', 'harm_light', 'harm_hurt', 'harm_badly', 'rules', 'rules_help'];
  for (const r of [1, 2, 3, 4, 5, 6, 9, 10]) keys.push(`rule_${r}`, `rule_${r}_note`, `rule_${r}_avoid`);
  for (const k of keys) {
    const [sk, en] = [translate(k, 'sk'), translate(k, 'en')];
    expect(sk, k).not.toBe(k);
    expect(en, k).not.toBe(k);
    expect(sk, k).not.toBe(en);
  }
});
