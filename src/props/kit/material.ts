import {
  BackSide,
  Color,
  DataArrayTexture,
  DoubleSide,
  FrontSide,
  LinearFilter,
  LinearMipmapLinearFilter,
  LinearSRGBColorSpace,
  Material,
  MeshStandardMaterial,
  RepeatWrapping,
  RGBAFormat,
  SRGBColorSpace,
  Texture,
  UnsignedByteType,
  Vector3,
  Vector4,
  type IUniform,
  type Side,
  type WebGLProgramParametersWithUniforms,
  type WebGLRenderer,
} from 'three';
import { fetchImage } from '../../core/files';
import { onlyOnCard, PICTURES } from '../../core/pictures';

const SIZE = 512;
const LAYERS = 12;
/** Metres covered by one tile of each layer. */
const TILE = [1.6, 1.3, 3, 1.9, 2.4, 1.6, 2.3, 1.9, 2.2, 0.5, 1.3, 2.6];

export type Patch = (m: Material) => void;
type Shader = WebGLProgramParametersWithUniforms;

/** Values shared by every material of lifts and props. */
export const KIT = {
  tKitA: { value: null as DataArrayTexture | null },
  tKitN: { value: null as DataArrayTexture | null },
  /** 0 = day, 1 = night: share of lit windows. */
  uNight: { value: 0 },
  /** Radiance of a lit window. */
  uLit: { value: new Vector3(1.0, 0.56, 0.22) },
  /** Angle of one pixel, rad. */
  uKitPix: { value: 0.0008 },
  /** Skier seen from the eye, m, and how far the nets in front of him thin out, 0..1. */
  uSight: { value: new Vector4() },
};

let loading: Promise<void> | null = null;

function flat(value: [number, number, number, number], srgb: boolean): DataArrayTexture {
  const d = new Uint8Array(LAYERS * 4);
  for (let i = 0; i < LAYERS; i++) d.set(value, i * 4);
  return finish(new DataArrayTexture(d, 1, 1, LAYERS), srgb);
}

function finish(t: DataArrayTexture, srgb: boolean) {
  t.format = RGBAFormat;
  t.type = UnsignedByteType;
  t.colorSpace = srgb ? SRGBColorSpace : LinearSRGBColorSpace;
  t.wrapS = t.wrapT = RepeatWrapping;
  t.minFilter = LinearMipmapLinearFilter;
  t.magFilter = LinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = 8;
  t.needsUpdate = true;
  return t;
}

export const KIT_FILES = ['models/props/kit_albedo.webp', 'models/props/kit_normal.webp'] as const;

async function strip(file: string, srgb: boolean): Promise<DataArrayTexture> {
  const load = async () => {
    const bmp = await fetchImage(file, { premultiplyAlpha: 'none' });
    const s = SIZE * PICTURES.share;
    const cv = new OffscreenCanvas(s, s * LAYERS);
    const cx = cv.getContext('2d', { willReadFrequently: true })!;
    cx.imageSmoothingQuality = 'high';
    // One by one, so that no layer runs into the next.
    for (let k = 0; k < LAYERS; k++) cx.drawImage(bmp, 0, k * SIZE, SIZE, SIZE, 0, k * s, s, s);
    bmp.close();
    return { data: new Uint8Array(cx.getImageData(0, 0, s, s * LAYERS).data.buffer), width: s, height: s, depth: LAYERS };
  };
  const t = finish(new DataArrayTexture(null, 1, 1, LAYERS), srgb);
  t.image = await load();
  return onlyOnCard(t, async () => {
    t.image = await load();
  });
}

/** Loads the texture arrays once; until then materials show their average colour. */
export function loadKit(): Promise<void> {
  if (!KIT.tKitA.value) {
    KIT.tKitA.value = flat([188, 188, 188, 255], true);
    KIT.tKitN.value = flat([128, 128, 160, 255], false);
  }
  loading ??= Promise.all([strip(KIT_FILES[0], true), strip(KIT_FILES[1], false)]).then(([a, n]) => {
    KIT.tKitA.value = a;
    KIT.tKitN.value = n;
  });
  return loading;
}

