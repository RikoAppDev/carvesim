/* States of a person who steps on skis, walks, changes the skis, queues or rides a lift, written directly and without physics. */
import { RAGDOLL_POINTS, type LiftType, type SkierState, type SkiState } from '../../src/core/types';
import { plane } from '../physics/lab';
import type { Scene, SceneOpts } from './scenes';

const RAD = Math.PI / 180;
const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);
const ease = (t: number) => { const u = clamp(t, 0, 1); return u * u * (3 - 2 * u); };
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
const v3 = () => ({ x: 0, y: 0, z: 0 });

const ski = (): SkiState => ({
  pos: v3(), fwd: { x: 0, y: 0, z: -1 }, up: { x: 0, y: 1, z: 0 }, right: { x: 1, y: 0, z: 0 },
  edge: 0, load: 390, slip: 0, flex: 0, contact: true, lifted: false, segments: new Float32Array(0),
});
export const person = (): SkierState => ({
  time: 0, mode: 'idle', com: v3(), vel: v3(), speed: 0, heading: 0, skis: [ski(), ski()],
  lean: 0, angulation: 0, flexion: [0.2, 0.2], foreAft: 0, counter: 0, tuck: 0, wedge: 0, g: 1, airTime: 0, curvature: 0, skid: 0,
  forces: { gravity: v3(), snowNormal: v3(), snowLateral: v3(), friction: v3(), drag: v3() },
  polePlant: [0, 0], stroke: -1, spring: 0, gait: { kind: 'none', phase: 0, side: 0, speed: 0 }, carry: 0,
  ragdoll: new Float32Array(RAGDOLL_POINTS * 3), crashReason: '',
});

interface Foot { x: number; z: number; h: number; lift: number; edge: number; pitch: number }
type Frame = Pick<SkiState, 'pos' | 'fwd' | 'up' | 'right'>;
type Land = ReturnType<typeof plane>;

const n = { h: 0, nx: 0, ny: 1, nz: 0 };

/** Frame of a sole or ski on the slope: heading in plan view, edge to the right side down, toe lifted by `pitch`. */
function lay(o: Frame, t: Land, p: Foot): void {
  t.surface(p.x, p.z, n);
  const s = Math.sin(p.h), c = -Math.cos(p.h), y = -(s * n.nx + c * n.nz) / n.ny, l = 1 / Math.sqrt(1 + y * y);
  const f = [s * l, y * l, c * l], u = [n.nx, n.ny, n.nz];
  const r = [f[1] * u[2] - f[2] * u[1], f[2] * u[0] - f[0] * u[2], f[0] * u[1] - f[1] * u[0]];
  const ce = Math.cos(p.edge), se = Math.sin(p.edge), cp = Math.cos(p.pitch), sp = Math.sin(p.pitch);
  const u1 = u.map((v, i) => v * ce + r[i] * se), r1 = r.map((v, i) => v * ce - u[i] * se);
  const f2 = f.map((v, i) => v * cp + u1[i] * sp), u2 = u1.map((v, i) => v * cp - f[i] * sp);
  o.pos.x = p.x; o.pos.y = n.h + p.lift; o.pos.z = p.z;
  o.fwd.x = f2[0]; o.fwd.y = f2[1]; o.fwd.z = f2[2];
  o.up.x = u2[0]; o.up.y = u2[1]; o.up.z = u2[2];
  o.right.x = r1[0]; o.right.y = r1[1]; o.right.z = r1[2];
}

/** Climb per metre towards a heading, and the slope of the snow to the right of it. */
function grades(t: Land, x: number, z: number, h: number): [number, number] {
  t.surface(x, z, n);
  return [-(n.nx * Math.sin(h) - n.nz * Math.cos(h)) / n.ny, -(n.nx * Math.cos(h) + n.nz * Math.sin(h)) / n.ny];
}

export interface GaitOpts extends SceneOpts {
  /** Degrees from the way straight up the slope, clockwise. */
  heading?: number;
  /** Direction of steps to the side: -1 left, 1 right. */
  side?: number;
}

