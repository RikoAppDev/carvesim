import { Euler, Matrix4 } from 'three';
import { finish, type Work } from '../core/slices';
import type { Difficulty, Lift, Piste, Resort } from '../core/types';
import { inCorral, makeCorral, type Corral } from '../lifts/corral';
import type { Envelope } from '../lifts/envelope';
import { inZone, type StationZone } from '../lifts/layout';
import type { Slope } from '../game/ground';
import { CORE_BLEND, treeLine } from '../world/terrain';
import type { Bodies } from './bodies';
import { Geo, MATS, type Mat } from './kit/geo';
import type { Pool } from './kit/pool';
import { fitText, FONT, type SignSheet } from './kit/signs';
import { DISC, type Markers } from './markers';
import { hash, inside } from './plan';

export const PISTE_COLOR: Record<Difficulty, string> = {
  novice: '#1f8a3b', easy: '#1257a8', intermediate: '#c21a1f', advanced: '#17181a', expert: '#17181a', freeride: '#e8a400',
};

const lin = (hex: string, i: number) => Math.pow(parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16) / 255, 2.2);
/** Posts reach this far into the snow. */
const FOOT = -0.6;

/* ---------------------------------------------------------------- shapes */

const TINT: Mat = { ...MATS.paint, snow: 0 };

/** Marker pole, 2 m above the snow: fibreglass rod with a coloured sleeve and a disc for the number. */
export function markerNear(): Geo {
  const g = new Geo(400);
  g.use({ ...MATS.white, snow: 0 }).cyl([0, FOOT, 0], [0, 1.25, 0], 0.02, 0.02, 7, false);
  g.use(TINT).cyl([0, 1.25, 0], [0, 1.95, 0], 0.021, 0.021, 7, false);
  g.use({ ...TINT, style: 200 }).cyl([0, 1.95, 0], [0, 2.2, 0], 0.0225, 0.0225, 7);
  g.use(TINT).cyl([0, 1.55, -0.036], [0, 1.55, 0.036], 0.19, 0.19, 20);
  return g;
}

export function markerFar(): Geo {
  const g = new Geo(40);
  g.use({ ...MATS.white, snow: 0 }).cyl([0, 0, 0], [0, 1.25, 0], 0.024, 0.024, 3, false);
  g.use(TINT).cyl([0, 1.25, 0], [0, 1.95, 0], 0.03, 0.03, 3, false);
  g.use({ ...TINT, style: 200 }).cyl([0, 1.95, 0], [0, 2.2, 0], 0.034, 0.034, 3, false);
  g.use(TINT).face([-0.17, 1.38, 0.032], [0.17, 1.38, 0.032], [0.17, 1.72, 0.032], [-0.17, 1.72, 0.032]);
  g.face([0.17, 1.38, -0.032], [-0.17, 1.38, -0.032], [-0.17, 1.72, -0.032], [0.17, 1.72, -0.032]);
  return g;
}

/** Snow lance: a tilted aluminium mast with a nozzle head, hydrant and hoses. Leans towards -Z. */
export function lance(detail: boolean): Geo {
  const g = new Geo(detail ? 900 : 80);
  const n = detail ? 9 : 4;
  g.use(MATS.galvanised).cyl([0, FOOT, 0], [0, 1.7, 0], 0.075, 0.075, n, false);
  g.use({ ...MATS.white, snow: 0 }).push().move(0, 1.5, 0).rx(-0.3);
  g.cyl([0, -0.9, 0], [0, 8.2, 0], 0.045, 0.034, n, detail);
  g.use(MATS.galvanised).cyl([0, 8.0, 0], [0, 8.65, 0], 0.075, 0.075, n);
  if (detail) {
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      g.cyl([Math.cos(a) * 0.07, 8.45, Math.sin(a) * 0.07], [Math.cos(a) * 0.12, 8.5, Math.sin(a) * 0.12], 0.016, 0.011, 6);
    }
    g.use(MATS.darkSteel).tube([[0.05, -0.8, 0.06], [0.055, 3, 0.05], [0.05, 7.9, 0.03]], 0.016, 5);
  }
  g.pop();
  if (detail) {
    g.use({ ...MATS.yellow, snow: 0.6 }).box(0.55, 0.42, 0.25, 0.5, 1.5, 0.42, 0.04);
    g.use(MATS.machine).box(0.55, 0.72, 0.467, 0.34, 0.42, 0.012);
    g.use(MATS.rubber).tube([[0.32, 0.5, 0.25], [0.18, 0.18, 0.2], [0.1, 0.4, 0.1], [0.06, 0.75, 0.08]], 0.032, 7);
    g.use(MATS.darkSteel).tube([[-0.02, 1.1, 0.05], [0, 1.55, 0.35], [0, 2.1, -0.02]], 0.02, 6);
    g.snowCap(0.55, 1.17, 0.25, 0.48, 0.4, 0.16, 0.03, 3);
  }
  return g;
}

