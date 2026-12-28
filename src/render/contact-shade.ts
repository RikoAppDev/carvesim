import {
  BufferAttribute,
  CustomBlending,
  DynamicDrawUsage,
  GLSL3,
  InstancedBufferGeometry,
  InstancedInterleavedBuffer,
  InterleavedBufferAttribute,
  LinearFilter,
  Mesh,
  OrthographicCamera,
  RawShaderMaterial,
  RedFormat,
  Scene,
  Sphere,
  SrcColorFactor,
  UnsignedByteType,
  Vector4,
  WebGLArrayRenderTarget,
  ZeroFactor,
  type IUniform,
  type WebGLRenderer,
} from 'three';
import type { SkierState, V3 } from '../core/types';
import { PRECISION } from './pass';

/** Edge length of the windows, metres: around the player, all figures, standing things. */
const SPAN = [8, 72, 336] as const;
/** The window of standing things moves in steps of this length, metres. */
const STEP = 42;
/** Values per occluder: both ends in plan; radius, two heights, kind. */
const F = 8;
const LIMB = 0;
const SKI = 1;
const TREE = 2;
const WALL = 3;
const POST = 4;
const FIGURES = 1536;
const STANDING = 16384;

/** What stands on the snow; see Obstacles for the layouts. */
export interface Standing {
  /** x, z, trunk radius, radius of the boughs near the snow, height. */
  readonly trees: ArrayLike<number>;
  /** Both ends in plan, half thickness, lower and upper end over the snow, kind. */
  readonly fixed: ArrayLike<number>;
  /** Both ends in plan, outward normal, height. */
  readonly walls: ArrayLike<number>;
}

const VERT = /* glsl */ `${PRECISION}
in vec2 position;
in vec4 i0, i1;
uniform vec4 uWin; // origin, 1 / size
out vec2 vP;
flat out vec4 vA, vB;
void main(){
  int kind = int(i1.w+0.5);
  float reach = kind==${LIMB} ? 2.4 : kind==${SKI} ? 0.45 : kind==${TREE} ? i1.x*4.0 : kind==${WALL} ? min(i1.x*2.0,16.0) : 3.0;
  vec2 d = i0.zw-i0.xy;
  float l = length(d);
  vec2 u = l > 1e-4 ? d/l : vec2(1.0,0.0), n = vec2(-u.y,u.x);
  vP = 0.5*(i0.xy+i0.zw)+u*(position.x*(0.5*l+reach))+n*(position.y*reach);
  vA = i0; vB = i1;
  gl_Position = vec4((vP-uWin.xy)*uWin.z*2.0-1.0,0.0,1.0);
}`;

/** Every occluder returns the share of the sky, weighted by the cosine, that it takes from a point of the snow. */
const FRAG = /* glsl */ `${PRECISION}
in vec2 vP;
flat in vec4 vA, vB;
out vec4 outColor;
void main(){
  int kind = int(vB.w+0.5);
  vec2 ab = vA.zw-vA.xy, ap = vP-vA.xy;
  float l2 = max(dot(ab,ab),1e-6), t = clamp(dot(ap,ab)/l2,0.0,1.0);
  float d = length(ap-ab*t), f = 0.0;
  if (kind==${LIMB}){
    // A limb as six balls with the same outline.
    float dh = vB.z-vB.y, r2 = 2.0*vB.x*sqrt(l2+dh*dh)/(6.0*3.14159265);
    for (int k=0;k<6;k++){
      float s = (float(k)+0.5)/6.0, h = max(vB.y+dh*s, 0.05);
      vec2 q = ap-ab*s;
      float e = dot(q,q)+h*h;
      f += min(1.0,r2/e)*h/sqrt(e);
    }
    f *= smoothstep(2.4,1.5,d);
  } else if (kind==${SKI}){
    float h = max(mix(vB.y,vB.z,t),0.0)+0.035, x = max(0.0,d-vB.x);
    f = 0.75*vB.x/(vB.x+0.5*h)*h*h/(x*x+h*h)*smoothstep(0.45,0.2,d);
  } else if (kind==${TREE}){
    float s = length(ap)/vB.x;
    f = 0.66/(1.0+1.2*s*s)*smoothstep(4.0,2.2,s);
  } else if (kind==${WALL}){
    // Exact for an upright rectangle; the pale wall gives a part of the light back.
    vec2 n = vec2(vB.y,vB.z), u = vec2(-n.y,n.x);
    float x = dot(ap,n), H = min(vB.x,8.0);
    if (x > -0.6){
      x = max(x,0.02);
      float c = x/sqrt(x*x+H*H), a = dot(vA.xy-vP,u)/x, b = dot(vA.zw-vP,u)/x;
      f = 0.72*abs((atan(b)-c*atan(c*b))-(atan(a)-c*atan(c*a)))/6.2831853*smoothstep(16.0,9.0,x);
    }
  } else {
    float r = vB.x, x = max(d,r), l = sqrt(l2);
    // Round body: the angle it takes up times the height it reaches.
    float wide = asin(min(1.0,r/x))/3.14159265+0.3*l/(l+2.0*x);
    float a = vB.z*vB.z/(vB.z*vB.z+x*x), b = vB.y*vB.y/(vB.y*vB.y+x*x);
    f = 0.62*wide*max(0.0,a-b)*smoothstep(3.0,1.8,d);
  }
  outColor = vec4(1.0-clamp(f,0.0,0.92));
}`;

