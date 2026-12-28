import {
  BackSide,
  BufferAttribute,
  BufferGeometry,
  GLSL3,
  Mesh,
  PMREMGenerator,
  RawShaderMaterial,
  Scene,
  SphereGeometry,
  Vector3,
  type PerspectiveCamera,
  type Texture,
  type WebGLRenderer,
  type WebGLRenderTarget,
} from 'three';
import { PRECISION } from './pass';
import { COMMON_GLSL, type Shared } from './shared';

/** Sky radiance with clouds and weather veil, for the background and for reflections. */
const SKY_GLSL = /* glsl */ `
/** 2D cloud layers: high cirrus, broken mid-level clouds and a closed deck. */
vec3 clouds(vec3 d, vec3 L){
  float up = max(d.y,0.0);
  float mu = dot(d,uSunDir);
  vec3 sun = uSunE[3];
  if (uCloud.y > 0.01 && d.y > 0.0){
    // Curved layer, so that the streaks converge towards the horizon without racing to infinity.
    vec2 p = d.xz*(2.0/(up+sqrt(up*up+0.03)))*0.09;
    vec2 w = normalize(uWind.xz+vec2(0.7,0.35));
    vec2 q = vec2(dot(p,w),dot(p,vec2(-w.y,w.x)));
    q.x -= uTime*0.00012;
    vec4 a = textureLod(tNoise,q*vec2(0.55,1.6)+0.1,0.0);
    vec4 b = textureLod(tNoise,q*vec2(1.6,7.0)+a.rg*0.22,0.0);
    vec4 c = textureLod(tNoise,q*vec2(4.0,19.0)+a.gr*0.4,0.0);
    float n = b.r*0.55+c.g*0.25+a.g*0.35;
    float cov = smoothstep(0.60-0.25*uCloud.y,0.98-0.22*uCloud.y,n)*uCloud.y*smoothstep(0.0,0.12,d.y);
    float tau = 0.55*cov;
    float T = exp(-tau);
    vec3 s = sun*(0.7*miePhase(mu,0.72)+0.055)+uAirMs*1.2;
    L = L*T + s*(1.0-T);
  }
  float mid = uCloud.x*(1.0-uCloud.z);
  if (mid > 0.02 && d.y > 0.0){
    vec2 p = d.xz/(up+0.09)*0.16 - uWind.xz*uTime*0.00002;
    float n = textureLod(tNoise,p*0.7,0.0).r*0.62+textureLod(tNoise,p*2.3+0.31,0.0).g*0.28+textureLod(tNoise,p*7.0,0.0).g*0.10;
    vec2 o = uSunDir.xz*0.035;
    float n2 = textureLod(tNoise,(p+o)*0.7,0.0).r*0.62+textureLod(tNoise,(p+o)*2.3+0.31,0.0).g*0.28+textureLod(tNoise,(p+o)*7.0,0.0).g*0.10;
    float lo = 0.70-0.34*mid;
    float dens = smoothstep(lo,lo+0.17,n);
    float shade = clamp(0.62+3.2*(n-n2)-0.35*dens,0.2,1.0);
    float T = 1.0-dens*smoothstep(0.0,0.10,d.y)*0.96;
    vec3 s = sun*(0.10*shade+0.35*miePhase(mu,0.65)*(1.0-0.7*dens))+uAirMs*1.1;
    L = L*T + s*(1.0-T);
  }
  if (uCloud.z > 0.0){
    vec2 p = d.xz/(up+0.18)*0.12 - uWind.xz*uTime*0.00002;
    float n = textureLod(tNoise,p,0.0).r*0.6+textureLod(tNoise,p*2.7,0.0).g*0.4;
    vec3 deck = uCloudRad*(0.80+0.35*up)*(0.78+0.44*n);
    deck += uCloudRad*0.9*pow(saturate1(mu),6.0)*(1.0-0.75*uCloud.z);
    L = mix(L,deck,uCloud.z);
  }
  return L;
}
vec3 skyColor(vec3 d){
  // Beyond the edge of the map the haze of the horizon continues downwards.
  if (d.y < 0.004) d = normalize(vec3(d.x,0.004,d.z));
  vec3 L = skyRadiance(d);
  L = clouds(d,L);
  // Haze, fog and falling snow between the viewer and the sky.
  float dist = 2600.0/sqrt(d.y*d.y+0.0019);
  float y1 = d.y*dist;
  float mu = dot(d,uSunDir);
  float tH = uAirM.z*expPath(uCam.y-uAirF.x,y1,dist,uAirM.w);
  float tF = uAirF.z>0.0 ? uAirF.z*slabPath(uCam.y,y1,dist,uAirF.y,uAirF.w) : 0.0;
  float tV = uVeil.w*dist;
  float tau = tH+tF+tV;
  if (tau > 1e-4){
    vec3 sM = 0.92*(uAirSun*miePhase(mu,0.76)+uAirMs);
    vec3 sF = 0.98*(uAirSun*(0.6*miePhase(mu,0.6)+0.032)+uAirMs*1.35);
    vec3 src = (sM*tH+sF*tF+uVeil.rgb*tV)/tau;
    float T = exp(-tau);
    L = L*T+src*(1.0-T);
  }
  return L;
}
`;

