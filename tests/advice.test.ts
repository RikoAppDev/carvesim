import { beforeAll, describe, expect, it, vi } from 'vitest';
import { handPrompt } from '../src/game/offer';
import { stand, type Lens, type Stand } from '../src/motion/figure';
import { advise, Advisor, type Advice, type View } from '../src/motion/framing';
import { FollowWatch, viewShare, type Grey } from '../src/motion/picture';
import { emptyMeasure, LM_STRIDE, measure } from '../src/motion/solve';
import { anyRough, dice, Player, RAD } from './player';

beforeAll(() => {
  vi.stubGlobal('document', { createElement: () => ({}) });
});

const GOOD: View = { light: 120, aspect: 4 / 3, people: 1, follows: false, followed: false };

/** The first advice on the screen of somebody who has just stepped into the picture. */
function first(seed: number, lens: Partial<Lens>, s: Partial<Stand> | null, o: { view?: Partial<View>; hidden?: boolean; whole?: boolean } = {}): Advice {
  const p = new Player(seed, anyRough(dice(seed)), undefined, { tilt: -1.5 * RAD, ...lens });
  const a = new Advisor(), m = emptyMeasure(), v = { ...GOOD, ...o.view };
  let said: Advice = 'nobody';
  for (let t = 0; t < 4; t += 1 / p.rough.rate) {
    let lm: Float32Array | null = null;
    if (s) {
      lm = p.see(stand({ z: 2.7, ...s }));
      if (o.hidden) for (const i of [27, 28, 29, 30, 31, 32]) lm[i * LM_STRIDE + 2] = 0.15;
    }
    said = a.update(lm ? measure(lm, v.aspect, m) : null, v, o.whole ?? true, 1 / p.rough.rate);
    if (said !== 'nobody') return said;
  }
  return said;
}

describe('advice for the place', () => {
  const cases: [string, Advice, Partial<Lens>, Partial<Stand> | null, Parameters<typeof first>[3]?][] = [
    ['screen leans back', 'tilt_front', { tilt: 14 * RAD }, {}],
    ['screen leans back a little', 'tilt_front', { tilt: 7 * RAD }, {}],
    ['screen leans forward', 'tilt_back', { tilt: -9 * RAD }, {}],
    ['camera on a shelf', 'tilt_front', { height: 1.6, tilt: 0 }, {}],
    ['camera on a stool', 'tilt_back', { height: 0.45, tilt: 0 }, {}],
    ['too near', 'back', {}, { z: 1.9 }],
    ['too far', 'closer', {}, { z: 6 }],
    ['too far to the own right', 'left', {}, { x: -1 }],
    ['too far to the own left', 'right', {}, { x: 1 }],
    ['table in front of the feet', 'table', {}, {}, { hidden: true }],
    ['dark room', 'dark', {}, {}, { view: { light: 20 } }],
    ['light into the camera', 'bright', {}, null, { view: { light: 240 } }],
    ['two people', 'two', {}, {}, { view: { people: 2 } }],
    ['camera follows the face', 'follow', {}, {}, { view: { follows: true, followed: true } }],
    ['picture cut to the face', 'follow', { view: 25 * RAD, tilt: 9 * RAD }, {}, { view: { followed: true } }],
  ];
  it.each(cases)('%s: %s', (_, want, lens, s, o) => {
    for (let seed = 1; seed <= 12; seed++) expect(first(seed, lens, s, o)).toBe(want);
  });

  it('is content with somebody in the right place', () => {
    for (let seed = 1; seed <= 12; seed++) expect(first(seed, {}, {})).toBe('ok');
  });

  it('tilts the screen for a small person whose feet are below the picture', () => {
    // What the tracker reports of a height of 1.25 m from 1.6 to 2.3 m, and from 2.5 to 3 m.
    const seen = (noseY: number, ankleY: number, hipY: number, trunk: number, feet: number, fullBody = true) =>
      advise({ confidence: 0.9, x: 0.66, reversed: false, noseY, ankleY, hipY, trunk, feet, fullBody }, GOOD, true);
    expect(seen(0.41, 0.8, 0.69, 0.2, 0.15, false)).toBe('tilt_front');
    expect(seen(0.42, 0.95, 0.69, 0.19, 0.55)).toBe('tilt_front');
    expect(seen(0.43, 0.95, 0.68, 0.18, 0.69)).toBe('tilt_front');
    expect(seen(0.44, 0.88, 0.66, 0.16, 0.61)).toBe('tilt_front');
    expect(seen(0.44, 0.96, 0.68, 0.18, 0.9)).toBe('ok');
    expect(seen(0.45, 0.88, 0.66, 0.16, 0.97)).toBe('ok');
  });

  it('lets dark shoes in after a while, but no feet that are cut off', () => {
    const wait = (ankleY: number, feet: number, noseY = 0.17) => {
      const a = new Advisor();
      for (let t = 0; t < 12; t += 0.04) a.update({ confidence: 0.95, x: 0.66, reversed: false, noseY, ankleY, hipY: 0.52, trunk: 0.27, feet, fullBody: true }, GOOD, true, 0.04);
      return a.advice;
    };
    expect(wait(0.94, 0.67)).toBe('ok');
    expect(wait(0.97, 0.72, 0.29)).toBe('tilt_front');
    expect(wait(0.95, 0.76, 0.32)).toBe('tilt_front');
  });

  it('wants no feet from half a metre further in when there is no room', () => {
    for (let seed = 1; seed <= 12; seed++) {
      expect(first(seed, { tilt: 8 * RAD }, { z: 1.7 }, { whole: false })).toBe('ok');
      expect(first(seed, { tilt: 8 * RAD }, { z: 0.8 }, { whole: false })).not.toBe('ok');
    }
  });
});

