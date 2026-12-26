import { ClampToEdgeWrapping, DataTexture, DataUtils, HalfFloatType, LinearFilter, RGBAFormat } from 'three';

/**
 * Earth atmosphere with Rayleigh, Mie and ozone, single scattering plus an isotropic multiple-scattering
 * term (Hillaire 2020, "A Scalable and Production Ready Sky and Atmosphere Rendering Technique").
 * Everything is evaluated on the CPU: the same numbers feed the sky texture, the sun colour,
 * the ambient spherical harmonics and the aerial perspective, and no float render targets are needed.
 */

const RG = 6360e3;
const RT = 6460e3;
const HR = 8000;
const HM = 1200;
const BR = [5.802e-6, 13.558e-6, 33.1e-6];
const BO = [0.65e-6, 1.881e-6, 0.085e-6];
/** Mie scattering at sea level for very clean air, 1/m; extinction is 1.11 times that. */
const BM0 = 2.0e-6;
const MIE_EXT = 1.11;
export const MIE_G = 0.78;
/** Solar irradiance per channel in renderer units. */
export const SOLAR = 20;

/** Colour of the upper sky after sunset, luminance 1. */
const TWILIGHT = [0.6, 0.98, 2.38];
/** Radiance of a moonlit sky; some ten times the true ratio to daylight, which no display could show. */
const NIGHT_SKY = [2.2e-5, 4.4e-5, 1.15e-4];
/** Irradiance of the moon, taken as light from above. */
export const MOON: RGB = [3.6e-4, 4.6e-4, 6.6e-4];

const COL_H = 48;
const COL_MU = 192;
const MS_H = 10;
const MS_MU = 20;
export const SKY_W = 48;
export const SKY_H = 128;

/** Column densities to space (Rayleigh, Mie, ozone) over altitude and zenith cosine; independent of haze. */
let columns: Float32Array | null = null;

const muHorizon = (r: number) => -Math.sqrt(Math.max(0, 1 - (RG / r) * (RG / r)));

function density(h: number, out: Float64Array): void {
  out[0] = Math.exp(-h / HR);
  out[1] = Math.exp(-h / HM);
  out[2] = Math.max(0, 1 - Math.abs(h - 25e3) / 15e3);
}

const dens = new Float64Array(3);
const col = new Float64Array(3);

function buildColumns(): Float32Array {
  const t = new Float32Array(COL_H * COL_MU * 3);
  for (let j = 0; j < COL_H; j++) {
    const v = j / (COL_H - 1);
    const r = RG + (RT - RG) * v * v;
    const mh = muHorizon(r);
    for (let i = 0; i < COL_MU; i++) {
      const u = i / (COL_MU - 1);
      const mu = mh + (1 - mh) * u * u;
      const b = r * mu;
      const dist = -b + Math.sqrt(Math.max(0, b * b - r * r + RT * RT));
      let c0 = 0;
      let c1 = 0;
      let c2 = 0;
      const n = 40;
      let prev = 0;
      for (let k = 1; k <= n; k++) {
        const s = (k / n) ** 2 * dist;
        const m = (s + prev) / 2;
        const h = Math.sqrt(r * r + m * m + 2 * r * mu * m) - RG;
        density(Math.max(0, h), dens);
        const ds = s - prev;
        c0 += dens[0] * ds;
        c1 += dens[1] * ds;
        c2 += dens[2] * ds;
        prev = s;
      }
      const o = (j * COL_MU + i) * 3;
      t[o] = c0;
      t[o + 1] = c1;
      t[o + 2] = c2;
    }
  }
  return t;
}

