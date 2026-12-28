import { B } from './solver';

/** The jacket may come this much closer to the trousers than in the modelled stance, m. */
export const SLACK = 0.004;
/** Sine of the hip bend where the skirt begins to go with the thigh and where it does so entirely; lift behind, m. */
const BEND = [-0.12, 0.08], LIFT = 0.02;
/** Outline of the hem from above: depth to width, squared, and the place of its centre. */
export const OVAL = 0.55, MID = 0.004;

const smooth = (v: number) => { const x = Math.min(1, Math.max(0, v)); return x * x * (3 - 2 * x); };

/**
 * Skirt of the jacket: it hangs from the pelvis and the flap bones, but never sinks below the patch of trousers it covers in
 * the modelled stance, and with a bent hip it moves with that patch, pulled up a little behind. The patch moves on a chain
 * pelvis, half-turned hip, thigh, turned thigh. `chain` is the place on it (0..255), `half` the share of the right leg
 * (0..255), `q` the corner at rest, `p` the skinned corner that is corrected.
 */
export function drape(rows: Float32Array, chain: number, half: number, q: ArrayLike<number>, at: number, p: Float64Array): number {
  const c = chain / 85, t = half / 255, k = Math.min(2, Math.floor(c)), f = c - k;
  const x = q[at], y = q[at + 1], z = q[at + 2], l = 1 / Math.hypot(x * OVAL, z - MID), nx = x * OVAL * l, nz = (z - MID) * l;
  let ox = 0, oy = 0, oz = 0, bx = 0, by = 0, bz = 0;
  for (let s = 0; s < 2; s++) for (let e = 0; e < 2; e++) {
    const w = (s ? t : 1 - t) * (e ? f : 1 - f), o = (k + e ? B.hip + 11 * s + k + e - 1 : B.pelvis) * 12;
    ox += w * (rows[o] * nx + rows[o + 2] * nz);
    oy += w * (rows[o + 4] * nx + rows[o + 6] * nz);
    oz += w * (rows[o + 8] * nx + rows[o + 10] * nz);
    bx += w * (rows[o] * x + rows[o + 1] * y + rows[o + 2] * z + rows[o + 3]);
    by += w * (rows[o + 4] * x + rows[o + 5] * y + rows[o + 6] * z + rows[o + 7]);
    bz += w * (rows[o + 8] * x + rows[o + 9] * y + rows[o + 10] * z + rows[o + 11]);
  }
  let bend = 0;
  for (let s = 0; s < 2; s++) {
    const g = (B.thigh0 + 11 * s) * 12, r = B.pelvis * 12;
    bend += (s ? t : 1 - t) * smooth((rows[g + 1] * rows[r + 2] + rows[g + 5] * rows[r + 6] + rows[g + 9] * rows[r + 10] - BEND[0]) / (BEND[1] - BEND[0]));
  }
  const up = LIFT * bend * smooth(z / 0.12);
  for (let s = 0; s < 2; s++) for (let e = 0; e < 2; e++) {
    const w = up * (s ? t : 1 - t) * (e ? f : 1 - f), o = (k + e ? B.hip + 11 * s + k + e - 1 : B.pelvis) * 12;
    bx += w * rows[o + 1]; by += w * rows[o + 5]; bz += w * rows[o + 9];
  }
  p[0] += (bx - p[0]) * bend; p[1] += (by - p[1]) * bend; p[2] += (bz - p[2]) * bend;
  const n = 1 / (Math.hypot(ox, oy, oz) || 1);
  ox *= n; oy *= n; oz *= n;
  const d = (bx - p[0]) * ox + (by - p[1]) * oy + (bz - p[2]) * oz - SLACK;
  if (d <= 0) return 0;
  p[0] += ox * d; p[1] += oy * d; p[2] += oz * d;
  return d;
}

/** The same rule for the vertex shader; needs kBone(int) and the attribute aAux. */
export const DRAPE = /* glsl */ `
vec3 kPush = vec3(0.0);
void kDrape(vec3 p, inout vec3 n) {
  float c = aAux.z / 85.0, t = aAux.w / 255.0;
  int k = int(min(c, 2.0));
  float f = c - float(k);
  mat4 l = k == 0 ? kBone(${B.pelvis}) : kBone(${B.hip - 1} + k), r = k == 0 ? l : kBone(${B.hip + 10} + k);
  mat4 m = l * ((1.0 - f) * (1.0 - t)) + r * ((1.0 - f) * t) + kBone(${B.hip} + k) * (f * (1.0 - t)) + kBone(${B.hip + 11} + k) * (f * t);
  vec3 o = normalize(mat3(m) * vec3(position.x * ${OVAL}, 0.0, position.z - ${MID}));
  vec3 z = kBone(${B.pelvis})[2].xyz;
  float bend = mix(smoothstep(${BEND[0]}, ${BEND[1]}, dot(kBone(${B.thigh0})[1].xyz, z)), smoothstep(${BEND[0]}, ${BEND[1]}, dot(kBone(${B.thigh0 + 11})[1].xyz, z)), t);
  vec3 b = (m * vec4(position + vec3(0.0, ${LIFT} * bend * smoothstep(0.0, 0.12, position.z), 0.0), 1.0)).xyz;
  kPush = (b - p) * bend;
  float d = dot(b - p - kPush, o) - ${SLACK};
  if (d > 0.0) kPush += o * d;
  n = normalize(mix(n, mat3(m) * normal, max(bend, clamp(d * 40.0, 0.0, 1.0))));
}
`;
