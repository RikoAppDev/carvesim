import { Color, DataTexture, FloatType, MeshPhysicalMaterial, MeshStandardMaterial, NearestFilter, RGBAFormat, Vector2, type IUniform, type Material, type Texture } from 'three';
import { DRAPE } from './drape';
import { getModel } from './model';
import { PALETTE, Z, fillPalette } from './outfits';

type Shader = { uniforms: Record<string, IUniform>; vertexShader: string; fragmentShader: string };

/** Snow stuck to boots and lower legs, 0..1; bind-pose height of the boot sole. */
export interface Snowy {
  snow: IUniform<number>;
  sole: IUniform<number>;
}

const FRAG_COMMON = /* glsl */ `
flat varying float vZone;
varying float vAo;
varying vec3 vBind;
varying vec3 vBindN;
uniform float uSnow;
uniform float uSole;
float kHash(vec3 p) { p = fract(p * 0.3183099 + vec3(0.71, 0.113, 0.419)); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float kNoise(vec3 x) {
  vec3 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(kHash(i), kHash(i + vec3(1,0,0)), f.x), mix(kHash(i + vec3(0,1,0)), kHash(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(kHash(i + vec3(0,0,1)), kHash(i + vec3(1,0,1)), f.x), mix(kHash(i + vec3(0,1,1)), kHash(i + vec3(1,1,1)), f.x), f.y), f.z);
}
float kSnow(float ledge, vec2 gain) {
  float h = vBind.y - uSole;
  float n = 0.62 * kNoise(vBind * 70.0) + 0.38 * kNoise(vBind * 210.0);
  float low = 1.0 - smoothstep(0.02, 0.46, h);
  float a = n * 0.62 + (low * gain.x + ledge * gain.y) * uSnow;
  return (0.30 * smoothstep(0.44, 0.74, a) + 0.70 * smoothstep(0.64, 0.80, a)) * step(0.001, uSnow);
}
`;

const PALETTE_UNIFORM = /* glsl */ `
uniform vec4 uPal[${PALETTE}];
uniform vec2 uMat[${PALETTE}];
vec4 kPal(int z) { return uPal[z]; }
vec2 kMat(int z) { return uMat[z]; }
`;
const PALETTE_TEXTURE = /* glsl */ `
uniform sampler2D tPal;
flat varying float vOutfit;
vec4 kPal(int z) { return texelFetch(tPal, ivec2(z, int(vOutfit) * 2), 0); }
vec2 kMat(int z) { return texelFetch(tPal, ivec2(z, int(vOutfit) * 2 + 1), 0).xy; }
`;

/**
 * Bilinear lookup of palette indices. Magnified, the stored distances to the neighbouring panel give a contour
 * finer than the texels; minified, the colours of four texels are blended.
 */