/** Column to space towards zenith cosine mu from radius r. Returns the lit fraction of the sun disc at the horizon. */
function columnTo(r: number, mu: number): number {
  const t = columns!;
  const mh = muHorizon(r);
  const lit = Math.min(1, Math.max(0, (mu - mh + 0.006) / 0.012));
  const v = Math.sqrt(Math.min(1, Math.max(0, (r - RG) / (RT - RG)))) * (COL_H - 1);
  const u = Math.sqrt(Math.min(1, Math.max(0, (mu - mh) / (1 - mh)))) * (COL_MU - 1);
  const j = Math.min(COL_H - 2, v | 0);
  const i = Math.min(COL_MU - 2, u | 0);
  const fv = v - j;
  const fu = u - i;
  const a = (j * COL_MU + i) * 3;
  const b = a + COL_MU * 3;
  for (let c = 0; c < 3; c++) {
    col[c] =
      (t[a + c] * (1 - fu) + t[a + 3 + c] * fu) * (1 - fv) + (t[b + c] * (1 - fu) + t[b + 3 + c] * fu) * fv;
  }
  return lit;
}

export type RGB = [number, number, number];

export interface AtmosphereState {
  /** Unit vector towards the sun, world frame. */
  sun: { x: number; y: number; z: number };
  /** Multiplier of the clean-air aerosol amount. */
  haze: number;
  /** Observer altitude above sea level, metres. */
  altitude: number;
}

/** Sun direction from latitude (degrees), day of year and local solar time; X east, Y up, Z south. */
export function sunDirection(lat: number, day: number, hour: number, out: { x: number; y: number; z: number }): void {
  const decl = ((23.44 * Math.PI) / 180) * Math.sin((2 * Math.PI * (284 + day)) / 365);
  const H = ((hour - 12) * Math.PI) / 12;
  const p = (lat * Math.PI) / 180;
  out.x = -Math.cos(decl) * Math.sin(H);
  out.y = Math.sin(p) * Math.sin(decl) + Math.cos(p) * Math.cos(decl) * Math.cos(H);
  out.z = -(Math.sin(decl) * Math.cos(p) - Math.cos(decl) * Math.cos(H) * Math.sin(p));
}

export class Atmosphere {
  readonly skyTex: DataTexture;
  readonly mieTex: DataTexture;
  /** Radiance spherical harmonics (9 x RGB) of the clear upper hemisphere, convolved with the cosine lobe. */
  readonly sh = new Float32Array(27);
  /** Mean radiance of the clear upper hemisphere. */
  readonly mean: RGB = [0, 0, 0];
  readonly betaR: RGB = [BR[0], BR[1], BR[2]];
  betaM = BM0;

  private readonly rgb = new Float32Array(SKY_W * SKY_H * 3);
  private readonly mie = new Float32Array(SKY_W * SKY_H * 3);
  private readonly ms = new Float32Array(MS_H * MS_MU * 3);
  private msHaze = -1;
  private readonly st: AtmosphereState = { sun: { x: 0, y: 1, z: 0 }, haze: 1, altitude: 2000 };
  private row = SKY_H;

  constructor() {
    columns ??= buildColumns();
    const mk = () => {
      const t = new DataTexture(new Uint16Array(SKY_W * SKY_H * 4), SKY_W, SKY_H, RGBAFormat, HalfFloatType);
      t.minFilter = t.magFilter = LinearFilter;
      t.wrapS = t.wrapT = ClampToEdgeWrapping;
      t.generateMipmaps = false;
      return t;
    };
    this.skyTex = mk();
    this.mieTex = mk();
  }

  /** Irradiance of the direct sun on a plane facing it, at an altitude above sea level. */
  sunIrradiance(altitude: number, sunY: number, haze: number, out: RGB): RGB {
    const lit = columnTo(RG + altitude, sunY);
    for (let c = 0; c < 3; c++)
      out[c] = SOLAR * lit * Math.exp(-(BR[c] * col[0] + BM0 * haze * MIE_EXT * col[1] + BO[c] * col[2]));
    return out;
  }

