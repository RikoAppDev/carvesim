import {
  BufferAttribute,
  CustomBlending,
  DynamicDrawUsage,
  GLSL3,
  InstancedBufferGeometry,
  InstancedInterleavedBuffer,
  InterleavedBufferAttribute,
  Mesh,
  OneFactor,
  OneMinusSrcAlphaFactor,
  RawShaderMaterial,
  Scene,
  Sphere,
  Vector2,
  Vector3,
  type DepthTexture,
  type IUniform,
  type PerspectiveCamera,
  type WebGLRenderer,
  type WebGLRenderTarget,
} from 'three';
import { SEG_STRIDE, type Environment, type SkiState, type V3 } from '../core/types';
import type { Terrain } from '../world/terrain';
import { PRECISION } from './pass';
import type { QualitySettings } from './quality';
import { COMMON_GLSL, PACK_GLSL, SHADOW_GLSL, type Shared } from './shared';

/** Throw: x, y, z, birth; vx, vy, vz, amount; softness. */
const THROW = 9;
/** Puff: x, y, z, birth; vx, vy, vz, life; start radius, end radius, opacity, drag. */
const PUFF = 12;
/** Falling snow fills a box of this size around the camera, metres. */
const BOX = [22, 14, 22] as const;
const GRAIN_LIFE = 1.3;

const HEAD = /* glsl */ `${PRECISION}
uniform mat4 projectionMatrix, viewMatrix;
in vec2 aCorner;
${COMMON_GLSL}
${SHADOW_GLSL}
uint pcg(uint v){ uint s = v*747796405u+2891336453u; uint w = ((s>>((s>>28u)+4u))^s)*277803737u; return (w>>22u)^w; }
vec4 rand4(uint i){
  uint a = pcg(i), b = pcg(a), c = pcg(b), d = pcg(c);
  return vec4(a,b,c,d)/4294967295.0;
}
/** Linear drag: position after t seconds for start velocity v, drag k and terminal velocity vt. */
vec3 flight(vec3 v, vec3 vt, float k, float t){ return (v-vt)*((1.0-exp(-k*t))/k)+vt*t; }
/** Sun visibility with a single comparison tap. */
float sunTap(vec3 rel, float above){
  vec2 xz = uCam.xz+rel.xz;
  float canopy;
  float s = farSun(xz,above,canopy);
  if (s <= 0.0) return 0.0;
  for (int i=0;i<CASCADES;i++){
    vec3 c = (uShadowM[i]*vec4(rel,1.0)).xyz;
    vec2 q = vec2(c.x*float(CASCADES)-float(i), c.y);
    vec2 e = min(q,1.0-q);
    if (min(e.x,e.y) > 0.012 && c.z > 0.0 && c.z < 1.0) return s*textureLod(tShadow,c,0.0)*cloudShadow(xz,uCam.y+rel.y);
  }
  return s*canopy*cloudShadow(xz,uCam.y+rel.y);
}
/**
 * Light scattered by a cloud of ice towards the eye. Ice absorbs almost nothing, so after many scatterings a cloud
 * is as white as the snow it comes from; against the sun the first, forward scattering adds a bright rim.
 */
vec3 iceSun(vec3 rel, float sun){
  float mu = dot(normalize(rel),uSunDir);
  return sunIrradiance(uCam.y+rel.y)*sun*(0.25+0.5*min(miePhase(mu,0.72),1.6));
}
vec3 iceSky(float sun){
  vec3 sky = skyIrradiance(vec3(0.0,1.0,0.0));
  return (sky*0.92+uBounce*(PI*0.3*sun))*(0.95/PI);
}
out vec4 vCol;
`;

const FRAG_HEAD = /* glsl */ `${PRECISION}
uniform sampler2D tDepth;
uniform vec2 uTexel;
flat in vec2 vProj;
in vec4 vCol;
out vec4 outColor;
${PACK_GLSL}
/** Distance of the scene along the view axis behind this fragment. */
float sceneDepth(){ return vProj.y/(textureLod(tDepth,gl_FragCoord.xy*uTexel,0.0).r+vProj.x); }
`;

