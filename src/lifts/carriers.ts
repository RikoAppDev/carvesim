import { Geo, MATS, type Mat, type P3 } from '../props/kit/geo';

/*
 * Carriers hang from the grip at the origin; -Z is the direction of travel. The seat surface lies at y = -3.0,
 * a gondola floor at y = -3.9, matching `seat` in profile.ts.
 */

const PAINT = MATS.paint;
const SEAT_Y = -3.0;

export const chairWidth = (seats: number) => seats * 0.5 + 0.1;

function grip(g: Geo, detachable: boolean) {
  g.use(MATS.darkSteel);
  g.box(0, -0.06, 0, 0.13, 0.17, 0.42, 0.02);
  g.box(0.09, 0.0, 0, 0.08, 0.12, 0.3, 0.015);
  if (detachable) {
    g.cyl([-0.2, 0.05, 0.1], [0.24, 0.05, 0.1], 0.045, 0.045, 10);
    g.cyl([0.2, 0.05, -0.16], [0.26, 0.05, -0.16], 0.07, 0.07, 12);
    g.cyl([0.2, 0.05, 0.16], [0.26, 0.05, 0.16], 0.07, 0.07, 12);
    g.use(MATS.galvanised).tube([[0.0, 0.03, -0.24], [0.06, 0.1, -0.12], [0.06, 0.1, 0.12], [0, 0.03, 0.24]], 0.024, 6);
  }
}

/** Seat and back as one padded shell with a rounded front edge. */
function cushions(g: Geo, seats: number, bubble: boolean) {
  const w = 0.5;
  for (let i = 0; i < seats; i++) {
    const x = (i - (seats - 1) / 2) * w;
    const h = w / 2 - 0.012;
    // Side profile, z to the back and y up, extruded across the seat.
    const seat: [number, number][] = [
      [-0.27, -0.085], [0.22, -0.045], [0.27, 0.0], [0.24, 0.03], [0.1, 0.0], [-0.12, 0.012], [-0.24, 0.02], [-0.285, -0.015], [-0.292, -0.05],
    ];
    const back: [number, number][] = [
      [0.21, 0.02], [0.285, 0.01], [0.325, 0.25], [0.4, 0.56], [0.375, 0.6], [0.335, 0.575], [0.275, 0.3],
    ];
    if (bubble) back[3] = [0.43, 0.72], (back[4] = [0.405, 0.76]), (back[5] = [0.365, 0.735]);
    for (const p of [seat, back]) {
      g.push().move(x, SEAT_Y, 0).ry(-Math.PI / 2);
      g.use(MATS.cushion).shade(0.9);
      // The local X axis now points to +Z of the chair.
      g.extrude(p.map(([a, b]) => [a, b] as [number, number]), -h, h, true);
      g.pop();
    }
    g.use(MATS.darkSteel);
    g.box(x, SEAT_Y - 0.1, 0.02, 0.05, 0.04, 0.46);
  }
}