/** Shade of the sky under and around bodies: soft contact with the snow where the sun does not draw a shadow. */
export class ContactShade {
  readonly uniforms: Record<string, IUniform>;
  readonly bytes: number;
  private readonly target: WebGLArrayRenderTarget;
  private readonly windows = SPAN.map((s) => new Vector4(0, 0, 1 / s, 0));
  private readonly moving = batch(FIGURES);
  private readonly standing = batch(STANDING);
  private readonly material: RawShaderMaterial;
  private readonly uWin = { value: new Vector4() };
  private readonly camera = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly scenes: Scene[];
  private things: Standing | null = null;
  private stale = true;
  private empty = [false, false];
  /** Somebody stands outside the first window. */
  private others = false;

  constructor(
    private readonly renderer: WebGLRenderer,
    private readonly size: number,
  ) {
    this.bytes = size * size * SPAN.length;
    this.target = new WebGLArrayRenderTarget(size, size, SPAN.length, {
      format: RedFormat, type: UnsignedByteType, depthBuffer: false, minFilter: LinearFilter, magFilter: LinearFilter,
    });
    this.material = new RawShaderMaterial({
      glslVersion: GLSL3, vertexShader: VERT, fragmentShader: FRAG, uniforms: { uWin: this.uWin },
      depthTest: false, depthWrite: false, transparent: true, blending: CustomBlending, blendSrc: ZeroFactor, blendDst: SrcColorFactor,
    });
    this.scenes = [this.moving, this.standing].map((b) => {
      const s = new Scene();
      const m = new Mesh(b.geometry, this.material);
      m.frustumCulled = false;
      s.matrixWorldAutoUpdate = false;
      s.add(m);
      return s;
    });
    renderer.initRenderTarget(this.target);
    this.uniforms = { tContact: { value: this.target.texture }, uContact: { value: this.windows } };
  }

  setStanding(things: Standing | null): void {
    this.things = things;
    this.stale = true;
  }

  private put(b: Batch, ax: number, az: number, bx: number, bz: number, r: number, h0: number, h1: number, kind: number): void {
    if (b.count >= b.max) return;
    const d = b.data;
    const o = b.count++ * F;
    d[o] = ax;
    d[o + 1] = az;
    d[o + 2] = bx;
    d[o + 3] = bz;
    d[o + 4] = r;
    d[o + 5] = h0;
    d[o + 6] = h1;
    d[o + 7] = kind;
  }

