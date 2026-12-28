import { Geo, MATS, type Mat, type P3 } from '../props/kit/geo';
import { chairWidth } from './carriers';
import { unloadAt, type LiftSpec, type Tower } from './profile';

/** Yaw that turns the local -Z axis into the plan direction (dx, dz). */
export const yawOf = (dx: number, dz: number) => Math.atan2(-dx, -dz);

export const ARM_DROP = 1.02;
/** Gauge the crossarm and terminal models are drawn for; instances are stretched to the real one. */
export const REF_GAUGE = 6.2;

/* ------------------------------------------------------------------ towers */

export function towerRadius(h: number, spec: LiftSpec): [number, number] {
  const k = spec.type === 'gondola' ? 1.3 : spec.type === 'drag_lift' ? 0.5 : 1;
  const top = (0.27 + 0.0045 * h) * k;
  return [top + h * 0.0085 * k, top];
}

/**
 * The part of a tower that is always drawn: shaft with flanges, footing and a plain core of the crossarm and the
 * sheave beams, which the detailed arm and sheave trains cover from close by.
 */
export function addTower(g: Geo, t: Tower, spec: LiftSpec, low: number, padded: boolean) {
  g.push().move(t.x, 0, t.z).ry(yawOf(t.dx, t.dz));
  const armY = t.rope + (t.hold ? ARM_DROP : -ARM_DROP) * (spec.type === 'drag_lift' ? 0.5 : 1);
  if (spec.type === 'cable_car') latticeTower(g, low, armY, spec.gauge);
  else {
    const h = armY - low;
    const [rb, rt] = towerRadius(h, spec);
    g.use(MATS.concrete);
    g.cyl([0, low - 0.8, 0], [0, low + 0.28, 0], rb + 0.42, rb + 0.38, 12);
    g.use(MATS.galvanised);
    g.cyl([0, low + 0.28, 0], [0, low + 0.34, 0], rb + 0.24, rb + 0.24, 12);
    const parts = Math.max(1, Math.round(h / 11));
    for (let i = 0; i < parts; i++) {
      const a = i / parts;
      const b = (i + 1) / parts;
      const ra = rb + (rt - rb) * a;
      const rc = rb + (rt - rb) * b;
      const y0 = low + 0.3 + (h - 0.3) * a;
      const y1 = low + 0.3 + (h - 0.3) * b;
      g.cyl([0, y0, 0], [0, y1, 0], ra, rc, 14, false);
      if (i) g.cyl([0, y0 - 0.05, 0], [0, y0 + 0.05, 0], ra + 0.09, ra + 0.09, 14);
    }
    g.cyl([0, armY - 0.05, 0], [0, armY + 0.32, 0], rt, rt * 0.9, 12);
    if (padded) {
      const r = rb + 0.2;
      const col: Mat = { ...MATS.orange, snow: 0.1 };
      g.use(col).cyl([0, low - 0.3, 0], [0, low + 2.15, 0], r, r, 12);
      g.use(MATS.yellow).cyl([0, low + 1.0, 0], [0, low + 1.3, 0], r + 0.012, r + 0.012, 12, false);
      g.use(MATS.snow).cyl([0, low + 2.14, 0], [0, low + 2.24, 0], r, r * 0.7, 12);
    }
  }
  const s = spec.gauge / 2;
  const k = spec.type === 'drag_lift' ? 0.45 : 1;
  if (spec.type !== 'cable_car') {
    g.use(MATS.galvanised);
    g.box(0, armY, 0, spec.gauge + 0.35 * k, 0.36 * k, 0.34 * k);
  }
  for (const e of [-1, 1]) {
    const slope = Math.atan((t.in + t.out) / 2) * e;
    g.push().move(e * s, t.rope, 0).rx(slope);
    const dir = t.hold ? 1 : -1;
    g.use(MATS.darkSteel).box(0, dir * 0.52 * k, 0, 0.12 * k, 0.16 * k, spec.train * 1.7);
    g.use(MATS.machine).box(0, dir * 0.25 * k, 0, 0.06, 0.34 * k, spec.train * 1.8);
    g.pop();
  }
  g.pop();
}

/** Collision circles of a tower in its own frame: x, z, radius. */
export function towerSolids(t: Tower, spec: LiftSpec, low: number, padded: boolean): number[] {
  const h = t.rope + (t.hold ? ARM_DROP : -ARM_DROP) * (spec.type === 'drag_lift' ? 0.5 : 1) - low;
  if (spec.type !== 'cable_car') return [0, 0, towerRadius(h, spec)[0] + (padded ? 0.2 : 0.06)];
  const w = 1.6 + h * 0.075;
  return [-w, -w, 1, w, -w, 1, w, w, 1, -w, w, 1];
}

/** Circles along a straight wall. */
function wall(out: number[], ax: number, az: number, bx: number, bz: number, r: number) {
  const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / (r * 1.6)));
  for (let i = 0; i <= n; i++) out.push(ax + ((bx - ax) * i) / n, az + ((bz - az) * i) / n, r);
}

/** Half width of the open doors in the back wall of a hall. */
export const HEAD_DOOR = 1.7;
export const HEAD_DOOR_H = 2.7;

