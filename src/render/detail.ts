import { HalfFloatType, LinearFilter, LinearMipmapLinearFilter, NearestFilter, RepeatWrapping, RGFormat, WebGLArrayRenderTarget, WebGLRenderTarget, type IUniform, type WebGLRenderer } from 'three';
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

/** Edge length of the tile of skied-out piste, metres. */
export const SKIED = 5;
/**
 * What skis leave on a groomed run: narrow carved grooves, broad skidded bands with brushed streaks and a crumbly
 * windrow on the lower side, small clumps. Runs go along +y, turns swing to both sides. x: height in metres,
 * y: how early in the day the place is cut up, 0 = last.
 */
const SKIED_HEIGHT = /* glsl */ `
float n1(float x, float s){ float i = floor(x), f = x-i; f = f*f*(3.0-2.0*f); return mix(hsh(vec2(i,s)),hsh(vec2(i+1.0,s)),f)*2.0-1.0; }
void main(){
  float h = 0.006*fbm(vUv,vec2(9.0),3,0.5,31.0), when = 0.0;
  float crumb = fbm(vUv,vec2(110.0),2,0.7,33.0), lump = pn(vUv*vec2(46.0),vec2(46.0),35.0);
  for (int k=0;k<96;k++){
    float fk = float(k);
    vec4 r = vec4(hsh(vec2(fk,1.7)),hsh(vec2(fk,5.3)),hsh(vec2(fk,9.1)),hsh(vec2(fk,13.9)));
    vec4 q = vec4(hsh(vec2(fk,21.1)),hsh(vec2(fk,25.7)),hsh(vec2(fk,29.3)),hsh(vec2(fk,33.7)));
    bool skid = q.x < 0.58;
    float a = (r.z+r.w+q.y-1.5)*(skid ? 1.25 : 0.85);
    vec2 d = vUv-r.xy; d = (d-floor(d+0.5))*${SKIED.toFixed(1)};
    float s = d.x*sin(a)+d.y*cos(a), x = d.x*cos(a)-d.y*sin(a);
    float side = q.z < 0.5 ? -1.0 : 1.0, R = side*mix(4.0,14.0,q.w), len = mix(1.3,2.2,r.w);
    x -= s*s/(2.0*R);
    float ends = smoothstep(len,len-0.9,abs(s));
    if (ends <= 0.0 || abs(x) > 0.7) continue;
    float wob = 0.35*n1(s*9.0,fk)+0.2*n1(s*31.0,fk+50.0);
    if (skid){
      float hw = mix(0.10,0.30,q.y)*(0.6+0.4*ends), e = 0.012;
      float in1 = smoothstep(hw+e,hw-e,abs(x)+wob*0.03)*ends;
      float bed = -0.007+0.0022*n1(x*60.0,fk+7.0)+0.0016*n1(x*140.0,fk+8.0)+0.0015*n1(s*8.0+x*3.0,fk+9.0);
      float w = (x*side+hw+0.045)/0.05;
      float row = exp(-w*w)*ends*clamp(0.75+0.7*lump+0.45*crumb,0.0,1.6);
      h = mix(h,bed,in1)+0.013*row*(1.0-in1);
      when = max(when,max(in1,min(1.0,row*1.2))*r.x);
    } else {
      // Both skis of a carver leave a groove, the outer one the deeper.
      for (int j=0;j<2;j++){
        float u = x-(j==0 ? 0.0 : side*mix(0.18,0.34,q.y)), hw = j==0 ? 0.022 : 0.016, e = 0.014;
        float in1 = smoothstep(hw+e,hw-e,abs(u)+wob*0.012)*ends;
        float w = (u*side+hw+0.016)/0.014, row = exp(-w*w)*ends*clamp(0.6+0.8*crumb,0.0,1.2);
        h = mix(h,-(j==0 ? 0.008 : 0.005),in1)+0.006*row*(1.0-in1);
        when = max(when,max(in1,row)*r.x);
      }
    }
  }
  float clump = smoothstep(0.28,0.55,crumb+0.5*lump-0.12);
  outColor = vec4(h+0.007*clump+0.0012*crumb, when, 0.0, 1.0);
}`;
/** Slopes (xy), openness of hollows (z) and time of wear (w). */
const SKIED_SLOPE = /* glsl */ `
uniform sampler2D tH;
vec2 at(ivec2 p){ return texelFetch(tH,p&511,0).rg; }
void main(){
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec2 c = at(p);
  vec2 g = vec2(at(p+ivec2(1,0)).r-at(p-ivec2(1,0)).r, at(p+ivec2(0,1)).r-at(p-ivec2(0,1)).r)*(256.0/${SKIED.toFixed(1)});
  float around = 0.0;
  for (int k=0;k<12;k++){ float a = float(k)*0.5236, r = k%2==0 ? 3.0 : 7.0; around += at(p+ivec2(round(vec2(cos(a),sin(a))*r))).r; }
  float open = 1.0-clamp((around/12.0-c.r)*22.0,-0.1,0.45);
  outColor = vec4(clamp(g/1.6,-1.0,1.0)*0.5+0.5, open*0.8, c.g);
}`;

/**
 * Tileable closed-form detail, rendered once into mip-mapped textures: sampling them anisotropically is the
 * footprint filter that keeps ripples and grains from shimmering.
 */
export class DetailTextures {
  readonly uniforms: Record<string, IUniform>;
  readonly noise: WebGLRenderTarget;
  /** Layer 0: ripples and sastrugi. Layer 1: grain and lumps. Layer 2: piste after a day of skiing. */
  private readonly layers: WebGLArrayRenderTarget;
  readonly bytes = 512 * 512 * 4 * 1.33 * 4;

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
    this.layers = new WebGLArrayRenderTarget(512, 512, 3, { ...o, anisotropy });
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
    const heights = new WebGLRenderTarget(512, 512, { depthBuffer: false, type: HalfFloatType, format: RGFormat, minFilter: NearestFilter, magFilter: NearestFilter });
    run(SKIED_HEIGHT, heights);
    const slopes = new Pass(SKIED_SLOPE, { tH: { value: heights.texture } });
    slopes.render(renderer, this.layers, 2);
    slopes.dispose();
    heights.dispose();
    this.uniforms = { tDet: { value: this.layers.texture } };
  }

  dispose(): void {
    this.noise.dispose();
    this.layers.dispose();
  }
}
