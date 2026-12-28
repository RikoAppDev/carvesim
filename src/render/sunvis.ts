import {
  FloatType,
  HalfFloatType,
  LinearFilter,
  NearestFilter,
  RGBAFormat,
  RGBAIntegerFormat,
  RGFormat,
  UnsignedIntType,
  Vector3,
  Vector4,
  WebGLArrayRenderTarget,
  WebGLRenderTarget,
  type IUniform,
  type WebGLRenderer,
} from 'three';
import type { GridMeta } from '../core/types';
import { Pass } from './pass';
import type { Shared } from './shared';
import { SURFACE_GLSL } from './surface-glsl';
import type { TerrainData } from './terrain-data';

/**
 * Mountain self-shadowing. For every texel the height of the shadow volume above it is the maximum over all
 * points towards the sun of h - distance * tan(elevation). That maximum is found by doubling: pass i compares
 * a texel with the result of the previous pass 2^i steps towards the sun, so 10 passes reach 1024 steps.
 * Two finished textures are cross-faded, and one or two passes run per frame, so a moving sun never hitches.
 */
const SWEEP_FRAG = /* glsl */ `
uniform MAP tPrev, tFarS;
uniform vec4 uGrid;   // x0, z0, 1/width, 1/height in metres
uniform vec4 uFarGrid;
uniform vec3 uStep;   // direction xz, distance
uniform float uTan;
uniform int uLast, uUseFar;
vec4 fetch(MAP t, vec2 uv){
  vec2 n = vec2(textureSize(t,0));
  vec2 f = clamp(uv*n-0.5, vec2(0.0), n-1.001);
  ivec2 i = ivec2(f);
  vec2 w = f-vec2(i);
  return mix(mix(AT(t,i),AT(t,i+ivec2(1,0)),w.x),
             mix(AT(t,i+ivec2(0,1)),AT(t,i+ivec2(1,1)),w.x),w.y);
}
void main(){
  vec4 a = AT(tPrev, ivec2(gl_FragCoord.xy));
  vec2 p = uGrid.xy + vUv/uGrid.zw;
  vec2 q = p + uStep.xy*uStep.z;
  float drop = uStep.z*uTan;
  vec2 uv = (q-uGrid.xy)*uGrid.zw;
  bool inside = all(greaterThan(uv,vec2(0.0))) && all(lessThan(uv,vec2(1.0)));
  vec4 b;
  if (uLast==0 && inside) b = fetch(tPrev, uv);
  else if (uUseFar==1) { b = fetch(tFarS, clamp((q-uFarGrid.xy)*uFarGrid.zw,0.0,1.0)); b.z = -1e4; }
  else b = inside ? fetch(tPrev, uv) : vec4(-1e4);
  if (b.x-drop > a.x) { a.x = b.x-drop; a.y = b.y+uStep.z; }
  a.z = max(a.z, b.z-drop);
  outColor = a;
}`;

interface Field {
  grid: GridMeta;
  cell: number;
  w: number;
  h: number;
  steps: number;
  /** x0, z0, 1 / width, 1 / height. */
  vec: Vector4;
  /** Heights and two work targets of 16 bytes per texel, there only while a sweep runs. */
  base: WebGLRenderTarget | null;
  a: WebGLRenderTarget | null;
  b: WebGLRenderTarget | null;
}

export class SunVisibility {
  private readonly core: Field;
  private readonly far: Field;
  private readonly out: WebGLArrayRenderTarget;
  private readonly outFar: WebGLRenderTarget;
  private readonly sweep: Pass;
  private readonly finish: Pass;
  private readonly prepare: Pass;
  private readonly dir = new Vector3();
  private stage = -1;
  private front = 0;
  private mixTarget = 0;
  bytes = 0;

