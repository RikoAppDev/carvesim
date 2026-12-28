/*
 * The drawn skeleton in the terms of a movement analysis. Joint angles in degrees with 0 = straight, distances in metres.
 * "Forward" is along the skis, "up" is square to the snow unless a value says plumb.
 */
import { L_FORE, L_UPPER } from '../../src/character/dims';
import type { PoseSolver } from '../../src/character/solver';
import type { SkierState } from '../../src/core/types';

type P3 = ArrayLike<number>;
type Pair = [number, number];
const DEG = 180 / Math.PI;
const sub = (a: P3, b: P3) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mid = (a: P3, b: P3) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
const dot = (a: P3, b: P3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len = (a: P3) => Math.sqrt(dot(a, a));
const cross = (a: P3, b: P3) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const angle = (a: P3, b: P3) => Math.acos(Math.max(-1, Math.min(1, dot(a, b) / (len(a) * len(b) || 1)))) * DEG;
const wrap = (a: number) => ((((a + 180) % 360) + 360) % 360) - 180;

export interface Stance {
  t: number;
  speed: number;
  mode: string;
  /** Inclination of the line from the feet to the centre of mass against the snow, to the right. */
  lean: number;
  tuck: number;
  wedge: number;
  /** Left and right: knee and hip bend, shank ahead of the square to its ski, shank out of the plane of the boot. */
  knee: Pair;
  hip: Pair;
  shank: Pair;
  valgus: Pair;
  /** Line from the hips to the neck ahead of the square to the snow, and ahead of the plumb line. */
  trunk: number;
  plumb: number;
  /** The same line to the right of the plumb line. */
  tilt: number;
  /** Right shoulder and right hip above the left one, against the horizon and against the snow. */
  shoulders: number;
  hips: number;
  level: number;
  /** Turn of pelvis and chest to the right of the skis. */
  pelvisYaw: number;
  chestYaw: number;
  /** Right boot ahead of the left one, and distance between the boots across the skis. */
  lead: number;
  width: number;
  /** Centre of mass ahead of the middle of the soles; in plan view its distance from the line between the soles. */
  fore: number;
  off: number;
  /** Share of the way from the left to the right sole at which the centre of mass stands. */
  share: number;
  /** Hips ahead of the ankles; neck above the hips. */
  seat: number;
  back: number;
  /** Height of the hips above the soles. */
  tall: number;
  /** Grip against the middle of the shoulders: ahead, outwards from the middle, and height above the hips. */
  ahead: Pair;
  out: Pair;
  height: Pair;
  apart: number;
  elbow: Pair;
  /** Poles against the plumb line, and tips above the snow. */
  pole: Pair;
  clear: Pair;
  /** Bend of the neck: head back against the chest. Eyes above the horizon and right of the skis. */
  nape: number;
  gaze: number;
  look: number;
  /** Eyes above the slope on which the skier stands. */
  view: number;
  /** Distance of the drawn centre of mass from the one of the physics. */
  error: number;
}

/** Trigonometry of one drawn frame. */
export function measure(q: PoseSolver, s: SkierState, ground: (x: number, z: number) => number, t = s.time): Stance {
  const { N, F, RT, legs, arms, BP, BC, BH } = q, o = q.origin;
  const up = [0, 1, 0], ahead = (p: P3) => dot(p, F), out = (p: P3) => dot(p, RT), high = (p: P3) => dot(p, N);
  const fl = Math.hypot(F[0], F[2]) || 1, flat = [F[0] / fl, 0, F[2] / fl], right = cross(flat, up);
  const hips = mid(legs[0].hip, legs[1].hip), soles = mid(legs[0].foot, legs[1].foot), ankles = mid(legs[0].ankle, legs[1].ankle);
  const spine = sub(q.neck, hips), shoulders = mid(arms[0].shoulder, arms[1].shoulder);
  const g = legs.map((l) => ({ thigh: sub(l.hip, l.knee), shank: sub(l.knee, l.ankle) }));
  const ski = q.skis.map((k) => ({ r: [k.B[0], k.B[1], k.B[2]], u: [k.B[3], k.B[4], k.B[5]], f: [-k.B[6], -k.B[7], -k.B[8]] }));
  const pair = (f: (i: 0 | 1) => number): Pair => [f(0), f(1)];
  const above = (p: P3) => p[1] + o[1] - ground(p[0] + o[0], p[2] + o[2]);
  const yaw = (m: P3) => Math.atan2(-dot([m[6], m[7], m[8]], RT), -dot([m[6], m[7], m[8]], F)) * DEG;
  const tip = (i: 0 | 1) => [0, 1, 2].map((k) => arms[i].grip[k] + arms[i].pole[k] * 1.08);
  const line = (a: P3, b: P3) => { const e = sub(b, a); return Math.atan2(e[1], Math.hypot(e[0], e[2])) * DEG; };
  const com = q.bodyCom, feet = [legs[0].foot, legs[1].foot], base = sub(feet[1], feet[0]), b2 = base[0] ** 2 + base[2] ** 2 || 1;
  const on = ((com[0] - feet[0][0]) * base[0] + (com[2] - feet[0][2]) * base[2]) / b2;
  const at = Math.max(0, Math.min(1, on)), eyes = [-BH[6], -BH[7], -BH[8]];
  const across = sub(arms[1].shoulder, arms[0].shoulder);
  return {
    t, speed: s.speed, mode: s.mode, lean: s.lean * DEG, tuck: s.tuck, wedge: s.wedge,
    knee: pair((i) => angle(g[i].thigh, g[i].shank)),
    hip: pair((i) => angle(spine, g[i].thigh)),
    shank: pair((i) => Math.atan2(dot(g[i].shank, ski[i].f), dot(g[i].shank, ski[i].u)) * DEG),
    valgus: pair((i) => Math.asin((dot(g[i].shank, ski[i].r) / len(g[i].shank)) * (i ? 1 : -1)) * DEG),
    trunk: Math.atan2(ahead(spine), high(spine)) * DEG,
    plumb: Math.atan2(dot(spine, flat), spine[1]) * DEG,
    tilt: Math.atan2(dot(spine, right), spine[1]) * DEG,
    shoulders: line(arms[0].shoulder, arms[1].shoulder),
    hips: line(legs[0].hip, legs[1].hip),
    level: Math.atan2(high(across), Math.hypot(out(across), ahead(across))) * DEG,
    pelvisYaw: yaw(BP), chestYaw: yaw(BC),
    lead: ahead(base), width: out(base),
    fore: ahead(com) - ahead(soles), off: Math.hypot(feet[0][0] + base[0] * at - com[0], feet[0][2] + base[2] * at - com[2]), share: on,
    seat: ahead(hips) - ahead(ankles), back: high(q.neck) - high(hips), tall: high(hips) - high(soles),
    ahead: pair((i) => dot(sub(arms[i].grip, shoulders), q.qF)),
    out: pair((i) => dot(sub(arms[i].grip, shoulders), q.qR) * (i ? 1 : -1)),
    height: pair((i) => high(arms[i].grip) - high(hips)),
    apart: len(sub(arms[0].grip, arms[1].grip)),
    elbow: pair((i) => {
      const d = len(sub(arms[i].wrist, arms[i].shoulder));
      return 180 - Math.acos(Math.max(-1, Math.min(1, (L_UPPER ** 2 + L_FORE ** 2 - d * d) / (2 * L_UPPER * L_FORE)))) * DEG;
    }),
    pole: pair((i) => angle(arms[i].pole, [0, -1, 0])),
    clear: pair((i) => above(tip(i))),
    nape: wrap(Math.atan2(dot([BC[6], BC[7], BC[8]], [BH[3], BH[4], BH[5]]), dot([BC[3], BC[4], BC[5]], [BH[3], BH[4], BH[5]])) * DEG),
    gaze: Math.asin(Math.max(-1, Math.min(1, eyes[1]))) * DEG,
    view: Math.asin(Math.max(-1, Math.min(1, high(eyes)))) * DEG,
    look: Math.atan2(dot(eyes, right), dot(eyes, flat)) * DEG,
    error: q.metrics.comError,
  };
}
