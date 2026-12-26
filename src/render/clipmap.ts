import {
  BufferAttribute,
  DynamicDrawUsage,
  InstancedBufferGeometry,
  InstancedInterleavedBuffer,
  InterleavedBufferAttribute,
  Vector2,
  Vector4,
  type Camera,
  type IUniform,
  Matrix4,
} from 'three';
import type { TerrainData } from './terrain-data';

export const MAX_LEVELS = 14;
/** Quads along one tile side. */
const QUADS = 64;
const STRIDE = 6;
/** Interior step of the tile variants. All have the same border vertices, so they join without cracks. */
const STEPS = [1, 2, 4, 8] as const;
/** Largest curvature that the snow relief adds to the terrain outside mogul runs, 1/m. */
const RELIEF_CURVATURE = 0.03;

/**
 * Geometry clipmap: nested square rings of instanced tiles. Level l has cells of cell * 2^l and is centred on the
 * viewer, snapped to its own coarse grid. Vertices slide onto the next coarser grid before the ring ends (CDLOD
 * morph), so rings match without cracks. Heights come from the exact surface function in the vertex shader.
 *
 * Seen at a skier's grazing angle, uniform triangles become thinner than a pixel and every pixel is shaded about
 * twice. A tile therefore gets an up to eight times wider interior mesh wherever the curvature bound of its ground
 * keeps the error below a third of a pixel, and below 6 mm within 64 m.
 */
export class Clipmap {
  /** One geometry per entry of STEPS. */
  readonly geometries: InstancedBufferGeometry[];
  /** The same tiles restricted to the shadow cascades and drawn with a quarter of the triangles. */
  readonly casterGeometry: InstancedBufferGeometry;
  readonly uniforms: Record<string, IUniform>;
  triangles = 0;

  /** Set while ski tracks exist: the ground next to the viewer then keeps cells that can show the grooves. */
  grooves = false;

  private readonly buffers: InstancedInterleavedBuffer[];
  private readonly casterBuffer: InstancedInterleavedBuffer;
  private readonly data: Float32Array[];
  private readonly counts = new Int32Array(STEPS.length);
  private readonly tileTriangles: number[];
  private readonly casterData: Float32Array;
  private readonly levels: number;
  /** Side planes of the view frustum relative to the camera position: a, b, c, d. */
  readonly planes = new Float64Array(16);
  private readonly m = new Matrix4();
  private readonly range = { lo: 0, hi: 0, curve: 0, wood: false };

  constructor(
    private readonly td: TerrainData,
    private readonly tiles: number,
    readonly cell: number,
  ) {
    const reach = 24000;
    this.levels = Math.min(MAX_LEVELS, Math.ceil(Math.log2(reach / ((tiles / 2) * QUADS * cell))) + 1);
    const max = this.levels * tiles * tiles;
    this.data = STEPS.map(() => new Float32Array(max * STRIDE));
    this.casterData = new Float32Array(1024 * STRIDE);
    this.buffers = this.data.map((d) => new InstancedInterleavedBuffer(d, STRIDE, 1));
    this.casterBuffer = new InstancedInterleavedBuffer(this.casterData, STRIDE, 1);
    for (const b of [...this.buffers, this.casterBuffer]) b.setUsage(DynamicDrawUsage);
    this.geometries = STEPS.map((s, k) => grid(QUADS, 1, this.buffers[k], tileIndex(s)));
    this.tileTriangles = this.geometries.map((g) => g.index!.count / 3);
    this.casterGeometry = grid(QUADS / 4, 4, this.casterBuffer, tileIndex(1, QUADS / 4));
    this.uniforms = {
      /** Viewer relative to the camera, xz. */
      uClipC: { value: new Vector2() },
      /** Per level: morph start, 1 / morph length, forced morph from camera height. */
      uClipM: { value: Array.from({ length: MAX_LEVELS }, () => new Vector4()) },
    };
  }

