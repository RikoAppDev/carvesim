import {
  ClampToEdgeWrapping,
  DataTexture,
  FloatType,
  HalfFloatType,
  LinearFilter,
  LinearMipmapLinearFilter,
  NearestFilter,
  RedFormat,
  RedIntegerFormat,
  RGBAFormat,
  RGFormat,
  UnsignedByteType,
  UnsignedShortType,
  Vector2,
  Vector4,
  WebGLRenderTarget,
  type IUniform,
  type WebGLRenderer,
} from 'three';
import type { Work } from '../core/slices';
import type { GridMeta, Resort } from '../core/types';
import type { ByteGrid, HeightGrid } from '../world/grids';
import type { Terrain } from '../world/terrain';
import { Pass } from './pass';
import { SURFACE_GLSL } from './surface-glsl';

/** Width of one groomer pass, metres. */
export const PASS_WIDTH = 5.2;

/** What the processor works out for the textures. */
interface Parts {
  bounds: HeightBounds;
  /** Grid of the masks, slopes and grooming. */
  fine: GridMeta;
  mask: Uint8Array;
  groom: Uint8Array;
  low: { data: Float32Array; grid: GridMeta };
}

function* workOut(resort: Resort, terrain: Terrain, grain: number): Work<Parts> {
  const { core, far } = resort.meta;
  const r = resort.rasters;
  const bounds = yield* HeightBounds.make(r.core, core, r.far, far, terrain.mogulMask, r.canopy);
  const fine: GridMeta = { ...core, cols: Math.floor((core.cols - 1) / grain) + 1, rows: Math.floor((core.rows - 1) / grain) + 1, cell: core.cell * grain };
  const mask = new Uint8Array(fine.cols * fine.rows * 4);
  for (let j = 0; j < fine.rows; j++) {
    if (j % 32 === 0) yield;
    for (const [k, d] of [r.pisteDist, r.pisteDir, r.canopy, terrain.mogulMask].entries()) d.row(j * grain, mask, j * fine.cols * 4 + k, 4, grain);
  }
  const groom = yield* buildGroomCoordinate(resort, fine, grain);
  return { bounds, fine, mask, groom, low: yield* smoothGrid(r.core, core, 8) };
}

/** GPU copies of the resort grids and textures derived from them. */
export class TerrainData {
  readonly uniforms: Record<string, IUniform>;
  readonly core: GridMeta;
  readonly far: GridMeta;
  readonly bounds: HeightBounds;
  /** Texture memory in bytes. */
  bytes = 0;

  private readonly gradCore: WebGLRenderTarget;
  private readonly gradFar: WebGLRenderTarget;
  private readonly aux: WebGLRenderTarget;
  private readonly textures: DataTexture[] = [];
  private readonly gradPass: Pass;
  private readonly auxPass: Pass;
  private drift = -1;

  /** `grain`: nodes of the height grid per texel of the masks and slopes, 1 or 2. */
  static *make(renderer: WebGLRenderer, resort: Resort, terrain: Terrain, auxCell: number, anisotropy: number, grain: number): Work<TerrainData> {
    return new TerrainData(renderer, resort, terrain, auxCell, anisotropy, yield* workOut(resort, terrain, grain));
  }

