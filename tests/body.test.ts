import { describe, expect, it } from 'vitest';
import type { GaitOpts } from '../tools/character/gait';
import { pushes, record, type ArmFrame, type Frame } from '../tools/character/measure';
import { SCENES } from '../tools/character/scenes';
import { jolt, watch, type Look } from '../tools/character/watch';

/* Joint angles in degrees with 180 = straight, distances in metres. Everything is measured on the drawn skeleton. */
const HANDS = [0, 1], BOOTS = [2, 3], PELVIS = 5;
const film = (name: string, o: GaitOpts, seconds: number, seed = 3) => watch(SCENES[name](o), seconds, seed);
const arms = (rows: Frame[]): ArmFrame[] => rows.flatMap((r) => r.arms);
const span = (v: number[]) => ({ lo: Math.min(...v), hi: Math.max(...v) });
/** Fastest pole tip, m/s, and the deepest one, m. */
const tips = (rows: Look[]) => {
  let fast = 0, deep = 0;
  for (let i = 1; i < rows.length; i++) for (const k of [0, 1]) {
    fast = Math.max(fast, Math.hypot(...[0, 1, 2].map((c) => rows[i].tips[k][c] - rows[i - 1].tips[k][c])) * 60);
    deep = Math.min(deep, rows[i].clear[k]);
  }
  return { fast, deep };
};

describe('double poling', () => {
  const flat = pushes(record(SCENES.push({}), 8)), [first, ...rest] = flat;

  it('keeps the tips where they were planted', () => {
    for (const slope of [6, 0, -5]) for (const p of pushes(record(SCENES.push({ slope }), 5))) expect(p.drift, `slope ${slope} at ${p.t}`).toBeLessThan(0.03);
  });

  it('plants with bent arms, folds them a little and pushes them through', () => {
    expect(flat.length).toBeGreaterThan(5);
    for (const p of flat) {
      expect(p.plant).toBeGreaterThan(90);
      expect(p.plant).toBeLessThan(120);
      expect(p.min).toBeGreaterThan(65);
      expect(p.min).toBeLessThan(95);
    }
    for (const p of rest) {
      expect(p.release).toBeGreaterThan(150);
      expect(p.release).toBeLessThan(175);
    }
  });

  it('works close to the body, with both arms alike and the force early', () => {
    for (const p of flat) {
      expect(p.plane).toBeLessThan(30);
      expect(p.sym).toBeLessThan(5);
      expect(p.peak).toBeGreaterThan(0.25);
      expect(p.peak).toBeLessThan(0.45);
    }
  });

  it('starts from standing with the trunk and a short way of the arms', () => {
    expect(first.release).toBeLessThan(rest[1].release - 25);
    expect(first.pitchMax - first.pitchPlant).toBeGreaterThan(30);
    expect(first.contact).toBeGreaterThan(rest[0].contact);
  });

  it('gets quicker with speed, and no cycle is like another one', () => {
    for (let i = 1; i < flat.length; i++) expect(flat[i].contact).toBeLessThanOrEqual(flat[i - 1].contact + 0.02);
    expect(rest[rest.length - 1].contact).toBeLessThan(0.45 * first.contact);
    const looks = flat.map((p) => [p.plant, p.min, p.release, p.pitchMax].map((v) => v.toFixed(2)).join());
    expect(new Set(looks).size).toBe(flat.length);
  });

  it('moves the hands without a jerk and the joints within their limits', () => {
    for (const p of flat) {
      expect(p.jolt).toBeLessThan(3.2);
      expect(p.turn).toBeLessThan(45);
      expect(p.twist).toBeLessThan(45);
      expect(p.roll).toBeLessThan(35);
      expect(p.wrist).toBeLessThan(40);
    }
  });
});

describe('arms on the way down', () => {
  const cases: [string, GaitOpts, number][] = [['glide', { slope: 8, speed: 8 }, 4], ['turns', { slope: 14, speed: 12 }, 8], ['jump', { slope: 12, speed: 10 }, 3]];
  it.each(cases)('are carried ahead with loose elbows: %s', (name, o, seconds) => {
    const rows = arms(record(SCENES[name](o), seconds)), elbow = span(rows.map((a) => a.elbow));
    expect(elbow.lo).toBeGreaterThan(60);
    expect(elbow.hi).toBeLessThan(150);
    expect(Math.max(...rows.map((a) => a.twist))).toBeLessThan(55);
    expect(Math.max(...rows.map((a) => a.roll))).toBeLessThan(35);
    const ahead = rows.map((a) => a.hand[0]).sort((a, b) => a - b);
    expect(ahead[ahead.length >> 1]).toBeGreaterThan(0.15);
  });

  it('do not twist in a tuck', () => {
    expect(Math.max(...arms(record(SCENES.tuck({ slope: 12, speed: 14 }), 5)).map((a) => a.roll))).toBeLessThan(40);
  });
});