/** Collision circles of the columns, walls and cabins of a station in the frame of its model: x, z, radius. */
export function stationSolids(spec: LiftSpec, enclosed: boolean): number[] {
  const out: number[] = [];
  const T = spec.terminal;
  if (spec.type === 'chair_lift' && spec.detachable) {
    wall(out, 0, -T + 4.7, 0, -T + 5.7, 0.55);
    wall(out, 0, -1.3, 0, 0.1, 0.8);
  } else if (spec.type === 'chair_lift') out.push(0, -0.3, 1.25, 0, 0.5, 1.25, 0, 1.35, 0.4);
  else if (spec.type === 'drag_lift') out.push(0, -0.1, 0.8, 0, 0.7, 0.8);
  else if (spec.type === 'gondola' || spec.type === 'cable_car') {
    const tram = spec.type === 'cable_car';
    if (tram) wall(out, 0, -7, 0, 3, 1);
    else {
      wall(out, 0, -T + 5.6, 0, -T + 6.4, 0.5);
      wall(out, 0, -0.9, 0, 0.1, 0.75);
    }
    if (enclosed) {
      const H = tram ? TRAM_HALL : GONDOLA_HALL;
      for (const s of [-1, 1]) {
        wall(out, s * (H.w - 0.15), H.z0, s * (H.w - 0.15), H.open[0], 0.3);
        wall(out, s * (H.w - 0.15), H.open[1], s * (H.w - 0.15), H.z1, 0.3);
      }
      for (const s of [-1, 1]) wall(out, s * H.w, H.z1 - 0.15, s * (HEAD_DOOR + 0.3), H.z1 - 0.15, 0.3);
    }
  }
  return out;
}

function latticeTower(g: Geo, low: number, top: number, gauge: number) {
  const h = top - low;
  const wb = 1.6 + h * 0.075;
  const wt = 1.1;
  g.use(MATS.concrete);
  for (const x of [-1, 1]) for (const z of [-1, 1]) g.box(x * wb, low - 0.4, z * wb, 1.7, 2, 1.7, 0.1);
  const n = Math.max(3, Math.round(h / 6));
  const at = (i: number): [number, number] => {
    const t = i / n;
    return [low + 0.5 + (h - 0.5) * t, wb + (wt - wb) * Math.pow(t, 0.85)];
  };
  g.use(MATS.galvanised);
  for (let i = 0; i < n; i++) {
    const [y0, a] = at(i);
    const [y1, b] = at(i + 1);
    const c = (k: number, y: number, w: number): P3 => [[-w, y, -w], [w, y, -w], [w, y, w], [-w, y, w]][k & 3] as unknown as P3;
    for (let k = 0; k < 4; k++) {
      g.cyl(c(k, y0, a), c(k, y1, b), 0.17, 0.15, 7, false);
      g.cyl(c(k, y0, a), c(k + 1, y1, b), 0.07, 0.07, 5, false);
      g.cyl(c(k + 1, y0, a), c(k, y1, b), 0.07, 0.07, 5, false);
      g.cyl(c(k, y1, b), c(k + 1, y1, b), 0.08, 0.08, 5, false);
    }
  }
  // Crosshead with the saddles.
  g.use(MATS.galvanised);
  g.box(0, top, 0, gauge + 2.2, 0.9, 2.2, 0.05);
  g.box(0, top + 0.75, 0, gauge + 1.6, 0.06, 3.2);
  for (const s of [-1, 1]) {
    for (const x of [-0.25, 0.25]) {
      const arc: P3[] = [];
      for (let i = 0; i <= 8; i++) {
        const z = -4.5 + (9 * i) / 8;
        arc.push([s * (gauge / 2) + x, top + ARM_DROP - 0.09 - z * z * 0.014, z]);
      }
      g.use(MATS.darkSteel).tube(arc, 0.07, 6);
    }
    g.use(MATS.galvanised);
    for (const z of [-2.6, 0, 2.6]) g.box(s * (gauge / 2), top + 0.55 - Math.abs(z) * 0.06, z, 0.7, 0.8, 0.18);
    for (const z of [-1.5, 1.5]) {
      g.tube([[s * (gauge / 2 - 0.7), top + 1.8, z], [s * (gauge / 2 - 2.2), top + 1.8, z]], 0.025, 5);
    }
  }
  g.snowCap(0, top + 0.78, 0, gauge - 1.6, 1.4, 0.16);
}

/** Crossarm with catwalks, railings and the lifting frames, drawn for REF_GAUGE. */
export function armNear(): Geo {
  const g = new Geo(6000);
  const w = REF_GAUGE / 2;
  g.use(MATS.galvanised);
  // Welded box girder, tapering outwards.
  for (const s of [-1, 1]) {
    const q = (x: number, h: number, z: number): P3[] => [[s * x, -h, -z], [s * x, h, -z], [s * x, h, z], [s * x, -h, z]];
    const a = q(0, 0.31, 0.24);
    const b = q(w + 0.32, 0.2, 0.2);
    for (let i = 0; i < 4; i++) {
      const f: P3[] = [a[i], b[i], b[(i + 1) % 4], a[(i + 1) % 4]];
      if (s > 0) f.reverse();
      g.face(...f);
    }
    g.face(...(s > 0 ? [b[0], b[1], b[2], b[3]] : [b[3], b[2], b[1], b[0]]));
    g.box(s * 0.62, 0, 0, 0.03, 0.72, 0.62);
    g.box(s * (w - 0.55), 0, 0, 0.03, 0.55, 0.52);
    g.box(s * w, -0.02, 0, 0.42, 0.44, 0.52, 0.02);
    // Lifting frame for rope work.
    g.use(MATS.galvanised);
    for (const z of [-0.32, 0.32]) g.tube([[s * (w - 0.38), 0.2, z], [s * (w - 0.38), 2.35, z * 0.5]], 0.045, 8);
    g.tube([[s * (w - 0.38), 2.3, 0], [s * (w + 0.45), 2.3, 0]], 0.055, 8);
    g.tube([[s * (w - 0.38), 1.55, 0], [s * (w + 0.3), 2.26, 0]], 0.03, 6);
    // Catwalk with railing on the inner side of the sheaves.
    g.use({ ...MATS.galvanised, ao: 0.8, snow: 0.7 });
    g.box(s * (w - 0.62), 0.27, 0, 0.55, 0.035, 3.5);
    g.use(MATS.galvanised);
    for (const z of [-1.7, -0.6, 0.6, 1.7]) g.cyl([s * (w - 0.9), 0.27, z], [s * (w - 0.9), 1.35, z], 0.02, 0.02, 6);
    for (const y of [0.8, 1.35]) g.tube([[s * (w - 0.9), y, -1.72], [s * (w - 0.9), y, 1.72]], 0.02, 6);
    g.snowCap(s * (w * 0.42), 0.29, 0, w * 0.5, 0.36, 0.13, 0.03, 3);
  }
  g.snowCap(0, 0.31, 0, 1.0, 0.4, 0.14, 0.03, 3);
  return g;
}

