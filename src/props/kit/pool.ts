import {
  BufferGeometry,
  Camera,
  DynamicDrawUsage,
  InstancedBufferAttribute,
  InstancedMesh,
  Material,
  Matrix4,
  Object3D,
  PerspectiveCamera,
} from 'three';
import { forInstances } from './material';

/** Matches SHADOW_LAYER in src/render/shared.ts: objects on this layer are drawn into the shadow cascades. */
const SHADOW_LAYER = 1;
/** Objects this close stay in the draw even behind the camera, because their shadows can reach into view. */
const KEEP = 70;

const tmp = new Matrix4();

/** Camera frustum and position for culling, refreshed once per frame. */
export class View {
  readonly p = new Float32Array(20);
  x = 0;
  y = 0;
  z = 0;
  /** Distances are divided by this: >1 for a tele lens or a higher quality level. */
  zoom = 1;

  constructor(private readonly quality = 1) {}

  set(camera: Camera): this {
    camera.updateMatrixWorld();
    const w = camera.matrixWorld.elements;
    this.x = w[12];
    this.y = w[13];
    this.z = w[14];
    tmp.copy(camera.matrixWorld).invert().premultiply(camera.projectionMatrix);
    const m = tmp.elements;
    const p = this.p;
    // Left, right, bottom, top, from row 4 +- row 1 and row 2; fifth plane: in front of the camera.
    for (let k = 0; k < 4; k++) {
      const row = k >> 1;
      const s = k & 1 ? -1 : 1;
      const a = m[3] + s * m[row];
      const b = m[7] + s * m[4 + row];
      const c = m[11] + s * m[8 + row];
      const d = m[15] + s * m[12 + row];
      const l = 1 / Math.sqrt(a * a + b * b + c * c);
      p[k * 4] = a * l;
      p[k * 4 + 1] = b * l;
      p[k * 4 + 2] = c * l;
      p[k * 4 + 3] = d * l;
    }
    p[16] = -w[8];
    p[17] = -w[9];
    p[18] = -w[10];
    p[19] = w[8] * w[12] + w[9] * w[13] + w[10] * w[14];
    const f = (camera as PerspectiveCamera).isPerspectiveCamera ? camera.projectionMatrix.elements[5] : 1.6;
    this.zoom = Math.max(0.6, f / 1.6) * this.quality;
    return this;
  }

  sees(x: number, y: number, z: number, r: number): boolean {
    const p = this.p;
    for (let k = 0; k < 20; k += 4) if (p[k] * x + p[k + 1] * y + p[k + 2] * z + p[k + 3] < -r) return false;
    return true;
  }

  dist(x: number, y: number, z: number): number {
    const a = x - this.x;
    const b = y - this.y;
    const c = z - this.z;
    return Math.sqrt(a * a + b * b + c * c);
  }
}

export interface LodLevel {
  geometry: BufferGeometry;
  /** Used up to this distance, metres. */
  to: number;
  cap: number;
  cast?: boolean;
  material?: Material;
}

/** A shape with levels of detail: one instanced mesh per level, filled from scratch every frame. */
export class Lods {
  readonly meshes: InstancedMesh[] = [];
  readonly to: number[] = [];
  readonly radius: number;
  private readonly n: Int32Array;
  private readonly caps: number[] = [];
  private readonly mats: Float32Array[] = [];
  private readonly tints: Float32Array[] = [];
  private readonly ranges: { start: number; count: number }[][] = [];
  private readonly tintAttr: InstancedBufferAttribute[] = [];
  private warm = 3;

