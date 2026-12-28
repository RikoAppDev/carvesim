import { Adaptation } from './adaptation';
import {
  DepthTexture,
  FloatType,
  HalfFloatType,
  LinearFilter,
  NearestFilter,
  NearestMipmapNearestFilter,
  RGBAFormat,
  RGFormat,
  UnsignedByteType,
  Vector2,
  Vector3,
  Vector4,
  WebGLRenderTarget,
  type IUniform,
  type TextureDataType,
  type WebGLRenderer,
} from 'three';
import { Pass } from './pass';
import { leanDefines } from './shared';

/** Unpacks the colours of a lean target, see PACK_GLSL. */
const READ_GLSL = /* glsl */ `
#ifdef LEAN
uniform float uPack;
vec3 rd(vec3 c){ vec3 y = c*c; return y/(max(vec3(1.0)-y,vec3(1.0/2048.0))*uPack); }
vec3 wr(vec3 c){ vec3 x = max(c,vec3(0.0))*uPack; return sqrt(x/(1.0+x)); }
#else
#define rd(c) (c)
#define wr(c) (c)
#endif
`;

/**
 * HDR target with MSAA, half-resolution particle layer, eye adaptation, bloom and the final tone curve.
 * MSAA with alpha-to-coverage keeps branches and cables clean without the ghosting of temporal methods.
 */
export class Post {
  scene!: WebGLRenderTarget;
  /** Premultiplied particle light and coverage. */
  particles!: WebGLRenderTarget;
  bytes = 0;
  readonly settings = {
    /** Scene value that a sunlit horizontal snow surface has; set by the environment. */
    uKey: { value: 1 },
    uWB: { value: new Vector3(1, 1, 1) },
    uBloom: { value: 0.05 },
    uAdaptRate: { value: 0.05 },
    /** Brightness of the picture relative to noon, 0..1. */
    uLevel: { value: 1 },
  };
  private readonly down: WebGLRenderTarget[] = [];
  private readonly up: WebGLRenderTarget[] = [];
  private readonly lum: WebGLRenderTarget;
  private readonly adapt: [WebGLRenderTarget, WebGLRenderTarget];
  private readonly downPass: Pass;
  private readonly upPass: Pass;
  private readonly lumPass: Pass;
  private readonly adaptPass: Pass;
  private readonly finalPass: Pass;
  private flip = 0;
  private readonly adaptation = new Adaptation();