const ZONE_FETCH = /* glsl */ `
uniform sampler2D tZones;
void kZones(vec2 uv, out vec4 col, out vec2 mat) {
  vec2 px = uv * vec2(textureSize(tZones, 0));
  vec2 dx = dFdx(px), dy = dFdy(px);
  // level from the area of the footprint: along the long axis alone, cloth seen at an angle would lose its panel edges
  float rl = max(dot(dx, dx), dot(dy, dy)), rho = max(abs(dx.x * dy.y - dx.y * dy.x), rl / 6.0);
  int lod = int(clamp(0.5 * log2(max(rho, 1e-6)) + 0.2, 0.0, 7.0));
  ivec2 size = textureSize(tZones, lod);
  vec2 p = uv * vec2(size) - 0.5;
  ivec2 i = ivec2(floor(p));
  vec2 f = fract(p);
  dx /= float(1 << lod);
  dy /= float(1 << lod);
  ivec2 hi = size - 1;
  ivec2 ta = ivec2(texelFetch(tZones, clamp(i, ivec2(0), hi), lod).rg * 255.0 + 0.5);
  ivec2 tb = ivec2(texelFetch(tZones, clamp(i + ivec2(1, 0), ivec2(0), hi), lod).rg * 255.0 + 0.5);
  ivec2 tc = ivec2(texelFetch(tZones, clamp(i + ivec2(0, 1), ivec2(0), hi), lod).rg * 255.0 + 0.5);
  ivec2 td = ivec2(texelFetch(tZones, clamp(i + ivec2(1, 1), ivec2(0), hi), lod).rg * 255.0 + 0.5);
  int a = ta.x, b = tb.x, c = tc.x, d = td.x;
  if (a == b && b == c && c == d) { col = kPal(a); mat = kMat(a); return; }
  {
    vec2 r = f;
    ivec2 t = r.y < 0.5 ? (r.x < 0.5 ? ta : tb) : (r.x < 0.5 ? tc : td);
    int A = t.x, B = a != A ? a : b != A ? b : c != A ? c : d;
    if ((a == A || a == B) && (b == A || b == B) && (c == A || c == B) && (d == A || d == B)) {
      vec4 q = vec4(ta.y & 15, tb.y & 15, tc.y & 15, td.y & 15) + 0.5;
      q *= vec4(a == A ? 1 : -1, b == A ? 1 : -1, c == A ? 1 : -1, d == A ? 1 : -1);
      vec2 e = mix(q.xz, q.yw, r.x);
      vec2 grad = vec2(mix(q.y - q.x, q.w - q.z, r.y), e.y - e.x);
      float k = clamp(mix(e.x, e.y, r.y) / max(abs(dot(grad, dx)) + abs(dot(grad, dy)), 1e-4) + 0.5, 0.0, 1.0);
      col = mix(kPal(B), kPal(A), k);
      mat = mix(kMat(B), kMat(A), k);
      return;
    }
  }
  vec4 w = vec4((1.0 - f.x) * (1.0 - f.y), f.x * (1.0 - f.y), (1.0 - f.x) * f.y, f.x * f.y);
  w *= vec4(ta.y & 15, tb.y & 15, tc.y & 15, td.y & 15) + 0.5;
  w /= w.x + w.y + w.z + w.w;
  col = kPal(a) * w.x + kPal(b) * w.y + kPal(c) * w.z + kPal(d) * w.w;
  mat = kMat(a) * w.x + kMat(b) * w.y + kMat(c) * w.z + kMat(d) * w.w;
}
`;

/** Folds of the jacket on the side the trunk bends to: height in metres over the modelled surface. */
const FOLDS = /* glsl */ `
uniform vec2 uBend;
float kFolds(vec3 p) {
  float side = smoothstep(0.02, 0.15, p.x * sign(uBend.x)) * smoothstep(0.05, 0.30, abs(uBend.x));
  float belly = (1.0 - smoothstep(-0.10, 0.02, p.z)) * smoothstep(0.25, 0.75, uBend.y) * 0.7;
  float a = max(side, belly) * smoothstep(0.90, 0.97, p.y) * (1.0 - smoothstep(1.12, 1.24, p.y));
  float w = p.y * 150.0 + 1.7 * sin(p.x * 17.0 + p.z * 9.0) + 1.1 * sin(p.z * 31.0 - p.x * 12.0);
  float s = 0.5 + 0.5 * sin(w);
  return a * (0.0065 * s * s + 0.004);
}
`;

export type Surface = 'cloth' | 'gear' | 'ski' | 'face' | 'bib' | 'crowd' | 'crowdFar';