  private constructor(
    private readonly renderer: WebGLRenderer,
    resort: Resort,
    private readonly terrain: Terrain,
    auxCell: number,
    anisotropy: number,
    { bounds, fine, mask, groom: lines, low: lo }: Parts,
  ) {
    const { core, far } = resort.meta;
    const r = resort.rasters;
    this.core = core;
    this.far = far;
    this.bounds = bounds;
    const heights = (d: Float32Array, g: GridMeta) => {
      const t = new DataTexture(d, g.cols, g.rows, RedFormat, FloatType);
      t.minFilter = t.magFilter = NearestFilter;
      this.track(t, d.byteLength);
      return t;
    };
    const maskTex = new DataTexture(mask, fine.cols, fine.rows, RGBAFormat, UnsignedByteType);
    maskTex.minFilter = LinearMipmapLinearFilter;
    maskTex.magFilter = LinearFilter;
    maskTex.generateMipmaps = true;
    this.track(maskTex, mask.byteLength * 1.33);

    const groom = new DataTexture(lines, fine.cols, fine.rows, RGFormat, UnsignedByteType);
    groom.minFilter = groom.magFilter = NearestFilter;
    groom.unpackAlignment = 1;
    this.track(groom, lines.byteLength);

    const grad = (g: GridMeta) => {
      const t = new WebGLRenderTarget(g.cols, g.rows, {
        format: RGFormat,
        type: HalfFloatType,
        depthBuffer: false,
        generateMipmaps: true,
        minFilter: LinearMipmapLinearFilter,
        magFilter: LinearFilter,
        anisotropy,
      });
      this.bytes += g.cols * g.rows * 4 * 1.33;
      return t;
    };
    this.gradCore = grad(fine);
    this.gradFar = grad(far);
    const aw = Math.ceil(((core.cols - 1) * core.cell) / auxCell);
    const ah = Math.ceil(((core.rows - 1) * core.cell) / auxCell);
    this.aux = new WebGLRenderTarget(aw, ah, {
      depthBuffer: false,
      generateMipmaps: true,
      minFilter: LinearMipmapLinearFilter,
      wrapS: ClampToEdgeWrapping,
      wrapT: ClampToEdgeWrapping,
    });
    this.bytes += aw * ah * 4 * 1.33;

    const grid = (g: GridMeta) => new Vector4(g.x0, g.z0, g.cell, 1 / g.cell);
    const stacked = new Float32Array(far.cols * (far.rows + lo.grid.rows));
    stacked.set(r.far);
    for (let j = 0; j < lo.grid.rows; j++) {
      const row = lo.data.subarray(j * lo.grid.cols, j * lo.grid.cols + Math.min(lo.grid.cols, far.cols));
      stacked.set(row, (far.rows + j) * far.cols);
    }
    this.uniforms = {
      ...this.pack(r.core),
      tFar: { value: heights(stacked, { ...far, rows: far.rows + lo.grid.rows }) },
      uLoG: { value: grid(lo.grid) },
      uLoN: { value: new Vector2(Math.min(lo.grid.cols, far.cols), lo.grid.rows) },
      tMask: { value: maskTex },
      tGroom: { value: groom },
      uCoreG: { value: grid(core) },
      uMaskG: { value: grid(fine) },
      uMaskN: { value: new Vector2(fine.cols, fine.rows) },
      uFarG: { value: grid(far) },
      uCoreN: { value: new Vector2(core.cols, core.rows) },
      uFarN: { value: new Vector2(far.cols, far.rows) },
      uDrift: { value: terrain.driftScale() },
      tGrad: { value: this.gradCore.texture },
      tGradFar: { value: this.gradFar.texture },
      tAux: { value: this.aux.texture },
    };

    this.auxPass = new Pass(AUX_FRAG, { ...this.uniforms, uAuxCell: { value: new Vector2(this.aux.width, this.aux.height) } });
    this.gradPass = new Pass(
      `${SURFACE_GLSL}
      uniform int uWhich;
      void main(){
        vec2 c = gl_FragCoord.xy-0.5;
        vec2 p = uWhich==0 ? uMaskG.xy+c*uMaskG.z : uFarG.xy+c*uFarG.z;
        vec3 s = uWhich==0 ? surfaceAt(p) : sfSpline(tFar,uFarG,uFarN,p);
        outColor = vec4(s.yz,0.0,1.0);
      }`,
      { ...this.uniforms, uWhich: { value: 0 } },
    );
  }

  private pack(d: HeightGrid): Record<string, IUniform> {
    const base = new Float32Array(d.base.length * 2);
    for (let k = 0; k < d.base.length; k++) {
      base[k * 2] = d.base[k];
      base[k * 2 + 1] = d.step[k] * 0.001;
    }
    const node = new DataTexture(d.low, d.cols, d.rows, RedIntegerFormat, UnsignedShortType);
    node.internalFormat = 'R16UI';
    node.unpackAlignment = 2;
    const block = new DataTexture(base, d.across, d.down, RGFormat, FloatType);
    for (const t of [node, block]) t.minFilter = t.magFilter = NearestFilter;
    this.track(node, d.low.byteLength);
    this.track(block, base.byteLength);
    return { tCore: { value: node }, tBase: { value: block } };
  }

