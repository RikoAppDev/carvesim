import { Mesh, type Material, type Object3D } from 'three';
import type { SurfaceSample } from '../core/types';
import { Geo, MATS, type P3 } from './kit/geo';

type Surface = (x: number, z: number, out: SurfaceSample) => SurfaceSample;

const LENGTH = 2.1;
const DEEP = 0.3;
/** Distance from the middle of the sled to the hands that hold it, m. */
export const HITCH = LENGTH / 2 + 1.15;

/** Rescue toboggan with a hull of laminate, two handles for the patroller in front, a mat, straps and a kit bag. Front = -Z. */
export function sled(): Geo {
  const g = new Geo(2200);
  const wide = (u: number) => 0.3 * (1 - 0.3 * Math.max(0, (u - 0.78) / 0.22) ** 2);
  const lift = (u: number) => 0.24 * Math.max(0, (u - 0.72) / 0.28) ** 2;
  const open = 1.32;
  const at = (u: number, v: number, inner: number): P3 => {
    const a = (v * 2 - 1) * open;
    return [Math.sin(a) * (wide(u) - inner), 0.03 + lift(u) + inner + (DEEP - inner) * (1 - Math.cos(a)) * 1.25, LENGTH / 2 - u * LENGTH];
  };
  g.use({ ...MATS.red, snow: 0 }).sheet(14, 12, (u, v) => at(u, v, 0), [2, 1]);
  g.use({ ...MATS.white, snow: 0 }).sheet(14, 12, (u, v) => at(u, 1 - v, 0.018), [2, 1]);
  g.use({ ...MATS.red, snow: 0 });
  const back: [number, number][] = [];
  for (let i = 0; i <= 12; i++) {
    const p = at(0, i / 12, 0);
    back.push([p[0], p[1]]);
  }
  g.extrude(back, LENGTH / 2 - 0.02, LENGTH / 2, true);
  const nose = back.map(([x, y]) => [x * 0.7, y + 0.24] as [number, number]);
  g.extrude(nose, -LENGTH / 2, -LENGTH / 2 + 0.02, true);
  /* Rims and runners */
  g.use({ ...MATS.anthracite, snow: 0 });
  for (const v of [0, 1]) g.tube(Array.from({ length: 11 }, (_, i) => at(i / 10, v, 0)), 0.016, 6);
  g.use({ ...MATS.galvanised, snow: 0 });
  for (const s of [-1, 1]) {
    g.box(s * 0.11, 0.015, 0.12, 0.025, 0.04, 1.5, 0.006);
    g.tube([[s * 0.2, 0.42, -LENGTH / 2 + 0.25], [s * 0.21, 0.5, -LENGTH / 2 - 0.05], [s * 0.23, 0.78, -LENGTH / 2 - 0.75], [s * 0.23, 0.86, -HITCH - 0.05]], 0.014, 7);
    g.use(MATS.rubber).cyl([s * 0.23, 0.835, -HITCH + 0.16], [s * 0.23, 0.862, -HITCH - 0.07], 0.02, 0.02, 8);
    g.use({ ...MATS.galvanised, snow: 0 });
  }
  /* White cross on both sides */
  g.use({ ...MATS.white, snow: 0 });
  for (const s of [-1, 1]) {
    g.push().move(s * 0.302, 0.25, 0.25).rz(-s * 0.1);
    g.box(0, 0, 0, 0.012, 0.055, 0.17).box(0, 0, 0, 0.012, 0.17, 0.055);
    g.pop();
  }
  /* Mat, folded blanket, straps, kit bag */
  g.use({ ...MATS.cushion, color: 0x2c3f57, snow: 0 }).box(0, 0.15, 0.08, 0.4, 0.09, 1.62, 0.035);
  g.use({ ...MATS.cushion, color: 0x8d8a80, snow: 0 }).box(0, 0.23, 0.55, 0.36, 0.09, 0.42, 0.035);
  g.use({ ...MATS.orange, snow: 0 }).box(0, 0.27, -0.38, 0.3, 0.17, 0.34, 0.05);
  g.use({ ...MATS.white, snow: 0 }).box(0, 0.357, -0.38, 0.03, 0.006, 0.11).box(0, 0.357, -0.38, 0.11, 0.006, 0.03);
  g.use(MATS.black);
  for (const z of [-0.05, 0.36, 0.76]) g.box(0, 0.2, z, 0.43, 0.012, 0.045);
  return g;
}