/** Train of eight sheaves on balance beams under the rope, which runs through the origin along Z. */
export function sheaves(): Geo {
  const g = new Geo(9000);
  const n = 8;
  const p = 0.47;
  const R = 0.215;
  const y = -(R + 0.024);
  for (let i = 0; i < n; i++) {
    const z = (i - (n - 1) / 2) * p;
    g.use(MATS.rubber).cyl([-0.035, y, z], [0.035, y, z], R, R, 18, false);
    g.use(MATS.galvanised);
    for (const s of [-1, 1]) {
      g.cyl([s * 0.035, y, z], [s * 0.055, y, z], s > 0 ? R + 0.016 : R + 0.016, R + 0.016, 18);
      g.cyl([s * 0.055, y, z], [s * 0.085, y, z], 0.07, 0.05, 10);
    }
  }
  // Pairs, fours and the main beam.
  g.use(MATS.darkSteel);
  for (let i = 0; i < n / 2; i++) {
    const z = (i * 2 + 1 - (n - 1) / 2 - 0.5) * p;
    for (const s of [-1, 1]) {
      const q: [number, number][] = [[-p / 2 - 0.07, 0.05], [-p / 2 - 0.05, -0.04], [0, -0.14], [p / 2 + 0.05, -0.04], [p / 2 + 0.07, 0.05]];
      g.push().move(s * 0.1, y, z).ry(-Math.PI / 2).extrude(q, -0.008, 0.008).pop();
    }
    g.cyl([-0.13, y - 0.1, z], [0.13, y - 0.1, z], 0.03, 0.03, 8);
  }
  for (const h of [-1, 1]) {
    g.use(MATS.galvanised).box(0, y - 0.19, h * p * 2, 0.13, 0.13, p * 2 + 0.24, 0.012);
    g.use(MATS.darkSteel).cyl([-0.12, y - 0.24, h * p * 2], [0.12, y - 0.24, h * p * 2], 0.05, 0.05, 10);
  }
  g.use(MATS.galvanised).box(0, y - 0.35, 0, 0.17, 0.18, p * 4 + 0.3, 0.015);
  g.box(0, y - 0.55, 0, 0.3, 0.26, 0.42, 0.02);
  // Rope catchers on the outside.
  for (const z of [-1.95, 1.95]) g.tube([[0, y - 0.3, z * 0.92], [0.2, y - 0.2, z], [0.2, 0.03, z]], 0.02, 6);
  return g;
}

/** Three metres of ladder with a cable safety rail, 0.2 m in front of the shaft at the origin. */
export function ladder(): Geo {
  const g = new Geo(800);
  g.use(MATS.galvanised);
  for (const s of [-1, 1]) g.box(s * 0.2, 1.5, 0, 0.022, 3, 0.05);
  for (let i = 0; i < 10; i++) g.cyl([-0.2, 0.15 + i * 0.3, 0], [0.2, 0.15 + i * 0.3, 0], 0.013, 0.013, 6, false);
  g.box(0, 1.5, 0.0, 0.03, 3, 0.02);
  for (const y of [0.4, 2.0]) for (const s of [-1, 1]) g.box(s * 0.2, y, -0.12, 0.02, 0.04, 0.24);
  return g;
}

/* ---------------------------------------------------------------- stations */

function capsule(g: Geo, sections: { z: number; a: number; y0: number; y1: number }[], r: number, k: number, wall: Mat, under: Mat) {
  // Rounded shell along Z: cross-sections are rounded rectangles, the underside gets its own material.
  const prof = (s: { a: number; y0: number; y1: number }): [number, number][] => {
    const q: [number, number][] = [[s.a, s.y0]];
    const rr = Math.min(r, (s.y1 - s.y0) * 0.8, s.a * 0.8);
    for (let i = 0; i <= k; i++) {
      const t = ((i / k) * Math.PI) / 2;
      q.push([s.a - rr + rr * Math.cos(t), s.y1 - rr + rr * Math.sin(t)]);
    }
    for (let i = 0; i <= k; i++) {
      const t = Math.PI / 2 + ((i / k) * Math.PI) / 2;
      q.push([-s.a + rr + rr * Math.cos(t), s.y1 - rr + rr * Math.sin(t)]);
    }
    q.push([-s.a, s.y0]);
    return q;
  };
  const rows = sections.map((s) => prof(s));
  const m = rows[0].length;
  g.use(wall);
  const base = g.nv;
  for (let j = 0; j < rows.length; j++)
    for (let i = 0; i < m; i++) {
      const p = rows[j][i];
      const a = rows[j][Math.max(0, i - 1)];
      const b = rows[j][Math.min(m - 1, i + 1)];
      const nx = b[1] - a[1];
      const ny = a[0] - b[0];
      const j0 = Math.max(0, j - 1);
      const j1 = Math.min(rows.length - 1, j + 1);
      const l = Math.hypot(nx, ny) || 1;
      const grow = ((rows[j1][i][0] - rows[j0][i][0]) * nx + (rows[j1][i][1] - rows[j0][i][1]) * ny) / l;
      const dz = sections[j1].z - sections[j0].z || 1;
      g.vert(p[0], p[1], sections[j].z, nx / l, ny / l, -grow / dz, sections[j].z, i * 0.5);
    }
  for (let j = 0; j + 1 < rows.length; j++)
    for (let i = 0; i + 1 < m; i++) {
      const o = base + j * m + i;
      g.tri(o, o + 1, o + m);
      g.tri(o + 1, o + m + 1, o + m);
    }
  for (const e of [0, rows.length - 1]) {
    const s = e ? 1 : -1;
    const o = g.nv;
    for (const p of rows[e]) g.vert(p[0], p[1], sections[e].z, 0, 0, s, p[0], p[1]);
    for (let i = 2; i < m; i++) s > 0 ? g.tri(o, o + i - 1, o + i) : g.tri(o, o + i, o + i - 1);
  }
  g.use(under);
  for (let j = 0; j + 1 < sections.length; j++) {
    const a = sections[j];
    const b = sections[j + 1];
    g.face([-a.a, a.y0, a.z], [a.a, a.y0, a.z], [b.a, b.y0, b.z], [-b.a, b.y0, b.z]);
  }
}