/**
 * Ambient light of the world renderer: sky and snow around instead of a reflection map, so that snow on a roof and
 * snow on the ground have the same colour in the shade and at dusk. Matches the sum in src/render/snow-material.ts.
 */
function worldAmbient(s: Shader) {
  if (!s.fragmentShader.includes('vec3 skyIrradiance(')) return;
  s.fragmentShader = s.fragmentShader.replace(
    '#include <aomap_fragment>',
    `#include <aomap_fragment>
    {
      float wCanopy;
      float wFar = farSun(skXz, 1.0, wCanopy);
      vec3 wN = normalize(normal*mat3(viewMatrix));
      float wOpen = 0.97;
      #ifdef KIT_SOLID
      // Lying snow has the slopes of the valley around it, as the terrain does with its sky-view factor.
      if (vKLayer==8) wOpen = 0.9;
      #endif
      vec3 wE = skyIrradiance(wN)*wOpen + mix(uBounceSky,uBounce,wFar)*PI*(1.0-wOpen*(0.5+0.5*wN.y));
      reflectedLight.indirectDiffuse = diffuseColor.rgb*(1.0-metalnessFactor)*RECIPROCAL_PI*wE;
      // The reflection map knows nothing of the shadow of the mountains.
      reflectedLight.indirectSpecular *= mix(0.55,1.0,wFar);
      #ifdef KIT_SOLID
      // Snow scatters inside the pack and hardly mirrors anything.
      reflectedLight.indirectSpecular *= 1.0-0.85*max(kitSnow, float(vKLayer==8));
      #endif
    }`,
  );
}

/** Runs the renderer's patch first, then adds our own shader hook on top of whatever it installed. */
export function hook(m: Material, key: string, fn: (s: Shader, r: WebGLRenderer) => void, patch?: Patch) {
  patch?.(m);
  const before = m.onBeforeCompile;
  const beforeKey = m.customProgramCacheKey;
  m.onBeforeCompile = (s, r) => {
    before.call(m, s, r);
    fn(s, r);
    worldAmbient(s);
  };
  m.customProgramCacheKey = () => `${beforeKey.call(m)}|${key}`;
}

/** Lets nets and the cloths on them thin out around the line from the eye to the skier. Call after the renderer's patch. */
export function thinInSight(m: Material): void {
  const before = m.onBeforeCompile;
  const key = m.customProgramCacheKey;
  m.onBeforeCompile = (s, r) => {
    before.call(m, s, r);
    s.uniforms.uSight = KIT.uSight;
    s.fragmentShader = s.fragmentShader.replace('#include <common>', '#include <common>\nuniform vec4 uSight;').replace(
      '#include <map_fragment>',
      `#include <map_fragment>
      if (uSight.w > 0.0){
        vec3 rel = -vViewPosition*mat3(viewMatrix);
        float k = dot(rel,uSight.xyz)/max(dot(uSight.xyz,uSight.xyz),1e-3);
        float aside = length(rel-uSight.xyz*k)/mix(0.45,1.3,clamp(k,0.0,1.0));
        float open = uSight.w*(1.0-smoothstep(0.65,1.3,aside))*(1.0-smoothstep(1.02,1.14,k));
        ${m.transparent ? 'diffuseColor.a *= 1.0-0.92*open;' : 'if (open > 0.03+0.97*fract(52.9829189*fract(dot(gl_FragCoord.xy,vec2(0.06711056,0.00583715))))) discard;'}
      }`,
    );
  };
  m.customProgramCacheKey = () => `${key.call(m)}|sight`;
}

const VERT_PARS = /* glsl */ `
attribute vec2 aUv;
attribute vec4 aCol;
attribute vec4 aMat;
varying vec2 vKUv;
varying vec4 vKCol;
varying vec4 vKMat;
varying vec3 vKPos;
varying vec3 vKNor;
flat varying int vKLayer;
#ifdef USE_INSTANCING
attribute vec4 iTint;
#endif
#ifdef KIT_FACADE
attribute vec2 aCell;
varying vec2 vKCell;
flat varying int vKStyle;
#endif
`;