const GRAIN_VERT = /* glsl */ `${HEAD}
in vec4 aPos;
in vec4 aVel;
in float aSoft;
uniform int uPer;
uniform vec3 uCamVel;
out vec2 vSt;
void main(){
  vec4 h = rand4(uint(gl_InstanceID)*7u+uint(aPos.w*977.0));
  vec4 g = rand4(uint(gl_InstanceID)*13u+uint(aPos.w*1361.0)+5u);
  float age = uTime-aPos.w-h.w*0.016;
  float life = ${GRAIN_LIFE.toFixed(2)}*(0.45+0.55*g.w);
  float amount = aVel.w;
  if (age < 0.0 || age > life || h.x*1.15 > amount){ gl_Position = vec4(0.0,0.0,2.0,1.0); return; }
  // Clumps of 1 to 6 mm fall at 2 to 7 m/s; small ones are far more common.
  float size = mix(0.0014,0.0070,g.x*g.x*g.x)*mix(1.1,0.8,aSoft);
  float k = mix(5.5,1.5,g.x*g.x);
  float speed = length(aVel.xyz);
  vec3 dir = normalize(vec3(h.y,g.y,h.z)*2.0-1.0+1e-3);
  vec3 v0 = aVel.xyz*(0.45+0.75*g.z)+dir*speed*0.26*h.x;
  vec3 vt = vec3(uWind.x*0.6,-9.81/k,uWind.z*0.6);
  vec3 rel = aPos.xyz-uCam+dir*0.03+flight(v0,vt,k,age);
  vec3 v = (v0-vt)*exp(-k*age)+vt-uCamVel;
  vec3 view = mat3(viewMatrix)*rel;
  float dist = -view.z;
  if (dist < 0.12){ gl_Position = vec4(0.0,0.0,2.0,1.0); return; }
  vec3 streak = mat3(viewMatrix)*(v*0.009);
  vec2 s2 = streak.xy-view.xy/dist*(-streak.z)*-1.0;
  float len = length(s2);
  vec2 ax = len > 1e-4 ? s2/len : vec2(1.0,0.0);
  float px = uPix*dist;
  float r = max(size,px*0.6);
  view.xy += ax*(aCorner.x*(r+len*0.5))+vec2(-ax.y,ax.x)*(aCorner.y*r);
  float cover = min(1.0,(size*size)/(r*r)*1.8)*min(1.0,(2.0*r)/(r+len*0.5));
  float sun = sunTap(rel,0.4);
  float glint = 1.0+1.5*step(0.97,g.y)*sun;
  vCol = vec4(iceSun(rel,sun)*1.1*glint+iceSky(sun), cover*smoothstep(life,life*0.6,age)*smoothstep(0.5,1.7,dist));
  vCol.rgb = packHdr(vCol.rgb);
  vSt = aCorner;
  gl_Position = projectionMatrix*vec4(view,1.0);
}`;

/** Grains and flakes are drawn with the scene, so multisampling keeps them round and small. */
const GRAIN_FRAG = /* glsl */ `${PRECISION}
in vec4 vCol;
in vec2 vSt;
out vec4 outColor;
void main(){
  float a = vCol.a*smoothstep(1.0,0.35,length(vSt));
  if (a < 0.004) discard;
  outColor = vec4(vCol.rgb*a,a);
}`;

