import { CustomBlending, DoubleSide, GLSL3, OneFactor, OneMinusSrcAlphaFactor, RawShaderMaterial, type IUniform } from 'three';
import { PRECISION } from './pass';
import { COMMON_GLSL, leanDefines, PACK_GLSL, SHADOW_GLSL } from './shared';

/** Impostor frames: azimuths across, elevations down, in degrees above the horizon. */
export const AZIMUTHS = 12;
export const ELEVATIONS = [0, 28, 62] as const;
/** Beyond this distance crowns are only a few pixels wide and are blended, metres. */
export const CARD_FAR = 640;
export const CARD_BLEND = 120;

/** Instance data shared by meshes and impostors: position and height; packed yaw, variant, tint, width. */
const INSTANCE = /* glsl */ `
in vec4 iPos;
in float iCode;
/** Yaw 0..1, variant index, tint 0..1, width 0..1. */
vec4 iVar;
/** 1 = stands inside a stand. */
float iInner;
void unpackInstance(){
  uint c = uint(iCode+0.5);
  iVar = vec4(float(c&63u)/64.0, float((c>>6)&7u), float((c>>9)&63u)/63.0, float((c>>15)&63u)/63.0);
  iInner = float((c>>21)&1u);
}
uniform mat4 projectionMatrix, viewMatrix;
uniform vec3 uCam;
`;

const SHADE = /* glsl */ `
/** How much snow lies on the branches, 0..1. */
uniform float uTreeSnow;
vec3 lightTree(vec3 alb, float snow, vec3 N, vec3 crown, float ao, float vis, float y, float svf, float far){
  vec3 L = uSunDir;
  float wrap = mix(0.32,0.12,snow);
  float nl = saturate1((dot(N,L)+wrap)/(1.0+wrap));
  // Light that passes through needles and thin snow against the sun.
  float thru = saturate1(-dot(N,L))*mix(0.16,0.22,snow);
  float self = smoothstep(-0.75,0.35,dot(crown,L));
  vec3 Es = sunIrradiance(y)*(vis*(nl+thru)*mix(0.35,1.0,ao)*self);
  vec3 up = normalize(mix(crown,N,0.65)+vec3(0.0,0.15,0.0));
  float open = ao*svf*(0.55+0.45*N.y);
  vec3 Ea = skyIrradiance(up)*open + mix(uBounceSky,uBounce,far)*PI*(0.5-0.5*N.y)*0.55*ao*svf;
  return alb*(1.0/PI)*(Es+Ea);
}
`;

