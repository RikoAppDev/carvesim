import { DataArrayTexture, GLSL3, LinearFilter, LinearMipmapLinearFilter, RawShaderMaterial, RepeatWrapping, RGBAFormat, UnsignedByteType, Vector2, Vector4, type IUniform } from 'three';
import { fetchImage } from '../core/files';
import { onlyOnCard, PICTURES } from '../core/pictures';
import { CLIPMAP_GLSL } from './clipmap';
import { CONTACT_GLSL } from './contact-shade';
import { SKIED } from './detail';
import { PRECISION } from './pass';
import { CLOUD_VERT, COMMON_GLSL, leanDefines, SHADOW_GLSL } from './shared';
import { SKYLIGHT_FRAG, SKYLIGHT_VERT } from './skylight';
import { SURFACE_GLSL } from './surface-glsl';
import { PASS_WIDTH } from './terrain-data';
import { TRACKS_GLSL } from './tracks';

/** Pitch of the groomer comb, metres. */
const RIDGE = 0.065;

export const TERRAIN_VERT = /* glsl */ `${PRECISION}
${CLIPMAP_GLSL}
${SURFACE_GLSL}
${TRACKS_GLSL}
${SKYLIGHT_VERT}
uniform mat4 projectionMatrix, viewMatrix;
uniform vec3 uCam;
#ifdef LEAN
${CLOUD_VERT}
#endif
out vec3 vRel;
out vec2 vP;
out vec2 vG;
void main(){
  vec2 w, r;
  float c;
  clipVertex(w,r,c);
  vec2 inside = clamp(w, uFarG.xy, uFarG.xy+vec2(uFarN-1)*uFarG.z);
  r += inside-w;
  w = inside;
  vec3 s = surfaceFor(w,c);
  vP = w;
  vG = s.yz;
  skyField(w);
  vRel = vec3(r.x, s.x-uCam.y+trackHeight(w,r,c), r.y);
#ifdef LEAN
  vCloud = cloudShadow(w,s.x);
#endif
  gl_Position = projectionMatrix*vec4(mat3(viewMatrix)*vRel,1.0);
}`;

/** Prepared snow at the lift stations: a mesh of its own over the terrain. */
const BANK_VERT = /* glsl */ `${PRECISION}
${SKYLIGHT_VERT}
uniform mat4 projectionMatrix, viewMatrix;
uniform vec3 uCam;
in vec3 position, normal;
in float cover;
#ifdef LEAN
${CLOUD_VERT}
#endif
out vec3 vRel;
out vec2 vP;
out vec2 vG;
out float vCover;
void main(){
  vRel = position-uCam;
  vP = position.xz;
  skyField(position.xz);
  vG = -normal.xz/normal.y;
  vCover = cover;
#ifdef LEAN
  vCloud = cloudShadow(position.xz,position.y);
#endif
  gl_Position = projectionMatrix*vec4(mat3(viewMatrix)*vRel,1.0);
}`;