const PUFF_VERT = /* glsl */ `${HEAD}
in vec4 aPos;
in vec4 aVel;
in vec4 aSize;
uniform vec3 uFocus;
flat out vec2 vProj;
out vec2 vSt;
flat out vec4 vRot;
flat out vec3 vSunS, vSky;
out float vDist;
flat out float vRad, vAge, vLod;
void main(){
  float age = uTime-aPos.w;
  float life = aVel.w;
  if (age < 0.0 || age > life || aSize.z <= 0.0){ gl_Position = vec4(0.0,0.0,2.0,1.0); return; }
  vec4 h = rand4(uint(gl_InstanceID)*31u+uint(aPos.w*577.0));
  float t = age/life;
  float k = aSize.w;
  vec3 vt = vec3(uWind.x*0.75,-0.22-0.25*h.x,uWind.z*0.75);
  vec3 rel = aPos.xyz-uCam+flight(aVel.xyz,vt,k,age);
  rel += vec3(sin(age*1.7+h.x*6.3),0.6*sin(age*1.3+h.y*6.3),cos(age*1.5+h.z*6.3))*0.09*age;
  float R = mix(aSize.x,aSize.y,1.0-exp(-3.2*t));
  vec3 view = mat3(viewMatrix)*rel;
  float dist = -view.z;
  float sun = sunTap(rel,0.5);
  // The camera of a pursuer flies through the cloud; it must not blind the player. From the eyes the own skis throw it up two metres away.
  float eyes = 1.0-smoothstep(1.0,1.3,length(uFocus));
  float near = smoothstep(mix(0.6,0.5,eyes),mix(3.4,1.6,eyes),dist)*smoothstep(0.25*R+0.15,1.1*R+0.7,dist);
  // Nor may it hide the skier: what drifts between the camera and the body is thinner.
  float along = dot(rel,uFocus)/max(dot(uFocus,uFocus),0.01);
  float aside = length(rel-uFocus*along)-0.4*R;
  near *= 1.0-0.7*(1.0-smoothstep(0.3,1.3,aside))*(1.0-smoothstep(1.0,1.15,along));
  if (near <= 0.0){ gl_Position = vec4(0.0,0.0,2.0,1.0); return; }
  // The mass stays the same while the cloud widens.
  float thin = pow(aSize.x/R,0.95);
  vCol = vec4(iceSun(rel,sun), aSize.z*thin*near*smoothstep(0.0,0.04,t)*(1.0-smoothstep(0.35,1.0,t)));
  vSky = iceSky(sun);
  float a = h.w*6.2831853+(h.y-0.5)*age*0.8;
  vRot = vec4(cos(a),sin(a),h.xz);
  vSunS = mat3(viewMatrix)*uSunDir*sun;
  vSt = aCorner;
  vRad = R;
  vAge = t;
  // Noise texels per pixel of the half-size target.
  vLod = log2(max(1.0,1024.0*(0.11/R+0.10)*1.2*uPix*dist));
  vDist = dist;
  vProj = vec2(projectionMatrix[2][2],projectionMatrix[3][2]);
  gl_Position = projectionMatrix*vec4(view+vec3(aCorner*R*1.15,0.0),1.0);
}`;

const PUFF_FRAG = /* glsl */ `${FRAG_HEAD}
in vec2 vSt;
flat in vec4 vRot;
flat in vec3 vSunS, vSky;
in float vDist;
flat in float vRad, vAge, vLod;
uniform sampler2D tNoise;
float cloud(vec2 p){
  float r2 = dot(p,p);
  if (r2 >= 1.0) return 0.0;
  vec2 q = vec2(p.x*vRot.x-p.y*vRot.y, p.x*vRot.y+p.y*vRot.x);
  float n = textureLod(tNoise,q*0.16+vRot.zw,0.0).r*0.62+textureLod(tNoise,q*0.47+vRot.wz,0.0).g*0.38;
  float body = (1.0-r2)*(1.0-r2);
  // Single flakes and clumps: grains of about a centimetre, strongest while the snow is still dense.
  float speck = textureLod(tNoise,q*(0.11+0.10*vRad)+vRot.zw*1.7,vLod).a;
  n += (speck-0.5)*(0.55-0.25*vAge)/(1.0+0.5*vLod+1.5*vRad);
  return clamp((n-0.52+0.10*(1.0-vAge)+0.42*body-0.16)*2.6,0.0,1.0)*smoothstep(0.0,0.35,1.0-r2);
}
void main(){
  float d = cloud(vSt);
  if (d <= 0.002) discard;
  float soft = clamp((sceneDepth()-vDist+0.25*vRad)/(0.5*vRad),0.0,1.0);
  float a = 1.0-exp(-d*vCol.a*soft*2.2);
  if (a < 0.003) discard;
  // Light is lost on the way through the cloud, so the side turned to the sun is brighter.
  float through = cloud(vSt+vSunS.xy*0.35);
  float shade = mix(1.0,exp(-1.5*through*min(vCol.a*2.0,1.0)),0.5);
  outColor = vec4(packHdr(vCol.rgb*shade+vSky)*a,a);
}`;