  /**
   * Selects visible tiles. `cx, cz` is the centre of the detail, `above` the camera height over ground.
   */
  update(camera: Camera, cx: number, cz: number, above: number, casterRadius: number, pixel: number): void {
    const e = camera.matrixWorld.elements;
    const camX = e[12];
    const camY = e[13];
    const camZ = e[14];
    this.frustum(camera, camX, camY, camZ);
    (this.uniforms.uClipC.value as Vector2).set(cx - camX, cz - camZ);
    const morph = this.uniforms.uClipM.value as Vector4[];
    const n = this.tiles;
    const cd = this.casterData;
    const counts = this.counts.fill(0);
    let casters = 0;
    let holeX0 = 0;
    let holeX1 = 0;
    let holeZ0 = 0;
    let holeZ1 = 0;
    for (let l = 0; l < this.levels; l++) {
      const c = this.cell * 2 ** l;
      const size = c * QUADS;
      const half = (n / 2) * size;
      const lift = above / half;
      if (lift > 1.25 && l < this.levels - 1) continue;
      const end = (n / 2 - 1) * size;
      const last = l === this.levels - 1;
      morph[l].set(last ? 1e9 : end * 0.72, 1 / (end * 0.26), last ? 0 : Math.min(1, Math.max(0, (lift - 0.85) / 0.38)), 0);
      const ox = Math.round(cx / (2 * size)) * 2 * size - half;
      const oz = Math.round(cz / (2 * size)) * 2 * size - half;
      for (let j = 0; j < n; j++) {
        const z = oz + j * size;
        for (let i = 0; i < n; i++) {
          const x = ox + i * size;
          if (x >= holeX0 && x < holeX1 && z >= holeZ0 && z < holeZ1) continue;
          if (!this.td.bounds.query(x, z, size, this.range)) continue;
          const rx = x - camX;
          const rz = z - camZ;
          const nearCaster =
            casterRadius > 0 &&
            casters < 1024 &&
            c >= 0.18 &&
            Math.max(Math.abs(x + size / 2 - cx), Math.abs(z + size / 2 - cz)) < casterRadius + size / 2;
          const visible = this.visible(rx, rz, size, this.range.lo - camY, this.range.hi - camY);
          if (visible) {
            const px = Math.max(rx, -rx - size, 0);
            const pz = Math.max(rz, -rz - size, 0);
            const py = Math.max(this.range.lo - camY, camY - this.range.hi, 0);
            const dist = Math.sqrt(px * px + py * py + pz * pz);
            const near = dist < 64;
            const tol = near ? Math.min(0.006, Math.max(0.004, 0.35 * pixel * dist)) : 0.6 * pixel * dist;
            const k = this.range.curve + RELIEF_CURVATURE + (this.range.wood && dist < 44 ? 0.3 : 0);
            // Linear interpolation over a span s misses at most k * s^2 / 8.
            let span = Math.sqrt((8 * tol) / k) / c;
            if (this.grooves && dist < 16) span = Math.min(span, (dist < 7 ? 0.05 : 0.1) / c);
            const v = span < 2 && near ? 0 : span < 4 ? 1 : span < 8 ? 2 : 3;
            put(this.data[v], counts[v]++, rx, rz, x, z, c, l);
          }
          if (nearCaster) put(cd, casters++, rx, rz, x, z, c, l);
        }
      }
      holeX0 = ox;
      holeX1 = ox + 2 * half;
      holeZ0 = oz;
      holeZ1 = oz + 2 * half;
    }
    this.triangles = 0;
    for (let v = 0; v < STEPS.length; v++) {
      this.commit(this.geometries[v], this.buffers[v], counts[v]);
      this.triangles += counts[v] * this.tileTriangles[v];
    }
    this.commit(this.casterGeometry, this.casterBuffer, casters);
  }

  private commit(g: InstancedBufferGeometry, b: InstancedInterleavedBuffer, count: number): void {
    g.instanceCount = count;
    b.clearUpdateRanges();
    b.addUpdateRange(0, count * STRIDE);
    b.needsUpdate = true;
  }

