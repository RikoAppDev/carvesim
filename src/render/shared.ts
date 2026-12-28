import { Matrix4, Vector2, Vector3, Vector4, type IUniform, type Texture } from 'three';
import { SKY_LOOKUP_GLSL } from './atmosphere';

/** Object layer that is drawn into the shadow cascades. Layer 0 is the visible scene. */
export const SHADOW_LAYER = 1;
export const CASCADES = 3;
/** Half width of each shadow cascade, metres. */
export const SHADOW_RADIUS = [13, 62, 260] as const;

/** Set by the renderer before any material is made: shaders for the level `mobile`, see QualitySettings.lean. */
export const LEAN = { on: false };
export const leanDefines = (): Record<string, number> => (LEAN.on ? { LEAN: 1 } : {});

/**
 * Colours of the scene in ten bits: x/(1+x) of the radiance relative to sunlit snow, under a root. Snow in the sun
 * gets steps of half a percent, and even the disc of the sun has room. Edges are averaged on the same scale.
 */
export const PACK_GLSL = /* glsl */ `
/** 1 / radiance of sunlit snow, 0 = the target holds plain radiance. */
uniform float uPack;
vec3 packHdr(vec3 c){
  if (uPack <= 0.0) return c;
  vec3 x = max(c,vec3(0.0))*uPack;
  return sqrt(x/(1.0+x));
}
`;

const v3 = () => ({ value: new Vector3() });
const v4 = (x = 0, y = 0, z = 0, w = 0) => ({ value: new Vector4(x, y, z, w) });
const f = (value = 0) => ({ value });
const tex = (): IUniform<Texture | null> => ({ value: null });

/** One set of uniform objects referenced by every material of the renderer. */
export function createShared() {
  return {
    uCam: v3(),
    uTime: f(),
    uPack: f(),
    /** Angle of one pixel, rad. */
    uPix: f(0.001),
    /** Brightest radiance a surface may reach: mirror images of the sun would otherwise overflow into squares. */
    uPeak: f(100),
    uWind: v3(),
    uSunDir: v3(),
    /** Direct irradiance at base altitude + 0, 1200, 2400, 3600 m. */
    uSunE: { value: [new Vector3(), new Vector3(), new Vector3(), new Vector3()] },
    uSH: { value: Array.from({ length: 9 }, () => new Vector3()) },
    /** Radiance of the snow around, as seen from above: in the sun and in the shade of a mountain. */
    uBounce: v3(),
    uBounceSky: v3(),
    /** Light of sky and surroundings over the land, see SkyLight. */
    tAmb: tex(),
    uAmbG: v4(0, 0, 1, 1),
    uAmbF: v4(0, 0, 1, 1),
    /** Sun irradiance and isotropic radiance that light the air between camera and object. */
    uAirSun: v3(),
    uAirMs: v3(),
    /** Rayleigh scattering at the reference height, 1/m; w = 1 / scale height. */
    uAirR: v4(),
    /** Aerosol extinction, 1/m, and 1 / scale height; valley haze extinction and 1 / scale height. */
    uAirM: v4(),
    /** x: reference height of valley haze, y: height of the fog top, z: fog extinction, w: 1 / fog edge thickness. */
    uAirF: v4(),
    /** Weather veil (snowfall, low cloud): rgb radiance, w = extinction 1/m. */
    uVeil: v4(),
    /** x: cloud amount, y: cirrus amount, z: overcast amount, w: cloud shadow strength. */
    uCloud: v4(),
    uCloudRad: v3(),
    tSkyR: tex(),
    tSkyM: tex(),
    /** Tileable noise: r fbm, g fbm fine, b ridged, a white. */
    tNoise: tex(),
    /** Height of the mountain shadow above ground in penumbra widths (r) and of the canopy shadow in metres (g), two layers. */
    tVis: tex(),
    tVisFar: tex(),
    uVisMix: f(),
    /** Grid origin and 1 / extent for the core and the far visibility texture. */
    uVisG: v4(0, 0, 1, 1),
    uVisF: v4(0, 0, 1, 1),
    tShadow: tex(),
    /** Camera-relative world position to atlas uv and depth. */
    uShadowM: { value: Array.from({ length: CASCADES }, () => new Matrix4()) },
    /** Atlas texel in uv units, x and y. */
    uShadowT: { value: new Vector2(1 / 6144, 1 / 2048) },
  };
}
export type Shared = ReturnType<typeof createShared>;

