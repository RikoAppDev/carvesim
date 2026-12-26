import { B, BONES, HEM_BONES, PoseSolver } from './solver';

/** Inverse bind frames: basis (9) and position (3) per bone. */
export class Bind {
  readonly solver: PoseSolver;
  readonly sole: number;
  constructor(half = 0.85) {
    this.solver = PoseSolver.bind(half);
    this.sole = this.solver.legs[0].foot[1];
  }
}

export const MATRIX_BONES = B.hem + HEM_BONES;

/** Skinning matrices (bone frame x inverse bind frame). Row-major 3x4 for the crowd texture. */
export function skinRows(s: PoseSolver, bind: Bind, out: Float32Array, at: number): void {
  const p = s.pos, r = s.rot, bp = bind.solver.pos, br = bind.solver.rot;
  for (let b = 0; b < BONES; b++) {
    const i = b * 3, j = b * 9, o = at + b * 12;
    const x = bp[i], y = bp[i + 1], z = bp[i + 2];
    for (let k = 0; k < 3; k++) {
      const a = r[j + k], c = r[j + 3 + k], d = r[j + 6 + k];
      const m0 = a * br[j] + c * br[j + 3] + d * br[j + 6];
      const m1 = a * br[j + 1] + c * br[j + 4] + d * br[j + 7];
      const m2 = a * br[j + 2] + c * br[j + 5] + d * br[j + 8];
      const q = o + k * 4;
      out[q] = m0;
      out[q + 1] = m1;
      out[q + 2] = m2;
      out[q + 3] = p[i + k] - (m0 * x + m1 * y + m2 * z);
    }
  }
}

/** Column-major 4x4 for a three.js bone texture. */
export function skinColumns(s: PoseSolver, bind: Bind, out: Float32Array): void {
  const p = s.pos, r = s.rot, bp = bind.solver.pos, br = bind.solver.rot;
  for (let b = 0; b < BONES; b++) {
    const i = b * 3, j = b * 9, o = b * 16;
    const x = bp[i], y = bp[i + 1], z = bp[i + 2];
    for (let k = 0; k < 3; k++) {
      const a = r[j + k], c = r[j + 3 + k], d = r[j + 6 + k];
      const m0 = a * br[j] + c * br[j + 3] + d * br[j + 6];
      const m1 = a * br[j + 1] + c * br[j + 4] + d * br[j + 7];
      const m2 = a * br[j + 2] + c * br[j + 5] + d * br[j + 8];
      out[o + k] = m0;
      out[o + 4 + k] = m1;
      out[o + 8 + k] = m2;
      out[o + 12 + k] = p[i + k] - (m0 * x + m1 * y + m2 * z);
    }
    out[o + 15] = 1;
  }
}