const MESH_VERT = /* glsl */ `${PRECISION}
${INSTANCE}
in vec3 position;
in vec4 normal;
in vec2 uv;
in vec4 aKind;
uniform float uTime;
uniform vec3 uWind;
/** Reference height of this mesh; start and end of its distance range, metres; blend lengths. */
uniform float uSize;
uniform vec4 uRange;
uniform vec2 uCull;
/** Trees that somebody rides into: x, z of the foot and push of the boughs, m. */
uniform vec4 uKnock[4];
#ifndef CASTER
out vec3 vRel, vN, vCrown;
out vec4 vTint;
out float vAbove, vFade;
#endif
out vec2 vUv;
out vec2 vKind;
void main(){
  unpackInstance();
  float s = iPos.w/uSize;
  float yaw = iVar.x*6.2831853;
  float cy = cos(yaw), sy = sin(yaw);
  float w = s*(0.82+0.36*iVar.w);
  vec3 p = position*vec3(w,s,w);
  vec2 q = vec2(p.x*cy-p.z*sy, p.x*sy+p.z*cy);
  float bend = position.y/uSize;
  float gust = sin(uTime*1.1+iPos.x*0.21+iPos.z*0.13)*0.6+sin(uTime*2.3+iPos.x*0.7)*0.25;
  vec2 lean = uWind.xz*(bend*bend*iPos.w*0.0011*(0.7+gust)) + (iVar.xz-0.5)*bend*iPos.w*0.03;
  float sink = 0.0;
  for (int k=0;k<4;k++) if (abs(iPos.x-uKnock[k].x)+abs(iPos.z-uKnock[k].y) < 0.2) {
    vec2 push = uKnock[k].zw;
    float up = max(0.0,p.y);
    // A sapling bends as a whole; of a grown tree only the boughs within reach give way, most on the side that is hit.
    float young = 1.0-smoothstep(2.6,3.6,iPos.w);
    float side = 0.35+0.65*clamp(0.5+dot(q,-push)/(length(q)*length(push)+1e-3),0.0,1.0);
    float reach = min(1.0,length(q)*0.8)*exp(-pow(max(0.0,up-1.6),2.0)*0.6)*side;
    float give = mix(reach, 1.5*bend*(1.6-bend*0.6), young);
    lean += push*give;
    sink = young*dot(push,push)*give*give*0.45/max(iPos.w,1.0);
  }
  p.y -= sink;
  vec3 rel = vec3(iPos.x-uCam.x+q.x+lean.x, iPos.y-uCam.y+p.y, iPos.z-uCam.z+q.y+lean.y);
  vUv = uv;
  vKind = aKind.xy;
  float d = distance(iPos.xz,uCam.xz);
#ifdef CASTER
  gl_Position = projectionMatrix*viewMatrix*vec4(rel+uCam,1.0);
  if (d > uCull.x) gl_Position = vec4(0.0,0.0,2.0,0.0);
#else
  vRel = rel;
  vec3 n = normal.xyz;
  vN = normalize(vec3(n.x*cy-n.z*sy, n.y, n.x*sy+n.z*cy));
  vec3 c = vec3(q.x, 0.0, q.y);
  vCrown = normalize(vec3(c.x, 0.35*length(c.xz)+0.10*iPos.w*bend, c.z)+1e-4);
  vAbove = p.y;
  vTint = vec4(mix(0.75,1.2,iVar.z), mix(0.9,1.1,fract(iVar.z*9.7)), 0.0, 0.0);
  vFade = min(uRange.x > 0.0 ? smoothstep(uRange.x-uRange.z,uRange.x,d)*2.0 : 2.0, smoothstep(uRange.y,uRange.y-uRange.w,d)*2.0);
  gl_Position = projectionMatrix*vec4(mat3(viewMatrix)*rel,1.0);
  if (vFade <= 0.0) gl_Position = vec4(0.0,0.0,2.0,0.0);
#endif
}`;

/** Texture lookups with preserved coverage: alpha grows with the mip level and is sharpened to one pixel. */
const COVER = /* glsl */ `
#define saturate(x) clamp(x,0.0,1.0)
uniform sampler2D tTreeC, tTreeN;
/** Coverage of the lying snow from its depth; rnd breaks the cover up from bough to bough. */
float snowCover(float depth, float rnd, float cushion){
  float cut = mix(1.0,0.34,uTreeSnow)+(rnd-0.5)*0.40*(1.0-0.7*cushion);
  return smoothstep(cut,cut+0.09,depth*mix(1.0,1.25,cushion));
}
/** Whiteness of the cover: thin snow lets the twigs through, seen from below only gaps between twigs are pale. */
vec3 treeAlbedo(vec3 twig, float twigA, float twigL, float depth, float cover, float topside, float rnd, out float s){
  float thin = smoothstep(0.10,0.50,depth-mix(0.62,0.12,uTreeSnow)-(rnd-0.5)*0.3+0.12-twigA*twigL*1.1);
  s = cover*topside*mix(0.35+0.65*thin,1.0,0.25);
  vec3 under = mix(vec3(0.085,0.095,0.11), twig, saturate(twigA*1.3));
  return mix(mix(twig,under,cover*(1.0-topside)), vec3(0.90,0.92,0.94), s);
}
float sharpen(float a, float cut){ return (a-cut)/max(fwidth(a),1e-3)+0.5; }
float mipOf(vec2 uv, float size){ vec2 x = dFdx(uv)*size, y = dFdy(uv)*size; return max(0.0,0.5*log2(max(dot(x,x),dot(y,y)))); }
`;