  /** A skier for the next picture. `ground` is the height of the snow below, `off` the distance from the focus. */
  figure(s: SkierState, ground: number, off: number): void {
    const b = this.moving;
    if (off > 1.5) this.others = true;
    const c = s.com;
    if (s.mode === 'crash') {
      const p = s.ragdoll;
      for (let i = 0; i < 45; i += 3) this.put(b, p[i] - 0.09, p[i + 2], p[i] + 0.09, p[i + 2], 0.09, p[i + 1] - ground, p[i + 1] - ground, LIMB);
      return;
    }
    const [l, r] = s.skis;
    const onSkis = s.carry < 0.5;
    // On a chair the skis hang in the air, whatever they last touched.
    const down = !s.lift?.seat && (l.contact || r.contact);
    if (down) ground = l.contact && r.contact ? Math.min(l.pos.y, r.pos.y) : l.contact ? l.pos.y : r.pos.y;
    const hc = c.y - ground;
    if (hc > 6) return;
    let fx = 0;
    let fy = 0;
    let fz = 0;
    for (let k = 0; k < 2; k++) {
      const q = s.skis[k];
      // Each foot stands on its own piece of the slope.
      const y = down && q.contact ? 0 : Math.max(0, q.pos.y - ground);
      const x = onSkis ? q.pos.x : c.x + Math.cos(s.heading) * (k ? 0.12 : -0.12);
      const z = onSkis ? q.pos.z : c.z + Math.sin(s.heading) * (k ? 0.12 : -0.12);
      const h = onSkis ? y : 0;
      fx += x / 2;
      fy += (onSkis ? q.pos.y : c.y - 0.95) / 2;
      fz += z / 2;
      if (onSkis)
        // Only the flat part: under the raised shovel and tail the light comes in.
        this.put(b, x - q.fwd.x * 0.58, z - q.fwd.z * 0.58, x + q.fwd.x * 0.64, z + q.fwd.z * 0.64, 0.05, y, y, SKI);
      const own = c.y - q.pos.y + y;
      this.put(b, x, z, c.x, c.z, 0.085, h + 0.06, onSkis ? own : 0.95, LIMB);
    }
    const ux = c.x - fx;
    const uy = Math.max(0.2, c.y - fy);
    const uz = c.z - fz;
    const n = 0.55 / Math.hypot(ux, uy, uz);
    const h = c.y - fy + (onSkis && !down ? Math.max(0, fy - ground) : 0);
    this.put(b, c.x, c.z, c.x + ux * n, c.z + uz * n, 0.19, h, h + uy * n, LIMB);
  }

  private gather(x0: number, z0: number): void {
    const b = this.standing;
    b.count = 0;
    const { trees, fixed, walls } = this.things!;
    const x1 = x0 + SPAN[2];
    const z1 = z0 + SPAN[2];
    for (let i = 0; i < walls.length; i += 7) {
      const ax = walls[i];
      const az = walls[i + 1];
      const bx = walls[i + 2];
      const bz = walls[i + 3];
      if (Math.max(ax, bx) < x0 - 16 || Math.min(ax, bx) > x1 + 16 || Math.max(az, bz) < z0 - 16 || Math.min(az, bz) > z1 + 16) continue;
      this.put(b, ax, az, bx, bz, walls[i + 6], walls[i + 4], walls[i + 5], WALL);
    }
    for (let i = 0; i < fixed.length; i += 8) {
      if (fixed[i] < x0 - 9 || fixed[i] > x1 + 9 || fixed[i + 1] < z0 - 9 || fixed[i + 1] > z1 + 9) continue;
      this.put(b, fixed[i], fixed[i + 1], fixed[i + 2], fixed[i + 3], fixed[i + 4], fixed[i + 5], fixed[i + 6], POST);
    }
    for (let i = 0; i < trees.length; i += 5) {
      const x = trees[i];
      const z = trees[i + 1];
      if (x < x0 - 8 || x > x1 + 8 || z < z0 - 8 || z > z1 + 8) continue;
      this.put(b, x, z, x, z, Math.max(0.35, trees[i + 3]), trees[i + 4], 0, TREE);
    }
  }