const FLAKE_VERT = /* glsl */ `${HEAD}
uniform vec3 uCamVel;
uniform vec4 uFall;
out vec2 vSt;
void main(){
  const vec3 box = vec3(${BOX.map((b) => b.toFixed(1)).join(',')});
  vec4 h = rand4(uint(gl_InstanceID));
  vec4 g = rand4(uint(gl_InstanceID)+900001u);
  float fall = mix(0.8,1.9,g.x)*uFall.y;
  vec3 vel = vec3(uWind.x*0.9,-fall,uWind.z*0.9);
  vec3 sway = vec3(sin(uTime*(1.1+g.y)+h.x*40.0),0.0,cos(uTime*(0.9+g.z)+h.y*40.0))*0.22;
  vec3 rel = fract(h.xyz+(vel*uTime+sway-uCam)/box)*box-0.5*box;
  vec3 view = mat3(viewMatrix)*rel;
  float dist = -view.z;
  float size = mix(0.0020,0.0075,g.w*g.w)*uFall.z;
  vec3 streak = mat3(viewMatrix)*((vel-uCamVel)*0.010);
  vec2 s2 = streak.xy+view.xy/max(dist,0.1)*streak.z;
  float len = length(s2);
  vec2 ax = len > 1e-4 ? s2/len : vec2(1.0,0.0);
  float r = max(size,uPix*dist*0.7);
  view.xy += ax*(aCorner.x*(r+len*0.5))+vec2(-ax.y,ax.x)*(aCorner.y*r);
  float cover = min(1.0,(size*size)/(r*r)*2.4)*min(1.0,(2.0*r)/(r+len*0.5));
  float edge = 1.0-smoothstep(0.32,0.5,length(rel/box));
  if (dist < 0.25){ gl_Position = vec4(0.0,0.0,2.0,1.0); return; }
  float mu = dot(normalize(rel),uSunDir);
  vec3 amb = (skyIrradiance(vec3(0.0,1.0,0.0))*0.65+uBounce*PI*0.35)/PI;
  vCol = vec4(amb*1.5+sunIrradiance(uCam.y)*(0.12+0.3*min(miePhase(mu,0.7),1.5)), cover*edge*uFall.x*smoothstep(0.25,1.2,dist));
  vCol.rgb = packHdr(vCol.rgb);
  vSt = aCorner;
  gl_Position = projectionMatrix*vec4(view,1.0);
}`;

interface Ring {
  geometry: InstancedBufferGeometry;
  buffer: InstancedInterleavedBuffer;
  data: Float32Array;
  capacity: number;
  next: number;
  written: number;
  /** Time when the last particle of the ring dies. */
  until: number;
}

const corner = () => new BufferAttribute(new Int8Array([-1, -1, 1, -1, 1, 1, -1, 1]), 2);
const quad = () => new BufferAttribute(new Uint16Array([0, 1, 2, 0, 2, 3]), 1);

function ring(capacity: number, stride: number, per: number, names: [string, number, number][]): Ring {
  const geometry = new InstancedBufferGeometry();
  geometry.setAttribute('aCorner', corner());
  geometry.setIndex(quad());
  geometry.boundingSphere = new Sphere();
  const data = new Float32Array(capacity * stride).fill(-1e6);
  const buffer = new InstancedInterleavedBuffer(data, stride, per);
  buffer.setUsage(DynamicDrawUsage);
  for (const [n, size, offset] of names) geometry.setAttribute(n, new InterleavedBufferAttribute(buffer, size, offset));
  geometry.instanceCount = capacity * per;
  return { geometry, buffer, data, capacity, next: 0, written: 0, until: -1 };
}

/** Snow in the air: ballistic grains and drifting powder thrown by skis, snowfall and spindrift from ridges. */
export class Particles {
  /** True while clouds of powder have to be composited. */
  active = false;
  /** Grains and flakes, drawn in the main pass. */
  readonly sceneObjects: Mesh[];
  private readonly scene = new Scene();
  private readonly throws: Ring;
  private readonly puffs: Ring;
  private readonly grainMesh: Mesh;
  private readonly puffMesh: Mesh;
  private readonly flakeMesh: Mesh;
  private readonly materials: RawShaderMaterial[] = [];
  private readonly own = {
    tDepth: { value: null as DepthTexture | null },
    uTexel: { value: new Vector2() },
    uPer: { value: 1 },
    uCamVel: { value: new Vector3() },
    /** Opacity, fall speed factor, size factor. */
    uFall: { value: { x: 0, y: 1, z: 1, w: 0 } },
    /** From the camera to the player. */
    uFocus: { value: new Vector3() },
  };
  private readonly queue: { ski: SkiState; vx: number; vy: number; vz: number }[] = [];
  private queued = 0;
  private readonly weights = new Float64Array(64);
  private readonly lastCam = new Vector3(NaN, 0, 0);
  private time = 0;
  private seed = 1;
  private hardness = 0.3;
  private wind = { x: 0, z: 0, speed: 0 };
  private loose = 0.3;
  private driftBudget = 0;