export function chairNear(seats: number, detachable: boolean, bubble: boolean): Geo {
  const g = new Geo(6000);
  const W = chairWidth(seats);
  const h = W / 2;
  grip(g, detachable);
  // Hanger: a bent tube that clears the sheaves and meets the cross tube of the frame behind the backs.
  const top = SEAT_Y + 1.42;
  g.use(PAINT);
  const r = seats > 4 ? 0.055 : 0.042;
  g.tube([[0, -0.1, 0], [0, -0.42, 0.02], [0, -0.62, 0.12], [0, -0.82, 0.3], [0, -1.02, 0.4], [0, top, 0.44]], r, 12);
  g.use(MATS.darkSteel).box(0, top + 0.02, 0.44, 0.26, 0.17, 0.17, 0.02);
  g.cyl([-0.16, top, 0.44], [0.16, top, 0.44], 0.07, 0.07, 12);
  // Frame.
  g.use(PAINT);
  const f = 0.034;
  const bend = 0.16;
  g.tube(
    [
      [-h, SEAT_Y - 0.12, -0.18], [-h, SEAT_Y - 0.12, 0.2], [-h, SEAT_Y - 0.02, 0.33], [-h, top - bend, 0.44], [-h + 0.05, top - 0.05, 0.44], [-h + bend, top, 0.44],
      [h - bend, top, 0.44], [h - 0.05, top - 0.05, 0.44], [h, top - bend, 0.44], [h, SEAT_Y - 0.02, 0.33], [h, SEAT_Y - 0.12, 0.2], [h, SEAT_Y - 0.12, -0.18],
    ],
    f, 10,
  );
  g.tube([[-h, SEAT_Y - 0.12, 0.12], [h, SEAT_Y - 0.12, 0.12]], 0.026, 8);
  g.tube([[-h, SEAT_Y - 0.12, -0.14], [h, SEAT_Y - 0.12, -0.14]], 0.022, 8);
  g.tube([[-h, SEAT_Y + 0.42, 0.392], [h, SEAT_Y + 0.42, 0.392]], 0.022, 8);
  // Arm rests at the ends.
  g.use(MATS.rubber);
  for (const s of [-1, 1]) g.box(s * h, SEAT_Y + 0.24, 0.12, 0.05, 0.035, 0.34, 0.01);
  g.use(PAINT);
  for (const s of [-1, 1]) g.tube([[s * h, SEAT_Y + 0.22, 0.3], [s * h, SEAT_Y + 0.22, -0.03], [s * h, SEAT_Y - 0.1, -0.1]], 0.016, 6);
  cushions(g, seats, bubble);
  // Number plate on the back.
  g.use(MATS.white).box(0, SEAT_Y + 0.5, 0.45, 0.34, 0.22, 0.012);
  g.snowCap(0, top + 0.03, 0.44, Math.max(0.3, W - 0.5), 0.05, 0.035, 0.005, 2);
  return g;
}

/** Restraint bar with footrests, about its pivot on the frame; rotated up in the stations. */
export const BAR_PIVOT: P3 = [0, SEAT_Y + 0.5, 0.3];
export function chairBar(seats: number): Geo {
  const g = new Geo(3000);
  const h = chairWidth(seats) / 2 - 0.05;
  const [, py, pz] = BAR_PIVOT;
  const p = (x: number, y: number, z: number): P3 => [x, SEAT_Y + y - py, z - pz];
  g.use(PAINT);
  for (const s of [-1, 1]) g.tube([p(s * h, 0.5, 0.3), p(s * h, 0.42, -0.1), p(s * h, 0.27, -0.36), p(s * (h - 0.06), 0.25, -0.4)], 0.019, 8);
  g.use(MATS.rubber).tube([p(-h + 0.06, 0.25, -0.4), p(h - 0.06, 0.25, -0.4)], 0.026, 8);
  g.use(PAINT);
  for (let i = 0; i < seats; i++) {
    const x = (i - (seats - 1) / 2) * 0.5;
    g.tube([p(x, 0.25, -0.4), p(x, -0.1, -0.47), p(x, -0.42, -0.42), p(x, -0.5, -0.38)], 0.015, 6);
    g.tube([p(x - 0.19, -0.5, -0.38), p(x + 0.19, -0.5, -0.38)], 0.02, 6);
  }
  return g;
}

/** Weather hood of a bubble chair, about the same pivot. */
export function bubbleHood(seats: number): Geo {
  const g = new Geo(1000);
  const h = chairWidth(seats) / 2 + 0.06;
  const [, py, pz] = BAR_PIVOT;
  const prof = (v: number): [number, number] => {
    // From the upper back over the heads to the knees.
    const a = -0.25 + v * 2.35;
    return [SEAT_Y + 0.42 + Math.cos(a) * 0.86 - py, 0.12 - Math.sin(a) * 0.82 - pz];
  };
  g.use(MATS.glass);
  g.sheet(14, 16, (u, v) => {
    const x = (u * 2 - 1) * h;
    const [y, z] = prof(v);
    const e = Math.pow(Math.abs(u * 2 - 1), 8);
    return [x, y - e * 0.13 * Math.cos(-0.25 + v * 2.35), z + e * 0.13 * Math.sin(-0.25 + v * 2.35)];
  });
  return g;
}

