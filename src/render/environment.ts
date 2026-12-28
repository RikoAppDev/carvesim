import { Vector3, type Vector4 } from 'three';
import type { Environment } from '../core/types';
import { Atmosphere, MIE_G, MOON, sunDirection, type RGB } from './atmosphere';
import type { Shared } from './shared';

const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** Turns the game's Environment into light: sun, sky, clouds, haze and the exposure key. */
export class Daylight {
  readonly atmosphere = new Atmosphere();
  /** Fog that fills the valleys below `top` (metres of altitude); 0 = none, 1 = closed sea of fog. */
  readonly valleyFog = { amount: 0, top: 1300 };
  readonly sun = new Vector3(0, 1, 0);
  /** Radiance of a sunlit snow slope: the reference for exposure. */
  key = 1;
  /** White balance that makes sunlit snow of a clear forenoon neutral, with some adaptation to the present light. */
  readonly whiteBalance = new Vector3(1, 1, 1);
  /** Brightness of the picture relative to noon: the eye makes up for most of a dim light, but not for all. */
  level = 1;
  /** Direct sun fraction behind the clouds, 0..1. */
  direct = 1;

  private readonly rgb: RGB = [0, 0, 0];
  private readonly sunSky = new Vector3(0, 1, 0);
  private env: Environment | null = null;
  private base = 0;
  private lat = 47;
  private haze = 1;
  private altitude = -1;

  constructor(private readonly shared: Shared) {
    shared.tSkyR.value = this.atmosphere.skyTex;
    shared.tSkyM.value = this.atmosphere.mieTex;
  }

  setPlace(lat: number, baseAltitude: number): void {
    this.lat = lat;
    this.base = baseAltitude;
    this.altitude = -1;
  }

  /** Applies new conditions. `now` finishes the sky in this call instead of over the next frames. */
  set(env: Environment, cameraY: number, now: boolean): void {
    this.env = env;
    sunDirection(this.lat, env.day, env.hour, this.sun);
    this.sun.normalize();
    this.shared.uSunDir.value.copy(this.sun);
    const beta = 3.912 / Math.max(50, env.visibility);
    this.haze = Math.min(5, Math.max(0.6, beta / 4.5e-5));
    const alt = this.base + cameraY;
    this.shared.uWind.value.set(env.wind.x, env.wind.y, env.wind.z);
    if (now || this.altitude < 0 || this.sunSky.distanceToSquared(this.sun) > 1e-6 || Math.abs(alt - this.altitude) > 250) {
      this.sunSky.copy(this.sun);
      this.altitude = alt;
      this.atmosphere.begin({ sun: this.sun, haze: this.haze, altitude: alt });
      if (now) while (!this.atmosphere.tick(1000)) { /* finishes in one call */ }
    }
    this.apply();
  }

  /** Continues a running sky refresh. True when the reflection map should follow. */
  tick(cameraY: number): boolean {
    if (this.atmosphere.busy) {
      if (this.atmosphere.tick(4)) {
        this.apply();
        return true;
      }
    } else if (this.env && Math.abs(this.base + cameraY - this.altitude) > 250) {
      this.set(this.env, cameraY, false);
    }
    return false;
  }