  /** Draws the windows for this picture. The figures have to be handed over again for the next one. */
  render(focus: V3): void {
    const m = this.moving;
    const w = this.windows;
    if (this.things) {
      const x = (Math.round(focus.x / STEP) - 0.5 * (SPAN[2] / STEP)) * STEP;
      const z = (Math.round(focus.z / STEP) - 0.5 * (SPAN[2] / STEP)) * STEP;
      if (this.stale || x !== w[2].x || z !== w[2].y) {
        w[2].x = x;
        w[2].y = z;
        this.gather(x, z);
        this.draw(2, this.standing, this.scenes[1]);
        this.stale = false;
      }
    }
    for (let k = 0; k < 2; k++) {
      // Whole texels, so that the pattern stays fixed to the ground.
      const t = SPAN[k] / this.size;
      w[k].x = Math.round((focus.x - SPAN[k] / 2) / t) * t;
      w[k].y = Math.round((focus.z - SPAN[k] / 2) / t) * t;
      const none = m.count === 0 || (k === 1 && !this.others);
      if (none && this.empty[k]) continue;
      if (none) m.count = 0;
      this.draw(k, m, this.scenes[0]);
      this.empty[k] = none;
    }
    m.count = 0;
    this.others = false;
  }

  private draw(layer: number, b: Batch, scene: Scene): void {
    const r = this.renderer;
    b.geometry.instanceCount = b.count;
    if (layer !== 1 && b.count > 0) {
      b.buffer.clearUpdateRanges();
      b.buffer.addUpdateRange(0, b.count * F);
      b.buffer.needsUpdate = true;
    }
    this.uWin.value.copy(this.windows[layer]);
    this.material.uniformsNeedUpdate = true;
    r.setRenderTarget(this.target, layer);
    r.setClearColor(0xffffff, 1);
    r.clear(true, false, false);
    r.setClearColor(0x000000, 0);
    if (b.count > 0) r.render(scene, this.camera);
  }

  dispose(): void {
    this.target.dispose();
    this.material.dispose();
    this.moving.geometry.dispose();
    this.standing.geometry.dispose();
  }
}

interface Batch {
  geometry: InstancedBufferGeometry;
  buffer: InstancedInterleavedBuffer;
  data: Float32Array;
  max: number;
  count: number;
}

function batch(max: number): Batch {
  const data = new Float32Array(max * F);
  const buffer = new InstancedInterleavedBuffer(data, F, 1);
  buffer.setUsage(DynamicDrawUsage);
  const geometry = new InstancedBufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array([-1, -1, 1, -1, 1, 1, -1, -1, 1, 1, -1, 1]), 2));
  geometry.setAttribute('i0', new InterleavedBufferAttribute(buffer, 4, 0));
  geometry.setAttribute('i1', new InterleavedBufferAttribute(buffer, 4, 4));
  geometry.instanceCount = 0;
  geometry.boundingSphere = new Sphere();
  return { geometry, buffer, data, max, count: 0 };
}

/** Share of the skylight that bodies leave to the snow at world xz. */
export const CONTACT_GLSL = /* glsl */ `
uniform sampler2DArray tContact;
uniform vec4 uContact[3];
float contactLight(vec2 p){
  float c = 1.0;
  vec2 uv = (p-uContact[2].xy)*uContact[2].z, e = min(uv,1.0-uv);
  float k = smoothstep(0.0,0.1,min(e.x,e.y));
  if (k <= 0.0) return c;
  c = mix(1.0,textureLod(tContact,vec3(uv,2.0),0.0).r,k);
  uv = (p-uContact[1].xy)*uContact[1].z; e = min(uv,1.0-uv);
  k = smoothstep(0.0,0.1,min(e.x,e.y));
  if (k <= 0.0) return c;
  vec2 near = (p-uContact[0].xy)*uContact[0].z;
  e = min(near,1.0-near);
  float k0 = smoothstep(0.0,0.1,min(e.x,e.y)), m = 1.0;
  if (k0 < 1.0) m = mix(1.0,textureLod(tContact,vec3(uv,1.0),0.0).r,k);
  if (k0 > 0.0) m = mix(m,textureLod(tContact,vec3(near,0.0),0.0).r,k0);
  return c*m;
}
`;