export function chairMid(seats: number, bar = true): Geo {
  const g = new Geo(400);
  const W = chairWidth(seats);
  const h = W / 2;
  const top = SEAT_Y + 1.42;
  g.use(MATS.darkSteel).box(0, -0.04, 0, 0.2, 0.2, 0.4);
  g.use(PAINT);
  g.tube([[0, 0, 0], [0, -0.5, 0.05], [0, -1.0, 0.4], [0, top, 0.44]], 0.05, 5, false);
  g.tube([[-h, SEAT_Y - 0.1, -0.1], [-h, SEAT_Y - 0.05, 0.3], [-h, top, 0.44], [h, top, 0.44], [h, SEAT_Y - 0.05, 0.3], [h, SEAT_Y - 0.1, -0.1]], 0.036, 5, false);
  g.use(MATS.cushion);
  g.box(0, SEAT_Y - 0.03, 0, W - 0.12, 0.1, 0.52);
  g.push().move(0, SEAT_Y + 0.3, 0.33).rx(0.18).box(0, 0, 0, W - 0.12, 0.6, 0.07).pop();
  if (bar) {
    g.use(PAINT);
    g.box(0, SEAT_Y + 0.25, -0.4, W - 0.2, 0.05, 0.05);
    g.box(0, SEAT_Y - 0.5, -0.38, W - 0.3, 0.05, 0.05);
    for (const s of [-1, 1]) g.box(s * (h - 0.05), SEAT_Y + 0.36, -0.05, 0.04, 0.05, 0.7);
  }
  return g;
}

/** One metre wide; scaled in x to the width of the chair. */
export function chairFar(): Geo {
  const g = new Geo(100);
  const top = SEAT_Y + 1.42;
  g.use(PAINT);
  g.box(0, -0.8, 0.2, 0.05, 1.6, 0.09);
  g.box(0, top, 0.44, 1, 0.09, 0.09);
  for (const s of [-1, 1]) g.box(s * 0.48, SEAT_Y + 0.66, 0.4, 0.035, 1.5, 0.09);
  g.use(MATS.cushion);
  g.box(0, SEAT_Y - 0.03, 0, 0.95, 0.12, 0.55);
  g.box(0, SEAT_Y + 0.32, 0.35, 0.95, 0.6, 0.09);
  return g;
}

/* ------------------------------------------------------------------ cabins */

export interface CabinShape {
  /** Half width, half length, height of the body, floor level below the grip. */
  a: number;
  b: number;
  h: number;
  floor: number;
  corner: number;
  /** Lower and upper edge of the windows above the floor. */
  sill: number;
  head: number;
  doors: number;
  bench: boolean;
  racks: boolean;
}

export const GONDOLA: CabinShape = { a: 1.0, b: 1.13, h: 2.2, floor: -3.9, corner: 0.34, sill: 0.62, head: 1.98, doors: 1, bench: true, racks: true };
export const TRAM: CabinShape = { a: 1.75, b: 3.3, h: 2.75, floor: -8.2, corner: 0.45, sill: 1.0, head: 2.25, doors: 2, bench: false, racks: false };
export const TRAIN: CabinShape = { a: 1.33, b: 7.6, h: 2.9, floor: 0, corner: 0.3, sill: 0.95, head: 2.2, doors: 3, bench: true, racks: false };

type Ring = [number, number][];

function ring(a: number, b: number, r: number, k = 5): Ring {
  const out: Ring = [];
  r = Math.min(r, a * 0.95, b * 0.95);
  for (const [sx, sz, a0] of [[1, 1, 0], [-1, 1, 1], [-1, -1, 2], [1, -1, 3]] as const)
    for (let i = 0; i <= k; i++) {
      const t = ((a0 + i / k) * Math.PI) / 2;
      out.push([sx * (a - r) + r * Math.cos(t), sz * (b - r) + r * Math.sin(t)]);
    }
  return out;
}

