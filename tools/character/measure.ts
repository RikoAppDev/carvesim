/* What the drawn skeleton does, in the terms of a movement analysis. No browser needed. */
import { POLE_LEN } from '../../src/character/dims';
import { B, PoseSolver } from '../../src/character/solver';
import type { Scene } from './scenes';

export const RAD = Math.PI / 180;
type P3 = ArrayLike<number>;
const sub = (a: P3, b: P3) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: P3, b: P3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len = (a: P3) => Math.sqrt(dot(a, a));
const cross = (a: P3, b: P3) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const angle = (a: P3, b: P3) => Math.acos(Math.max(-1, Math.min(1, dot(a, b) / (len(a) * len(b) || 1)))) / RAD;

export interface ArmFrame {
  /** Interior angle of the elbow, degrees; 180 = straight. */
  elbow: number;
  /** Angle between the plane of the arm and the vertical plane along the skis, degrees; NaN for a straight arm. */
  plane: number;
  /** Elbow relative to the line from shoulder to wrist: outward and down, m. */
  out: number;
  down: number;
  /** Hand (middle of the grip) relative to the centre of mass: forward, outward, up, m. */
  hand: [number, number, number];
  /** Hand above the snow, m. */
  height: number;
  /** Pole against the snow, degrees; above 90 the hand is behind the tip. */
  pole: number;
  tip: [number, number, number];
  /** Tip above the snow, m. */
  clear: number;
  /** Twist of the skin between shoulder and elbow and between elbow and wrist, degrees. */
  twist: number;
  roll: number;
  /** Bend of the wrist, degrees. */
  wrist: number;
}
export interface Frame {
  t: number; speed: number; stroke: number; press: number; pitch: number; arms: [ArmFrame, ArmFrame];
  chin: number; hip: number; knee: number; knees: [number, number]; origin: [number, number, number]; shoulder: number[];
}

const bind = PoseSolver.bind();
/** Rotation left between the skins of two bones that share an axis. */
function skinTwist(s: PoseSolver, b0: number, b1: number): number {
  const col = (r: Float64Array, b: number, c: number) => [r[b * 9 + c * 3], r[b * 9 + c * 3 + 1], r[b * 9 + c * 3 + 2]];
  /* trace of S0^T S1 with S = R Rbind^T */
  let tr = 0;
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) {
    tr += dot(col(s.rot, b0, i), col(s.rot, b1, j)) * dot(col(bind.rot, b0, i), col(bind.rot, b1, j));
  }
  return Math.acos(Math.max(-1, Math.min(1, (tr - 1) / 2))) / RAD;
}

export function record(scene: Scene, seconds: number, hz = 60, seed = 3): Frame[] {
  const solver = new PoseSolver(seed), s = scene.state, out: Frame[] = [];
  const priv = solver as unknown as { N: Float64Array; F: Float64Array; RT: Float64Array };
  for (let k = 0; k < seconds * hz; k++) {
    scene.step(1 / hz);
    if (s.lift) solver.follow(s.lift);
    solver.update(s, 1 / hz);
    if (s.mode === 'crash') break;
    const o = solver.origin, { N, F, RT } = priv, ground = (p: P3) => p[1] + o[1] - scene.ground(p[0] + o[0], p[2] + o[2]);
    const arms = solver.arms.map((a, i) => {
      const sg = i ? 1 : -1, up = sub(a.elbow, a.shoulder), fo = sub(a.wrist, a.elbow), n = cross(up, fo);
      const line = sub(a.wrist, a.shoulder), l = len(line), q = dot(up, line) / (l * l), e = up.map((v, c) => v - line[c] * q);
      const tip = [0, 1, 2].map((c) => a.grip[c] + a.pole[c] * POLE_LEN) as [number, number, number];
      const bend = angle(up, fo);
      const knuckles = [-a.handB[6], -a.handB[7], -a.handB[8]];
      return {
        elbow: 180 - bend, plane: bend < 12 ? NaN : Math.min(angle(n, RT), 180 - angle(n, RT)), out: dot(e, RT) * sg, down: -dot(e, N),
        hand: [dot(a.grip, F), dot(a.grip, RT) * sg, dot(a.grip, N)], height: ground(a.grip),
        pole: Math.atan2(-dot(a.pole, N), -dot(a.pole, F)) / RAD, tip: [tip[0] + o[0], tip[1] + o[1], tip[2] + o[2]], clear: ground(tip),
        twist: skinTwist(solver, B.arm0 + i * 9, B.arm1 + i * 9), roll: skinTwist(solver, B.fore0 + i * 9, B.fore1 + i * 9),
        wrist: angle(fo, knuckles),
      } as ArmFrame;
    }) as [ArmFrame, ArmFrame];
    const chin = [0, 1, 2].map((c) => solver.head[c] - solver.BH[3 + c] * 0.02 - solver.BH[6 + c] * 0.08);
    out.push({ t: (k + 1) / hz, speed: s.speed, stroke: s.stroke, press: s.polePlant[0], pitch: solver.metrics.torsoPitch, arms, chin: ground(chin),
      hip: ground(solver.legs[1].hip), knee: ground(solver.legs[1].knee), knees: [...solver.metrics.knee], origin: [o[0], o[1], o[2]],
      shoulder: [dot(solver.arms[1].shoulder, F), ground(solver.arms[1].shoulder)] });
  }
  return out;
}