  constructor(
    private readonly renderer: WebGLRenderer,
    private readonly data: TerrainData,
    private readonly shared: Shared,
    cell: number,
    farCell: number,
  ) {
    const float = renderer.extensions.has('EXT_color_buffer_float');
    this.make = (f) => {
      const t = new WebGLRenderTarget(f.w, f.h, {
        format: float ? RGBAFormat : RGBAIntegerFormat,
        type: float ? FloatType : UnsignedIntType,
        internalFormat: float ? 'RGBA32F' : 'RGBA32UI',
        depthBuffer: false,
        minFilter: NearestFilter,
        magFilter: NearestFilter,
      });
      this.bytes += f.w * f.h * 16;
      return t;
    };
    const read = float
      ? '#define MAP sampler2D\n#define AT(t,i) texelFetch(t,i,0)\n'
      : '#define MAP highp usampler2D\n#define AT(t,i) uintBitsToFloat(texelFetch(t,i,0))\n';
    const field = (grid: GridMeta, c: number): Field => {
      const w = Math.ceil(((grid.cols - 1) * grid.cell) / c);
      const h = Math.ceil(((grid.rows - 1) * grid.cell) / c);
      const vec = new Vector4(grid.x0, grid.z0, 1 / ((grid.cols - 1) * grid.cell), 1 / ((grid.rows - 1) * grid.cell));
      return { grid, cell: c, w, h, vec, steps: Math.ceil(Math.log2(Math.max(w, h))), base: null, a: null, b: null };
    };
    this.core = field(data.core, cell);
    this.far = field(data.far, farCell);
    const o = { format: RGFormat, type: HalfFloatType, depthBuffer: false, minFilter: LinearFilter, magFilter: LinearFilter } as const;
    this.out = new WebGLArrayRenderTarget(this.core.w, this.core.h, 2, o);
    this.outFar = new WebGLRenderTarget(this.far.w, this.far.h, o);
    this.bytes += (this.core.w * this.core.h * 2 + this.far.w * this.far.h) * 4;

    const u: Record<string, IUniform> = {
      tPrev: { value: null },
      tFarS: { value: null },
      uGrid: { value: this.core.vec },
      uFarGrid: { value: this.far.vec },
      uStep: { value: new Vector3() },
      uTan: { value: 0 },
      uLast: { value: 0 },
      uUseFar: { value: 0 },
    };
    this.sweep = new Pass(read + SWEEP_FRAG, u, { bits: !float });
    this.prepare = new Pass(
      `${SURFACE_GLSL}
      uniform vec4 uGrid; uniform int uIsFar;
      void main(){
        vec2 p = uGrid.xy + vUv/uGrid.zw;
        float h = uIsFar==1 ? sfSpline(tFar,uFarG,uFarN,p).x : sfMacro(p,sfBorder(p)).x;
        float c = uIsFar==1 ? 0.0 : texture(tMask,((p-uMaskG.xy)*uMaskG.w+0.5)/vec2(uMaskN)).b*63.75;
        outColor = vec4(h, 0.0, c>2.0 ? h+c*1.05 : -1e4, h);
      }`,
      { ...data.uniforms, uGrid: u.uGrid, uIsFar: { value: 0 } },
      { bits: !float },
    );
    this.finish = new Pass(
      `${read}uniform MAP tPrev, tBase; uniform int uBlur;
      vec2 at(ivec2 i){
        vec4 s = AT(tPrev,i);
        float h = AT(tBase,i).x;
        float w = max(0.7, 0.0055*s.y);
        return vec2((s.x-h)/w-1.0, s.z-h);
      }
      void main(){
        ivec2 i = ivec2(gl_FragCoord.xy);
        vec2 v = at(i);
        // Steps of the wide far grid are rounded off.
        if (uBlur==1){
          ivec2 hi = textureSize(tPrev,0)-1;
          float a = 0.0;
          for (int y=-1;y<=1;y++) for (int x=-1;x<=1;x++)
            a += clamp(at(clamp(i+ivec2(x,y),ivec2(0),hi)).x,-24.0,24.0)*float((2-abs(x))*(2-abs(y)));
          v.x = a/16.0;
        }
        outColor = vec4(clamp(v,-60.0,60.0), 0.0, 1.0);
      }`,
      { tPrev: u.tPrev, tBase: { value: null }, uBlur: { value: 0 } },
    );
    shared.uVisG.value.copy(this.core.vec);
    shared.uVisF.value.copy(this.far.vec);
    shared.tVisFar.value = this.outFar.texture;
    shared.tVis.value = this.out.texture;
  }

