import { HalfFloatType, LinearFilter, NearestFilter, RGBAFormat, Vector4, WebGLArrayRenderTarget, WebGLRenderTarget, type WebGLRenderer } from 'three';
import type { GridMeta } from '../core/types';
import { MOON } from './atmosphere';
import { Pass } from './pass';
import { COMMON_GLSL, SHADOW_GLSL, type Shared } from './shared';
import { SURFACE_GLSL } from './surface-glsl';
import type { TerrainData } from './terrain-data';

const BANDS = 40;

/**
 * Light from the sky and from the surrounding slopes at every place of the land. Stored is the vector
 * B = integral of L(w) w dw over the hemisphere above the slope, one per colour channel, so that the irradiance of
 * a surface with the normal n is dot(B, n): exact for the slope itself and to first order for every furrow and
 * ripple on it. The sky counts only above the real horizon, with its bright rim around the sun; below it the
 * opposite slopes shine with the sunlight and skylight that they receive.
 */
const FRAG = (size: number) => /* glsl */ `
${SURFACE_GLSL}
${COMMON_GLSL}
${SHADOW_GLSL}
uniform vec4 uGrid;  // x0, z0, width, height in metres
uniform int uIsFar;
uniform float uWood; // upper limit of the forest, world height
const vec3 MOON_L = vec3(${MOON.map((v) => (v / Math.PI).toExponential(4)).join(',')});
float heightAt(vec2 p){
  if (uIsFar==0){
    vec2 lo = uCoreG.xy, hi = uCoreG.xy+vec2(uCoreN-1)*uCoreG.z;
    if (all(greaterThan(p,lo)) && all(lessThan(p,hi))) return sfNode(ivec2((p-uCoreG.xy)*uCoreG.w+0.5));
  }
  return texelFetch(tFar, clamp(ivec2((p-uFarG.xy)*uFarG.w+0.5),ivec2(0),uFarN-1),0).r;
}
vec3 skyL(vec3 d){
  vec2 uv = skyUv(d);
  // The aureole is limited, as in the harmonics: its core is a few degrees wide and belongs to the direct light.
  vec3 L = textureLod(tSkyR,uv,0.0).rgb + textureLod(tSkyM,uv,0.0).rgb*min(miePhase(dot(d,uSunDir), 0.78), 2.0);
  // Two scattering orders overstate the saturation of skylight, and snow in the shade shows nothing but skylight.
  L = mix(L, vec3(dot(L,vec3(0.2126,0.7152,0.0722))), 0.34);
  return mix(L+MOON_L, uCloudRad, uCloud.z);
}
vec3 groundL(vec2 p, vec3 Esky){
  float e = uIsFar==1 ? 80.0 : 24.0, h = heightAt(p);
  vec3 n = normalize(vec3(heightAt(p-vec2(e,0.0))-heightAt(p+vec2(e,0.0)), 2.0*e, heightAt(p-vec2(0.0,e))-heightAt(p+vec2(0.0,e))));
  float lit = smoothstep(1.0,-1.0,visRaw(p).x)*max(0.0,dot(n,uSunDir))*(1.0-0.5*uCloud.w);
  vec2 uv = ((p-uMaskG.xy)*uMaskG.w+0.5)/vec2(uMaskN);
  bool core = min(min(uv.x,uv.y),min(1.0-uv.x,1.0-uv.y)) > 0.0;
  float wood = core ? smoothstep(2.0,26.0,textureLod(tMask,uv,0.0).b*255.0) : 0.6*smoothstep(60.0,-120.0,h-uWood);
  // Forest is dark; steep faces show rock.
  float alb = mix(0.84,0.16,wood)*mix(1.0,0.45,smoothstep(0.75,0.55,n.y));
  return (sunIrradiance(h)*lit+Esky)*(alb/PI);
}
void main(){
  vec2 p = uGrid.xy+vUv*uGrid.zw;
  float cell = uGrid.z/${size.toFixed(1)}, e = max(cell*0.5, uIsFar==1 ? 40.0 : 6.0), h = heightAt(p);
  vec2 G = vec2(heightAt(p+vec2(e,0.0))-heightAt(p-vec2(e,0.0)), heightAt(p+vec2(0.0,e))-heightAt(p-vec2(0.0,e)))/(2.0*e);
  vec3 n = normalize(vec3(-G.x,1.0,-G.y));
  vec3 Esky = skyIrradiance(vec3(0.0,1.0,0.0))*0.85;
  vec3 R = vec3(0.0), Gr = vec3(0.0), B = vec3(0.0);
  float open = 0.0, turn = atan(uSunDir.z,uSunDir.x);
  const int AZ = 16;
  const float DA = 6.2831853/float(AZ);
  for (int a=0;a<AZ;a++){
    float an = turn+(float(a)+0.5)*DA;
    vec2 d = vec2(cos(an),sin(an));
    float t = -1.0, far = 0.0, r = uIsFar==1 ? 60.0 : 8.0;
    for (int s=0;s<14;s++){
      float k = (heightAt(p+d*r)-h)/r;
      if (k > t){ t = k; far = r; }
      r *= 1.72;
    }
    // From the slope itself up to the horizon there is land, above it sky. y is the sine of the elevation, so dw = dy da.
    float ys = dot(G,d), yh = max(t,ys);
    ys /= sqrt(1.0+ys*ys); yh /= sqrt(1.0+yh*yh);
    for (int k=0;k<2;k++){
      float q = (float(k)+0.5)*0.5, y = mix(ys,yh,q), w = (yh-ys)*0.5*DA;
      if (w <= 1e-4) break;
      vec3 v = vec3(d.x*sqrt(1.0-y*y),y,d.y*sqrt(1.0-y*y));
      vec3 L = groundL(p+d*far*(k==0 ? 0.45 : 1.0), Esky)*w;
      R += v*L.r; Gr += v*L.g; B += v*L.b;
    }
    for (int k=0;k<4;k++){
      // Denser near the horizon, where the sky is brightest.
      float q = (float(k)+0.5)*0.25, y = yh+(1.0-yh)*q*q, w = (1.0-yh)*2.0*q*0.25*DA;
      vec3 v = vec3(d.x*sqrt(1.0-y*y),y,d.y*sqrt(1.0-y*y));
      vec3 L = skyL(vec3(v.x,max(v.y,0.004),v.z))*w;
      R += v*L.r; Gr += v*L.g; B += v*L.b;
      open += w*max(0.0,dot(n,v));
    }
  }
  outColor = vec4(R,open/PI);
  outColor1 = vec4(Gr,1.0);
  outColor2 = vec4(B,1.0);
}`;