  constructor(
    private readonly renderer: WebGLRenderer,
    private readonly bloom: boolean,
    /** Ten bits per colour, the bloom starts from a quarter of the size. */
    private readonly lean: boolean,
    pack: IUniform<number>,
  ) {
    const defines = leanDefines();
    const small = (w: number, h: number, mips: boolean) =>
      new WebGLRenderTarget(w, h, {
        type: HalfFloatType,
        format: RGFormat,
        depthBuffer: false,
        generateMipmaps: mips,
        minFilter: mips ? NearestMipmapNearestFilter : NearestFilter,
        magFilter: NearestFilter,
      });
    this.lum = small(64, 64, true);
    this.adapt = [small(1, 1, false), small(1, 1, false)];

    const src: IUniform = { value: null };
    const texel = { value: new Vector2() };
    this.downPass = new Pass(
      `${READ_GLSL}uniform sampler2D tSrc; uniform vec2 uTexel; uniform float uFirst, uKey;
      vec3 s(vec2 o){
        vec3 c = rd(textureLod(tSrc,vUv+o*uTexel,0.0).rgb);
        if (uFirst < 0.5) return c;
        // One broken pixel would spread over the whole pyramid.
        if (!(c.r+c.g+c.b >= 0.0)) return vec3(0.0);
        c = min(c,vec3(uKey*300.0));
        return c/(1.0+max(c.r,max(c.g,c.b))/uKey);
      }
      void main(){
#ifdef LEAN
        vec3 a = (s(vec2(-1,-1))+s(vec2(1,-1))+s(vec2(-1,1))+s(vec2(1,1)))*0.25;
#else
        vec3 a = s(vec2(0.0))*0.125;
        a += (s(vec2(-1,-1))+s(vec2(1,-1))+s(vec2(-1,1))+s(vec2(1,1)))*0.125;
        a += (s(vec2(-2,-2))+s(vec2(2,-2))+s(vec2(-2,2))+s(vec2(2,2)))*0.03125;
        a += (s(vec2(-2,0))+s(vec2(2,0))+s(vec2(0,-2))+s(vec2(0,2)))*0.0625;
#endif
        if (uFirst>0.5) { float m = max(a.r,max(a.g,a.b)); a = a/max(0.02,1.0-m/uKey); }
        outColor = vec4(wr(min(a,vec3(uKey*200.0))),1.0);
      }`,
      { tSrc: src, uTexel: texel, uFirst: { value: 0 }, uKey: this.settings.uKey, uPack: pack },
      { defines },
    );
    // On a lean target four reads between the texels weigh the same nine neighbours.
    this.upPass = new Pass(
      `${READ_GLSL}uniform sampler2D tSrc, tBase; uniform vec2 uTexel; uniform float uMix;
      vec3 s(vec2 o){ return rd(textureLod(tSrc,vUv+o*uTexel,0.0).rgb); }
      void main(){
#ifdef LEAN
        vec3 a = (s(vec2(-0.5,-0.5))+s(vec2(0.5,-0.5))+s(vec2(-0.5,0.5))+s(vec2(0.5,0.5)))*4.0;
#else
        vec3 a = s(vec2(0.0))*4.0 + (s(vec2(-1,0))+s(vec2(1,0))+s(vec2(0,-1))+s(vec2(0,1)))*2.0
               + s(vec2(-1,-1))+s(vec2(1,-1))+s(vec2(-1,1))+s(vec2(1,1));
#endif
        outColor = vec4(wr(mix(rd(textureLod(tBase,vUv,0.0).rgb), a/16.0, uMix)),1.0);
      }`,
      { tSrc: { value: null }, tBase: { value: null }, uTexel: { value: new Vector2() }, uMix: { value: 0.6 }, uPack: pack },
      { defines },
    );
    this.lumPass = new Pass(
      `${READ_GLSL}uniform sampler2D tSrc; uniform float uKey;
      void main(){
        float a = 0.0;
        for (int j=0;j<2;j++) for (int i=0;i<2;i++){
          vec3 c = rd(textureLod(tSrc, vUv+(vec2(i,j)-0.5)/128.0, 0.0).rgb);
          float l = clamp(dot(c,vec3(0.2126,0.7152,0.0722))/uKey, 0.01, 1.2);
          a += l*l;
        }
        // Metering for the snow: squares let bright ground outweigh dark trees, and the weight sits on the lower
        // middle of the picture, where the skier looks, not on the sky.
        vec2 d = (vUv-vec2(0.5,0.34))*vec2(1.5,2.1);
        float w = 0.06+exp(-dot(d,d)*2.2);
        outColor = vec4(a*0.25*w, w, 0.0, 1.0);
      }`,
      { tSrc: { value: null }, uKey: this.settings.uKey, uPack: pack },
      { defines },
    );
    this.adaptPass = new Pass(
      `uniform sampler2D tLum, tPrev; uniform float uAdaptRate;
      void main(){
        vec2 l = textureLod(tLum, vec2(0.5), 6.0).rg;
        float now = 0.5*log2(l.x/max(l.y,1e-4));
        float old = texelFetch(tPrev,ivec2(0),0).r;
        if (!(abs(now) < 100.0)) now = 0.0;
        if (!(abs(old) < 100.0)) old = now;
        outColor = vec4(mix(old,now,uAdaptRate*(now > old ? 1.0 : 0.7)),0.0,0.0,1.0);
      }`,
      { tLum: { value: this.lum.texture }, tPrev: { value: null }, uAdaptRate: this.settings.uAdaptRate },
    );
    // Even snow and sky have nothing to draw out. A lean picture is sharpened on the packed scale, which is close to what
    // the eye sees; the limit keeps edges free of halos. The adaptation is read in the pixels, not once in the vertex
    // shader: that would have to wait for all pixels of the passes before, and a chip that draws in tiles works on the
    // corners of one pass during the pixels of another.
    this.finalPass = new Pass(
      `${READ_GLSL}uniform sampler2D tScene, tPart, tBloom, tAdapt;
      uniform float uKey, uBloom, uLevel, uSharp, uUp, uPuffs;
      uniform vec3 uWB;
      uniform vec4 uRes;
      /** Uchimura's filmic curve: straight middle, long shoulder, so white slopes keep their modelling. */
      vec3 curve(vec3 x){
        const float P=1.0, a=1.02, m=0.20, l=0.42, c=1.22;
        const float l0=(P-m)*l/a, S0=m+l0, S1=m+a*l0, C2=a*P/(P-S1);
        vec3 w0 = 1.0-smoothstep(0.0,m,x);
        vec3 w2 = step(m+l0,x);
        vec3 w1 = 1.0-w0-w2;
        vec3 T = m*pow(x/m,vec3(c));
        vec3 S = P-(P-S1)*exp(-C2*(x-S0)/P);
        vec3 L = m+a*(x-m);
        return T*w0+L*w1+S*w2;
      }
#ifndef LEAN
      vec3 fetch(vec2 uv){
        vec3 c = textureLod(tScene,uv,0.0).rgb;
        return c.r+c.g+c.b >= 0.0 ? min(c,vec3(uKey*300.0)) : vec3(0.0);
      }
      /** Compressed to 0..1, so that a bright neighbour does not swallow the soft step of an edge. */
      vec3 press(vec2 uv){ vec3 c = max(fetch(uv),0.0)/uKey; return c/(1.0+max(c.r,max(c.g,c.b))); }
      /** Catmull-Rom reconstruction with five bilinear taps, limited to the range of the four nearest texels. */
      bool even = false;
      vec3 enlarge(vec2 uv){
        vec2 p = uv*uRes.xy, c = floor(p-0.5)+0.5, f = p-c;
        vec2 w0 = f*(-0.5+f*(1.0-0.5*f)), w1 = 1.0+f*f*(-2.5+1.5*f), w2 = f*(0.5+f*(2.0-1.5*f)), w3 = f*f*(-0.5+0.5*f);
        vec2 w12 = w1+w2, t0 = (c-1.0)*uRes.zw, t3 = (c+2.0)*uRes.zw, t12 = (c+w2/w12)*uRes.zw;
        vec3 p0 = press(c*uRes.zw), p1 = press((c+vec2(1,0))*uRes.zw), p2 = press((c+vec2(0,1))*uRes.zw), p3 = press((c+1.0)*uRes.zw);
        vec3 lo = min(min(p0,p1),min(p2,p3)), hi = max(max(p0,p1),max(p2,p3));
        even = dot(hi-lo,vec3(1.0)) < 0.002;
        if (even){ vec3 m = mix(mix(p0,p1,f.x),mix(p2,p3,f.x),f.y); return m/max(1.0-max(m.r,max(m.g,m.b)),1e-3)*uKey; }
        float a = w12.x*w0.y, b = w0.x*w12.y, d = w3.x*w12.y, e = w12.x*w3.y, g = w12.x*w12.y;
        vec3 r = (press(t12)*g+press(vec2(t12.x,t0.y))*a+press(vec2(t0.x,t12.y))*b+press(vec2(t3.x,t12.y))*d+press(vec2(t12.x,t3.y))*e)/(a+b+d+e+g);
        // Edges across the pixel grid: blend along the edge instead of across it.
        float d0 = dot(abs(p0-p3),vec3(1.0)), d1 = dot(abs(p1-p2),vec3(1.0));
        float k = clamp((max(d0,d1)-min(d0,d1))/(max(d0,d1)+0.02)*1.2-0.2,0.0,1.0)*smoothstep(0.12,0.5,max(d0,d1));
        vec3 along = d0 < d1 ? mix(p0,p3,0.5*(f.x+f.y)) : mix(p1,p2,0.5*(1.0-f.x+f.y));
        float centre = 1.0-abs(d0 < d1 ? f.x-f.y : f.x+f.y-1.0);
        r = clamp(mix(r,along,k*centre*centre*0.6),lo,hi);
        return r/max(1.0-max(r.r,max(r.g,r.b)),1e-3)*uKey;
      }
#endif
      void main(){
#ifdef LEAN
        vec3 c = textureLod(tScene,vUv,0.0).rgb;
        vec3 mean = 0.5*(textureLod(tScene,vUv+0.75*uRes.zw,0.0).rgb+textureLod(tScene,vUv-0.75*uRes.zw,0.0).rgb);
        c = clamp(c+clamp((c-mean)*uSharp,vec3(-0.035),vec3(0.035)),0.0,1.0);
        if (uPuffs > 0.5){ vec4 p = textureLod(tPart,vUv,0.0); c = c*(1.0-p.a)+p.rgb; }
        c = rd(c);
#else
        vec3 c = uUp > 0.5 ? enlarge(vUv) : fetch(vUv);
        if (uSharp > 0.0 && !even){
          vec3 n = textureLod(tScene,vUv+vec2(0.0,uRes.w),0.0).rgb, s = textureLod(tScene,vUv-vec2(0.0,uRes.w),0.0).rgb;
          vec3 e = textureLod(tScene,vUv+vec2(uRes.z,0.0),0.0).rgb, w = textureLod(tScene,vUv-vec2(uRes.z,0.0),0.0).rgb;
          vec3 lo = min(c,min(min(n,s),min(e,w))), hi = max(c,max(max(n,s),max(e,w)));
          vec3 k = sqrt(clamp(min(lo,2.0*uKey-hi)/max(hi,1e-4),0.0,1.0))*uSharp;
          c = max(vec3(0.0),(c-k*(n+s+e+w)*0.25)/(1.0-k));
        }
        if (uPuffs > 0.5){ vec4 p = textureLod(tPart,vUv,0.0); c = c*(1.0-p.a)+p.rgb; }
#endif
        c = mix(c, rd(textureLod(tBloom,vUv,0.0).rgb), uBloom);
        // The metered value is relative to sunlit snow, so a night keeps its low key. Most of the difference is
        // corrected: snow in the shade of a mountain is exposed as snow, a little darker than in the sun.
        float dim = 0.80*exp2(-texelFetch(tAdapt,ivec2(0),0).r);
        float ev = 0.74/uKey*uLevel*clamp(pow(dim,0.88),0.85,1.0+5.0*uLevel);
        // In a shaded valley the eye also gets used to the blue light of the sky, though not completely.
        c *= mix(uWB, uWB*vec3(1.18,1.0,0.76), smoothstep(1.3,3.6,dim))*ev;
        c = curve(max(c,vec3(0.0)));
        // Slightly calmer saturation in the shadows.
        float y = dot(c,vec3(0.2126,0.7152,0.0722));
        c = mix(vec3(y),c,mix(0.86,1.0,smoothstep(0.0,0.5,y)));
        c = mix(c*12.92, 1.055*pow(max(c,vec3(1e-5)),vec3(1.0/2.4))-0.055, step(0.0031308,c));
        float n = fract(52.9829189*fract(dot(gl_FragCoord.xy,vec2(0.06711056,0.00583715))));
        outColor = vec4(c+(n-0.5)/255.0,1.0);
      }`,
      {
        tScene: { value: null },
        tPart: { value: null },
        tBloom: { value: null },
        tAdapt: { value: null },
        uSharp: { value: 0.12 },
        uUp: { value: 0 },
        uPuffs: { value: 0 },
        uPack: pack,
        uRes: { value: new Vector4() },
        ...this.settings,
      },
      { defines },
    );
  }

