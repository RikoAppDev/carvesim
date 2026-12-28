import {
  BufferAttribute,
  BufferGeometry,
  DynamicDrawUsage,
  InstancedBufferGeometry,
  InstancedInterleavedBuffer,
  InterleavedBufferAttribute,
  LinearFilter,
  LinearMipmapLinearFilter,
  Mesh,
  OrthographicCamera,
  Scene,
  Sphere,
  Texture,
  Vector2,
  Vector3,
  Vector4,
  WebGLArrayRenderTarget,
  WebGLRenderTarget,
  type IUniform,
  type RawShaderMaterial,
  type WebGLRenderer,
} from 'three';
import type { Terrain } from '../world/terrain';
import { cascadeLayer } from './csm';
import { Pass } from './pass';
import type { QualitySettings } from './quality';
import type { Shared } from './shared';
import type { WellSource } from './tracks';
import { AZIMUTHS, bakeMaterial, CARD_BLEND, CARD_FAR, cardCaster, cardMaterial, ELEVATIONS, farCardMaterial, meshCaster, meshMaterial } from './tree-material';
import { buildTree, TREES } from './tree-mesh';
import { treeHeight, treeSeed, treeVariant } from './tree-outline';

/** Floats per tree: x, y, z, height, and yaw, variant, tint, width packed into one exact integer. */
const STRIDE = 5;
const CELL = 64;
/** Trees that can swing at the same time; the same number stands in the vertex shader. */
const KNOCKS = 4;
/** Impostor chunks across the core. */
const CHUNKS = 6;

interface Lod {
  geometry: InstancedBufferGeometry;
  buffer: InstancedInterleavedBuffer;
  data: Float32Array;
  max: number;
  count: number;
}

export interface TreeMaps {
  color: Texture;
  normal: Texture;
}

