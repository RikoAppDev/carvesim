/*
 * Single manoeuvres measured on a plane: jump, plough, straight run. Arguments: jump | wedge | stance | all
 */
import { neutralInput, SkierSim } from '../../src/physics';
import { SEG_STRIDE, type SkierState } from '../../src/core/types';
import type { Terrain } from '../../src/world/terrain';
import { plane, RAD } from './lab';
import { parseArgs } from './world';

const { words, num } = parseArgs(process.argv.slice(2));
const all = !words.length || words[0] === 'all';
const DT = 1 / 60;
const pad = (v: number, d = 2, w = 7) => v.toFixed(d).padStart(w);

/** Lowest point of both running surfaces above the snow, m. */
export function clearance(s: SkierState, t: Terrain): number {
  let m = Infinity;
  for (const k of s.skis) {
    for (let i = 0; i < k.segments.length; i += SEG_STRIDE) m = Math.min(m, k.segments[i + 1] - t.height(k.segments[i], k.segments[i + 2]));
    m = Math.min(m, k.pos.y - t.height(k.pos.x, k.pos.z));
  }
  return m;
}

export function jump(slope: number, v: number, hold: number, how: 'key' | 'hop', assist = 0.7, steer = 0) {
  const t = plane({ slope });
  const sim = new SkierSim(t);
  sim.reset(0, -300, Math.PI, v);
  const input = neutralInput();
  input.assist = assist;
  const s = sim.state;
  for (let i = 0; i < 60; i++) {
    input.steer = steer;
    sim.step(DT, input);
  }
  const nx = 0;
  const cosS = Math.cos(slope * RAD), sinS = Math.sin(slope * RAD);
  const above = () => (s.com.y - t.height(s.com.x, s.com.z)) * cosS + nx;
  const stand = above();
  let up = 0, lift = 0, air = 0, rise = 0, low = Infinity, gMax = 0, off = -1;
  for (let i = 0; i < 300; i++) {
    const time = i * DT;
    input.jump = how === 'key' && time < hold;
    if (how === 'hop') {
      input.pose = { confidence: 1, lean: 0, angulation: 0, flexion: 0.3, torsoPitch: 0.3, wedge: 0, hop: i < 3 } as typeof input.pose;
    }
    sim.step(DT, input);
    lift = Math.max(lift, clearance(s, t));
    if (s.airTime > 0.02 && off < 0) {
      off = time;
      up = s.vel.y * cosS + s.vel.z * sinS;
    }
    air = Math.max(air, s.airTime);
    rise = Math.max(rise, above() - stand);
    low = Math.min(low, above());
    if (off >= 0) gMax = Math.max(gMax, s.g);
    if (s.mode === 'crash') break;
  }
  return { up, lift, air, rise, low, gMax, crash: s.mode === 'crash' ? s.crashReason : '' };
}

if (all || words[0] === 'jump') {
  console.log('jump: slope km/h press |  v up   ski lift   air   com rise  g max');
  for (const [slope, v, hold, how] of [
    [0, 0, 0.1, 'key'], [0, 0, 0.3, 'key'], [0, 0, 0.5, 'key'], [0, 0, 0.8, 'key'], [0, 0, 0, 'hop'],
    [12, 8, 0.1, 'key'], [12, 8, 0.3, 'key'], [12, 8, 0.5, 'key'], [12, 8, 0.8, 'key'], [12, 8, 0, 'hop'],
    [20, 16, 0.1, 'key'], [20, 16, 0.8, 'key'], [20, 25, 0.8, 'key'],
  ] as const) {
    const r = jump(slope, v, hold, how);
    console.log(`${pad(slope, 0, 11)} ${pad(v * 3.6, 0, 4)} ${how === 'hop' ? '  hop' : pad(hold, 1, 5)} | ${pad(r.up, 2, 5)} m/s ${pad(r.lift * 100, 0, 4)} cm ${pad(r.air, 2, 5)} s ${pad(r.rise * 100, 0, 5)} cm ${pad(r.gMax, 1, 5)}  ${r.crash}`);
  }
}

export function plough(slope: number, v: number, wedge: number, seconds: number, hard = 0.35) {
  const t = plane({ slope, hard });
  const sim = new SkierSim(t);
  sim.reset(0, -300, Math.PI, v);
  const input = neutralInput();
  input.assist = 0.7;
  input.wedge = wedge;
  const s = sim.state;
  let stop = NaN, side = 0;
  for (let i = 0; i < seconds * 60; i++) {
    sim.step(DT, input);
    if (Number.isNaN(stop) && s.speed < 0.3) stop = Math.hypot(s.com.x, s.com.z + 300) / Math.cos(slope * RAD);
    if (s.speed > 0.7) side = Math.max(side, Math.abs(Math.atan2(s.vel.x, s.vel.z)) / RAD);
  }
  return { end: s.speed * 3.6, stop, side, crash: s.mode === 'crash' ? s.crashReason : '' };
}

if (all || words[0] === 'wedge') {
  console.log('wedge: slope km/h wedge | end km/h  stop after  course off by');
  for (const [slope, v, w, sec] of [
    [6, 15, 1, 12], [8, 15, 1, 12], [10, 15, 1, 12], [6, 25, 1, 15], [8, 25, 1, 15], [10, 25, 1, 15],
    [6, 15, 0.5, 20], [8, 15, 0.5, 20], [10, 15, 0.5, 20], [10, 25, 0.5, 20], [20, 50, 1, 4], [20, 50, 0.5, 4],
  ]) {
    const r = plough(slope, v / 3.6, w, sec);
    console.log(`${pad(slope, 0, 12)} ${pad(v, 0, 4)} ${pad(w, 1, 5)} | ${pad(r.end, 1)}  ${pad(r.stop, 1)} m  ${pad(r.side, 1)} deg ${r.crash}`);
  }
}

if (all || words[0] === 'stance') {
  console.log('straight run: slope  heading off fall line | lean  edge L  edge R   course change   slip');
  for (const slope of [6, 12, 20]) {
    for (const off of [0, 5, 15, 30, 60]) {
      const t = plane({ slope });
      const sim = new SkierSim(t);
      sim.reset(0, -300, Math.PI + off * RAD, 10);
      const input = neutralInput();
      const s = sim.state;
      const h0 = Math.atan2(s.vel.x, -s.vel.z);
      for (let i = 0; i < 60 * num('t', 2); i++) sim.step(DT, input);
      const h1 = Math.atan2(s.vel.x, -s.vel.z);
      const d = Math.atan2(Math.sin(h1 - h0), Math.cos(h1 - h0));
      console.log(`${pad(slope, 0, 19)} ${pad(off, 0, 6)} ${pad(s.lean / RAD, 1, 21)} ${pad(s.skis[0].edge / RAD, 1)} ${pad(s.skis[1].edge / RAD, 1)} ${pad(d / RAD, 1, 12)} ${pad(s.skid, 2, 12)}  ${s.mode === 'crash' ? s.crashReason : ''}`);
    }
  }
}