  /** The page keeps no copy: everything here can be made again from the grids of the resort. */
  private track(t: DataTexture, bytes: number): void {
    t.wrapS = t.wrapT = ClampToEdgeWrapping;
    t.needsUpdate = true;
    const { width, height } = t.image;
    t.onUpdate = () => {
      t.image = { data: null as unknown as Uint8Array<ArrayBuffer>, width, height };
    };
    this.textures.push(t);
    this.bytes += bytes;
  }

  get passes(): Pass[] {
    return [this.gradPass, this.auxPass];
  }

  /** Computes the derived textures. Called once per resort, before the first frame. */
  bake(): void {
    this.gradPass.uniforms.uWhich.value = 1;
    this.gradPass.render(this.renderer, this.gradFar);
    this.updateRelief(true);
    this.auxPass.renderBands(this.renderer, this.aux, 8);
    this.auxPass.dispose();
  }

  /** The gradient texture contains the relief, so it follows the amount of fresh snow. */
  updateRelief(force = false): void {
    const d = this.terrain.driftScale();
    if (!force && Math.abs(d - this.drift) < 1e-4) return;
    this.drift = d;
    this.uniforms.uDrift.value = d;
    this.gradPass.uniforms.uWhich.value = 0;
    this.gradPass.render(this.renderer, this.gradCore);
  }

  dispose(): void {
    for (const t of this.textures) t.dispose();
    this.gradCore.dispose();
    this.gradFar.dispose();
    this.aux.dispose();
    for (const p of this.passes) p.dispose();
  }
}

/** r: sky view factor, g: convexity over 7 m, b: convexity over 30 m (0.5 = flat), a: canopy cover, smoothed. */
const AUX_FRAG = `${SURFACE_GLSL}
uniform vec2 uAuxCell;
float hAt(vec2 p){ return sfMacro(p, sfBorder(p)).x; }
float nearH(vec2 p){
  vec2 lo = uCoreG.xy, hi = uCoreG.xy+vec2(uCoreN-1)*uCoreG.z;
  if (all(greaterThan(p,lo)) && all(lessThan(p,hi))) return sfNode(ivec2((p-uCoreG.xy)*uCoreG.w+0.5));
  return texelFetch(tFar, clamp(ivec2((p-uFarG.xy)*uFarG.w+0.5),ivec2(0),uFarN-1),0).r;
}
void main(){
  vec2 lo = uCoreG.xy, hi = uCoreG.xy+vec2(uCoreN-1)*uCoreG.z;
  vec2 p = mix(lo,hi,gl_FragCoord.xy/uAuxCell);
  float h = hAt(p);
  float svf = 0.0;
  for (int a=0;a<12;a++){
    float an = (float(a)+0.5)*0.5235988;
    vec2 d = vec2(cos(an),sin(an));
    float t = 0.0, r = 8.0;
    for (int s=0;s<11;s++){
      t = max(t,(nearH(p+d*r)-h)/r);
      r *= 1.72;
    }
    svf += 1.0/(1.0+t*t);
  }
  svf /= 12.0;
  float c1 = 0.0, c2 = 0.0, cov = 0.0;
  for (int a=0;a<8;a++){
    float an = float(a)*0.7853982;
    vec2 d = vec2(cos(an),sin(an));
    c1 += hAt(p+d*7.0);
    c2 += hAt(p+d*30.0);
    cov += min(1.0, texture(tMask,(p+d*4.0-uMaskG.xy)*uMaskG.w/vec2(uMaskN)).b*255.0/24.0);
  }
  c1 = (h-c1/8.0)/7.0;
  c2 = (h-c2/8.0)/30.0;
  outColor = vec4(svf, 0.5+0.9*c1, 0.5+1.5*c2, cov/8.0);
}`;