  constructor(
    shared: Shared,
    private readonly q: QualitySettings,
  ) {
    this.throws = ring(q.sprayEvents, THROW, q.sprayGrains, [
      ['aPos', 4, 0],
      ['aVel', 4, 4],
      ['aSoft', 1, 8],
    ]);
    this.puffs = ring(Math.round(q.sprayEvents * 0.75), PUFF, 1, [
      ['aPos', 4, 0],
      ['aVel', 4, 4],
      ['aSize', 4, 8],
    ]);
    this.own.uPer.value = q.sprayGrains;
    const flakes = new InstancedBufferGeometry();
    flakes.setAttribute('aCorner', corner());
    flakes.setIndex(quad());
    flakes.boundingSphere = new Sphere();
    flakes.instanceCount = q.flakes;
    const uniforms = { ...shared, ...this.own } as Record<string, IUniform>;
    const make = (g: InstancedBufferGeometry, vertexShader: string, fragmentShader: string, main: boolean): Mesh => {
      const m = new RawShaderMaterial({
        glslVersion: GLSL3,
        uniforms,
        vertexShader,
        fragmentShader,
        depthTest: main,
        depthWrite: false,
        transparent: true,
        blending: CustomBlending,
        blendSrc: OneFactor,
        blendDst: OneMinusSrcAlphaFactor,
        blendSrcAlpha: OneFactor,
        blendDstAlpha: OneMinusSrcAlphaFactor,
      });
      this.materials.push(m);
      const mesh = new Mesh(g, m);
      mesh.frustumCulled = false;
      mesh.renderOrder = 950;
      if (!main) this.scene.add(mesh);
      return mesh;
    };
    this.puffMesh = make(this.puffs.geometry, PUFF_VERT, PUFF_FRAG, false);
    this.grainMesh = make(this.throws.geometry, GRAIN_VERT, GRAIN_FRAG, true);
    this.flakeMesh = make(flakes, FLAKE_VERT, GRAIN_FRAG, true);
    this.sceneObjects = [this.grainMesh, this.flakeMesh];
    this.scene.matrixWorldAutoUpdate = false;
  }

  private rnd(): number {
    this.seed = (Math.imul(this.seed, 1664525) + 1013904223) >>> 0;
    return this.seed / 4294967296;
  }

  setWeather(env: Environment): void {
    this.hardness = env.snow.pisteHardness;
    this.loose = env.snow.freshDepth;
    const w = this.wind;
    w.x = env.wind.x;
    w.z = env.wind.z;
    w.speed = Math.hypot(env.wind.x, env.wind.z);
    const f = this.own.uFall.value;
    const warm = Math.min(1, Math.max(0, (env.snow.temperature + 9) / 9));
    f.x = env.snowfall > 0 ? 0.55 + 0.45 * env.snowfall : 0;
    f.y = 0.9 + 0.35 * warm;
    f.z = 0.85 + 0.9 * warm;
    this.flakeMesh.geometry && ((this.flakeMesh.geometry as InstancedBufferGeometry).instanceCount = Math.round(this.q.flakes * Math.min(1, env.snowfall)));
  }

  /** Queues a ski for emission in this frame; more calls for the same ski replace the earlier one. */
  add(ski: SkiState, vel: V3): void {
    let e = null;
    for (let i = 0; i < this.queued; i++) if (this.queue[i].ski === ski) e = this.queue[i];
    if (!e) {
      if (this.queued === this.queue.length) this.queue.push({ ski, vx: 0, vy: 0, vz: 0 });
      e = this.queue[this.queued++];
      e.ski = ski;
    }
    e.vx = vel.x;
    e.vy = vel.y;
    e.vz = vel.z;
  }

  update(dt: number, time: number): void {
    this.time = time;
    const step = Math.min(dt, 0.05);
    for (let i = 0; i < this.queued; i++) this.emit(this.queue[i], step);
    this.queued = 0;
  }

