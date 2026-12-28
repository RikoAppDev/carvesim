import { BufferAttribute, BufferGeometry, CanvasTexture, Matrix4, Mesh, MeshStandardMaterial, SRGBColorSpace } from 'three';
import { onlyOnCard, PICTURES } from '../../core/pictures';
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

const QUAD = [0, 1, 2, 0, 2, 3] as const;
/** Coordinates of a label on both sides of a pole. */
export const DISC_FLOATS = 36;

export function writeDisc(e: ArrayLike<number>, y: number, d: number, half: number, pos: { [i: number]: number }, nor: { [i: number]: number }, o: number): void {
  for (let s = 1; s >= -1; s -= 2) {
    const z = s * d;
    for (let q = 0; q < 6; q++) {
      const i = QUAD[q];
      const px = (i === 0 || i === 3 ? -1 : 1) * s * half;
      const py = y + (i < 2 ? -1 : 1) * half;
      for (let k = 0; k < 3; k++) {
        pos[o] = e[k] * px + e[4 + k] * py + e[8 + k] * z + e[12 + k];
        nor[o++] = e[8 + k] * s;
      }
    }
  }
}

/** Text and pictures on boards: one texture, one mesh. */
export class SignSheet {
  private cx: CanvasRenderingContext2D;
  private share = 1;
  private readonly labels = new Map<string, { r: Rect; x: number; y: number; w: number; h: number; draw: Draw }>();
  private readonly texture: CanvasTexture;
  private x = 2;
  private y = 2;
  private row = 0;
  private pos: number[] = [];
  private nor: number[] = [];
  private uv: number[] = [];

  /** `keep` holds the picture in the page as well, for a sheet that changes again and again. */
  constructor(readonly w: number, readonly h: number, keep = false) {
    this.cx = this.open();
    const t = (this.texture = new CanvasTexture(this.cx.canvas));
    t.colorSpace = SRGBColorSpace;
    t.anisotropy = 8;
    onlyOnCard(t, () => this.again());
    if (keep) t.onUpdate = null;
    // A canvas does not wait for web fonts: paint again once the typeface has arrived.
    if (!document.fonts.check(PROBE))
      void document.fonts.load(PROBE).then((f) => {
        if (!f.length) return;
        this.again();
        this.texture.needsUpdate = true;
      }, () => undefined);
  }

  private open(): CanvasRenderingContext2D {
    const c = document.createElement('canvas');
    this.share = PICTURES.share;
    c.width = this.w * this.share;
    c.height = this.h * this.share;
    return c.getContext('2d')!;
  }

  /** All labels on a new sheet. */
  private again(): void {
    this.cx = this.open();
    for (const l of this.labels.values()) this.paint(l);
    this.texture.image = this.cx.canvas;
  }

  /** Draws one label, or all of them when the page has given the sheet back. */
  private draw(l: { x: number; y: number; w: number; h: number; draw: Draw }): void {
    if (this.cx.canvas.width) this.paint(l);
    else this.again();
    this.texture.needsUpdate = true;
  }

  private paint({ x, y, w, h, draw }: { x: number; y: number; w: number; h: number; draw: Draw }) {
    const c = this.cx;
    c.save();
    c.scale(this.share, this.share);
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
        this.draw(old);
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
    this.draw(l);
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

  /** Square label in the frame of `m`, on both sides of a pole: centre at height y, `d` from the axis. Returns its first vertex. */
  disc(r: Rect, m: Matrix4, y: number, d: number, half: number): number {
    const first = this.pos.length;
    writeDisc(m.elements, y, d, half, this.pos, this.nor, first);
    for (let s = 0; s < 2; s++)
      for (const i of QUAD) this.uv.push(i === 0 || i === 3 ? r.u0 : r.u1, i < 2 ? r.v0 : r.v1);
    return first / 3;
  }

  material(patch?: Patch): MeshStandardMaterial {
    const m = new MeshStandardMaterial({ map: this.texture, roughness: 0.5, alphaTest: 0.5 });
    m.name = 'signs';
    m.addEventListener('dispose', () => this.texture.dispose());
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