const VERT = /* glsl */ `
{
  vKUv = aUv;
  float lay = aMat.x;
  float tinted = step(127.5, lay);
  vKLayer = int(lay - 128.0*tinted + 0.5);
  vKCol = vec4(aCol.rgb*aCol.rgb, aCol.a);
  #ifdef USE_INSTANCING
  vKCol.rgb = mix(vKCol.rgb, vKCol.rgb*iTint.rgb, tinted);
  // Top of a piste marker: orange on the right-hand side.
  if (aMat.z > 199.5 && aMat.z < 200.5) vKCol.rgb = mix(vKCol.rgb, vec3(0.86,0.13,0.004), step(0.5,iTint.w));
  // Clothes of the spectators: trousers and hats differ from the jacket.
  if (aMat.z > 200.5) {
    vec3 h = fract(iTint.w*vec3(7.13,13.7,29.1)+(aMat.z-200.0)*0.37);
    vec3 c = aMat.z < 201.5 ? mix(vec3(0.012,0.014,0.018), vec3(0.09,0.075,0.06), h.x*h.x)
      : h.y < 0.3 ? vec3(0.02) : h.y < 0.5 ? vec3(0.5,0.48,0.44) : h.y < 0.7 ? vec3(0.32,0.02,0.02) : h.y < 0.85 ? vec3(0.02,0.07,0.2) : vec3(0.5,0.26,0.02);
    vKCol.rgb = c*(0.7+0.6*h.z);
  }
  #endif
  vKMat = vec4(aMat.y/255.0, 0.0, 0.0, aMat.w/255.0);
  vec4 kp = vec4(transformed, 1.0);
  vec3 kn = objectNormal;
  #ifdef USE_INSTANCING
  kp = instanceMatrix*kp;
  kn = mat3(instanceMatrix)*kn;
  #endif
  vKPos = (modelMatrix*kp).xyz;
  vKNor = mat3(modelMatrix)*kn;
  #ifdef KIT_FACADE
  vKCell = aCell;
  vKStyle = int(aMat.z + 0.5);
  #endif
}
`;

const FRAG_PARS = /* glsl */ `
precision highp sampler2DArray;
uniform sampler2DArray tKitA, tKitN;
uniform float uNight;
uniform vec3 uLit;
varying vec2 vKUv;
varying vec4 vKCol;
varying vec4 vKMat;
varying vec3 vKPos;
varying vec3 vKNor;
flat varying int vKLayer;
const float KIT_TILE[${LAYERS}] = float[${LAYERS}](${TILE.map((t) => (1 / t).toFixed(5)).join(',')});
float kitRough, kitMetal, kitAo, kitSnow;
vec3 kitN, kitEmit;
float kh3(vec3 p){ p = fract(p*vec3(0.1031,0.1030,0.0973)); p += dot(p,p.yxz+33.33); return fract((p.x+p.y)*p.z); }
float kn3(vec3 p){
  vec3 i = floor(p), f = fract(p); f = f*f*(3.0-2.0*f);
  return mix(mix(mix(kh3(i),kh3(i+vec3(1,0,0)),f.x),mix(kh3(i+vec3(0,1,0)),kh3(i+vec3(1,1,0)),f.x),f.y),
             mix(mix(kh3(i+vec3(0,0,1)),kh3(i+vec3(1,0,1)),f.x),mix(kh3(i+vec3(0,1,1)),kh3(i+vec3(1,1,1)),f.x),f.y),f.z);
}
/** Shading-space normal from a tangent-space one, using the screen derivatives of the metric uv. */
vec3 kitBump(vec3 n, vec3 t){
  vec3 q0 = dFdx(-vViewPosition), q1 = dFdy(-vViewPosition);
  vec2 s0 = dFdx(vKUv), s1 = dFdy(vKUv);
  vec3 a = cross(q1,n), b = cross(n,q0);
  vec3 T = a*s0.x + b*s1.x, B = a*s0.y + b*s1.y;
  float d = max(dot(T,T), dot(B,B));
  if (d <= 0.0) return n;
  float k = inversesqrt(d);
  return normalize(T*k*t.x + B*k*t.y + n*t.z);
}
#ifdef KIT_FACADE
varying vec2 vKCell;
flat varying int vKStyle;
/** Coverage of a centred rectangle, antialiased with the pixel footprint. */
float kRect(vec2 p, vec2 h, vec2 w){
  vec2 d = clamp((h-abs(p))/w+0.5, 0.0, 1.0);
  return d.x*d.y;
}
float kBar(float x, float h, float w){ return clamp((h-abs(x))/w+0.5, 0.0, 1.0)*min(1.0, 2.0*h/w+0.2); }
#endif
`;