  get passes(): Pass[] {
    return [this.downPass, this.upPass, this.lumPass, this.adaptPass, this.finalPass];
  }

  /** A target for colours: half floats, or ten bits on the scale of PACK_GLSL. */
  private readonly colour = (w: number, h: number, more: ConstructorParameters<typeof WebGLRenderTarget>[2] = {}) =>
    new WebGLRenderTarget(w, h, {
      format: RGBAFormat,
      ...(this.lean ? { type: 'UNSIGNED_INT_2_10_10_10_REV' as unknown as TextureDataType, internalFormat: 'RGB10_A2' } : { type: HalfFloatType }),
      ...more,
    });

  resize(w: number, h: number, msaa: number, particleScale: number): void {
    this.scene?.dispose();
    this.scene?.depthTexture?.dispose();
    this.particles?.dispose();
    for (const t of this.down) t.dispose();
    for (const t of this.up) t.dispose();
    this.down.length = this.up.length = 0;
    const depth = new DepthTexture(w, h, FloatType);
    depth.minFilter = depth.magFilter = NearestFilter;
    this.scene = this.colour(w, h, {
      samples: msaa,
      depthTexture: depth,
      storeMultisampledColorBuffer: false,
      storeMultisampledDepthBuffer: false,
    });
    const pw = Math.max(1, Math.round(w * particleScale));
    const ph = Math.max(1, Math.round(h * particleScale));
    this.particles = new WebGLRenderTarget(pw, ph, { type: this.lean ? UnsignedByteType : HalfFloatType, format: RGBAFormat, depthBuffer: false });
    const b = this.lean ? 4 : 8;
    this.bytes = w * h * (b + 4) * (1 + msaa) + pw * ph * b;
    if (this.bloom) {
      const first = this.lean ? 1 : 0;
      const levels = 5 - first;
      for (let k = 0, x = w >> first, y = h >> first; k < levels; k++) {
        x = Math.max(1, x >> 1);
        y = Math.max(1, y >> 1);
        const mk = () => this.colour(x, y, { depthBuffer: false, magFilter: LinearFilter });
        this.down.push(mk());
        if (k < levels - 1) this.up.push(mk());
        this.bytes += x * y * 2 * b;
      }
    }
    this.adaptation.cut();
  }