const FRAG = /* glsl */ `${PRECISION}
#ifdef BANK
in float vCover;
#endif
#ifdef LEAN
in float vCloud;
#define CLOUDS vCloud
#else
#define CLOUDS cloudShadow(vP,worldY)
#endif
in vec3 vRel;
in vec2 vP;
in vec2 vG;
uniform mat4 viewMatrix;
uniform sampler2D tMask, tGrad, tGradFar, tGroom, tAux;
uniform sampler2DArray tRock, tDet;
uniform vec4 uCoreG, uFarG, uMaskG;
uniform ivec2 uCoreN, uFarN, uMaskN;
/** x: wear of the grooming 0..1, y: hardness of the piste, z: fresh snow depth, w: wetness. */
uniform vec4 uSnow;
/** Unit vector of the prevailing wind, xz. */
uniform vec2 uWindDir;
/** Upper limit of the forest on the far terrain, world height. */
uniform float uTreeLine;
/** World heights of open water, 1e6 = unused. */
uniform vec4 uLakes;
out vec4 outColor;
${COMMON_GLSL}
${SHADOW_GLSL}
${SKYLIGHT_FRAG}
${CONTACT_GLSL}
${TRACKS_GLSL}

uint hashU(uvec2 p){ uint h = p.x*0x27d4eb2du ^ p.y*0x165667b1u; h = (h^(h>>15))*0x85ebca6bu; return h^(h>>13); }

/** Lateral coordinate of a node, metres; y: 0 no line, 1 line, 2 line that lies over another one close by. */
vec2 groomAt(ivec2 i){
  vec2 e = texelFetch(tGroom,i,0).rg;
  float v = floor(e.r*255.0+0.5)*256.0+floor(e.g*255.0+0.5), top = step(32768.0,v);
  v -= top*32768.0;
  return vec2((v-16384.0)*0.004, v < 0.5 ? 0.0 : 1.0+top);
}
/**
 * Straight continuation of the line of node i up to p (grid units f): coordinate, gradient, validity.
 * The gradient of a distance has length 1, which tells the neighbours of the same line from those of another.
 */
vec4 groomFrom(ivec2 i, vec2 f){
  vec2 c = groomAt(i), x0 = groomAt(i-ivec2(1,0)), x1 = groomAt(i+ivec2(1,0)), y0 = groomAt(i-ivec2(0,1)), y1 = groomAt(i+ivec2(0,1));
  vec2 gx = vec2(x0.y < 0.5 ? 9e9 : c.x-x0.x, x1.y < 0.5 ? 9e9 : x1.x-c.x)*uMaskG.w;
  vec2 gy = vec2(y0.y < 0.5 ? 9e9 : c.x-y0.x, y1.y < 0.5 ? 9e9 : y1.x-c.x)*uMaskG.w;
  vec2 g = vec2(0.0);
  float best = 1e9;
  for (int k=0;k<4;k++){
    vec2 t = vec2(gx[k&1],gy[k>>1]);
    float e = abs(length(t)-1.0);
    if (e < best){ best = e; g = t; }
  }
  if (best > 0.08) return vec4(0.0);
  g = normalize(g);
  return vec4(c.x+dot(g,(f-vec2(i))/uMaskG.w), g, 1.0);
}
/**
 * Where two runs meet: the ridges of the upper run end at the edge of its last pass, those of the lower one run up
 * to it. seam: direction across the edge and distance from it, negative on the upper run.
 */
vec4 groomSeam(vec2 f, out vec3 seam){
  seam = vec3(0.0,0.0,1e3);
  ivec2 i = ivec2(floor(f+0.5)), ia = ivec2(-1), ib = ivec2(-1);
  float da = 1e9, db = 1e9, ua = 0.0;
  for (int k=0;k<9;k++){
    ivec2 q = i+ivec2(k%3-1,k/3-1);
    vec2 e = groomAt(q), t = vec2(q)-f;
    float d = dot(t,t);
    if (e.y > 1.5){ if (d < da){ da = d; ia = q; ua = e.x; } }
    else if (e.y > 0.5 && d < db){ db = d; ib = q; }
  }
  vec4 a = vec4(0.0);
  if (ia.x >= 0){
    a = groomFrom(ia,f);
    if (a.w > 0.0){
      float s = abs(a.x)-(floor(abs(ua)/${PASS_WIDTH.toFixed(2)}+0.5)+0.5)*${PASS_WIDTH.toFixed(2)};
      seam = vec3(a.yz*sign(a.x),s);
      if (s < 0.0 || ib.x < 0) return a;
    }
  }
  vec4 b = ib.x >= 0 ? groomFrom(ib,f) : vec4(0.0);
  return b.w > 0.0 ? b : a;
}
/** Lateral groomer coordinate (x) with gradient (yz); w = 0 where no line exists. */
vec4 groomLine(vec2 p, out vec3 seam){
  seam = vec3(0.0,0.0,1e3);
  vec2 f = (p-uMaskG.xy)*uMaskG.w;
  ivec2 i = ivec2(floor(f+0.5));
  vec2 t = f-vec2(i);
  vec3 wx = vec3(0.5*(0.5-t.x)*(0.5-t.x), 0.75-t.x*t.x, 0.5*(0.5+t.x)*(0.5+t.x));
  vec3 wy = vec3(0.5*(0.5-t.y)*(0.5-t.y), 0.75-t.y*t.y, 0.5*(0.5+t.y)*(0.5+t.y));
  vec3 dx = vec3(t.x-0.5, -2.0*t.x, t.x+0.5), dy = vec3(t.y-0.5, -2.0*t.y, t.y+0.5);
  vec3 r = vec3(0.0);
  float ok = 1.0, lo = 1e9, hi = -1e9;
  for (int b=0;b<3;b++){
    vec3 s;
    for (int a=0;a<3;a++){
      vec2 e = groomAt(i+ivec2(a-1,b-1));
      if (e.y < 0.5) ok = 0.0;
      s[a] = e.x;
      lo = min(lo,s[a]); hi = max(hi,s[a]);
    }
    r += vec3(wy[b]*dot(s,wx), wy[b]*dot(s,dx), dy[b]*dot(s,wx));
  }
  r.yz *= uMaskG.w;
  if (ok < 0.5 || hi-lo > 3.75*uMaskG.z || abs(length(r.yz)-1.0) > 0.05) return groomSeam(f,seam);
  return vec4(r, 1.0);
}

/**
 * Piste after a day of skiing: one tile, laid in a honeycomb of patches that are turned to the fall line at their
 * place and shifted at random, so that neither a grid nor a repeat shows. xy: slope, z: openness, w: time of wear.
 */
vec4 skiedOut(vec2 p, vec2 dx, vec2 dy){
  const float CELL = 3.4;
  vec2 q = p/CELL;
  vec2 k = vec2(q.x-0.57735027*q.y, 1.15470054*q.y), b = floor(k), f = k-b;
  vec3 w = f.x+f.y < 1.0 ? vec3(1.0-f.x-f.y,f.x,f.y) : vec3(f.x+f.y-1.0,1.0-f.y,1.0-f.x);
  vec2 v0 = f.x+f.y < 1.0 ? b : b+1.0, v1 = f.x+f.y < 1.0 ? b+vec2(1.0,0.0) : b+vec2(1.0,0.0), v2 = f.x+f.y < 1.0 ? b+vec2(0.0,1.0) : b+vec2(0.0,1.0);
  vec3 s = w*w*w; s *= s;
  s = max(s/(s.x+s.y+s.z)-0.04,0.0);
  s /= s.x+s.y+s.z;
  vec4 o = vec4(0.0);
  for (int j=0;j<3;j++){
    if (s[j] <= 0.0) continue;
    vec2 v = j==0 ? v0 : j==1 ? v1 : v2;
    vec2 c = vec2(v.x+0.5*v.y, 0.8660254*v.y)*CELL;
    vec2 g = textureLod(tGrad,((c-uMaskG.xy)*uMaskG.w+0.5)/vec2(uMaskN),4.0-log2(uMaskG.z)).rg;
    float l = length(g);
    vec2 d = l > 0.02 ? -g/l : vec2(0.0,1.0);
    uint h = hashU(uvec2(ivec2(v)));
    vec2 rnd = vec2(h&1023u,(h>>10)&1023u)/1024.0;
    vec2 n = vec2(d.y,-d.x);
    vec2 e = p-c;
    vec4 t = textureGrad(tDet,vec3(vec2(dot(e,n),dot(e,d))/${SKIED.toFixed(1)}+rnd,2.0),vec2(dot(dx,n),dot(dx,d))/${SKIED.toFixed(1)},vec2(dot(dy,n),dot(dy,d))/${SKIED.toFixed(1)});
    vec2 gt = (t.rg*2.0-1.0)*1.35;
    o += s[j]*vec4(gt.x*n+gt.y*d,t.b/0.8,t.a);
  }
  return o;
}

/** Sparkle of single crystals: one random facet per cell, cells anchored in the world and sized by the pixel. */
float glintLayer(vec2 p, float cell, vec3 H, vec3 N, float seed){
  vec2 q = p/cell;
  vec2 c = floor(q);
  uint h = hashU(uvec2(ivec2(c))+uint(seed*977.0));
  vec4 r = vec4(h&255u, (h>>8)&255u, (h>>16)&255u, h>>24)/255.0;
  vec2 d = q-c-0.25-0.5*r.xy;
  float a = 6.2831853*r.z;
  float tilt = 1.1*sqrt(r.w);
  vec3 f = normalize(N + tilt*vec3(cos(a),0.15*sin(a*3.0),sin(a)));
  float m = saturate1(dot(f,H));
  return smoothstep(0.24,0.06,length(d))*smoothstep(0.9965,0.9998,m)*(0.35+0.65*r.x);
}

/**
 * Forest seen from afar: crowns and gaps fixed to the ground, averaged over the footprint of the pixel by the texture
 * filter, so that the pattern fades with the distance instead of growing with it. x: tone, y: gaps, 0..1.
 */
vec2 treeGrain(vec2 p){
  // A little sharper than the filter for the long axis of the footprint.
  vec4 a = texture(tNoise,p/1900.0,-0.7), b = texture(tNoise,p.yx/1130.0+0.37,-0.7);
  return clamp(0.5+0.9*vec2(a.a-0.5,b.a-0.5)+0.8*vec2(b.g-0.5,a.g-0.5),0.0,1.0);
}

/** Large-scale structure of a rock face: horizontal strata (x) and couloirs down the fall line (y), 0..1. */
vec2 crags(vec3 P, vec3 n){
  vec2 w = n.zx*n.zx;
  w /= w.x+w.y+1e-4;
  vec2 dx = dFdx(P.xy), dy = dFdy(P.xy), ex = dFdx(P.zy), ey = dFdy(P.zy);
  float bend = texture(tNoise,P.xz/1500.0).r*60.0;
  // Beds are folded and broken, gullies wind: both coordinates are bent by coarser noise.
  vec4 fold = texture(tNoise,vec2(P.x+P.z*0.7,P.y*1.3)/640.0);
  bend += (fold.r-0.5)*120.0;
  float wind = (fold.g-0.5)*170.0+(texture(tNoise,vec2(P.x-P.z,P.y)/2100.0).r-0.5)*400.0;
  vec2 s = vec2(0.0);
  if (w.x > 0.05){
    s.x += w.x*textureGrad(tNoise,vec2(P.x/760.0,(P.y+bend)/145.0),dx/vec2(760.0,145.0),dy/vec2(760.0,145.0)).r;
    s.y += w.x*textureGrad(tNoise,vec2((P.x+wind)/260.0,P.y/1100.0),dx/vec2(260.0,1100.0),dy/vec2(260.0,1100.0)).g;
  }
  if (w.y > 0.05){
    s.x += w.y*textureGrad(tNoise,vec2(P.z/760.0+0.5,(P.y+bend)/145.0),ex/vec2(760.0,145.0),ey/vec2(760.0,145.0)).r;
    s.y += w.y*textureGrad(tNoise,vec2((P.z+wind)/260.0+0.5,P.y/1100.0),ex/vec2(260.0,1100.0),ey/vec2(260.0,1100.0)).g;
  }
  return s;
}

void rockAt(vec3 P, vec3 n, float scale, int layer, out vec3 alb, out vec3 nrm, out float hgt){
  vec3 w = pow(abs(n), vec3(5.0));
  w /= w.x+w.y+w.z;
  // The two dominant projections are enough on steep rock.
  alb = vec3(0.0); nrm = vec3(0.0); hgt = 0.0;
  vec3 dPx = dFdx(vRel)/scale, dPy = dFdy(vRel)/scale;
  vec3 q = P/scale;
  if (w.x > 0.08){
    vec4 a = textureGrad(tRock,vec3(q.zy*vec2(1,-1),layer),dPx.zy*vec2(1,-1),dPy.zy*vec2(1,-1));
    vec4 b = textureGrad(tRock,vec3(q.zy*vec2(1,-1),layer+1),dPx.zy*vec2(1,-1),dPy.zy*vec2(1,-1));
    vec2 t = b.xy*2.0-1.0;
    alb += w.x*a.rgb; hgt += w.x*b.z; nrm += w.x*vec3(0.0,t.y,t.x);
  }
  if (w.z > 0.08){
    vec4 a = textureGrad(tRock,vec3(q.xy*vec2(1,-1),layer),dPx.xy*vec2(1,-1),dPy.xy*vec2(1,-1));
    vec4 b = textureGrad(tRock,vec3(q.xy*vec2(1,-1),layer+1),dPx.xy*vec2(1,-1),dPy.xy*vec2(1,-1));
    vec2 t = b.xy*2.0-1.0;
    alb += w.z*a.rgb; hgt += w.z*b.z; nrm += w.z*vec3(t.x,t.y,0.0);
  }
  if (w.y > 0.08){
    vec4 a = textureGrad(tRock,vec3(q.xz,layer),dPx.xz,dPy.xz);
    vec4 b = textureGrad(tRock,vec3(q.xz,layer+1),dPx.xz,dPy.xz);
    vec2 t = b.xy*2.0-1.0;
    alb += w.y*a.rgb; hgt += w.y*b.z; nrm += w.y*vec3(t.x,0.0,-t.y);
  }
  alb *= alb*(0.305306011*alb+0.682171111)+0.012522878;
}

void main(){
  float dist = length(vRel);
  vec3 V = -vRel/dist;
  vec2 dx = dFdx(vRel.xz), dy = dFdy(vRel.xz);
  float foot = sqrt(max(dot(dx,dx),dot(dy,dy)));
  float worldY = uCam.y+vRel.y;

  vec2 uvc = ((vP-uMaskG.xy)*uMaskG.w+0.5)/vec2(uMaskN);
  vec2 duv = uMaskG.w/vec2(uMaskN);
  vec2 ed = min(uvc,1.0-uvc);
  bool core = min(ed.x,ed.y) > 0.002;
  vec2 G;
  vec4 mask = vec4(0.0), aux = vec4(1.0,0.5,0.5,0.0);
  if (core){
    G = vG;
    if (dist > 40.0) G = mix(vG, textureGrad(tGrad,uvc,dx*duv,dy*duv).rg, smoothstep(40.0,65.0,dist));
    mask = textureGrad(tMask,uvc,dx*duv,dy*duv);
    aux = texture(tAux,(vP-uCoreG.xy)*uCoreG.w/vec2(uCoreN-1));
  } else {
    G = textureGrad(tGradFar,((vP-uFarG.xy)*uFarG.w+0.5)/vec2(uFarN),dx*uFarG.w/vec2(uFarN),dy*uFarG.w/vec2(uFarN)).rg;
  }
  float edge = core ? (mask.r*255.0-128.0)*0.25 : -32.0;
  float t = saturate1((edge+2.5)/4.0);
  float groomed = t*t*(3.0-2.0*t);
#ifdef BANK
  G = mix(core ? textureGrad(tGrad,uvc,dx*duv,dy*duv).rg : G, vG, vCover);
  groomed = max(groomed,vCover);
  aux = mix(aux, vec4(max(aux.r,0.5+0.5/sqrt(1.0+dot(vG,vG))),0.5,0.5,0.0), vCover);
#endif
  float bump = mask.a;
  float forest = aux.a;
  float wild = (1.0-groomed);
  vec3 Nm = normalize(vec3(-G.x,1.0,-G.y));
  float slope = length(G);

  vec4 nz = texture(tNoise, vP/310.0);
  vec4 nm = texture(tNoise, vP/37.0);

  // Undisturbed surface detail, as height gradients in the xz plane.
  vec2 D = vec2(0.0);
  float ao = 1.0, polish = 0.0, wear = 0.0, worn = 0.0, passTone = 0.0;
  vec4 trk = trackSurface(vP, vRel.xz, dx, dy);
  float keep = 1.0-saturate1(trk.w*1.15);

  if (groomed > 0.01){
    // The middle of a run is skied out first; along its border the corduroy lasts longest.
    float busy = smoothstep(0.3,0.8,uSnow.x);
    wear = groomed*saturate1(busy*(0.45+0.75*smoothstep(1.0,11.0,edge))+(nm.r*0.55+nz.g*0.45-0.5)*1.5*busy);
    if (wear > 0.01 && foot < 0.22){
      vec4 sk = skiedOut(vP,dx,dy);
      // Tracks cut the corduroy one by one until nothing of it is left.
      float cutUp = mix(smoothstep(1.0-wear-0.05,1.0-wear+0.05,max(sk.w,0.02)), wear, smoothstep(0.05,0.2,foot));
      wear = groomed*max(cutUp,smoothstep(0.8,1.0,wear));
      worn = wear*keep*smoothstep(0.22,0.12,foot);
      D += sk.xy*worn;
      ao *= mix(1.0,sk.z,worn);
    }
    vec3 seam;
    // Nothing of the comb is left where the snow is cut up.
    vec4 u = dist < 160.0 && wear < 0.98 ? groomLine(vP,seam) : vec4(0.0);
    if (u.w > 0.0){
      vec2 gu = u.yz;
      vec2 w = vec2(dot(gu,dx),dot(gu,dy));
      float fw = length(w);
      float lane = u.x/${PASS_WIDTH.toFixed(2)}+0.5;
      float id = floor(lane);
      float ds = (0.5-abs(fract(lane)-0.5))*${PASS_WIDTH.toFixed(2)};
      vec2 rnd = fract(vec2(sin(id*12.9898)*43758.5453, sin(id*78.233)*24634.6345));
      float amp = groomed*(1.0-wear)*(0.72+0.5*nm.g)*keep;
      // At a seam the comb of the later pass has filled the ends of the older ridges with crumbs.
      amp *= 1.0-0.85*exp(-pow((seam.z-0.05)/0.09,2.0));
      float ph = (u.x+rnd.x*0.05)*${(2 * Math.PI / RIDGE).toFixed(5)};
      float cw = fw/${RIDGE.toFixed(4)};
      float f1 = exp(-4.93*cw*cw), f2 = exp(-19.7*cw*cw);
      // Light spreads a centimetre or two inside snow and fills the furrows, so shading sees flatter ridges.
      float k = 0.0068*${(2 * Math.PI / RIDGE).toFixed(5)};
      D -= gu*(k*amp*(0.5*sin(ph)*f1+0.2*sin(2.0*ph)*f2));
      ao *= 1.0-0.42*amp*f1*(0.5-0.5*cos(ph));
      ao *= 1.0-0.10*amp*(1.0-f1);
      // Seam between passes: a thin crumbly windrow, and a slightly different tilt and sheen per pass.
      float sf = exp(-pow(fw/0.12,2.0));
      float sb = smoothstep(0.25,0.75,nm.g+0.25*(nm.r-0.5));
      float sr = ds/0.07;
      float sgn = fract(lane)<0.5 ? 1.0 : -1.0;
      D += gu*(sgn*-0.4*sr*exp(-sr*sr)*sf*amp*sb);
      D += gu*((rnd.y-0.5)*0.022)*groomed;
      if (abs(seam.z) < 0.5){
        // Overlap: the last pass of the upper run ends in a low, crumbly ridge.
        float sx = (seam.z-0.03-0.05*(texture(tNoise,vP/1.9).g-0.5))/0.075;
        D += seam.xy*(-0.42*sx*exp(-sx*sx)*sf*(0.55+0.9*texture(tNoise,vP/0.9).g)*groomed*(1.0-wear)*keep);
      }
      passTone = (rnd.y-0.5)*0.03*(1.0-wear)*groomed;
    }
    polish = groomed*(0.25+0.5*uSnow.y)*(0.35+0.65*wear);
  }

  vec2 wd = uWindDir, wn = vec2(-uWindDir.y,uWindDir.x);
  vec2 q = vec2(dot(vP,wd),dot(vP,wn));
  vec2 qx = vec2(dot(dx,wd),dot(dx,wn)), qy = vec2(dot(dy,wd),dot(dy,wn));
  float soft = keep*mix(1.0,0.16+0.10*wear,groomed);
  // Wind works on open and convex ground, forests keep their powder smooth.
  float exposed = wild*(1.0-forest)*saturate1(0.25+2.2*(aux.b-0.5)+1.1*(nz.r-0.42)+0.0002*(worldY-500.0));
  if (foot < 0.6 && worn < 0.9){
    vec4 d1 = textureGrad(tDet,vec3(q/4.0,1.0),qx/4.0,qy/4.0);
    vec2 g = (d1.ba*2.0-1.0)*0.42*(0.3+0.7*nm.g)*soft*(groomed>0.5?0.7:1.0);
    if (exposed > 0.01){
      vec4 d2 = textureGrad(tDet,vec3(q/4.0,0.0),qx/4.0,qy/4.0);
      g += (d2.rg*2.0-1.0)*0.26*exposed*keep*smoothstep(0.38,0.62,nm.r);
    }
    if (foot < 0.05){
      vec4 d3 = textureGrad(tDet,vec3(q.yx/0.5,1.0),qx.yx/0.5,qy.yx/0.5);
      g += (d3.rg*2.0-1.0).yx*2.0*mix(0.55,1.0,wild)*mix(0.35,1.0,keep)*0.5;
    }
    D += g.x*wd+g.y*wn;
  }
  if (exposed > 0.01){
    vec4 d2 = textureGrad(tDet,vec3(q/32.0+0.37,0.0),qx/32.0,qy/32.0);
    vec2 g = (d2.ba*2.0-1.0)*0.5*exposed*keep*(0.35+0.65*smoothstep(0.4,0.7,nz.g));
    D += g.x*wd+g.y*wn;
  }
  D += trk.xy;
  ao *= 1.0-0.55*saturate1(-trk.z*3.0);

  vec2 GD = G+D;
  vec3 N = normalize(vec3(-GD.x,1.0,-GD.y));

  // Snow, from fresh powder to skied and slightly soiled piste.
  vec3 alb = mix(vec3(0.945,0.955,0.965), vec3(0.885,0.9,0.915), groomed*0.7);
  alb *= 1.0+passTone;
  alb *= mix(1.0,0.965,wear*nm.r) - 0.025*wild*nz.b*(1.0-uSnow.z);
  float litter = smoothstep(0.35,0.95,forest)*wild;
  if (litter > 0.0) alb *= mix(vec3(1.0), vec3(0.8,0.79,0.76), litter*smoothstep(0.42,0.72,textureGrad(tNoise,vP/2.3,dx/2.3,dy/2.3).g)*0.65);

  // Rock breaks through where the snow cannot hold.
  float conv = (aux.g-0.5)*2.2;
  float rock = 0.0;
  float detailN = nm.r*0.5+nz.b*0.3+nm.b*0.2;
  float rs = slope + conv + (detailN-0.45)*0.75 - 0.25*forest - groomed*3.0;
  float th = core ? 1.12 : 0.92;
  float rough = smoothstep(th-0.45,th-0.12,rs)*smoothstep(0.5,0.7,slope);
  if (rough > 0.0){
    vec3 P = vec3(vP.x, worldY, vP.y);
    vec3 a1,n1,a2,n2; float h1,h2;
    // The texture scale follows the footprint, so that a face always shows detail near the pixel size
    // and never a grid of small repeats.
    float e = max(0.0,log2(length(dFdx(vRel))+length(dFdy(vRel)))+4.6)*0.5;
    float e0 = floor(e), ef = smoothstep(0.25,0.75,e-e0);
    float s0 = 11.0*exp2(2.0*e0);
    rockAt(P, Nm, s0, int(mod(e0,2.0))*2, a1, n1, h1);
    rockAt(P+s0*0.37, Nm, s0*4.0, int(mod(e0+1.0,2.0))*2, a2, n2, h2);
    vec2 cr = crags(P, Nm);
    vec3 nr = normalize(Nm + mix(0.9,0.45,ef)*n1 + mix(0.6,0.9,ef)*n2 + vec3(0.0,(cr.x-0.5)*0.9,0.0));
    // Ledges, cracks and couloirs hold snow: the flatter the local normal and the lower the relief, the more.
    float far = smoothstep(0.1,1.2,foot);
    float ledge = nr.y*0.95 - Nm.y*0.35 + mix(0.5-h1,0.5-h2,ef)*0.55 + ((cr.x-0.5)*0.9 + (cr.y-0.5)*0.8)*mix(0.45,1.0,far);
    float cover = smoothstep(0.20,0.46,ledge + (th+0.18-rs)*0.75);
    rock = (1.0-cover)*saturate1(rough*3.0);
    vec3 ra = mix(a1,a2,0.35+0.5*ef)*mix(0.8,1.2,cr.x);
    ra = mix(vec3(dot(ra,vec3(0.3,0.6,0.1))), ra, 0.55);
    ra *= mix(0.75,1.25,nz.r)*(0.75+0.5*mix(h1,h2,ef));
    alb = mix(alb, ra, rock);
    N = normalize(mix(normalize(N+(nr-Nm)*0.35*rough), nr, rock));
    ao *= mix(1.0, 0.45+0.55*h1, rock);
    polish *= 1.0-rock;
  }
  float snow = 1.0-rock;

  // Land without tree data: closed forest on slopes, clearings and valley floors open.
  float water = 0.0;
  if (!core){
    float below = uTreeLine-worldY+(nz.r-0.5)*260.0;
    if (below > 0.0){
      vec4 n1 = texture(tNoise,vP/2300.0), n2 = texture(tNoise,vP/640.0);
      vec2 g = treeGrain(vP);
      float w = n1.r*0.66+n2.g*0.22+nz.g*0.12+(g.y-0.5)*0.09;
      float want = 0.62*smoothstep(0.10,0.38,slope)*smoothstep(1.5,1.05,slope)*smoothstep(0.0,170.0,below);
      float th = 0.71-want*0.5;
      float soften = max(0.016,0.6*fwidth(w));
      float wood = smoothstep(th-soften,th+soften,w)*smoothstep(0.0,0.2,want)*(1.0-rock*0.75);
      // Stands are open near their edge and close up inside.
      wood *= smoothstep(0.10,0.34,g.y+smoothstep(0.0,0.10,w-th)*0.30);
      // Painted crowns are for the distance only.
      wood *= smoothstep(180.0,480.0,dist);
      if (wood > 0.0){
        // Dark needles, snow on the boughs, and the shade between the crowns.
        float white = smoothstep(0.35,0.95,g.x)*(0.55+0.5*smoothstep(-900.0,0.0,-below))+0.10*(nz.r-0.3);
        vec3 tree = mix(vec3(0.030,0.040,0.035), vec3(0.26,0.29,0.31), clamp(white,0.0,1.0));
        alb = mix(alb, tree, wood);
        N = normalize(mix(N, normalize(Nm+vec3(0.9*(g.x-0.5),0.45,0.9*(g.y-0.5))), wood));
        ao *= 1.0-0.35*wood;
        snow *= 1.0-wood;
      }
    }
    vec4 lake = abs(uLakes-worldY);
    water = smoothstep(9.0,5.0,min(min(lake.x,lake.y),min(lake.z,lake.w)))*smoothstep(0.012,0.004,slope);
    if (water > 0.0){
      alb = mix(alb, vec3(0.012,0.022,0.028), water);
      N = normalize(mix(N, vec3(0.0,1.0,0.0), water));
      snow *= 1.0-water;
    }
  }

  // Light.
  vec3 L = uSunDir;
  float canopy;
  float farV = farSun(vP, 0.0, canopy);
  float vis = 0.0;
  float nlm = dot(Nm,L);
  if (farV > 0.0 && nlm > -0.25){
    vec2 cs = cascadeShadow(vRel,Nm);
    vis = farV*CLOUDS*mix(canopy,cs.x,cs.y);
  }
  float wrap = mix(0.0,0.1,snow);
  float nl = saturate1((dot(N,L)+wrap)/(1.0+wrap));
  nl *= smoothstep(-0.12,0.1,nlm);
  vec3 Es = sunIrradiance(worldY)*vis;
  float shelter = mix(1.0,0.5,smoothstep(0.1,0.9,forest));
  float lum = alb.g;
  float aoMs = ao/(1.0-lum*0.7*(1.0-ao));
  float svf = vAmbR.w*shelter;
  float contact = contactLight(vP);
  // Under the trees part of the shade is already in the shelter of the stand.
  contact = mix(contact,1.0,0.5*smoothstep(0.1,0.9,forest));
  vec3 Ea = fieldIrradiance(N)*(shelter*aoMs*contact);
  vec3 Lo = alb*(1.0/PI)*(Es*nl + Ea);

  float nv = saturate1(dot(N,V));
  float mu = dot(-V,L);
  // Photons that leave the pack after few scattering events keep going forward: bright rim against the sun.
  float fwd = pow(saturate1(mu*0.5+0.5),6.0)*pow(1.0-nv,2.5);
  Lo += Es*alb*(snow*0.30*fwd*saturate1(nlm*4.0+0.25));

  vec3 H = normalize(L+V);
  float nh = saturate1(dot(N,H));
  float F = 0.018+0.982*pow(1.0-saturate1(dot(V,H)),5.0);
  float Fv = 0.018+0.4*pow(1.0-nv,5.0);
  float ice = saturate1(polish + 0.35*trk.w*groomed*(0.4+uSnow.y));
  float a = mix(0.55,0.2,ice);
  a = min(1.0, a+foot*0.25);
  float a2 = a*a*a*a;
  float dd = nh*nh*(a2-1.0)+1.0;
  float spec = a2/(PI*dd*dd)*F*0.25/max(0.12,max(dot(N,L),0.0)*0.5+nv*0.5);
  Lo += Es*(spec*snow*(0.15+0.85*ice)*saturate1(dot(N,L)*4.0));
  Lo += skyIrradiance(reflect(-V,N))*(0.3183*Fv*ice*0.7*svf*contact);

  if (water > 0.0){
    vec3 R = reflect(-V,N);
    Lo += water*(0.02+0.98*pow(1.0-nv,5.0)*0.7)*(skyIrradiance(normalize(vec3(R.x,max(R.y,0.12),R.z)))/PI + Es*2.2*pow(nh,260.0));
  }

#ifdef GLINTS
  if (vis > 0.05 && snow > 0.5 && dist < 70.0){
    float size = max(dist*uPix*1.5, 0.0022);
    float l = log2(size/0.0022);
    float l0 = floor(l), lf = l-l0;
    float c0 = 0.0022*exp2(l0);
    vec3 Ng = normalize(mix(Nm,N,0.4));
    float g = mix(glintLayer(vP,c0,H,Ng,l0+1.0), glintLayer(vP,c0*2.0,H,Ng,l0+2.0), lf);
    float fresh = mix(1.0,0.45,groomed)*mix(1.0,0.4,uSnow.w);
    Lo += Es*(g*fresh*2.2*smoothstep(70.0,25.0,dist)*saturate1(nl*3.0));
  }
#endif

  outColor = vec4(aerial(sane(Lo), vRel, 0.35+0.65*farV), 1.0);
  if (!core){
    // The mapped land ends in the haze of the horizon.
    vec2 eb = min(vP-uFarG.xy, uFarG.xy+vec2(uFarN-1)*uFarG.z-vP);
    float rim = smoothstep(4200.0,300.0,min(eb.x,eb.y));
    if (rim > 0.0){
      vec3 haze = aerial(vec3(0.0), vec3(vRel.x,0.0,vRel.z)*(90000.0/dist), 1.0);
      haze = mix(haze, vec3(0.92,1.0,1.1)*dot(haze,vec3(0.2,0.6,0.2))*1.12, 0.6);
      outColor.rgb = mix(outColor.rgb, haze, rim);
    }
  }
  outColor.rgb = packHdr(outColor.rgb);
#ifdef DEBUG_VIEW
  if (DEBUG_VIEW==1) outColor = vec4(N*0.5+0.5,1.0);
  if (DEBUG_VIEW==2) outColor = vec4(vec3(vis),1.0);
  if (DEBUG_VIEW==3) outColor = vec4(fieldIrradiance(Nm)/skyIrradiance(vec3(0.0,1.0,0.0))*0.5,1.0);
  if (DEBUG_VIEW==4) outColor = vec4(groomed,forest,bump,1.0);
#endif
}`;

