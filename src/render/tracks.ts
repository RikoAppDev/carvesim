import {
  BufferAttribute,
  CustomBlending,
  DoubleSide,
  DynamicDrawUsage,
  GLSL3,
  HalfFloatType,
  InstancedBufferGeometry,
  InstancedInterleavedBuffer,
  InterleavedBufferAttribute,
  LinearFilter,
  LinearMipmapLinearFilter,
  Mesh,
  OneFactor,
  OneMinusSrcAlphaFactor,
  OrthographicCamera,
  RawShaderMaterial,
  RepeatWrapping,
  RGFormat,
  Scene,
  Sphere,
  Vector2,
  Vector4,
  WebGLRenderTarget,
  type IUniform,
  type WebGLRenderer,
} from 'three';
import { SEG_STRIDE, type SkiState } from '../core/types';
import { PRECISION } from './pass';

/** Edge length of the world square covered by each level, metres. */
export const TRACK_SIZE = [24, 96, 384] as const;
/** Floats per stored piece; see the vertex shader for the layout. */
const F = 16;
const CELL = 8;
const BUCKETS = 1 << 16;
const BATCH = 6144;
const SKI_HALF = 0.045;
/** Print of a ski that stands, from tail to tip: share of the length, of the width and of the depth. */
const STOOD = [[-0.02, 0.35, 0], [0.05, 1, 0.9], [0.45, 0.95, 1], [0.82, 1.05, 0.85], [0.95, 0.75, 0.35], [1.02, 0.2, 0]] as const;
/** Half length and half width of the sole of a ski boot, metres. */
const SOLE = [0.157, 0.05] as const;

const VERT = /* glsl */ `${PRECISION}
in vec2 position;
in vec4 i0; // piece: end points A.xz, B.xz        rect: min, max         well: centre, radius, depth
in vec4 i1; // lateral vectors at A and B, length = half width
in vec4 i2; // depth A, depth B, margin, type (0 piece, 1 rect, 2 well) + skid * 0.99
in vec4 i3; // torus copy, arc length at A, flags (1 thrown to the right, 2 no left rim, 4 no right rim, 8 boot print) + offset from the middle of both skis, loose snow depth
uniform float uSize, uTexel;
out vec2 vP;
out vec4 vA;
out vec4 vB;
flat out float vType;
void main(){
  vec2 p, mid;
  vType = floor(i2.w);
  float skid = fract(i2.w);
  if (vType == 1.0){
    p = mix(i0.xy,i0.zw,position*0.5+0.5);
    mid = 0.5*(i0.xy+i0.zw);
    vA = vec4(0.0); vB = vec4(0.0);
  } else if (vType == 2.0){
    p = i0.xy + position*i0.z*2.2;
    mid = i0.xy;
    vA = vec4(position*2.2, i0.w, i0.z);
    vB = i3;
  } else {
    float t = position.y*0.5+0.5;
    vec2 lat = mix(i1.xy,i1.zw,t);
    float hw = length(lat);
    float drawn = max(hw, uTexel*0.7);
    float ext = drawn+i2.z+uTexel;
    vec2 along = i0.zw-i0.xy;
    float len = max(length(along),1e-4);
    // A sliver of overlap hides hairlines between pieces.
    // A print also has a rim at the toe and the heel.
    float over = mod(floor(i3.z*0.125),2.0) == 1.0 ? i2.z+uTexel : uTexel*0.5;
    p = mix(i0.xy,i0.zw,t) + lat/max(hw,1e-4)*(position.x*ext) + along/len*(position.y*over);
    mid = 0.5*(i0.xy+i0.zw);
    vA = vec4(position.x*ext, drawn, mix(i2.x,i2.y,t), hw/drawn);
    vB = vec4(i3.y+t*len+(over > uTexel*0.5 ? position.y*over : 0.0), i3.z, skid, i3.w);
  }
  vP = p;
  // Torus tile of the middle, plus the copy index for pieces that cross a seam.
  float copy = floor(i3.x);
  vec2 off = vec2(mod(copy,3.0), floor(copy/3.0))-1.0;
  vec2 q = p/uSize - floor(mid/uSize) + off;
  gl_Position = vec4(q*2.0-1.0, 0.0, 1.0);
}`;

