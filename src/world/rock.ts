/**
 * Where the renderer shows bare rock, for physics and route finding. Mirrors the rule in render/snow-material.ts and
 * the noise of render/detail.ts; the relief of the rock textures themselves is replaced by its mean.
 */

const N = 512;
const TAU = Math.PI * 2;

const fract = (v: number) => v - Math.floor(v);
const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const step = (a: number, b: number, v: number) => {
  const t = clamp01((v - a) / (b - a));
  return t * t * (3 - 2 * t);
};

function hash(x: number, y: number): number {
  let a = fract(x * 0.1031);
  let b = fract(y * 0.1031);
  let c = a;
  const d = a * (b + 33.33) + b * (c + 33.33) + c * (a + 33.33);
  a += d;
  b += d;
  c += d;
  return fract((a + b) * c);
}

function corner(ix: number, iy: number, per: number, seed: number, dx: number, dy: number): number {
  const a = TAU * hash((((ix % per) + per) % per) + seed * 17.31, (((iy % per) + per) % per) + seed * 17.31);
  return Math.cos(a) * dx + Math.sin(a) * dy;
}

function gradientNoise(x: number, y: number, per: number, seed: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const u = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
  const v = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
  const a = corner(ix, iy, per, seed, fx, fy);
  const b = corner(ix + 1, iy, per, seed, fx - 1, fy);
  const c = corner(ix, iy + 1, per, seed, fx, fy - 1);
  const d = corner(ix + 1, iy + 1, per, seed, fx - 1, fy - 1);
  return 1.5 * (a + (b - a) * u + (c + (d - c) * u - (a + (b - a) * u)) * v);
}

function fbm(u: number, v: number, per: number, octaves: number, gain: number, seed: number): number {
  let s = 0;
  let a = 1;
  let n = 0;
  for (let k = 0; k < octaves; k++) {
    s += a * gradientNoise(u * per, v * per, per, seed + k);
    n += a;
    a *= gain;
    per *= 2;
  }
  return s / n;
}

/** Channels r, g and b of the noise texture; a texel is worked out when it is first read. */
const texels = [0, 1, 2].map(() => new Float32Array(N * N).fill(NaN));

function noise(channel: 0 | 1 | 2, u: number, v: number): number {
  const i = Math.floor(fract(u) * N) & (N - 1);
  const j = Math.floor(fract(v) * N) & (N - 1);
  const t = texels[channel];
  const o = j * N + i;
  if (t[o] === t[o]) return t[o];
  const x = (i + 0.5) / N;
  const y = (j + 0.5) / N;
  const w = channel === 0 ? 0.5 + 0.75 * fbm(x, y, 4, 6, 0.55, 1) : channel === 1 ? 0.5 + 0.75 * fbm(x, y, 13, 5, 0.55, 9) : 1 - Math.abs(fbm(x, y, 5, 5, 0.5, 21)) * 2.2;
  return (t[o] = clamp01(w));
}

/** Flattest ground, as tan of the slope, on which rock can show. */
export const ROCK_SLOPE = 0.5;

/**
 * Share of bare rock at a point, 0..1. `y` is the world height, `gx` and `gz` its gradient, `convex` the height above
 * the mean of the ring 7 m around over 7 m, `forest` the canopy cover, `groomed` 0..1.
 */
export function rockShare(x: number, y: number, z: number, gx: number, gz: number, convex: number, forest: number, groomed: number): number {
  const slope = Math.hypot(gx, gz);
  if (slope <= ROCK_SLOPE) return 0;
  const conv = (clamp01(0.5 + 0.9 * convex) - 0.5) * 2.2;
  const detail = noise(0, x / 37, z / 37) * 0.5 + noise(2, x / 310, z / 310) * 0.3 + noise(2, x / 37, z / 37) * 0.2;
  const rs = slope + conv + (detail - 0.45) * 0.75 - 0.25 * forest - groomed * 3;
  const th = 1.12;
  const rough = step(th - 0.45, th - 0.12, rs) * step(0.5, 0.7, slope);
  if (rough <= 0) return 0;
  /* Strata and couloirs of the rock face, `crags` in the shader. */
  const inv = 1 / Math.sqrt(1 + slope * slope);
  const wx = (gz * gz) / (slope * slope);
  const fold = (noise(0, (x + z * 0.7) / 640, (y * 1.3) / 640) - 0.5) * 120;
  const bend = noise(0, x / 1500, z / 1500) * 60 + fold;
  const wind = (noise(1, (x + z * 0.7) / 640, (y * 1.3) / 640) - 0.5) * 170 + (noise(0, (x - z) / 2100, y / 2100) - 0.5) * 400;
  const strata = wx * noise(0, x / 760, (y + bend) / 145) + (1 - wx) * noise(0, z / 760 + 0.5, (y + bend) / 145);
  const gully = wx * noise(1, (x + wind) / 260, y / 1100) + (1 - wx) * noise(1, (z + wind) / 260 + 0.5, y / 1100);
  const up = inv + (strata - 0.5) * 0.9;
  /* The rock normal map tilts the surface by about 0.3 in the mean. */
  const ny = up / Math.sqrt(1 - inv * inv + up * up + 0.1);
  const ledge = ny * 0.95 - inv * 0.35 + ((strata - 0.5) * 0.9 + (gully - 0.5) * 0.8) * 0.45;
  return (1 - step(0.2, 0.46, ledge + (th + 0.18 - rs) * 0.75)) * Math.min(1, rough * 3);
}