/** Skin between horizontal rings; `inside` flips it. */
function loft(g: Geo, rings: { y: number; p: Ring }[], inside = false) {
  const m = rings[0].p.length;
  const base = g.nv;
  let v = 0;
  for (let j = 0; j < rings.length; j++) {
    const { y, p } = rings[j];
    const up = rings[Math.min(j + 1, rings.length - 1)];
    const dn = rings[Math.max(j - 1, 0)];
    if (j) v += Math.hypot(y - rings[j - 1].y, p[0][0] - rings[j - 1].p[0][0]);
    let u = 0;
    for (let i = 0; i <= m; i++) {
      const q = p[i % m];
      const n = p[(i + 1) % m];
      const l = p[(i + m - 1) % m];
      let tx = n[0] - l[0];
      let tz = n[1] - l[1];
      const tl = Math.hypot(tx, tz) || 1;
      tx /= tl;
      tz /= tl;
      const nx = tz;
      const nz = -tx;
      const out = (up.p[i % m][0] - dn.p[i % m][0]) * nx + (up.p[i % m][1] - dn.p[i % m][1]) * nz;
      const dy = up.y - dn.y || 1e-3;
      const s = inside ? -1 : 1;
      if (i) u += Math.hypot(q[0] - l[0], q[1] - l[1]);
      g.vert(q[0], y, q[1], nx * dy * s, -out * s, nz * dy * s, u, v);
    }
  }
  for (let j = 0; j + 1 < rings.length; j++)
    for (let i = 0; i < m; i++) {
      const o = base + j * (m + 1) + i;
      const c = o + m + 1;
      // Rings run counter-clockwise from +X to +Z, so the outside is on the right of travel.
      if (inside) {
        g.tri(o, o + 1, c);
        g.tri(o + 1, c + 1, c);
      } else {
        g.tri(o, c, o + 1);
        g.tri(o + 1, c, c + 1);
      }
    }
}

function lid(g: Geo, y: number, p: Ring, up: boolean) {
  const o = g.nv;
  for (const q of p) g.vert(q[0], y, q[1], 0, up ? 1 : -1, 0, q[0], q[1]);
  for (let i = 2; i < p.length; i++) up ? g.tri(o, o + i, o + i - 1) : g.tri(o, o + i - 1, o + i);
}

/** Vertical posts between the panes: position along the outline and half width. */
function posts(c: CabinShape): { x: number; z: number; w: number; side: boolean }[] {
  const out: { x: number; z: number; w: number; side: boolean }[] = [];
  const doorHalf = c.doors > 1 ? 0.75 : 0.42;
  const gap = (2 * c.b) / c.doors;
  for (const s of [-1, 1]) {
    for (let d = 0; d < c.doors; d++) {
      const z = -c.b + gap * (d + 0.5);
      for (const e of [-1, 1]) out.push({ x: s * c.a, z: z + e * doorHalf, w: 0.03, side: true });
      out.push({ x: s * c.a, z, w: 0.022, side: true });
      if (d) out.push({ x: s * c.a, z: -c.b + gap * d, w: 0.03, side: true });
    }
    if (c.a > 1.2) out.push({ x: 0, z: s * c.b, w: 0.03, side: false });
  }
  return out;
}

const bulge = (t: number) => 1 - 0.055 * (2 * t - 1) * (2 * t - 1) * (2 * t - 1) * (2 * t - 1) - 0.03 * t;