const CASTER_VERT = /* glsl */ `${PRECISION}
${CLIPMAP_GLSL}
${SURFACE_GLSL}
${TRACKS_GLSL}
uniform mat4 projectionMatrix, viewMatrix;
uniform vec3 uCam;
void main(){
  vec2 w, r;
  float c;
  clipVertex(w,r,c);
  float y = surfaceFor(w,c).x + trackHeight(w,r,c);
  // Sunk by a fraction of the cell: the drawn surface must not shadow itself.
  gl_Position = projectionMatrix*viewMatrix*vec4(uCam.x+r.x, y-0.02-0.1*c, uCam.z+r.y, 1.0);
}`;

export class SnowMaterial {
  readonly material: RawShaderMaterial;
  readonly bank: RawShaderMaterial;
  readonly caster: RawShaderMaterial;
  readonly own = {
    uSnow: { value: new Vector4(0.1, 0.35, 0.35, 0) },
    uWindDir: { value: new Vector2(1, 0) },
    uTreeLine: { value: -1e6 },
    uLakes: { value: new Vector4(1e6, 1e6, 1e6, 1e6) },
    tRock: { value: null as DataArrayTexture | null },
  };

  constructor(uniforms: Record<string, IUniform>, glints: boolean, debug = 0) {
    const u = { ...uniforms, ...this.own };
    const defines: Record<string, string | number> = leanDefines();
    if (glints) defines.GLINTS = 1;
    if (debug) defines.DEBUG_VIEW = debug;
    this.material = new RawShaderMaterial({ glslVersion: GLSL3, uniforms: u, vertexShader: TERRAIN_VERT, fragmentShader: FRAG, defines });
    this.bank = new RawShaderMaterial({ glslVersion: GLSL3, uniforms: u, vertexShader: BANK_VERT, fragmentShader: FRAG, defines: { ...defines, BANK: 1 } });
    this.caster = new RawShaderMaterial({
      glslVersion: GLSL3,
      uniforms: u,
      vertexShader: CASTER_VERT,
      fragmentShader: `${PRECISION}out vec4 o; void main(){ o = vec4(1.0); }`,
      colorWrite: false,
    });
  }
}