  private emit(e: { ski: SkiState; vx: number; vy: number; vz: number }, dt: number): void {
    const { ski, vx, vy, vz } = e;
    if (!ski.contact || dt <= 0) return;
    const s = ski.segments;
    const n = Math.min(this.weights.length, Math.floor(s.length / SEG_STRIDE));
    const speed = Math.hypot(vx, vy, vz);
    let flow = 0;
    const tilt = Math.abs(Math.sin(ski.edge));
    // Snow leaves the ground only when it is thrown with some speed; a slow plough just pushes a small ridge.
    const fast = clamp01((speed - 1.5) / 5);
    for (let i = 0; i < n; i++) {
      const b = i * SEG_STRIDE;
      const groomed = s[b + 6];
      const soft = 1 - groomed;
      const load = s[b + 4];
      const slip = s[b + 5];
      const bite = clamp01((slip - 0.3 - 0.8 * groomed) / (2.5 + 2 * groomed));
      // Scraped snow follows the friction power and the loose part of the surface, a carving edge throws a trace;
      // loose snow is ploughed by the frontal area of the sunk ski.
      const scraped = (load * slip * bite * (1 - groomed * (0.2 + 0.55 * this.hardness))) / 1700;
      const carved = (load * speed * tilt * fast * (1 - 0.6 * groomed * this.hardness)) / 90000;
      const ploughed = (soft * Math.max(0, s[b + 3] - 0.015) * speed * fast * (0.25 + slip * 0.12) * 1.1) / n;
      flow += scraped + carved + ploughed;
      this.weights[i] = flow;
    }
    if (flow < 0.02) return;
    const f = ski.fwd;
    // The axes of the ski are tilted by the edge angle; snow leaves along the slope.
    const ce = Math.cos(ski.edge);
    const se = Math.sin(ski.edge);
    const nx = ski.up.x * ce - ski.right.x * se;
    const ny = ski.up.y * ce - ski.right.y * se;
    const nz = ski.up.z * ce - ski.right.z * se;
    const rx = ski.right.x * ce + ski.up.x * se;
    const ry = ski.right.y * ce + ski.up.y * se;
    const rz = ski.right.z * ce + ski.up.z * se;
    const vf = vx * f.x + vy * f.y + vz * f.z;
    const vr = vx * rx + vy * ry + vz * rz;
    // The base of an edged ski pushes snow to the outside of the turn even without slip.
    const push = vr - Math.sin(ski.edge) * speed * 0.16;
    // The ski lifts the snow along its base, but only over a few centimetres: the fan stays low even at high speed.
    const steep = Math.abs(push) * (0.12 + 0.26 * Math.min(1, tilt * 1.5));
    const lift = 2.4 * (1 - Math.exp(-steep / 2.4));
    const strength = Math.min(1, flow);
    const rate = (this.q.sprayEvents / 12) * Math.sqrt(strength);
    let k = Math.floor(rate * dt + this.rnd());
    const amount = Math.min(1.6, 0.25 + flow / Math.sqrt(strength));
    // A slow stop pushes clumps aside; powder only hangs in the air after a fast one, as the energy to lift it grows with the square of the speed.
    const airy = 0.05 + 0.61 * clamp01((speed - 4) / 14) ** 1.4;
    while (k-- > 0) {
      const pick = this.rnd() * flow;
      let i = 0;
      while (i < n - 1 && this.weights[i] < pick) i++;
      const b = i * SEG_STRIDE;
      const back = this.rnd() * dt;
      const soft = 1 - s[b + 6];
      const depth = s[b + 3];
      const g = 0.75 + 0.4 * this.rnd();
      const x = s[b] - vx * back;
      const y = s[b + 1] + depth * 0.85 + 0.015 - vy * back;
      const z = s[b + 2] - vz * back;
      const up = lift * g + soft * Math.min(2.4, speed * depth * 0.9) + 0.12 + 0.13 * soft;
      const tx = rx * push * g + f.x * vf * 0.42 + nx * up;
      const ty = ry * push * g + f.y * vf * 0.42 + ny * up;
      const tz = rz * push * g + f.z * vf * 0.42 + nz * up;
      const birth = this.time - back;
      this.throwSnow(x, y, z, birth, tx, ty, tz, amount, soft);
      // Dust: much from cold loose snow, little from a hard piste, where it stays a low fan.
      const dust = soft * 1.1 + s[b + 6] * (0.85 - 0.55 * this.hardness);
      for (let q = this.rnd() + 0.8 + 0.9 * s[b + 6]; q >= 1; q--) {
        const m = 0.35 + 0.75 * this.rnd() + 0.3 * s[b + 6];
        this.puff(
          x, y + 0.03, z, birth, tx * m, ty * m, tz * m,
          (0.18 + 0.36 * this.rnd()) * (1 + soft * 4.8),
          0.035 + 0.045 * amount + 0.07 * soft * airy,
          (0.1 + 0.2 * this.rnd()) * (0.5 + 0.65 * amount) * (1 + 4 * soft * airy),
          amount * dust * (0.45 + 0.55 * soft) * (1 - soft + soft * airy),
          1.7 + soft * 0.5,
        );
      }
    }
    // Mist that hangs over the track after a fast run through powder.
    const soft = 1 - s[SEG_STRIDE * (n >> 1) + 6];
    if (soft > 0.5 && speed > 7 && this.rnd() < dt * 14) {
      const j = Math.floor(this.rnd() * 3) * SEG_STRIDE;
      this.puff(s[j], s[j + 1] + 0.25, s[j + 2], this.time, vx * 0.3, 0.5, vz * 0.3, 2.5 + 2.5 * this.rnd(), 0.35, 1.8 + 1.4 * this.rnd(), Math.min(0.3, (speed - 7) * 0.03), 1.6);
    }
  }