/** Fan gun on a tower: round barrel with inlet guard and nozzle rings; blows towards -Z. */
export function fanGun(detail: boolean): Geo {
  const g = new Geo(detail ? 3000 : 160);
  const n = detail ? 24 : 8;
  g.use(MATS.galvanised).cyl([0, FOOT, 0], [0, 3.0, 0], 0.13, 0.11, detail ? 12 : 5, false);
  g.push().move(0, 3.55, 0).rx(0.32);
  g.use({ ...MATS.yellow, snow: 0.55 });
  const barrel: [number, number][] = [[0.36, -0.85], [0.41, -0.8], [0.43, -0.35], [0.47, 0.3], [0.53, 0.62], [0.56, 0.72]];
  g.push().rx(-Math.PI / 2).lathe(barrel.map(([r, z]) => [r, -z] as [number, number]).reverse(), n);
  // Inner face of the barrel.
  g.use(MATS.machine).lathe([[0.34, 0.84], [0.45, -0.7]], n);
  g.pop();
  if (detail) {
    g.use(MATS.darkSteel);
    for (const r of [0.14, 0.26, 0.38, 0.5]) ring(g, r, 0.76, 0.009);
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      g.cyl([0, 0, 0.76], [Math.cos(a) * 0.54, Math.sin(a) * 0.54, 0.74], 0.007, 0.007, 4, false);
    }
    g.cyl([0, 0, -0.35], [0, 0, 0.5], 0.17, 0.17, 14);
    for (let i = 0; i < 7; i++) {
      const a = (i / 7) * Math.PI * 2;
      g.push().rz(a).box(0, 0.24, 0.1, 0.12, 0.3, 0.02).pop();
    }
    g.use(MATS.galvanised);
    ring(g, 0.4, -0.87, 0.028);
    for (let i = 0; i < 18; i++) {
      const a = (i / 18) * Math.PI * 2;
      g.cyl([Math.cos(a) * 0.4, Math.sin(a) * 0.4, -0.86], [Math.cos(a) * 0.38, Math.sin(a) * 0.38, -0.93], 0.012, 0.008, 5);
    }
    g.use(MATS.grey);
    for (const s of [-1, 1]) g.box(s * 0.5, -0.2, 0, 0.07, 0.72, 0.18, 0.01);
    g.pop();
    g.box(0, 2.98, 0, 1.1, 0.09, 0.3, 0.01);
    g.use({ ...MATS.yellow, snow: 0.6 }).box(0.34, 1.6, 0, 0.42, 0.72, 0.34, 0.03);
    g.use(MATS.machine).box(0.34, 1.65, 0.176, 0.3, 0.4, 0.012);
    g.snowCap(0.34, 1.96, 0, 0.4, 0.32, 0.12, 0.02, 3);
    g.use(MATS.rubber).tube([[0.2, 0.2, 0.15], [0.25, 0.9, 0.2], [0.3, 1.25, 0.05]], 0.035, 7);
    g.use({ ...MATS.orange, snow: 0.2 }).cyl([0, -0.3, 0], [0, 1.25, 0], 0.32, 0.32, 14);
    g.use(MATS.snow).cyl([0, 1.24, 0], [0, 1.33, 0], 0.32, 0.2, 14);
  } else g.pop();
  return g;
}

function ring(g: Geo, r: number, z: number, t: number) {
  const p: [number, number, number][] = [];
  for (let i = 0; i <= 24; i++) p.push([Math.cos((i / 24) * Math.PI * 2) * r, Math.sin((i / 24) * Math.PI * 2) * r, z]);
  g.tube(p, t, 5, false);
}

/* ------------------------------------------------------------- placement */

export interface FurniturePools {
  marker: Pool;
  lance: Pool;
  gun: Pool;
}

interface Side {
  x: number;
  z: number;
  /** Direction of travel. */
  dx: number;
  dz: number;
  s: number;
}

export class Placer {
  private readonly lines = new Map<Piste, { x: number; z: number; dx: number; dz: number; s: number }[]>();

  private readonly queues: Corral[];

  /** `envelope`: the space of the carriers of all lifts. */
  constructor(private readonly resort: Resort, private readonly terrain: Slope, private readonly zones: StationZone[], private readonly envelope?: Envelope) {
    this.queues = zones.filter((z) => !z.top).map((z) => makeCorral(z, 6, 1000));
  }

  /** Centre line resampled every 5 m with smoothed directions. */
  path(p: Piste) {
    const old = this.lines.get(p);
    if (old) return old;
    const out: { x: number; z: number; dx: number; dz: number; s: number }[] = [];
    const l = p.line;
    let run = 0;
    let next = 0;
    for (let i = 0; i + 3 < l.length; i += 2) {
      const ex = l[i + 2] - l[i];
      const ez = l[i + 3] - l[i + 1];
      const d = Math.hypot(ex, ez);
      if (d < 1e-3) continue;
      while (next <= run + d) {
        const t = (next - run) / d;
        out.push({ x: l[i] + ex * t, z: l[i + 1] + ez * t, dx: ex / d, dz: ez / d, s: next });
        next += 5;
      }
      run += d;
    }
    const n = out.length;
    const dir = out.map((_, i) => {
      const a = out[Math.max(0, i - 3)];
      const b = out[Math.min(n - 1, i + 3)];
      const d = Math.hypot(b.x - a.x, b.z - a.z) || 1;
      return [(b.x - a.x) / d, (b.z - a.z) / d];
    });
    out.forEach((o, i) => {
      o.dx = dir[i][0];
      o.dz = dir[i][1];
    });
    this.lines.set(p, out);
    return out;
  }