  /** Starts a refresh; `tick` finishes it in slices. */
  begin(s: AtmosphereState): void {
    this.st.sun.x = s.sun.x;
    this.st.sun.y = s.sun.y;
    this.st.sun.z = s.sun.z;
    this.st.haze = s.haze;
    this.st.altitude = s.altitude;
    this.betaM = BM0 * s.haze;
    if (Math.abs(this.msHaze - s.haze) > 0.02 * s.haze) {
      this.buildMs(s.haze);
      this.msHaze = s.haze;
    }
    this.row = 0;
  }

  get busy(): boolean {
    return this.row < SKY_H;
  }

  /** Computes up to `rows` rows of the sky texture. True when a refresh has just been completed. */
  tick(rows: number): boolean {
    if (this.row >= SKY_H) return false;
    const end = Math.min(SKY_H, this.row + rows);
    for (; this.row < end; this.row++) this.computeRow(this.row);
    if (this.row < SKY_H) return false;
    this.finish();
    return true;
  }

  /** Multiple scattering per unit of solar irradiance, over altitude and sun zenith cosine. */
  private buildMs(haze: number): void {
    const bm = BM0 * haze;
    const dirs = 24;
    const steps = 12;
    const albedo = 0.55;
    for (let j = 0; j < MS_H; j++) {
      const r = RG + 50 + (RT - RG - 100) * (j / (MS_H - 1)) ** 2;
      for (let i = 0; i < MS_MU; i++) {
        const muS = -0.3 + (1.3 * i) / (MS_MU - 1);
        const sS = Math.sqrt(1 - muS * muS);
        const L = [0, 0, 0];
        const F = [0, 0, 0];
        for (let d = 0; d < dirs; d++) {
          const y = 1 - (2 * (d + 0.5)) / dirs;
          const ph = d * 2.399963;
          const sy = Math.sqrt(1 - y * y);
          const cosSun = y * muS + sy * Math.cos(ph) * sS;
          const b = r * y;
          const dg = b * b - r * r + RG * RG;
          const hit = y < 0 && dg > 0;
          const dist = hit ? -b - Math.sqrt(dg) : -b + Math.sqrt(b * b - r * r + RT * RT);
          const T = [1, 1, 1];
          let prev = 0;
          for (let k = 1; k <= steps; k++) {
            const s = (k / steps) ** 2 * dist;
            const m = (s + prev) / 2;
            const ds = s - prev;
            prev = s;
            const rr = Math.sqrt(r * r + m * m + 2 * r * y * m);
            density(Math.max(0, rr - RG), dens);
            const d0 = dens[0];
            const d1 = dens[1];
            const d2 = dens[2];
            const lit = columnTo(rr, (r * muS + m * cosSun) / rr);
            for (let c = 0; c < 3; c++) {
              const sca = BR[c] * d0 + bm * d1;
              const ext = BR[c] * d0 + bm * MIE_EXT * d1 + BO[c] * d2;
              const ts = lit * Math.exp(-(BR[c] * col[0] + bm * MIE_EXT * col[1] + BO[c] * col[2]));
              const st = Math.exp(-ext * ds);
              const w = (T[c] * (1 - st)) / Math.max(1e-12, ext);
              L[c] += (w * sca * ts) / (4 * Math.PI);
              F[c] += w * sca;
              T[c] *= st;
            }
          }
          if (hit) {
            const muG = (r * muS + dist * cosSun) / RG;
            const lit = columnTo(RG + 1, muG);
            for (let c = 0; c < 3; c++)
              L[c] +=
                (T[c] * lit * Math.max(0, muG) * albedo * Math.exp(-(BR[c] * col[0] + bm * MIE_EXT * col[1] + BO[c] * col[2]))) /
                Math.PI;
          }
        }
        const o = (j * MS_MU + i) * 3;
        for (let c = 0; c < 3; c++) this.ms[o + c] = L[c] / dirs / (1 - Math.min(0.95, F[c] / dirs));
      }
    }
  }

