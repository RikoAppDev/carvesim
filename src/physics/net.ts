/**
 * Safety nets as they act on a body.
 *
 * Type A hangs from a steel cable. Load and penetration measured with a 96 kg dummy on a race course gave about
 * 8 kN at 1.5 m on a progressive curve (Petrone et al. 2022); F = 4354 d^1.5 goes through that point.
 * Type B stands on flexible poles that pull out of the snow one after the other: the load rises until the first
 * poles give and then stays level while the net is dragged along. Four poles share a body, each holds about 1 kN
 * at hip height. Beyond about two metres the bag that has formed also pulls on the poles farther to the side.
 * Rows stand 2.2 m apart, so that a fast body gathers them one by one.
 * A fence of the finish area is a low net on poles every 2.5 m behind stiff cloths.
 */
export interface NetLaw {
  /** Force of one row at a depth of 1 m, N, and exponent of the rise. */
  k: number;
  power: number;
  /** Force of one row at which its poles give way, N, and the rise per metre beyond a depth of 2 m, N/m. */
  hold: number;
  bag: number;
  /** Share of the force with which the net springs back, over the last part of its travel. */
  back: number;
  /** Friction of the mesh against clothing. */
  mu: number;
  /** Share of the bulge that stays when the load is gone. */
  set: number;
}

export const NETS = {
  A: { k: 4354, power: 1.5, hold: 32000, bag: 0, back: 0.3, mu: 0.45, set: 0.18 },
  B: { k: 4000, power: 1, hold: 4000, bag: 1500, back: 0.12, mu: 0.6, set: 0.75 },
  fence: { k: 9000, power: 1, hold: 6000, bag: 1500, back: 0.1, mu: 0.4, set: 0.7 },
} satisfies Record<string, NetLaw>;

export type NetKind = keyof typeof NETS;

export const MAX_ROWS = 3;
/** Part of the deepest penetration over which a net springs back. */
const SPRING = 0.3;

/** Force of one row on a body that is `d` deep in it, N; `deepest` is the largest depth so far. */
export function netForce(law: NetLaw, d: number, deepest: number): number {
  if (d <= 0) return 0;
  const top = Math.max(d, deepest);
  const f = Math.min(law.hold, law.power === 1 ? law.k * top : law.k * top * Math.sqrt(top)) + law.bag * Math.max(0, top - 2);
  if (d >= deepest) return f;
  return f * law.back * Math.max(0, 1 - (deepest - d) / (SPRING * deepest));
}

/** Depth at which rows of nets have taken up the energy, m, by integration; also gives the largest force. */
export function netStop(law: NetLaw, rows: number, gap: number, mass: number, speed: number): { depth: number; force: number; time: number } {
  let v = speed;
  let x = 0;
  let most = 0;
  let t = 0;
  const h = 1e-4;
  while (v > 0 && t < 5) {
    let f = 0;
    for (let r = 0; r < rows; r++) f += netForce(law, x - r * gap, 0);
    most = Math.max(most, f);
    v -= (f / mass) * h;
    x += v * h;
    t += h;
  }
  return { depth: x, force: most, time: t };
}

/** The net a falling body lies in: a plane that moves along the net with the body. */
export class Mesh {
  law: NetLaw = NETS.B;
  /** Point of the first row, m, and direction towards the side from which the body came. */
  x = 0;
  z = 0;
  nx = 1;
  nz = 0;
  /** Upper edge, world height. */
  top = 0;
  rows = 1;
  gap = 0;
  /** Largest depth so far and present force of each row. */
  readonly depth = new Float64Array(MAX_ROWS);
  readonly load = new Float64Array(MAX_ROWS);
  /** Present depth of each row. */
  readonly now = new Float64Array(MAX_ROWS);

  clear(): void {
    this.depth.fill(0);
    this.load.fill(0);
    this.now.fill(0);
  }
}