  /** Point `out` metres beyond the piste edge, right (+1) or left (-1) of the line; null at junctions. */
  edge(p: Piste, q: { x: number; z: number; dx: number; dz: number; s: number }, side: 1 | -1, out: number): Side | null {
    const nx = -q.dz * side;
    const nz = q.dx * side;
    const t = this.terrain;
    const max = p.width * 0.9 + 8;
    let r = Math.max(2, p.width * 0.3);
    if (t.pisteDistance(q.x + nx * r, q.z + nz * r) < -out) r = 1;
    for (; r < max; r += 0.6) {
      const x = q.x + nx * r;
      const z = q.z + nz * r;
      if (t.pisteDistance(x, z) <= -out) return this.blocked(x, z) ? null : { x, z, dx: q.dx, dz: q.dz, s: q.s };
    }
    return null;
  }

  blocked(x: number, z: number, margin = 2): boolean {
    for (const q of this.zones) if (Math.abs(q.x - x) < 70 && Math.abs(q.z - z) < 70 && inZone(q, x, z, margin)) return true;
    for (const c of this.queues) if (Math.abs(c.x - x) < 40 && Math.abs(c.z - z) < 40 && inCorral(c, x, z)) return true;
    for (const b of this.resort.meta.buildings) if (Math.abs(b.poly[0] - x) < 60 && Math.abs(b.poly[1] - z) < 60 && inside(b.poly, x, z)) return true;
    return false;
  }

  /** True when a wall `r` thick between two points, from the snow up to `high` in the world, stays out of the way of all carriers. */
  free(ax: number, az: number, bx: number, bz: number, r: number, high: number, low = -Infinity): boolean {
    const t = this.terrain;
    return !this.envelope?.blocked(ax, az, bx, bz, r, Math.max(low, Math.min(t.height(ax, az), t.height(bx, bz)) - 0.3), high);
  }

  /** The first place beside a piste that `fits`, near point `i` of its line; `sides` in order of preference. */
  spot(p: Piste, i: number, reach: number, sides: readonly (1 | -1)[], out: number, fits: (e: Side, side: 1 | -1) => boolean): { e: Side; side: 1 | -1 } | null {
    const line = this.path(p);
    for (let k = 0; k <= reach * 2; k++) {
      const j = i + (k & 1 ? (k + 1) / 2 : -k / 2);
      if (j < 0 || j >= line.length) continue;
      let met = false;
      for (const side of sides) {
        const e = this.edge(p, line[j], side, out);
        if (!e) continue;
        if (fits(e, side)) return { e, side };
        met = true;
      }
      // Only a carrier in the way is a reason to look further along the piste.
      if (!k && !met) return null;
    }
    return null;
  }

  /** The nearest point of a piste's line. */
  project(p: Piste, x: number, z: number) {
    const l = this.path(p);
    let best = l[0];
    let d = Infinity;
    for (const q of l) {
      const e = (q.x - x) ** 2 + (q.z - z) ** 2;
      if (e < d) {
        d = e;
        best = q;
      }
    }
    return { q: best, d: Math.sqrt(d) };
  }
}

const shortName = (p: Piste) => p.ref ?? '';