/** Stepping on skis: one foot after the other goes to the next place, the body follows over the foot that stands. */
export function stepping(kind: 'side' | 'herringbone' | 'back' | 'turn' | 'none', o: GaitOpts): Scene {
  const t = plane({ slope: o.slope ?? 0, hard: 0.6 }), s = person(), h0 = (o.heading ?? 0) * RAD, start = 0.6;
  const g = { x: 200, z: -500, h: h0 };
  const feet: Foot[] = [0, 1].map(() => ({ x: 0, z: 0, h: h0, lift: 0, edge: 0, pitch: 0 }));
  const from: Foot = { ...feet[0] }, to: Foot = { ...feet[0] };
  const rise = Math.asin(clamp(Math.sin((o.slope ?? 0) * RAD) * Math.cos(h0), -1, 1)) / RAD;
  const open = kind === 'herringbone' || rise > 4 ? Math.min(42, 8 + 1.7 * rise) * RAD : 0, wide = 0.3 + 0.62 * Math.sin(open);
  const half = { side: 0.5, turn: 0.25, herringbone: 0.44 + 0.006 * rise, back: 0.46, none: 1 }[kind];
  const speed = { side: 0.35, turn: 0, herringbone: clamp(0.86 - 0.03 * rise, 0.2, 0.75), back: -0.36, none: 0 }[kind];
  const side = o.side ?? 1;
  const goal = (i: number, q: Foot) => {
    const e = i ? 1 : -1;
    q.x = g.x + Math.cos(g.h) * e * wide * 0.5;
    q.z = g.z + Math.sin(g.h) * e * wide * 0.5;
    q.h = g.h + e * open;
  };
  const write = () => {
    let sx = 0, sy = 0, sz = 0;
    for (let i = 0; i < 2; i++) {
      const p = feet[i], k = s.skis[i], w = i ? share : 1 - share;
      const across = Math.atan(grades(t, p.x, p.z, p.h)[1]);
      p.edge = across + Math.sign(across) * 9 * RAD * clamp(Math.abs(across) / 0.09, 0, 1) - (i ? 1 : -1) * 0.35 * open;
      p.edge = -p.edge;
      lay(k, t, p);
      k.edge = -p.edge;
      k.lifted = p.lift > 0.006;
      k.contact = !k.lifted;
      sx += p.x * w; sz += p.z * w; sy += t.height(p.x, p.z) * w;
    }
    return [sx, sy + 0.96 - 0.5 * Math.max(feet[0].lift, feet[1].lift), sz];
  };
  let time = 0, u = 1, foot = side > 0 ? 0 : 1, second = false, share = 0.5;
  for (let i = 0; i < 2; i++) { goal(i, to); Object.assign(feet[i], to); }
  const c0 = write();
  s.com.x = c0[0]; s.com.y = c0[1]; s.com.z = c0[2];
  const v = [0, 0, 0];
  return {
    state: s, heading: h0, ground: (x, z) => t.height(x, z),
    step(dt) {
      time += dt;
      s.time += dt;
      const go = kind !== 'none' && time > start && (time < start + (o.half ?? 1e9) || u < 1 || second);
      if (go) {
        u += dt / half;
        if (u >= 1) {
          feet[foot].lift = 0;
          foot = 1 - foot;
          u = u > 1.5 ? 0 : u - 1;
          if (kind === 'herringbone' || kind === 'back' || !second) {
            if (kind === 'side') {
              g.x += Math.cos(g.h) * side * speed;
              g.z += Math.sin(g.h) * side * speed;
            } else if (kind === 'turn') g.h += side * 27 * RAD;
            else {
              g.x += Math.sin(g.h) * speed * half;
              g.z -= Math.cos(g.h) * speed * half;
            }
          }
          second = !second && kind !== 'herringbone' && kind !== 'back';
          Object.assign(from, feet[foot]);
          goal(foot, to);
        }
        const p = feet[foot], a = ease((u - 0.18) / 0.68);
        p.x = from.x + (to.x - from.x) * a;
        p.z = from.z + (to.z - from.z) * a;
        p.h = from.h + wrap(to.h - from.h) * a;
        p.lift = 0.07 * Math.sin(Math.PI * clamp((u - 0.12) / 0.78, 0, 1));
      }
      s.gait.kind = go ? kind : 'none';
      s.gait.phase = go ? (foot ? 0.5 : 0) + 0.5 * Math.min(0.9999, u) : 0;
      s.gait.side = go && (kind === 'side' || kind === 'turn') ? side : 0;
      s.gait.speed = go ? Math.abs(speed) : 0;
      s.mode = go ? 'ski' : 'idle';
      share += ((!go || u > 0.86 ? 0.5 : foot ? 0.04 : 0.96) - share) * Math.min(1, dt / 0.08);
      const c = write(), q = [s.com.x, s.com.y, s.com.z];
      for (let k = 0; k < 3; k++) {
        v[k] += clamp(81 * (c[k] - q[k]) - 18 * v[k], -9, 9) * dt;
        q[k] += v[k] * dt;
      }
      s.com.x = q[0]; s.com.y = q[1]; s.com.z = q[2];
      s.vel.x = v[0]; s.vel.y = v[1]; s.vel.z = v[2];
      s.speed = Math.hypot(...v);
      s.heading = g.h;
      s.flexion[0] = s.flexion[1] = 0.2;
    },
  };
}