const SKIN_VERTEX_CROWD = /* glsl */ `
attribute float aRow;
attribute vec4 skinIndex;
attribute vec4 skinWeight;
uniform highp sampler2D tBones;
flat varying float vOutfit;
mat4 kBones() {
  int y = int(aRow);
  vec4 r0 = vec4(0.0), r1 = vec4(0.0), r2 = vec4(0.0);
  for (int k = 0; k < INFLUENCES; k++) {
    int x = int(skinIndex[k]) * 3;
    float w = skinWeight[k];
    r0 += texelFetch(tBones, ivec2(x, y), 0) * w;
    r1 += texelFetch(tBones, ivec2(x + 1, y), 0) * w;
    r2 += texelFetch(tBones, ivec2(x + 2, y), 0) * w;
  }
  vec4 o = texelFetch(tBones, ivec2(textureSize(tBones, 0).x - 1, y), 0);
  float n = INFLUENCES > 2 ? 1.0 : max(skinWeight.x + skinWeight.y, 1e-3);
  r0 /= n; r1 /= n; r2 /= n;
  return mat4(vec4(r0.x, r1.x, r2.x, 0.0), vec4(r0.y, r1.y, r2.y, 0.0), vec4(r0.z, r1.z, r2.z, 0.0), vec4(r0.w + o.x, r1.w + o.y, r2.w + o.z, 1.0));
}
`;

const BONE_CROWD = /* glsl */ `
mat4 kBone(int b) {
  int x = b * 3, y = int(aRow);
  vec4 r0 = texelFetch(tBones, ivec2(x, y), 0), r1 = texelFetch(tBones, ivec2(x + 1, y), 0), r2 = texelFetch(tBones, ivec2(x + 2, y), 0);
  vec4 o = texelFetch(tBones, ivec2(textureSize(tBones, 0).x - 1, y), 0);
  return mat4(vec4(r0.x, r1.x, r2.x, 0.0), vec4(r0.y, r1.y, r2.y, 0.0), vec4(r0.z, r1.z, r2.z, 0.0), vec4(r0.w + o.x, r1.w + o.y, r2.w + o.z, 1.0));
}
`;

export function crowdVertex(shader: { vertexShader: string }, influences: number, varyings: boolean): void {
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', `#include <common>\n#define INFLUENCES ${influences}\n${SKIN_VERTEX_CROWD}`)
    .replace('void main() {', 'void main() {\nmat4 kSk = kBones();')
    .replace('#include <begin_vertex>', `vec3 transformed = (kSk * vec4(position, 1.0)).xyz;${
      varyings ? '' : '\nvOutfit = 0.0;'}`)
    .replace('#include <beginnormal_vertex>', 'vec3 objectNormal = mat3(kSk) * normal;');
}