  private msAt(h: number, muS: number, c: number): number {
    const v = Math.sqrt(Math.min(1, Math.max(0, h / (RT - RG)))) * (MS_H - 1);
    const u = Math.min(1, Math.max(0, (muS + 0.3) / 1.3)) * (MS_MU - 1);
    const j = Math.min(MS_H - 2, v | 0);
    const i = Math.min(MS_MU - 2, u | 0);
    const a = (j * MS_MU + i) * 3 + c;
    const b = a + MS_MU * 3;
    const fu = u - i;
    const fv = v - j;
    return (this.ms[a] * (1 - fu) + this.ms[a + 3] * fu) * (1 - fv) + (this.ms[b] * (1 - fu) + this.ms[b + 3] * fu) * fv;
  }

  private computeRow(row: number): void {
    const { sun, altitude } = this.st;
    const bm = this.betaM;
    const r = RG + Math.max(1, altitude);
    const el = rowElevation(row);
    const y = Math.sin(el);
    const cy = Math.cos(el);
    const sh = Math.sqrt(Math.max(0, 1 - sun.y * sun.y));
    const b = r * y;
    const dg = b * b - r * r + RG * RG;
    const hit = y < 0 && dg > 0;
    const dist = hit ? -b - Math.sqrt(dg) : -b + Math.sqrt(b * b - r * r + RT * RT);
    const steps = 28;
    for (let i = 0; i < SKY_W; i++) {
      const az = (Math.PI * i) / (SKY_W - 1);
      const cosSun = y * sun.y + cy * sh * Math.cos(az);
      const pr = (3 / (16 * Math.PI)) * (1 + cosSun * cosSun);
      let r0 = 0, r1 = 0, r2 = 0;
      let m0 = 0, m1 = 0, m2 = 0;
      let t0 = 1, t1 = 1, t2 = 1;
      let prev = 0;
      for (let k = 1; k <= steps; k++) {
        const s = (k / steps) ** 2 * dist;
        const m = (s + prev) / 2;
        const ds = s - prev;
        prev = s;
        const rr = Math.sqrt(r * r + m * m + 2 * r * y * m);
        const h = Math.max(0, rr - RG);
        const muS = (r * sun.y + m * cosSun) / rr;
        density(h, dens);
        const d0 = dens[0];
        const d1 = dens[1];
        const d2 = dens[2];
        const lit = columnTo(rr, muS);
        const c0 = col[0];
        const c1 = col[1];
        const c2 = col[2];
        for (let c = 0; c < 3; c++) {
          const ext = BR[c] * d0 + bm * MIE_EXT * d1 + BO[c] * d2;
          const ts = lit * Math.exp(-(BR[c] * c0 + bm * MIE_EXT * c1 + BO[c] * c2));
          const st = Math.exp(-ext * ds);
          const T = c === 0 ? t0 : c === 1 ? t1 : t2;
          const w = (T * (1 - st)) / Math.max(1e-14, ext);
          const ra = w * (BR[c] * d0 * ts * pr + (BR[c] * d0 + bm * d1) * this.msAt(h, muS, c));
          const mi = w * bm * d1 * ts;
          if (c === 0) { r0 += ra; m0 += mi; t0 *= st; }
          else if (c === 1) { r1 += ra; m1 += mi; t1 *= st; }
          else { r2 += ra; m2 += mi; t2 *= st; }
        }
      }
      if (hit) {
        const muG = Math.max(0, (r * sun.y + dist * cosSun) / RG);
        const lit = (columnTo(RG + 300, muG) * muG * 0.45) / Math.PI;
        r0 += t0 * (lit * Math.exp(-(BR[0] * col[0] + bm * MIE_EXT * col[1] + BO[0] * col[2])) + 0.45 * Math.PI * this.msAt(0, sun.y, 0));
        r1 += t1 * (lit * Math.exp(-(BR[1] * col[0] + bm * MIE_EXT * col[1] + BO[1] * col[2])) + 0.45 * Math.PI * this.msAt(0, sun.y, 1));
        r2 += t2 * (lit * Math.exp(-(BR[2] * col[0] + bm * MIE_EXT * col[1] + BO[2] * col[2])) + 0.45 * Math.PI * this.msAt(0, sun.y, 2));
      }
      const o = (row * SKY_W + i) * 3;
      this.rgb[o] = r0 * SOLAR;
      this.rgb[o + 1] = r1 * SOLAR;
      this.rgb[o + 2] = r2 * SOLAR;
      this.mie[o] = m0 * SOLAR;
      this.mie[o + 1] = m1 * SOLAR;
      this.mie[o + 2] = m2 * SOLAR;
    }
  }