  private apply(): void {
    const env = this.env!;
    const s = this.shared;
    const at = this.atmosphere;
    const c = env.clouds;
    const overcast = smooth(0.72, 0.96, c);
    const cirrus = 0.12 + 0.88 * smooth(0.0, 0.3, c);
    this.direct = (1 - overcast) * (1 - 0.18 * smooth(0.05, 0.4, c));
    (s.uCloud.value as Vector4).set(
      smooth(0.18, 0.7, c),
      cirrus * (1 - overcast),
      overcast,
      0.85 * smooth(0.22, 0.5, c) * (1 - overcast),
    );

    for (let i = 0; i < 4; i++) {
      at.sunIrradiance(this.base + i * 1200, this.sun.y, this.haze, this.rgb);
      s.uSunE.value[i].set(this.rgb[0], this.rgb[1], this.rgb[2]).multiplyScalar(this.direct);
    }
    at.sunIrradiance(Math.max(this.altitude, 0), this.sun.y, this.haze, this.rgb);
    const full = new Vector3(...this.rgb);
    const sunH = full.clone().multiplyScalar(Math.max(0, this.sun.y));

    // Sky irradiance on the horizontal: clear part from the sky model.
    const sh = at.sh;
    const skyE = new Vector3();
    for (let ch = 0; ch < 3; ch++)
      skyE.setComponent(ch, Math.max(0, sh[ch] * 0.282095 + sh[3 + ch] * 0.488603 - sh[18 + ch] * 0.315392 - sh[24 + ch] * 0.546274));
    const moon = new Vector3(...MOON);
    const total = sunH.clone().add(skyE).add(moon);
    const lum = (v: Vector3) => 0.2126 * v.x + 0.7152 * v.y + 0.0722 * v.z;
    const deckE = lum(total) * 0.4;
    const deck = new Vector3(0.975, 1.0, 1.035).multiplyScalar(deckE / Math.PI);
    s.uCloudRad.value.copy(deck);

    for (let k = 0; k < 9; k++) {
      const v = s.uSH.value[k].set(sh[k * 3], sh[k * 3 + 1], sh[k * 3 + 2]).multiplyScalar(1 - overcast);
      // Two scattering orders overstate the saturation of skylight.
      const y = lum(v);
      v.set(v.x + (y - v.x) * 0.25, v.y + (y - v.y) * 0.25, v.z + (y - v.z) * 0.25);
      const o = k === 0 ? 0.5 / 0.282095 : k === 1 ? 0.5 / 0.488603 : 0;
      v.x += o * (Math.PI * deck.x * overcast + moon.x * (1 - overcast));
      v.y += o * (Math.PI * deck.y * overcast + moon.y * (1 - overcast));
      v.z += o * (Math.PI * deck.z * overcast + moon.z * (1 - overcast));
    }
    const skyNow = skyE.add(moon).multiplyScalar(1 - overcast).add(deck.clone().multiplyScalar(Math.PI * overcast));
    s.uBounce.value.copy(sunH).multiplyScalar(this.direct * 0.6).add(skyNow).multiplyScalar(0.82 / Math.PI);
    s.uBounceSky.value.copy(skyNow).multiplyScalar((0.82 * 0.85) / Math.PI);

    s.uAirSun.value.copy(full).multiplyScalar(this.direct);
    s.uAirMs.value
      .set(at.mean[0], at.mean[1], at.mean[2])
      .multiplyScalar(1 - overcast)
      .addScaledVector(deck, overcast)
      .addScaledVector(s.uBounce.value, 0.85)
      .multiplyScalar(0.68);

    const camAlt = this.base;
    const rd = Math.exp(-camAlt / 8000);
    (s.uAirR.value as Vector4).set(at.betaR[0] * rd, at.betaR[1] * rd, at.betaR[2] * rd, 1 / 8000);
    const md = Math.exp(-camAlt / 1200);
    const beta = 3.912 / Math.max(50, env.visibility);
    const veil = Math.max(smooth(14000, 5000, env.visibility) * beta, env.snowfall * 2.6e-3);
    // The inversion traps smoke and moisture near the valley floor, most of all in the morning.
    const morning = 0.6 + 0.7 * smooth(11.5, 8, env.hour) + 0.3 * smooth(14, 17, env.hour);
    (s.uAirM.value as Vector4).set(at.betaM * 1.11 * md, 1 / 1200, Math.min(1.2e-4, Math.max(8e-6, beta * 0.5)) * morning, 1 / 420);
    const fog = this.valleyFog;
    (s.uAirF.value as Vector4).set(0, fog.top - this.base, fog.amount * 0.012, 1 / 45);
    const vr = deck.clone().multiplyScalar(0.92);
    if (overcast < 1) vr.lerp(s.uAirMs.value.clone().multiplyScalar(1.6), 1 - overcast);
    (s.uVeil.value as Vector4).set(vr.x, vr.y, vr.z, veil);

    const now = full.clone().multiplyScalar(this.direct * (0.35 + 0.55 * Math.max(0, this.sun.y))).add(skyNow);
    const snow = lum(now) * (0.9 / Math.PI);
    at.sunIrradiance(this.base + 800, 0.42, 1, this.rgb);
    const ref = new Vector3(...this.rgb).multiplyScalar(0.62).add(new Vector3(0.75, 1.3, 2.3));
    const adapt = 0.3 + 0.6 * overcast;
    const lr = lum(ref);
    const ln = Math.max(1e-6, lum(now));
    const w = this.whiteBalance;
    for (let c = 0; c < 3; c++) {
      const e = (ref.getComponent(c) / lr) ** (1 - adapt) * (Math.max(1e-6, now.getComponent(c)) / ln) ** adapt;
      w.setComponent(c, 1 / e);
    }
    w.multiplyScalar(1 / lum(w));
    this.key = Math.max(1e-5, snow);
    // Fitted to 0.85 at sunset light, 0.55 in civil and 0.3 in nautical twilight, 0.1 under the moon.
    this.level = Math.exp(-0.168 * Math.pow(Math.max(0, -Math.log10(this.key / 3.2)), 1.8));
  }
}

export { MIE_G };