/** Replaces colour, roughness, normal detail and occlusion of a standard or physical material by palette lookups. */
function dress(material: Material, kind: Surface, u: Record<string, IUniform>): void {
  const crowd = kind === 'crowd' || kind === 'crowdFar';
  const atlas = kind === 'cloth' || kind === 'crowd';
  material.onBeforeCompile = (s) => {
    const shader = s as unknown as Shader;
    Object.assign(shader.uniforms, u);
    if (crowd) crowdVertex(shader, kind === 'crowdFar' ? 2 : 4, true);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec4 aAux;\nflat varying float vZone;\nvarying float vAo;\nvarying vec3 vBind;\nvarying vec3 vBindN;')
      .replace('#include <uv_vertex>', `#include <uv_vertex>\nvZone = aAux.x;\nvAo = aAux.y / 255.0;\nvBind = position;\nvBindN = normal;${
        crowd ? '\nvOutfit = texelFetch(tBones, ivec2(textureSize(tBones, 0).x - 1, int(aRow)), 0).w;' : ''}`);
    if (kind === 'crowd') {
      shader.vertexShader = shader.vertexShader
        .replace('void main() {', `${BONE_CROWD}${DRAPE}\nvoid main() {`)
        .replace('#include <morphnormal_vertex>', 'if (aAux.z > 0.0) kDrape((kSk * vec4(position, 1.0)).xyz, objectNormal);')
        .replace('#include <morphtarget_vertex>', 'transformed += kPush;');
    } else if (kind === 'cloth') {
      shader.vertexShader = shader.vertexShader
        .replace('void main() {', `mat4 kBone(int b) { return getBoneMatrix(float(b)); }\n${DRAPE}${FOLDS}\nvoid main() {\nvec3 kAt = position;`)
        .replace('#include <skinnormal_vertex>', `#include <skinnormal_vertex>
          vTrunk = (aAux.z > 0.0 || aAux.w < 255.0) && position.y > 0.88 ? 1.0 : 0.0;
          if (vTrunk > 0.0) kAt += normal * kFolds(position);
          if (aAux.z > 0.0) kDrape((skinMatrix * vec4(position, 1.0)).xyz, objectNormal);`)
        .replace('#include <begin_vertex>', 'vec3 transformed = kAt;')
        .replace('#include <skinning_vertex>', '#include <skinning_vertex>\ntransformed += kPush;')
        .replace('varying vec3 vBindN;', 'varying vec3 vBindN;\nvarying float vTrunk;');
    }
    let colour = '';
    if (atlas) colour = 'if (vZone > 254.0) kZones(vNormalMapUv, kCol, kMt); else { kCol = kPal(int(vZone)); kMt = kMat(int(vZone)); }';
    else if (kind === 'face' || kind === 'bib') colour = 'kCol = vec4(diffuseColor.rgb, roughness); kMt = vec2(0.0);';
    else if (kind === 'ski') colour = `kCol = kPal(int(vZone)); kMt = kMat(int(vZone)); if (vZone == ${Z.skiTop}.0) kCol.rgb = texture2D(map, vMapUv).rgb;`;
    else colour = 'kCol = kPal(int(vZone)); kMt = kMat(int(vZone));';
    const detail = atlas
      ? /* glsl */ `
        vec3 kN = vZone > 254.0 ? texture2D(normalMap, vNormalMapUv).xyz : vec3(0.5, 0.5, 1.0);
        float kAo = kN.z * vAo;
        vec3 kT = vec3(kN.xy * 2.0 - 1.0, 0.0);
        ${kind === 'cloth' ? `vec3 kW = texture2D(tWeave, vNormalMapUv * 150.0).xyz;
        float kPlain = 1.0 - smoothstep(0.86, 0.90, kCol.a);
        kT.xy += (kW.xy * 2.0 - 1.0) * mix(0.10, 0.34, kPlain);` : ''}
        kT.z = sqrt(max(0.02, 1.0 - dot(kT.xy, kT.xy)));
        normal = normalize(tbn * kT);
        ${kind === 'cloth' ? `if (vTrunk > 0.5) {
          float kH = kFolds(vBind);
          vec3 kX = dFdx(vViewPosition), kY = dFdy(vViewPosition), k1 = cross(normal, kY), k2 = cross(kX, normal);
          float kD = dot(kX, k1);
          normal = normalize(abs(kD) * normal + sign(kD) * (dFdx(kH) * k1 + dFdy(kH) * k2) * -1.0);
        }` : ''}`
      : 'float kAo = vAo;';
    /* Nobody stands in the eye of the camera: a body fades as a whole, and what is left of it does so close to the eye. */
    if (kind === 'crowd')
      shader.fragmentShader = shader.fragmentShader.replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>
        float kGone = max(fract(vOutfit) / 0.99, 1.0 - smoothstep(0.46, 0.75, length(vViewPosition)));
        if (kGone > 0.02 + 0.96 * fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))))) discard;`);
    const snowUp = kind === 'cloth' ? '0.0' : 'smoothstep(0.35, 0.9, vBindN.y)';
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${FRAG_COMMON}\n${crowd ? PALETTE_TEXTURE : PALETTE_UNIFORM}\n${atlas ? ZONE_FETCH : ''}\n${
        kind === 'cloth' ? `uniform sampler2D tWeave;\nvarying float vTrunk;\n${FOLDS}` : ''}`)
      .replace('#include <color_fragment>', /* glsl */ `
        vec4 kCol; vec2 kMt;
        ${colour}
        diffuseColor.rgb = kCol.rgb;
        ${kind === 'cloth' ? 'diffuseColor.rgb *= 0.93 + 0.14 * kNoise(vBind * 13.0);' : ''}
        ${kind === 'gear' || kind === 'ski' ? 'kCol.a = clamp(kCol.a + (kNoise(vBind * 60.0) - 0.5) * 0.10, 0.03, 1.0);' : ''}`)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = kCol.a;')
      .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = kMt.x;')
      .replace('#include <normal_fragment_maps>', /* glsl */ `
        ${detail}
        ${kind === 'face' || kind === 'crowdFar' ? '' : `
        float kS = kSnow(${snowUp}, ${kind === 'ski' ? 'vec2(0.17, 0.10)' : kind === 'gear' ? 'vec2(0.30, 0.18)' : 'vec2(0.28, 0.20)'});
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.86, 0.89, 0.93), kS);
        roughnessFactor = mix(roughnessFactor, 0.85, kS); metalnessFactor *= 1.0 - kS;`}
        ${kind === 'cloth' ? 'diffuseColor.rgb *= mix(0.72, 1.0, kAo) * mix(1.0, kW.z * 1.18, 0.35 * kPlain);' : ''}`)
      .replace('#include <lights_physical_fragment>', `#include <lights_physical_fragment>
        #ifdef USE_CLEARCOAT
          material.clearcoat *= kMt.y${kind === 'face' || kind === 'bib' ? '' : ' * (1.0 - kS)'};
        #endif`)
      .replace('#include <aomap_fragment>', /* glsl */ `
        reflectedLight.indirectDiffuse *= kAo;
        reflectedLight.directDiffuse *= mix(0.8, 1.0, kAo);
        reflectedLight.indirectSpecular *= kAo * kAo;
        reflectedLight.directSpecular *= mix(0.4, 1.0, kAo);
        #ifdef USE_SHEEN
          sheenSpecularIndirect *= kAo;
        #endif
        #ifdef USE_CLEARCOAT
          clearcoatSpecularIndirect *= kAo;
        #endif`);
  };
  material.customProgramCacheKey = () => `skier-${kind}`;
}