  private finish(): void {
    // Two scattering orders leave the lowest degrees of a daytime sky too dark and too green;
    // the real horizon is a pale blue because higher orders refill the short wavelengths.
    const day = Math.min(1, Math.max(0, (this.st.sun.y - 0.05) / 0.2));
    if (day > 0)
      for (let row = SKY_H >> 1; row < SKY_H; row++) {
        const k = day * Math.exp(-Math.max(0, rowElevation(row)) / 0.2);
        for (let i = 0; i < SKY_W; i++) {
          const o = (row * SKY_W + i) * 3;
          const d = this.rgb;
          const g = d[o + 1] * (1 + 0.22 * k);
          d[o] += (Math.max(d[o], 0.86 * g) - d[o]) * k;
          d[o + 2] += (Math.max(d[o + 2], 1.3 * g) - d[o + 2]) * k;
          d[o + 1] = g;
        }
      }
    // Twilight: ozone and the higher scattering orders keep the upper sky blue; two orders alone turn it purple.
    const dusk = Math.min(1, Math.max(0, (0.06 - this.st.sun.y) / 0.1));
    for (let row = 0; row < SKY_H; row++) {
      const t = Math.min(1, Math.max(0, (rowElevation(row) - 0.03) / 0.35));
      const up = dusk * t * t * (3 - 2 * t);
      for (let i = 0; i < SKY_W; i++) {
        const o = (row * SKY_W + i) * 3;
        const d = this.rgb;
        const w = up * (0.6 + (0.35 * i) / (SKY_W - 1));
        const y = 0.2126 * d[o] + 0.7152 * d[o + 1] + 0.0722 * d[o + 2];
        for (let c = 0; c < 3; c++) d[o + c] += (y * TWILIGHT[c] - d[o + c]) * w + NIGHT_SKY[c];
      }
    }
    const a = this.skyTex.image.data as unknown as Uint16Array;
    const b = this.mieTex.image.data as unknown as Uint16Array;
    for (let k = 0; k < SKY_W * SKY_H; k++) {
      for (let c = 0; c < 3; c++) {
        a[k * 4 + c] = DataUtils.toHalfFloat(this.rgb[k * 3 + c]);
        b[k * 4 + c] = DataUtils.toHalfFloat(this.mie[k * 3 + c]);
      }
      a[k * 4 + 3] = b[k * 4 + 3] = 15360;
    }
    this.skyTex.needsUpdate = true;
    this.mieTex.needsUpdate = true;
    this.project();
  }