const MESH_FRAG = /* glsl */ `${PRECISION}
in vec3 vRel, vN, vCrown;
in vec4 vTint;
in float vAbove, vFade;
in vec2 vUv;
in vec2 vKind;
out vec4 outColor;
/** Skier seen from the eye, metres, and how far the boughs in front of him thin out, 0..1. */
uniform vec4 uFocus;
${COMMON_GLSL}
${SHADOW_GLSL}
${SHADE}
${COVER}
void main(){
  vec4 c = texture(tTreeC,vUv);
  vec4 n = texture(tTreeN,vUv);
  float lod = mipOf(vUv,1024.0);
  float grow = 1.0+0.22*lod;
  float cushion = step(0.9,vKind.y), frond = step(0.4,vKind.y);
  vec2 patch2 = vRel.xz+uCam.xz;
  float rough = texture(tNoise,(patch2+vRel.y*vec2(0.6,-0.8)+uCam.y*vec2(0.6,-0.8))/2.6).g;
  float snow = frond*snowCover(n.b,rough,cushion);
  float needle = c.a*(1.0-cushion);
  vec3 Ng = normalize(vN);
  // Snow blown onto a trunk forms long patches on the windward side.
  if (vKind.y < 0.1) rough = texture(tNoise,(patch2*1.5+(vRel.y+uCam.y)*vec2(0.11,0.13))/2.6).g;
  vec3 V = normalize(-vRel);
  // The mesh normals of branch sheets point up; the side seen decides whether it is snow or needles.
  float topside = frond > 0.5 ? smoothstep(-0.12,0.10,dot(Ng,V)+0.25*(n.b-0.5)) : 1.0;
  float a = max(needle*grow, snow*(cushion>0.5 ? 1.4 : 1.0));
  a = sharpen(a,0.45);
  if (vKind.y < 0.1) a = 1.0;
  else if (uFocus.w > 0.0){
    float k = dot(vRel,uFocus.xyz)/dot(uFocus.xyz,uFocus.xyz);
    float aside = length(vRel-uFocus.xyz*k)/mix(0.35,1.15,saturate(k));
    // Along the texture of twigs and snow, so that no round hole shows.
    float open = (1.0-smoothstep(0.55,1.25,aside+0.5*(rough-0.5)))*(1.0-smoothstep(0.91,0.99,k));
    a *= 1.0-uFocus.w*open;
  }
  if (a < 0.08) discard;
  float s = snow*topside;
  if (vKind.y < 0.1) s = smoothstep(0.80,1.0,rough*0.6+0.55*dot(Ng.xz,-normalize(uWind.xz+1e-3)))*uTreeSnow;

  vec3 dp1 = dFdx(vRel), dp2 = dFdy(vRel);
  vec2 du1 = dFdx(vUv), du2 = dFdy(vUv);
  vec3 T = dp1*du2.y-dp2*du1.y, B = dp2*du1.x-dp1*du2.x;
  float inv = inversesqrt(max(max(dot(T,T),dot(B,B)),1e-20));
  vec2 t = n.rg*2.0-1.0;
  vec3 No = topside > 0.5 || vKind.y < 0.4 ? Ng : -Ng;
  vec3 Nn = normalize(No + (T*t.x-B*t.y)*inv*0.9);
  if (vKind.y > 0.1 && vKind.y < 0.4) Nn = normalize(Nn*(dot(Nn,V)<0.0?-1.0:1.0)+vCrown*0.6);
  // Relief of the snow from its depth, so that it lies in lumps with rounded edges.
  float st = 2.5/1024.0*exp2(0.7*lod);
  vec2 g = frond > 0.5 ? vec2(texture(tTreeN,vUv+vec2(st,0.0)).b-n.b, texture(tTreeN,vUv+vec2(0.0,st)).b-n.b)/exp2(0.7*lod) : vec2(0.0);
  vec3 Ns = normalize(Ng*(topside*2.0-1.0)-(T*g.x+B*g.y)*inv*mix(9.0,5.0,cushion)*(1.0-smoothstep(1.5,4.0,lod)));
  vec3 N = normalize(mix(Nn,Ns,s));

  vec3 needleC = c.rgb*c.rgb*(vKind.y < 0.1 ? vec3(0.75,0.70,0.68) : vec3(0.42,0.60,0.62));
  needleC *= vTint.x*vec3(1.0,vTint.y,1.0)*1.25;
  // Rime and loose crystals between the needles.
  needleC = mix(needleC, vec3(0.80,0.84,0.88), step(0.1,vKind.y)*uTreeSnow*smoothstep(0.15,0.75,rough)*(frond > 0.5 ? 0.06+(0.42+0.35*smoothstep(0.5,2.5,lod))*topside : 0.07));
  vec3 alb = mix(needleC, vec3(0.90,0.92,0.94), s);
  if (frond > 0.5) alb = treeAlbedo(needleC, needle, max(c.g,c.r), n.b, snow, topside, rough, s);
  float ao = vKind.x*n.a;
  ao = mix(ao, min(1.0,ao+0.12), s);

  vec2 xz = uCam.xz+vRel.xz;
  float y = uCam.y+vRel.y;
  float canopy;
  float far = farSun(xz, vAbove, canopy);
  float vis = 0.0;
  if (far > 0.0){
    vec2 cs = cascadeShadow(vRel+vCrown*0.05,vec3(0.0));
    vis = far*cloudShadow(xz,y)*mix(canopy,cs.x,cs.y);
  }
  vec3 Lo = lightTree(alb, s, N, normalize(vCrown), ao, vis, y, mix(0.55,1.0,smoothstep(0.0,14.0,vAbove)), far);
  outColor = vec4(packHdr(aerial(Lo,vRel,0.35+0.65*far)), clamp(a,0.0,1.0)*clamp(vFade,0.0,1.0));
}`;