export function placeMarkers(resort: Resort, terrain: Slope, place: Placer, pool: Pool, signs: SignSheet, markers: Markers): void {
  const m = new Matrix4();
  // One marker per spot even where two pistes share an edge.
  const used = new Set<number>();
  for (const p of resort.meta.pistes) {
    const color = PISTE_COLOR[p.difficulty];
    const text = shortName(p);
    const r = text
      ? signs.label(`m-${color}-${text}`, 44, 44, (c, W, H) => {
          c.fillStyle = color;
          c.beginPath();
          c.arc(W / 2, H / 2, W / 2 - 0.5, 0, 7);
          c.fill();
          c.lineWidth = 2;
          c.strokeStyle = '#f4f5f5';
          c.beginPath();
          c.arc(W / 2, H / 2, W / 2 - 3, 0, 7);
          c.stroke();
          c.fillStyle = '#ffffff';
          fitText(c, text, W / 2, H / 2 + 1.5, W - 13, 25, 700);
        })
      : null;
    const line = place.path(p);
    const step = 5;
    for (let i = 2; i < line.length - 1; i += step) {
      for (const side of [1, -1] as const) {
        const e = place.edge(p, line[Math.min(line.length - 1, i + (side > 0 ? 0 : 2))], side, 0.9);
        if (!e) continue;
        const key = Math.round(e.x / 11) * 100003 + Math.round(e.z / 11);
        if (used.has(key) || used.has(key + 1) || used.has(key - 1) || used.has(key + 100003) || used.has(key - 100003)) continue;
        const y = terrain.height(e.x, e.z);
        if (!place.free(e.x, e.z, e.x, e.z, 0.35, y + 2.3)) continue;
        used.add(key);
        const h = hash(`${e.x.toFixed(1)}`);
        // The disc faces skiers coming from above; poles are never quite plumb.
        const yaw = Math.atan2(-e.dx, -e.dz);
        const lean = ((h & 255) / 255 - 0.5) * 0.09;
        const lean2 = (((h >> 8) & 255) / 255 - 0.5) * 0.09;
        m.makeRotationFromEuler(eulerOf(lean, yaw, lean2)).setPosition(e.x, y, e.z);
        const slot = pool.add(m, lin(color, 0), lin(color, 1), lin(color, 2), side > 0 ? 1 : 0);
        markers.add(m, slot, r ? signs.disc(r, m, DISC.y, DISC.d, DISC.half) : -1);
      }
    }
  }
}

const EU = new Euler();
const eulerOf = (x: number, y: number, z: number) => EU.set(x, y, z, 'YXZ');

const SIGN_WOOD: Mat = { ...MATS.timber, color: 0x7a5a3c, snow: 0.35 };

/** Direction boards: one arrow per piste that can be reached from here. */
export function placeSigns(resort: Resort, terrain: Slope, place: Placer, g: Geo, signs: SignSheet, bodies: Bodies): number {
  const pistes = resort.meta.pistes;
  let posts = 0;
  const done: { x: number; z: number }[] = [];
  for (const p of pistes) {
    if (p.length < 120) continue;
    const line = place.path(p);
    const at = line[Math.min(line.length - 1, 3)];
    if (done.some((d) => Math.hypot(d.x - at.x, d.z - at.z) < 45)) continue;
    // Width of the boards and height of the tallest one.
    const found = place.spot(p, line.indexOf(at), 8, [1, -1], 1.6, (q) => place.free(q.x - q.dz * 0.95, q.z + q.dx * 0.95, q.x + q.dz * 0.95, q.z - q.dx * 0.95, 0.2, terrain.height(q.x, q.z) + 3.8));
    if (!found) continue;
    const { e } = found;
    done.push({ x: at.x, z: at.z });
    // Skiers arrive looking along the piste; the boards face them.
    const fx = at.dx;
    const fz = at.dz;
    const list: { p: Piste; right: number; ahead: number }[] = [];
    for (const q of pistes) {
      if (q.length < 120) continue;
      const near = place.project(q, at.x, at.z);
      const ql = place.path(q);
      if (near.d > 42 || ql[ql.length - 1].s - near.q.s < 150) continue;
      const to = ql[Math.min(ql.length - 1, ql.indexOf(near.q) + 14)];
      const dx = to.x - e.x;
      const dz = to.z - e.z;
      const l = Math.hypot(dx, dz) || 1;
      list.push({ p: q, right: (dx * -fz + dz * fx) / l, ahead: (dx * fx + dz * fz) / l });
    }
    if (!list.length) continue;
    list.sort((a, b) => a.right - b.right);
    const yaw = Math.atan2(-fx, -fz);
    const y = terrain.height(e.x, e.z);
    g.push().move(e.x, y, e.z).ry(yaw);
    const W = 1.75;
    const H = 0.34;
    const n = Math.min(5, list.length);
    const top = 1.5 + n * (H + 0.06);
    const rx = Math.cos(yaw);
    const rz = -Math.sin(yaw);
    for (const s of [-1, 1]) {
      g.use(SIGN_WOOD);
      const x = s * 0.62;
      const dy = terrain.height(e.x + Math.cos(yaw) * x, e.z - Math.sin(yaw) * x) - y;
      bodies.post(e.x + rx * x, e.z + rz * x, 0.05, 0, top + 0.12 - dy);
      g.cyl([x, dy - 0.7, 0], [x, top + 0.12, 0], 0.052, 0.048, 9);
      g.snowCap(x, top + 0.11, 0, 0.1, 0.1, 0.1, 0.015, 2);
    }
    // The boards stand 7 cm in front of the posts, the lowest edge at the height of a head.
    const [mx, mz] = [e.x + Math.sin(yaw) * 0.07, e.z + Math.cos(yaw) * 0.07];
    bodies.bar(mx + rx * W * 0.5, mz + rz * W * 0.5, mx - rx * W * 0.5, mz - rz * W * 0.5, 0.02, top - 0.18 - (n - 1) * (H + 0.06) - H / 2, top + 0.1);
    for (let i = 0; i < n; i++) {
      const it = list[i];
      const c = PISTE_COLOR[it.p.difficulty];
      const dir = it.ahead > 0.93 && Math.abs(it.right) < 0.36 ? 0 : it.right > 0 ? 1 : -1;
      const label = it.p.name || it.p.ref || '';
      const r = signs.label(`s-${it.p.id}-${dir}`, 288, 56, (cx, w, h) => board(cx, w, h, c, it.p.ref ?? '', label, dir));
      const by = top - 0.18 - i * (H + 0.06);
      g.use({ ...MATS.white, snow: 0.2 }).box(0, by, 0.07, W + 0.03, H + 0.03, 0.03);
      const X = e.x + Math.sin(yaw) * 0.088;
      const Z = e.z + Math.cos(yaw) * 0.088;
      signs.board(r, X, y + by, Z, W, H, yaw);
      if (i === 0) g.snowCap(0, by + H / 2 + 0.015, 0.07, W, 0.05, 0.08, 0.02, 2);
    }
    g.pop();
    posts++;
  }
  // Warning triangles above places where a piste runs into another one.
  for (const p of pistes) {
    if (p.length < 300) continue;
    const line = place.path(p);
    const last = line[line.length - 1];
    if (!pistes.some((q) => q !== p && place.project(q, last.x, last.z).d < q.width * 0.7 + 8)) continue;
    const found = place.spot(p, Math.max(0, line.length - 12), 8, [1], 1.5, (q) => place.free(q.x - q.dz * 0.6, q.z + q.dx * 0.6, q.x + q.dz * 0.6, q.z - q.dx * 0.6, 0.1, terrain.height(q.x, q.z) + 2.7));
    if (!found) continue;
    const { e } = found;
    const at = e;
    const yaw = Math.atan2(-at.dx, -at.dz);
    const y = terrain.height(e.x, e.z);
    const r = signs.label('warn', 128, 128, warning);
    const slow = signs.label('slow', 256, 60, (c, w, h) => {
      c.fillStyle = '#f2c500';
      c.fillRect(-2, -2, w + 4, h + 4);
      c.fillStyle = '#111';
      fitText(c, 'POMALY · LANGSAM · SLOW', w / 2, h / 2 + 2, w - 16, 26, 800);
    });
    g.push().move(e.x, y, e.z).ry(yaw);
    g.use(MATS.galvanised).cyl([0, FOOT, 0], [0, 2.5, 0], 0.03, 0.03, 8);
    bodies.post(e.x, e.z, 0.03, 0, 2.5);
    const [mx, mz] = [e.x + Math.sin(yaw) * 0.045, e.z + Math.cos(yaw) * 0.045];
    bodies.bar(mx + Math.cos(yaw) * 0.52, mz - Math.sin(yaw) * 0.52, mx - Math.cos(yaw) * 0.52, mz + Math.sin(yaw) * 0.52, 0.02, 1.31, 1.59);
    g.use({ ...MATS.white, snow: 0.2 }).box(0, 1.45, 0.045, 1.05, 0.27, 0.02);
    g.pop();
    const X = e.x + Math.sin(yaw) * 0.058;
    const Z = e.z + Math.cos(yaw) * 0.058;
    signs.board(r, X, y + 2.05, Z, 0.8, 0.8, yaw, true);
    signs.board(slow, X, y + 1.45, Z, 1.03, 0.25, yaw);
    posts++;
  }
  return posts;
}

