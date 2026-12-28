import { ShaderChunk, type IUniform, type Material, type Object3D } from 'three';
import { COMMON_GLSL, LEAN, SHADOW_GLSL, SHADOW_LAYER } from './shared';

let shared: Record<string, IUniform> | null = null;

/** Called by the renderer: the uniforms every patched material refers to. */
export function bindSharedUniforms(u: Record<string, IUniform>): void {
  shared = u;
}

/** Change of the light from sky and ground on a surface with the normal n when the ground around lies in the shade. */
const BOUNCE_GLSL = /* glsl */ `
vec3 shadedBounce(vec3 n, float shade){
  float down = 0.5-0.5*n.y;
  vec3 sky = skyIrradiance(vec3(n.x,abs(n.y),n.z))*(1.0-down);
  return (sky+uBounceSky*PI*down)/(sky+uBounce*PI*down+1e-6)*shade+(1.0-shade);
}`;

export interface PatchOptions {
  /** Height above the snow used for the mountain and forest shadow, metres. */
  above?: number;
  /** Snow that settles on surfaces facing up, 0..1. */
  snowCover?: number;
}

const patched = new WeakSet<Material>();

/**
 * Makes a MeshStandardMaterial or MeshPhysicalMaterial match the world: sun from the shared sky model with
 * mountain, forest, cloud and cascade shadows, and the same air between it and the camera. Tone mapping is applied
 * to the whole picture later, so materials stay linear. Call once per material, before its first use; materials
 * may be created before the renderer exists.
 */
export function patchMaterial<T extends Material>(material: T, opts: PatchOptions = {}): T {
  if (patched.has(material)) return material;
  patched.add(material);
  const above = (opts.above ?? 1).toFixed(3);
  const cover = (opts.snowCover ?? 0).toFixed(3);
  const before = material.onBeforeCompile;
  material.onBeforeCompile = (shader, renderer) => {
    before.call(material, shader, renderer);
    if (!shared) throw new Error('patchMaterial: create the WorldRenderer before the first frame');
    Object.assign(shader.uniforms, shared);
    const lights = ShaderChunk.lights_fragment_begin.replace(
      'getDirectionalLightInfo( directionalLight, directLight );',
      `getDirectionalLightInfo( directionalLight, directLight );
       directLight.color = skSun;`,
    );
    shader.fragmentShader = shader.fragmentShader
      .replace('void main() {', `${LEAN.on ? '#define LEAN' : ''}\n${COMMON_GLSL}\n${SHADOW_GLSL}\n${BOUNCE_GLSL}\nvoid main() {`)
      .replace(
        '#include <lights_physical_fragment>',
        `vec3 skRel = -vViewPosition * mat3(viewMatrix);
         vec2 skXz = uCam.xz+skRel.xz;
         vec3 skN = normal*mat3(viewMatrix);
         skRel += skN*0.012;
         ${
           opts.snowCover
             ? `float skS = smoothstep(0.45,0.7,skN.y+(texture(tNoise,skXz*0.6).g-0.5)*0.5)*${cover};
         diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.92,0.94,0.96), skS);
         roughnessFactor = mix(roughnessFactor,0.9,skS); metalnessFactor *= 1.0-skS;`
             : ''
         }
         float skCanopy;
         float skFar = farSun(skXz, ${above}, skCanopy);
         float skVis = 0.0;
         if (skFar > 0.0){
           vec2 skNear = cascadeShadow(skRel, skN);
           skVis = skFar*cloudShadow(skXz, uCam.y+skRel.y)*mix(skCanopy, skNear.x, skNear.y);
         }
         vec3 skSun = sunIrradiance(uCam.y+skRel.y)*skVis;
         #include <lights_physical_fragment>`,
      )
      .replace('#include <lights_fragment_begin>', lights)
      .replace(
        '#include <lights_fragment_maps>',
        `#include <lights_fragment_maps>
         // The surroundings in the environment map lie in the sun; in the shade of a mountain they are as dark as the snow there.
         float skShade = 1.0-skFar;
         if (skShade > 0.0){
           #if defined( RE_IndirectDiffuse )
             irradiance *= shadedBounce(skN,skShade);
           #endif
           #if defined( RE_IndirectSpecular )
             radiance *= shadedBounce(reflect(normalize(skRel),skN),skShade);
           #endif
         }`,
      )
      .replace('#include <opaque_fragment>', `outgoingLight = packHdr(aerial(sane(outgoingLight), skRel, 0.4+0.6*skVis));\n#include <opaque_fragment>`);
  };
  const key = material.customProgramCacheKey.bind(material);
  material.customProgramCacheKey = () => `${key()}|world|${LEAN.on}|${above}|${cover}`;
  return material;
}

/** Puts an object and its children into the shadow cascades. */
export function castShadows(object: Object3D, on = true): void {
  object.traverse((o) => {
    if (on) o.layers.enable(SHADOW_LAYER);
    else o.layers.disable(SHADOW_LAYER);
  });
}