const CASTER_FRAG = /* glsl */ `${PRECISION}
in vec2 vUv;
in vec2 vKind;
uniform float uTreeSnow;
${COVER}
out vec4 o;
void main(){
  float a = texture(tTreeC,vUv).a*(1.0+0.22*mipOf(vUv,1024.0));
  float s = snowCover(texture(tTreeN,vUv).b,0.5,step(0.9,vKind.y))*step(0.4,vKind.y);
  if (vKind.y > 0.1 && max(a*(1.0-step(0.9,vKind.y)),s) < 0.42) discard;
  o = vec4(1.0);
}`;

const FRAMES = /* glsl */ `
#define AZ ${AZIMUTHS}.0
#define EL ${ELEVATIONS.length}.0
const float ELEV[${ELEVATIONS.length}] = float[](${ELEVATIONS.map((e) => ((e * Math.PI) / 180).toFixed(6)).join(',')});
/** Height, radius (x, y) per variant at instance height 1. */
uniform vec2 uShape[5];
/** Half width of a card at its foot and at its top for every variant and elevation, 1 = the whole frame. */
uniform vec2 uTaper[5*${ELEVATIONS.length}];
/** Distance from which trees inside a stand show only their upper half, metres. */
uniform float uInner;
`;

const CARD_VERT = /* glsl */ `${PRECISION}
${INSTANCE}
in vec2 aCorner;
#ifndef CASTER
${COMMON_GLSL.replace(/uniform vec3 uCam, /, 'uniform vec3 ')}
${SHADOW_GLSL}
#else
uniform vec3 uSunDir;
#endif
${FRAMES}
/** Where impostors begin, metres, and the blend length. */
uniform vec2 uNear;
/** Where cards are blended instead of masked, metres, and the length of the change. */
#define FAR_AO 0.72
/** Share of the trees that is drawn far away. */
uniform float uKeep;
/** Distances between which this draw shows cards: the rings are drawn from near to far, so that trees hide those behind. */
uniform vec2 uRing;
const vec2 uFar = vec2(${CARD_FAR.toFixed(1)},${CARD_BLEND.toFixed(1)});
out vec3 vF0;
#ifndef CASTER
out vec3 vF1;
out float vBlend, vAbove, vFade;
flat out vec4 vYaw;
flat out vec4 vSun;
flat out vec3 vAirT, vAirL;
out float vSvf;
#ifdef FAR
/** Light of the sun and of the surroundings, times 1 / pi. */
out vec3 vSunE, vAmb;
#endif
#endif
void main(){
  unpackInstance();
  vec3 base = iPos.xyz-uCam;
  int variant = int(iVar.y+0.5);
  vec2 shape = uShape[variant];
  float H = iPos.w;
  float wide = 0.82+0.36*iVar.w;
  float R = shape.y*H*wide;
  float dist = length(base.xz);
#ifndef CASTER
#ifdef FAR
  vFade = smoothstep(uFar.x-uFar.y,uFar.x-0.5*uFar.y,dist);
  // Each tree fades out at a distance of its own, and the rest covers for it.
  float keep = mix(1.0,uKeep,smoothstep(700.0,1600.0,dist));
  vFade *= 1.0-smoothstep(keep-0.1,keep,0.9*fract(iVar.x*7.3+iVar.z*3.1+iVar.w*5.7));
  R /= mix(1.0,keep,0.8);
#else
  if (dist < uRing.x || dist >= uRing.y){ gl_Position = vec4(0.0,0.0,2.0,0.0); return; }
  vFade = min(uNear.x > 0.0 ? smoothstep(uNear.x-uNear.y,uNear.x,dist)*2.0 : 2.0, smoothstep(uFar.x,uFar.x-0.5*uFar.y,dist)*2.0);
#endif
  // Most trees of a chunk belong to another range or stand outside the picture.
  vec4 clip = projectionMatrix*vec4(mat3(viewMatrix)*(base+vec3(0.0,H*0.5,0.0)),1.0);
  float edge = clip.w+H*max(projectionMatrix[0][0],projectionMatrix[1][1]);
  if (vFade <= 0.0 || abs(clip.x) > edge || abs(clip.y) > edge){ gl_Position = vec4(0.0,0.0,2.0,0.0); return; }
#endif
#ifdef CASTER
  vec3 toEye = uSunDir;
#else
  vec3 toEye = normalize(-(base+vec3(0.0,H*0.5,0.0)));
#endif
  float yaw = iVar.x*6.2831853;
  float jitter = fract(iVar.x*37.0+iVar.w*11.0)-0.5;
  float elev = asin(clamp(toEye.y,-1.0,1.0))+jitter*0.16;
  int row = elev < 0.5*(ELEV[0]+ELEV[1]) ? 0 : elev < 0.5*(ELEV[1]+ELEV[2]) ? 1 : 2;
  float e = ELEV[row], ce = cos(e), se = sin(e);
  vec2 h = normalize(toEye.xz+vec2(1e-5,0.0));
  vec3 right = vec3(h.y,0.0,-h.x);
  vec3 up = vec3(-h.x*se, ce, -h.y*se);
  // Angle of the viewer in the frame of the tree.
  float az = atan(h.y,h.x)-yaw;
  float a = fract(az/6.2831853)*AZ;
  float f0 = floor(a), fr = a-f0;
  float f1 = mod(f0+1.0,AZ);
  float hh = 0.5*(H*ce+2.0*R*se)*1.03+0.01*H, hw = R*1.08;
  vec2 corner = aCorner;
#ifndef FAR
  vec2 taper = uTaper[variant*${ELEVATIONS.length}+row];
  if (aCorner.y < 0.0 && iInner > 0.5)
    corner.y += smoothstep(uInner,1.3*uInner,dist)*smoothstep(0.5,0.25,abs(elev));
  corner.x *= mix(taper.x,taper.y,0.5+0.5*corner.y);
#endif
  vec3 rel = base+vec3(0.0,H*0.5,0.0)+right*(corner.x*hw)+up*(corner.y*hh);
  vec2 st = corner*0.5+0.5;
  vF0 = vec3((f0+st.x)/AZ, (float(row)+st.y)/EL, float(variant));
#ifdef CASTER
  if (fr > 0.5) vF0.x = (f1+st.x)/AZ;
  gl_Position = projectionMatrix*viewMatrix*vec4(rel+uCam,1.0);
#else
  vF1 = vec3((f1+st.x)/AZ, vF0.y, vF0.z);
  vBlend = smoothstep(0.3,0.7,fr);
  vAbove = (rel.y-base.y);
  vYaw = vec4(cos(yaw),sin(yaw),mix(0.75,1.2,iVar.z),mix(0.9,1.1,fract(iVar.z*9.7)));
  vec2 vs = visRaw(iPos.xz);
  vSun = vec4(smoothstep(1.0,-1.0,vs.x-H*0.08), vs.y, H, cloudShadow(iPos.xz,iPos.y));
  vec3 mid = base+vec3(0.0,H*0.5,0.0);
  float lit = 0.35+0.65*vSun.x;
  vAirL = aerial(vec3(0.0),mid,lit);
  vAirT = aerial(vec3(1.0),mid,lit)-vAirL;
  vSvf = mix(0.5,1.0,smoothstep(0.0,14.0,vAbove));
  gl_Position = projectionMatrix*vec4(mat3(viewMatrix)*rel,1.0);
#ifdef FAR
  // One view is enough here; each tree changes over at an angle of its own.
  if (fr > 0.25+0.5*iVar.z) vF0.x = vF1.x;
  // At this size a crown is a cone with a rough surface: light from the shape of the card alone.
  vec3 N = normalize(right*(aCorner.x*0.9)+vec3(h.x*0.6,0.4,h.y*0.6));
  float dl = dot(N,uSunDir);
  vSunE = sunIrradiance(uCam.y)*(vSun.x*vSun.w/PI*FAR_AO*(max(0.0,(dl+0.22)/1.22)+max(0.0,-dl)*0.19)*smoothstep(-0.75,0.35,dl+0.2*uSunDir.y));
  vAmb = (skyIrradiance(normalize(N+vec3(0.0,0.2,0.0)))*(0.55+0.45*N.y)+mix(uBounceSky,uBounce,vSun.x)*(PI*0.55*(0.5-0.5*N.y)))*(FAR_AO*vSvf/PI);
#endif
#endif
}`;