export function bullwheel(g: Geo, r: number, y: number, seg = 40, spokes = 8) {
  g.push().move(0, y, 0);
  g.use(MATS.yellow);
  g.lathe([[r - 0.16, -0.09], [r + 0.02, -0.09], [r + 0.02, -0.035], [r - 0.05, 0], [r + 0.02, 0.035], [r + 0.02, 0.09], [r - 0.16, 0.09], [r - 0.16, -0.09]], seg);
  for (let i = 0; i < spokes; i++) {
    g.push().ry((i / spokes) * Math.PI * 2);
    g.box(r / 2, 0, 0, r - 0.3, 0.14, 0.12);
    g.pop();
  }
  g.use(MATS.darkSteel).cyl([0, -0.22, 0], [0, 0.25, 0], 0.32, 0.32, 16);
  g.pop();
}

/** Station interior machinery: rail, tyre conveyors and wheel. Y is the rail height. */
function machinery(g: Geo, half: number, y: number, len: number, detail: boolean) {
  g.use(MATS.galvanised);
  const u: P3[] = [[-half, y + 0.17, -len]];
  for (let i = 0; i <= 12; i++) {
    const a = Math.PI - (i / 12) * Math.PI;
    u.push([Math.cos(a) * half, y + 0.17, Math.sin(a) * half]);
  }
  u.push([half, y + 0.17, -len]);
  g.tube(u, 0.07, detail ? 8 : 4);
  bullwheel(g, half - 0.18, y + 0.02, detail ? 40 : 16, detail ? 8 : 4);
  if (!detail) return;
  for (const s of [-1, 1]) {
    const n = Math.floor((len - 0.5) / 0.52);
    for (let i = 0; i < n; i++) {
      const z = -0.3 - i * 0.52;
      g.use(MATS.rubber).cyl([s * half - 0.06, y + 0.3, z], [s * half + 0.06, y + 0.3, z], 0.21, 0.21, 12);
      g.use(MATS.grey).cyl([s * half - 0.07, y + 0.3, z], [s * half + 0.07, y + 0.3, z], 0.09, 0.09, 8);
    }
    g.use(MATS.darkSteel).box(s * (half - 0.3), y + 0.33, -len / 2, 0.12, 0.2, len - 0.6);
  }
}

/** Where the hut of the operator stands: metres to the right of the turning wheel and behind it. */
export function hutAt(spec: LiftSpec, top: boolean): [number, number] {
  const g = spec.gauge / 2;
  // At the top it stands beside the carriers that go down, with a view of the ramp and out of the way of those who leave.
  if (top && spec.type === 'chair_lift') return [g + chairWidth(spec.seats) / 2 + 2.45, -0.6];
  if (top && spec.type === 'drag_lift') return [g + 3, 0];
  if (spec.type === 'chair_lift') return spec.detachable ? [(0.4 * spec.gauge) / REF_GAUGE, g + 4.6] : [-g - 3.4, g + 2.2];
  return spec.type === 'drag_lift' ? [-g - 3.2, 2.6] : [0.4, g + 4.2];
}

/** Glazed hut of the operator. */
export function stationHut(detail: boolean): Geo {
  const g = new Geo(detail ? 1600 : 700);
  const w = 2.5;
  const d = 2.3;
  const h = 2.55;
  // The plinth reaches down to the slope below the platform.
  g.use(MATS.concrete).box(0, -1.4, 0, w + 0.12, 2.8, d + 0.12, 0.03);
  g.use({ ...MATS.timber, color: 0x7a5636 });
  g.box(0, 0.45, 0, w, 0.9, d);
  g.box(0, h - 0.12, 0, w, 0.24, d);
  g.use(MATS.anthracite);
  for (const a of [-1, 1]) for (const b of [-1, 1]) g.box(a * (w / 2 - 0.05), 1.66, b * (d / 2 - 0.05), 0.1, 1.56, 0.1);
  if (detail) for (const b of [-1, 1]) g.box(0, 1.66, b * (d / 2 - 0.05), 0.06, 1.56, 0.06);
  g.use(MATS.glass).box(0, 1.66, 0, w - 0.1, 1.54, d - 0.1);
  g.use(MATS.sheet).box(0, h + 0.05, 0, w + 0.7, 0.1, d + 0.7, 0.02);
  g.snowCap(0, h + 0.1, 0, w + 0.62, d + 0.62, 0.34, 0.03, 4);
  return g;
}