describe('the picture itself', () => {
  /** A room with some texture, seen with this view (share of the widest) and moved by some pixels. */
  const room = (w: number, h: number, view: number, dx = 0, dy = 0): Grey => {
    const d = new Uint8Array(w * h);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const u = ((x + dx - w / 2) / h) * view, v = ((y + dy - h / 2) / h) * view;
        d[y * w + x] = 120 + 45 * Math.sin(u * 17 + 1) * Math.cos(v * 13) + 40 * Math.sin(u * 5 - v * 7) + 25 * Math.cos(v * 31 + u * 3);
      }
    return { w, h, d };
  };

  it('tells how much more a tall picture shows', () => {
    expect(viewShare(room(96, 72, 0.72), room(72, 96, 1))).toBeCloseTo(0.72, 1);
    expect(viewShare(room(96, 72, 1), room(72, 96, 1))).toBeCloseTo(1, 1);
  });

  const person = { x0: 0.4, y0: 0.1, x1: 0.6, y1: 1 };
  it('notices a camera that pans or zooms by itself', () => {
    const pan = new FollowWatch(), zoom = new FollowWatch();
    for (let i = 0; i < 12; i++) {
      pan.update(room(96, 72, 1, i * 2), person, true, 0.25);
      zoom.update(room(96, 72, 1 - 0.035 * i), person, true, 0.25);
    }
    expect(pan.followed).toBe(true);
    expect(zoom.followed).toBe(true);
  });

  it('is not misled by somebody who tilts the screen', () => {
    const w = new FollowWatch();
    for (let i = 0; i < 24; i++) w.update(room(96, 72, 1, 0, i * 2), person, true, 0.25);
    expect(w.followed).toBe(false);
  });

  it('is not misled by the player or by one bump of the table', () => {
    const w = new FollowWatch();
    for (let i = 0; i < 60; i++) {
      const g = room(96, 72, 1, i > 20 ? 3 : 0);
      for (let y = 8; y < 72; y++) for (let x = 40; x < 56; x++) g.d[y * 96 + x] = (x * 13 + y * 7 + i * 31) % 255;
      w.update(g, person, true, 0.25);
    }
    expect(w.followed).toBe(false);
  });
});

describe('prompts for a raised hand', () => {
  it('keeps one meaning', () => {
    expect(handPrompt('[E] Nastúpiť: Lanovka', false)).toEqual({ text: '[hand] Nastúpiť', act: 'interact' });
    expect(handPrompt('[E] Preskočiť na zjazdovku [F] Vyzuť lyže', false)).toEqual({ text: '[hand] Preskočiť na zjazdovku', act: 'interact' });
    expect(handPrompt('[F] Obuť lyže', true)).toEqual({ text: '[hand] Obuť lyže', act: 'feet' });
  });

  it('offers nothing that only tires the arm', () => {
    expect(handPrompt('[F] Vyzuť lyže', false)).toEqual({ text: null, act: '' });
    expect(handPrompt(null, false)).toEqual({ text: null, act: '' });
    expect(handPrompt('Hľadám cestu', false)).toEqual({ text: 'Hľadám cestu', act: '' });
  });
});