  render(target: WebGLRenderTarget | null, dt: number, hasParticles: boolean, black: WebGLRenderTarget): void {
    const r = this.renderer;
    const f = this.finalPass.uniforms;
    f.tScene.value = this.scene.texture;
    f.tPart.value = hasParticles ? this.particles.texture : black.texture;
    f.uPuffs.value = hasParticles ? 1 : 0;
    const levels = this.down.length;
    if (this.bloom) {
      const d = this.downPass.uniforms;
      let src = this.scene;
      for (let k = 0; k < levels; k++) {
        d.tSrc.value = src.texture;
        (d.uTexel.value as Vector2).set(1 / src.width, 1 / src.height);
        d.uFirst.value = k === 0 ? 1 : 0;
        this.downPass.render(r, this.down[k]);
        src = this.down[k];
      }
      const u = this.upPass.uniforms;
      for (let k = levels - 2; k >= 0; k--) {
        u.tSrc.value = src.texture;
        (u.uTexel.value as Vector2).set(1 / src.width, 1 / src.height);
        u.tBase.value = this.down[k].texture;
        this.upPass.render(r, this.up[k]);
        src = this.up[k];
      }
      f.tBloom.value = src.texture;
      this.lumPass.uniforms.tSrc.value = this.down[this.lean ? 0 : 1].texture;
    } else {
      f.tBloom.value = this.scene.texture;
      f.uBloom.value = 0;
      this.lumPass.uniforms.tSrc.value = this.scene.texture;
    }
    this.lumPass.render(r, this.lum);
    const a = this.adaptPass.uniforms;
    a.tPrev.value = this.adapt[this.flip].texture;
    this.settings.uAdaptRate.value = this.adaptation.next(dt);
    this.flip = 1 - this.flip;
    this.adaptPass.render(r, this.adapt[this.flip]);
    f.tAdapt.value = this.adapt[this.flip].texture;
    (f.uRes.value as Vector4).set(this.scene.width, this.scene.height, 1 / this.scene.width, 1 / this.scene.height);
    const enlarged = r.domElement.height / this.scene.height;
    f.uUp.value = enlarged > 1.02 ? 1 : 0;
    f.uSharp.value = this.lean ? 0.45 : enlarged > 1.02 ? 0.24 : 0.12;
    this.finalPass.render(r, target);
  }

  /** Forgets the adaptation state, for camera cuts. */
  cut(): void {
    this.adaptation.cut();
  }

  dispose(): void {
    this.scene?.dispose();
    this.scene?.depthTexture?.dispose();
    this.particles?.dispose();
    for (const t of [...this.down, ...this.up, this.lum, ...this.adapt]) t.dispose();
    for (const p of [this.downPass, this.upPass, this.lumPass, this.adaptPass, this.finalPass]) p.dispose();
  }
}