function board(c: CanvasRenderingContext2D, w: number, h: number, color: string, ref: string, name: string, dir: number) {
  c.fillStyle = '#f3f4f2';
  c.fillRect(-2, -2, w + 4, h + 4);
  c.fillStyle = color;
  c.beginPath();
  c.arc(h / 2 + 4, h / 2, h / 2 - 5, 0, 7);
  c.fill();
  c.fillStyle = '#fff';
  fitText(c, ref || '•', h / 2 + 4, h / 2 + 2, h - 18, 28, 700);
  const right = dir >= 0;
  const x0 = h + 10;
  const x1 = w - h - 4;
  c.fillStyle = '#16181a';
  fitText(c, name, (x0 + x1) / 2, h / 2 + 2, x1 - x0, 27, 700);
  c.save();
  c.translate(w - h / 2 - 3, h / 2);
  c.rotate(dir === 0 ? -Math.PI / 2 : right ? 0 : Math.PI);
  c.fillStyle = color;
  c.beginPath();
  for (const [x, y] of [[20, 0], [2, -17], [2, -6], [-20, -6], [-20, 6], [2, 6], [2, 17]]) c.lineTo(x, y);
  c.fill();
  c.restore();
}

function warning(c: CanvasRenderingContext2D, w: number, h: number) {
  c.clearRect(-2, -2, w + 4, h + 4);
  c.lineJoin = 'round';
  c.beginPath();
  c.moveTo(w / 2, 14);
  c.lineTo(w - 12, h - 18);
  c.lineTo(12, h - 18);
  c.closePath();
  c.lineWidth = 14;
  c.strokeStyle = '#111';
  c.stroke();
  c.lineWidth = 9;
  c.strokeStyle = '#f2c500';
  c.fillStyle = '#f2c500';
  c.stroke();
  c.fill();
  c.lineWidth = 5;
  c.strokeStyle = '#111';
  c.beginPath();
  c.moveTo(w / 2, 24);
  c.lineTo(w - 22, h - 23);
  c.lineTo(22, h - 23);
  c.closePath();
  c.stroke();
  c.fillStyle = '#111';
  c.font = `800 66px ${FONT}`;
  c.fillText('!', w / 2, h * 0.6);
}