/** Mat level with the snow where people get on and off: ribbed rubber between steel edges, 1 m wide and MAT long, to be stretched. */
export const MAT = 5.04;
export function stationMat(): Geo {
  const g = new Geo(700);
  g.use({ ...MATS.rubber, color: 0x3c4043 }).box(0, -0.02, 0, 1, 0.06, MAT);
  g.use({ ...MATS.rubber, color: 0x24272a });
  for (let i = 0; i < 12; i++) g.box(0, 0.011, (i - 5.5) * 0.42, 0.96, 0.006, 0.05);
  g.use({ ...MATS.yellow, snow: 0 });
  for (const e of [-1, 1]) g.box(e * 0.5, 0, 0, 0.03, 0.05, MAT);
  return g;
}
/** Metres before the turning wheel between which the mat lies, and its width. */
export function matAt(spec: LiftSpec, top: boolean): [number, number, number] {
  const wide = 0.5 * spec.seats + 0.7;
  if (top) return [unloadAt(spec) - 0.1, unloadAt(spec) + (spec.detachable ? 4.2 : 3), wide];
  return spec.detachable ? [1.4, 9.8, wide] : [1.1, 5.4, wide];
}

/** Terminal of a detachable chair lift: long capsule housing on two pillars. */
export function chairTerminal(railUp: number, T: number, detail: boolean): Geo {
  const g = new Geo(detail ? 16000 : 2000);
  const half = REF_GAUGE / 2;
  const a = half + 1.25;
  const y0 = railUp + 0.5;
  const y1 = y0 + 2.65;
  const shell: Mat = { ...MATS.white, snow: 0 };
  capsule(
    g,
    [
      { z: -T - 0.55, a: a - 0.5, y0: y0 + 0.5, y1: y1 - 0.75 },
      { z: -T - 0.15, a: a - 0.14, y0: y0 + 0.12, y1: y1 - 0.22 },
      { z: -T + 0.6, a, y0, y1 },
      { z: -T / 2, a, y0, y1 },
      { z: half, a, y0, y1 },
      { z: half + 1.4, a: a - 0.1, y0: y0 + 0.02, y1: y1 - 0.15 },
      { z: half + 2.3, a: a - 0.75, y0: y0 + 0.15, y1: y1 - 0.7 },
    ],
    1.35, detail ? 7 : 3, shell, { ...MATS.machine, ao: 0.4 },
  );
  // Side skirts that hide the grips.
  g.use(MATS.anthracite);
  for (const s of [-1, 1]) g.box(s * (a - 0.03), y0 - 0.2, (-T + half) / 2, 0.06, 0.52, T + half - 0.6);
  // Ribbon window with posts.
  g.use(MATS.glass);
  for (const s of [-1, 1]) g.box(s * (a + 0.005), y0 + 0.88, (-T + half) / 2, 0.05, 0.85, T + half - 2.2, 0.01);
  if (detail) {
    g.use(MATS.anthracite);
    for (const s of [-1, 1]) {
      for (let z = -T + 1.4; z < half - 0.4; z += 2.05) g.box(s * (a + 0.02), y0 + 0.88, z, 0.05, 0.9, 0.07);
      g.box(s * (a + 0.012), y0 + 0.42, (-T + half) / 2, 0.06, 0.06, T + half - 2.1);
      g.box(s * (a + 0.012), y0 + 1.34, (-T + half) / 2, 0.06, 0.06, T + half - 2.1);
    }
    for (let z = -T + 2.5; z < half; z += 4.1) {
      g.use({ ...MATS.grey, snow: 0 });
      for (const s of [-1, 1]) g.box(s * (a + 0.004), y0 + 0.2, z, 0.02, 0.4, 0.03);
    }
  }
  // Red accent stripe.
  g.use({ ...PAINT_SNOWLESS });
  for (const s of [-1, 1]) g.box(s * (a + 0.006), y0 + 0.14, (-T + half) / 2, 0.03, 0.16, T + half - 1.0);
  g.snowCap(0, y1 - 0.06, (-T + half) / 2 + 0.3, 2 * a - 1.7, T + half - 0.8, 0.42, 0.0, 5);
  machinery(g, half, railUp, T - 0.4, detail);
  // Pillars and the girder between them.
  g.use(MATS.concrete);
  g.box(0, railUp / 2 - 1.2, -T + 5.2, 1.0, railUp + 1.9, 2.0, 0.06);
  g.box(0, railUp / 2 - 1.2, -0.6, 1.5, railUp + 1.9, 3.0, 0.06);
  g.use(MATS.darkSteel).box(0, railUp + 0.32, -T / 2 + 0.6, 0.9, 0.34, T - 1.5, 0.02);
  return g;
}
const PAINT_SNOWLESS: Mat = { ...MATS.paint, snow: 0 };