const NONE = 255;
const RUNS = 127;
/** Outer edge of the pass at the lateral distance a; the middle pass lies astride the centre line. */
const passEdge = (a: number): number => (Math.max(0, Math.round(a / PASS_WIDTH - 0.5)) + 0.5) * PASS_WIDTH;

/**
 * Lateral distance from the smoothed centre line of a groomed piste, 4 mm steps around 16384 in the lower 15 bits,
 * 0 = no line. The groomer ridges are lines of equal lateral distance. Where two runs meet, the longer one is groomed
 * last and over whole passes, so the seam is the outer edge of its last pass; the top bit marks its nodes there.
 */
function* buildGroomCoordinate(resort: Resort, g: GridMeta, grain: number): Work<Uint8Array> {
  const dist = resort.rasters.pisteDist;
  // The lines go on far enough beyond the edge to give the last ridge its neighbours.
  const least = grain > 1 ? 98 : 108;
  const out = new Uint8Array(g.cols * g.rows * 2);
  const best = new Uint8Array(g.cols * g.rows).fill(NONE);
  // The main run is groomed over its full width and side runs end at its border.
  const runs = resort.meta.pistes.filter((p) => p.groomed && p.line.length >= 6).sort((a, b) => b.line.length - a.line.length);
  for (let rank = 0; rank < runs.length; rank++) {
    const p = runs[rank];
    const own = Math.min(RUNS - 1, rank);
    const n = p.line.length / 2;
    // A groomer drives wide arcs and does not follow every wiggle of a mapped line.
    const line = Float64Array.from(p.line);
    for (let pass = 0; pass < 10; pass++) {
      let ax = line[0];
      let az = line[1];
      for (let i = 1; i < n - 1; i++) {
        const x = line[i * 2];
        const z = line[i * 2 + 1];
        line[i * 2] = 0.25 * ax + 0.5 * x + 0.25 * line[i * 2 + 2];
        line[i * 2 + 1] = 0.25 * az + 0.5 * z + 0.25 * line[i * 2 + 3];
        ax = x;
        az = z;
      }
    }
    // Beyond the ends the line goes on straight.
    const at = (i: number, c: number) => {
      if (i < 0) return line[c] + (line[c] - line[2 + c]) * -i;
      if (i > n - 1) return line[(n - 1) * 2 + c] + (line[(n - 1) * 2 + c] - line[(n - 2) * 2 + c]) * (i - n + 1);
      return line[i * 2 + c];
    };
    const inner = passEdge(p.width / 2 + 3);
    const half = Math.max(inner, passEdge(Math.min(62, p.width / 2 + 14)));
    for (let k = -3; k < n + 2; k++) {
      if (k % 8 === 0) yield;
      const sub = 6;
      const px = new Float64Array(sub + 1);
      const pz = new Float64Array(sub + 1);
      for (let s = 0; s <= sub; s++) {
        const t = s / sub;
        const w0 = (1 - t) ** 3 / 6;
        const w1 = (3 * t ** 3 - 6 * t * t + 4) / 6;
        const w2 = (-3 * t ** 3 + 3 * t * t + 3 * t + 1) / 6;
        const w3 = t ** 3 / 6;
        px[s] = w0 * at(k - 1, 0) + w1 * at(k, 0) + w2 * at(k + 1, 0) + w3 * at(k + 2, 0);
        pz[s] = w0 * at(k - 1, 1) + w1 * at(k, 1) + w2 * at(k + 1, 1) + w3 * at(k + 2, 1);
      }
      const x0 = Math.min(px[0], px[sub]) - half;
      const x1 = Math.max(px[0], px[sub]) + half;
      const z0 = Math.min(pz[0], pz[sub]) - half;
      const z1 = Math.max(pz[0], pz[sub]) + half;
      const i0 = Math.max(0, Math.floor((x0 - g.x0) / g.cell));
      const i1 = Math.min(g.cols - 1, Math.ceil((x1 - g.x0) / g.cell));
      const j0 = Math.max(0, Math.floor((z0 - g.z0) / g.cell));
      const j1 = Math.min(g.rows - 1, Math.ceil((z1 - g.z0) / g.cell));
      for (let j = j0; j <= j1; j++) {
        for (let i = i0; i <= i1; i++) {
          const o = j * g.cols + i;
          if (dist.at(i * grain, j * grain) < least) continue;
          const x = g.x0 + i * g.cell;
          const z = g.z0 + j * g.cell;
          let d2 = 1e9;
          let u = 0;
          for (let s = 0; s < sub; s++) {
            const ex = px[s + 1] - px[s];
            const ez = pz[s + 1] - pz[s];
            const len2 = ex * ex + ez * ez || 1e-9;
            const t = Math.max(0, Math.min(1, ((x - px[s]) * ex + (z - pz[s]) * ez) / len2));
            const qx = x - px[s] - t * ex;
            const qz = z - pz[s] - t * ez;
            const q2 = qx * qx + qz * qz;
            if (q2 < d2) {
              d2 = q2;
              u = Math.sqrt(q2) * Math.sign(ex * qz - ez * qx);
            }
          }
          const a = Math.abs(u);
          const key = a < inner ? own : RUNS + own;
          if (a > half || key > best[o]) continue;
          // Another stretch of the same line may be nearer.
          if (key === best[o] && a >= Math.abs(out[o * 2] * 256 + out[o * 2 + 1] - 16384) * 0.004) continue;
          best[o] = key;
          const v = Math.round(16384 + u * 250);
          out[o * 2] = v >> 8;
          out[o * 2 + 1] = v & 255;
        }
      }
    }
  }
  // Nodes of the upper run within two cells of the lower one.
  const c = g.cols;
  for (let j = 2; j < g.rows - 2; j++) {
    if (j % 32 === 0) yield;
    for (let i = 2; i < c - 2; i++) {
      const o = j * c + i;
      const a = best[o];
      if (a === NONE) continue;
      for (const q of [o + 1, o + c, o + c + 1, o + c - 1]) {
        const b = best[q];
        if (b === NONE || a % RUNS === b % RUNS) continue;
        const top = a < b ? o : q;
        for (let y = -2; y <= 2; y++)
          for (let x = -2; x <= 2; x++) {
            const n = top + y * c + x;
            if (n >= 0 && n < best.length && best[n] !== NONE && best[n] % RUNS === best[top] % RUNS) out[n * 2] |= 128;
          }
      }
    }
  }
  return out;
}

