import { CORE_BLEND, EDGE_IN, EDGE_OUT, RELIEF_FADE } from '../world/terrain';
import { RELIEF_GLSL } from '../world/relief';

/**
 * GPU twin of Terrain.height(): B-spline of the core and far grids, their blend at the core border and the
 * snow relief. All functions return vec3(height, d/dx, d/dz).
 */
export const SURFACE_GLSL = /* glsl */ `
/** HeightGrid: lower 16 bits of the heights in steps; for every 8 x 8 nodes the lowest height in steps and the step in metres. */
uniform highp usampler2D tCore;
uniform sampler2D tBase, tFar, tMask;
/** x0, z0, cell, 1/cell */
uniform vec4 uCoreG, uFarG, uMaskG;
uniform ivec2 uCoreN, uFarN, uMaskN;
uniform float uDrift;
${RELIEF_GLSL}
/** x0, z0, cell, 1/cell of the smoothed core grid, which is stored in tFar below the far grid. */
uniform vec4 uLoG;
uniform ivec2 uLoN;
/** Height of one node of the core. */
float sfNode(ivec2 i){
  vec2 b = texelFetch(tBase,i>>3,0).rg;
  return (b.x+float((texelFetch(tCore,i,0).r-uint(int(b.x)))&65535u))*abs(b.y);
}
/** Weights of a cubic B-spline and of its slope. */
void sfWeights(float u, out vec4 w, out vec4 d){
  float u2 = u*u, u3 = u2*u;
  w = vec4(1.0-3.0*u+3.0*u2-u3, 4.0-6.0*u2+3.0*u3, 1.0+3.0*u+3.0*u2-3.0*u3, u3)/6.0;
  d = vec4(-(1.0-2.0*u+u2), 3.0*u2-4.0*u, 1.0+2.0*u-3.0*u2, u2)*0.5;
}
vec3 sfCore(vec2 p){
  vec2 f = clamp((p-uCoreG.xy)*uCoreG.w, vec2(1.0), vec2(uCoreN)-2.001);
  vec2 fi = floor(f);
  ivec2 i = ivec2(fi)-1;
  vec4 wx, wz, dx, dz;
  sfWeights(f.x-fi.x,wx,dx);
  sfWeights(f.y-fi.y,wz,dz);
  vec3 r = vec3(0.0);
  vec2 b = texelFetch(tBase,(i+1)>>3,0).rg;
  float zero = b.x*b.y, unit = b.y;
  uvec4 o = uvec4(-uint(int(b.x)));
  // Beside a high wall the steps differ from block to block.
  bool mixed = b.y < 0.0;
  if (mixed){ zero = sfNode(i+1); unit = 1.0; }
  for (int k=0;k<4;k++){
    vec4 s;
    if (mixed) s = vec4(sfNode(i+ivec2(0,k)), sfNode(i+ivec2(1,k)), sfNode(i+ivec2(2,k)), sfNode(i+ivec2(3,k)))-zero;
    else s = vec4((uvec4(texelFetch(tCore,i+ivec2(0,k),0).r, texelFetch(tCore,i+ivec2(1,k),0).r,
                         texelFetch(tCore,i+ivec2(2,k),0).r, texelFetch(tCore,i+ivec2(3,k),0).r)+o)&65535u);
    float a = dot(s,wx);
    r += vec3(wz[k]*a, wz[k]*dot(s,dx), dz[k]*a);
  }
  return vec3(r.x*unit+zero, r.yz*(unit*uCoreG.w));
}
vec3 sfSpline(sampler2D t, vec4 g, ivec2 n, ivec2 origin, vec2 p){
  vec2 f = clamp((p-g.xy)*g.w, vec2(1.0), vec2(n)-2.001);
  vec2 fi = floor(f);
  ivec2 i = ivec2(fi)-1+origin;
  vec4 wx, wz, dx, dz;
  sfWeights(f.x-fi.x,wx,dx);
  sfWeights(f.y-fi.y,wz,dz);
  vec3 r = vec3(0.0);
  float base = texelFetch(t, i+1, 0).r;
  for (int k=0;k<4;k++){
    vec4 s = vec4(texelFetch(t,i+ivec2(0,k),0).r, texelFetch(t,i+ivec2(1,k),0).r,
                  texelFetch(t,i+ivec2(2,k),0).r, texelFetch(t,i+ivec2(3,k),0).r) - base;
    float a = dot(s,wx);
    r += vec3(wz[k]*a, wz[k]*dot(s,dx), dz[k]*a);
  }
  return vec3(r.x+base, r.yz*g.w);
}
vec3 sfSpline(sampler2D t, vec4 g, ivec2 n, vec2 p){ return sfSpline(t,g,n,ivec2(0),p); }
/** Distance to the core border (x) and its gradient (yz). */
vec3 sfBorder(vec2 p){
  vec2 a = p-uCoreG.xy;
  vec2 b = uCoreG.xy+vec2(uCoreN-1)*uCoreG.z-p;
  vec3 r = vec3(a.x,1.0,0.0);
  if (b.x<r.x) r = vec3(b.x,-1.0,0.0);
  if (a.y<r.x) r = vec3(a.y,0.0,1.0);
  if (b.y<r.x) r = vec3(b.y,0.0,-1.0);
  return r;
}
vec3 sfMacro(vec2 p, vec3 bd){
  float inset = 3.0*uCoreG.z;
  if (bd.x >= ${CORE_BLEND.toFixed(1)}+inset) return sfCore(p);
  vec3 f = sfSpline(tFar,uFarG,uFarN,p);
  if (bd.x <= inset) return f;
  float t = (bd.x-inset)/${CORE_BLEND.toFixed(1)};
  float w = t*t*(3.0-2.0*t);
  float dw = 6.0*t*(1.0-t)/${CORE_BLEND.toFixed(1)};
  vec3 c = sfCore(p)-f;
  return f + c*w + vec3(0.0, c.x*dw*bd.yz);
}
/** Bilinear mask bytes: value and derivatives of piste distance (r) and mogul mask (a). */
void sfMask(vec2 p, out vec3 dist, out vec3 bump){
  vec2 f = clamp((p-uMaskG.xy)*uMaskG.w, vec2(0.0), vec2(uMaskN)-1.001);
  vec2 fi = floor(f);
  ivec2 i = ivec2(fi);
  vec2 t = f-fi;
  vec2 a = texelFetch(tMask,i,0).ra*255.0;
  vec2 b = texelFetch(tMask,i+ivec2(1,0),0).ra*255.0;
  vec2 c = texelFetch(tMask,i+ivec2(0,1),0).ra*255.0;
  vec2 d = texelFetch(tMask,i+ivec2(1,1),0).ra*255.0;
  vec2 top = a+(b-a)*t.x, bot = c+(d-c)*t.x;
  vec2 v = top+(bot-top)*t.y;
  vec2 dx = ((b-a)*(1.0-t.y)+(d-c)*t.y)*uMaskG.w;
  vec2 dz = (bot-top)*uMaskG.w;
  dist = vec3((v.x-128.0)*0.25, dx.x*0.25, dz.x*0.25);
  bump = vec3(v.y, dx.y, dz.y)/255.0;
}
vec3 surfaceAt(vec2 p){
  vec3 bd = sfBorder(p);
  vec3 m = sfMacro(p,bd);
  if (bd.x <= 0.0) return m;
  float ft = clamp(bd.x/${RELIEF_FADE.toFixed(1)},0.0,1.0);
  float fade = ft*ft*(3.0-2.0*ft);
  vec2 df = (6.0*ft*(1.0-ft)/${RELIEF_FADE.toFixed(1)})*bd.yz;
  vec3 dist, bump;
  sfMask(p,dist,bump);
  float t = clamp((dist.x+${EDGE_OUT.toFixed(4)})/${(EDGE_OUT + EDGE_IN).toFixed(4)},0.0,1.0);
  float wild = 1.0-t*t*(3.0-2.0*t);
  if (wild > 0.0){
    vec2 dw = (-6.0*t*(1.0-t)/${(EDGE_OUT + EDGE_IN).toFixed(4)})*dist.yz;
    vec3 n = rl_drift(p);
    m += uDrift*vec3(n.x*wild*fade, n.yz*wild*fade + n.x*(dw*fade+wild*df));
  }
  if (bump.x > 0.0){
    vec3 n = rl_mogul(p);
    m += vec3(n.x*bump.x*fade, n.yz*bump.x*fade + n.x*(bump.yz*fade+bump.x*df));
  }
  return m;
}
/**
 * Surface for a mesh of the given cell size. Cells of several metres cannot follow the gullies and cliffs of the
 * 2 m grid; sampling them pointwise raises spikes, so wide cells read the smoothed grid.
 */
vec3 surfaceFor(vec2 p, float cell){
  float k = smoothstep(4.0,11.0,cell);
  vec3 bd = sfBorder(p);
  if (k <= 0.0 || bd.x <= 6.0) return surfaceAt(p);
  vec3 lo = sfSpline(tFar,uLoG,uLoN,ivec2(0,uFarN.y),p);
  if (bd.x < ${(CORE_BLEND + 6).toFixed(1)}){
    float t = clamp((bd.x-6.0)/${CORE_BLEND.toFixed(1)},0.0,1.0);
    lo = mix(sfSpline(tFar,uFarG,uFarN,p), lo, t*t*(3.0-2.0*t));
  }
  return k >= 1.0 ? lo : mix(surfaceAt(p), lo, k);
}
`;
