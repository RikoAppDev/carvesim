/** Skating step: the legs push off sideways in turn while the body glides on the other ski. */

/** Share of the cycle in which a ski is on the snow. */
const STANCE = 0.56;
/** Part of the step in which the leg pushes. */
const PUSH_FROM = 0.2;
/** Half of the sideways way of the body from one ski to the other, m. */
const WEAVE = 0.11;
/** Boots under the body, m from the middle. */
const NEAR = 0.16;

const sat = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const ease = (t: number) => t * t * (3 - 2 * t);

export interface Step {
  /** Boot from the body: outward and forward, m, and height above the snow, m. */
  out: number;
  fwd: number;
  lift: number;
  /** Tip turned outward and base rolled onto the inside edge, rad. */
  yaw: number;
  roll: number;
}

export const newStep = (): Step => ({ out: NEAR, fwd: 0, lift: 0, yaw: 0, roll: 0 });

const phaseOf = (p: number, right: boolean) => {
  const q = right ? p : p + 0.5;
  return q - Math.floor(q);
};

/** Sideways place of the body, positive to the right. The right ski touches down at phase 0. */
export const weave = (p: number) => WEAVE * Math.cos(2 * Math.PI * (p - 0.2));

/** 0..1: how hard the leg pushes at this phase. */
export function legPush(p: number, right: boolean): number {
  const q = phaseOf(p, right);
  return q > PUSH_FROM && q < STANCE ? Math.sin((Math.PI * (q - PUSH_FROM)) / (STANCE - PUSH_FROM)) : 0;
}

/** Foot path for phase `p` of a cycle of `time` seconds at the given speed; a ski on the snow runs along its own direction. */
export function step(o: Step, p: number, right: boolean, speed: number, time: number): Step {
  const q = phaseOf(p, right), sgn = right ? 1 : -1;
  const wide = Math.min(0.29, 0.1 + 0.14 * speed), long = sat(speed / 0.8);
  /* the ski runs a little slower than the body while the leg trails */
  const v = Math.max(0.7, speed - (0.24 * long) / (STANCE * time));
  const drift = (-WEAVE * 2 * Math.PI * Math.sin(2 * Math.PI * (p - 0.2)) * sgn) / time;
  const slow = 0.16 * (1 - sat(speed / 2.2));
  const angle = (rate: number) => Math.min(0.42, Math.max(slow, Math.atan2(rate, v), 0));
  if (q < STANCE) {
    const t = q / STANCE;
    o.out = NEAR + wide * Math.pow(t, 1.6);
    o.fwd = (0.08 - 0.24 * t) * long;
    o.lift = 0;
    o.yaw = angle(drift + (wide * 1.6 * Math.pow(t, 0.6)) / (STANCE * time));
  } else {
    const t = (q - STANCE) / (1 - STANCE), s = ease(t);
    o.out = NEAR + wide * (1 - s);
    o.fwd = (-0.16 + 0.24 * s) * long;
    o.lift = 0.1 * Math.sin(Math.PI * t);
    const end = (-WEAVE * 2 * Math.PI * Math.sin(2 * Math.PI * (STANCE - 0.2))) / time + (wide * 1.6) / (STANCE * time);
    const next = (WEAVE * 2 * Math.PI * Math.sin(2 * Math.PI * 0.2)) / time;
    o.yaw = angle(end) * (1 - s) + angle(next) * s;
  }
  o.roll = Math.atan2(o.out - 0.1, 0.85) * 0.9;
  return o;
}