export class SkyLight {
  readonly bytes: number;
  /** There only while a refresh runs. */
  private work: WebGLRenderTarget | null = null;
  private readonly out: WebGLArrayRenderTarget;
  private readonly pass: Pass;
  private readonly copy: Pass;
  private readonly grids: Vector4[];
  private band = -1;

  constructor(
    private readonly renderer: WebGLRenderer,
    data: TerrainData,
    shared: Shared,
    treeLine: number,
    /** Texels across; the core and the far land use the same number. */
    private readonly size: number,
  ) {
    this.bytes = size * size * 8 * 6;
    const o = { type: HalfFloatType, format: RGBAFormat, depthBuffer: false } as const;
    this.out = new WebGLArrayRenderTarget(size, size, 6, { ...o, minFilter: LinearFilter, magFilter: LinearFilter });
    const grid = (g: GridMeta) => new Vector4(g.x0, g.z0, (g.cols - 1) * g.cell, (g.rows - 1) * g.cell);
    this.grids = [grid(data.core), grid(data.far)];
    this.pass = new Pass(FRAG(size), { ...data.uniforms, ...shared, uGrid: { value: this.grids[0] }, uIsFar: { value: 0 }, uWood: { value: treeLine } }, { outputs: 3 });
    this.copy = new Pass('uniform sampler2D tSrc; void main(){ outColor = texelFetch(tSrc,ivec2(gl_FragCoord.xy),0); }', { tSrc: { value: null } });
    renderer.initRenderTarget(this.out);
    shared.tAmb.value = this.out.texture;
    for (const [k, u] of [shared.uAmbG, shared.uAmbF].entries()) u.value.set(this.grids[k].x, this.grids[k].y, 1 / this.grids[k].z, 1 / this.grids[k].w);
  }