  private readonly make: (f: Field) => WebGLRenderTarget;

  get passes(): Pass[] {
    return [this.prepare, this.sweep, this.finish];
  }

  private open(): void {
    for (const f of [this.far, this.core]) {
      f.base ??= this.make(f);
      f.a ??= this.make(f);
      f.b ??= this.make(f);
      this.prepare.uniforms.uIsFar.value = f === this.far ? 1 : 0;
      this.prepare.uniforms.uGrid.value = f.vec;
      this.prepare.render(this.renderer, f.base);
    }
  }

  private close(): void {
    for (const f of [this.core, this.far]) {
      for (const t of [f.base, f.a, f.b]) {
        if (!t) continue;
        t.dispose();
        this.bytes -= f.w * f.h * 16;
      }
      f.base = f.a = f.b = null;
    }
    const u = this.sweep.uniforms;
    u.tPrev.value = u.tFarS.value = this.finish.uniforms.tBase.value = null;
  }

  /** True when no refresh is running and the cross-fade is over. */
  get settled(): boolean {
    return this.stage < 0 && this.shared.uVisMix.value === this.mixTarget;
  }

  /** Starts a refresh for a new sun direction. */
  begin(sun: Vector3): void {
    this.dir.copy(sun);
    this.open();
    this.stage = 0;
  }

  /** Runs at most `passes` sweep passes; returns when idle. */
  tick(passes: number, dt: number): void {
    const s = this.shared;
    const m = s.uVisMix.value;
    if (m !== this.mixTarget) {
      const d = dt * 1.5;
      s.uVisMix.value = this.mixTarget > m ? Math.min(this.mixTarget, m + d) : Math.max(this.mixTarget, m - d);
      return;
    }
    for (let k = 0; k < passes && this.stage >= 0; k++) this.advance();
  }

  /** Finishes everything at once: used while loading. */
  complete(): void {
    while (this.stage >= 0) this.advance();
    this.shared.uVisMix.value = this.mixTarget;
  }

  private advance(): void {
    const nf = this.far.steps;
    const nc = this.core.steps;
    const k = this.stage++;
    if (k < nf) this.pass(this.far, k, false, false);
    else if (k === nf) this.write(this.far, this.outFar, 0);
    else if (k <= nf + nc) this.pass(this.core, k - nf - 1, true, false);
    else if (k === nf + nc + 1) this.pass(this.core, nc, true, true);
    else {
      this.front = 1 - this.front;
      this.write(this.core, this.out, this.front);
      this.mixTarget = this.front;
      this.stage = -1;
      this.close();
    }
  }

  private pass(f: Field, i: number, useFar: boolean, last: boolean): void {
    const u = this.sweep.uniforms;
    const len = Math.hypot(this.dir.x, this.dir.z) || 1e-6;
    u.tPrev.value = (i === 0 ? f.base : f.a)!.texture;
    // Before the far grid is swept its place needs a texture of the same kind, or the driver refuses the whole pass.
    u.tFarS.value ??= u.tPrev.value;
    u.uGrid.value = f.vec;
    // The last pass continues beyond the 2^n - 1 steps that the doubling has covered.
    (u.uStep.value as Vector3).set(this.dir.x / len, this.dir.z / len, f.cell * 2 ** i);
    u.uTan.value = Math.max(-0.06, this.dir.y / len);
    u.uUseFar.value = useFar ? 1 : 0;
    u.uLast.value = last ? 1 : 0;
    this.sweep.render(this.renderer, f.b);
    const t = f.a;
    f.a = f.b;
    f.b = t;
    if (f === this.far) u.tFarS.value = f.a!.texture;
  }

  private write(f: Field, target: WebGLRenderTarget, layer: number): void {
    this.finish.uniforms.tPrev.value = f.a!.texture;
    this.finish.uniforms.tBase.value = f.base!.texture;
    this.finish.uniforms.uBlur.value = f === this.far ? 1 : 0;
    this.finish.render(this.renderer, target, layer);
  }

  dispose(): void {
    this.close();
    this.out.dispose();
    this.outFar.dispose();
    this.sweep.dispose();
    this.finish.dispose();
    this.prepare.dispose();
  }
}