const FACADE = /* glsl */ `
#ifdef KIT_FACADE
if (vKStyle > 0) {
  vec2 cell = vec2(3.0,2.8), half_ = vec2(0.52,0.62), off = vec2(0.0,0.05);
  vec3 trim = vec3(0.62,0.6,0.56), frame = vec3(0.6,0.58,0.54);
  float trimW = 0.10, depth = 0.16, nx = 2.0, ny = 1.0;
  if (vKStyle==1) { trim = vec3(0.16,0.085,0.04); frame = vec3(0.13,0.065,0.03); ny = 2.0; }
  else if (vKStyle==3) { half_ = vec2(0.36,0.42); trim = vec3(0.36,0.2,0.09); frame = vec3(0.5,0.48,0.44); depth = 0.2; }
  else if (vKStyle==4) { half_ = vec2(1.44,1.28); off = vec2(0.0); trim = frame = vec3(0.045,0.05,0.055); trimW = 0.0; depth = 0.05; nx = 2.0; }
  else if (vKStyle==5) { half_ = vec2(1.0,1.12); off = vec2(0.0,-0.2); trim = vec3(0.12,0.065,0.03); frame = trim; nx = 2.0; depth = 0.2; }
  else if (vKStyle==6) { half_ = vec2(0.3,0.95); off = vec2(0.0,0.0); nx = 1.0; ny = 3.0; trim = vec3(0.5,0.48,0.44); depth = 0.3; }
  vec2 id = floor(vKCell);
  vec2 p = (vKCell-id-0.5)*cell-off;
  vec2 w = max(fwidth(vKCell)*cell, vec2(1e-3));
  float opening = kRect(p, half_, w);
  float outer = trimW>0.0 ? kRect(p, half_+trimW, w) : opening;
  vec3 V = normalize(vViewPosition);
  vec3 N = normalize(vNormal);
  vec3 up = normalize((viewMatrix*vec4(0.0,1.0,0.0,0.0)).xyz);
  vec3 R = normalize(cross(up,N));
  float vn = max(dot(V,N),0.12);
  // The pane sits behind the wall face: shift the lookup along the view ray.
  vec2 q = p-vec2(dot(V,R),dot(V,cross(N,R)))/vn*depth;
  float pane = kRect(q, half_, w)*opening;
  float glass = kRect(q, half_-0.06, w)*opening;
  float shut = 0.0;
  if (vKStyle==2) {
    float hb = kh3(vec3(floor(vKCell.x/60.0), floor(vKCell.y/16.0), 5.3));
    vec2 sp = vec2(abs(p.x)-half_.x-trimW-0.27, p.y);
    shut = step(0.32,hb)*kRect(sp, vec2(0.25,half_.y+0.04), w);
    vec3 sc = hb<0.55 ? vec3(0.03,0.085,0.045) : hb<0.8 ? vec3(0.13,0.055,0.022) : vec3(0.2,0.022,0.016);
    float lv = mix(0.5, 0.5+0.5*sin(sp.y*95.0), clamp(0.02/w.y,0.0,1.0));
    float rim = 1.0-kRect(sp, vec2(0.19,half_.y-0.03), w);
    trim = mix(trim, sc*mix(0.62+0.5*lv,1.0,rim), shut);
    // Soft shadow line that lifts the shutter off the wall.
    kitAo *= 1.0-0.35*kRect(sp-vec2(0.0,-0.03), vec2(0.29,half_.y+0.08), w)*step(0.32,hb)*(1.0-shut);
    outer = max(outer, shut);
  }
  vec2 g = (q/(half_-0.06)*0.5+0.5)*vec2(nx,ny);
  vec2 gw = w*vec2(nx,ny)/(2.0*half_);
  vec2 gf = fract(g)-0.5;
  vec2 bar = 0.5-abs(gf);
  vec2 bw = vec2(0.035)*vec2(nx,ny)/(2.0*half_);
  float mull = max(nx>1.0?1.0-clamp((bar.x-bw.x)/gw.x+0.5,0.0,1.0):0.0, ny>1.0?1.0-clamp((bar.y-bw.y)/gw.y+0.5,0.0,1.0):0.0);
  glass *= 1.0-mull;
  float h = kh3(vec3(id, 0.37)), h2 = kh3(vec3(id.yx+7.0, 1.71));
  float curt = vKStyle==4 ? 0.0 : smoothstep(0.35,0.75,abs(q.x)/half_.x+0.35*(h2-0.5))*step(0.25,h);
  curt *= 0.75+0.25*sin(q.x*55.0)*clamp(0.03/w.x,0.0,1.0);
  vec3 wall = diffuseColor.rgb;
  diffuseColor.rgb = mix(diffuseColor.rgb, trim*(0.85+0.3*kitN.x), outer);
  diffuseColor.rgb = mix(diffuseColor.rgb, wall*0.55, opening);
  diffuseColor.rgb = mix(diffuseColor.rgb, frame, pane);
  vec3 inside = mix(vec3(0.012,0.014,0.017), vec3(0.42,0.4,0.36)*0.35, curt);
  diffuseColor.rgb = mix(diffuseColor.rgb, inside, glass);
  kitRough = mix(kitRough, 0.6, outer);
  kitRough = mix(kitRough, 0.06, glass);
  kitMetal *= 1.0-outer;
  kitN = mix(kitN, vec3(0.0,0.0,1.0), outer);
  kitN = normalize(mix(kitN, vec3((h-0.5)*0.03,(h2-0.5)*0.03,1.0), glass));
  // Shade at the lintel and the side the pane hides behind.
  kitAo *= 1.0-0.45*(opening-glass)-0.35*opening*smoothstep(0.35,0.0,half_.y-p.y);
  float on = step(1.0-uNight*(vKStyle==4?0.95:0.6), h);
  kitEmit += uLit*(glass*on*uNight*mix(1.0,0.55,curt)*(0.55+0.65*h2)*mix(1.15,0.8,g.y/ny));
  // Snow that settled on the sill.
  float sill = smoothstep(0.085,0.05,p.y+half_.y-0.035*kn3(vec3(p.x*7.0,id*3.1)))*opening*step(0.5,trimW*10.0);
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.84,0.85,0.86), sill);
  kitRough = mix(kitRough, 0.8, sill);
  kitAo = mix(kitAo, 1.0, sill);
}
#endif
`;