/** Lances along one side of the main pistes, every fifth place a fan gun. */
export function placeSnowmaking(resort: Resort, terrain: Slope, place: Placer, pools: FurniturePools, bodies: Bodies): number {
  const m = new Matrix4();
  const spots: { x: number; z: number }[] = [];
  const snow = (x: number, z: number) => terrain.height(x, z);
  let count = 0;
  for (const p of resort.meta.pistes) {
    if (!p.groomed || p.length < 700 || p.difficulty === 'freeride' || p.difficulty === 'expert') continue;
    const line = place.path(p);
    const side = hash(p.id) & 1 ? 1 : -1;
    let k = hash(p.id) % 5;
    for (let i = 10; i < line.length - 8; i += 14) {
      const fan = k % 5 === 0;
      const found = place.spot(p, i, 5, [side], 3.4, (q) => {
        const y = terrain.height(q.x, q.z);
        if (fan) return place.free(q.x, q.z, q.x, q.z, 1.2, y + 4.4);
        // The mast in pieces, as it leans over the piste.
        const [tx, tz] = [q.dz * side + q.dx * 0.3, -q.dx * side + q.dz * 0.3];
        const l = Math.hypot(tx, tz);
        for (let n = 0; n < 4; n++) {
          const [a, b] = [(n / 4) * 2.7 / l, ((n + 1) / 4) * 2.7 / l];
          if (!place.free(q.x + tx * a, q.z + tz * a, q.x + tx * b, q.z + tz * b, n ? 0.25 : 0.9, y + 1.6 + (n + 1) * 2.1, n ? y + 1 + n * 2.1 : undefined)) return false;
        }
        return true;
      });
      if (!found || spots.some((q) => Math.hypot(q.x - found.e.x, q.z - found.e.z) < 45)) continue;
      const { e } = found;
      k++;
      spots.push(e);
      const y = terrain.height(e.x, e.z);
      // -Z points onto the piste.
      const nx = e.dz * side;
      const nz = -e.dx * side;
      const tx = nx + e.dx * (fan ? 0.8 : 0.3);
      const tz = nz + e.dz * (fan ? 0.8 : 0.3);
      const yaw = Math.atan2(-tx, -tz);
      m.makeRotationY(yaw).setPosition(e.x, y, e.z);
      (fan ? pools.gun : pools.lance).add(m);
      const [ux, uz] = [Math.cos(yaw), -Math.sin(yaw)];
      if (fan) {
        bodies.post(e.x, e.z, 0.32, 0, 1.3, true);
        bodies.post(e.x, e.z, 0.12, 0, 3);
        // Control cabinet on the tower.
        const cx = e.x + ux * 0.34;
        const cz = e.z + uz * 0.34;
        const up = y - snow(cx, cz);
        bodies.box(cx, cz, ux, uz, 0.42, 0.34, up + 1.24, up + 2.08, false, snow);
      } else {
        bodies.post(e.x, e.z, 0.075, 0, 2.6);
        // Hydrant box beside the mast, with the snow on it; it stands on the level of the mast.
        const hx = e.x + ux * 0.55 - uz * 0.25;
        const hz = e.z + uz * 0.55 + ux * 0.25;
        bodies.box(hx, hz, ux, uz, 0.5, 0.42, 0, y + 1.33 - snow(hx, hz), false, snow);
        // Hose between the box and the mast.
        const [ex, ez] = [e.x + ux * 0.2 - uz * 0.21, e.z + uz * 0.2 + ux * 0.21];
        bodies.post(ex, ez, 0.05, 0, Math.max(0, y + 0.5 - snow(ex, ez)));
        // The lower end of the leaning pipe and the hose that loops out of the mast above it.
        for (const [from, to, out, r] of [[0.6, 0.95, 0.26, 0.045], [0.95, 1.2, 0.15, 0.045], [1.2, 1.4, 0.2, 0.02], [1.4, 1.7, 0.33, 0.02], [1.7, 1.95, 0.18, 0.02], [1.85, 2, -0.15, 0.045], [2, 2.2, -0.2, 0.045], [2.2, 2.4, -0.26, 0.045], [2.4, 2.6, -0.32, 0.045]]) {
          const up = y - snow(e.x - uz * out * 0.5, e.z + ux * out * 0.5);
          if (up + from < 1.9) bodies.bar(e.x, e.z, e.x - uz * out, e.z + ux * out, r, up + from, up + to);
        }
      }
      count++;
    }
  }
  return count;
}