/** Fixed-grip terminal: open wheel on a pillar with the drive under a cover. */
export function fixedTerminal(railUp: number, detail: boolean): Geo {
  const g = new Geo(detail ? 9000 : 1500);
  const half = REF_GAUGE / 2;
  bullwheel(g, half - 0.03, railUp, detail ? 48 : 20, detail ? 10 : 5);
  g.use(MATS.concrete).box(0, -0.3, 0.1, 2.3, 1.9, 2.9, 0.08);
  g.use(MATS.galvanised);
  g.box(0, railUp / 2 + 0.2, 0.55, 0.62, railUp - 0.6, 0.95, 0.04);
  g.box(0, railUp + 0.75, -0.3, 0.75, 0.42, 3.8, 0.04);
  g.box(0, railUp / 2 + 0.55, 1.35, 0.4, railUp + 0.4, 0.4, 0.03);
  g.use(PAINT_SNOWLESS);
  g.box(0, railUp + 1.55, -0.1, 1.9, 1.35, 3.4, 0.14);
  if (detail) {
    g.use(MATS.machine);
    for (const s of [-1, 1]) for (let i = 0; i < 5; i++) g.box(s * 0.955, railUp + 1.35 + i * 0.13, 0.7, 0.02, 0.05, 1.0);
    g.use(MATS.galvanised);
    for (const s of [-1, 1]) {
      g.box(s * 1.25, railUp + 0.72, -0.1, 0.55, 0.04, 3.4);
      for (const z of [-1.7, 0, 1.6]) g.cyl([s * 1.5, railUp + 0.72, z], [s * 1.5, railUp + 1.8, z], 0.02, 0.02, 6);
      g.tube([[s * 1.5, railUp + 1.8, -1.7], [s * 1.5, railUp + 1.8, 1.6]], 0.02, 6);
      g.tube([[s * 1.5, railUp + 1.25, -1.7], [s * 1.5, railUp + 1.25, 1.6]], 0.016, 6);
    }
  }
  g.snowCap(0, railUp + 2.22, -0.1, 1.85, 3.35, 0.4, 0.05, 5);
  return g;
}

interface Hall {
  /** Half width, front and back along Z, eaves height. */
  w: number;
  z0: number;
  z1: number;
  h: number;
  /** Side openings. */
  open: [number, number];
  openH: number;
  front: number;
}

/** Station hall: timber and glass over a concrete base, flat roof with deep eaves. */
function hall(g: Geo, H: Hall, detail: boolean, accent: Mat) {
  const t = 0.3;
  const { w, z0, z1, h } = H;
  const len = z1 - z0;
  const mid = (z0 + z1) / 2;
  g.use({ ...MATS.concrete, snow: 0, color: 0x9a9c9c }).box(0, -1.55, mid, 2 * w + 0.8, 3.1, len + 0.8, 0.05);
  // Side walls around the openings.
  for (const s of [-1, 1]) {
    const seg = (a: number, b: number, y0: number, y1: number, m: Mat, off = 0, th = t) => {
      g.use(m).box(s * (w - th / 2 + off), (y0 + y1) / 2, (a + b) / 2, th, y1 - y0, b - a);
    };
    const [o0, o1] = H.open;
    const base: Mat = MATS.concrete;
    for (const [a, b] of [[z0, o0], [o1, z1]]) {
      seg(a, b, 0, 1.0, base);
      seg(a, b, 1.0, H.openH + 0.35, MATS.glass, -0.08, 0.1);
      if (detail) {
        const n = Math.max(1, Math.round((b - a) / 1.9));
        for (let i = 0; i <= n; i++) seg(a + ((b - a - 0.1) * i) / n, a + ((b - a - 0.1) * i) / n + 0.1, 1.0, H.openH + 0.35, MATS.anthracite, 0, 0.18);
        seg(a, b, (H.openH + 1.3) / 2, (H.openH + 1.3) / 2 + 0.08, MATS.anthracite, 0, 0.16);
      }
    }
    seg(z0, z1, H.openH + 0.35, h, { ...MATS.planks, color: 0x8a5c34 });
    for (const z of [o0, o1]) seg(z - 0.18, z + 0.18, 0, H.openH + 0.35, MATS.darkSteel, 0.05, 0.4);
  }
  // Glazed back wall; the leaves of its door stand open.
  const d = HEAD_DOOR;
  const top = HEAD_DOOR_H;
  for (const s of [-1, 1]) {
    g.use(MATS.concrete).box((s * (w + d)) / 2, 0.5, z1 - t / 2, w - d, 1, t);
    g.use(MATS.glass).box((s * (w - 0.4 + d)) / 2, (0.8 + top) / 2, z1 - 0.2, w - 0.4 - d, top - 0.8, 0.1);
  }
  g.use(MATS.glass).box(0, (top + h - 1.4) / 2, z1 - 0.2, 2 * w - 0.8, h - 1.4 - top, 0.1);
  g.use(MATS.anthracite);
  const cols = detail ? Math.round(w) : 4;
  for (let i = 0; i <= cols; i++) {
    const x = -w + 0.4 + ((2 * w - 0.8) * i) / cols;
    const low = Math.abs(x) < d + 0.1 ? top : 0;
    g.box(x, (low + h) / 2, z1 - 0.18, 0.12, h - low, 0.2);
  }
  if (detail) for (let y = 2.6 + 2.2; y < h - 1; y += 2.2) g.box(0, y, z1 - 0.18, 2 * w - 0.8, 0.1, 0.18);
  g.use(MATS.darkSteel).box(0, top + 0.09, z1 - 0.2, 2 * d + 0.5, 0.18, 0.42);
  for (const s of [-1, 1]) {
    g.use(MATS.darkSteel).box(s * (d + 0.12), top / 2, z1 - 0.2, 0.24, top, 0.42);
    if (!detail) continue;
    // Leaf, pushed to the side in front of the pane next to it.
    const x = s * (d + 0.28 + d / 2);
    g.use(MATS.anthracite);
    for (const e of [-1, 1]) g.box(x + e * (d / 2 - 0.04), top / 2, z1 - 0.52, 0.08, top - 0.06, 0.06);
    for (const y of [0.08, 1.05, top - 0.08]) g.box(x, y, z1 - 0.52, d - 0.16, y > 1 && y < 2 ? 0.07 : 0.1, 0.05);
    g.use(MATS.glass).box(x, top / 2, z1 - 0.52, d - 0.16, top - 0.2, 0.02);
  }
  if (detail) g.use(MATS.rubber).box(0, 0.008, z1 - 1.1, 2 * d - 0.3, 0.016, 1.3);
  g.use({ ...MATS.planks, color: 0x8a5c34 }).box(0, h - 0.6, z1 - t / 2, 2 * w, 1.2, t);
  // Portal at the line.
  g.use({ ...MATS.planks, color: 0x8a5c34 });
  g.box(0, (H.front + h) / 2, z0 + t / 2, 2 * w, h - H.front, t);
  g.use(MATS.darkSteel);
  for (const s of [-1, 1]) g.box(s * (w - 0.25), H.front / 2, z0 + 0.25, 0.5, H.front, 0.5);
  g.use(accent).box(0, H.front + 0.2, z0 - 0.02, 2 * w - 0.4, 0.34, 0.1);
  // Roof.
  g.use(MATS.sheet).box(0, h + 0.2, mid, 2 * w + 2.6, 0.4, len + 2.8, 0.05);
  g.use({ ...MATS.planks, color: 0x9a6c40, ao: 0.6 }).box(0, h - 0.04, mid, 2 * w + 2.3, 0.08, len + 2.5);
  g.snowCap(0, h + 0.4, mid, 2 * w + 2.4, len + 2.6, 0.5, 0.04, 6);
  if (detail) {
    g.use(MATS.darkSteel).shade(0.7);
    for (let z = z0 + 2.4; z < z1; z += 4.2) g.box(0, h - 0.4, z, 2 * w - 0.6, 0.6, 0.24);
    g.use(MATS.galvanised);
    for (const x of [-w * 0.5, w * 0.4]) {
      g.cyl([x, h + 0.4, mid + 3], [x, h + 1.7, mid + 3], 0.3, 0.3, 12);
      g.cyl([x, h + 1.7, mid + 3], [x, h + 1.78, mid + 3], 0.45, 0.45, 12);
    }
  }
}