const CARD_FRAG = /* glsl */ `${PRECISION}
in vec3 vF0, vF1;
in float vBlend, vAbove, vFade, vSvf;
flat in vec4 vYaw;
flat in vec4 vSun;
flat in vec3 vAirT, vAirL;
uniform sampler2DArray tCardC, tCardN;
#ifdef FAR
in vec3 vSunE, vAmb;
#endif
out vec4 outColor;
${COMMON_GLSL}
${SHADE}
float mipOf(vec2 uv, vec2 size){ vec2 x = dFdx(uv)*size, y = dFdy(uv)*size; return max(0.0,0.5*log2(max(dot(x,x),dot(y,y)))); }
/** The small mip levels mix the feet of the next row of views into the top edge of a frame. */
float inFrame(float lod){
  return smoothstep(0.4,1.4,(1.0-fract(vF0.y*${ELEVATIONS.length}.0))*float(textureSize(tCardC,0).y)*exp2(-lod)/${ELEVATIONS.length}.0);
}
void main(){
#ifdef FAR
  // Trees of a few pixels are blended, with a soft edge. Averaging thins the crown out, which the exponent makes up for.
  vec4 c = texture(tCardC,vF0);
  float lod = mipOf(vF0.xy,vec2(textureSize(tCardC,0).xy));
  float a = (1.0-pow(1.0-saturate1(c.a),1.0+0.30*min(lod,4.0)))*inFrame(lod)*vFade;
  if (a < 0.004) discard;
  vec3 alb = c.rgb*c.rgb/max(c.a*c.a,0.02);
  alb *= mix(vec3(vYaw.z,vYaw.z*vYaw.w,vYaw.z),vec3(1.0),smoothstep(0.35,0.7,alb.g));
  float canopy = 0.55*(1.0-0.9*smoothstep(-0.30*vSun.z,0.12*vSun.z,vSun.y-vAbove));
  outColor = vec4(packHdr(alb*(vSunE*canopy+vAmb)*vAirT+vAirL)*a, a);
#else
  vec4 c = texture(tCardC,vF0), n = texture(tCardN,vF0);
  if (vBlend > 0.01){ c = mix(c,texture(tCardC,vF1),vBlend); n = mix(n,texture(tCardN,vF1),vBlend); }
  float lod = mipOf(vF0.xy,vec2(textureSize(tCardC,0).xy));
  float a = c.a*(1.0+0.30*min(lod,4.0))*inFrame(lod);
  a = mix((a-0.42)/max(fwidth(a),1e-3)+0.5, a, smoothstep(0.8,2.5,lod));
  if (a < 0.06) discard;
  vec3 alb = c.rgb*c.rgb/max(c.a*c.a,0.02);
  float snow = smoothstep(0.35,0.7,alb.g);
  alb *= mix(vec3(vYaw.z,vYaw.z*vYaw.w,vYaw.z),vec3(1.0),snow);
  vec3 m = n.rgb/max(c.a,0.05)*2.0-1.0;
  vec3 N = normalize(vec3(m.x*vYaw.x-m.z*vYaw.y, m.y, m.x*vYaw.y+m.z*vYaw.x));
  float ao = saturate1(n.a/max(c.a,0.05));
  // Shade of the neighbours, and of the tree's own boughs, which a flat card cannot cast on itself.
  float canopy = (1.0-0.9*smoothstep(-0.30*vSun.z,0.12*vSun.z,vSun.y-vAbove))*mix(0.38,0.95,ao*ao);
  vec3 crown = normalize(N+vec3(0.0,0.2,0.0));
  vec3 Lo = lightTree(alb, snow, N, crown, ao, vSun.x*canopy*vSun.w, uCam.y, vSvf, vSun.x);
  outColor = vec4(packHdr(Lo*vAirT+vAirL), clamp(a,0.0,1.0)*clamp(vFade,0.0,1.0));
#endif
}`;