/** Adds the contrast of a ski slope to the reflection: snow below the horizon, ridge line, darker sky above. */
function mirror(material: Material): void {
  material.onBeforeCompile = (s) => {
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', `#include <common>\nvec3 kRefl;`)
      .replace('#include <lights_physical_fragment>', /* glsl */ `#include <lights_physical_fragment>
        kRefl = normalize(reflect(-normalize(vViewPosition), normal) * mat3(viewMatrix));
        float kAz = atan(kRefl.x, kRefl.z);
        float kRidge = -0.08 + 0.06 * sin(kAz * 3.0 + 0.7) + 0.035 * sin(kAz * 7.0) + 0.018 * sin(kAz * 19.0 + 1.3);
        float kSky = smoothstep(-0.02, 0.02, kRefl.y - kRidge), kHill = smoothstep(-0.20, -0.15, kRefl.y) * (1.0 - kSky);
        vec3 kTone = mix(vec3(mix(0.62, 1.2, smoothstep(-0.7, -0.15, kRefl.y))), vec3(0.42, 0.46, 0.52) * (0.55 + 0.45 * sin(kAz * 31.0 + kRefl.y * 70.0)), kHill * 0.8);
        kTone = mix(kTone, mix(vec3(0.62, 0.68, 0.80), vec3(0.20, 0.26, 0.42), smoothstep(0.0, 0.8, kRefl.y)), kSky);
        material.specularColorBlended *= kTone;
        #ifdef USE_IRIDESCENCE
          material.iridescenceFresnel *= kTone;
        #endif`);
  };
  material.customProgramCacheKey = () => 'skier-lens';
}

export interface AvatarMaterials {
  cloth: MeshPhysicalMaterial;
  gear: MeshPhysicalMaterial;
  ski: MeshPhysicalMaterial;
  face: MeshPhysicalMaterial;
  lens: MeshPhysicalMaterial;
  bib: MeshPhysicalMaterial | null;
  snow: IUniform<number>;
  /** Bend of the trunk to the right and forward; folds the jacket. */
  bend: Vector2;
}