const FRAG = /* glsl */ `
{
  float lay = float(vKLayer);
  vec2 tc = vec2(vKUv.x,-vKUv.y)*KIT_TILE[vKLayer];
  vec3 kn = texture(tKitN, vec3(tc,lay)).rgb;
  diffuseColor.rgb = texture(tKitA, vec3(tc,lay)).rgb*2.0*vKCol.rgb;
  if (vKLayer==8) {
    // Snow: two turned scales instead of a visible tile, fading to an even cover far away.
    vec2 t2 = vec2(tc.x*0.29-tc.y*0.17, tc.x*0.17+tc.y*0.29);
    float keep = clamp(26.0/length(vViewPosition),0.0,1.0);
    kn = mix(vec3(0.5,0.5,kn.z), mix(kn, texture(tKitN, vec3(t2,lay)).rgb, 0.6), keep);
    diffuseColor.rgb = vKCol.rgb;
  }
  kitN = vec3(kn.xy*2.0-1.0, 0.0);
  kitN.z = sqrt(max(0.05,1.0-dot(kitN.xy,kitN.xy)));
  kitRough = kn.z;
  kitMetal = vKMat.x;
  kitAo = vKCol.a;
  kitEmit = vec3(0.0);
  float near_ = clamp(60.0/length(vViewPosition),0.0,1.0);
  float n1 = kn3(vKPos*1.7);
  // Weather streaks and dust that break up large even surfaces.
  diffuseColor.rgb *= 0.9+0.2*mix(0.5,n1*0.6+0.4*kn3(vKPos*vec3(6.0,0.8,6.0)),near_);
  ${FACADE}
  kitSnow = 0.0;
  if (vKMat.w > 0.01) {
    float up = normalize(vKNor).y;
    float n2 = n1*0.6+0.4*mix(0.5,kn3(vKPos*11.0),near_);
    kitSnow = smoothstep(0.0,0.16,up-(1.2-vKMat.w)+(n2-0.5)*0.75)*step(0.2,up);
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.87,0.875,0.88), kitSnow);
    kitRough = mix(kitRough, 0.8, kitSnow);
    kitMetal *= 1.0-kitSnow;
    kitN = normalize(mix(kitN, vec3((n2-0.5)*0.4,(n1-0.5)*0.4,1.0), kitSnow));
  }
}
`;