const stand = (t: Land, x: number, z: number, h: number, i: number): Foot => {
  const e = i ? 1 : -1;
  return { x: x + Math.cos(h) * 0.1 * e, z: z + Math.sin(h) * 0.1 * e, h: h + 0.09 * e, lift: 0, edge: 0, pitch: 0 };
};

/** On foot with the skis on the shoulder: `speed` m/s along `heading`, negative backwards; stands for the first half second. */
export function walking(o: GaitOpts): Scene {
  const t = plane({ slope: o.slope ?? 0, hard: 0.6 }), s = person(), h = (o.heading ?? 0) * RAD, v = o.speed ?? 1.2, way = Math.sign(v) || 1;
  const x0 = 200, z0 = -500, [climb] = grades(t, x0, z0, h), step = clamp(0.4 + 0.2 * Math.abs(v) - 0.12 * Math.abs(climb), 0.45, 0.68);
  const T = v ? step / Math.abs(v) : 1;
  let time = 0;
  const dir = [Math.sin(h) * way, -Math.cos(h) * way], write = () => {
    const w = v ? Math.max(0, time - 0.5) : 0, c = w / T, half = Math.floor(c), u = c - half, on = v ? clamp((time - 0.3) / 0.5, 0, 1) : 0;
    const at = c * step, sway = ease(on);
    for (let i = 0; i < 2; i++) {
      const print = (k: number) => (k < 0 ? 0 : (k + 1.48) * step);
      const mine = half % 2 === i, k = mine ? half : half - 1, sw = mine ? clamp((u - 0.08) / 0.8, 0, 1) : 1;
      const a = print(k - 2), b = print(k), e = sw * sw * sw * (sw * (sw * 6 - 15) + 10), d = a + (b - a) * e;
      const p = stand(t, x0 + dir[0] * d, z0 + dir[1] * d, h, i), k0 = s.skis[i], roll = way < 0 ? 0 : Math.min(1, (b - a) / 0.7);
      p.lift = Math.sin(Math.PI * sw) * (0.035 + 0.055 * Math.min(1, (b - a) / 0.6)) * (sw < 1 ? 1 : 0);
      p.pitch = sw > 0 && sw < 1 ? roll * (sw < 0.5 ? -0.42 * Math.sin(2 * Math.PI * sw) : 0.24 * Math.sin(Math.PI * (2 * sw - 1))) : 0;
      /* soles are kicked in a little flatter than a steep slope */
      p.pitch -= Math.atan(climb * way) * way * 0.6 * clamp((Math.abs(climb) - 0.35) / 0.25, 0, 1);
      lay(k0, t, p);
      k0.edge = 0;
      k0.lifted = sw > 0 && sw < 1;
      k0.contact = !k0.lifted;
    }
    const phase = (c / 2) % 1, q = 0.018 * sway * Math.sin(phase * 2 * Math.PI);
    s.com.x = x0 + dir[0] * at + Math.cos(h) * q;
    s.com.z = z0 + dir[1] * at + Math.sin(h) * q;
    s.com.y = t.height(x0 + dir[0] * at, z0 + dir[1] * at) - 0.012 - 0.4 * Math.min(0.7, Math.abs(climb)) * (0.3 + 0.7 * sway) + 0.95
      - 0.016 * sway * Math.cos(4 * Math.PI * phase);
    s.vel.x = w ? dir[0] * Math.abs(v) : 0; s.vel.z = w ? dir[1] * Math.abs(v) : 0; s.vel.y = w ? climb * v : 0;
    s.speed = w ? Math.abs(v) : 0;
    s.heading = h;
    s.mode = 'walk';
    s.carry = 1;
    s.gait.kind = 'walk';
    s.gait.phase = phase;
    s.gait.speed = w ? v : 0;
  };
  write();
  return { state: s, heading: h, ground: (x, z) => t.height(x, z), step(dt) { time += dt; s.time += dt; write(); } };
}

