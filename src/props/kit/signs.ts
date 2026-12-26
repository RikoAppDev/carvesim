import { BufferAttribute, BufferGeometry, CanvasTexture, Matrix4, Mesh, MeshStandardMaterial, SRGBColorSpace } from 'three';
import type { Patch } from './material';

export type Draw = (c: CanvasRenderingContext2D, w: number, h: number) => void;
interface Rect {
  u0: number;
  v0: number;
  u1: number;
  v1: number;
}

export const FONT = '"Zjazd Sans", "Helvetica Neue", Arial, sans-serif';
const PROBE = '600 20px "Zjazd Sans"';

/** Text and pictures on boards: one texture, one mesh. */
export class SignSheet {
  readonly canvas: HTMLCanvasElement;
  private readonly cx: CanvasRenderingContext2D;
  private readonly labels = new Map<string, { r: Rect; x: number; y: number; w: number; h: number; draw: Draw }>();
  private readonly textures: CanvasTexture[] = [];
  private x = 2;
  private y = 2;
  private row = 0;
  private pos: number[] = [];
  private nor: number[] = [];
  private uv: number[] = [];

  constructor(readonly w: number, readonly h: number) {
    this.canvas = document.createElement('canvas');
    this.canvas.width = w;
    this.canvas.height = h;
    this.cx = this.canvas.getContext('2d')!;
    // A canvas does not wait for web fonts: paint again once the typeface has arrived.
    if (!document.fonts.check(PROBE))
      void document.fonts.load(PROBE).then((f) => {
        if (!f.length) return;
        for (const l of this.labels.values()) this.paint(l);
        for (const t of this.textures) t.needsUpdate = true;
      }, () => undefined);
  }

  private paint({ x, y, w, h, draw }: { x: number; y: number; w: number; h: number; draw: Draw }) {
    const c = this.cx;
    c.save();
    c.translate(x, y);
    c.beginPath();
    c.rect(-1, -1, w + 2, h + 2);
    c.clip();
    c.clearRect(-1, -1, w + 2, h + 2);
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    draw(c, w, h);
    c.restore();
  }

  /** Paints a label once and returns its place; `w` and `h` in pixels. `again` puts new contents into the same place. */
  label(key: string, w: number, h: number, draw: Draw, again = false): Rect {
    const old = this.labels.get(key);
    if (old) {
      if (again) {
        old.draw = draw;
        this.paint(old);
        for (const t of this.textures) t.needsUpdate = true;
      }
      return old.r;
    }
    if (this.x + w + 2 > this.w) {
      this.x = 2;
      this.y += this.row + 4;
      this.row = 0;
    }
    if (this.y + h + 2 > this.h) return { u0: 0, v0: 0, u1: 0, v1: 0 };
    const r = { u0: this.x / this.w, v0: 1 - (this.y + h) / this.h, u1: (this.x + w) / this.w, v1: 1 - this.y / this.h };
    const l = { r, x: this.x, y: this.y, w, h, draw };
    this.labels.set(key, l);
    this.paint(l);
    for (const t of this.textures) t.needsUpdate = true;
    this.x += w + 4;
    this.row = Math.max(this.row, h);
    return r;
  }

  /** Upright board facing the yaw direction (0 = +Z), centre at x, y, z. */
  board(r: Rect, x: number, y: number, z: number, w: number, h: number, yaw: number, both = false) {
    for (const s of both ? [1, -1] : [1]) {
      const a = s > 0 ? yaw : yaw + Math.PI;
      const cx = Math.cos(a) * (w / 2);
      const cz = -Math.sin(a) * (w / 2);
      const nx = Math.sin(a);
      const nz = Math.cos(a);
      const o = both ? 0.012 : 0;
      const X = x + nx * o;
      const Z = z + nz * o;
      const q = [
        [X - cx, y - h / 2, Z - cz, r.u0, r.v0], [X + cx, y - h / 2, Z + cz, r.u1, r.v0],
        [X + cx, y + h / 2, Z + cz, r.u1, r.v1], [X - cx, y + h / 2, Z - cz, r.u0, r.v1],
      ];
      for (const i of [0, 1, 2, 0, 2, 3]) {
        this.pos.push(q[i][0], q[i][1], q[i][2]);
        this.nor.push(nx, 0, nz);
        this.uv.push(q[i][3], q[i][4]);
      }
    }
  }

  /** Square label in the frame of `m`, on both sides of a pole: centre at height y, `d` from the axis. */
  disc(r: Rect, m: Matrix4, y: number, d: number, half: number) {
    const e = m.elements;
    for (const s of [1, -1]) {
      const z = s * d;
      for (const i of [0, 1, 2, 0, 2, 3]) {
        const a = i === 0 || i === 3 ? -1 : 1;
        const b = i < 2 ? -1 : 1;
        const px = a * s * half;
        const py = y + b * half;
        this.pos.push(e[0] * px + e[4] * py + e[8] * z + e[12], e[1] * px + e[5] * py + e[9] * z + e[13], e[2] * px + e[6] * py + e[10] * z + e[14]);
        this.nor.push(e[8] * s, e[9] * s, e[10] * s);
        this.uv.push(a < 0 ? r.u0 : r.u1, b < 0 ? r.v0 : r.v1);
      }
    }
  }

  material(patch?: Patch): MeshStandardMaterial {
    const t = new CanvasTexture(this.canvas);
    t.colorSpace = SRGBColorSpace;
    t.anisotropy = 8;
    this.textures.push(t);
    const m = new MeshStandardMaterial({ map: t, roughness: 0.5, alphaTest: 0.5 });
    m.name = 'signs';
    patch?.(m);
    return m;
  }

  geometry(): BufferGeometry {
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(this.pos), 3));
    g.setAttribute('normal', new BufferAttribute(new Float32Array(this.nor), 3));
    g.setAttribute('uv', new BufferAttribute(new Float32Array(this.uv), 2));
    this.pos = [];
    this.nor = [];
    this.uv = [];
    return g;
  }

  mesh(material: MeshStandardMaterial, name: string): Mesh {
    const m = new Mesh(this.geometry(), material);
    m.name = name;
    m.frustumCulled = false;
    m.matrixAutoUpdate = false;
    m.receiveShadow = true;
    return m;
  }
}

/** Largest font size at which the text fits the width. */
export function fitText(c: CanvasRenderingContext2D, text: string, x: number, y: number, max: number, size: number, weight = 600) {
  c.font = `${weight} ${size}px ${FONT}`;
  const w = c.measureText(text).width;
  if (w > max) c.font = `${weight} ${Math.max(8, Math.floor((size * max) / w))}px ${FONT}`;
  c.fillText(text, x, y);
}