const FRAG = /* glsl */ `${PRECISION}
in vec2 vP;
in vec4 vA;
in vec4 vB;
flat in float vType;
uniform vec4 uRect;
uniform float uTexel;
out vec4 outColor;
float h11(float p){ p = fract(p*0.1031); p *= p+33.33; p *= p+p; return fract(p); }
float n1(float x){ float i = floor(x), f = x-i; f = f*f*(3.0-2.0*f); return mix(h11(i),h11(i+1.0),f)*2.0-1.0; }
float h21(vec2 p){ vec3 q = fract(vec3(p.xyx)*0.1031); q += dot(q,q.yzx+33.33); return fract((q.x+q.y)*q.z); }
float n2(vec2 x){ vec2 i = floor(x), f = x-i; f = f*f*(3.0-2.0*f);
  return mix(mix(h21(i),h21(i+vec2(1,0)),f.x),mix(h21(i+vec2(0,1)),h21(i+vec2(1,1)),f.x),f.y)*2.0-1.0; }
void main(){
  if (vP.x<uRect.x || vP.y<uRect.y || vP.x>=uRect.z || vP.y>=uRect.w) discard;
  if (vType == 1.0){ outColor = vec4(0.0,0.0,0.0,1.0); return; }
  if (vType == 2.0){
    // Tree well: hollow at the trunk, a soft mound outside, needles and lumps fallen from the branches.
    float r = length(vA.xy);
    float w = n2(vP*1.7)*0.18;
    float well = -vA.z*exp(-pow(r*(1.15+w),2.0)*2.2);
    float mound = vA.z*0.35*exp(-pow((r-1.25+w)*2.6,2.0));
    float a = smoothstep(2.2,1.5,r);
    float lumps = 0.03*max(0.0,n2(vP*6.0))*a;
    outColor = vec4((well+mound+lumps)*a, 0.25*a, 0.0, 0.0);
    return;
  }
  float x = vA.x, hw = vA.y, depth = vA.z, thin = vA.w;
  int flags = int(vB.y);
  float xs = vA.x+(fract(vB.y)-0.5)*4.0;
  float s = vB.x, side = (flags&1) == 1 ? 1.0 : -1.0, skid = vB.z, loose = vB.w;
  if ((flags&8) != 0){
    // Sole of a ski boot: broad at the ball, narrow at the waist, round at both ends. s runs from the heel to the toe.
    float y = s-0.157, soft = clamp(loose*4.0,0.0,1.0);
    float w = 0.037+0.012*smoothstep(-0.03,0.07,y)-0.006*exp(-pow((y+0.03)/0.035,2.0));
    float crumble = (n2(vP*41.0)*0.55+n2(vP*97.0)*0.3)*mix(0.006,0.016,soft)*step(uTexel,0.03);
    vec2 q = abs(vec2(x,y))-vec2(w,0.157)+0.034;
    float sd = length(max(q,0.0))+min(max(q.x,q.y),0.0)-0.034+crumble;
    float wall = max(uTexel*0.8, mix(0.007,0.02+0.12*depth,soft));
    float inside = smoothstep(wall,-wall,sd);
    // The weight rolls over the ball of the foot; the arch hardly touches firm snow.
    float press = 0.86+0.2*smoothstep(-0.02,0.12,y)-0.22*(1.0-soft)*exp(-pow((y+0.025)/0.03,2.0));
    float bed = -depth*press+0.0022*n2(vP*60.0)*step(uTexel,0.03);
    float rw = 0.014+0.2*depth, r = (sd-rw*0.9)/rw;
    float rim = exp(-r*r)*(1.0-inside)*smoothstep(rw*3.4,rw*2.0,sd);
    float heap = depth*mix(0.12,0.3,soft)*(0.6+0.5*n2(vP*31.0)+0.3*n2(vP*13.0));
    float cover = clamp(rim*1.4,0.0,1.0);
    outColor = vec4(bed*inside+heap*rim*cover, 0.6*inside+0.3*rim*cover, 0.0, inside+cover*(1.0-inside))*thin;
    return;
  }
  bool open = x > 0.0 ? (flags&4) == 0 : (flags&2) == 0;
  float soft = clamp(loose*8.0,0.0,1.0);
  float ax = abs(x);
  // Where the ski swept sideways through loose snow, the walls slide to their angle of repose.
  float swept = soft*smoothstep(0.1,0.6,skid);
  float e = max(uTexel*0.8, mix(mix(0.008,0.035,soft), 0.55*depth+0.02, swept));
  // Skis that slide sideways: shovel and tail rise from the snow, so the band gets shallower towards its ends.
  e = max(e, skid*min(0.3*hw, 0.22));
  // Broken, crumbling borders: strong in hard skidded snow, gentle in powder.
  float ragged = (n1(s*(9.0-7.0*soft)+side*17.0)*0.5+n1(s*31.0)*mix(0.5,0.12,soft))*mix(0.26,0.13,soft)*min(hw,0.12)*step(uTexel,0.03);
  ragged += swept*(0.09*n2(vP*1.9)+0.05*n2(vP*5.3)+0.5*e);
  float inside = smoothstep(hw+e, hw-e, ax+ragged);
  // Edge trench: deepest at the biting side, flat when the ski is flat or skidding.
  float cut = mix(0.5+0.5*x*side/hw, 1.0, max(skid,soft));
  float h = -depth*mix(0.35+0.65*clamp(cut,0.0,1.0),1.0,soft);
  // Part of the thrown snow falls back in, most of it along the walls.
  float back = 0.3+0.28*n2(vP*2.3)+0.14*n2(vP*7.0)+0.05*n2(vP*19.0)*step(uTexel,0.03);
  h *= 1.0-swept*clamp(back+0.35*smoothstep(0.45,1.0,ax/hw),0.0,0.8);
  // Brushed streaks along the travel direction of a skidding edge.
  float fine = step(uTexel,0.03);
  h += skid*(1.0-soft)*0.006*(n1(xs*55.0+s*0.25)+0.6*n1(xs*130.0+7.0+s*0.4))*fine;
  h += skid*(1.0-soft)*0.0025*n1(s*7.0+xs*2.0)*fine;
  // Displaced snow: rims in powder, a loose windrow on the downhill side of a skid.
  float rw = 0.025+0.22*depth+0.035*skid;
  float d = (ax-hw-rw*0.8)/rw;
  float rim = open ? exp(-d*d)*step(0.0,ax-hw+rw) : 0.0;
  float sd = mix(0.55, 0.5+0.5*sign(x*side), clamp(skid*1.5,0.0,1.0));
  float lumps = 0.65+0.35*n2(vP*34.0)+0.3*n2(vP*13.0);
  float rimH = (0.32*depth*soft + (0.3*depth+0.012*skid)*(1.0-soft))*sd*lumps;
  float edge = smoothstep(hw+rw*2.8, hw+rw*1.6, ax);
  // Premultiplied: the trench covers what was there, the rim only as far as it reaches.
  float outer = (1.0-inside)*edge*clamp(rim*1.5,0.0,1.0);
  outColor = vec4(h*inside+rimH*rim*outer, mix(0.95,0.8,soft)*inside+0.55*rim*outer, 0.0, inside+outer)*thin;
}`;