  constructor(parent: Object3D, material: Material, levels: LodLevel[], name: string) {
    this.n = new Int32Array(levels.length);
    let r = 0;
    for (const l of levels) {
      const g = l.geometry;
      const worn = forInstances(l.material ?? material);
      if (Array.isArray(worn)) worn.forEach((_, i) => g.addGroup(0, Infinity, i));
      const mesh = new InstancedMesh(g, worn, l.cap);
      mesh.instanceMatrix.setUsage(DynamicDrawUsage);
      const t = new InstancedBufferAttribute(new Float32Array(l.cap * 4), 4);
      t.setUsage(DynamicDrawUsage);
      g.setAttribute('iTint', t);
      mesh.frustumCulled = false;
      mesh.matrixAutoUpdate = false;
      mesh.count = 0;
      mesh.name = `${name}-${this.meshes.length}`;
      mesh.castShadow = l.cast ?? true;
      mesh.receiveShadow = true;
      if (mesh.castShadow) mesh.layers.enable(SHADOW_LAYER);
      parent.add(mesh);
      this.meshes.push(mesh);
      this.to.push(l.to);
      this.caps.push(l.cap);
      this.mats.push(mesh.instanceMatrix.array as Float32Array);
      this.tints.push(t.array as Float32Array);
      this.tintAttr.push(t);
      this.ranges.push([
        { start: 0, count: 0 },
        { start: 0, count: 0 },
      ]);
      r = Math.max(r, g.boundingSphere?.radius ?? 5);
    }
    this.radius = r;
  }

  begin() {
    this.n.fill(0);
  }

  /** Level for a distance, or -1 beyond the last one. */
  level(d: number, zoom: number): number {
    const e = d / zoom;
    for (let i = 0; i < this.to.length; i++) if (e < this.to[i]) return i;
    return -1;
  }

  put(level: number, m: ArrayLike<number>, o: number, r = 1, g = 1, b = 1, a = 0) {
    const i = this.n[level];
    if (i >= this.caps[level]) return;
    this.n[level] = i + 1;
    const dst = this.mats[level];
    for (let k = 0, q = i * 16; k < 16; k++) dst[q + k] = m[o + k];
    const t = this.tints[level];
    t[i * 4] = r;
    t[i * 4 + 1] = g;
    t[i * 4 + 2] = b;
    t[i * 4 + 3] = a;
  }

  end() {
    for (let i = 0; i < this.meshes.length; i++) {
      const mesh = this.meshes[i];
      const n = this.n[i];
      mesh.count = n;
      // The first frames keep every mesh in the scene so that its program is compiled before it is needed.
      mesh.visible = n > 0 || this.warm > 0;
      if (n === 0) continue;
      const [ra, rb] = this.ranges[i];
      ra.count = n * 16;
      rb.count = n * 4;
      ra.start = rb.start = 0;
      const im = mesh.instanceMatrix;
      const it = this.tintAttr[i];
      im.updateRanges.length = 0;
      im.updateRanges.push(ra);
      it.updateRanges.length = 0;
      it.updateRanges.push(rb);
      im.needsUpdate = true;
      it.needsUpdate = true;
    }
    if (this.warm > 0) this.warm--;
  }

  dispose() {
    for (const m of this.meshes) {
      m.removeFromParent();
      m.geometry.dispose();
      m.dispose();
    }
  }
}

const CELL = 160;

/** Fixed instances of one shape, culled by grid cell and then one by one. */
export class Pool {
  private mats: Float32Array = new Float32Array(0);
  private tint: Float32Array = new Float32Array(0);
  private src: number[] = [];
  private srcT: number[] = [];
  /** x, y, z, r, start, end per cell. */
  private cells: Float32Array = new Float32Array(0);
  private spheres: Float32Array = new Float32Array(0);
  /** Original index to sorted position. */
  private order: Int32Array = new Int32Array(0);
  count = 0;

  constructor(readonly lods: Lods) {}

  add(m: Matrix4, r = 1, g = 1, b = 1, a = 0): number {
    for (let k = 0; k < 16; k++) this.src.push(m.elements[k]);
    this.srcT.push(r, g, b, a);
    return this.count++;
  }

  clear() {
    this.src.length = 0;
    this.srcT.length = 0;
    this.count = 0;
    this.cells = new Float32Array(0);
  }