function kitShader(s: Shader) {
  Object.assign(s.uniforms, KIT as unknown as Record<string, IUniform>);
  s.vertexShader = s.vertexShader
    .replace('#include <common>', `#include <common>\n${VERT_PARS}`)
    .replace('#include <project_vertex>', `#include <project_vertex>\n${VERT}`);
  s.fragmentShader = s.fragmentShader
    .replace('#include <clipping_planes_pars_fragment>', `#include <clipping_planes_pars_fragment>\n${FRAG_PARS}`)
    .replace('#include <map_fragment>', FRAG)
    .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = kitRough;')
    .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = kitMetal;')
    .replace('#include <normal_fragment_maps>', 'normal = kitBump(normal, kitN);')
    .replace('#include <emissivemap_fragment>', 'totalEmissiveRadiance += kitEmit;')
    .replace(
      '#include <aomap_fragment>',
      '#include <aomap_fragment>\nreflectedLight.indirectDiffuse *= kitAo;\nreflectedLight.indirectSpecular *= mix(1.0,kitAo,0.8);',
    );
}

const WORN = new WeakMap<Material, Material | Material[]>();

/**
 * What instances wear in place of `m`. three builds the key of a program anew at every change of one material between
 * single and instanced meshes and between the two sides of glass, so each of them has its own.
 */
export const forInstances = (m: Material): Material | Material[] => WORN.get(m) ?? m;

function wear<T extends Material>(m: T, inst: Material | Material[]): T {
  WORN.set(m, inst);
  m.addEventListener('dispose', () => {
    for (const k of Array.isArray(inst) ? inst : [inst]) k.dispose();
  });
  return m;
}

/** One material for everything solid; surface and colour come from the vertices. */
export function solidMaterial(patch?: Patch, facade = false): MeshStandardMaterial {
  void loadKit();
  const make = () => {
    const m = new MeshStandardMaterial({ side: FrontSide });
    m.name = facade ? 'kit-facade' : 'kit';
    m.defines = { ...m.defines, KIT_SOLID: '', ...(facade ? { KIT_FACADE: '' } : {}) };
    hook(m, facade ? 'kit-facade' : 'kit', kitShader, patch);
    return m;
  };
  return wear(make(), make());
}