/** Takes the skis off and onto the shoulder, stands, lays them down and steps into the bindings again. */
export function changing(o: GaitOpts): Scene {
  const t = plane({ slope: o.slope ?? 0, hard: 0.6 }), s = person(), h = (o.heading ?? 90) * RAD, x0 = 200, z0 = -500;
  const uphill = grades(t, x0, z0, h)[1] >= 0 ? 1 : -1, r = [Math.cos(h) * uphill, Math.sin(h) * uphill];
  const onSkis = [0, 1].map((i): Foot => {
    const e = (i ? 0.15 : -0.15) * uphill, x = x0 + r[0] * e, z = z0 + r[1] * e;
    return { x, z, h, lift: 0, edge: -Math.atan(grades(t, x, z, h)[1]) * 1.2, pitch: 0 };
  });
  const beside = [0, 1].map((i) => stand(t, x0 + r[0] * 0.36, z0 + r[1] * 0.36, h, i));
  const com = (p: Foot[], tall: number) => {
    const x = (p[0].x + p[1].x) / 2, z = (p[0].z + p[1].z) / 2;
    return [x, t.height(x, z) + tall, z];
  };
  const A = com(onSkis, 0.95), B = com(beside, 0.93), laid = [ski(), ski()] as [Frame, Frame];
  for (let k = 0; k < 2; k++) lay(laid[k], t, onSkis[k]);
  s.laid = laid;
  const only = o.side ?? 0;
  let time = 0;
  const write = () => {
    /* 1 s on the skis, 2.6 s taking, 1.2 s standing, 2.8 s putting, 1 s on the skis */
    const q = only < 0 ? time + 4 : time, taking = q < 4.2, c = taking ? clamp((q - 1) / 2.6, 0, 1) : clamp((q - 4.8) / 2.8, 0, 1);
    const first = taking ? 0.18 : 0.46;
    const dip = taking ? ease((c - 0.56) / 0.17) * (1 - ease((c - 0.76) / 0.2)) : ease(c / 0.17) * (1 - ease((c - 0.24) / 0.2));
    const body = ease((c - first + 0.04) / 0.44), b = taking ? body : 1 - body;
    const lead = taking === uphill > 0 ? 1 : 0;
    s.com.x = A[0] + (B[0] - A[0]) * b;
    s.com.y = A[1] + (B[1] - A[1]) * b - 0.2 * dip;
    s.com.z = A[2] + (B[2] - A[2]) * b;
    s.carry = taking ? c : 1 - c;
    s.mode = s.carry > 0 ? 'walk' : 'idle';
    s.gait.kind = s.carry > 0 ? 'walk' : 'none';
    s.heading = h;
    for (let k = 0; k < 2; k++) {
      const w = clamp((c - (k === lead ? first : first + 0.2)) / 0.19, 0, 1), e = taking ? ease(w) : 1 - ease(w), p = onSkis[k], z = beside[k];
      lay(s.skis[k], t, { x: p.x + (z.x - p.x) * e, z: p.z + (z.z - p.z) * e, h: p.h + (z.h - p.h) * e, lift: Math.sin(Math.PI * w) * 0.12, edge: p.edge * (1 - e), pitch: 0 });
      s.skis[k].lifted = w > 0 && w < 1;
      s.skis[k].contact = !s.skis[k].lifted;
      s.flexion[k] = clamp(0.2 + 0.55 * dip, 0, 1);
    }
  };
  write();
  return { state: s, heading: h, ground: (x, z) => t.height(x, z), step(dt) { time += dt; s.time += dt; write(); } };
}