export const GONDOLA_HALL: Hall = { w: 7.4, z0: -22, z1: 9.5, h: 7.6, open: [-10.5, -3], openH: 2.9, front: 5.4 };
export const TRAM_HALL: Hall = { w: 9.6, z0: -18, z1: 9, h: 13, open: [-11, -5], openH: 3.1, front: 10.6 };

export function gondolaTerminal(railUp: number, T: number, detail: boolean, enclosed: boolean): Geo {
  const g = new Geo(detail ? 20000 : 2500);
  const half = REF_GAUGE / 2;
  if (enclosed) {
    hall(g, GONDOLA_HALL, detail, PAINT_SNOWLESS);
    if (!detail) {
      g.use(MATS.machine).box(0, railUp + 0.7, -9, 7.6, 1.0, 23);
      return g;
    }
  }
  const y0 = railUp + 0.5;
  capsule(
    g,
    [
      { z: -T - 0.3, a: half + 0.55, y0: y0 + 0.3, y1: y0 + 1.0 },
      { z: -T + 0.3, a: half + 0.85, y0, y1: y0 + 1.45 },
      { z: half + 0.6, a: half + 0.85, y0, y1: y0 + 1.45 },
      { z: half + 1.3, a: half + 0.5, y0: y0 + 0.2, y1: y0 + 1.0 },
    ],
    0.8, detail ? 5 : 2, { ...MATS.white, snow: 0 }, { ...MATS.machine, ao: 0.4 },
  );
  machinery(g, half, railUp, T - 0.3, detail);
  g.use(MATS.concrete);
  g.box(0, railUp / 2 - 1.0, -T + 6, 0.9, railUp + 1.9, 1.7, 0.05);
  g.box(0, railUp / 2 - 1.0, -0.4, 1.4, railUp + 1.9, 2.4, 0.05);
  if (!enclosed) {
    g.snowCap(0, y0 + 1.42, (-T + half) / 2, half * 2 + 0.5, T + half - 0.6, 0.42, 0, 5);
    g.use(MATS.concrete).box(0, -1.45, (-T + half) / 2 + 3, half * 2 + 5, 2.9, T + half - 3, 0.05);
  }
  if (detail) {
    // Yellow line and posts that keep people off the track.
    g.use({ ...MATS.yellow, snow: 0 });
    for (const s of [-1, 1]) g.box(s * (half + 1.35), 0.012, -7, 0.1, 0.02, 12);
    g.use(MATS.galvanised);
    for (const s of [-1, 1])
      for (const [a, b] of [[-19, -11], [-2.4, 3]]) {
        for (let z = a; z <= b + 0.01; z += (b - a) / 4) g.cyl([s * (half + 1.5), 0, z], [s * (half + 1.5), 1.05, z], 0.022, 0.022, 6);
        for (const y of [0.55, 1.05]) g.tube([[s * (half + 1.5), y, a], [s * (half + 1.5), y, b]], 0.02, 6);
      }
  }
  return g;
}

export function tramTerminal(railUp: number, detail: boolean): Geo {
  const g = new Geo(detail ? 14000 : 2000);
  hall(g, TRAM_HALL, detail, PAINT_SNOWLESS);
  g.use(MATS.concrete);
  g.box(0, railUp / 2 + 0.4, -2, 2.0, railUp + 2.8, 12, 0.1);
  // Docks: platforms on both sides of each cabin.
  for (const s of [-1, 1]) {
    g.use(MATS.darkSteel).box(s * 4.75, railUp + 0.55, -6, 0.9, 0.5, 14, 0.03);
    if (!detail) continue;
    g.use(MATS.galvanised);
    for (const x of [2.75, 6.75]) {
      for (let z = -16.5; z <= -11.4; z += 1.7) g.cyl([s * x, 0, z], [s * x, 1.1, z], 0.025, 0.025, 6);
      for (const y of [0.55, 1.1]) g.tube([[s * x, y, -16.5], [s * x, y, -11.4]], 0.022, 6);
    }
    g.use({ ...MATS.yellow, snow: 0 }).box(s * 6.68, 0.012, -7.5, 0.1, 0.02, 7);
  }
  return g;
}