/** Tinted safety glass: clear when looked through, mirror-like at grazing angles. Its far side is drawn before the near one. */
export function glassMaterial(patch?: Patch): MeshStandardMaterial {
  return wear(glass(DoubleSide, patch), [glass(BackSide, patch), glass(FrontSide, patch)]);
}

function glass(side: Side, patch?: Patch): MeshStandardMaterial {
  const m = new MeshStandardMaterial({
    color: new Color(0x10181c),
    roughness: 0.06,
    metalness: 0,
    transparent: true,
    opacity: 0.3,
    depthWrite: false,
    side,
  });
  m.name = 'kit-glass';
  hook(
    m,
    'kit-glass',
    (s) => {
      s.vertexShader = s.vertexShader
        .replace('#include <common>', '#include <common>\n#ifdef USE_INSTANCING\nattribute vec4 iTint;\nvarying vec3 vGTint;\n#endif')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\n#ifdef USE_INSTANCING\nvGTint = iTint.rgb;\n#endif');
      s.fragmentShader = s.fragmentShader
        .replace('#include <common>', '#include <common>\n#ifdef USE_INSTANCING\nvarying vec3 vGTint;\n#endif')
        .replace('#include <map_fragment>', '#ifdef USE_INSTANCING\ndiffuseColor.rgb = vGTint;\n#endif')
        .replace(
          '#include <lights_physical_fragment>',
          `{ float f = 1.0-abs(dot(normal,normalize(vViewPosition))); diffuseColor.a = mix(diffuseColor.a,0.92,f*f*f*f); }
           #include <lights_physical_fragment>`,
        );
    },
    patch,
  );
  return m;
}

/** Ropes and cables: strips that turn to the camera, never thinner than a pixel, fading instead of flickering. */
export function ropeMaterial(patch?: Patch): MeshStandardMaterial {
  const m = new MeshStandardMaterial({ color: 0x3b3e40, roughness: 0.5, metalness: 0.55, transparent: true, side: DoubleSide, forceSinglePass: true });
  m.name = 'kit-rope';
  hook(
    m,
    'kit-rope',
    (s) => {
      s.uniforms.uKitPix = KIT.uKitPix;
      s.vertexShader = s.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
           attribute vec3 aDir;
           attribute vec3 aSide;
           uniform float uKitPix;
           varying vec3 vRope;
           varying vec3 vRopeU, vRopeV;`,
        )
        .replace(
          '#include <begin_vertex>',
          `vec3 transformed = position;
           {
             vec3 wp = (modelMatrix*vec4(position,1.0)).xyz;
             vec3 toCam = cameraPosition-wp;
             float dist = length(toCam);
             vec3 u = cross(aDir,toCam);
             float ul = length(u);
             u = ul>1e-4 ? u/ul : vec3(0.0,1.0,0.0);
             float r = max(aSide.y, 0.6*uKitPix*dist);
             transformed += u*aSide.x*r;
             vRope = vec3(aSide.x, min(1.0,aSide.y/r), aSide.z);
             vRopeU = (viewMatrix*vec4(u,0.0)).xyz;
             vRopeV = (viewMatrix*vec4(normalize(cross(u,aDir)),0.0)).xyz;
           }`,
        );
      s.fragmentShader = s.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vRope;\nvarying vec3 vRopeU, vRopeV;')
        .replace(
          '#include <normal_fragment_maps>',
          `{
             float c = clamp(vRope.x,-1.0,1.0);
             vec3 v = dot(vRopeV,vViewPosition)<0.0 ? -vRopeV : vRopeV;
             float lay = sin((vRope.z*38.0+asin(c)*1.6)*3.14159);
             normal = normalize(vRopeU*(c+0.0*lay)+v*sqrt(max(0.02,1.0-c*c)));
             diffuseColor.rgb *= mix(1.0,0.8+0.35*lay,step(0.999,vRope.y));
             diffuseColor.a = pow(vRope.y,0.8);
           }`,
        );
    },
    patch,
  );
  return m;
}