interface SkiMemory {
  active: boolean;
  /** Ski position at the last piece; x and z are the middle of the band it touched. */
  px: number;
  pz: number;
  x: number;
  z: number;
  lx: number;
  lz: number;
  depth: number;
  s: number;
  side: number;
  /** A ski that was put down and has not run since: its ends, its half width across, sinkage and loose snow. */
  stood: Float64Array | null;
}

interface Level {
  size: number;
  texel: number;
  snap: number;
  target: WebGLRenderTarget;
  geometry: InstancedBufferGeometry;
  buffer: InstancedInterleavedBuffer;
  data: Float32Array;
  count: number;
  x0: number;
  z0: number;
  valid: boolean;
  /** First stored piece that is not yet drawn into this level. */
  drawn: number;
  scene: Scene;
  uniforms: Record<string, IUniform>;
}

/** Wells drawn around trunks when a strip of ground comes into the window. */
export type WellSource = (x0: number, z0: number, x1: number, z1: number, put: (x: number, z: number, r: number, depth: number) => void) => void;

/**
 * Persistent ski tracks. Pieces live in a ring buffer with a spatial hash; around the viewer they are drawn into
 * three world-aligned toroidal textures (height offset in metres, compaction). When a window scrolls, only the
 * newly exposed strips are cleared and redrawn from the hash.
 */
export class Tracks {
  readonly uniforms: Record<string, IUniform>;
  bytes = 0;
  /** Total number of pieces ever stored; the ring keeps the last `room`. */
  total = 0;

  private store: Float32Array;
  private next: Int32Array;
  private prev: Int32Array;
  private bucket: Int32Array;
  private head = new Int32Array(BUCKETS).fill(-1);
  private readonly found: Int32Array;
  private readonly levels: Level[] = [];
  private skis = new Map<number, SkiMemory>();
  private readonly camera = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly rects = new Float64Array(8);
  private readonly scratch = new Float32Array(F);
  private wells: WellSource | null = null;
  private focusX = 0;
  private focusZ = 0;
  private frame = 0;

  constructor(
    private readonly renderer: WebGLRenderer,
    size: number,
    levels: number,
    anisotropy: number,
    private readonly room: number,
  ) {
    this.store = new Float32Array(room * F);
    this.next = new Int32Array(room).fill(-1);
    this.prev = new Int32Array(room).fill(-1);
    this.bucket = new Int32Array(room).fill(-1);
    this.found = new Int32Array(room);
    for (let l = 0; l < levels; l++) this.levels.push(this.makeLevel(TRACK_SIZE[l], size, anisotropy));
    const tex = (l: number) => this.levels[Math.min(l, levels - 1)].target.texture;
    const world = (l: number) => TRACK_SIZE[Math.min(l, levels - 1)];
    this.uniforms = {
      tTrk0: { value: tex(0) },
      tTrk1: { value: tex(1) },
      tTrk2: { value: tex(2) },
      /** 1 / world size per level, w = texel count. */
      uTrkS: { value: new Vector4(1 / world(0), 1 / world(1), 1 / world(2), size) },
      /** Window centre relative to the camera, xz; z = number of levels. */
      uTrkC: { value: new Vector4(0, 0, levels, 0) },
    };
  }