  private frustum(camera: Camera, x: number, y: number, z: number): void {
    // Planes relative to the camera position, so that far coordinates stay precise.
    const m = this.m.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).elements;
    const p = this.planes;
    for (let k = 0; k < 4; k++) {
      const s = k & 1 ? -1 : 1;
      const r = k >> 1;
      const a = m[3] + s * m[r];
      const b = m[7] + s * m[4 + r];
      const c = m[11] + s * m[8 + r];
      const w = m[15] + s * m[12 + r] + a * x + b * y + c * z;
      p[k * 4] = a;
      p[k * 4 + 1] = b;
      p[k * 4 + 2] = c;
      p[k * 4 + 3] = w;
    }
  }

  private visible(x: number, z: number, s: number, lo: number, hi: number): boolean {
    const p = this.planes;
    for (let k = 0; k < 16; k += 4) {
      const a = p[k];
      const b = p[k + 1];
      const c = p[k + 2];
      if (a * (a > 0 ? x + s : x) + b * (b > 0 ? hi : lo) + c * (c > 0 ? z + s : z) + p[k + 3] < 0) return false;
    }
    return true;
  }

  dispose(): void {
    for (const g of this.geometries) g.dispose();
    this.casterGeometry.dispose();
  }
}

function put(d: Float32Array, k: number, rx: number, rz: number, x: number, z: number, c: number, l: number): void {
  const o = k * STRIDE;
  d[o] = rx;
  d[o + 1] = rz;
  d[o + 2] = x;
  d[o + 3] = z;
  d[o + 4] = c;
  d[o + 5] = l;
}

/** Triangles of a tile whose inner cells are `step` quads wide; cells at the border fan out to all border vertices. */
function tileIndex(step: number, quads = QUADS): Uint16Array {
  const v = quads + 1;
  const idx: number[] = [];
  const at = (i: number, j: number) => j * v + i;
  for (let j = 0; j < quads; j += step)
    for (let i = 0; i < quads; i += step) {
      const i1 = i + step;
      const j1 = j + step;
      if (step === 1 || (i > 0 && j > 0 && i1 < quads && j1 < quads)) {
        idx.push(at(i, j), at(i1, j1), at(i1, j), at(i, j), at(i, j1), at(i1, j1));
        continue;
      }
      const ring: number[] = [];
      const side = (x: number, y: number, dx: number, dy: number, fine: boolean) => {
        for (let k = 0; k < step; k += fine ? 1 : step) ring.push(at(x + dx * k, y + dy * k));
      };
      side(i, j, 0, 1, i === 0);
      side(i, j1, 1, 0, j1 === quads);
      side(i1, j1, 0, -1, i1 === quads);
      side(i1, j, -1, 0, j === 0);
      const mid = at(i + step / 2, j + step / 2);
      for (let k = 0; k < ring.length; k++) idx.push(mid, ring[k], ring[(k + 1) % ring.length]);
    }
  return new Uint16Array(idx);
}

function grid(quads: number, step: number, buffer: InstancedInterleavedBuffer, idx: Uint16Array): InstancedBufferGeometry {
  const g = new InstancedBufferGeometry();
  const v = quads + 1;
  const pos = new Uint8Array(v * v * 4);
  for (let j = 0, o = 0; j < v; j++)
    for (let i = 0; i < v; i++, o += 4) {
      pos[o] = i * step;
      pos[o + 1] = j * step;
    }
  g.setAttribute('aGrid', new BufferAttribute(pos, 4));
  g.setIndex(new BufferAttribute(idx, 1));
  g.setAttribute('aRel', new InterleavedBufferAttribute(buffer, 4, 0));
  g.setAttribute('aCell', new InterleavedBufferAttribute(buffer, 2, 4));
  return g;
}

/** Vertex stage: vertex of the morphed grid as world xz (exact) and camera-relative xz. */
export const CLIPMAP_GLSL = /* glsl */ `
#define MAX_LEVELS ${MAX_LEVELS}
in vec4 aGrid;
in vec4 aRel;
in vec2 aCell;
uniform vec2 uClipC;
uniform vec4 uClipM[MAX_LEVELS];
void clipVertex(out vec2 world, out vec2 rel, out float cell){
  vec2 g = aGrid.xy;
  int l = int(aCell.y+0.5);
  vec2 d = abs(aRel.xy + g*aCell.x - uClipC);
  float k = max(clamp((max(d.x,d.y)-uClipM[l].x)*uClipM[l].y, 0.0, 1.0), uClipM[l].z);
  vec2 odd = fract(g*0.5)*2.0;
  g -= odd*k;
  world = aRel.zw + g*aCell.x;
  rel = aRel.xy + g*aCell.x;
  cell = aCell.x*(1.0+k);
}
`;