  /** Irradiance SH of the upper hemisphere (Ramamoorthi and Hanrahan 2001). */
  private project(): void {
    const { sun } = this.st;
    const sh = this.sh.fill(0);
    this.mean[0] = this.mean[1] = this.mean[2] = 0;
    const azSun = Math.atan2(sun.z, sun.x);
    const nEl = 10;
    const nAz = 24;
    let wSum = 0;
    for (let j = 0; j < nEl; j++) {
      const y = (j + 0.5) / nEl;
      const el = Math.asin(y);
      const cy = Math.sqrt(1 - y * y);
      const row = elevationRow(el);
      const r0 = Math.min(SKY_H - 2, Math.floor(row));
      const f = row - r0;
      for (let i = 0; i < nAz; i++) {
        const da = (2 * Math.PI * (i + 0.5)) / nAz;
        const u = ((da > Math.PI ? 2 * Math.PI - da : da) / Math.PI) * (SKY_W - 1);
        const i0 = Math.min(SKY_W - 2, Math.floor(u));
        const g = u - i0;
        const x = cy * Math.cos(azSun + da);
        const z = cy * Math.sin(azSun + da);
        const cosSun = x * sun.x + y * sun.y + z * sun.z;
        const pm = miePhase(cosSun);
        const w = (2 * Math.PI) / (nEl * nAz);
        wSum += w;
        const o = (r0 * SKY_W + i0) * 3;
        for (let c = 0; c < 3; c++) {
          const s = (d: Float32Array) =>
            (d[o + c] * (1 - g) + d[o + 3 + c] * g) * (1 - f) +
            (d[o + SKY_W * 3 + c] * (1 - g) + d[o + SKY_W * 3 + 3 + c] * g) * f;
          const L = (s(this.rgb) + s(this.mie) * Math.min(pm, 2)) * w;
          this.mean[c] += L;
          sh[c] += L * 0.282095 * Math.PI;
          sh[3 + c] += L * 0.488603 * y * 2.094395;
          sh[6 + c] += L * 0.488603 * z * 2.094395;
          sh[9 + c] += L * 0.488603 * x * 2.094395;
          sh[12 + c] += L * 1.092548 * x * y * 0.785398;
          sh[15 + c] += L * 1.092548 * y * z * 0.785398;
          sh[18 + c] += L * 0.315392 * (3 * z * z - 1) * 0.785398;
          sh[21 + c] += L * 1.092548 * x * z * 0.785398;
          sh[24 + c] += L * 0.546274 * (x * x - y * y) * 0.785398;
        }
      }
    }
    for (let c = 0; c < 3; c++) this.mean[c] /= wSum;
  }
}

/** Rows are denser around the horizon: v = 0.5 + 0.5 sign(e) sqrt(|e|), e = elevation / 90 degrees. */
function rowElevation(row: number): number {
  const v = (row / (SKY_H - 1)) * 2 - 1;
  return Math.sign(v) * v * v * (Math.PI / 2) * 0.99999;
}
function elevationRow(el: number): number {
  const e = el / (Math.PI / 2);
  return (0.5 + 0.5 * Math.sign(e) * Math.sqrt(Math.abs(e))) * (SKY_H - 1);
}

/** Cornette-Shanks phase function, 1/sr. */
export function miePhase(c: number, g = MIE_G): number {
  const g2 = g * g;
  return ((3 / (8 * Math.PI)) * ((1 - g2) * (1 + c * c))) / ((2 + g2) * Math.pow(1 + g2 - 2 * g * c, 1.5));
}

/** GLSL lookup of the clear sky. Needs uniforms uSunDir, tSkyR, tSkyM. */
export const SKY_LOOKUP_GLSL = /* glsl */ `
float miePhase(float c, float g){
  float g2 = g*g;
  return 0.1193662 * (1.0-g2)*(1.0+c*c) / ((2.0+g2)*pow(1.0+g2-2.0*g*c, 1.5));
}
vec2 skyUv(vec3 d){
  float e = asin(clamp(d.y,-1.0,1.0))*0.63661977;
  float v = 0.5+0.5*sign(e)*sqrt(abs(e));
  vec2 a = normalize(d.xz+vec2(1e-6,0.0)), b = normalize(uSunDir.xz+vec2(0.0,1e-6));
  float az = acos(clamp(dot(a,b),-1.0,1.0))*0.31830989;
  return (vec2(az*${(SKY_W - 1).toFixed(1)}, v*${(SKY_H - 1).toFixed(1)})+0.5)/vec2(${SKY_W.toFixed(1)},${SKY_H.toFixed(1)});
}
/** Clear-sky radiance without the sun disc. */
vec3 skyRadiance(vec3 d){
  vec2 uv = skyUv(d);
  return texture(tSkyR,uv).rgb + texture(tSkyM,uv).rgb*miePhase(dot(d,uSunDir), ${MIE_G.toFixed(3)});
}
`;
