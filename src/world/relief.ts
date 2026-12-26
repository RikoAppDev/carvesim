/**
 * Snow micro-relief, defined once for the CPU (physics) and once for the GPU (rendering).
 * Both versions use the same integer lattice hash, so the skis rest on exactly the surface that is drawn.
 */

export interface NoiseSample {
  v: number;
  dx: number;
  dz: number;
}

export function hash2(ix: number, iz: number): number {
  let h = Math.imul(ix, 0x27d4eb2d) ^ Math.imul(iz, 0x165667b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h ^= h >>> 13;
  return (h >>> 0) / 4294967296;
}

/** Quintic value noise in -1..1 with analytic derivatives (C2). */
export function noise2(x: number, z: number, out: NoiseSample): NoiseSample {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const ux = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
  const uz = fz * fz * fz * (fz * (fz * 6 - 15) + 10);
  const dux = 30 * fx * fx * (fx * (fx - 2) + 1);
  const duz = 30 * fz * fz * (fz * (fz - 2) + 1);
  const a = hash2(ix, iz) * 2 - 1;
  const b = hash2(ix + 1, iz) * 2 - 1;
  const c = hash2(ix, iz + 1) * 2 - 1;
  const d = hash2(ix + 1, iz + 1) * 2 - 1;
  const k = a - b - c + d;
  out.v = a + (b - a) * ux + (c - a) * uz + k * ux * uz;
  out.dx = dux * (b - a + k * uz);
  out.dz = duz * (c - a + k * ux);
  return out;
}

/** Wind drift of ungroomed snow: two octaves, wavelength and amplitude in metres. */
export const DRIFT = { l1: 18, a1: 0.18, l2: 7, a2: 0.03 } as const;

/** Moguls: staggered bumps on marked but ungroomed runs. */
export const MOGUL = { l: 4.4, a: 0.42 } as const;

const n1: NoiseSample = { v: 0, dx: 0, dz: 0 };

export function drift(x: number, z: number, out: NoiseSample): NoiseSample {
  noise2(x / DRIFT.l1, z / DRIFT.l1, n1);
  let v = n1.v * DRIFT.a1;
  let dx = (n1.dx * DRIFT.a1) / DRIFT.l1;
  let dz = (n1.dz * DRIFT.a1) / DRIFT.l1;
  noise2(x / DRIFT.l2 + 31.7, z / DRIFT.l2 - 12.3, n1);
  v += n1.v * DRIFT.a2;
  dx += (n1.dx * DRIFT.a2) / DRIFT.l2;
  dz += (n1.dz * DRIFT.a2) / DRIFT.l2;
  out.v = v;
  out.dx = dx;
  out.dz = dz;
  return out;
}

/** Bumps are the product of two crossed waves, so neighbouring rows are staggered by half a wavelength. */
export function mogul(x: number, z: number, out: NoiseSample): NoiseSample {
  const k = Math.PI / MOGUL.l;
  const u = (x + z) * k;
  const w = (x - z) * k;
  const su = Math.sin(u);
  const cu = Math.cos(u);
  const sw = Math.sin(w);
  const cw = Math.cos(w);
  const s = su * sw;
  const sx = k * (cu * sw + su * cw);
  const sz = k * (cu * sw - su * cw);
  out.v = MOGUL.a * 0.5 * s;
  out.dx = MOGUL.a * 0.5 * sx;
  out.dz = MOGUL.a * 0.5 * sz;
  return out;
}

/** GLSL ES 3.00 twin of the functions above. Returns vec3(value, d/dx, d/dz). Needs highp float and int. */
export const RELIEF_GLSL = /* glsl */ `
float rl_hash2(ivec2 p){
  uint h = (uint(p.x) * 0x27d4eb2du) ^ (uint(p.y) * 0x165667b1u);
  h = (h ^ (h >> 15)) * 0x85ebca6bu;
  h ^= h >> 13;
  return float(h) / 4294967296.0;
}
vec3 rl_noise2(vec2 p){
  vec2 ip = floor(p);
  vec2 f = p - ip;
  ivec2 i = ivec2(ip);
  vec2 u = f*f*f*(f*(f*6.0-15.0)+10.0);
  vec2 du = 30.0*f*f*(f*(f-2.0)+1.0);
  float a = rl_hash2(i)*2.0-1.0;
  float b = rl_hash2(i+ivec2(1,0))*2.0-1.0;
  float c = rl_hash2(i+ivec2(0,1))*2.0-1.0;
  float d = rl_hash2(i+ivec2(1,1))*2.0-1.0;
  float k = a-b-c+d;
  return vec3(a+(b-a)*u.x+(c-a)*u.y+k*u.x*u.y, du.x*(b-a+k*u.y), du.y*(c-a+k*u.x));
}
vec3 rl_drift(vec2 p){
  vec3 n = rl_noise2(p/${DRIFT.l1.toFixed(4)});
  vec3 r = vec3(n.x*${DRIFT.a1.toFixed(4)}, n.yz*${(DRIFT.a1 / DRIFT.l1).toFixed(8)});
  n = rl_noise2(p/${DRIFT.l2.toFixed(4)} + vec2(31.7,-12.3));
  return r + vec3(n.x*${DRIFT.a2.toFixed(4)}, n.yz*${(DRIFT.a2 / DRIFT.l2).toFixed(8)});
}
vec3 rl_mogul(vec2 p){
  const float k = ${(Math.PI / MOGUL.l).toFixed(8)};
  float u = (p.x+p.y)*k, w = (p.x-p.y)*k;
  float su = sin(u), cu = cos(u), sw = sin(w), cw = cos(w);
  return ${(MOGUL.a * 0.5).toFixed(6)} * vec3(su*sw, k*(cu*sw+su*cw), k*(cu*sw-su*cw));
}
`;
