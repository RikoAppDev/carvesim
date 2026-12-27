/** Values per body: both ends of the axis in plan, half thickness, lower and upper end over the snow, 1 for padding or 2 for a person. */
export const BODY = 8;

/**
 * Collision bodies of furniture, written down where the drawing is made. Every body is an upright wall with
 * round ends: a post is one of length zero.
 */
export class Bodies {
  readonly list: number[] = [];

  post(x: number, z: number, r: number, from = 0, to = 9, padded = false): void {
    this.list.push(x, z, x, z, r, from, to, padded ? 1 : 0);
  }

  /** Somebody who stands there. */
  person(x: number, z: number, r: number, to: number): void {
    this.list.push(x, z, x, z, r, 0, to, 2);
  }

  /** Board, rail or fence between two points. */
  bar(x0: number, z0: number, x1: number, z1: number, half: number, from = 0, to = 9, padded = false): void {
    this.list.push(x0, z0, x1, z1, half, from, to, padded ? 1 : 0);
  }

  /**
   * Upright box: centre, direction of its width, width and depth. Bars side by side keep the corners.
   * With `snow`, the height of the ground, the box stands level: `from` and `to` count from the snow under its centre.
   */
  box(x: number, z: number, ux: number, uz: number, w: number, d: number, from = 0, to = 9, padded = false, snow?: (x: number, z: number) => number): void {
    const n = Math.ceil(d / 0.29);
    const half = d / n / 2;
    const l = Math.max(0, w / 2 - half);
    for (let k = 0; k < n; k++) {
      const o = -d / 2 + half * (2 * k + 1);
      const up = snow ? snow(x, z) - snow(x - uz * o, z + ux * o) : 0;
      this.bar(x + ux * l - uz * o, z + uz * l + ux * o, x - ux * l - uz * o, z - uz * l + ux * o, half, from && from + up, to + up, padded);
    }
  }

  /** Footprints as circles: x, z, radius. Long bodies give one circle per metre. */
  circles(): Float32Array {
    const out: number[] = [];
    const l = this.list;
    for (let i = 0; i < l.length; i += BODY) {
      const dx = l[i + 2] - l[i];
      const dz = l[i + 3] - l[i + 1];
      const n = Math.ceil(Math.hypot(dx, dz));
      for (let k = 0; k <= n; k++) out.push(l[i] + (dx * k) / (n || 1), l[i + 1] + (dz * k) / (n || 1), l[i + 4]);
    }
    return new Float32Array(out);
  }
}