/** Heights of large, perfectly level areas of the far grid below the altitude where lakes freeze over. */
export function lakeLevels(d: Float32Array, g: GridMeta, highest: number): number[] {
  const area = new Map<number, number>();
  for (let j = 1; j < g.rows - 1; j += 2)
    for (let i = 1; i < g.cols - 1; i += 2) {
      const o = j * g.cols + i;
      const h = d[o];
      if (h > highest || Math.abs(d[o + 1] - h) + Math.abs(d[o + g.cols] - h) + Math.abs(d[o - 1] - h) > 0.02) continue;
      const k = Math.round(h);
      area.set(k, (area.get(k) ?? 0) + 4 * g.cell * g.cell);
    }
  return [...area].filter((a) => a[1] > 4e5).sort((a, b) => b[1] - a[1]).slice(0, 4).map((a) => a[0]);
}

/** Rows of a grid one at a time; the last sixteen stay as they are. */
function rowsOf(d: Float32Array | HeightGrid, cols: number): (j: number) => Float32Array {
  if (d instanceof Float32Array) return (j) => d.subarray(j * cols, (j + 1) * cols);
  const kept = Array.from({ length: 16 }, () => ({ j: -1, row: new Float32Array(cols) }));
  return (j) => {
    const k = kept[j & 15];
    if (k.j !== j) {
      k.j = j;
      d.row(j, k.row);
    }
    return k.row;
  };
}