export async function loadTreeMaps(base: string, anisotropy: number): Promise<TreeMaps> {
  const one = async (name: string) => {
    const res = await fetch(`${base}textures/${name}.webp`);
    const bmp = await createImageBitmap(await res.blob(), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
    const t = new Texture(bmp);
    t.minFilter = LinearMipmapLinearFilter;
    t.magFilter = LinearFilter;
    t.generateMipmaps = true;
    t.flipY = false;
    t.anisotropy = anisotropy;
    t.needsUpdate = true;
    return t;
  };
  const [color, normal] = await Promise.all([one('tree_c'), one('tree_n')]);
  return { color, normal };
}

/**
 * The forest: real branch geometry near the viewer in two levels of detail, beyond that cards showing one of 36
 * views baked from the same meshes. Cards are static buffers in chunks; near instances are gathered every frame.
 */
export class Forest {
  readonly meshes: Mesh[] = [];
  readonly uniforms: Record<string, IUniform>;
  bytes = 0;
  count = 0;

  private trees = new Float32Array(0);
  private cells = new Uint32Array(0);
  private cols = 0;
  private x0 = 0;
  private z0 = 0;
  private readonly near: Lod[] = [];
  private readonly mid: Lod[] = [];
  private readonly cast: Lod[] = [];
  private readonly chunks: { near: Mesh; far: Mesh; sphere: Sphere }[] = [];
  private readonly shape = TREES.map(() => new Vector2(1, 0.2));
  /** Trees that somebody rides into: foot (x, z) and present push of the boughs, m. */
  private readonly knocks = Array.from({ length: KNOCKS }, () => new Vector4());
  private readonly swings = Array.from({ length: KNOCKS }, () => ({ vx: 0, vz: 0, lx: 0, lz: 0, on: false }));
  private readonly materials: RawShaderMaterial[] = [];
  private readonly geometries: BufferGeometry[] = [];
  private sheetC!: WebGLArrayRenderTarget;
  private sheetN!: WebGLArrayRenderTarget;
  private castX = NaN;
  private castZ = NaN;
  private readonly tNear: number;
  private readonly tMid: number;

  constructor(
    private readonly renderer: WebGLRenderer,
    shared: Shared,
    private readonly q: QualitySettings,
    maps: TreeMaps,
  ) {
    this.tNear = q.treeNear;
    this.tMid = q.treeMid;
    this.uniforms = {
      ...shared,
      tTreeC: { value: maps.color },
      tTreeN: { value: maps.normal },
      uTreeSnow: { value: 0.78 },
      uFocus: { value: new Vector4() },
      uKnock: { value: this.knocks },
      uShape: { value: this.shape },
      uNear: { value: new Vector2(this.tMid, this.tMid * 0.16) },
      uKeep: { value: q.treeFar },
      tCardC: { value: null },
      tCardN: { value: null },
    };
    const reach = 13 * 1.42 + 24;
    TREES.forEach((s, v) => {
      const full = buildTree(s, 0);
      const simple = buildTree(s, 1);
      this.geometries.push(full, simple);
      let r = 0;
      const p = full.getAttribute('position');
      for (let i = 0; i < p.count; i++) r = Math.max(r, Math.hypot(p.getX(i), p.getZ(i)));
      this.shape[v].set(1, r / s.size);
      const add = (g: BufferGeometry, max: number, range: Vector4, layer: number, caster: boolean): Lod => {
        const l = lodBuffer(g, max);
        const u = { ...this.uniforms, uSize: { value: s.size }, uRange: { value: range }, uCull: { value: new Vector2(reach + 60, 0) } };
        const m = caster ? meshCaster(u) : meshMaterial(u);
        this.materials.push(m);
        const mesh = new Mesh(l.geometry, m);
        mesh.frustumCulled = false;
        mesh.layers.set(layer);
        mesh.renderOrder = caster ? 0 : 5;
        this.meshes.push(mesh);
        return l;
      };
      const b0 = this.tNear * 0.1;
      const b1 = this.tMid * 0.16;
      this.near.push(add(full, 1024, new Vector4(0, this.tNear, 1, b0), 0, false));
      this.mid.push(add(simple, 6144, new Vector4(this.tNear, this.tMid, b0, b1), 0, false));
      this.cast.push(add(simple, 512, new Vector4(0, 1e6, 1, 1), cascadeLayer(0), true));
    });
    this.bake();
  }

  /** Renders every tree from all sides into the card sheets. */
  private bake(): void {
    const r = this.renderer;
    const fh = this.q.impostor;
    const fw = fh / 2;
    const over = 3;
    const w = fw * AZIMUTHS;
    const h = fh * ELEVATIONS.length;
    const big = new WebGLRenderTarget(w * over, h * over, { count: 2 });
    const sheet = (): WebGLArrayRenderTarget =>
      new WebGLArrayRenderTarget(w, h, TREES.length, {
        depthBuffer: false,
        generateMipmaps: true,
        minFilter: LinearMipmapLinearFilter,
        magFilter: LinearFilter,
        anisotropy: 4,
      });
    this.sheetC = sheet();
    this.sheetN = sheet();
    this.bytes += w * h * 4 * 2 * TREES.length * 1.33;
    const eye = new Vector3();
    const u = { ...this.uniforms, uSize: { value: 1 }, uEye: { value: eye } };
    const material = bakeMaterial(u);
    const mesh = new Mesh(this.geometries[0], material);
    mesh.frustumCulled = false;
    const scene = new Scene();
    scene.add(mesh);
    const cam = new OrthographicCamera(-1, 1, 1, -1, -3, 3);
    cam.matrixAutoUpdate = false;
    const down = new Pass(
      `uniform sampler2D tBig;
      void main(){
        ivec2 p = ivec2(gl_FragCoord.xy)*${over};
        vec4 s = vec4(0.0);
        for (int j=0;j<${over};j++) for (int i=0;i<${over};i++) s += texelFetch(tBig,p+ivec2(i,j),0);
        outColor = s/${(over * over).toFixed(1)};
      }`,
      { tBig: { value: null } },
    );
    const right = new Vector3();
    const up = new Vector3();
    TREES.forEach((s, v) => {
      mesh.geometry = this.geometries[v * 2];
      u.uSize.value = s.size;
      const R = this.shape[v].y;
      r.setRenderTarget(big);
      big.viewport.set(0, 0, big.width, big.height);
      r.setRenderTarget(big);
      r.clear(true, true, false);
      for (let e = 0; e < ELEVATIONS.length; e++) {
        const el = (ELEVATIONS[e] * Math.PI) / 180;
        const hh = 0.5 * (Math.cos(el) + 2 * R * Math.sin(el)) * 1.03 + 0.01;
        cam.left = -R * 1.08;
        cam.right = R * 1.08;
        cam.top = hh;
        cam.bottom = -hh;
        cam.updateProjectionMatrix();
        for (let a = 0; a < AZIMUTHS; a++) {
          const az = (a / AZIMUTHS) * 2 * Math.PI;
          const cx = Math.cos(az);
          const cz = Math.sin(az);
          right.set(cz, 0, -cx);
          up.set(-cx * Math.sin(el), Math.cos(el), -cz * Math.sin(el));
          eye.set(cx * Math.cos(el), Math.sin(el), cz * Math.cos(el));
          cam.matrix.makeBasis(right, up, eye).setPosition(0, 0.5, 0);
          cam.updateMatrixWorld(true);
          big.viewport.set(a * fw * over, e * fh * over, fw * over, fh * over);
          r.setRenderTarget(big);
          r.render(scene, cam);
        }
      }
      for (const [k, t] of [this.sheetC, this.sheetN].entries()) {
        t.texture.mipmapsAutoUpdate = v === TREES.length - 1;
        down.uniforms.tBig.value = big.textures[k];
        down.render(r, t, v);
      }
    });
    this.uniforms.tCardC.value = this.sheetC.texture;
    this.uniforms.tCardN.value = this.sheetN.texture;
    big.dispose();
    material.dispose();
    down.dispose();
  }

  /** Places the trees of a resort: x, z, height, seed per tree. */
  setTrees(src: Float32Array, terrain: Terrain, baseAltitude: number, x0: number, z0: number, extent: number): void {
    const n = src.length / 4;
    this.count = n;
    this.x0 = x0;
    this.z0 = z0;
    this.cols = Math.ceil(extent / CELL);
    const cellOf = (i: number) => {
      const c = Math.min(this.cols - 1, Math.max(0, Math.floor((src[i * 4] - x0) / CELL)));
      const r = Math.min(this.cols - 1, Math.max(0, Math.floor((src[i * 4 + 1] - z0) / CELL)));
      return r * this.cols + c;
    };
    this.cells = new Uint32Array(this.cols * this.cols + 1);
    for (let i = 0; i < n; i++) this.cells[cellOf(i) + 1]++;
    for (let c = 0; c < this.cols * this.cols; c++) this.cells[c + 1] += this.cells[c];
    const cursor = this.cells.slice();
    const t = (this.trees = new Float32Array(n * STRIDE));
    for (let i = 0; i < n; i++) {
      const o = cursor[cellOf(i)]++ * STRIDE;
      const x = src[i * 4];
      const z = src[i * 4 + 1];
      const h = treeHeight(src[i * 4 + 2]);
      const a = treeSeed(src[i * 4 + 3], i);
      const y = terrain.height(x, z);
      t[o] = x;
      t[o + 1] = y - 0.05;
      t[o + 2] = z;
      t[o + 3] = h;
      const v = treeVariant(a, x, z, h, baseAltitude + y);
      t[o + 4] = ((a >>> 20) & 63) + 64 * v + 512 * ((a >>> 7) & 63) + 32768 * ((a >>> 13) & 63);
    }
    this.makeChunks();
    this.castX = NaN;
  }

  /**
   * Pushes the boughs of the tree at (x, z) towards (px, pz), m; called again while the push lasts.
   * Afterwards they swing back.
   */
  knock(x: number, z: number, px: number, pz: number): void {
    let k = this.knocks.findIndex((q) => Math.abs(q.x - x) + Math.abs(q.y - z) < 0.2);
    if (k < 0) k = this.swings.findIndex((q) => !q.on);
    if (k < 0) return;
    const s = this.swings[k];
    this.knocks[k].x = x;
    this.knocks[k].y = z;
    s.lx = px;
    s.lz = pz;
    s.on = true;
  }

  /** Boughs follow the push and swing out at 1.6 Hz with a damping ratio of 0.12. */
  swing(dt: number): void {
    const w = 2 * Math.PI * 1.6;
    for (let k = 0; k < KNOCKS; k++) {
      const s = this.swings[k];
      if (!s.on) continue;
      const q = this.knocks[k];
      const pushed = s.lx !== 0 || s.lz !== 0;
      const damp = pushed ? 1.1 : 0.12;
      for (let left = Math.min(dt, 0.1); left > 1e-5; left -= 1 / 120) {
        const h = Math.min(left, 1 / 120);
        s.vx += (w * w * (s.lx - q.z) - 2 * damp * w * s.vx) * h;
        s.vz += (w * w * (s.lz - q.w) - 2 * damp * w * s.vz) * h;
        q.z += s.vx * h;
        q.w += s.vz * h;
      }
      s.lx = s.lz = 0;
      if (Math.abs(q.z) + Math.abs(q.w) + (Math.abs(s.vx) + Math.abs(s.vz)) / w < 0.004) {
        q.set(0, -1e6, 0, 0);
        s.vx = s.vz = 0;
        s.on = false;
      }
    }
  }

  private makeChunks(): void {
    const corner = new BufferAttribute(new Int8Array([-1, -1, 1, -1, 1, 1, -1, 1]), 2);
    const index = new BufferAttribute(new Uint16Array([0, 1, 2, 0, 2, 3]), 1);
    const show = cardMaterial(this.uniforms);
    const cast = cardCaster(this.uniforms);
    const blend = farCardMaterial(this.uniforms);
    this.materials.push(show, cast, blend);
    const size = Math.ceil(this.cols / CHUNKS);
    const t = this.trees;
    for (let cj = 0; cj < CHUNKS; cj++)
      for (let ci = 0; ci < CHUNKS; ci++) {
        const list: number[] = [];
        for (let j = cj * size; j < Math.min(this.cols, (cj + 1) * size); j++) {
          const a = this.cells[j * this.cols + Math.min(this.cols, ci * size)];
          const b = this.cells[j * this.cols + Math.min(this.cols, (ci + 1) * size)];
          for (let i = a; i < b; i++) list.push(i);
        }
        if (list.length === 0) continue;
        const d = new Float32Array(list.length * STRIDE);
        let lo = 1e9;
        let hi = -1e9;
        list.forEach((i, k) => {
          d.set(t.subarray(i * STRIDE, (i + 1) * STRIDE), k * STRIDE);
          lo = Math.min(lo, t[i * STRIDE + 1]);
          hi = Math.max(hi, t[i * STRIDE + 1] + t[i * STRIDE + 3]);
        });
        this.bytes += d.byteLength;
        const g = new InstancedBufferGeometry();
        g.setAttribute('aCorner', corner);
        g.setIndex(index);
        attach(g, new InstancedInterleavedBuffer(d, STRIDE, 1));
        g.instanceCount = list.length;
        const w = size * CELL;
        g.boundingSphere = new Sphere(
          new Vector3(this.x0 + (ci + 0.5) * w, (lo + hi) / 2, this.z0 + (cj + 0.5) * w),
          Math.hypot(w * 0.71 + 6, (hi - lo) / 2),
        );
        this.geometries.push(g);
        const mesh = new Mesh(g, show);
        mesh.renderOrder = 6;
        const caster = new Mesh(g, cast);
        caster.layers.set(cascadeLayer(1));
        caster.layers.enable(cascadeLayer(2));
        const far = new Mesh(g, blend);
        far.renderOrder = 7;
        this.chunks.push({ near: mesh, far, sphere: g.boundingSphere });
        this.meshes.push(mesh, far, caster);
      }
  }

  /** Gathers near trees. `planes` are camera-relative frustum side planes as in the clipmap. */
  update(camX: number, camZ: number, focusX: number, focusZ: number, sun: Vector3, planes: Float64Array): void {
    if (this.count === 0) return;
    for (const c of this.chunks) {
      const d = Math.hypot(c.sphere.center.x - camX, c.sphere.center.z - camZ);
      c.near.visible = d - c.sphere.radius < CARD_FAR;
      c.far.visible = d + c.sphere.radius > CARD_FAR - CARD_BLEND;
    }
    for (const l of this.near) l.count = 0;
    for (const l of this.mid) l.count = 0;
    const t = this.trees;
    const far = this.tMid + 4;
    const nearEnd = (this.tNear + 1) ** 2;
    const midStart = (this.tNear * 0.9 - 1) ** 2;
    const far2 = far * far;
    const i0 = this.col(camX - far);
    const i1 = this.col(camX + far);
    const j0 = this.row(camZ - far);
    const j1 = this.row(camZ + far);
    for (let j = j0; j <= j1; j++)
      for (let i = i0; i <= i1; i++) {
        const c = j * this.cols + i;
        const a = this.cells[c];
        const b = this.cells[c + 1];
        if (a === b) continue;
        const rx = this.x0 + i * CELL - camX;
        const rz = this.z0 + j * CELL - camZ;
        if (!inside(planes, rx - 4, rz - 4, CELL + 8, -300, 340)) continue;
        for (let k = a; k < b; k++) {
          const o = k * STRIDE;
          const dx = t[o] - camX;
          const dz = t[o + 2] - camZ;
          const d2 = dx * dx + dz * dz;
          if (d2 > far2) continue;
          const v = (t[o + 4] >> 6) & 7;
          if (d2 < nearEnd) push(this.near[v], t, o);
          if (d2 > midStart) push(this.mid[v], t, o);
        }
      }
    for (const l of this.near) commit(l);
    for (const l of this.mid) commit(l);

    if (Math.abs(focusX - this.castX) > 3 || Math.abs(focusZ - this.castZ) > 3 || Number.isNaN(this.castX)) {
      this.castX = focusX;
      this.castZ = focusZ;
      for (const l of this.cast) l.count = 0;
      // Trees up to a shadow length towards the sun throw shade into the first cascade.
      const s = Math.hypot(sun.x, sun.z) || 1;
      const shade = Math.min(60, (22 * s) / Math.max(0.05, sun.y));
      const ax = focusX + (sun.x / s) * shade * 0.5;
      const az = focusZ + (sun.z / s) * shade * 0.5;
      const reach = 24 + shade * 0.5;
      for (let j = this.row(az - reach); j <= this.row(az + reach); j++)
        for (let i = this.col(ax - reach); i <= this.col(ax + reach); i++) {
          const c = j * this.cols + i;
          for (let k = this.cells[c]; k < this.cells[c + 1]; k++) {
            const o = k * STRIDE;
            if (Math.hypot(t[o] - ax, t[o + 2] - az) < reach) push(this.cast[(t[o + 4] >> 6) & 7], t, o);
          }
        }
      for (const l of this.cast) commit(l);
    }
  }

  private col(x: number): number {
    return Math.min(this.cols - 1, Math.max(0, Math.floor((x - this.x0) / CELL)));
  }
  private row(z: number): number {
    return Math.min(this.cols - 1, Math.max(0, Math.floor((z - this.z0) / CELL)));
  }

  /** Hollows around the trunks for the track textures. */
  readonly wells: WellSource = (x0, z0, x1, z1, put) => {
    const t = this.trees;
    if (this.count === 0) return;
    for (let j = this.row(z0); j <= this.row(z1); j++)
      for (let i = this.col(x0); i <= this.col(x1); i++) {
        const c = j * this.cols + i;
        for (let k = this.cells[c]; k < this.cells[c + 1]; k++) {
          const o = k * STRIDE;
          const x = t[o];
          const z = t[o + 2];
          if (x < x0 || x > x1 || z < z0 || z > z1) continue;
          const h = t[o + 3];
          put(x, z, Math.min(1.5, 0.35 + 0.045 * h), Math.min(0.42, 0.08 + 0.017 * h));
        }
      }
  };

  dispose(): void {
    for (const m of this.materials) m.dispose();
    for (const g of this.geometries) g.dispose();
    for (const l of [...this.near, ...this.mid, ...this.cast]) l.geometry.dispose();
    this.sheetC.dispose();
    this.sheetN.dispose();
  }
}

function attach(g: InstancedBufferGeometry, b: InstancedInterleavedBuffer): void {
  g.setAttribute('iPos', new InterleavedBufferAttribute(b, 4, 0));
  g.setAttribute('iCode', new InterleavedBufferAttribute(b, 1, 4));
}

function lodBuffer(source: BufferGeometry, max: number): Lod {
  const geometry = new InstancedBufferGeometry();
  geometry.setIndex(source.getIndex());
  for (const k of ['position', 'normal', 'uv', 'aKind']) geometry.setAttribute(k, source.getAttribute(k));
  const data = new Float32Array(max * STRIDE);
  const buffer = new InstancedInterleavedBuffer(data, STRIDE, 1);
  buffer.setUsage(DynamicDrawUsage);
  attach(geometry, buffer);
  geometry.instanceCount = 0;
  geometry.boundingSphere = new Sphere();
  return { geometry, buffer, data, max, count: 0 };
}

function push(l: Lod, t: Float32Array, o: number): void {
  if (l.count >= l.max) return;
  const d = l.data;
  const p = l.count++ * STRIDE;
  d[p] = t[o];
  d[p + 1] = t[o + 1];
  d[p + 2] = t[o + 2];
  d[p + 3] = t[o + 3];
  d[p + 4] = t[o + 4];
}

function commit(l: Lod): void {
  l.geometry.instanceCount = l.count;
  l.buffer.clearUpdateRanges();
  if (l.count === 0) return;
  l.buffer.addUpdateRange(0, l.count * STRIDE);
  l.buffer.needsUpdate = true;
}

function inside(p: Float64Array, x: number, z: number, s: number, lo: number, hi: number): boolean {
  for (let k = 0; k < 16; k += 4) {
    const a = p[k];
    const b = p[k + 1];
    const c = p[k + 2];
    if (a * (a > 0 ? x + s : x) + b * (b > 0 ? hi : lo) + c * (c > 0 ? z + s : z) + p[k + 3] < 0) return false;
  }
  return true;
}
