import { RIG } from './rigdata';

/** Boot sole above the running surface: ski, plate and binding. */
export const SOLE_H = 0.043;
/** Ankle joint in the boot frame (origin at the sole centre). */
export const ANKLE_Y = 0.109;
export const ANKLE_Z = 0.074;
/** Middle of the grip to the tip. */
export const POLE_LEN = 1.08;

const R = RIG.rest;
const dist = (a: readonly number[], b: readonly number[]): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
export const L_THIGH = dist(R.hip1, R.knee1);
export const L_SHANK = dist(R.knee1, R.ankle1);
export const L_UPPER = dist(R.shoulder1, R.elbow1);
export const L_FORE = dist(R.elbow1, R.wrist1);