const CARD_CASTER_FRAG = /* glsl */ `${PRECISION}
in vec3 vF0;
uniform sampler2DArray tCardC;
out vec4 o;
void main(){ if (texture(tCardC,vF0).a < 0.35) discard; o = vec4(1.0); }`;

/** Writes albedo and normal of a tree seen from one direction; used once per frame of the impostor sheet. */
const BAKE_VERT = /* glsl */ `${PRECISION}
in vec3 position;
in vec4 normal;
in vec2 uv;
in vec4 aKind;
uniform mat4 projectionMatrix, viewMatrix;
uniform float uSize;
out vec2 vUv, vKind;
out vec3 vN, vP;
void main(){
  vUv = uv; vKind = aKind.xy; vN = normal.xyz; vP = position/uSize;
  gl_Position = projectionMatrix*viewMatrix*vec4(vP,1.0);
}`;
const BAKE_FRAG = /* glsl */ `${PRECISION}
in vec2 vUv, vKind;
in vec3 vN, vP;
uniform vec3 uEye;
uniform float uTreeSnow, uSize;
uniform sampler2D tNoise;
${COVER}
layout(location=0) out vec4 o0;
layout(location=1) out vec4 o1;
void main(){
  vec4 c = texture(tTreeC,vUv), n = texture(tTreeN,vUv);
  float cushion = step(0.9,vKind.y), frond = step(0.4,vKind.y);
  float rough = texture(tNoise,(vP.xz+vP.y*vec2(0.6,-0.8))*uSize/2.6).g;
  float snow = frond*snowCover(n.b,rough,cushion);
  float a = max(c.a*(1.0-cushion)*(1.0+0.22*mipOf(vUv,1024.0)), snow);
  if (vKind.y > 0.1 && a < 0.42) discard;
  vec3 Ng = normalize(vN);
  float topside = frond > 0.5 ? smoothstep(-0.12,0.10,dot(Ng,uEye)+0.25*(n.b-0.5)) : 1.0;
  float s = snow*topside;
  vec3 needleC = c.rgb*c.rgb*(vKind.y < 0.1 ? vec3(0.75,0.70,0.68) : vec3(0.42,0.60,0.62))*1.25;
  needleC = mix(needleC, vec3(0.80,0.84,0.88), step(0.1,vKind.y)*uTreeSnow*smoothstep(0.15,0.75,rough)*(frond > 0.5 ? 0.06+0.42*topside : 0.07));
  vec3 alb = frond > 0.5 ? treeAlbedo(needleC, c.a*(1.0-cushion), max(c.g,c.r), n.b, snow, topside, rough, s) : needleC;
  vec3 crown = normalize(vec3(vP.x,0.35*length(vP.xz)+0.10*vP.y,vP.z)+1e-4);
  vec3 Nf = topside > 0.5 ? Ng : -Ng;
  vec3 N = normalize(Nf+crown*mix(1.2,0.7,s));
  float ao = vKind.x*n.a;
  ao = mix(ao,min(1.0,ao+0.12),s);
  o0 = vec4(sqrt(alb),1.0);
  o1 = vec4(N*0.5+0.5,ao);
}`;