/** A pair of skis stuck into the snow as a cross: the sign for "accident below" on every piste. Seen along Z. */
export function crossedSkis(): Geo {
  const g = new Geo(400);
  for (const s of [-1, 1]) {
    g.push().move(0, 0.62, s * 0.022).rz(s * 0.42);
    g.use({ ...MATS.red, snow: 0 }).box(0, 0.05, 0, 0.085, 1.62, 0.013, 0.004);
    g.use({ ...MATS.white, snow: 0 }).box(0, 0.5, s * 0.0068, 0.086, 0.3, 0.002);
    g.use({ ...MATS.red, snow: 0 }).push().move(0, 0.855, 0).rx(s * 0.32).box(0, 0.07, 0, 0.076, 0.15, 0.011, 0.004).pop();
    g.use(MATS.machine).box(0, -0.1, s * 0.022, 0.07, 0.3, 0.035, 0.008);
    g.pop();
  }
  return g;
}

/** What the piste patrol brings to an accident. */
export class Rescue {
  private readonly sled: Mesh;
  private readonly cross: Mesh;
  private x = 0;
  private z = 0;
  private readonly n: SurfaceSample = { h: 0, nx: 0, ny: 1, nz: 0 };

  constructor(root: Object3D, kit: Material, private readonly surface: Surface) {
    const make = (g: Geo, name: string): Mesh => {
      const m = new Mesh(g.build(), kit);
      m.name = name;
      m.matrixAutoUpdate = false;
      m.receiveShadow = true;
      m.visible = false;
      /* Small things need no shadow in the widest cascade. Matches cascadeLayer in src/render/csm.ts. */
      m.layers.enable(4);
      m.layers.enable(5);
      root.add(m);
      return m;
    };
    this.sled = make(sled(), 'rescue-sled');
    this.cross = make(crossedSkis(), 'rescue-skis');
  }

  /** The sled stands behind somebody at (x, z) who looks in the direction `heading`. */
  bring(x: number, z: number, heading: number): void {
    this.x = x - Math.sin(heading) * HITCH;
    this.z = z + Math.cos(heading) * HITCH;
    this.sled.visible = true;
  }

  /** It is drawn along behind the hands at (x, z). */
  tow(x: number, z: number): void {
    let dx = x - this.x;
    let dz = z - this.z;
    const d = Math.hypot(dx, dz);
    if (d < 1e-3) return;
    dx /= d;
    dz /= d;
    this.x = x - dx * HITCH;
    this.z = z - dz * HITCH;
    this.lay(this.sled, this.x, this.z, dx, dz, 1);
  }

  /** The crossed skis above the accident, seen by those who come from there: (dx, dz) points uphill. */
  mark(x: number, z: number, dx: number, dz: number): void {
    this.cross.visible = true;
    this.lay(this.cross, x, z, -dx, -dz, 0);
  }

  private lay(m: Mesh, x: number, z: number, fx: number, fz: number, tilt: number): void {
    const n = this.surface(x, z, this.n);
    const ux = n.nx * tilt;
    const uy = tilt ? n.ny : 1;
    const uz = n.nz * tilt;
    const k = fx * ux + fz * uz;
    let ax = fx - ux * k;
    let ay = -uy * k;
    let az = fz - uz * k;
    const l = Math.hypot(ax, ay, az) || 1;
    ax /= l;
    ay /= l;
    az /= l;
    m.matrix.set(
      ay * uz - az * uy, ux, -ax, x,
      az * ux - ax * uz, uy, -ay, n.h,
      ax * uy - ay * ux, uz, -az, z,
      0, 0, 0, 1,
    );
    m.matrixWorldNeedsUpdate = true;
  }

  hide(): void {
    this.sled.visible = this.cross.visible = false;
  }

  dispose(): void {
    this.sled.geometry.dispose();
    this.cross.geometry.dispose();
  }
}