export function cabinNear(c: CabinShape, body: Mat = PAINT): Geo {
  const g = new Geo(12000);
  const at = (y: number, inset = 0): { y: number; p: Ring } => {
    const k = bulge(Math.max(0, Math.min(1, y / c.h)));
    return { y: c.floor + y, p: ring(c.a * k - inset, c.b * k - inset, c.corner - inset) };
  };
  // Bumper, lower panel, waist line.
  g.use(MATS.rubber);
  loft(g, [at(-0.1, 0.1), at(-0.1, 0.0), at(0.02, -0.025), at(0.1, -0.025), at(0.12, 0.0)]);
  g.use(body);
  loft(g, [at(0.12), at(0.3), at(0.55), at(c.sill - 0.03), at(c.sill, 0.012)]);
  loft(g, [at(c.head, 0.012), at(c.head + 0.03), at(c.h - 0.12), at(c.h - 0.04, 0.03), at(c.h, 0.12), at(c.h + 0.05, 0.4), at(c.h + 0.06, 0.6)]);
  const roof = at(c.h + 0.06, 0.6);
  lid(g, roof.y, roof.p, true);
  g.use(MATS.machine);
  lid(g, c.floor - 0.1, at(-0.1, 0.1).p, false);
  // Window frames at the sill and the head.
  g.use(MATS.anthracite);
  loft(g, [at(c.sill, 0.012), at(c.sill, -0.006), at(c.sill + 0.045, -0.006), at(c.sill + 0.045, 0.02)]);
  loft(g, [at(c.head - 0.045, 0.02), at(c.head - 0.045, -0.006), at(c.head, -0.006), at(c.head, 0.012)]);
  for (const q of posts(c)) {
    const mk = (y: number, e: number, o: number): P3 => {
      const k = bulge(y / c.h);
      return q.side ? [q.x * k + Math.sign(q.x) * o, c.floor + y, q.z + e] : [q.x + e, c.floor + y, q.z * k + Math.sign(q.z) * o];
    };
    const m = 5;
    for (let j = 0; j < m; j++) {
      const y0 = 0.14 + ((c.head - 0.14) * j) / m;
      const y1 = 0.14 + ((c.head - 0.14) * (j + 1)) / m;
      const flip = q.side === Math.sign(q.side ? q.x : q.z) > 0;
      const a = [mk(y0, -q.w, 0.012), mk(y0, q.w, 0.012), mk(y1, q.w, 0.012), mk(y1, -q.w, 0.012)];
      const b = [mk(y0, -q.w, -0.03), mk(y0, q.w, -0.03), mk(y1, q.w, -0.03), mk(y1, -q.w, -0.03)];
      if (flip) {
        g.face(a[3], a[2], a[1], a[0]);
        g.face(...(b as [P3, P3, P3, P3]));
      } else {
        g.face(...(a as [P3, P3, P3, P3]));
        g.face(b[3], b[2], b[1], b[0]);
      }
    }
  }
  // Inner lining, floor and ceiling.
  g.use(MATS.grey).shade(0.75);
  loft(g, [at(0.02, 0.05), at(0.5, 0.05), at(c.sill, 0.04), at(c.sill, 0.0)], true);
  g.use(MATS.white).shade(0.7);
  loft(g, [at(c.head, 0.0), at(c.head, 0.04), at(c.h - 0.1, 0.07), at(c.h - 0.04, 0.25)], true);
  lid(g, c.floor + c.h - 0.04, at(c.h - 0.04, 0.25).p, false);
  g.use(MATS.rubber).shade(0.7);
  lid(g, c.floor, at(0.02, 0.05).p, true);
  if (c.bench) {
    const pairs = c.b > 3 ? Math.floor((2 * c.b - 1.2) / 1.7) : 1;
    for (let i = 0; i < pairs; i++) {
      const z0 = pairs === 1 ? 0 : -c.b + 0.6 + 1.7 * (i + 0.5);
      const reach = pairs === 1 ? c.b - 0.33 : 0.62;
      for (const s of [-1, 1]) {
        g.use(MATS.cushion).shade(0.8);
        const wide = pairs === 1 ? 2 * c.a - 0.45 : 2 * c.a - 0.5;
        g.box(0, c.floor + 0.44, z0 + s * reach, wide, 0.09, 0.42, 0.03);
        g.push().move(0, c.floor + 0.7, z0 + s * (reach + 0.23)).rx(-s * 0.12).box(0, 0, 0, wide, 0.5, 0.07, 0.025).pop();
        g.use(MATS.galvanised).box(0, c.floor + 0.2, z0 + s * (reach + 0.1), wide * 0.9, 0.4, 0.04);
      }
    }
  } else {
    // Standing room: hand rails.
    g.use(MATS.galvanised);
    for (const s of [-1, 1]) g.tube([[s * (c.a - 0.12), c.floor + 1.0, -c.b + 0.4], [s * (c.a - 0.12), c.floor + 1.0, c.b - 0.4]], 0.02, 8);
    for (const z of [-c.b * 0.5, 0, c.b * 0.5]) g.tube([[0, c.floor, z], [0, c.floor + c.h - 0.05, z]], 0.02, 8);
  }
  if (c.racks) {
    for (const s of [-1, 1])
      for (const z of [-0.5, 0.5]) {
        g.use(MATS.galvanised);
        for (const y of [0.32, 0.98]) {
          const k = bulge(y / c.h);
          g.tube([[s * c.a * k, c.floor + y, z - 0.17], [s * (c.a * k + 0.13), c.floor + y, z - 0.17], [s * (c.a * k + 0.13), c.floor + y, z + 0.17], [s * c.a * k, c.floor + y, z + 0.17]], 0.011, 6);
          for (const d of [-0.06, 0.06]) g.tube([[s * c.a * k, c.floor + y, z + d], [s * (c.a * k + 0.13), c.floor + y, z + d]], 0.008, 5);
        }
        g.use(MATS.machine).box(s * (c.a * 0.97 + 0.07), c.floor + 0.2, z, 0.15, 0.03, 0.38);
      }
  }
  return g;
}