export interface TreeTextures {
  tTreeC: IUniform;
  tTreeN: IUniform;
  uTreeSnow: IUniform<number>;
}

type U = Record<string, IUniform>;

export function meshMaterial(u: U): RawShaderMaterial {
  return new RawShaderMaterial({ glslVersion: GLSL3, uniforms: u, vertexShader: MESH_VERT, fragmentShader: MESH_FRAG, side: DoubleSide, alphaToCoverage: true, defines: leanDefines() });
}
export function meshCaster(u: U): RawShaderMaterial {
  const m = new RawShaderMaterial({ glslVersion: GLSL3, uniforms: u, vertexShader: MESH_VERT, fragmentShader: CASTER_FRAG, side: DoubleSide, colorWrite: false, defines: { CASTER: 1 } });
  m.allowOverride = false;
  return m;
}
export function cardMaterial(u: U): RawShaderMaterial {
  return new RawShaderMaterial({ glslVersion: GLSL3, uniforms: u, vertexShader: CARD_VERT, fragmentShader: CARD_FRAG, side: DoubleSide, alphaToCoverage: true, defines: leanDefines() });
}
/** Crowns narrower than a few pixels: true coverage instead of the few steps of the sample mask. */
export function farCardMaterial(u: U): RawShaderMaterial {
  return new RawShaderMaterial({
    glslVersion: GLSL3, uniforms: u, vertexShader: CARD_VERT, fragmentShader: CARD_FRAG, side: DoubleSide, defines: { FAR: 1 },
    transparent: true, depthWrite: false, blending: CustomBlending, blendSrc: OneFactor, blendDst: OneMinusSrcAlphaFactor,
  });
}
export function cardCaster(u: U): RawShaderMaterial {
  const m = new RawShaderMaterial({ glslVersion: GLSL3, uniforms: u, vertexShader: CARD_VERT, fragmentShader: CARD_CASTER_FRAG, side: DoubleSide, colorWrite: false, defines: { CASTER: 1 } });
  m.allowOverride = false;
  return m;
}
export function bakeMaterial(u: U): RawShaderMaterial {
  return new RawShaderMaterial({ glslVersion: GLSL3, uniforms: u, vertexShader: BAKE_VERT, fragmentShader: BAKE_FRAG, side: DoubleSide });
}