  get passes(): Pass[] {
    return [this.pass, this.copy];
  }

  /** Starts a refresh that `tick` finishes in slices. */
  begin(): void {
    this.band = 0;
  }

  /** Computes `bands` of the slices; the result is taken over when a grid is complete. */
  tick(bands: number): void {
    if (this.band < 0) return;
    const SIZE = this.size;
    if (!this.work) {
      this.work = new WebGLRenderTarget(SIZE, SIZE, { type: HalfFloatType, format: RGBAFormat, depthBuffer: false, count: 3, minFilter: NearestFilter, magFilter: NearestFilter });
      this.work.scissorTest = true;
    }
    for (; bands > 0 && this.band >= 0; bands--) {
      const far = this.band >= BANDS;
      const k = this.band % BANDS;
      const y0 = Math.floor((k * SIZE) / BANDS);
      this.pass.uniforms.uGrid.value = this.grids[far ? 1 : 0];
      this.pass.uniforms.uIsFar.value = far ? 1 : 0;
      this.work.scissor.set(0, y0, SIZE, Math.floor(((k + 1) * SIZE) / BANDS) - y0);
      this.pass.render(this.renderer, this.work);
      this.band++;
      if (k < BANDS - 1) continue;
      for (let c = 0; c < 3; c++) {
        this.copy.uniforms.tSrc.value = this.work.textures[c];
        this.copy.render(this.renderer, this.out, (far ? 3 : 0) + c);
      }
      if (!far) continue;
      this.band = -1;
      this.work.dispose();
      this.work = null;
      this.copy.uniforms.tSrc.value = null;
      return;
    }
  }

  /** Finishes everything at once: used while loading. */
  complete(): void {
    this.begin();
    const gl = this.renderer.getContext();
    while (this.band >= 0) {
      this.tick(4);
      gl.flush();
    }
  }

  dispose(): void {
    this.work?.dispose();
    this.out.dispose();
    this.pass.dispose();
    this.copy.dispose();
  }
}

/** Irradiance of the snow by sky and surroundings: `skyField` once per vertex, then `fieldIrradiance` per normal. */
export const SKYLIGHT_VERT = /* glsl */ `
uniform sampler2DArray tAmb;
/** Grid origin and 1 / extent of the core and the far land. */
uniform vec4 uAmbG, uAmbF;
out vec4 vAmbR;
out vec3 vAmbG, vAmbB;
void skyField(vec2 xz){
  vec2 uv = (xz-uAmbG.xy)*uAmbG.zw, e = min(uv,1.0-uv);
  float k = smoothstep(0.004,0.03,min(e.x,e.y));
  vec4 r = vec4(0.0), g = vec4(0.0), b = vec4(0.0);
  if (k > 0.0){ r = k*textureLod(tAmb,vec3(uv,0.0),0.0); g = k*textureLod(tAmb,vec3(uv,1.0),0.0); b = k*textureLod(tAmb,vec3(uv,2.0),0.0); }
  if (k < 1.0){
    uv = (xz-uAmbF.xy)*uAmbF.zw;
    r += (1.0-k)*textureLod(tAmb,vec3(uv,3.0),0.0); g += (1.0-k)*textureLod(tAmb,vec3(uv,4.0),0.0); b += (1.0-k)*textureLod(tAmb,vec3(uv,5.0),0.0);
  }
  vAmbR = r; vAmbG = g.xyz; vAmbB = b.xyz;
}
`;
export const SKYLIGHT_FRAG = /* glsl */ `
/** One vector per colour; w: open share of the sky. */
in vec4 vAmbR;
in vec3 vAmbG, vAmbB;
vec3 fieldIrradiance(vec3 n){
  vec3 e = vec3(dot(vAmbR.xyz,n),dot(vAmbG,n),dot(vAmbB,n));
  vec3 m = sqrt(vec3(dot(vAmbR.xyz,vAmbR.xyz),dot(vAmbG,vAmbG),dot(vAmbB,vAmbB)))+1e-6;
  // A wide source never leaves a face that is turned away quite dark: beyond 53 degrees the cosine runs out into a tenth.
  vec3 q = max(0.6*m-e,0.0);
  return max(e,-0.4*m)+0.5*min(q,m)*min(q,m)/m;
}
`;