export const COMMON_GLSL = /* glsl */ `
#ifndef PI
#define PI 3.141592653589793
#endif
#define CASCADES ${CASCADES}
uniform vec3 uCam, uWind, uSunDir, uBounce, uBounceSky, uAirSun, uAirMs, uCloudRad;
uniform float uTime, uPix, uPeak, uVisMix;
uniform vec3 uSunE[4];
uniform vec3 uSH[9];
uniform vec4 uAirR, uAirM, uAirF, uVeil, uCloud, uVisG, uVisF;
uniform sampler2D tSkyR, tSkyM, tNoise;
${SKY_LOOKUP_GLSL}
${PACK_GLSL}
float saturate1(float x){ return clamp(x,0.0,1.0); }
/** Removes invalid values and limits highlights. */
vec3 sane(vec3 c){
  float m = max(c.r,max(c.g,c.b));
  return m >= 0.0 && m < 1e9 ? c*min(1.0,uPeak/max(m,1e-6)) : vec3(0.0);
}

/** Irradiance of the clear or clouded sky on a plane with normal n. */
vec3 skyIrradiance(vec3 n){
  return max(vec3(0.0),
    uSH[0]*0.282095 + uSH[1]*(0.488603*n.y) + uSH[2]*(0.488603*n.z) + uSH[3]*(0.488603*n.x)
    + uSH[4]*(1.092548*n.x*n.y) + uSH[5]*(1.092548*n.y*n.z) + uSH[6]*(0.315392*(3.0*n.z*n.z-1.0))
    + uSH[7]*(1.092548*n.x*n.z) + uSH[8]*(0.546274*(n.x*n.x-n.y*n.y)));
}
/** Direct sun irradiance at world height y. */
vec3 sunIrradiance(float y){
  float t = clamp(y/1200.0, 0.0, 2.999);
  int i = int(t);
  return mix(uSunE[i], uSunE[i+1], t-float(i));
}

/** Optical path through an exponential layer, metres of reference density. */
float expPath(float y0, float dy, float dist, float k){
  float a = dy*k;
  float e = exp(-max(y0*k,-6.0));
  return dist*e*(abs(a)<1e-3 ? 1.0-0.5*a : (1.0-exp(-a))/a);
}
/** Integral of a logistic density step below the height top. */
float slabPath(float y0, float dy, float dist, float top, float k){
  float a = (top-y0)*k, b = (top-y0-dy)*k;
  float pa = a>20.0 ? a : log(1.0+exp(a));
  float pb = b>20.0 ? b : log(1.0+exp(b));
  float d = a-b;
  return dist*(abs(d)<1e-3 ? 1.0/(1.0+exp(-a)) : (pa-pb)/d);
}
/** Adds the air between the camera and a point at the camera-relative position rel. */
vec3 aerial(vec3 L, vec3 rel, float lit){
  float dist = length(rel);
  vec3 v = rel/max(dist,1e-3);
  float mu = dot(v,uSunDir);
  float y0 = uCam.y;
  vec3 tR = uAirR.rgb*expPath(y0, rel.y, dist, uAirR.w);
  float tM = uAirM.x*expPath(y0, rel.y, dist, uAirM.y);
  float tH = uAirM.z*expPath(y0-uAirF.x, rel.y, dist, uAirM.w);
  float tF = uAirF.z>0.0 ? uAirF.z*slabPath(y0, rel.y, dist, uAirF.y, uAirF.w) : 0.0;
  float tV = uVeil.w*dist;
  vec3 tau = tR + vec3(tM+tH+tF+tV);
  vec3 sun = uAirSun*lit;
  vec3 sR = sun*(0.0596831*(1.0+mu*mu)) + uAirMs;
  vec3 sM = 0.92*(sun*miePhase(mu,0.76) + uAirMs);
  vec3 sF = 0.98*(sun*(0.6*miePhase(mu,0.6)+0.032) + uAirMs*1.35);
  vec3 src = (sR*tR + sM*(tM+tH) + sF*tF + uVeil.rgb*tV)/max(tau, vec3(1e-6));
  vec3 T = exp(-tau);
  return L*T + src*(1.0-T);
}
`;