/** Arrow on the floor of a station that points to -Z. */
export function floorArrow(): Geo {
  const g = new Geo(40);
  g.use({ ...MATS.green, snow: 0 });
  for (const s of [-1, 1]) {
    const p = (x: number, z: number): P3 => [s * x, 0.006, z];
    const q = [p(0, -0.34), p(0.3, 0.02), p(0.3, 0.24), p(0, -0.12)];
    if (s > 0) q.reverse();
    g.face(...q);
  }
  return g;
}

/** Board over the door through which people leave: a skier under an arrow, on both faces. Lower edge at y = 0. */
export function exitBoard(): Geo {
  const g = new Geo(900);
  g.use({ ...MATS.green, snow: 0 }).box(0, 0.24, 0, 1.7, 0.48, 0.07, 0.015);
  g.use({ ...MATS.white, snow: 0 });
  for (const s of [-1, 1]) {
    g.push().ry(s > 0 ? 0 : Math.PI).move(0, 0.24, 0.037);
    const bar = (x0: number, y0: number, x1: number, y1: number, w: number) =>
      g.push().move((x0 + x1) / 2, (y0 + y1) / 2, 0).rz(Math.atan2(y1 - y0, x1 - x0)).box(0, 0, 0, Math.hypot(x1 - x0, y1 - y0) + w * 0.6, w, 0.008).pop();
    // Arrow ahead.
    for (const x of [-0.52, 0.52]) {
      bar(x, -0.15, x, 0.13, 0.05);
      bar(x, 0.15, x - 0.11, 0.03, 0.05);
      bar(x, 0.15, x + 0.11, 0.03, 0.05);
    }
    // Skier.
    g.push().move(0.05, 0.145, 0).cyl([0, 0, -0.004], [0, 0, 0.004], 0.042, 0.042, 12).pop();
    bar(0.02, 0.08, -0.07, -0.02, 0.06);
    bar(-0.07, -0.02, 0.03, -0.07, 0.05);
    bar(0.03, -0.07, -0.03, -0.15, 0.045);
    bar(0.01, 0.06, 0.12, 0.01, 0.03);
    bar(0.12, 0.03, 0.03, -0.17, 0.014);
    bar(-0.2, -0.14, 0.18, -0.2, 0.024);
    g.pop();
  }
  return g;
}

/** Drive or return station of a drag lift. */
export function dragTerminal(railUp: number, detail: boolean): Geo {
  const g = new Geo(detail ? 6000 : 1000);
  const r = 3.4 / 2;
  bullwheel(g, r - 0.03, railUp, detail ? 32 : 14, 6);
  g.use(MATS.concrete).box(0, -0.35, 0.3, 1.5, 1.4, 2.2, 0.06);
  g.use(MATS.galvanised);
  g.cyl([0, 0.3, 0.5], [0, railUp + 0.35, 0.05], 0.2, 0.16, 14);
  for (const s of [-1, 1]) g.tube([[s * 0.55, 0.3, 1.1], [0, railUp * 0.78, 0.25]], 0.07, 8);
  g.use(PAINT_SNOWLESS).box(0, railUp + 0.62, 0, 0.95, 0.75, 1.7, 0.1);
  g.snowCap(0, railUp + 0.99, 0, 0.92, 1.66, 0.24, 0.03, 4);
  return g;
}

/** Open platform with a canopy beside the track, `room`: middle of the waiting room; the track runs along Z through the origin, floor level y = 0. */
export function trainStation(detail: boolean, room = 6): Geo {
  const g = new Geo(detail ? 6000 : 1200);
  const L = 40;
  for (const s of [1]) {
    const x = s * 4.35;
    g.use(MATS.concrete).box(x, -1.6, 0, 5.6, 3.2, L, 0.05);
    g.use(MATS.white).box(x - s * 2.55, 0.012, 0, 0.12, 0.02, L);
    const n = detail ? 7 : 4;
    g.use(MATS.darkSteel);
    for (let i = 0; i < n; i++) {
      const z = -L / 2 + 3 + ((L - 6) * i) / (n - 1);
      g.box(x + s * 0.6, 1.75, z, 0.26, 3.5, 0.26, 0.02);
      g.box(x, 3.55, z, 5.4, 0.22, 0.2);
    }
    g.use({ ...MATS.planks, color: 0x8a5c34, ao: 0.6 }).box(x, 3.7, 0, 5.8, 0.08, L - 3);
    g.use(MATS.sheet).box(x, 3.82, 0, 6.2, 0.16, L - 2.4, 0.02);
    g.snowCap(x, 3.9, 0, 6.05, L - 2.6, 0.42, 0.03, 5);
    // Waiting room with a glazed front.
    g.use({ ...MATS.timber, color: 0x7a5636, snow: 0 }).box(x + s * 1.85, 1.32, room, 1.7, 2.64, 9, 0.02);
    g.use(MATS.glass).box(x + s * 0.99, 1.55, room, 0.06, 1.3, 7);
    if (detail) {
      g.use(MATS.anthracite);
      for (let i = 0; i <= 5; i++) g.box(x + s * 0.95, 1.55, room - 3.5 + i * 1.4, 0.06, 1.36, 0.06);
      for (const q of [0.87, 2.23]) g.box(x + s * 0.95, q, room, 0.07, 0.06, 7.1);
    }
  }
  return g;
}
