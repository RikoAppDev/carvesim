import { LinearFilter, LinearMipmapLinearFilter, RepeatWrapping, WebGLArrayRenderTarget, WebGLRenderTarget, type IUniform, type WebGLRenderer } from 'three';
import { Pass } from './pass';

const PERIODIC = /* glsl */ `
float hsh(vec2 p){ vec3 q = fract(vec3(p.xyx)*0.1031); q += dot(q,q.yzx+33.33); return fract((q.x+q.y)*q.z); }
vec2 grd(vec2 i, vec2 per, float seed){ i = mod(i,per); float a = 6.2831853*hsh(i+seed*17.31); return vec2(cos(a),sin(a)); }
/** Tileable gradient noise, about -1..1. */
float pn(vec2 x, vec2 per, float seed){
  vec2 i = floor(x), f = x-i;
  vec2 u = f*f*f*(f*(f*6.0-15.0)+10.0);
  float a = dot(grd(i,per,seed),f), b = dot(grd(i+vec2(1,0),per,seed),f-vec2(1,0));
  float c = dot(grd(i+vec2(0,1),per,seed),f-vec2(0,1)), d = dot(grd(i+vec2(1,1),per,seed),f-vec2(1,1));
  return 1.5*mix(mix(a,b,u.x),mix(c,d,u.x),u.y);
}
float fbm(vec2 uv, vec2 per, int oct, float gain, float seed){
  float s = 0.0, a = 1.0, n = 0.0;
  for (int k=0;k<oct;k++){ s += a*pn(uv*per,per,seed+float(k)); n += a; a *= gain; per *= 2.0; }
  return s/n;
}
`;

/**
 * Tileable closed-form detail, rendered once into mip-mapped textures: sampling them anisotropically is the
 * footprint filter that keeps ripples and grains from shimmering.
 */
export class DetailTextures {
  readonly uniforms: Record<string, IUniform>;
  readonly noise: WebGLRenderTarget;
  /** Layer 0: ripples and sastrugi. Layer 1: grain and lumps. */
  private readonly layers: WebGLArrayRenderTarget;
  readonly bytes = 512 * 512 * 4 * 1.33 * 3;

  constructor(renderer: WebGLRenderer, anisotropy: number) {
    const o = {
      depthBuffer: false,
      generateMipmaps: true,
      minFilter: LinearMipmapLinearFilter,
      magFilter: LinearFilter,
      wrapS: RepeatWrapping,
      wrapT: RepeatWrapping,
    } as const;
    this.noise = new WebGLRenderTarget(512, 512, o);
    this.layers = new WebGLArrayRenderTarget(512, 512, 2, { ...o, anisotropy });
    const run = (frag: string, target: WebGLRenderTarget, layer = 0) => {
      const p = new Pass(PERIODIC + frag, {});
      p.render(renderer, target, layer);
      p.dispose();
    };
    run(
      `void main(){
        float a = fbm(vUv,vec2(4.0),6,0.55,1.0);
        float b = fbm(vUv,vec2(13.0),5,0.55,9.0);
        float r = 1.0-abs(fbm(vUv,vec2(5.0),5,0.5,21.0))*2.2;
        outColor = vec4(0.5+0.75*a, 0.5+0.75*b, clamp(r,0.0,1.0), hsh(gl_FragCoord.xy));
      }`,
      this.noise,
    );
    run(
      `// Wind ripples on 4 m: about 17 cm long, steep lee side. Sastrugi on 32 m: tongues along the wind (x).
      float ripple(vec2 uv){
        float ph = 6.2831853*(24.0*uv.x + 1.5*pn(uv*vec2(3.0,5.0),vec2(3.0,5.0),3.0) + 0.45*pn(uv*vec2(9.0,12.0),vec2(9.0,12.0),4.0));
        float w = 0.5+0.5*sin(ph+0.55*sin(ph));
        float m = smoothstep(-0.35,0.45,fbm(uv,vec2(4.0,6.0),3,0.5,5.0));
        return 0.011*w*m;
      }
      float sastrugi(vec2 uv){
        vec2 q = uv;
        float w = pn(q*vec2(5.0,7.0),vec2(5.0,7.0),2.0)*0.03;
        float a = pn(vec2(q.x*7.0,(q.y+w)*26.0),vec2(7.0,26.0),7.0);
        float b = pn(vec2(q.x*16.0,(q.y+w)*58.0),vec2(16.0,58.0),8.0);
        float r = 1.0-abs(a);
        return 0.085*(r*r*r*0.8 + 0.2*a) + 0.022*(1.0-abs(b))*(0.4+0.6*r);
      }
      void main(){
        float e = 1.0/512.0;
        vec2 g1 = vec2(ripple(vUv+vec2(e,0))-ripple(vUv-vec2(e,0)), ripple(vUv+vec2(0,e))-ripple(vUv-vec2(0,e)))/(2.0*e*4.0);
        vec2 g2 = vec2(sastrugi(vUv+vec2(e,0))-sastrugi(vUv-vec2(e,0)), sastrugi(vUv+vec2(0,e))-sastrugi(vUv-vec2(0,e)))/(2.0*e*32.0);
        outColor = vec4(g1/0.5,g2/0.5)*0.5+0.5;
      }`,
      this.layers,
      0,
    );
    run(
      `// Grain on 0.5 m: crystals and clumps of 3 to 20 mm. Lumps on 4 m: settled, uneven powder.
      float grain(vec2 uv){ return 0.0028*fbm(uv,vec2(28.0),3,0.75,11.0)+0.0022*fbm(uv,vec2(90.0),2,0.8,12.0); }
      float lumps(vec2 uv){ float a = fbm(uv,vec2(7.0),4,0.48,13.0); float b = fbm(uv,vec2(19.0),3,0.5,14.0); return 0.05*a+0.012*b*b; }
      void main(){
        float e = 1.0/512.0;
        vec2 g1 = vec2(grain(vUv+vec2(e,0))-grain(vUv-vec2(e,0)), grain(vUv+vec2(0,e))-grain(vUv-vec2(0,e)))/(2.0*e*0.5);
        vec2 g2 = vec2(lumps(vUv+vec2(e,0))-lumps(vUv-vec2(e,0)), lumps(vUv+vec2(0,e))-lumps(vUv-vec2(0,e)))/(2.0*e*4.0);
        outColor = vec4(g1/2.0,g2/0.6)*0.5+0.5;
      }`,
      this.layers,
      1,
    );
    this.uniforms = { tDet: { value: this.layers.texture } };
  }

  dispose(): void {
    this.noise.dispose();
    this.layers.dispose();
  }
}