export function cabinHanger(g: Geo, c: CabinShape) {
  const top = c.floor + c.h + 0.05;
  if (c.floor < -6) {
    // Aerial tramway: four-legged hanger under a carriage of rollers on the track ropes.
    g.use(MATS.white);
    for (const x of [-1, 1])
      for (const z of [-1, 1]) g.tube([[x * 0.85, top - 0.04, z * 1.5], [x * 0.55, top + 0.7, z * 0.8], [0.25 * x, -0.9, z * 0.16], [0.25 * x, -0.35, z * 0.1]], 0.075, 10);
    for (const y of [0.32, 0.6]) {
      const m = top + (-0.9 - top) * y;
      const w = 0.55 - 0.3 * y;
      g.box(0, m, 0, 2 * w, 0.08, 0.16, 0.01);
    }
    g.use(MATS.darkSteel).box(0, -0.42, 0, 0.7, 0.36, 0.5, 0.03);
    for (const x of [-0.25, 0.25]) {
      g.use(MATS.grey).box(x, 0.05, 0, 0.09, 0.22, 4.6, 0.02);
      for (let i = 0; i < 8; i++) {
        const z = -2.1 + i * 0.6;
        g.use(MATS.machine).cyl([x - 0.06, 0.13, z], [x + 0.06, 0.13, z], 0.15, 0.15, 14);
      }
    }
    g.use(MATS.grey).box(0, 0.05, 0, 0.6, 0.16, 0.4, 0.02);
    g.snowCap(0, top + 0.01, 0, 2 * c.a - 1.3, 2 * c.b - 1.4, 0.09, 0.0, 3);
    return;
  }
  g.use(MATS.galvanised);
  g.tube([[0, -0.1, 0], [0, -0.55, 0.0], [0, -0.85, 0.0], [0, top + 0.1, 0]], 0.06, 12);
  g.use(MATS.darkSteel).box(0, top + 0.05, 0, 0.42, 0.12, 0.8, 0.03);
  g.use(MATS.galvanised);
  for (const s of [-1, 1]) g.tube([[0, top + 0.42, 0], [0, top + 0.1, s * 0.6], [0, top - 0.02, s * 0.85]], 0.03, 8);
  // Door gear on the roof.
  g.use(MATS.machine).tube([[0.1, top + 0.1, 0], [c.a * 0.75, top + 0.03, 0]], 0.02, 6);
  for (const s of [-1, 1]) g.snowCap(s * 0.52, top - 0.035, 0, 0.42, 1.1, 0.05, 0, 2);
}

export function gondolaNear(): Geo {
  const g = cabinNear(GONDOLA);
  grip(g, true);
  cabinHanger(g, GONDOLA);
  return g;
}
export function tramNear(): Geo {
  const g = cabinNear(TRAM);
  cabinHanger(g, TRAM);
  return g;
}

/** Window skins of a cabin. */
export function cabinGlass(c: CabinShape): Geo {
  const g = new Geo(400);
  g.use(MATS.glass);
  const at = (y: number) => {
    const k = bulge(y / c.h);
    return { y: c.floor + y, p: ring(c.a * k - 0.006, c.b * k - 0.006, c.corner) };
  };
  const m = 4;
  loft(g, Array.from({ length: m + 1 }, (_, i) => at(c.sill + 0.02 + ((c.head - c.sill - 0.04) * i) / m)));
  return g;
}