/** Every n-th node of a grid with tent weights over n nodes to each side. */
function* smoothGrid(d: HeightGrid, g: GridMeta, n: number): Work<Parts['low']> {
  const cols = Math.floor((g.cols - 1) / n) + 1;
  const rows = Math.floor((g.rows - 1) / n) + 1;
  const half = new Float32Array(cols * g.rows);
  const run = (src: Float32Array, at: number, stride: number, i: number, count: number): number => {
    let s = 0;
    let w = 0;
    for (let k = 1 - n; k < n; k++) {
      const j = i * n + k;
      if (j < 0 || j >= count) continue;
      const t = n - Math.abs(k);
      s += t * src[at + j * stride];
      w += t;
    }
    return s / w;
  };
  const rowOf = rowsOf(d, g.cols);
  for (let j = 0; j < g.rows; j++) {
    if (j % 32 === 0) yield;
    const row = rowOf(j);
    for (let i = 0; i < cols; i++) half[j * cols + i] = run(row, 0, 1, i, g.cols);
  }
  const data = new Float32Array(cols * rows);
  yield;
  for (let i = 0; i < cols; i++) for (let j = 0; j < rows; j++) data[j * cols + i] = run(half, i, cols, j, g.rows);
  return { data, grid: { cols, rows, cell: g.cell * n, x0: g.x0, z0: g.z0 } };
}

interface BoundsLevel {
  g: GridMeta;
  lo: Float32Array;
  hi: Float32Array;
  /** Bound of the second derivative in any direction, 1/m. Negative where trees stand. */
  curve: Float32Array;
}

/** Curvature bound per block. The second derivative of a cubic B-spline interpolates the second differences. */
function* curvature(d: Float32Array | HeightGrid, g: GridMeta, block: number, cols: number, rows: number, bumps?: ByteGrid, trees?: ByteGrid): Work<Float32Array> {
  const out = new Float32Array(cols * rows);
  const wood = new Uint8Array(cols * rows);
  const s = 1 / (g.cell * g.cell);
  const n = g.cols;
  const rowOf = rowsOf(d, n);
  const bump = new Uint8Array(n);
  const wooded = new Uint8Array(n);
  for (let j = 1; j < g.rows - 1; j++) {
    if (j % 32 === 0) yield;
    const up1 = rowOf(j - 1);
    const mid = rowOf(j);
    const down1 = rowOf(j + 1);
    bumps?.row(j, bump);
    trees?.row(j, wooded);
    const bj = Math.floor(j / block);
    // A node on the seam belongs to both blocks.
    const up = j % block === 0;
    for (let i = 1; i < n - 1; i++) {
      const h = 2 * mid[i];
      let k =
        (Math.abs(mid[i - 1] - h + mid[i + 1]) +
          Math.abs(up1[i] - h + down1[i]) +
          0.5 * Math.abs(down1[i + 1] - down1[i - 1] - up1[i + 1] + up1[i - 1])) * s;
      if (bump[i] > 0) k += 1;
      const b = bj * cols + ((i / block) | 0);
      if (k > out[b]) out[b] = k;
      if (wooded[i] > 0) wood[b] = 1;
      if (i % block === 0 && k > out[b - 1]) out[b - 1] = k;
      if (up && k > out[b - cols]) out[b - cols] = k;
      if (up && i % block === 0 && k > out[b - cols - 1]) out[b - cols - 1] = k;
    }
  }
  for (let b = 0; b < out.length; b++) if (wood[b]) out[b] = -out[b] - 1e-6;
  return out;
}

/** Range of heights per block, with two nodes around it. */
function ranges(d: Float32Array, g: GridMeta, block: number, cols: number, rows: number): { lo: Float32Array; hi: Float32Array } {
  const lo = new Float32Array(cols * rows).fill(1e9);
  const hi = new Float32Array(cols * rows).fill(-1e9);
  for (let j = 0; j < rows; j++)
    for (let i = 0; i < cols; i++) {
      const o = j * cols + i;
      for (let z = Math.max(0, j * block - 2); z <= Math.min(g.rows - 1, (j + 1) * block + 2); z++)
        for (let x = Math.max(0, i * block - 2); x <= Math.min(g.cols - 1, (i + 1) * block + 2); x++) {
          const v = d[z * g.cols + x];
          if (v < lo[o]) lo[o] = v;
          if (v > hi[o]) hi[o] = v;
        }
    }
  return { lo, hi };
}