/** In line: stands, moves up by a few short steps, waits, looks back for the chair; `side` 1 = the looks back. */
export function queueing(o: GaitOpts): Scene {
  const t = plane({ slope: 0, hard: 0.6 }), s = person(), h = 0, x = 200, z0 = -500;
  let time = 0, d = 0, v = 0, stepped = 0;
  s.lift = { kind: 'chair_lift', phase: 'queue', seat: null, sit: 0, bar: 0, look: 0 };
  const write = () => {
    for (let i = 0; i < 2; i++) {
      const e = i ? 1 : -1;
      lay(s.skis[i], t, { x: x + 0.115 * e, z: z0 - d - 0.05 * e, h, lift: 0, edge: 0, pitch: 0 });
    }
    s.com.x = x; s.com.z = z0 - d - 0.045; s.com.y = t.height(x, z0) + 0.975;
    s.vel.z = -v;
    s.speed = v;
    s.mode = v > 0.05 ? 'ski' : 'idle';
    s.gait.phase = stepped;
    s.gait.speed = v;
    s.lift!.look = (o.side ?? 0) && time % 6 > 3 ? -(o.side ?? 0) : 0;
  };
  write();
  return {
    state: s, heading: h, ground: (a, b) => t.height(a, b),
    step(dt) {
      time += dt;
      s.time += dt;
      const go = (o.speed ?? 0) > 0 && time % 5 > 1 && time % 5 < 3.4 ? o.speed! : 0;
      v += clamp(go - v, -1.4 * dt, 1.4 * dt);
      d += v * dt;
      stepped = (stepped + (v * dt) / 0.7) % 1;
      write();
    },
  };
}

/** From the loading line onto the carrier, a ride, and down onto the snow again. */
export function riding(kind: LiftType, o: GaitOpts): Scene {
  const t = plane({ slope: 0, hard: 0.6 }), s = person(), x = 200, z0 = -500, foot = kind === 'gondola' || kind === 'cable_car';
  /* a bar or a belt pulls the skis over the snow */
  const tow = kind === 'drag_lift' ? 0.9 : kind === 'magic_carpet' ? 0 : -1, high = foot ? 0.05 : tow < 0 ? 0.48 : tow;
  const m = new Float32Array(16);
  let time = 0, d = 0;
  s.lift = { kind, phase: 'board', seat: null, sit: 0, bar: 0, look: 0, stem: o.side ? 0.3 * o.side : 0 };
  s.carry = foot ? 1 : 0;
  const write = () => {
    /* 1.5 s on the line, sits down in 0.7 s, bar down, 4 s of ride, bar up, stands up at the top */
    const l = s.lift!, on = time > 1.5 && time < 9.2, v = time > 1.5 ? 1 : 0;
    l.phase = !on ? (time < 1.5 ? 'board' : 'exit') : 'ride';
    l.sit = foot || tow >= 0 ? 0 : ease((time - 1.5) / 0.7) * (1 - ease((time - 8.4) / 0.8));
    l.bar = foot || tow >= 0 ? 0 : ease((time - 3.2) / 1.2) * (1 - ease((time - 6.6) / 1.2));
    l.look = time < 1.4 && !foot ? -1 : 0;
    const y = t.height(x, z0) + high + (tow >= 0 ? 0 : 1.6 * ease((time - 1.9) / 2) * (1 - ease((time - 6.4) / 2)));
    for (let i = 0; i < 16; i++) m[i] = i % 5 === 0 ? 1 : 0;
    m[12] = x; m[13] = y; m[14] = z0 - d;
    l.seat = on ? m : null;
    for (let i = 0; i < 2; i++) {
      const e = i ? 1 : -1;
      lay(s.skis[i], t, { x: x + 0.115 * e, z: z0 - d - 0.05 * e, h: 0, lift: 0, edge: 0, pitch: 0 });
    }
    const stood = tow >= 0 ? tow : foot ? 0 : 0.48;
    s.com.x = x; s.com.z = z0 - d - (on ? 0 : 0.045);
    s.com.y = on ? y + 0.975 - stood + (0.35 - 0.975 + stood) * l.sit : t.height(x, z0) + 0.975;
    s.vel.z = -v; s.speed = v;
    s.mode = on ? 'lift' : v > 0.05 ? 'ski' : 'idle';
  };
  write();
  return {
    state: s, heading: 0, ground: (a, b) => t.height(a, b),
    step(dt) {
      time += dt;
      s.time += dt;
      d += time > 1.5 ? dt : 0;
      write();
    },
  };
}