describe('steps on skis', () => {
  const cases: [string, GaitOpts][] = [['side', { slope: 20, heading: 90, side: -1 }], ['herringbone', { slope: 14 }], ['back', {}], ['turn', {}]];
  it.each(cases)('%s: one foot carries, a pole always stands, nothing jumps', (name, o) => {
    const single = (scene: string, q: GaitOpts) => film(scene, q, 6).filter((r) => r.t > 1.2 && r.lifted[0] !== r.lifted[1]);
    const rows = film(name, o, 6).filter((r) => r.t > 1.2), air = rows.filter((r) => r.lifted[0] !== r.lifted[1]);
    expect(air.length).toBeGreaterThan(60);
    /* the pelvis comes over the boot that carries */
    const off = air.map((r) => (r.lifted[0] ? -r.over[1] : r.over[0]));
    expect(off.reduce((a, b) => a + b, 0) / off.length).toBeLessThan(0.22);
    /* the lifted leg bends more; the scripted herringbone steps too wide for it, the one of the simulation does not */
    const bent = name === 'herringbone' ? single('climb', { ...o, heading: 0 }) : air;
    expect(Math.max(...bent.map((r) => (r.lifted[0] ? r.knees[0] - r.knees[1] : r.knees[1] - r.knees[0])))).toBeGreaterThan(10);
    expect(rows.every((r) => Math.min(...r.clear) < 0.02)).toBe(true);
    expect(jolt(rows, HANDS).v).toBeLessThan(2.2);
    expect(jolt(rows, BOOTS).v).toBeLessThan(1.5);
    expect(tips(rows).fast).toBeLessThan(5);
  });
});

describe('on foot', () => {
  const cases: [string, GaitOpts][] = [['on the flat', {}], ['up 30 degrees', { slope: 30, speed: 0.4 }], ['down 30 degrees', { slope: 30, heading: 180, speed: 0.4 }]];
  it.each(cases)('walks %s over the standing foot, leaning with the slope', (_, o) => {
    const rows = film('walk', o, 6).filter((r) => r.t > 1.2), air = rows.filter((r) => r.lifted[0] !== r.lifted[1]);
    expect(Math.max(...air.map((r) => (r.lifted[0] ? -r.over[1] : r.over[0])))).toBeLessThan(0.15);
    expect(jolt(rows, HANDS).v).toBeLessThan(2);
    expect(jolt(rows, BOOTS).v).toBeLessThan(2.4);
    const lean = rows[rows.length - 1].trunk;
    if (o.slope && !o.heading) expect(lean).toBeGreaterThan(25);
    if (o.heading) expect(lean).toBeLessThan(8);
  });

  /* across the slope either way, in the fall line and between them: the skis lie on another side each time */
  const ways = [0, 45, 60, 90, 120, 180, 225, 240, 270, 300];
  it.each([0, 8, 15, 22])('takes the skis up and puts them down in one flow, slope %i', (slope) => {
    for (const heading of ways) {
      const rows = film('change', { slope, heading }, 9), { fast, deep } = tips(rows.slice(10));
      expect(Math.max(...rows.map((r) => r.trunk)), `trunk, heading ${heading}`).toBeGreaterThan(45);
      expect(jolt(rows, HANDS).v, `hands, heading ${heading}`).toBeLessThan(slope > 15 ? 3.6 : 2.7);
      expect(jolt(rows, BOOTS).v, `boots, heading ${heading}`).toBeLessThan(1);
      expect(fast, `tips, heading ${heading}`).toBeLessThan(slope > 15 ? 25 : 18);
      /* no deeper than up to the basket, a little more on a black slope */
      expect(deep, `depth, heading ${heading}`).toBeGreaterThan(slope > 15 ? -0.16 : -0.095);
    }
  });
});

describe('on lifts and in the line', () => {
  const cases: [string, GaitOpts][] = [['chair', {}], ['cabin', {}], ['drag', {}], ['belt', {}], ['queue', { speed: 0.6 }], ['queue', { speed: 1.5 }]];
  it.each(cases)('%s %o: gets on, rides and gets off without a jump', (name, o) => {
    const rows = film(name, o, 11);
    expect(jolt(rows, HANDS).v).toBeLessThan(1.8);
    expect(jolt(rows, BOOTS).v).toBeLessThan(1.6);
    expect(tips(rows).deep).toBeGreaterThan(-0.07);
  });

  it('sits down and stands up as one movement on skis that stay on the snow', () => {
    const scene = SCENES.chair({}), snow = scene.ground(200, -500), rows = watch(scene, 11);
    const part = (from: number, to: number) => rows.filter((r) => r.t > from && r.t < to), down = part(1.5, 2);
    for (let i = 1; i < down.length; i++) expect(down[i].bones[PELVIS][1]).toBeLessThan(down[i - 1].bones[PELVIS][1] + 0.002);
    expect(down[0].bones[PELVIS][1] - down[down.length - 1].bones[PELVIS][1]).toBeGreaterThan(0.25);
    for (const way of [part(1.5, 2.2), part(8.4, 9.2)]) {
      const trunk = way.map((r) => r.trunk);
      expect(Math.max(...trunk)).toBeGreaterThan(Math.max(trunk[0], trunk[trunk.length - 1]) + 15);
    }
    for (const r of down.filter((q) => q.t < 1.9)) for (const b of BOOTS) expect(r.bones[b][1] - snow).toBeGreaterThan(0.038);
  });

  it.each(['stand', 'queue', 'chair', 'cabin'])('%s: no two people hold themselves the same way', (name) => {
    const people = Array.from({ length: 12 }, (_, i) => i * 3 + 11).map((seed) => {
      /* hands, boots and chest against the pelvis, once a second */
      const rows = film(name, {}, 6.5, seed).filter((_, i) => i > 180 && i % 60 === 0);
      return rows.flatMap((r) => [0, 1, 2, 3, 4].flatMap((b) => r.bones[b].map((v, c) => v - r.bones[PELVIS][c])));
    });
    for (let i = 0; i < people.length; i++) for (let k = 0; k < i; k++) {
      expect(Math.max(...people[i].map((v, c) => Math.abs(v - people[k][c]))), `${i} and ${k}`).toBeGreaterThan(0.0145);
    }
  });
});