/** Minimum and maximum height and curvature per block, as a pyramid, for culling and the choice of mesh density. */
export class HeightBounds {
  private readonly levels: BoundsLevel[] = [];
  private readonly farLevels: BoundsLevel[] = [];

  private constructor(private readonly core: GridMeta) {}

  static *make(core: HeightGrid, cg: GridMeta, far: Float32Array, fg: GridMeta, bumps: ByteGrid, trees: ByteGrid): Work<HeightBounds> {
    const b = new HeightBounds(cg);
    yield* b.build(core, cg, 8, b.levels, bumps, trees);
    yield* b.build(far, fg, 4, b.farLevels);
    return b;
  }

  private *build(d: Float32Array | HeightGrid, g: GridMeta, block: number, out: BoundsLevel[], bumps?: ByteGrid, trees?: ByteGrid): Work {
    let cols = Math.ceil(g.cols / block);
    let rows = Math.ceil(g.rows / block);
    let { lo, hi } = d instanceof Float32Array ? ranges(d, g, block, cols, rows) : d;
    let curve = yield* curvature(d, g, block, cols, rows, bumps, trees);
    let cell = g.cell * block;
    for (;;) {
      yield;
      out.push({ g: { cols, rows, cell, x0: g.x0, z0: g.z0 }, lo, hi, curve });
      if (cols <= 2 && rows <= 2) break;
      const c2 = Math.ceil(cols / 2);
      const r2 = Math.ceil(rows / 2);
      const l2 = new Float32Array(c2 * r2).fill(1e9);
      const h2 = new Float32Array(c2 * r2).fill(-1e9);
      const k2 = new Float32Array(c2 * r2);
      for (let j = 0; j < rows; j++)
        for (let i = 0; i < cols; i++) {
          const o = (j >> 1) * c2 + (i >> 1);
          l2[o] = Math.min(l2[o], lo[j * cols + i]);
          h2[o] = Math.max(h2[o], hi[j * cols + i]);
          const k = curve[j * cols + i];
          const m = Math.max(Math.abs(k), Math.abs(k2[o]));
          k2[o] = k < 0 || k2[o] < 0 ? -m : m;
        }
      cols = c2;
      rows = r2;
      cell *= 2;
      lo = l2;
      hi = h2;
      curve = k2;
    }
  }

  /** Height range of a square with a margin for relief. False when it lies outside the world. */
  query(x: number, z: number, size: number, out: { lo: number; hi: number; curve: number; wood: boolean }): boolean {
    out.lo = 1e9;
    out.hi = -1e9;
    out.curve = 0;
    out.wood = false;
    const c = this.core;
    const inside =
      x > c.x0 + 130 && z > c.z0 + 130 && x + size < c.x0 + (c.cols - 1) * c.cell - 130 && z + size < c.z0 + (c.rows - 1) * c.cell - 130;
    const list = inside ? this.levels : this.farLevels;
    let k = 0;
    while (k < list.length - 1 && list[k].g.cell < size) k++;
    const { g, lo, hi, curve } = list[k];
    const i0 = Math.max(0, Math.floor((x - g.x0) / g.cell));
    const i1 = Math.min(g.cols - 1, Math.floor((x + size - g.x0) / g.cell));
    const j0 = Math.max(0, Math.floor((z - g.z0) / g.cell));
    const j1 = Math.min(g.rows - 1, Math.floor((z + size - g.z0) / g.cell));
    for (let j = j0; j <= j1; j++)
      for (let i = i0; i <= i1; i++) {
        const o = j * g.cols + i;
        if (lo[o] < out.lo) out.lo = lo[o];
        if (hi[o] > out.hi) out.hi = hi[o];
        const c = curve[o];
        if (c < 0) out.wood = true;
        if (Math.abs(c) > out.curve) out.curve = Math.abs(c);
      }
    if (out.lo > out.hi) return false;
    const m = inside ? 1 : 40;
    out.lo -= m;
    out.hi += m;
    return true;
  }
}