/** Closed cabin with dark panes for the distance. */
export function cabinMid(c: CabinShape, k = 2): Geo {
  const g = new Geo(800);
  const at = (y: number, inset = 0) => {
    const s = bulge(Math.max(0, Math.min(1, y / c.h)));
    return { y: c.floor + y, p: ring(c.a * s - inset, c.b * s - inset, c.corner, k) };
  };
  g.use(PAINT);
  loft(g, [at(-0.08), at(c.sill * 0.5), at(c.sill)]);
  g.use(MATS.glass);
  loft(g, [at(c.sill, 0.01), at((c.sill + c.head) / 2, 0.01), at(c.head, 0.01)]);
  g.use(PAINT);
  loft(g, [at(c.head), at(c.h - 0.1), at(c.h, 0.14)]);
  g.use({ ...PAINT, snow: 0.95 });
  const r = at(c.h, 0.14);
  lid(g, r.y, r.p, true);
  g.use(MATS.machine);
  lid(g, c.floor - 0.08, at(-0.08).p, false);
  if (c.doors < 3) {
    g.use(MATS.anthracite);
    for (const s of [-1, 1]) g.box(s * c.a * 0.985, c.floor + c.h * 0.45, 0, 0.03, c.h * 0.86, 0.06);
  }
  const top = c.floor + c.h;
  if (c.floor < -6) {
    g.use(MATS.white);
    for (const x of [-1, 1]) for (const z of [-1, 1]) g.tube([[x * 0.85, top, z * 1.5], [x * 0.3, -0.5, z * 0.15]], 0.08, 4, false);
    g.use(MATS.darkSteel).box(0, 0.02, 0, 0.62, 0.3, 4.7);
  } else if (c.floor < 0) {
    g.use(MATS.galvanised).box(0, top / 2, 0, 0.12, -top, 0.12);
    g.use(MATS.darkSteel).box(0, 0, 0, 0.24, 0.2, 0.42);
    g.box(0, top + 0.06, 0, 0.3, 0.1, 1.3);
  }
  return g;
}

export function cabinFar(c: CabinShape): Geo {
  const g = new Geo(200);
  const body = (y0: number, y1: number, m: Mat, w = 1) => {
    g.use(m);
    const p = ring(c.a * w, c.b * w, c.corner, 1);
    loft(g, [{ y: c.floor + y0, p }, { y: c.floor + y1, p }]);
    return p;
  };
  body(-0.08, c.sill, PAINT);
  body(c.sill, c.head, MATS.glass, 0.99);
  const p = body(c.head, c.h, PAINT, 0.98);
  g.use({ ...PAINT, snow: 0.95 });
  lid(g, c.floor + c.h, p, true);
  if (c.floor < 0) {
    const top = c.floor + c.h;
    g.use(MATS.galvanised).box(0, top / 2, 0, 0.14, -top, 0.16);
  }
  return g;
}

/* ---------------------------------------------------------------- drag lift */

/** Spring box that winds up the cord, hanging under the hauling rope. */
export function dragBox(): Geo {
  const g = new Geo(800);
  g.use(MATS.darkSteel).box(0, -0.05, 0, 0.09, 0.16, 0.26, 0.015);
  g.use(MATS.galvanised).tube([[0, -0.1, 0], [0.02, -0.32, 0], [0, -0.48, 0]], 0.02, 6);
  g.use(MATS.black).cyl([-0.075, -0.62, 0], [0.075, -0.62, 0], 0.17, 0.17, 18);
  g.use(MATS.yellow).cyl([-0.085, -0.62, 0], [0.085, -0.62, 0], 0.09, 0.09, 12);
  return g;
}

/** T of glass-fibre stem and curved bar for two. The hip point is the origin. */
export function tBar(): Geo {
  const g = new Geo(800);
  g.use(MATS.black).tube([[0, 0.02, 0], [0, 0.35, -0.02], [0, 1.05, -0.05]], 0.014, 8);
  g.use(MATS.rubber).tube([[-0.68, 0.03, -0.07], [-0.4, 0.0, -0.01], [0, 0, 0], [0.4, 0.0, -0.01], [0.68, 0.03, -0.07]], 0.028, 10);
  g.use(MATS.yellow).tube([[0, 0.98, -0.05], [0, 1.1, -0.055]], 0.022, 8);
  return g;
}

export function platter(): Geo {
  const g = new Geo(800);
  g.use(MATS.galvanised).tube([[0, 0.0, 0.02], [0, 0.5, -0.06], [0, 1.05, -0.1]], 0.014, 8);
  g.push().move(0, 0, 0.02).rx(0.3);
  g.use(MATS.black).lathe([[0.02, -0.045], [0.14, -0.035], [0.155, -0.01], [0.14, 0.015], [0.03, 0.03], [0.0, 0.03]], 18);
  g.pop();
  return g;
}

/** Whole drag carrier with a wound-up cord, for the distance. */
export function dragFar(): Geo {
  const g = new Geo(200);
  g.use(MATS.black);
  g.box(0, -0.35, 0, 0.05, 0.6, 0.12);
  g.box(0, -0.62, 0, 0.13, 0.32, 0.32);
  g.box(0, -1.25, 0, 0.03, 1.0, 0.03);
  g.box(0, -1.85, 0, 0.9, 0.05, 0.06);
  return g;
}