export interface Push {
  t: number; speed: number; contact: number; cycle: number; drift: number; plant: number; min: number; minAt: number; release: number; plane: number;
  polePlant: number; poleRelease: number; sym: number; pitchPlant: number; pitchMax: number; peak: number; handHip: [number, number]; high: number;
  twist: number; roll: number; wrist: number; turn: number; jolt: number; clear: number; back: number;
}

/** The frames with the sharpest corner of the hand path (above 1 m/s), the hardest jolt and the most twisted sleeve. */
export function worst(rows: Frame[]): string {
  const at = [0, 0, 0, 0, 0], top = [0, 0, 0, 0, 0];
  const hit = (n: number, v: number, t: number) => { if (v > top[n]) { top[n] = v; at[n] = t; } };
  for (let i = 2; i < rows.length; i++) for (const k of [0, 1]) {
    const v0 = sub(rows[i - 1].arms[k].hand, rows[i - 2].arms[k].hand), v1 = sub(rows[i].arms[k].hand, rows[i - 1].arms[k].hand), dt = rows[i].t - rows[i - 1].t;
    if (Math.min(len(v0), len(v1)) / dt > 1) hit(0, angle(v0, v1), rows[i].t);
    hit(1, len(sub(v1, v0)) / dt, rows[i].t);
    hit(2, rows[i].arms[k].twist, rows[i].t);
    hit(3, rows[i].arms[k].roll, rows[i].t);
    hit(4, Math.abs(rows[i].arms[k].elbow - rows[i - 1].arms[k].elbow), rows[i].t);
  }
  return ['corner deg', 'jolt m/s', 'twist deg', 'roll deg', 'elbow deg/frame'].map((n, i) => `${n} ${top[i].toFixed(1)} at ${at[i].toFixed(2)}`).join(' | ');
}

/** Share of the force from which on a pole counts as pressing. */
const PRESS = 0.002;

/** One row for each double-pole push from plant to plant. */
export function pushes(rows: Frame[]): Push[] {
  const plants: number[] = [];
  for (let i = 1; i < rows.length; i++) if (rows[i].press > PRESS && rows[i - 1].press <= PRESS) plants.push(i);
  const out: Push[] = [];
  for (let c = 0; c < plants.length; c++) {
    const a = plants[c], z = plants[c + 1] ?? rows.length;
    let r = a;
    while (r + 1 < z && rows[r + 1].press > PRESS) r++;
    if (r + 1 >= rows.length) break;
    const both = (f: (q: ArmFrame) => number, i: number) => [f(rows[i].arms[0]), f(rows[i].arms[1])];
    const span = (from: number, to: number) => rows.slice(from, to + 1);
    let drift = 0, turn = 0, jolt = 0, peak = 0, minAt = 0, min = 999;
    const top = Math.max(...span(a, r).map((q) => q.press));
    for (let i = a; i <= r; i++) {
      for (const k of [0, 1]) drift = Math.max(drift, len(sub(rows[i].arms[k].tip, rows[a].arms[k].tip)));
      if (rows[i].press === top) peak = (i - a + 0.5) / (r - a + 1);
      const e = Math.min(...both((q) => q.elbow, i));
      if (e < min) { min = e; minAt = (i - a) / (r - a + 1); }
    }
    for (let i = Math.max(2, a - 3); i < z; i++) for (const k of [0, 1]) {
      const v0 = sub(rows[i - 1].arms[k].hand, rows[i - 2].arms[k].hand), v1 = sub(rows[i].arms[k].hand, rows[i - 1].arms[k].hand);
      const dt = rows[i].t - rows[i - 1].t;
      if (Math.min(len(v0), len(v1)) / dt > 1) turn = Math.max(turn, angle(v0, v1));
      jolt = Math.max(jolt, len(sub(v1, v0)) / dt);
    }
    const all = span(a, z - 1), arm = (f: (q: ArmFrame) => number) => Math.max(...all.flatMap((q) => q.arms.map(f)).filter((v) => v === v));
    const past = span(a, r).filter((q) => q.arms[1].hand[0] < 0.02 + (q.shoulder[0] - 0.25));
    out.push({
      t: rows[a].t, speed: rows[a].speed, contact: rows[r].t - rows[a].t, cycle: c + 1 < plants.length ? rows[z].t - rows[a].t : NaN, drift,
      plant: Math.max(...both((q) => q.elbow, a)), min, minAt, release: Math.min(...both((q) => q.elbow, r)),
      plane: Math.max(...span(a, r).flatMap((q) => q.arms.map((m) => m.plane)).filter((v) => v === v)),
      polePlant: rows[a].arms[1].pole, poleRelease: rows[r].arms[1].pole, sym: Math.max(...all.map((q) => Math.abs(q.arms[0].elbow - q.arms[1].elbow))),
      pitchPlant: rows[a].pitch, pitchMax: Math.max(...all.map((q) => q.pitch)), peak,
      handHip: [Math.min(...past.map((q) => q.arms[1].height), rows[r].arms[1].height), rows[r].arms[1].hand[0]],
      high: Math.max(...all.map((q) => q.arms[1].height - q.chin)), twist: arm((q) => q.twist), roll: arm((q) => q.roll), wrist: arm((q) => q.wrist), turn, jolt,
      clear: Math.min(...span(r + 2, z - 3).flatMap((q) => q.arms.map((m) => m.clear)), 9), back: Math.min(...all.map((q) => q.arms[1].hand[0])),
    });
  }
  return out;
}