export const ROCK_FILES = ['textures/rock1_a.webp', 'textures/rock1_n.webp', 'textures/rock2_a.webp', 'textures/rock2_n.webp'] as const;

/** Loads the packed rock maps into one array texture: albedo and normal + height, for two rocks. */
export async function loadRock(anisotropy: number): Promise<DataArrayTexture> {
  const load = async () => {
    const size = 1024 * PICTURES.share;
    const data = new Uint8Array(size * size * 4 * ROCK_FILES.length);
    await Promise.all(
      ROCK_FILES.map(async (f, k) => {
        const bmp = await fetchImage(f, { resizeWidth: size, resizeHeight: size, resizeQuality: 'high' });
        const c = new OffscreenCanvas(size, size);
        const ctx = c.getContext('2d', { willReadFrequently: true })!;
        ctx.drawImage(bmp, 0, 0);
        bmp.close();
        data.set(ctx.getImageData(0, 0, size, size).data, k * size * size * 4);
      }),
    );
    return { data, width: size, height: size, depth: ROCK_FILES.length };
  };
  const t = new DataArrayTexture(null, 1, 1, ROCK_FILES.length);
  t.image = await load();
  t.format = RGBAFormat;
  t.type = UnsignedByteType;
  t.minFilter = LinearMipmapLinearFilter;
  t.magFilter = LinearFilter;
  t.wrapS = t.wrapT = RepeatWrapping;
  t.generateMipmaps = true;
  t.anisotropy = anisotropy;
  return onlyOnCard(t, async () => {
    t.image = await load();
  });
}