export function avatarMaterials(outfit: number, race: boolean, sole: number, skiMap: Texture, bibMap: Texture | null): AvatarMaterials {
  const m = getModel();
  const pal = new Float32Array(PALETTE * 4), mat = new Float32Array(PALETTE * 2);
  fillPalette(outfit, race, pal, mat);
  const snow: IUniform<number> = { value: 0.35 };
  const u: Record<string, IUniform> = { uPal: { value: pal }, uMat: { value: mat }, uSnow: snow, uSole: { value: sole } };
  const bend = new Vector2();
  const cloth = new MeshPhysicalMaterial({ normalMap: m.normal, sheen: race ? 0.25 : 0.55, sheenRoughness: 0.45, sheenColor: new Color(0.16, 0.165, 0.18) });
  dress(cloth, 'cloth', { ...u, tZones: { value: m.zones }, tWeave: { value: m.weave }, uBend: { value: bend } });
  const gear = new MeshPhysicalMaterial({ clearcoat: 1, clearcoatRoughness: 0.12 });
  dress(gear, 'gear', u);
  const ski = new MeshPhysicalMaterial({ map: skiMap, clearcoat: 1, clearcoatRoughness: 0.08 });
  dress(ski, 'ski', u);
  const face = new MeshPhysicalMaterial({ map: m.face, roughness: 0.52, sheen: 0.25, sheenRoughness: 0.6, sheenColor: new Color(0.35, 0.12, 0.07) });
  dress(face, 'face', u);
  const z = Z.lens * 4;
  const lens = new MeshPhysicalMaterial({
    color: new Color(pal[z], pal[z + 1], pal[z + 2]), metalness: 0.92, roughness: 0.06, iridescence: 0.55, iridescenceIOR: 1.6,
    iridescenceThicknessMinimum: 260, iridescenceThicknessMaximum: 420, clearcoat: 1, clearcoatRoughness: 0.03, envMapIntensity: 1.25,
  });
  mirror(lens);
  let bib: MeshPhysicalMaterial | null = null;
  if (bibMap) {
    bib = new MeshPhysicalMaterial({ map: bibMap, roughness: 0.66, sheen: 0.3, sheenRoughness: 0.5, sheenColor: new Color(0.12, 0.12, 0.12) });
    dress(bib, 'bib', u);
  }
  return { cloth, gear, ski, face, lens, bib, snow, bend };
}

/** Palettes of all crowd outfits: two rows (colour + roughness, metalness + coat) per outfit. */
export function crowdPalette(count: number): DataTexture {
  const data = new Float32Array(PALETTE * count * 2 * 4);
  const pal = new Float32Array(PALETTE * 4), mat = new Float32Array(PALETTE * 2);
  for (let i = 0; i < count; i++) {
    fillPalette(i, false, pal, mat);
    data.set(pal, i * 2 * PALETTE * 4);
    for (let z = 0; z < PALETTE; z++) data.set([mat[z * 2], mat[z * 2 + 1]], ((i * 2 + 1) * PALETTE + z) * 4);
  }
  const t = new DataTexture(data, PALETTE, count * 2, RGBAFormat, FloatType);
  t.minFilter = t.magFilter = NearestFilter;
  t.needsUpdate = true;
  return t;
}

export function crowdMaterial(near: boolean, bones: Texture, palette: Texture, sole: number): MeshStandardMaterial {
  const m = getModel();
  const mat = new MeshStandardMaterial(near ? { normalMap: m.normal } : {});
  dress(mat, near ? 'crowd' : 'crowdFar', {
    tBones: { value: bones }, tPal: { value: palette }, tZones: { value: m.zones }, uSnow: { value: 0.4 }, uSole: { value: sole },
  });
  return mat;
}