/** Panorama board with relief, pistes and lifts at the busiest bottom stations. */
export function* placeMaps(resort: Resort, terrain: Slope, place: Placer, g: Geo, signs: SignSheet, zones: StationZone[], bodies: Bodies): Work<number> {
  const rank = (l: Lift) => (l.type === 'gondola' || l.type === 'cable_car' ? 2 : l.type === 'chair_lift' ? 1 : 0);
  const lifts = resort.meta.lifts
    .map((l, i) => ({ l, i }))
    .filter((q) => rank(q.l) > 0)
    .sort((a, b) => rank(b.l) - rank(a.l) || b.l.line.length - a.l.line.length)
    .slice(0, 6);
  if (!lifts.length) return 0;
  let land: Relief | null = yield* relief(resort, terrain, 760, 500 - HEAD);
  const r = signs.label('map', 760, 500, (c, w, h) => {
    drawMap(c, w, h, resort, land ?? finish(relief(resort, terrain, w, h - HEAD)));
    land = null;
  });
  let n = 0;
  for (const { i } of lifts) {
    const z = zones.find((q) => q.lift === i && !q.top)!;
    // Beside the queue, facing the people who arrive.
    for (const [a, b] of [[14, z.spec.gauge / 2 + 14], [-9, z.spec.gauge / 2 + 16], [20, z.spec.gauge / 2 + 9], [16, -z.spec.gauge / 2 - 12]]) {
      const x = z.x + z.dx * a - z.dz * b;
      const q = z.z + z.dz * a + z.dx * b;
      if (place.blocked(x, q, 1) || terrain.pisteDistance(x, q) > 3) continue;
      const yaw = Math.atan2(-z.dz * Math.sign(b), z.dx * Math.sign(b));
      const y = terrain.height(x, q);
      const [ux, uz] = [Math.cos(yaw) * 2.4, -Math.sin(yaw) * 2.4];
      if (!place.free(x - ux, q - uz, x + ux, q + uz, 0.8, y + 4.5)) continue;
      g.push().move(x, y, q).ry(yaw);
      g.use(SIGN_WOOD);
      for (const s of [-1, 1]) {
        const dy = terrain.height(x + Math.cos(yaw) * s * 1.95, q - Math.sin(yaw) * s * 1.95) - y;
        g.box(s * 1.95, (dy - 0.8 + 3.75) / 2, 0, 0.18, 3.75 - dy + 0.8, 0.18, 0.015);
        bodies.post(x + Math.cos(yaw) * s * 1.95, q - Math.sin(yaw) * s * 1.95, 0.1, 0, 3.75);
      }
      bodies.bar(x + Math.cos(yaw) * 1.86, q - Math.sin(yaw) * 1.86, x - Math.cos(yaw) * 1.86, q + Math.sin(yaw) * 1.86, 0.06, 0.92, 3.6);
      g.box(0, 3.58, 0, 4.1, 0.12, 0.22, 0.01);
      g.box(0, 0.98, 0, 4.0, 0.12, 0.16, 0.01);
      g.use(MATS.anthracite).box(0, 2.28, 0.02, 3.72, 2.5, 0.07);
      // Little roof.
      g.use({ ...MATS.planks, color: 0x5d432e }).push().move(0, 3.92, 0);
      for (const s of [-1, 1]) {
        g.push().rx(s * 0.5).box(0, 0, s * 0.36, 4.7, 0.05, 0.78, 0.005);
        g.snowCap(0, 0.02, s * 0.36, 4.66, 0.74, 0.2, 0.02, 3);
        g.pop();
      }
      g.pop();
      g.pop();
      signs.board(r, x + Math.sin(yaw) * 0.062, y + 2.28, q + Math.cos(yaw) * 0.062, 3.62, 2.38, yaw);
      signs.board(r, x - Math.sin(yaw) * 0.022, y + 2.28, q - Math.cos(yaw) * 0.022, 3.62, 2.38, yaw + Math.PI);
      n++;
      break;
    }
  }
  return n;
}

/** Title bar of the map, pixels. */
const HEAD = 46;

/** Shaded land under the map: the frame in metres and a picture that is stretched over it. */
interface Relief {
  cx: number;
  cz: number;
  /** Metres per pixel of the map. */
  scale: number;
  image: ImageData;
}