  private makeLevel(size: number, px: number, anisotropy: number): Level {
    const target = new WebGLRenderTarget(px, px, {
      format: RGFormat,
      type: HalfFloatType,
      depthBuffer: false,
      generateMipmaps: true,
      minFilter: LinearMipmapLinearFilter,
      magFilter: LinearFilter,
      wrapS: RepeatWrapping,
      wrapT: RepeatWrapping,
      anisotropy,
    });
    this.bytes += px * px * 4 * 1.33;
    const data = new Float32Array(BATCH * F);
    const buffer = new InstancedInterleavedBuffer(data, F, 1);
    buffer.setUsage(DynamicDrawUsage);
    const geometry = new InstancedBufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(new Float32Array([-1, -1, 1, -1, 1, 1, -1, -1, 1, 1, -1, 1]), 2));
    for (let k = 0; k < 4; k++) geometry.setAttribute(`i${k}`, new InterleavedBufferAttribute(buffer, 4, k * 4));
    geometry.instanceCount = 0;
    geometry.boundingSphere = new Sphere();
    const uniforms = { uSize: { value: size }, uTexel: { value: size / px }, uRect: { value: new Vector4() } };
    const material = new RawShaderMaterial({
      glslVersion: GLSL3,
      vertexShader: VERT,
      fragmentShader: FRAG,
      uniforms,
      depthTest: false,
      depthWrite: false,
      transparent: true,
      side: DoubleSide,
      blending: CustomBlending,
      blendSrc: OneFactor,
      blendDst: OneMinusSrcAlphaFactor,
    });
    const mesh = new Mesh(geometry, material);
    mesh.frustumCulled = false;
    const scene = new Scene();
    scene.matrixWorldAutoUpdate = false;
    scene.add(mesh);
    return { size, texel: size / px, snap: size / 16, target, geometry, buffer, data, count: 0, x0: 0, z0: 0, valid: false, drawn: 0, scene, uniforms };
  }

  /** Goes on with the pieces of others, whose textures are gone. */
  inherit(old: Tracks): void {
    if (old.room !== this.room) return;
    this.store = old.store;
    this.next = old.next;
    this.prev = old.prev;
    this.bucket = old.bucket;
    this.head = old.head;
    this.skis = old.skis;
    this.total = old.total;
    this.invalidate();
  }

  setWells(source: WellSource | null): void {
    this.wells = source;
    this.invalidate();
  }

  /** Redraws all windows on the next update. */
  invalidate(): void {
    for (const l of this.levels) l.valid = false;
  }

  clear(): void {
    this.head.fill(-1);
    this.bucket.fill(-1);
    this.total = 0;
    this.skis.clear();
    for (const l of this.levels) {
      l.drawn = 0;
      l.valid = false;
    }
  }

  /** Records the ground touched by one ski since the previous call. The skis of a pair have the ids 2n and 2n + 1. */
  add(id: number, ski: SkiState): void {
    let m = this.skis.get(id);
    if (!m) {
      m = { active: false, px: 0, pz: 0, x: 0, z: 0, lx: 0, lz: 0, depth: 0, s: 0, side: 1, stood: null };
      this.skis.set(id, m);
    }
    const px = ski.pos.x;
    const pz = ski.pos.z;
    const dx = px - m.px;
    const dz = pz - m.pz;
    const dist = Math.hypot(dx, dz);
    if (!ski.contact || ski.load < 5) {
      if (ski.lifted) this.leave(m);
      // A chattering ski leaves one rough band, not a row of separate prints.
      if (dist > 1.3 || ski.lifted) m.active = false;
      return;
    }
    const far = Math.hypot(px - this.focusX, pz - this.focusZ);
    const step = far < 40 ? 0.3 : far < 160 ? 0.8 : 1.6;
    if (m.active && dist < step) {
      if (m.stood) this.stand(m, ski);
      return;
    }
    const jump = !m.active || dist > 6;
    this.leave(m);

    const tx = jump ? ski.fwd.x : dx / dist;
    const tz = jump ? ski.fwd.z : dz / dist;
    // Lateral axis: right of the travel direction, seen from above.
    const rx = -tz;
    const rz = tx;
    let lo = 1e9;
    let hi = -1e9;
    let load = 0;
    let depth = 0;
    let groomed = 0;
    const seg = ski.segments;
    for (let o = 0; o + SEG_STRIDE <= seg.length; o += SEG_STRIDE) {
      const f = seg[o + 4];
      if (f <= 1) continue;
      const u = (seg[o] - px) * rx + (seg[o + 2] - pz) * rz;
      if (u < lo) lo = u;
      if (u > hi) hi = u;
      load += f;
      depth += seg[o + 3] * f;
      groomed += seg[o + 6] * f;
    }
    if (load <= 0) return;
    depth /= load;
    groomed /= load;
    const loose = Math.max(0, 1 - groomed) * Math.max(0.05, depth);
    const edge = Math.abs(ski.edge);
    const bite = Math.min(SKI_HALF, Math.max(0.012, (0.5 * Math.max(depth, 0.004)) / Math.max(0.12, Math.tan(Math.min(1.35, edge)))));
    const contact = groomed > 0.5 ? bite : SKI_HALF + 0.02;
    const spread = Math.max(0, hi - lo) / 2;
    // The bow of a carving ski follows its own path, so only spread beyond that is a skid.
    const skidW = Math.max(0, spread - 0.05);
    const half = contact + skidW;
    const mid = ((lo + hi) / 2) * Math.min(1, skidW / 0.12);
    const cx = px + rx * mid;
    const cz = pz + rz * mid;
    const skid = Math.min(1, skidW / 0.25);
    const side = ski.edge >= 0 ? 1 : -1;
    const lx = rx * half;
    const lz = rz * half;
    const d = Math.max(0.004 + 0.01 * Math.min(1, edge), depth);
    let flags = (side > 0 ? 1 : 0) + 0.5;
    // Where the bands of both skis overlap there is no rim between them.
    const o = this.skis.get(id ^ 1);
    if (o?.active) {
      const gap = (o.x - cx) * rx + (o.z - cz) * rz;
      if (Math.abs(gap) < half + Math.hypot(o.lx, o.lz) + 0.03) flags += (gap > 0 ? 4 : 2) - Math.max(-0.45, Math.min(0.45, gap / 8));
    }
    if (jump) {
      m.s = ((id >> 1) * 7.31) % 50;
      m.stood = new Float64Array(8);
      this.stand(m, ski);
    } else {
      this.push(m.x, m.z, cx, cz, m.lx, m.lz, lx, lz, m.depth, d, skid, flags, loose, m.s);
      m.s = (m.s + dist) % 400;
    }
    m.active = true;
    m.px = px;
    m.pz = pz;
    m.x = cx;
    m.z = cz;
    m.lx = lx;
    m.lz = lz;
    m.depth = d;
    m.side = side;
  }

  /** Remembers where a ski stands; the deepest state counts. */
  private stand(m: SkiMemory, ski: SkiState): void {
    const seg = ski.segments, w = m.stood!, last = Math.floor(seg.length / SEG_STRIDE - 1) * SEG_STRIDE;
    let load = 0, depth = 0, groomed = 0;
    for (let o = 0; o <= last; o += SEG_STRIDE) {
      const f = seg[o + 4];
      if (f <= 1) continue;
      load += f;
      depth += seg[o + 3] * f;
      groomed += seg[o + 6] * f;
    }
    if (load <= 0 || depth / load < w[6]) return;
    depth /= load;
    groomed /= load;
    const dx = seg[last] - seg[0], dz = seg[last + 2] - seg[2], l = Math.hypot(dx, dz) || 1;
    const edge = Math.min(1.35, Math.abs(ski.edge));
    const half = groomed > 0.5 ? Math.min(SKI_HALF, Math.max(0.012, (0.5 * Math.max(depth, 0.004)) / Math.max(0.12, Math.tan(edge)))) : SKI_HALF + 0.015;
    w[0] = seg[0];
    w[1] = seg[2];
    w[2] = seg[last];
    w[3] = seg[last + 2];
    w[4] = (-dz / l) * half;
    w[5] = (dx / l) * half;
    w[6] = Math.max(0.004 + 0.01 * Math.min(1, edge), depth);
    w[7] = Math.max(0, 1 - groomed) * Math.max(0.05, depth);
  }

  /** The print of a ski that is lifted or starts to run from where it stood. */
  private leave(m: SkiMemory): void {
    const w = m.stood;
    if (!w) return;
    m.stood = null;
    if (w[6] <= 0) return;
    /* The tail runs out short, the shovel long and shallow. */
    const flags = (m.side > 0 ? 1 : 0) + 0.5;
    for (let i = 1; i < STOOD.length; i++) {
      const [a, wa, da] = STOOD[i - 1], [b, wb, db] = STOOD[i];
      this.push(
        w[0] + (w[2] - w[0]) * a, w[1] + (w[3] - w[1]) * a, w[0] + (w[2] - w[0]) * b, w[1] + (w[3] - w[1]) * b,
        w[4] * wa, w[5] * wa, w[4] * wb, w[5] * wb, w[6] * da, w[6] * db, 0, flags, w[7], m.s + a * 1.7,
      );
    }
  }

  /** The print of a ski boot with its middle at x, z and the toe towards fx, fz (unit vector). */
  print(x: number, z: number, fx: number, fz: number, depth: number, groomed: number): void {
    const [l, w] = SOLE;
    const rx = -fz * w;
    const rz = fx * w;
    const loose = Math.max(0, 1 - groomed) * Math.max(0.05, depth);
    this.push(x - fx * l, z - fz * l, x + fx * l, z + fz * l, rx, rz, rx, rz, depth, depth, 0, 8.5, loose, 0);
  }

  private push(
    ax: number, az: number, bx: number, bz: number, lax: number, laz: number, lbx: number, lbz: number,
    da: number, db: number, skid: number, flags: number, loose: number, s: number,
  ): void {
    const k = this.total % this.room;
    if (this.bucket[k] >= 0) this.unlink(k);
    const o = k * F;
    const d = this.store;
    d[o] = ax;
    d[o + 1] = az;
    d[o + 2] = bx;
    d[o + 3] = bz;
    d[o + 4] = lax;
    d[o + 5] = laz;
    d[o + 6] = lbx;
    d[o + 7] = lbz;
    d[o + 8] = da;
    d[o + 9] = db;
    d[o + 10] = 0.08 + 0.75 * Math.max(da, db) + 0.12 * skid;
    d[o + 11] = skid * 0.99;
    d[o + 12] = 4;
    d[o + 13] = s;
    d[o + 14] = flags;
    d[o + 15] = loose;
    const b = hashCell(Math.floor((ax + bx) / 2 / CELL), Math.floor((az + bz) / 2 / CELL));
    this.bucket[k] = b;
    this.prev[k] = -1;
    this.next[k] = this.head[b];
    if (this.head[b] >= 0) this.prev[this.head[b]] = k;
    this.head[b] = k;
    this.total++;
  }

  private unlink(k: number): void {
    const p = this.prev[k];
    const n = this.next[k];
    if (p >= 0) this.next[p] = n;
    else this.head[this.bucket[k]] = n;
    if (n >= 0) this.prev[n] = p;
    this.bucket[k] = -1;
  }

  /** Scrolls the windows to the viewer and draws what is new. */
  update(focusX: number, focusZ: number, camX: number, camZ: number): void {
    this.focusX = focusX;
    this.focusZ = focusZ;
    this.frame++;
    const c = this.uniforms.uTrkC.value as Vector4;
    c.x = focusX - camX;
    c.y = focusZ - camZ;
    for (let i = 0; i < this.levels.length; i++) {
      const l = this.levels[i];
      const x0 = (Math.round(focusX / l.snap) - 8) * l.snap;
      const z0 = (Math.round(focusZ / l.snap) - 8) * l.snap;
      const moved = !l.valid || x0 !== l.x0 || z0 !== l.z0;
      // Coarser windows are farther away: their new pieces may wait a few frames.
      const due = this.total > l.drawn && this.frame % (i === 0 ? 1 : i === 1 ? 2 : 6) === 0;
      if (moved) this.scroll(l, x0, z0);
      if (due) {
        const from = Math.max(l.drawn, this.total - this.room);
        (l.uniforms.uRect.value as Vector4).set(l.x0, l.z0, l.x0 + l.size, l.z0 + l.size);
        for (let n = from; n < this.total; n++) this.emit(l, n % this.room, l.x0, l.z0, l.x0 + l.size, l.z0 + l.size);
        l.drawn = this.total;
        this.flush(l, true);
      } else if (moved) {
        this.mips(l);
      }
    }
  }

  private scroll(l: Level, x0: number, z0: number): void {
    const s = l.size;
    const r = this.rects;
    let n = 0;
    const dx = x0 - l.x0;
    const dz = z0 - l.z0;
    if (!l.valid || Math.abs(dx) >= s || Math.abs(dz) >= s) {
      r[0] = x0;
      r[1] = z0;
      r[2] = x0 + s;
      r[3] = z0 + s;
      n = 1;
    } else {
      if (dx !== 0) {
        r[0] = dx > 0 ? l.x0 + s : x0;
        r[1] = z0;
        r[2] = dx > 0 ? x0 + s : l.x0;
        r[3] = z0 + s;
        n = 1;
      }
      if (dz !== 0) {
        r[n * 4] = x0;
        r[n * 4 + 1] = dz > 0 ? l.z0 + s : z0;
        r[n * 4 + 2] = x0 + s;
        r[n * 4 + 3] = dz > 0 ? z0 + s : l.z0;
        n++;
      }
    }
    l.x0 = x0;
    l.z0 = z0;
    l.valid = true;
    for (let k = 0; k < n; k++) this.redraw(l, r[k * 4], r[k * 4 + 1], r[k * 4 + 2], r[k * 4 + 3]);
  }

  private redraw(l: Level, x0: number, z0: number, x1: number, z1: number): void {
    (l.uniforms.uRect.value as Vector4).set(x0, z0, x1, z1);
    const s = l.size;
    // Clearing rectangles are cut at the torus seams.
    for (let tz = Math.floor(z0 / s); tz * s < z1; tz++)
      for (let tx = Math.floor(x0 / s); tx * s < x1; tx++) {
        const o = l.count++ * F;
        const d = l.data;
        d.fill(0, o, o + F);
        d[o] = Math.max(x0, tx * s);
        d[o + 1] = Math.max(z0, tz * s);
        d[o + 2] = Math.min(x1, (tx + 1) * s);
        d[o + 3] = Math.min(z1, (tz + 1) * s);
        d[o + 11] = 1;
        d[o + 12] = 4;
      }
    if (this.wells && l.size < 300) {
      this.wells(x0 - 4, z0 - 4, x1 + 4, z1 + 4, (x, z, r, depth) => this.emitWell(l, x, z, r, depth, x0, z0, x1, z1));
    }
    const i0 = Math.floor((x0 - 5) / CELL);
    const i1 = Math.floor((x1 + 5) / CELL);
    const j0 = Math.floor((z0 - 5) / CELL);
    const j1 = Math.floor((z1 + 5) / CELL);
    let n = 0;
    const st = this.store;
    for (let j = j0; j <= j1; j++)
      for (let i = i0; i <= i1; i++) {
        for (let k = this.head[hashCell(i, j)]; k >= 0; k = this.next[k]) {
          const o = k * F;
          // Buckets are shared by distant cells: accept only pieces of this one.
          if (Math.floor((st[o] + st[o + 2]) / 2 / CELL) !== i || Math.floor((st[o + 1] + st[o + 3]) / 2 / CELL) !== j) continue;
          this.found[n++] = k;
        }
      }
    if (n > 0) {
      // Oldest first, so that later tracks cut through earlier ones.
      const start = this.total > this.room ? this.total % this.room : 0;
      const list = this.found.subarray(0, n);
      for (let k = 0; k < n; k++) list[k] = (list[k] - start + this.room) % this.room;
      list.sort();
      for (let k = 0; k < n; k++) this.emit(l, (list[k] + start) % this.room, x0, z0, x1, z1);
    }
    this.flush(l, false);
  }

  private emitWell(l: Level, x: number, z: number, r: number, depth: number, x0: number, z0: number, x1: number, z1: number): void {
    const e = r * 2.2;
    if (x + e < x0 || x - e > x1 || z + e < z0 || z - e > z1) return;
    const d = this.scratch;
    d[0] = x;
    d[1] = z;
    d[2] = r;
    d[3] = depth;
    d[11] = 2;
    this.copies(l, x - e, z - e, x + e, z + e, x, z, d, 0);
  }

  private emit(l: Level, k: number, x0: number, z0: number, x1: number, z1: number): void {
    const a = k * F;
    const s = this.store;
    const e = Math.max(Math.abs(s[a + 4]) + Math.abs(s[a + 5]), Math.abs(s[a + 6]) + Math.abs(s[a + 7])) + s[a + 10] + 2 * l.texel;
    const lx = Math.min(s[a], s[a + 2]) - e;
    const hx = Math.max(s[a], s[a + 2]) + e;
    const lz = Math.min(s[a + 1], s[a + 3]) - e;
    const hz = Math.max(s[a + 1], s[a + 3]) + e;
    if (hx < x0 || lx > x1 || hz < z0 || lz > z1) return;
    this.copies(l, lx, lz, hx, hz, (s[a] + s[a + 2]) / 2, (s[a + 1] + s[a + 3]) / 2, s, a);
  }

  /** Writes one instance, plus shifted copies when the piece crosses a torus seam. */
  private copies(l: Level, lx: number, lz: number, hx: number, hz: number, mx: number, mz: number, src: Float32Array, from: number): void {
    const s = l.size;
    const tx = Math.floor(mx / s);
    const tz = Math.floor(mz / s);
    const ax = lx < tx * s ? 1 : hx > (tx + 1) * s ? -1 : 0;
    const az = lz < tz * s ? 1 : hz > (tz + 1) * s ? -1 : 0;
    for (let k = 0; k < 4; k++) {
      const ox = k & 1 ? ax : 0;
      const oz = k & 2 ? az : 0;
      if ((k & 1 && !ax) || (k & 2 && !az)) continue;
      if (l.count >= BATCH) this.flush(l, false);
      const o = l.count++ * F;
      for (let c = 0; c < F; c++) l.data[o + c] = src[from + c];
      l.data[o + 12] = ox + 1 + (oz + 1) * 3;
    }
  }

  private flush(l: Level, withMips: boolean): void {
    if (l.count > 0) {
      l.geometry.instanceCount = l.count;
      l.buffer.clearUpdateRanges();
      l.buffer.addUpdateRange(0, l.count * F);
      l.buffer.needsUpdate = true;
      l.target.texture.mipmapsAutoUpdate = withMips;
      this.renderer.setRenderTarget(l.target);
      this.renderer.render(l.scene, this.camera);
      l.count = 0;
    } else if (withMips) this.mips(l);
  }

  private mips(l: Level): void {
    l.target.texture.mipmapsAutoUpdate = true;
    l.geometry.instanceCount = 0;
    this.renderer.setRenderTarget(l.target);
    this.renderer.render(l.scene, this.camera);
  }

  compile(): Scene[] {
    return this.levels.map((l) => l.scene);
  }

  dispose(): void {
    for (const l of this.levels) {
      l.target.dispose();
      l.geometry.dispose();
    }
  }
}