export class Sky {
  readonly mesh: Mesh;
  readonly material: RawShaderMaterial;
  private readonly envScene = new Scene();
  private readonly pmrem: PMREMGenerator;
  private env: WebGLRenderTarget | null = null;
  private readonly ray = { x: new Vector3(), y: new Vector3(), z: new Vector3() };

  constructor(renderer: WebGLRenderer, shared: Shared) {
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
    const far = renderer.capabilities.reversedDepthBuffer ? '0.0' : '1.0';
    this.material = new RawShaderMaterial({
      glslVersion: GLSL3,
      uniforms: { ...shared, uRayX: { value: this.ray.x }, uRayY: { value: this.ray.y }, uRayZ: { value: this.ray.z } },
      vertexShader: `${PRECISION}in vec3 position; uniform vec3 uRayX,uRayY,uRayZ; out vec3 vDir;
        void main(){ vDir = uRayZ+position.x*uRayX+position.y*uRayY; gl_Position = vec4(position.xy,${far},1.0); }`,
      fragmentShader: `${PRECISION}in vec3 vDir; out vec4 outColor;
        ${COMMON_GLSL}${SKY_GLSL}
        /** One star at most per cell of a cube map, as a point spread over about one pixel. */
        vec3 stars(vec3 d){
          vec3 a = abs(d);
          float m = max(a.x,max(a.y,a.z));
          vec2 q = (a.x==m ? d.yz : a.y==m ? d.xz : d.xy)/m;
          float face = a.x==m ? 1.0+step(0.0,d.x) : a.y==m ? 3.0 : 4.0+step(0.0,d.z);
          vec2 g = q*70.0, i = floor(g);
          vec3 h = fract(sin(vec3(dot(i,vec2(127.1,311.7)),dot(i,vec2(269.5,183.3)),dot(i,vec2(419.2,371.9)))+face*17.3)*43758.5453);
          float s = pow(h.z,40.0);
          vec2 e = (g-i-0.2-0.6*h.xy)/(70.0*max(uPix,2e-4)*0.55);
          return mix(vec3(1.2,1.0,0.8),vec3(0.8,1.0,1.4),h.x)*(2.6e-3*s*exp(-dot(e,e)));
        }
        void main(){
          vec3 d = normalize(vDir);
          vec3 L = skyColor(d);
          float c = dot(d,uSunDir);
          // Sun disc with limb darkening; its true radiance would only be clipped later.
          float r = acos(min(c,1.0))/0.00465;
          // Glare: light spread by ice crystals in the air and by the eye.
          float deg = r*0.2665;
          L += sunIrradiance(uCam.y)*(2.2*exp(-1.0*deg)+0.22*exp(-0.23*deg))*(1.0-0.9*uCloud.z);
          if (r < 1.3) {
            float disc = smoothstep(1.06,0.94,r)*(0.4+0.6*sqrt(max(0.0,1.0-r*r)));
            L += sunIrradiance(uCam.y)*disc*60.0*(1.0-uCloud.z);
          }
          if (uSunDir.y < -0.1 && d.y > 0.0) L += stars(d)*smoothstep(-0.1,-0.2,uSunDir.y)*smoothstep(0.0,0.2,d.y)*(1.0-uCloud.z);
          outColor = vec4(packHdr(L),1.0);
        }`,
      depthWrite: false,
    });
    this.mesh = new Mesh(g, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 900;

    const envMat = new RawShaderMaterial({
      glslVersion: GLSL3,
      uniforms: shared,
      side: BackSide,
      depthWrite: false,
      vertexShader: `${PRECISION}in vec3 position; uniform mat4 projectionMatrix,viewMatrix; out vec3 vDir;
        void main(){ vDir = position; gl_Position = projectionMatrix*vec4(mat3(viewMatrix)*position,1.0); }`,
      fragmentShader: `${PRECISION}in vec3 vDir; out vec4 outColor;
        ${COMMON_GLSL}${SKY_GLSL}
        void main(){
          vec3 d = normalize(vDir);
          vec3 s = min(skyColor(vec3(d.x,max(d.y,0.004),d.z)), vec3(30.0));
          outColor = vec4(mix(uBounce, s, smoothstep(-0.03,0.03,d.y)),1.0);
        }`,
    });
    this.envScene.add(new Mesh(new SphereGeometry(10, 24, 16), envMat));
    this.pmrem = new PMREMGenerator(renderer);
  }

  /** Refreshes the reflection map used by standard materials. */
  updateEnvironment(): Texture {
    const next = this.pmrem.fromScene(this.envScene, 0, 1, 50, { size: 64 });
    this.env?.dispose();
    this.env = next;
    return next.texture;
  }

  update(camera: PerspectiveCamera): void {
    const e = camera.matrixWorld.elements;
    const t = Math.tan((camera.fov * Math.PI) / 360) / camera.zoom;
    this.ray.x.set(e[0], e[1], e[2]).multiplyScalar(t * camera.aspect);
    this.ray.y.set(e[4], e[5], e[6]).multiplyScalar(t);
    this.ray.z.set(-e[8], -e[9], -e[10]);
  }

  dispose(): void {
    this.env?.dispose();
    this.pmrem.dispose();
    this.material.dispose();
  }
}