  private throwSnow(x: number, y: number, z: number, t: number, vx: number, vy: number, vz: number, amount: number, soft: number): void {
    const g = this.throws;
    const o = g.next * THROW;
    const d = g.data;
    d[o] = x;
    d[o + 1] = y;
    d[o + 2] = z;
    d[o + 3] = t;
    d[o + 4] = vx;
    d[o + 5] = vy;
    d[o + 6] = vz;
    d[o + 7] = amount;
    d[o + 8] = soft;
    advance(g, t + GRAIN_LIFE + 0.1);
  }

  /** Adds a drifting cloud of powder; opacity is its optical depth at the start. */
  puff(x: number, y: number, z: number, t: number, vx: number, vy: number, vz: number, life: number, r0: number, r1: number, opacity: number, drag: number): void {
    const g = this.puffs;
    const o = g.next * PUFF;
    const d = g.data;
    d[o] = x;
    d[o + 1] = y;
    d[o + 2] = z;
    d[o + 3] = t;
    d[o + 4] = vx;
    d[o + 5] = vy;
    d[o + 6] = vz;
    d[o + 7] = life;
    d[o + 8] = r0;
    d[o + 9] = Math.max(r0, r1);
    d[o + 10] = opacity;
    d[o + 11] = drag;
    advance(g, t + life);
  }

  /** Snow that slides off boughs: clumps that drop and powder that is dragged down with them. */
  shed(x: number, y: number, z: number, spread: number, amount: number): void {
    const n = 3 + Math.floor(amount * 13);
    for (let i = 0; i < n; i++) {
      const a = this.rnd() * 6.2832;
      const r = spread * Math.sqrt(this.rnd());
      const px = x + Math.cos(a) * r;
      const pz = z + Math.sin(a) * r;
      const py = y + (this.rnd() - 0.4) * 1.3;
      const vx = Math.cos(a) * 0.5;
      const vz = Math.sin(a) * 0.5;
      this.throwSnow(px, py, pz, this.time, vx, -1.2 - 1.4 * this.rnd(), vz, 0.7 + 0.9 * amount, 0.35);
      if (i % 2 === 0)
        this.puff(px, py, pz, this.time, vx * 0.5, -2.2 - 1.2 * this.rnd(), vz * 0.5, 0.7 + 0.7 * this.rnd(), 0.07 + 0.06 * this.rnd(), 0.28 + 0.34 * this.rnd() * (0.5 + amount), 0.3 + 0.4 * amount, 1);
    }
  }