function hashCell(i: number, j: number): number {
  let h = Math.imul(i, 0x27d4eb2d) ^ Math.imul(j, 0x165667b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  return (h ^ (h >>> 13)) & (BUCKETS - 1);
}

/** Lookup of height offset and compaction. `p` is world xz, `rel` camera-relative xz. */
export const TRACKS_GLSL = /* glsl */ `
uniform sampler2D tTrk0, tTrk1, tTrk2;
uniform vec4 uTrkS, uTrkC;
/** Height offset for a vertex of a grid with the given cell size. */
float trackHeight(vec2 p, vec2 rel, float cell){
  vec2 d = abs(rel-uTrkC.xy);
  float m = max(d.x,d.y);
  if (m > 44.0) return 0.0;
  float fade = smoothstep(44.0,34.0,m);
  if (m < 11.0 && cell < 0.15){
    float a = textureLod(tTrk0,p*uTrkS.x,max(0.0,log2(cell*0.75*uTrkS.w*uTrkS.x))).r;
    if (m < 9.5) return a;
    return mix(a, textureLod(tTrk1,p*uTrkS.y,max(0.0,log2(cell*0.75*uTrkS.w*uTrkS.y))).r, (m-9.5)/1.5);
  }
  return textureLod(tTrk1,p*uTrkS.y,max(0.0,log2(cell*0.75*uTrkS.w*uTrkS.y))).r*fade;
}
vec4 trackTap(sampler2D t, vec2 uv, float o, float s, vec2 dx, vec2 dy){
  vec2 m = textureGrad(t,uv,dx,dy).rg, wide = textureLod(t,uv,3.0).rg;
  // Most of the ground is untouched.
  if (abs(m.x)+m.y+abs(wide.x)+wide.y < 2e-4) return vec4(0.0);
  float a = textureGrad(t,uv+vec2(o,0.0),dx,dy).r, b = textureGrad(t,uv-vec2(o,0.0),dx,dy).r;
  float c = textureGrad(t,uv+vec2(0.0,o),dx,dy).r, d = textureGrad(t,uv-vec2(0.0,o),dx,dy).r;
  return vec4(vec2(a-b,c-d)*(0.5*s/o), m);
}
/** xy: height gradient, z: height offset, w: compaction. */
vec4 trackSurface(vec2 p, vec2 rel, vec2 dx, vec2 dy){
  vec2 d = abs(rel-uTrkC.xy);
  float m = max(d.x,d.y);
  float px = 0.85/uTrkS.w;
  if (m < 11.2){
    vec4 a = trackTap(tTrk0,p*uTrkS.x,px,uTrkS.x,dx*uTrkS.x,dy*uTrkS.x);
    float k = smoothstep(9.0,11.2,m);
    if (k <= 0.0) return a;
    return mix(a, trackTap(tTrk1,p*uTrkS.y,px,uTrkS.y,dx*uTrkS.y,dy*uTrkS.y), k);
  }
  if (m < 44.0){
    vec4 a = trackTap(tTrk1,p*uTrkS.y,px,uTrkS.y,dx*uTrkS.y,dy*uTrkS.y);
    float k = smoothstep(36.0,44.0,m);
    if (k <= 0.0) return a;
    if (uTrkC.z < 2.5) return a*(1.0-k);
    return mix(a, trackTap(tTrk2,p*uTrkS.z,px,uTrkS.z,dx*uTrkS.z,dy*uTrkS.z), k);
  }
  if (m < 176.0 && uTrkC.z > 2.5)
    return trackTap(tTrk2,p*uTrkS.z,px,uTrkS.z,dx*uTrkS.z,dy*uTrkS.z)*smoothstep(176.0,150.0,m);
  return vec4(0.0);
}
`;