  finish() {
    const n = this.count;
    const key = new Float64Array(n);
    const idx = Array.from({ length: n }, (_, i) => i);
    for (let i = 0; i < n; i++)
      key[i] = Math.floor(this.src[i * 16 + 12] / CELL) * 65536 + Math.floor(this.src[i * 16 + 14] / CELL);
    idx.sort((a, b) => key[a] - key[b]);
    this.mats = new Float32Array(n * 16);
    this.tint = new Float32Array(n * 4);
    this.spheres = new Float32Array(n * 4);
    this.order = new Int32Array(n);
    const cells: number[] = [];
    const R = this.lods.radius;
    let start = 0;
    for (let q = 0; q < n; q++) {
      const i = idx[q];
      this.order[i] = q;
      for (let k = 0; k < 16; k++) this.mats[q * 16 + k] = this.src[i * 16 + k];
      for (let k = 0; k < 4; k++) this.tint[q * 4 + k] = this.srcT[i * 4 + k];
      const e = this.mats;
      const o = q * 16;
      const s = Math.max(Math.hypot(e[o], e[o + 1], e[o + 2]), Math.hypot(e[o + 4], e[o + 5], e[o + 6]), Math.hypot(e[o + 8], e[o + 9], e[o + 10]));
      this.spheres[q * 4] = e[o + 12];
      this.spheres[q * 4 + 1] = e[o + 13];
      this.spheres[q * 4 + 2] = e[o + 14];
      this.spheres[q * 4 + 3] = R * s;
      if (q === n - 1 || key[idx[q + 1]] !== key[i]) {
        let x = 0;
        let y = 0;
        let z = 0;
        for (let k = start; k <= q; k++) {
          x += this.spheres[k * 4];
          y += this.spheres[k * 4 + 1];
          z += this.spheres[k * 4 + 2];
        }
        const c = q + 1 - start;
        x /= c;
        y /= c;
        z /= c;
        let r = 0;
        for (let k = start; k <= q; k++)
          r = Math.max(r, Math.hypot(this.spheres[k * 4] - x, this.spheres[k * 4 + 1] - y, this.spheres[k * 4 + 2] - z) + this.spheres[k * 4 + 3]);
        cells.push(x, y, z, r, start, q + 1);
        start = q + 1;
      }
    }
    this.cells = new Float32Array(cells);
    this.src.length = 0;
    this.srcT.length = 0;
  }

  /** Current matrix storage of an instance, to animate it in place. */
  matrixOffset(i: number): number {
    return this.order[i] * 16;
  }
  get matrices(): Float32Array {
    return this.mats;
  }

  /** Tells the culling that an instance was moved in place. */
  moved(i: number): void {
    const q = this.order[i];
    const s = this.spheres;
    for (let k = 0; k < 3; k++) s[q * 4 + k] = this.mats[q * 16 + 12 + k];
    const c = this.cells;
    for (let k = 0; k < c.length; k += 6)
      if (q >= c[k + 4] && q < c[k + 5]) c[k + 3] = Math.max(c[k + 3], Math.hypot(s[q * 4] - c[k], s[q * 4 + 1] - c[k + 1], s[q * 4 + 2] - c[k + 2]) + s[q * 4 + 3]);
  }

  /** Appends the visible instances; several pools may feed the same shape. */
  emit(v: View) {
    const lods = this.lods;
    const far = lods.to[lods.to.length - 1] * v.zoom;
    const c = this.cells;
    const s = this.spheres;
    const t = this.tint;
    for (let q = 0; q < c.length; q += 6) {
      const d = v.dist(c[q], c[q + 1], c[q + 2]);
      if (d - c[q + 3] > far) continue;
      if (d > c[q + 3] + KEEP && !v.sees(c[q], c[q + 1], c[q + 2], c[q + 3])) continue;
      for (let i = c[q + 4]; i < c[q + 5]; i++) {
        const o = i * 4;
        const e = v.dist(s[o], s[o + 1], s[o + 2]);
        if (e > far || (e > KEEP + s[o + 3] && !v.sees(s[o], s[o + 1], s[o + 2], s[o + 3]))) continue;
        const l = lods.level(e, v.zoom);
        if (l >= 0) lods.put(l, this.mats, i * 16, t[o], t[o + 1], t[o + 2], t[o + 3]);
      }
    }
  }

  update(v: View) {
    this.lods.begin();
    this.emit(v);
    this.lods.end();
  }
}
