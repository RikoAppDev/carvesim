import { Geo, MATS, type Mat } from '../props/kit/geo';
import { corralFences, type Corral } from './corral';

const PAINT: Mat = { ...MATS.paint, snow: 0 };

/** Middle of the gates along the line; the model of a corral has its origin there, on the gate line. */
export function gateMiddle(c: Corral): number {
  let lo = Infinity;
  let hi = -Infinity;
  for (const g of c.gates) {
    lo = Math.min(lo, g.a);
    hi = Math.max(hi, g.a);
  }
  return (lo + hi) / 2;
}

export const corralKey = (c: Corral) => `corral-${c.kind}-${c.gates.length}-${c.fast >= 0}-${c.rows}-${c.gates[0].b.toFixed(1)}`;

/** Middle of the sign beam: its lower edge is 3.1 m up, above the camera that follows the player through the gate. */
export const BEAM = 3.42;

/** Width of the beam over the gates of the main lanes. */
export function beamSpan(c: Corral): { from: number; to: number } {
  const n = c.fast >= 0 ? c.fast : c.gates.length;
  const mid = gateMiddle(c);
  return { from: c.gates[n - 1].a - c.between / 2 - 0.12 - mid, to: c.gates[0].a + c.between / 2 + 0.12 - mid };
}

/** Fences, turnstiles, waiting line and sign beam in the frame of the station: +X towards the queue, -Z along the line. */
export function corralModel(c: Corral): Geo {
  const g = new Geo(6000);
  const mid = gateMiddle(c);
  const b0 = c.gates[0].b;
  const X = (b: number) => b - b0;
  const Z = (a: number) => -(a - mid);
  const box = c.kind === 'chair_lift' || c.kind === 'gondola' || c.kind === 'cable_car';
  g.use(MATS.galvanised);
  for (const f of corralFences(c)) {
    const len = Math.hypot(f.a1 - f.a0, f.b1 - f.b0);
    const n = Math.max(1, Math.round(len / 1.9));
    for (let i = 0; i <= n; i++) {
      const x = X(f.b0 + ((f.b1 - f.b0) * i) / n);
      const z = Z(f.a0 + ((f.a1 - f.a0) * i) / n);
      g.cyl([x, -1.6, z], [x, 1.02, z], 0.024, 0.024, 7);
    }
    for (const y of [0.45, 1.0]) g.tube([[X(f.b0), y, Z(f.a0)], [X(f.b1), y, Z(f.a1)]], 0.022, 7);
  }
  const n = c.gates.length;
  if (box) {
    // One reader between two lanes, with a lamp panel towards the queue.
    for (let k = 0; k <= n; k++) {
      const a = k === 0 ? c.gates[0].a + c.between / 2 : k === n ? c.gates[n - 1].a - c.between / 2 : (c.gates[k - 1].a + c.gates[k].a) / 2;
      const z = Z(a);
      g.use(MATS.white).box(-0.75, 0.55, z, 0.8, 1.1, 0.16, 0.04);
      g.use(PAINT).box(-0.75, 1.13, z, 0.82, 0.07, 0.17, 0.02);
      g.use(MATS.machine).box(-0.34, 0.92, z, 0.02, 0.14, 0.11);
    }
    // The line at which the first row waits.
    const z0 = Z(c.gates[0].a + c.between / 2);
    const z1 = Z(c.gates[n - 1].a - c.between / 2);
    g.use({ ...MATS.red, snow: 0 }).box(-1.2, 0.012, (z0 + z1) / 2, 0.1, 0.02, Math.abs(z1 - z0));
    const { from, to } = beamSpan(c);
    const s0 = -from;
    const s1 = -to;
    for (const z of [s0, s1]) g.use(MATS.galvanised).cyl([-0.75, -1.6, z], [-0.75, BEAM + 0.33, z], 0.05, 0.05, 10);
    g.use(MATS.anthracite).box(-0.75, BEAM, (s0 + s1) / 2, 0.12, 0.62, Math.abs(s1 - s0), 0.03);
    g.snowCap(-0.75, BEAM + 0.31, (s0 + s1) / 2, 0.12, Math.abs(s1 - s0) - 0.1, 0.12, 0.03, 3);
    if (c.fast >= 0) {
      const z = Z(c.gates[c.fast].a);
      g.use(MATS.galvanised).cyl([-0.75, -1.6, z - 0.62], [-0.75, BEAM + 0.1, z - 0.62], 0.045, 0.045, 10);
      g.use({ ...MATS.yellow, snow: 0 }).box(-0.75, BEAM - 0.22, z - 0.02, 0.1, 0.5, 1.12, 0.03);
      g.snowCap(-0.75, BEAM + 0.03, z - 0.02, 0.1, 1.08, 0.1, 0.03, 3);
    }
  } else if (c.kind === 'drag_lift' || c.kind === 'magic_carpet') {
    // A post with the sign of the lift beside the first person.
    const z = Z(c.gates[0].a + (c.ua ? 0 : c.between / 2 + 0.12));
    const x = c.ua ? 1.1 : -0.6;
    g.cyl([x, -1.4, z], [x, BEAM + 0.2, z], 0.035, 0.035, 9);
  }
  return g;
}

/** Barrier of one lane: opens for the person who may go. Hinge at the origin, arm along +Z. */
export function gateArm(): Geo {
  const g = new Geo(400);
  g.use(PAINT).box(0, 0, 0.36, 0.035, 0.3, 0.62, 0.015);
  g.use(MATS.machine).cyl([0, -0.2, 0], [0, 0.2, 0], 0.035, 0.035, 8);
  return g;
}

/** Post with a board beside the ramp at the top. */
export function rampPost(g: Geo, x: number, low: number, y: number, z: number, dx: number, dz: number, w: number): void {
  g.use(MATS.galvanised);
  for (const s of [-1, 1]) {
    const px = x - dz * s * (w / 2 - 0.08);
    const pz = z + dx * s * (w / 2 - 0.08);
    g.cyl([px, low - 0.6, pz], [px, y + 0.42, pz], 0.035, 0.035, 8);
  }
}