function* relief(resort: Resort, terrain: Slope, w: number, h: number): Work<Relief> {
  const { core } = resort.meta;
  const data = resort.rasters.core;
  let x0 = Infinity;
  let x1 = -Infinity;
  let z0 = Infinity;
  let z1 = -Infinity;
  for (const p of [...resort.meta.pistes, ...resort.meta.lifts])
    for (let i = 0; i < p.line.length; i += 2) {
      x0 = Math.min(x0, p.line[i]);
      x1 = Math.max(x1, p.line[i]);
      z0 = Math.min(z0, p.line[i + 1]);
      z1 = Math.max(z1, p.line[i + 1]);
    }
  const scale = Math.max((x1 - x0 + 500) / w, (z1 - z0 + 500) / h);
  const cx = (x0 + x1) / 2;
  const cz = (z0 + z1) / 2;
  const W = 380;
  const H = Math.round((h / w) * W);
  const im = new ImageData(W, H);
  // The land goes on beyond the fine grid with the coarse heights of the horizon.
  const rim = Math.ceil(CORE_BLEND / core.cell) + 4;
  const within = (i: number, j: number, r: number) => i >= r && j >= r && i < core.cols - r && j < core.rows - r;
  const at = (i: number, j: number) => (within(i, j, rim) ? data.at(i, j) : terrain.height(core.x0 + i * core.cell, core.z0 + j * core.cell));
  const line = treeLine(resort, terrain);
  const e = Math.max(1, Math.round((scale * w) / W / core.cell));
  for (let v = 0; v < H; v++) {
    if (v % 16 === 0) yield;
    for (let u = 0; u < W; u++) {
      const x = cx + (((u + 0.5) / W) * w - w / 2) * scale;
      const z = cz + (((v + 0.5) / H) * h - h / 2) * scale;
      const i = Math.round((x - core.x0) / core.cell);
      const j = Math.round((z - core.z0) / core.cell);
      const gx = (at(i + e, j) - at(i - e, j)) / (2 * e * core.cell);
      const gz = (at(i, j + e) - at(i, j - e)) / (2 * e * core.cell);
      const l = 1 / Math.hypot(gx, 1, gz);
      const s = Math.max(0, (gx * 0.55 + 0.62 + gz * 0.55) * l);
      // Without mapped trees: forest on the slopes below the tree line, valley floors open.
      const forest = within(i, j, 0) ? resort.rasters.canopy.at(i, j) > 0 : Math.hypot(gx, gz) > 0.2 && at(i, j) < line + 90 * Math.sin(x * 0.009) * Math.cos(z * 0.011) - 60;
      const k = 0.45 + 0.6 * s;
      const o = (v * W + u) * 4;
      im.data[o] = (forest ? 105 : 236) * k + (forest ? 0 : 14);
      im.data[o + 1] = (forest ? 135 : 243) * k + (forest ? 0 : 14);
      im.data[o + 2] = (forest ? 120 : 252) * k + (forest ? 0 : 16);
      im.data[o + 3] = 255;
    }
  }
  return { cx, cz, scale, image: im };
}

function drawMap(c: CanvasRenderingContext2D, w: number, h: number, resort: Resort, { cx, cz, scale, image }: Relief) {
  const mx = (x: number) => w / 2 + (x - cx) / scale;
  const my = (z: number) => HEAD + (h - HEAD) / 2 + (z - cz) / scale;
  const t = document.createElement('canvas');
  t.width = image.width;
  t.height = image.height;
  t.getContext('2d')!.putImageData(image, 0, 0);
  c.imageSmoothingQuality = 'high';
  c.drawImage(t, 0, HEAD, w, h - HEAD);
  const stroke = (l: number[], color: string, width: number, dash: number[] = []) => {
    c.beginPath();
    for (let i = 0; i < l.length; i += 2) c.lineTo(mx(l[i]), my(l[i + 1]));
    c.setLineDash(dash);
    c.lineJoin = c.lineCap = 'round';
    c.lineWidth = width;
    c.strokeStyle = color;
    c.stroke();
    c.setLineDash([]);
  };
  for (const p of resort.meta.pistes) stroke(p.line, 'rgba(255,255,255,0.85)', 5);
  for (const p of resort.meta.pistes) stroke(p.line, PISTE_COLOR[p.difficulty], 2.8, p.difficulty === 'freeride' ? [5, 5] : []);
  for (const l of resort.meta.lifts) {
    stroke(l.line, '#2a2d30', 1.8);
    for (const i of [0, l.line.length - 2]) {
      c.fillStyle = '#2a2d30';
      c.fillRect(mx(l.line[i]) - 3, my(l.line[i + 1]) - 3, 6, 6);
    }
  }
  c.textAlign = 'center';
  for (const p of resort.meta.places) {
    const x = mx(p.x);
    const y = my(p.z);
    if (x < 30 || x > w - 30 || y < HEAD + 12 || y > h - 10) continue;
    c.font = `600 ${p.kind === 'peak' ? 13 : 12}px ${FONT}`;
    c.lineWidth = 3;
    c.strokeStyle = 'rgba(255,255,255,0.9)';
    const s = p.kind === 'peak' && p.altitude ? `▲ ${p.name} ${Math.round(p.altitude)}` : p.name;
    c.strokeText(s, x, y - 7);
    c.fillStyle = '#1b2a3a';
    c.fillText(s, x, y - 7);
  }
  c.fillStyle = '#14395e';
  c.fillRect(-2, -2, w + 4, HEAD + 2);
  c.fillStyle = '#fff';
  fitText(c, resort.meta.name, w / 2, HEAD / 2 + 1, w - 60, 28, 700);
}