  /** Wind lifts loose snow where the ground falls away behind an edge. */
  drift(terrain: Terrain, x: number, z: number, dirX: number, dirZ: number, dt: number): void {
    const w = this.wind;
    if (w.speed < 6 || this.loose < 0.03) return;
    this.driftBudget = Math.min(4, this.driftBudget + dt * Math.min(40, (w.speed - 5) * 6));
    const ux = w.x / w.speed;
    const uz = w.z / w.speed;
    while (this.driftBudget >= 1) {
      this.driftBudget -= 1;
      const d = 6 + 240 * this.rnd() ** 1.7;
      const side = (this.rnd() - 0.5) * 1.7 * d;
      const px = x + dirX * d - dirZ * side;
      const pz = z + dirZ * d + dirX * side;
      const L = 9 + d * 0.06;
      const h = terrain.height(px, pz);
      const edge = h - 0.5 * (terrain.height(px - ux * L, pz - uz * L) + terrain.height(px + ux * L, pz + uz * L));
      const crest = edge / L;
      if (crest < 0.045 && d > 45) continue;
      const force = Math.min(1, crest * 7) * Math.min(1, (w.speed - 5) / 9);
      const near = d < 45 ? 0.1 * Math.min(1, (w.speed - 6) / 8) : 0;
      const o = Math.max(near, force * 0.55);
      if (o < 0.03) continue;
      const size = 0.7 + d * 0.022;
      this.puff(px, h + 0.15 * size, pz, this.time, w.x * 1.05, 0.35 + force, w.z * 1.05, 2 + 2.5 * this.rnd(), size, size * (3 + 2 * this.rnd()), o, 0.8);
    }
  }

  /** Uploads new particles and decides what is drawn. Before the main pass. */
  prepare(camera: PerspectiveCamera, dt: number, focus: V3): void {
    const e = camera.matrixWorld.elements;
    this.own.uFocus.value.set(focus.x - e[12], focus.y - e[13], focus.z - e[14]);
    const c = this.lastCam;
    const v = this.own.uCamVel.value;
    if (dt > 0) {
      v.set((e[12] - c.x) / dt, (e[13] - c.y) / dt, (e[14] - c.z) / dt);
      if (!(v.lengthSq() < 3600)) v.set(0, 0, 0);
    }
    c.set(e[12], e[13], e[14]);
    this.grainMesh.visible = this.throws.until > this.time;
    this.puffMesh.visible = this.puffs.until > this.time;
    this.flakeMesh.visible = this.own.uFall.value.x > 0;
    this.active = this.puffMesh.visible;
    flush(this.throws, THROW);
    flush(this.puffs, PUFF);
  }

  render(renderer: WebGLRenderer, camera: PerspectiveCamera, target: WebGLRenderTarget, depth: DepthTexture): void {
    if (this.active) this.draw(renderer, camera, target, depth);
  }

  private draw(renderer: WebGLRenderer, camera: PerspectiveCamera, target: WebGLRenderTarget, depth: DepthTexture): void {
    this.own.tDepth.value = depth;
    this.own.uTexel.value.set(1 / target.width, 1 / target.height);
    renderer.setRenderTarget(target);
    renderer.clear(true, false, false);
    renderer.render(this.scene, camera);
  }

  /** Links the programs before the first spray appears. */
  async compile(renderer: WebGLRenderer, camera: PerspectiveCamera, target: WebGLRenderTarget, depth: DepthTexture): Promise<void> {
    for (const m of [this.grainMesh, this.puffMesh, this.flakeMesh]) m.visible = true;
    renderer.setRenderTarget(target);
    await renderer.compileAsync(this.scene, camera, this.scene);
    this.draw(renderer, camera, target, depth);
  }

  clear(): void {
    for (const g of [this.throws, this.puffs]) {
      g.data.fill(-1e6);
      g.until = -1;
      g.written = g.capacity;
    }
    this.lastCam.x = NaN;
  }

  dispose(): void {
    for (const m of this.materials) m.dispose();
    for (const m of [this.grainMesh, this.puffMesh, this.flakeMesh]) m.geometry.dispose();
  }
}

const clamp01 = (x: number): number => (x < 0 ? 0 : x > 1 ? 1 : x);

function advance(g: Ring, until: number): void {
  g.next = (g.next + 1) % g.capacity;
  g.written = Math.min(g.capacity, g.written + 1);
  if (until > g.until) g.until = until;
}

function flush(g: Ring, stride: number): void {
  if (g.written === 0) return;
  const b = g.buffer;
  b.clearUpdateRanges();
  const first = g.next - g.written;
  if (first >= 0) b.addUpdateRange(first * stride, g.written * stride);
  else {
    b.addUpdateRange(0, g.next * stride);
    b.addUpdateRange((first + g.capacity) * stride, -first * stride);
  }
  b.needsUpdate = true;
  g.written = 0;
}