/** Sun visibility: mountains, forest, clouds and near shadow cascades. Fragment or vertex stage. */
const CLOUD_GLSL = /* glsl */ `float cloudShadow(vec2 xz, float y){
  if (uCloud.w <= 0.0) return 1.0;
  vec2 p = xz + uSunDir.xz/max(uSunDir.y,0.08)*(2600.0-y) - uWind.xz*uTime*3.0;
  float n = textureLod(tNoise, p/9000.0, 0.0).r*0.7 + textureLod(tNoise, p/2700.0, 0.0).g*0.3;
  return 1.0-uCloud.w*smoothstep(0.62-0.35*uCloud.x, 0.78-0.3*uCloud.x, n);
}
`;
/** The shadow of the clouds changes over hundreds of metres, so a value per vertex is enough. */
export const CLOUD_VERT = /* glsl */ `
uniform vec3 uSunDir, uWind;
uniform vec4 uCloud;
uniform float uTime;
uniform sampler2D tNoise;
out float vCloud;
${CLOUD_GLSL}`;
export const SHADOW_GLSL = /* glsl */ `
uniform highp sampler2DArray tVis;
uniform sampler2D tVisFar;
uniform highp sampler2DShadow tShadow;
uniform mat4 uShadowM[CASCADES];
uniform vec2 uShadowT;

vec2 visRaw(vec2 xz){
  vec2 uv = (xz-uVisG.xy)*uVisG.zw;
  vec2 e = min(uv,1.0-uv);
  if (min(e.x,e.y) > 0.0){
    vec2 a = textureLod(tVis,vec3(uv,step(0.5,uVisMix)),0.0).rg;
    if (uVisMix <= 0.0 || uVisMix >= 1.0) return a;
    return mix(a, textureLod(tVis,vec3(uv,step(uVisMix,0.5)),0.0).rg, 0.5-abs(uVisMix-0.5));
  }
  return textureLod(tVisFar,(xz-uVisF.xy)*uVisF.zw,0.0).rg;
}
${CLOUD_GLSL}/** Large-scale sun visibility at a height above ground, without the near cascades. */
float farSun(vec2 xz, float above, out float canopy){
  vec2 s = visRaw(xz);
  canopy = 1.0-0.88*smoothstep(-1.5, 2.5, s.y-above);
  return smoothstep(1.0,-1.0, s.x-above*0.16);
}
float shadowTap(vec2 uv, float z){ return texture(tShadow, vec3(uv,z)); }
/** 3x3 bilinear comparison taps: a 4-texel wide tent. */
float shadowPcf(vec3 c){
  vec2 t = uShadowT;
#ifdef LEAN
  float s = shadowTap(c.xy+t*vec2(0.9,0.35),c.z)+shadowTap(c.xy-t*vec2(0.9,0.35),c.z);
  // Fully lit or fully shaded on both sides: most of the ground.
  if (s < 0.001 || s > 1.999) return s*0.5;
  return 0.25*(s+shadowTap(c.xy+t*vec2(-0.35,0.9),c.z)+shadowTap(c.xy+t*vec2(0.35,-0.9),c.z));
#else
  float s = shadowTap(c.xy+t*1.2,c.z)+shadowTap(c.xy-t*1.2,c.z)
      +shadowTap(c.xy+vec2(t.x,-t.y)*1.2,c.z)+shadowTap(c.xy+vec2(-t.x,t.y)*1.2,c.z);
  // Fully lit or fully shaded: the inner taps would not change the result.
  if (s < 0.001 || s > 3.999) return s*0.25;
  s = s*0.0625 + shadowTap(c.xy,c.z)*0.25;
  s += (shadowTap(c.xy+vec2(t.x,0.0)*1.25,c.z)+shadowTap(c.xy-vec2(t.x,0.0)*1.25,c.z)
      +shadowTap(c.xy+vec2(0.0,t.y)*1.25,c.z)+shadowTap(c.xy-vec2(0.0,t.y)*1.25,c.z))*0.125;
  return s;
#endif
}
const float SHADOW_R[CASCADES] = float[](${SHADOW_RADIUS.map((r) => r.toFixed(1)).join(',')});
/**
 * Returns shadow (x) and how far the cascades cover this point (y). n is the surface normal: the lookup moves off
 * the surface by the reach of the filter, more when the light is grazing, so that a slope does not shade itself.
 */
vec2 cascadeShadow(vec3 rel0, vec3 n){
  float nl = dot(n,uSunDir);
  vec3 shift = n*(4.0*uShadowT.y*sqrt(max(0.0,1.0-nl*nl)));
  for (int i=0;i<CASCADES;i++){
    vec3 rel = rel0+shift*SHADOW_R[i];
    vec3 c = (uShadowM[i]*vec4(rel,1.0)).xyz;
    vec2 q = vec2(c.x*float(CASCADES)-float(i), c.y);
    vec2 e = min(q,1.0-q);
    float m = min(e.x,e.y);
    if (m > 0.012 && c.z > 0.0 && c.z < 1.0){
      float s = shadowPcf(c);
      if (i==CASCADES-1) return vec2(s, smoothstep(0.012,0.08,m));
      if (m < 0.06){
        vec3 d = (uShadowM[i+1]*vec4(rel0+shift*SHADOW_R[i+1],1.0)).xyz;
        s = mix(shadowPcf(d), s, smoothstep(0.012,0.06,m));
      }
      return vec2(s,1.0);
    }
  }
  return vec2(1.0,0.0);
}
/** Complete sun visibility of a point with the surface normal n (or zero). above = height over the snow surface. */
float sunVisibility(vec3 rel, vec3 n, vec2 xz, float above){
  float canopy;
  float s = farSun(xz, above, canopy);
  if (s <= 0.0) return 0.0;
  vec2 c = cascadeShadow(rel,n);
  return s*cloudShadow(xz, uCam.y+rel.y)*mix(canopy, c.x, c.y);
}
`;
